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
	message,
	type RunFailure,
	user,
	type WorkspaceMemberKind,
	workspace,
	workspaceEvent,
	workspaceMember,
} from "@orqestra/db/schema";
import {
	and,
	asc,
	desc,
	eq,
	inArray,
	isNull,
	type SQL,
	sql,
} from "drizzle-orm";
import { recordAssignedAttentionIn } from "./attention.ts";
import { resolveFieldValues } from "./fields.ts";
import { requireMember, requireWriter, WorkspaceError } from "./index.ts";
import {
	issueRefColumns,
	issueReference,
	recordIssueEvent,
	type Tx,
} from "./issue-refs.ts";
import { relationViewsForIssue } from "./relations.ts";
import { defaultStatusId } from "./statuses.ts";

/** An Issue as stored. */
export type WorkspaceIssue = typeof issue.$inferSelect;

/** A Participant an Issue may take, and an actor must be a Workspace Member to be one. */
export type IssueParticipantInput = {
	actorKind: WorkspaceMemberKind;
	actorId: string;
};

export type CreateIssueInput = {
	typeId?: string;
	title: string;
	body?: string;
	parentId?: string;
	statusId?: string;
	participantIds?: IssueParticipantInput[];
	leadUserId?: string | null;
	priority?: IssuePriority;
	dueAt?: Date | null;
	fields?: Record<string, unknown>;
};

export type UpdateIssueInput = {
	typeId?: string;
	title?: string;
	body?: string;
	parentId?: string | null;
	leadUserId?: string | null;
	priority?: IssuePriority;
	dueAt?: Date | null;
	statusId?: string;
	fields?: Record<string, unknown>;
};

export type ListIssuesQuery = {
	typeId?: string;
	statusId?: string;
	participantKind?: WorkspaceMemberKind;
	participantId?: string;
	q?: string;
	limit?: number;
	cursor?: string;
};

/** A Participant as an Issue shows it: who takes part, and how to show them. */
export type IssueParticipantView = {
	actorKind: WorkspaceMemberKind;
	actorId: string;
	addedByKind: WorkspaceMemberKind;
	addedById: string;
	createdAt: Date;
	name: string | null;
	email: string | null;
	description: string | null;
};

export type IssueWithTypeAndStatus = WorkspaceIssue & {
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
	/** The Lead as the Issue shows it: a User Member or null. */
	lead: IssueLeadView | null;
	participants: IssueParticipantView[];
	linkCount: number;
	subIssueTotal: number;
	subIssueDone: number;
};

/** The optional human Lead of an Issue, as list and detail responses carry it. */
export type IssueLeadView = {
	id: string;
	name: string | null;
	email: string | null;
};

/** A Question an Issue's Agent is waiting to have answered, with its suggested answers. */
export type IssueAgentQuestion = {
	question: string;
	suggestions: string[];
};

/** The read-only summary of an Issue's comment conversation Agent, as the Issue detail carries it. */
export type IssueAgentSummary = {
	agentId: string;
	status: (typeof conversation.$inferSelect)["status"];
	awaitingReply: boolean;
	question: IssueAgentQuestion | null;
	failure: RunFailure | null;
};

/** The `ask_user` Question an assistant message asked, if any. */
function askedQuestion(value: unknown): IssueAgentQuestion | null {
	const content = (value as { content?: unknown } | null)?.content;
	if (!Array.isArray(content)) return null;
	let asked: IssueAgentQuestion | null = null;
	for (const part of content) {
		if (!part || typeof part !== "object") continue;
		const call = part as {
			type?: unknown;
			name?: unknown;
			arguments?: unknown;
		};
		if (call.type !== "toolCall" || call.name !== "ask_user") continue;
		const args = (call.arguments ?? {}) as {
			question?: unknown;
			suggestions?: unknown;
		};
		if (typeof args.question !== "string") continue;
		asked = {
			question: args.question,
			suggestions: Array.isArray(args.suggestions)
				? args.suggestions.filter(
						(suggestion): suggestion is string =>
							typeof suggestion === "string",
					)
				: [],
		};
	}
	return asked;
}

