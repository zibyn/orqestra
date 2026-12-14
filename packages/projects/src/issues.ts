import { db } from "@orqestra/db";
import {
	agent,
	attention,
	conversation,
	fieldDefinition,
	type IssuePriority,
	issue,
	issueFieldValue,
	issueParticipant,
	issueStatus,
	issueType,
	issueTypeField,
	limits,
	link,
	type ProjectEventKind,
	type ProjectMemberKind,
	project,
	projectEvent,
	projectMember,
	threadParticipant,
	user,
} from "@orqestra/db/schema";
import { and, asc, desc, eq, isNull, ne, or, type SQL, sql } from "drizzle-orm";
import { resolveFieldValues } from "./fields.ts";
import {
	ProjectError,
	requireMember,
	requireWriter,
	type Tx,
} from "./index.ts";
import { defaultStatusId } from "./statuses.ts";

/** An Issue as stored. */
export type ProjectIssue = typeof issue.$inferSelect;

/** A Participant an Issue may take, and an actor must be a Project Member to be one. */
export type IssueParticipantInput = {
	actorKind: ProjectMemberKind;
	actorId: string;
};

export type CreateIssueInput = {
	typeId?: string;
	title: string;
	body?: string;
	statusId?: string;
	participantIds?: IssueParticipantInput[];
	priority?: IssuePriority;
	dueAt?: Date | null;
	fields?: Record<string, unknown>;
	threadId?: string;
};

export type UpdateIssueInput = {
	typeId?: string;
	title?: string;
	body?: string;
	priority?: IssuePriority;
	dueAt?: Date | null;
	statusId?: string;
	fields?: Record<string, unknown>;
};

export type ListIssuesQuery = {
	typeId?: string;
	statusId?: string;
	participantKind?: ProjectMemberKind;
	participantId?: string;
	q?: string;
	limit?: number;
	cursor?: string;
};

export type IssueWithTypeAndStatus = ProjectIssue & {
	type: {
		id: string;
		name: string;
		icon: string | null;
		color: string | null;
		position: number;
		isDefault: boolean;
	};
	status: {
		id: string;
		name: string;
		type: (typeof issueStatus.$inferSelect)["type"];
		position: number;
	};
};

export type IssuePage = {
	issues: IssueWithTypeAndStatus[];
	next?: string;
};

const PRIORITIES = new Set<IssuePriority>(["low", "normal", "high", "urgent"]);

const MAX_TITLE = 200;
const MAX_BODY = 20_000;
const DEFAULT_MAX_ISSUES_PER_PROJECT = 500;
const MAX_LIMIT = 100;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const AT = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})(?:\.\d{1,6})?$/;

/** Whether `text` is a real date and time in years 0001-9999, rather than one Postgres would reject. */
function validAt(text: string) {
	const match = AT.exec(text);
	if (!match) return false;
	const [year, month, day, hour, minute, second] = match.slice(1).map(Number);
	if (year < 1 || month < 1 || month > 12) return false;
	const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
	const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
	return (
		day >= 1 &&
		day <= days[month - 1] &&
		hour <= 23 &&
		minute <= 59 &&
		second <= 59
	);
}

/** `(updated_at, id)` of the last Issue, as Postgres wrote it, kept opaque and microsecond-precise. */
const encodeCursor = (issue: { at: string; id: string }) =>
	Buffer.from(JSON.stringify(issue)).toString("base64url");

function decodeCursor(cursor: string | undefined) {
	if (!cursor) return undefined;
	try {
		const parsed: unknown = JSON.parse(
			Buffer.from(cursor, "base64url").toString(),
		);
		if (typeof parsed !== "object" || parsed === null) return undefined;
		const { at, id } = parsed as { at?: unknown; id?: unknown };
		return typeof at === "string" &&
			typeof id === "string" &&
			UUID.test(id) &&
			validAt(at)
			? { at, id }
			: undefined;
	} catch {
		return undefined;
	}
}

/** Appends one Activity row in the caller's transaction, so a change and its Event commit together. */
async function recordIssueEvent(
	tx: Tx,
	projectId: string,
	actorKind: ProjectMemberKind,
	actorId: string,
	kind: ProjectEventKind,
	subjectKind: "issue" | "thread" | "link",
	subjectId: string,
	payload: Record<string, unknown> = {},
): Promise<void> {
	await tx.insert(projectEvent).values({
		projectId,
		actorKind,
		actorId,
		kind,
		subjectKind,
		subjectId,
		payload,
		// the transaction's now() is the same for every Event in it; the wall clock keeps their insertion order
		createdAt: sql`clock_timestamp()`,
	});
}

