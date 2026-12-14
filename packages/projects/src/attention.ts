import { db } from "@orqestra/db";
import {
	type AttentionReason,
	attention,
	conversation,
	issue,
	issueParticipant,
	message,
	type ProjectMemberKind,
	projectMember,
	threadParticipant,
} from "@orqestra/db/schema";
import {
	and,
	desc,
	eq,
	inArray,
	isNotNull,
	isNull,
	type SQL,
	sql,
} from "drizzle-orm";
import { ProjectError, requireMember } from "./index.ts";

export type { AttentionReason };

/** One Inbox row as stored. */
export type Attention = typeof attention.$inferSelect;

/** What an Attention is about; the Thread and message are only navigation context. */
export type AttentionSubjectKind = "thread" | "issue" | "message";

export type RecordAttentionInput = {
	projectId: string;
	reason: AttentionReason;
	subjectKind: AttentionSubjectKind;
	subjectId: string;
	conversationId?: string;
	messageId?: number;
	actorKind: ProjectMemberKind | "system";
	actorId: string;
};

export type ListAttentionQuery = {
	projectId?: string;
	reason?: AttentionReason;
	unread?: boolean;
	cursor?: string;
	limit?: number;
};

/** One Inbox row as the list shows it, with the Issue its Conversation comments on. */
export type AttentionRow = Attention & {
	/** The Issue the Conversation is the hidden comment feed of; null when it is not one. */
	issueId: string | null;
};

export type AttentionPage = {
	items: AttentionRow[];
	next?: string;
};

const MAX_LIMIT = 100;

const REASONS = new Set<AttentionReason>([
	"mention",
	"reply",
	"assigned",
	"question",
	"run_failed",
	"thread_invite",
]);

const SUBJECT_KINDS = new Set<AttentionSubjectKind>([
	"thread",
	"issue",
	"message",
]);

const ACTOR_KINDS = new Set<ProjectMemberKind | "system">([
	"user",
	"agent",
	"system",
]);

/** `(created_at, id)` of the last Attention, as Postgres wrote it, kept opaque and microsecond-precise. */
const encodeCursor = (row: { at: string; id: string }) =>
	Buffer.from(JSON.stringify(row)).toString("base64url");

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

/** Whether the User is on a private Thread's participant list. */
async function requireParticipant(
	userId: string,
	conversationId: string,
): Promise<void> {
	const [participant] = await db
		.select({ actorId: threadParticipant.actorId })
		.from(threadParticipant)
		.where(
			and(
				eq(threadParticipant.conversationId, conversationId),
				eq(threadParticipant.actorKind, "user"),
				eq(threadParticipant.actorId, userId),
			),
		);
	if (!participant)
		throw new ProjectError("Subject not found", "subjectId", "not_found");
}

/** Refuses a subject outside the target User's Project, as missing. */
async function requireVisibleSubject(
	userId: string,
	projectId: string,
	subjectKind: AttentionSubjectKind,
	subjectId: string,
): Promise<void> {
	if (subjectKind === "issue") {
		const [row] = await db
			.select({ id: issue.id })
			.from(issue)
			.where(and(eq(issue.id, subjectId), eq(issue.projectId, projectId)));
		if (!row)
			throw new ProjectError("Subject not found", "subjectId", "not_found");
		return;
	}
	if (subjectKind === "thread") {
		const [thread] = await db
			.select({ visibility: conversation.visibility })
			.from(conversation)
			.where(
				and(
					eq(conversation.id, subjectId),
					eq(conversation.projectId, projectId),
					isNull(conversation.parentId),
				),
			);
		if (!thread)
			throw new ProjectError("Subject not found", "subjectId", "not_found");
		if (thread.visibility === "private")
			await requireParticipant(userId, subjectId);
		return;
	}
	if (!/^\d+$/.test(subjectId))
		throw new ProjectError("Subject not found", "subjectId", "not_found");
	const [found] = await db
		.select({
			conversationId: conversation.id,
			visibility: conversation.visibility,
		})
		.from(message)
		.innerJoin(conversation, eq(conversation.id, message.conversationId))
		.where(
			and(
				eq(message.id, Number(subjectId)),
				eq(conversation.projectId, projectId),
				isNull(conversation.parentId),
			),
		);
	if (!found)
		throw new ProjectError("Subject not found", "subjectId", "not_found");
	if (found.visibility === "private")
		await requireParticipant(userId, found.conversationId);
}