export type IssuePage = {
	issues: IssueWithTypeAndStatus[];
	next?: string;
};

const PRIORITIES = new Set<IssuePriority>(["low", "normal", "high", "urgent"]);

const MAX_TITLE = 200;
const MAX_BODY = 20_000;
const DEFAULT_MAX_ISSUES_PER_WORKSPACE = 500;
const MAX_LIMIT = 100;
const MAX_ISSUE_DEPTH = 8;
const MAX_DIRECT_SUB_ISSUES = 100;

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

function issueTitle(raw: string): string {
	const title = raw.trim();
	if (!title)
		throw new WorkspaceError("The title is required", "title", "required");
	if (title.length > MAX_TITLE)
		throw new WorkspaceError(
			`The title is at most ${MAX_TITLE} characters`,
			"title",
			"too_long",
		);
	return title;
}

function issueBody(raw: string): string {
	if (raw.length > MAX_BODY)
		throw new WorkspaceError(
			`The body is at most ${MAX_BODY} characters`,
			"body",
			"too_long",
		);
	return raw;
}

function issuePriority(raw: IssuePriority): IssuePriority {
	if (!PRIORITIES.has(raw))
		throw new WorkspaceError(
			"The priority must be low, normal, high or urgent",
			"priority",
			"invalid_priority",
		);
	return raw;
}

function issueDueAt(raw: Date | null | undefined): Date | null | undefined {
	if (raw === undefined || raw === null) return raw;
	if (!(raw instanceof Date) || Number.isNaN(raw.getTime()))
		throw new WorkspaceError(
			"The due date must be a valid date",
			"dueAt",
			"invalid_due_at",
		);
	return raw;
}

/** The Type a new or changed Issue takes: the requested one, or the Workspace's default. */
async function resolveType(
	tx: Tx,
	workspaceId: string,
	typeId: string | undefined,
): Promise<typeof issueType.$inferSelect> {
	const [row] = await tx
		.select()
		.from(issueType)
		.where(
			typeId
				? and(eq(issueType.id, typeId), eq(issueType.workspaceId, workspaceId))
				: and(
						eq(issueType.workspaceId, workspaceId),
						eq(issueType.isDefault, true),
					),
		);
	if (!row)
		throw new WorkspaceError(
			typeId
				? "The Issue Type does not belong to this Workspace"
				: "This Workspace has no default Issue Type",
			"typeId",
			"invalid_issue_type",
		);
	return row;
}

/** A Status the Issue may take: the requested one, or the Workspace's default. */
async function resolveStatus(
	tx: Tx,
	workspaceId: string,
	statusId: string | undefined,
): Promise<string> {
	if (statusId) {
		const [row] = await tx
			.select({ id: issueStatus.id })
			.from(issueStatus)
			.where(
				and(
					eq(issueStatus.id, statusId),
					eq(issueStatus.workspaceId, workspaceId),
				),
			);
		if (!row)
			throw new WorkspaceError(
				"The Status does not belong to this Workspace",
				"statusId",
				"invalid_status",
			);
		return row.id;
	}
	const id = await defaultStatusId(workspaceId);
	if (!id)
		throw new WorkspaceError(
			"This Workspace has no Status",
			"statusId",
			"invalid_status",
		);
	return id;
}

/** Refuses a Lead who is not a User Member of the Workspace; an Agent may never be the Lead. */
async function requireLeadUser(
	tx: Executor,
	workspaceId: string,
	leadUserId: string,
): Promise<void> {
	const [row] = await tx
		.select({ actorId: workspaceMember.actorId })
		.from(workspaceMember)
		.where(
			and(
				eq(workspaceMember.workspaceId, workspaceId),
				eq(workspaceMember.actorKind, "user"),
				eq(workspaceMember.actorId, leadUserId),
			),
		);
	if (!row)
		throw new WorkspaceError(
			"The Lead must be a User Member of this Workspace",
			"leadUserId",
			"lead_invalid",
		);
}