function issueTitle(raw: string): string {
	const title = raw.trim();
	if (!title)
		throw new ProjectError("The title is required", "title", "required");
	if (title.length > MAX_TITLE)
		throw new ProjectError(
			`The title is at most ${MAX_TITLE} characters`,
			"title",
			"too_long",
		);
	return title;
}

function issueBody(raw: string): string {
	if (raw.length > MAX_BODY)
		throw new ProjectError(
			`The body is at most ${MAX_BODY} characters`,
			"body",
			"too_long",
		);
	return raw;
}

function issuePriority(raw: IssuePriority): IssuePriority {
	if (!PRIORITIES.has(raw))
		throw new ProjectError(
			"The priority must be low, normal, high or urgent",
			"priority",
			"invalid_priority",
		);
	return raw;
}

function issueDueAt(raw: Date | null | undefined): Date | null | undefined {
	if (raw === undefined || raw === null) return raw;
	if (!(raw instanceof Date) || Number.isNaN(raw.getTime()))
		throw new ProjectError(
			"The due date must be a valid date",
			"dueAt",
			"invalid_due_at",
		);
	return raw;
}

/** The Type a new or changed Issue takes: the requested one, or the Project's default. */
async function resolveType(
	tx: Tx,
	projectId: string,
	typeId: string | undefined,
): Promise<typeof issueType.$inferSelect> {
	const [row] = await tx
		.select()
		.from(issueType)
		.where(
			typeId
				? and(eq(issueType.id, typeId), eq(issueType.projectId, projectId))
				: and(
						eq(issueType.projectId, projectId),
						eq(issueType.isDefault, true),
					),
		);
	if (!row)
		throw new ProjectError(
			typeId
				? "The Issue Type does not belong to this Project"
				: "This Project has no default Issue Type",
			"typeId",
			"invalid_issue_type",
		);
	return row;
}

/** A Status the Issue may take: the requested one, or the Project's default. */
async function resolveStatus(
	tx: Tx,
	projectId: string,
	statusId: string | undefined,
): Promise<string> {
	if (statusId) {
		const [row] = await tx
			.select({ id: issueStatus.id })
			.from(issueStatus)
			.where(
				and(eq(issueStatus.id, statusId), eq(issueStatus.projectId, projectId)),
			);
		if (!row)
			throw new ProjectError(
				"The Status does not belong to this Project",
				"statusId",
				"invalid_status",
			);
		return row.id;
	}
	const id = await defaultStatusId(projectId);
	if (!id)
		throw new ProjectError(
			"This Project has no Status",
			"statusId",
			"invalid_status",
		);
	return id;
}

/** Refuses a Participant who is not a Member of the Project. */
async function requireParticipantMember(
	tx: Tx,
	projectId: string,
	participant: IssueParticipantInput,
): Promise<void> {
	const [row] = await tx
		.select({ actorId: projectMember.actorId })
		.from(projectMember)
		.where(
			and(
				eq(projectMember.projectId, projectId),
				eq(projectMember.actorKind, participant.actorKind),
				eq(projectMember.actorId, participant.actorId),
			),
		);
	if (!row)
		throw new ProjectError(
			"An Issue Participant must be a Project Member",
			"participantIds",
			"participant_invalid",
		);
}

/** A query runner: the database, or a transaction. */
type Executor = Pick<Tx, "select">;

/** The Issue, refusing a missing or other-Project one as not found. */
async function requireIssue(
	tx: Executor,
	projectId: string,
	issueId: string,
): Promise<ProjectIssue> {
	const [row] = await tx
		.select()
		.from(issue)
		.where(and(eq(issue.id, issueId), eq(issue.projectId, projectId)));
	if (!row) throw new ProjectError("Issue not found", "issueId", "not_found");
	return row;
}