/**
 * Writes one Inbox row for a Project Member, unless the same `(reason, subject)` is already unread for them.
 * Returns the inserted row, or `undefined` when an unread duplicate already exists. Attention is a projection:
 * it changes no other object.
 */
export async function recordAttention(
	userId: string,
	input: RecordAttentionInput,
): Promise<Attention | undefined> {
	if (!REASONS.has(input.reason))
		throw new ProjectError("Unknown Attention reason", "reason", "invalid");
	if (!SUBJECT_KINDS.has(input.subjectKind))
		throw new ProjectError(
			"Unknown Attention subject kind",
			"subjectKind",
			"invalid",
		);
	if (!ACTOR_KINDS.has(input.actorKind))
		throw new ProjectError(
			"Unknown Attention actor kind",
			"actorKind",
			"invalid",
		);
	await requireMember("user", userId, input.projectId);
	await requireVisibleSubject(
		userId,
		input.projectId,
		input.subjectKind,
		input.subjectId,
	);
	const { rows } = await db.execute<{ id: string }>(sql`
		insert into attention
			(user_id, project_id, reason, subject_kind, subject_id, conversation_id, message_id, actor_kind, actor_id, created_at)
		select
			${userId}, ${input.projectId}::uuid, ${input.reason}, ${input.subjectKind}, ${input.subjectId},
			${input.conversationId ?? null}::uuid, ${input.messageId ?? null}::bigint,
			${input.actorKind}, ${input.actorId}, clock_timestamp()
		where not exists (
			select 1 from attention
			where user_id = ${userId}
				and reason = ${input.reason}
				and subject_kind = ${input.subjectKind}
				and subject_id = ${input.subjectId}
				and read_at is null
		)
		returning id
	`);
	const id = rows[0]?.id;
	if (!id) return undefined;
	const [created] = await db
		.select()
		.from(attention)
		.where(eq(attention.id, id));
	return created;
}

/** The message an Attention points at, and the Thread to navigate to. */
export type MessageAttentionContext = {
	projectId: string;
	conversationId: string;
	messageId: number;
};

/** Who caused an Attention; `system` covers a Run ending on its own. */
export type AttentionActor = {
	actorKind: ProjectMemberKind | "system";
	actorId: string;
};

/** Notifies one User that a message names them. An Agent mention wakes the Agent instead. */
export async function recordMentionAttention(
	userId: string,
	context: MessageAttentionContext,
	actor: AttentionActor,
): Promise<void> {
	await recordAttention(userId, {
		projectId: context.projectId,
		reason: "mention",
		subjectKind: "message",
		subjectId: String(context.messageId),
		conversationId: context.conversationId,
		messageId: context.messageId,
		actorKind: actor.actorKind,
		actorId: actor.actorId,
	});
}

/**
 * Notifies the people a reply addresses: a private Thread's User participants, or a project Thread's User authors.
 * The sender is skipped, and an Agent author gets no Inbox row.
 */
export async function recordReplyAttention(
	context: MessageAttentionContext,
	sender: AttentionActor,
): Promise<void> {
	const [thread] = await db
		.select({ visibility: conversation.visibility })
		.from(conversation)
		.where(
			and(
				eq(conversation.id, context.conversationId),
				eq(conversation.projectId, context.projectId),
				isNull(conversation.parentId),
			),
		);
	if (!thread)
		throw new ProjectError("Thread not found", "conversationId", "not_found");

	const recipients = new Set<string>();
	if (thread.visibility === "private") {
		const rows = await db
			.select({ actorId: threadParticipant.actorId })
			.from(threadParticipant)
			.innerJoin(
				projectMember,
				and(
					eq(projectMember.projectId, context.projectId),
					eq(projectMember.actorKind, "user"),
					eq(projectMember.actorId, threadParticipant.actorId),
				),
			)
			.where(
				and(
					eq(threadParticipant.conversationId, context.conversationId),
					eq(threadParticipant.actorKind, "user"),
				),
			);
		for (const row of rows) recipients.add(row.actorId);
	} else {
		const rows = await db
			.selectDistinct({ authorId: message.authorId })
			.from(message)
			.innerJoin(
				projectMember,
				and(
					eq(projectMember.projectId, context.projectId),
					eq(projectMember.actorKind, "user"),
					eq(projectMember.actorId, message.authorId),
				),
			)
			.where(
				and(
					eq(message.conversationId, context.conversationId),
					eq(message.authorKind, "user"),
					isNotNull(message.authorId),
				),
			);
		for (const row of rows) if (row.authorId) recipients.add(row.authorId);
	}

	for (const userId of recipients) {
		if (sender.actorKind === "user" && sender.actorId === userId) continue;
		await recordAttention(userId, {
			projectId: context.projectId,
			reason: "reply",
			subjectKind: "message",
			subjectId: String(context.messageId),
			conversationId: context.conversationId,
			messageId: context.messageId,
			actorKind: sender.actorKind,
			actorId: sender.actorId,
		});
	}
}