/** Refuses a Participant who is not a Member of the Workspace. */
async function requireParticipantMember(
	tx: Tx,
	workspaceId: string,
	participant: IssueParticipantInput,
): Promise<void> {
	const [row] = await tx
		.select({ actorId: workspaceMember.actorId })
		.from(workspaceMember)
		.where(
			and(
				eq(workspaceMember.workspaceId, workspaceId),
				eq(workspaceMember.actorKind, participant.actorKind),
				eq(workspaceMember.actorId, participant.actorId),
			),
		);
	if (!row)
		throw new WorkspaceError(
			"An Issue Participant must be a Workspace Member",
			"participantIds",
			"participant_invalid",
		);
}

/** A query runner: the database, or a transaction. */
type Executor = Pick<Tx, "select">;

/** The parent Issue: missing is `not_found`, and another Workspace's is `invalid_parent`. */
async function resolveParent(
	tx: Executor,
	workspaceId: string,
	parentId: string,
): Promise<WorkspaceIssue> {
	const [row] = await tx.select().from(issue).where(eq(issue.id, parentId));
	if (!row)
		throw new WorkspaceError("Parent Issue not found", "parentId", "not_found");
	if (row.workspaceId !== workspaceId)
		throw new WorkspaceError(
			"The parent Issue does not belong to this Workspace",
			"parentId",
			"invalid_parent",
		);
	return row;
}

/** Serializes hierarchy changes in one Workspace so concurrent moves and creates cannot race past the rules. */
async function lockWorkspace(tx: Tx, workspaceId: string): Promise<void> {
	await tx
		.select({ id: workspace.id })
		.from(workspace)
		.where(eq(workspace.id, workspaceId))
		.for("update");
}

/** Refuses a parent that is the Issue itself or a descendant, or a move past the depth limit. */
async function validateParent(
	tx: Tx,
	workspaceId: string,
	parentId: string,
	movingIssueId?: string,
): Promise<WorkspaceIssue> {
	const parent = await resolveParent(tx, workspaceId, parentId);
	const { rows: ancestors } = await tx.execute<{ id: string }>(sql`
		with recursive up as (
			select id, parent_id
			from issue
			where id = ${parent.id} and workspace_id = ${workspaceId}
			union
			select i.id, i.parent_id
			from issue i
			join up on i.id = up.parent_id
		)
		select id from up
	`);
	if (movingIssueId && ancestors.some((row) => row.id === movingIssueId))
		throw new WorkspaceError(
			"An Issue cannot become a sub-issue of itself or its descendant",
			"parentId",
			"parent_cycle",
		);
	let height = 1;
	if (movingIssueId) {
		const { rows } = await tx.execute<{ height: number }>(sql`
			with recursive down as (
				select id, 1::int as depth
				from issue
				where id = ${movingIssueId} and workspace_id = ${workspaceId}
				union
				select i.id, down.depth + 1
				from issue i
				join down on i.parent_id = down.id
				where down.depth < ${MAX_ISSUE_DEPTH}
			)
			select coalesce(max(depth), 0)::int as height from down
		`);
		height = Number(rows[0]?.height ?? 1);
	}
	if (ancestors.length + height > MAX_ISSUE_DEPTH)
		throw new WorkspaceError(
			`Sub-issues can nest at most ${MAX_ISSUE_DEPTH} levels deep`,
			"parentId",
			"parent_depth",
		);
	const [{ count }] = await tx
		.select({ count: sql<number>`count(*)::int` })
		.from(issue)
		.where(
			and(eq(issue.workspaceId, workspaceId), eq(issue.parentId, parent.id)),
		);
	if (count >= MAX_DIRECT_SUB_ISSUES)
		throw new WorkspaceError(
			`An Issue can have at most ${MAX_DIRECT_SUB_ISSUES} direct sub-issues`,
			"parentId",
			"parent_limit",
		);
	return parent;
}

/** The Issue, refusing a missing or other-Workspace one as not found. */
async function requireIssue(
	tx: Executor,
	workspaceId: string,
	issueId: string,
): Promise<WorkspaceIssue> {
	const [row] = await tx
		.select()
		.from(issue)
		.where(and(eq(issue.id, issueId), eq(issue.workspaceId, workspaceId)));
	if (!row) throw new WorkspaceError("Issue not found", "issueId", "not_found");
	return row;
}