/** The Issue's Participants with how to show a User or an Agent. */
function participantsOf(tx: Executor, issueId: string) {
	return tx
		.select({
			actorKind: issueParticipant.actorKind,
			actorId: issueParticipant.actorId,
			addedByKind: issueParticipant.addedByKind,
			addedById: issueParticipant.addedById,
			createdAt: issueParticipant.createdAt,
			name: sql<
				string | null
			>`coalesce(${user.name}, ${agent.definition}->>'name')`,
			email: user.email,
			description: sql<string | null>`${agent.definition}->>'description'`,
		})
		.from(issueParticipant)
		.leftJoin(
			user,
			and(
				eq(issueParticipant.actorKind, "user"),
				eq(user.id, issueParticipant.actorId),
			),
		)
		.leftJoin(
			agent,
			and(
				eq(issueParticipant.actorKind, "agent"),
				eq(agent.id, issueParticipant.actorId),
			),
		)
		.where(eq(issueParticipant.issueId, issueId))
		.orderBy(
			asc(issueParticipant.createdAt),
			asc(issueParticipant.actorKind),
			asc(issueParticipant.actorId),
		);
}

/**
 * Adds a Participant inside the caller's transaction, idempotently: an existing Participant is returned and writes no
 * Event. Only an Owner or Editor may add, and the Participant must be a Project Member.
 */
export async function addParticipantIn(
	tx: Tx,
	actorKind: ProjectMemberKind,
	actorId: string,
	projectId: string,
	issueId: string,
	participant: IssueParticipantInput,
): Promise<typeof issueParticipant.$inferSelect> {
	await requireWriter(actorKind, actorId, projectId);
	await requireIssue(tx, projectId, issueId);
	await requireParticipantMember(tx, projectId, participant);
	const [existing] = await tx
		.select()
		.from(issueParticipant)
		.where(
			and(
				eq(issueParticipant.issueId, issueId),
				eq(issueParticipant.actorKind, participant.actorKind),
				eq(issueParticipant.actorId, participant.actorId),
			),
		);
	if (existing) return existing;
	const [created] = await tx
		.insert(issueParticipant)
		.values({
			issueId,
			actorKind: participant.actorKind,
			actorId: participant.actorId,
			addedByKind: actorKind,
			addedById: actorId,
		})
		.returning();
	await recordIssueEvent(
		tx,
		projectId,
		actorKind,
		actorId,
		"issue_participant_added",
		"issue",
		issueId,
		{ actorKind: participant.actorKind, actorId: participant.actorId },
	);
	return created;
}

/**
 * Creates an Issue inside the caller's transaction: the default or requested Type and Status, the creator and the
 * requested Participants, and Activity, so an Issue and its Thread link or Agent Participant commit together.
 */
export async function createIssueIn(
	tx: Tx,
	actorKind: ProjectMemberKind,
	actorId: string,
	projectId: string,
	input: CreateIssueInput,
): Promise<ProjectIssue> {
	await requireWriter(actorKind, actorId, projectId);
	const title = issueTitle(input.title);
	const body = issueBody(input.body ?? "");
	const priority = issuePriority(input.priority ?? "normal");
	const dueAt = issueDueAt(input.dueAt);
	const type = await resolveType(tx, projectId, input.typeId);
	const statusId = await resolveStatus(tx, projectId, input.statusId);
	const resolvedFields = await resolveFieldValues(type.id, input.fields ?? {});

	const [stored] = await tx
		.select({ max: limits.maxIssuesPerProject })
		.from(limits);
	const [{ count }] = await tx
		.select({ count: sql<number>`count(*)::int` })
		.from(issue)
		.where(eq(issue.projectId, projectId));
	const max = stored?.max ?? DEFAULT_MAX_ISSUES_PER_PROJECT;
	if (count >= max)
		throw new ProjectError(
			"This Project has reached its Issue limit",
			"project",
			"limit",
		);

	const participants: IssueParticipantInput[] = [];
	const seen = new Set<string>();
	for (const participant of [
		{ actorKind, actorId },
		...(input.participantIds ?? []),
	]) {
		const key = `${participant.actorKind}:${participant.actorId}`;
		if (seen.has(key)) continue;
		seen.add(key);
		await requireParticipantMember(tx, projectId, participant);
		participants.push(participant);
	}

	const [created] = await tx
		.insert(issue)
		.values({
			projectId,
			typeId: type.id,
			title,
			body,
			statusId,
			createdByKind: actorKind,
			createdById: actorId,
			priority,
			dueAt: dueAt ?? null,
		})
		.returning();
	await recordIssueEvent(
		tx,
		projectId,
		actorKind,
		actorId,
		"issue_created",
		"issue",
		created.id,
		{ title, typeId: type.id, statusId },
	);
	for (const participant of participants)
		await addParticipantIn(
			tx,
			actorKind,
			actorId,
			projectId,
			created.id,
			participant,
		);
	const fieldValues = resolvedFields
		.filter((field) => field.value !== null)
		.map((field) => ({
			issueId: created.id,
			fieldId: field.fieldId,
			value: field.value,
		}));
	if (fieldValues.length) await tx.insert(issueFieldValue).values(fieldValues);
	if (input.threadId) {
		const [thread] = await tx
			.select({
				id: conversation.id,
				issueId: conversation.issueId,
				visibility: conversation.visibility,
			})
			.from(conversation)
			.where(
				and(
					eq(conversation.id, input.threadId),
					eq(conversation.projectId, projectId),
					isNull(conversation.parentId),
				),
			);
		if (!thread)
			throw new ProjectError("Thread not found", "threadId", "not_found");
		// a private Thread is linkable only by a participant; everyone else reads it as missing
		if (thread.visibility === "private") {
			const [participant] = await tx
				.select({ actorId: threadParticipant.actorId })
				.from(threadParticipant)
				.where(
					and(
						eq(threadParticipant.conversationId, thread.id),
						eq(threadParticipant.actorKind, actorKind),
						eq(threadParticipant.actorId, actorId),
					),
				);
			if (!participant)
				throw new ProjectError("Thread not found", "threadId", "not_found");
		}
		if (thread.issueId)
			throw new ProjectError(
				"This Thread is already linked to an Issue",
				"threadId",
				"thread_in_use",
			);
		await tx
			.update(conversation)
			.set({ issueId: created.id })
			.where(eq(conversation.id, thread.id));
		await recordIssueEvent(
			tx,
			projectId,
			actorKind,
			actorId,
			"thread_linked",
			"thread",
			thread.id,
			{ issueId: created.id, visibility: thread.visibility },
		);
	}
	return created;
}