/** The Issue an Attention is about. */
export type IssueAttentionContext = {
	projectId: string;
	issueId: string;
};

/** Notifies a User added as an Issue Participant; an Agent Participant is woken instead, not Inboxed. */
export async function recordAssignedAttention(
	participant: { actorKind: ProjectMemberKind; actorId: string },
	context: IssueAttentionContext,
	actor: AttentionActor,
): Promise<void> {
	if (participant.actorKind !== "user") return;
	await recordAttention(participant.actorId, {
		projectId: context.projectId,
		reason: "assigned",
		subjectKind: "issue",
		subjectId: context.issueId,
		actorKind: actor.actorKind,
		actorId: actor.actorId,
	});
}

/** What a Question or a failed Run needs to find everyone who should hear about it. */
export type AgentAttentionInput = {
	projectId: string;
	reason: "question" | "run_failed";
	subjectKind: "thread" | "issue";
	subjectId: string;
	conversationId: string;
	messageId?: number;
	agentId: string;
};

/**
 * Notifies the Sponsor, the Run's User starter, the linked Issue's User Participants and a private Thread's User
 * participants that an Agent asked a Question or failed. The Agent is the actor; Agents have no Inbox.
 */
export async function recordAgentAttention(
	input: AgentAttentionInput,
): Promise<void> {
	if (input.reason !== "question" && input.reason !== "run_failed")
		throw new ProjectError("Unknown Attention reason", "reason", "invalid");
	if (input.subjectKind !== "thread" && input.subjectKind !== "issue")
		throw new ProjectError(
			"An Agent Attention is about a Thread or an Issue",
			"subjectKind",
			"invalid",
		);
	const [thread] = await db
		.select({
			id: conversation.id,
			visibility: conversation.visibility,
			actorId: conversation.actorId,
			issueId: conversation.issueId,
		})
		.from(conversation)
		.where(
			and(
				eq(conversation.id, input.conversationId),
				eq(conversation.projectId, input.projectId),
				isNull(conversation.parentId),
			),
		);
	if (!thread)
		throw new ProjectError("Thread not found", "conversationId", "not_found");
	if (input.subjectKind === "thread" && input.subjectId !== thread.id)
		throw new ProjectError("Subject not found", "subjectId", "not_found");

	let linkedIssueId: string | null = null;
	if (input.subjectKind === "issue") {
		const [found] = await db
			.select({ id: issue.id })
			.from(issue)
			.where(
				and(
					eq(issue.id, input.subjectId),
					eq(issue.projectId, input.projectId),
				),
			);
		if (!found)
			throw new ProjectError("Subject not found", "subjectId", "not_found");
		linkedIssueId = found.id;
	} else {
		linkedIssueId = thread.issueId;
	}

	const recipients = new Set<string>();
	const [sponsor] = await db
		.select({ sponsorUserId: projectMember.sponsorUserId })
		.from(projectMember)
		.where(
			and(
				eq(projectMember.projectId, input.projectId),
				eq(projectMember.actorKind, "agent"),
				eq(projectMember.actorId, input.agentId),
			),
		);
	if (sponsor?.sponsorUserId) recipients.add(sponsor.sponsorUserId);
	if (thread.actorId) recipients.add(thread.actorId);
	if (linkedIssueId) {
		const rows = await db
			.select({ actorId: issueParticipant.actorId })
			.from(issueParticipant)
			.where(
				and(
					eq(issueParticipant.issueId, linkedIssueId),
					eq(issueParticipant.actorKind, "user"),
				),
			);
		for (const row of rows) recipients.add(row.actorId);
	}
	if (thread.visibility === "private") {
		const rows = await db
			.select({ actorId: threadParticipant.actorId })
			.from(threadParticipant)
			.where(
				and(
					eq(threadParticipant.conversationId, thread.id),
					eq(threadParticipant.actorKind, "user"),
				),
			);
		for (const row of rows) recipients.add(row.actorId);
	}

	// only current User Members receive an Inbox row
	const members = recipients.size
		? await db
				.select({ actorId: projectMember.actorId })
				.from(projectMember)
				.where(
					and(
						eq(projectMember.projectId, input.projectId),
						eq(projectMember.actorKind, "user"),
						inArray(projectMember.actorId, [...recipients]),
					),
				)
		: [];
	for (const { actorId } of members) {
		try {
			await recordAttention(actorId, {
				projectId: input.projectId,
				reason: input.reason,
				subjectKind: input.subjectKind,
				subjectId: input.subjectId,
				conversationId: input.conversationId,
				messageId: input.messageId,
				actorKind: "agent",
				actorId: input.agentId,
			});
		} catch (error) {
			// a recipient who cannot see a private subject is not told it exists
			if (error instanceof ProjectError && error.code === "not_found") continue;
			throw error;
		}
	}
}