const participantColumns = {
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
};

/** The Participants of one or more Issues, with the Issue each belongs to. */
function participantsOf(tx: Executor, issueIds: string[]) {
	return tx
		.select({ issueId: issueParticipant.issueId, ...participantColumns })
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
		.where(inArray(issueParticipant.issueId, issueIds))
		.orderBy(
			asc(issueParticipant.issueId),
			asc(issueParticipant.createdAt),
			asc(issueParticipant.actorKind),
			asc(issueParticipant.actorId),
		);
}

/**
 * Adds a Participant inside the caller's transaction, idempotently: an existing Participant is returned and writes no
 * Event. Only an Owner or Editor may add, and the Participant must be a Workspace Member.
 */
export async function addParticipantIn(
	tx: Tx,
	actorKind: WorkspaceMemberKind,
	actorId: string,
	workspaceId: string,
	issueId: string,
	participant: IssueParticipantInput,
): Promise<typeof issueParticipant.$inferSelect> {
	await requireWriter(actorKind, actorId, workspaceId);
	await requireIssue(tx, workspaceId, issueId);
	await requireParticipantMember(tx, workspaceId, participant);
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
		workspaceId,
		actorKind,
		actorId,
		"issue_participant_added",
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
	actorKind: WorkspaceMemberKind,
	actorId: string,
	workspaceId: string,
	input: CreateIssueInput,
): Promise<WorkspaceIssue> {
	await requireWriter(actorKind, actorId, workspaceId);
	const title = issueTitle(input.title);
	const body = issueBody(input.body ?? "");
	let parent: WorkspaceIssue | undefined;
	if (input.parentId !== undefined) {
		await lockWorkspace(tx, workspaceId);
		parent = await validateParent(tx, workspaceId, input.parentId);
	}
	const priority = issuePriority(
		input.priority ?? parent?.priority ?? "normal",
	);
	const dueAt = issueDueAt(input.dueAt);
	const type = await resolveType(
		tx,
		workspaceId,
		input.typeId ?? parent?.typeId,
	);
	const statusId = await resolveStatus(tx, workspaceId, input.statusId);
	const resolvedFields = await resolveFieldValues(type.id, input.fields ?? {});
	const leadUserId = input.leadUserId ?? null;
	if (leadUserId !== null) await requireLeadUser(tx, workspaceId, leadUserId);

	const [stored] = await tx
		.select({ max: limits.maxIssuesPerWorkspace })
		.from(limits);
	const [{ count }] = await tx
		.select({ count: sql<number>`count(*)::int` })
		.from(issue)
		.where(eq(issue.workspaceId, workspaceId));
	const max = stored?.max ?? DEFAULT_MAX_ISSUES_PER_WORKSPACE;
	if (count >= max)
		throw new WorkspaceError(
			"This Workspace has reached its Issue limit",
			"workspace",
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
		await requireParticipantMember(tx, workspaceId, participant);
		participants.push(participant);
	}

	// the counter row update locks the Workspace, so concurrent creates take consecutive numbers; a rollback returns it
	const [counter] = await tx
		.update(workspace)
		.set({
			issueCounter: sql`${workspace.issueCounter} + 1`,
			// creating an Issue does not touch the Workspace's own updated_at
			updatedAt: workspace.updatedAt,
		})
		.where(eq(workspace.id, workspaceId))
		.returning({ number: workspace.issueCounter });
	const [created] = await tx
		.insert(issue)
		.values({
			workspaceId,
			number: counter.number,
			parentId: parent?.id ?? null,
			typeId: type.id,
			title,
			body,
			statusId,
			createdByKind: actorKind,
			createdById: actorId,
			leadUserId,
			priority,
			dueAt: dueAt ?? null,
		})
		.returning();
	await recordIssueEvent(
		tx,
		workspaceId,
		actorKind,
		actorId,
		"issue_created",
		created.id,
		{
			title,
			typeId: type.id,
			statusId,
			...(parent ? { parentId: parent.id } : {}),
		},
	);
	if (leadUserId !== null) {
		await recordIssueEvent(
			tx,
			workspaceId,
			actorKind,
			actorId,
			"issue_lead_changed",
			created.id,
			{ previous: null, next: leadUserId },
		);
		await recordAssignedAttentionIn(
			tx,
			{ actorKind: "user", actorId: leadUserId },
			{ workspaceId, issueId: created.id },
			{ actorKind, actorId },
		);
	}
	for (const participant of participants)
		await addParticipantIn(
			tx,
			actorKind,
			actorId,
			workspaceId,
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
	return created;
}

/** Creates an Issue as its own transaction. */
export async function createIssue(
	actorKind: WorkspaceMemberKind,
	actorId: string,
	workspaceId: string,
	input: CreateIssueInput,
): Promise<WorkspaceIssue> {
	return db.transaction((tx) =>
		createIssueIn(tx, actorKind, actorId, workspaceId, input),
	);
}

/** Adds a Participant to an Issue as its own transaction. */
export async function addParticipant(
	actorKind: WorkspaceMemberKind,
	actorId: string,
	workspaceId: string,
	issueId: string,
	participant: IssueParticipantInput,
): Promise<typeof issueParticipant.$inferSelect> {
	return db.transaction((tx) =>
		addParticipantIn(tx, actorKind, actorId, workspaceId, issueId, participant),
	);
}

/** The Question the conversation's last assistant message asked, when it asked one. */
async function lastAskedQuestion(conversationId: string) {
	const [last] = await db
		.select({ message: message.message })
		.from(message)
		.where(
			and(
				eq(message.conversationId, conversationId),
				eq(message.authorKind, "agent"),
				sql`${message.message}->>'role' = 'assistant'`,
			),
		)
		.orderBy(desc(message.id))
		.limit(1);
	return last ? askedQuestion(last.message) : null;
}

/** The Issue with its Type, Status, Participants, Fields, Activity and Links. */
export async function getIssue(
	actorKind: WorkspaceMemberKind,
	actorId: string,
	workspaceId: string,
	issueId: string,
) {
	await requireMember(actorKind, actorId, workspaceId);
	const found = await requireIssue(db, workspaceId, issueId);
	const [type] = await db
		.select()
		.from(issueType)
		.where(eq(issueType.id, found.typeId));
	const [status] = await db
		.select()
		.from(issueStatus)
		.where(eq(issueStatus.id, found.statusId));
	const issueRecordId = found.id;
	const participants = (await participantsOf(db, [issueRecordId])).map(
		({ issueId: _issueId, ...participant }) => participant,
	);
	const activity = await db
		.select()
		.from(workspaceEvent)
		.where(
			and(
				eq(workspaceEvent.workspaceId, workspaceId),
				eq(workspaceEvent.subjectKind, "issue"),
				eq(workspaceEvent.subjectId, issueRecordId),
			),
		)
		.orderBy(asc(workspaceEvent.createdAt), asc(workspaceEvent.id));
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
				eq(link.workspaceId, workspaceId),
				eq(link.subjectKind, "issue"),
				eq(link.subjectId, issueRecordId),
			),
		)
		.orderBy(desc(link.createdAt), desc(link.id));
	const subIssues = await db
		.select(issueRefColumns)
		.from(issue)
		.innerJoin(issueType, eq(issueType.id, issue.typeId))
		.innerJoin(issueStatus, eq(issueStatus.id, issue.statusId))
		.where(
			and(
				eq(issue.workspaceId, workspaceId),
				eq(issue.parentId, issueRecordId),
			),
		)
		.orderBy(asc(issue.number));
	const parent = found.parentId
		? await issueReference(db, workspaceId, found.parentId)
		: null;
	const [leadUser] = found.leadUserId
		? await db
				.select({ id: user.id, name: user.name, email: user.email })
				.from(user)
				.where(eq(user.id, found.leadUserId))
		: [];
	const lead: IssueLeadView | null = found.leadUserId
		? {
				id: found.leadUserId,
				name: leadUser?.name ?? null,
				email: leadUser?.email ?? null,
			}
		: null;
	const relations = await relationViewsForIssue(workspaceId, issueRecordId);
	const [conv] = await db
		.select({
			id: conversation.id,
			agentId: conversation.agentId,
			status: conversation.status,
			failure: conversation.failure,
			awaitingReply: conversation.awaitingReply,
		})
		.from(conversation)
		.where(
			and(
				eq(conversation.issueId, issueRecordId),
				eq(conversation.workspaceId, workspaceId),
				isNull(conversation.parentId),
			),
		)
		.limit(1);
	const agentSummary: IssueAgentSummary | null = conv?.agentId
		? {
				agentId: conv.agentId,
				status: conv.status,
				awaitingReply: conv.awaitingReply,
				question: conv.awaitingReply ? await lastAskedQuestion(conv.id) : null,
				failure: conv.status === "failed" ? (conv.failure ?? "error") : null,
			}
		: null;
	return {
		issue: found,
		lead,
		parent,
		subIssues,
		relations,
		progress: {
			total: subIssues.length,
			done: subIssues.filter((subIssue) => subIssue.status.type === "done")
				.length,
		},
		agentSummary,
		type,
		status,
		participants,
		fields,
		activity,
		links,
	};
}