/** Creates an Issue as its own transaction. */
export async function createIssue(
	actorKind: ProjectMemberKind,
	actorId: string,
	projectId: string,
	input: CreateIssueInput,
): Promise<ProjectIssue> {
	return db.transaction((tx) =>
		createIssueIn(tx, actorKind, actorId, projectId, input),
	);
}

/** What an Issue created from a private Project Conversation takes: the user-approved fields, never a Thread to link. */
export type CreateIssueFromConversationInput = Omit<
	CreateIssueInput,
	"threadId"
>;

/**
 * Creates an Issue from the caller's own top-level private Project Conversation. Only the user-approved title and body
 * are copied: no source conversation is stored, no comments are copied and no comment conversation is created, so the
 * Chat and the Issue stay independent.
 */
export async function createIssueFromConversation(
	actorKind: ProjectMemberKind,
	actorId: string,
	projectId: string,
	conversationId: string,
	input: CreateIssueFromConversationInput,
): Promise<ProjectIssue> {
	const [chat] = await db
		.select({ id: conversation.id })
		.from(conversation)
		.where(
			and(
				eq(conversation.id, conversationId),
				isNull(conversation.parentId),
				eq(conversation.contextProjectId, projectId),
				eq(conversation.userId, actorId),
			),
		);
	if (!chat)
		throw new ProjectError(
			"Conversation not found",
			"conversationId",
			"not_found",
		);
	return db.transaction((tx) =>
		createIssueIn(tx, actorKind, actorId, projectId, input),
	);
}

/** Adds a Participant to an Issue as its own transaction. */
export async function addParticipant(
	actorKind: ProjectMemberKind,
	actorId: string,
	projectId: string,
	issueId: string,
	participant: IssueParticipantInput,
): Promise<typeof issueParticipant.$inferSelect> {
	return db.transaction((tx) =>
		addParticipantIn(tx, actorKind, actorId, projectId, issueId, participant),
	);
}