/** The Thread an Attention is about, and where to open it. */
export type ThreadAttentionContext = {
	projectId: string;
	conversationId: string;
};

/** Notifies a User invited into a private Thread. */
export async function recordThreadInviteAttention(
	userId: string,
	context: ThreadAttentionContext,
	actor: AttentionActor,
): Promise<void> {
	await recordAttention(userId, {
		projectId: context.projectId,
		reason: "thread_invite",
		subjectKind: "thread",
		subjectId: context.conversationId,
		conversationId: context.conversationId,
		actorKind: actor.actorKind,
		actorId: actor.actorId,
	});
}

/** One User's Inbox, newest first, page by page with an opaque cursor; filters never reach another User's rows. */
export async function listAttention(
	userId: string,
	query: ListAttentionQuery = {},
): Promise<AttentionPage> {
	const limit = Math.min(Math.max(query.limit ?? 50, 1), MAX_LIMIT);
	const cursor = decodeCursor(query.cursor);
	const conditions: (SQL | undefined)[] = [
		eq(attention.userId, userId),
		query.projectId ? eq(attention.projectId, query.projectId) : undefined,
		query.reason ? eq(attention.reason, query.reason) : undefined,
		query.unread === true
			? isNull(attention.readAt)
			: query.unread === false
				? isNotNull(attention.readAt)
				: undefined,
		cursor
			? sql`(${attention.createdAt}, ${attention.id}) < (${cursor.at}::timestamptz, ${cursor.id}::uuid)`
			: undefined,
	];
	const rows = await db
		.select({
			id: attention.id,
			userId: attention.userId,
			projectId: attention.projectId,
			reason: attention.reason,
			subjectKind: attention.subjectKind,
			subjectId: attention.subjectId,
			conversationId: attention.conversationId,
			messageId: attention.messageId,
			actorKind: attention.actorKind,
			actorId: attention.actorId,
			readAt: attention.readAt,
			createdAt: attention.createdAt,
			issueId: conversation.issueId,
			cursorAt: sql<string>`to_char(${attention.createdAt}, 'YYYY-MM-DD HH24:MI:SS.US')`,
		})
		.from(attention)
		.leftJoin(conversation, eq(conversation.id, attention.conversationId))
		.where(and(...conditions))
		.orderBy(desc(attention.createdAt), desc(attention.id))
		.limit(limit + 1);
	const page = rows.slice(0, limit);
	const last = page.at(-1);
	return {
		items: page.map(({ cursorAt: _cursorAt, ...row }) => row),
		next:
			rows.length > limit && last
				? encodeCursor({ at: last.cursorAt, id: last.id })
				: undefined,
	};
}

/** Marks one of this User's rows read; another User's row is untouched, so nothing is disclosed. */
export async function markAttentionRead(
	userId: string,
	id: string,
): Promise<Attention | undefined> {
	const [row] = await db
		.update(attention)
		.set({ readAt: sql`now()` })
		.where(
			and(
				eq(attention.id, id),
				eq(attention.userId, userId),
				isNull(attention.readAt),
			),
		)
		.returning();
	return row;
}

/** Marks this User's matching unread rows read, returning how many changed. */
export async function markAllAttentionRead(
	userId: string,
	filter: { projectId?: string; reason?: AttentionReason } = {},
): Promise<number> {
	const marked = await db
		.update(attention)
		.set({ readAt: sql`now()` })
		.where(
			and(
				eq(attention.userId, userId),
				isNull(attention.readAt),
				filter.projectId
					? eq(attention.projectId, filter.projectId)
					: undefined,
				filter.reason ? eq(attention.reason, filter.reason) : undefined,
			),
		)
		.returning({ id: attention.id });
	return marked.length;
}