export async function listIssues(
	actorKind: WorkspaceMemberKind,
	actorId: string,
	workspaceId: string,
	query: ListIssuesQuery = {},
): Promise<IssuePage> {
	await requireMember(actorKind, actorId, workspaceId);
	const limit = Math.min(Math.max(query.limit ?? 50, 1), MAX_LIMIT);
	const cursor = decodeCursor(query.cursor);
	const conditions: (SQL | undefined)[] = [
		eq(issue.workspaceId, workspaceId),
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
			workspaceId: issue.workspaceId,
			number: issue.number,
			parentId: issue.parentId,
			leadUserId: issue.leadUserId,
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
			leadName: user.name,
			leadEmail: user.email,
			cursorAt: sql<string>`to_char(${issue.updatedAt}, 'YYYY-MM-DD HH24:MI:SS.US')`,
		})
		.from(issue)
		.innerJoin(issueType, eq(issueType.id, issue.typeId))
		.innerJoin(issueStatus, eq(issueStatus.id, issue.statusId))
		.leftJoin(user, eq(user.id, issue.leadUserId))
		.where(and(...conditions))
		.orderBy(desc(issue.updatedAt), desc(issue.id))
		.limit(limit + 1);
	const page = rows.slice(0, limit);
	const last = page.at(-1);
	// one query for the page's Participants and one for its Link counts, not one each per Issue
	const ids = page.map((row) => row.id);
	const participantsByIssue = new Map<string, IssueParticipantView[]>();
	const linkCountByIssue = new Map<string, number>();
	const subIssueCountsByParent = new Map<
		string,
		{ total: number; done: number }
	>();
	if (ids.length) {
		for (const { issueId, ...participant } of await participantsOf(db, ids)) {
			const list = participantsByIssue.get(issueId);
			if (list) list.push(participant);
			else participantsByIssue.set(issueId, [participant]);
		}
		const linkCounts = await db
			.select({ issueId: link.subjectId, count: sql<number>`count(*)::int` })
			.from(link)
			.where(
				and(
					eq(link.workspaceId, workspaceId),
					eq(link.subjectKind, "issue"),
					inArray(link.subjectId, ids),
				),
			)
			.groupBy(link.subjectId);
		for (const { issueId, count } of linkCounts)
			linkCountByIssue.set(issueId, count);
		const subIssueCounts = await db
			.select({
				parentId: issue.parentId,
				total: sql<number>`count(*)::int`,
				done: sql<number>`(count(*) filter (where ${issueStatus.type} = 'done'))::int`,
			})
			.from(issue)
			.innerJoin(issueStatus, eq(issueStatus.id, issue.statusId))
			.where(
				and(eq(issue.workspaceId, workspaceId), inArray(issue.parentId, ids)),
			)
			.groupBy(issue.parentId);
		for (const { parentId, total, done } of subIssueCounts)
			if (parentId) subIssueCountsByParent.set(parentId, { total, done });
	}
	const issues: IssueWithTypeAndStatus[] = page.map(
		({ cursorAt: _cursorAt, leadName, leadEmail, ...row }) => {
			const subIssueCounts = subIssueCountsByParent.get(row.id);
			return {
				...row,
				lead: row.leadUserId
					? {
							id: row.leadUserId,
							name: leadName ?? null,
							email: leadEmail ?? null,
						}
					: null,
				participants: participantsByIssue.get(row.id) ?? [],
				linkCount: linkCountByIssue.get(row.id) ?? 0,
				subIssueTotal: subIssueCounts?.total ?? 0,
				subIssueDone: subIssueCounts?.done ?? 0,
			};
		},
	);
	return {
		issues,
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
	actorKind: WorkspaceMemberKind,
	actorId: string,
	workspaceId: string,
	issueId: string,
	input: UpdateIssueInput,
): Promise<WorkspaceIssue> {
	await requireWriter(actorKind, actorId, workspaceId);
	return db.transaction(async (tx) => {
		let current = await requireIssue(tx, workspaceId, issueId);
		const changes: Partial<typeof issue.$inferInsert> = {};
		if (input.title !== undefined) changes.title = issueTitle(input.title);
		if (input.body !== undefined) changes.body = issueBody(input.body);
		if (input.priority !== undefined)
			changes.priority = issuePriority(input.priority);
		if (input.dueAt !== undefined) changes.dueAt = issueDueAt(input.dueAt);
		let parentChanged = false;
		let nextParentId: string | null = null;
		let leadChanged = false;
		let nextLeadUserId: string | null = null;
		if (input.leadUserId !== undefined) {
			const requested = input.leadUserId;
			if (requested !== current.leadUserId) {
				if (requested !== null)
					await requireLeadUser(tx, workspaceId, requested);
				changes.leadUserId = requested;
				nextLeadUserId = requested;
				leadChanged = true;
			}
		}
		if (input.parentId !== undefined) {
			const requested = input.parentId;
			const requestedChange =
				requested === null
					? current.parentId !== null
					: requested.toLowerCase() !== current.parentId;
			if (requestedChange) {
				await lockWorkspace(tx, workspaceId);
				// another transaction may have moved the Issue while this one waited for the Workspace
				current = await requireIssue(tx, workspaceId, current.id);
				if (requested === null) {
					if (current.parentId !== null) {
						changes.parentId = null;
						nextParentId = null;
						parentChanged = true;
					}
				} else if (requested.toLowerCase() !== current.parentId) {
					const parent = await validateParent(
						tx,
						workspaceId,
						requested,
						current.id,
					);
					if (parent.id !== current.parentId) {
						changes.parentId = parent.id;
						nextParentId = parent.id;
						parentChanged = true;
					}
				}
			}
		}
		const type =
			input.typeId !== undefined
				? await resolveType(tx, workspaceId, input.typeId)
				: { id: current.typeId };
		if (input.typeId !== undefined) changes.typeId = type.id;
		if (input.statusId !== undefined) {
			changes.statusId = await resolveStatus(tx, workspaceId, input.statusId);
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
			.where(eq(issue.id, current.id))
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
							eq(issueFieldValue.issueId, current.id),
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
				workspaceId,
				actorKind,
				actorId,
				"status_changed",
				current.id,
				{ from: current.statusId, to: changes.statusId },
			);
		if (parentChanged)
			await recordIssueEvent(
				tx,
				workspaceId,
				actorKind,
				actorId,
				"issue_parent_changed",
				current.id,
				{ from: current.parentId, to: nextParentId },
			);
		if (leadChanged) {
			await recordIssueEvent(
				tx,
				workspaceId,
				actorKind,
				actorId,
				"issue_lead_changed",
				current.id,
				{ previous: current.leadUserId, next: nextLeadUserId },
			);
			if (nextLeadUserId !== null)
				await recordAssignedAttentionIn(
					tx,
					{ actorKind: "user", actorId: nextLeadUserId },
					{ workspaceId, issueId: current.id },
					{ actorKind, actorId },
				);
		}
		return saved;
	});
}