/** The Issue with its Type, Status, Participants, Fields, Activity, Links and linked Threads. */
export async function getIssue(
	actorKind: ProjectMemberKind,
	actorId: string,
	projectId: string,
	issueId: string,
) {
	await requireMember(actorKind, actorId, projectId);
	const found = await requireIssue(db, projectId, issueId);
	const [type] = await db
		.select()
		.from(issueType)
		.where(eq(issueType.id, found.typeId));
	const [status] = await db
		.select()
		.from(issueStatus)
		.where(eq(issueStatus.id, found.statusId));
	const participants = await participantsOf(db, issueId);
	const activity = await db
		.select()
		.from(projectEvent)
		.where(
			and(
				eq(projectEvent.projectId, projectId),
				eq(projectEvent.subjectKind, "issue"),
				eq(projectEvent.subjectId, issueId),
			),
		)
		.orderBy(asc(projectEvent.createdAt), asc(projectEvent.id));
	const fields = await db
		.select({
			id: fieldDefinition.id,
			key: fieldDefinition.key,
			name: fieldDefinition.name,
			type: fieldDefinition.type,
			options: fieldDefinition.options,
			required: issueTypeField.required,
			position: issueTypeField.position,
			value: issueFieldValue.value,
		})
		.from(issueTypeField)
		.innerJoin(fieldDefinition, eq(fieldDefinition.id, issueTypeField.fieldId))
		.leftJoin(
			issueFieldValue,
			and(
				eq(issueFieldValue.fieldId, issueTypeField.fieldId),
				eq(issueFieldValue.issueId, issueId),
			),
		)
		.where(eq(issueTypeField.issueTypeId, found.typeId))
		.orderBy(asc(issueTypeField.position), asc(fieldDefinition.name));
	const links = await db
		.select()
		.from(link)
		.where(
			and(
				eq(link.projectId, projectId),
				eq(link.subjectKind, "issue"),
				eq(link.subjectId, issueId),
			),
		)
		.orderBy(desc(link.createdAt), desc(link.id));
	const threads = await db
		.select({
			id: conversation.id,
			title: conversation.title,
			visibility: conversation.visibility,
			agentId: conversation.agentId,
			status: conversation.status,
			createdAt: conversation.createdAt,
			updatedAt: conversation.updatedAt,
		})
		.from(conversation)
		.where(
			and(
				eq(conversation.issueId, issueId),
				// the same predicate as `listThreads`: a private Thread shows only to its participants
				or(
					ne(conversation.visibility, "private"),
					sql`exists (
						select 1 from thread_participant tp
						where tp.conversation_id = ${conversation.id}
							and tp.actor_kind = ${actorKind}
							and tp.actor_id = ${actorId}
					)`,
				),
			),
		)
		.orderBy(desc(conversation.createdAt), desc(conversation.id));
	return {
		issue: found,
		type,
		status,
		participants,
		fields,
		activity,
		links,
		threads,
	};
}

export async function listIssues(
	actorKind: ProjectMemberKind,
	actorId: string,
	projectId: string,
	query: ListIssuesQuery = {},
): Promise<IssuePage> {
	await requireMember(actorKind, actorId, projectId);
	const limit = Math.min(Math.max(query.limit ?? 50, 1), MAX_LIMIT);
	const cursor = decodeCursor(query.cursor);
	const conditions: (SQL | undefined)[] = [
		eq(issue.projectId, projectId),
		query.typeId ? eq(issue.typeId, query.typeId) : undefined,
		query.statusId ? eq(issue.statusId, query.statusId) : undefined,
		query.participantKind && query.participantId
			? sql`exists (
				select 1 from issue_participant ip
				where ip.issue_id = ${issue.id}
					and ip.actor_kind = ${query.participantKind}
					and ip.actor_id = ${query.participantId}
			)`
			: undefined,
		query.q
			? sql`(${issue.title} ilike ${`%${query.q}%`} or ${issue.body} ilike ${`%${query.q}%`})`
			: undefined,
		cursor
			? sql`(${issue.updatedAt}, ${issue.id}) < (${cursor.at}::timestamp, ${cursor.id}::uuid)`
			: undefined,
	];
	const rows = await db
		.select({
			id: issue.id,
			projectId: issue.projectId,
			typeId: issue.typeId,
			title: issue.title,
			body: issue.body,
			statusId: issue.statusId,
			createdByKind: issue.createdByKind,
			createdById: issue.createdById,
			priority: issue.priority,
			dueAt: issue.dueAt,
			createdAt: issue.createdAt,
			updatedAt: issue.updatedAt,
			type: {
				id: issueType.id,
				name: issueType.name,
				icon: issueType.icon,
				color: issueType.color,
				position: issueType.position,
				isDefault: issueType.isDefault,
			},
			status: {
				id: issueStatus.id,
				name: issueStatus.name,
				type: issueStatus.type,
				position: issueStatus.position,
			},
			cursorAt: sql<string>`to_char(${issue.updatedAt}, 'YYYY-MM-DD HH24:MI:SS.US')`,
		})
		.from(issue)
		.innerJoin(issueType, eq(issueType.id, issue.typeId))
		.innerJoin(issueStatus, eq(issueStatus.id, issue.statusId))
		.where(and(...conditions))
		.orderBy(desc(issue.updatedAt), desc(issue.id))
		.limit(limit + 1);
	const page = rows.slice(0, limit);
	const last = page.at(-1);
	return {
		issues: page.map(({ cursorAt: _cursorAt, ...row }) => row),
		next:
			rows.length > limit && last
				? encodeCursor({ at: last.cursorAt, id: last.id })
				: undefined,
	};
}

/**
 * Edits an Issue: built-in fields, Type and Status, and custom Field values as a merge. Passing `null` for a Field
 * clears an optional one; a Type change re-validates the new Type's required Fields while hidden values stay.
 */
export async function updateIssue(
	actorKind: ProjectMemberKind,
	actorId: string,
	projectId: string,
	issueId: string,
	input: UpdateIssueInput,
): Promise<ProjectIssue> {
	await requireWriter(actorKind, actorId, projectId);
	return db.transaction(async (tx) => {
		const current = await requireIssue(tx, projectId, issueId);
		const changes: Partial<typeof issue.$inferInsert> = {};
		if (input.title !== undefined) changes.title = issueTitle(input.title);
		if (input.body !== undefined) changes.body = issueBody(input.body);
		if (input.priority !== undefined)
			changes.priority = issuePriority(input.priority);
		if (input.dueAt !== undefined) changes.dueAt = issueDueAt(input.dueAt);
		const type =
			input.typeId !== undefined
				? await resolveType(tx, projectId, input.typeId)
				: { id: current.typeId };
		if (input.typeId !== undefined) changes.typeId = type.id;
		if (input.statusId !== undefined) {
			changes.statusId = await resolveStatus(tx, projectId, input.statusId);
		}

		const validatesFields =
			input.fields !== undefined || type.id !== current.typeId;
		let resolvedFields: Awaited<ReturnType<typeof resolveFieldValues>> = [];
		if (validatesFields) {
			const attached = await tx
				.select({ key: fieldDefinition.key })
				.from(issueTypeField)
				.innerJoin(
					fieldDefinition,
					eq(fieldDefinition.id, issueTypeField.fieldId),
				)
				.where(eq(issueTypeField.issueTypeId, type.id));
			const keys = new Set(attached.map((field) => field.key));
			const stored = await tx
				.select({
					key: fieldDefinition.key,
					value: issueFieldValue.value,
				})
				.from(issueFieldValue)
				.innerJoin(
					fieldDefinition,
					eq(fieldDefinition.id, issueFieldValue.fieldId),
				)
				.where(eq(issueFieldValue.issueId, issueId));
			const merged: Record<string, unknown> = {};
			for (const value of stored)
				if (keys.has(value.key)) merged[value.key] = value.value;
			Object.assign(merged, input.fields ?? {});
			resolvedFields = await resolveFieldValues(type.id, merged);
		}

		// nothing to change: the current Issue, rather than an update with an empty SET
		if (!Object.keys(changes).length && input.fields === undefined)
			return current;
		changes.updatedAt = new Date();
		const [saved] = await tx
			.update(issue)
			.set(changes)
			.where(eq(issue.id, issueId))
			.returning();
		const byKey = new Map(resolvedFields.map((field) => [field.key, field]));
		for (const [key, value] of Object.entries(input.fields ?? {})) {
			const field = byKey.get(key);
			if (!field) continue;
			if (value === null) {
				await tx
					.delete(issueFieldValue)
					.where(
						and(
							eq(issueFieldValue.issueId, issueId),
							eq(issueFieldValue.fieldId, field.fieldId),
						),
					);
				continue;
			}
			await tx
				.insert(issueFieldValue)
				.values({
					issueId,
					fieldId: field.fieldId,
					value: field.value,
				})
				.onConflictDoUpdate({
					target: [issueFieldValue.issueId, issueFieldValue.fieldId],
					set: { value: field.value },
				});
		}
		if (changes.statusId !== undefined && changes.statusId !== current.statusId)
			await recordIssueEvent(
				tx,
				projectId,
				actorKind,
				actorId,
				"status_changed",
				"issue",
				issueId,
				{ from: current.statusId, to: changes.statusId },
			);
		return saved;
	});
}