/** Moves an Issue to another Status of its Workspace; no transition table, and no Event when it stays put. */
export async function changeStatus(
	actorKind: WorkspaceMemberKind,
	actorId: string,
	workspaceId: string,
	issueId: string,
	statusId: string,
): Promise<WorkspaceIssue> {
	await requireWriter(actorKind, actorId, workspaceId);
	return db.transaction(async (tx) => {
		const current = await requireIssue(tx, workspaceId, issueId);
		const status = await resolveStatus(tx, workspaceId, statusId);
		if (status === current.statusId) return current;
		const [saved] = await tx
			.update(issue)
			.set({ statusId: status, updatedAt: new Date() })
			.where(eq(issue.id, issueId))
			.returning();
		await recordIssueEvent(
			tx,
			workspaceId,
			actorKind,
			actorId,
			"status_changed",
			current.id,
			{ from: current.statusId, to: status },
		);
		return saved;
	});
}

/**
 * Deletes an Issue the Actor created or owns, with its Participants, Field values and Link rows, in one transaction.
 * Its hidden comment Conversation and comments cascade with it; Usage is untouched and Activity keeps `issue_deleted`.
 */
export async function deleteIssue(
	actorKind: WorkspaceMemberKind,
	actorId: string,
	workspaceId: string,
	issueId: string,
): Promise<void> {
	const role = await requireMember(actorKind, actorId, workspaceId);
	await db.transaction(async (tx) => {
		const current = await requireIssue(tx, workspaceId, issueId);
		const creator =
			current.createdByKind === actorKind && current.createdById === actorId;
		if (role !== "owner" && !creator)
			throw new WorkspaceError(
				"Only the creator or the Owner may delete this Issue",
				"workspace",
				"forbidden",
			);
		const [row] = await tx
			.select({ state: workspace.state })
			.from(workspace)
			.where(eq(workspace.id, workspaceId));
		if (row?.state !== "active")
			throw new WorkspaceError(
				"This Workspace is archived and read-only",
				"workspace",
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
					eq(link.workspaceId, workspaceId),
					eq(link.subjectKind, "issue"),
					eq(link.subjectId, current.id),
				),
			);
		// its Inbox rows go too, so no Attention opens a deleted Issue
		await tx
			.delete(attention)
			.where(
				and(
					eq(attention.workspaceId, workspaceId),
					eq(attention.subjectKind, "issue"),
					eq(attention.subjectId, issueId),
				),
			);
		// its hidden comment Conversation and comments cascade with it
		await tx.delete(issue).where(eq(issue.id, issueId));
		await recordIssueEvent(
			tx,
			workspaceId,
			actorKind,
			actorId,
			"issue_deleted",
			current.id,
			{ title: current.title },
		);
	});
}

/** Removes a Participant idempotently; it changes no Status and stops no Run. */
export async function removeParticipant(
	actorKind: WorkspaceMemberKind,
	actorId: string,
	workspaceId: string,
	issueId: string,
	participant: IssueParticipantInput,
): Promise<void> {
	await requireWriter(actorKind, actorId, workspaceId);
	await db.transaction(async (tx) => {
		await requireIssue(tx, workspaceId, issueId);
		await requireParticipantMember(tx, workspaceId, participant);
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
			workspaceId,
			actorKind,
			actorId,
			"issue_participant_removed",
			issueId,
			{ actorKind: participant.actorKind, actorId: participant.actorId },
		);
	});
}

/** The Issue's Participants; any Member may read them. */
export async function listParticipants(
	actorKind: WorkspaceMemberKind,
	actorId: string,
	workspaceId: string,
	issueId: string,
) {
	await requireMember(actorKind, actorId, workspaceId);
	await requireIssue(db, workspaceId, issueId);
	return (await participantsOf(db, [issueId])).map(
		({ issueId: _issueId, ...participant }) => participant,
	);
}