/** Moves an Issue to another Status of its Project; no transition table, and no Event when it stays put. */
export async function changeStatus(
	actorKind: ProjectMemberKind,
	actorId: string,
	projectId: string,
	issueId: string,
	statusId: string,
): Promise<ProjectIssue> {
	await requireWriter(actorKind, actorId, projectId);
	return db.transaction(async (tx) => {
		const current = await requireIssue(tx, projectId, issueId);
		const status = await resolveStatus(tx, projectId, statusId);
		if (status === current.statusId) return current;
		const [saved] = await tx
			.update(issue)
			.set({ statusId: status, updatedAt: new Date() })
			.where(eq(issue.id, issueId))
			.returning();
		await recordIssueEvent(
			tx,
			projectId,
			actorKind,
			actorId,
			"status_changed",
			"issue",
			issueId,
			{ from: current.statusId, to: status },
		);
		return saved;
	});
}

/**
 * Deletes an Issue the Actor created or owns, with its Participants, Field values and Link rows, in one transaction.
 * Linked Threads stay (their `issue_id` becomes null) and Usage is untouched; Activity keeps `issue_deleted`.
 */
export async function deleteIssue(
	actorKind: ProjectMemberKind,
	actorId: string,
	projectId: string,
	issueId: string,
): Promise<void> {
	const role = await requireMember(actorKind, actorId, projectId);
	await db.transaction(async (tx) => {
		const current = await requireIssue(tx, projectId, issueId);
		const creator =
			current.createdByKind === actorKind && current.createdById === actorId;
		if (role !== "owner" && !creator)
			throw new ProjectError(
				"Only the creator or the Owner may delete this Issue",
				"project",
				"forbidden",
			);
		const [row] = await tx
			.select({ state: project.state })
			.from(project)
			.where(eq(project.id, projectId));
		if (row?.state !== "active")
			throw new ProjectError(
				"This Project is archived and read-only",
				"project",
				"archived",
			);
		await tx
			.delete(issueParticipant)
			.where(eq(issueParticipant.issueId, issueId));
		await tx
			.delete(issueFieldValue)
			.where(eq(issueFieldValue.issueId, issueId));
		await tx
			.delete(link)
			.where(
				and(
					eq(link.projectId, projectId),
					eq(link.subjectKind, "issue"),
					eq(link.subjectId, issueId),
				),
			);
		// its Inbox rows go too, so no Attention opens a deleted Issue
		await tx
			.delete(attention)
			.where(
				and(
					eq(attention.projectId, projectId),
					eq(attention.subjectKind, "issue"),
					eq(attention.subjectId, issueId),
				),
			);
		// conversation.issue_id is ON DELETE SET NULL: the Thread stays, unlinked
		await tx.delete(issue).where(eq(issue.id, issueId));
		await recordIssueEvent(
			tx,
			projectId,
			actorKind,
			actorId,
			"issue_deleted",
			"issue",
			issueId,
			{ title: current.title },
		);
	});
}

/** Removes a Participant idempotently; it changes no Status and stops no Run. */
export async function removeParticipant(
	actorKind: ProjectMemberKind,
	actorId: string,
	projectId: string,
	issueId: string,
	participant: IssueParticipantInput,
): Promise<void> {
	await requireWriter(actorKind, actorId, projectId);
	await db.transaction(async (tx) => {
		await requireIssue(tx, projectId, issueId);
		await requireParticipantMember(tx, projectId, participant);
		const [removed] = await tx
			.delete(issueParticipant)
			.where(
				and(
					eq(issueParticipant.issueId, issueId),
					eq(issueParticipant.actorKind, participant.actorKind),
					eq(issueParticipant.actorId, participant.actorId),
				),
			)
			.returning();
		if (!removed) return;
		await recordIssueEvent(
			tx,
			projectId,
			actorKind,
			actorId,
			"issue_participant_removed",
			"issue",
			issueId,
			{ actorKind: participant.actorKind, actorId: participant.actorId },
		);
	});
}

/** The Issue's Participants; any Member may read them. */
export async function listParticipants(
	actorKind: ProjectMemberKind,
	actorId: string,
	projectId: string,
	issueId: string,
) {
	await requireMember(actorKind, actorId, projectId);
	await requireIssue(db, projectId, issueId);
	return participantsOf(db, issueId);
}
