import { db } from "@orqestra/db";
import {
	type AttentionReason,
	agent,
	attention,
	conversation,
	issue,
	issueParticipant,
	message,
	user,
	type WorkspaceMemberKind,
	workspace,
	workspaceMember,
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
import { requireMember, WorkspaceError } from "./index.ts";
import type { Tx } from "./issue-refs.ts";

export type { AttentionReason };

/** One Inbox row as stored. */
export type Attention = typeof attention.$inferSelect;

/** What an Attention is about; the Conversation and message are only navigation context. */
export type AttentionSubjectKind = "issue" | "message";

export type RecordAttentionInput = {
	workspaceId: string;
	reason: AttentionReason;
	subjectKind: AttentionSubjectKind;
	subjectId: string;
	conversationId?: string;
	messageId?: number;
	actorKind: WorkspaceMemberKind | "system";
	actorId: string;
};

export type ListAttentionQuery = {
	workspaceId?: string;
	reason?: AttentionReason;
	unread?: boolean;
	cursor?: string;
	limit?: number;
};

/** One Inbox row as the list shows it, with its Workspace, Issue, Conversation and actor names. */
export type AttentionRow = Attention & {
	/** The Issue the Conversation is the hidden comment feed of; null when it is not one. */
	issueId: string | null;
	workspaceName: string | null;
	issueNumber: number | null;
	issueTitle: string | null;
	conversationTitle: string | null;
	actorName: string | null;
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
	"delivery",
	"run_failed",
]);

const SUBJECT_KINDS = new Set<AttentionSubjectKind>(["issue", "message"]);

const ACTOR_KINDS = new Set<WorkspaceMemberKind | "system">([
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

/** Refuses a subject outside the target User's Workspace, as missing. */
async function requireVisibleSubject(
	workspaceId: string,
	subjectKind: AttentionSubjectKind,
	subjectId: string,
): Promise<void> {
	if (subjectKind === "issue") {
		const [row] = await db
			.select({ id: issue.id })
			.from(issue)
			.where(and(eq(issue.id, subjectId), eq(issue.workspaceId, workspaceId)));
		if (!row)
			throw new WorkspaceError("Subject not found", "subjectId", "not_found");
		return;
	}
	if (!/^\d+$/.test(subjectId))
		throw new WorkspaceError("Subject not found", "subjectId", "not_found");
	const [found] = await db
		.select({ conversationId: conversation.id })
		.from(message)
		.innerJoin(conversation, eq(conversation.id, message.conversationId))
		.where(
			and(
				eq(message.id, Number(subjectId)),
				eq(conversation.workspaceId, workspaceId),
				isNull(conversation.parentId),
			),
		);
	if (!found)
		throw new WorkspaceError("Subject not found", "subjectId", "not_found");
}

/**
 * Writes one Inbox row for a Workspace Member, unless the same `(reason, subject)` is already unread for them.
 * Returns the inserted row, or `undefined` when an unread duplicate already exists. Attention is a projection:
 * it changes no other object.
 */
export async function recordAttention(
	userId: string,
	input: RecordAttentionInput,
): Promise<Attention | undefined> {
	if (!REASONS.has(input.reason))
		throw new WorkspaceError("Unknown Attention reason", "reason", "invalid");
	if (!SUBJECT_KINDS.has(input.subjectKind))
		throw new WorkspaceError(
			"Unknown Attention subject kind",
			"subjectKind",
			"invalid",
		);
	if (!ACTOR_KINDS.has(input.actorKind))
		throw new WorkspaceError(
			"Unknown Attention actor kind",
			"actorKind",
			"invalid",
		);
	await requireMember("user", userId, input.workspaceId);
	await requireVisibleSubject(
		input.workspaceId,
		input.subjectKind,
		input.subjectId,
	);
	const { rows } = await db.execute<{ id: string }>(sql`
		insert into attention
			(user_id, workspace_id, reason, subject_kind, subject_id, conversation_id, message_id, actor_kind, actor_id, created_at)
		select
			${userId}, ${input.workspaceId}::uuid, ${input.reason}, ${input.subjectKind}, ${input.subjectId},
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

/** The message an Attention points at, and the Conversation to navigate to. */
export type MessageAttentionContext = {
	workspaceId: string;
	conversationId: string;
	messageId: number;
};

/** Who caused an Attention; `system` covers a Run ending on its own. */
export type AttentionActor = {
	actorKind: WorkspaceMemberKind | "system";
	actorId: string;
};

/** Notifies one User that a message names them. An Agent mention wakes the Agent instead. */
export async function recordMentionAttention(
	userId: string,
	context: MessageAttentionContext,
	actor: AttentionActor,
): Promise<void> {
	await recordAttention(userId, {
		workspaceId: context.workspaceId,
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
 * Notifies the people a reply addresses: the Conversation's User message authors.
 * The sender is skipped, and an Agent author gets no Inbox row.
 */
export async function recordReplyAttention(
	context: MessageAttentionContext,
	sender: AttentionActor,
): Promise<void> {
	const [root] = await db
		.select({ id: conversation.id })
		.from(conversation)
		.where(
			and(
				eq(conversation.id, context.conversationId),
				eq(conversation.workspaceId, context.workspaceId),
				isNull(conversation.parentId),
			),
		);
	if (!root)
		throw new WorkspaceError(
			"Conversation not found",
			"conversationId",
			"not_found",
		);

	const rows = await db
		.selectDistinct({ authorId: message.authorId })
		.from(message)
		.innerJoin(
			workspaceMember,
			and(
				eq(workspaceMember.workspaceId, context.workspaceId),
				eq(workspaceMember.actorKind, "user"),
				eq(workspaceMember.actorId, message.authorId),
			),
		)
		.where(
			and(
				eq(message.conversationId, context.conversationId),
				eq(message.authorKind, "user"),
				isNotNull(message.authorId),
			),
		);
	const recipients = new Set<string>();
	for (const row of rows) if (row.authorId) recipients.add(row.authorId);

	for (const userId of recipients) {
		if (sender.actorKind === "user" && sender.actorId === userId) continue;
		await recordAttention(userId, {
			workspaceId: context.workspaceId,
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
	workspaceId: string;
	issueId: string;
};

/** Notifies a User added as an Issue Participant; an Agent Participant is not Inboxed and adding one starts nothing. */
export async function recordAssignedAttention(
	participant: { actorKind: WorkspaceMemberKind; actorId: string },
	context: IssueAttentionContext,
	actor: AttentionActor,
): Promise<void> {
	if (participant.actorKind !== "user") return;
	if (actor.actorKind === "user" && actor.actorId === participant.actorId)
		return;
	await recordAttention(participant.actorId, {
		workspaceId: context.workspaceId,
		reason: "assigned",
		subjectKind: "issue",
		subjectId: context.issueId,
		actorKind: actor.actorKind,
		actorId: actor.actorId,
	});
}

/**
 * Writes the same `assigned` Attention row inside the caller's transaction, so an Issue change and its Inbox row
 * commit together. The caller has already checked that the target is a User Member and the Issue belongs to the
 * Workspace; an unread row for the same Issue already present is reused.
 */
export async function recordAssignedAttentionIn(
	tx: Tx,
	participant: { actorKind: WorkspaceMemberKind; actorId: string },
	context: IssueAttentionContext,
	actor: AttentionActor,
): Promise<void> {
	if (participant.actorKind !== "user") return;
	if (actor.actorKind === "user" && actor.actorId === participant.actorId)
		return;
	await tx.execute(sql`
		insert into attention
			(user_id, workspace_id, reason, subject_kind, subject_id, actor_kind, actor_id, created_at)
		select
			${participant.actorId}, ${context.workspaceId}::uuid, 'assigned', 'issue', ${context.issueId},
			${actor.actorKind}, ${actor.actorId}, clock_timestamp()
		where not exists (
			select 1 from attention
			where user_id = ${participant.actorId}
				and reason = 'assigned'
				and subject_kind = 'issue'
				and subject_id = ${context.issueId}
				and read_at is null
		)
	`);
}

/** What a Question, delivery or failed Run needs to find everyone who should hear about it. */
export type AgentAttentionInput = {
	workspaceId: string;
	reason: "question" | "delivery" | "run_failed";
	subjectKind: "issue" | "message";
	subjectId: string;
	/** The Issue the Agent's Question, delivery or failed Run belongs to; the subject itself when subjectKind is issue. */
	issueId?: string;
	conversationId: string;
	messageId?: number;
	agentId: string;
};

/**
 * Notifies the Sponsor, the Run's User starter and the Issue's User Participants that an Agent asked a Question,
 * delivered a result or failed. The Agent is the actor; Agents have no Inbox.
 */
export async function recordAgentAttention(
	input: AgentAttentionInput,
): Promise<void> {
	if (
		input.reason !== "question" &&
		input.reason !== "delivery" &&
		input.reason !== "run_failed"
	)
		throw new WorkspaceError("Unknown Attention reason", "reason", "invalid");
	if (input.subjectKind !== "issue" && input.subjectKind !== "message")
		throw new WorkspaceError(
			"An Agent Attention is about an Issue",
			"subjectKind",
			"invalid",
		);
	const [root] = await db
		.select({
			id: conversation.id,
			actorId: conversation.actorId,
		})
		.from(conversation)
		.where(
			and(
				eq(conversation.id, input.conversationId),
				eq(conversation.workspaceId, input.workspaceId),
				isNull(conversation.parentId),
			),
		);
	if (!root)
		throw new WorkspaceError(
			"Conversation not found",
			"conversationId",
			"not_found",
		);

	const linkedIssueId =
		input.subjectKind === "issue" ? input.subjectId : input.issueId;
	if (!linkedIssueId)
		throw new WorkspaceError("Subject not found", "subjectId", "not_found");
	const [found] = await db
		.select({ id: issue.id })
		.from(issue)
		.where(
			and(
				eq(issue.id, linkedIssueId),
				eq(issue.workspaceId, input.workspaceId),
			),
		);
	if (!found)
		throw new WorkspaceError("Subject not found", "subjectId", "not_found");

	const recipients = new Set<string>();
	const [sponsor] = await db
		.select({ sponsorUserId: workspaceMember.sponsorUserId })
		.from(workspaceMember)
		.where(
			and(
				eq(workspaceMember.workspaceId, input.workspaceId),
				eq(workspaceMember.actorKind, "agent"),
				eq(workspaceMember.actorId, input.agentId),
			),
		);
	if (sponsor?.sponsorUserId) recipients.add(sponsor.sponsorUserId);
	if (root.actorId) recipients.add(root.actorId);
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

	// only current User Members receive an Inbox row
	const members = recipients.size
		? await db
				.select({ actorId: workspaceMember.actorId })
				.from(workspaceMember)
				.where(
					and(
						eq(workspaceMember.workspaceId, input.workspaceId),
						eq(workspaceMember.actorKind, "user"),
						inArray(workspaceMember.actorId, [...recipients]),
					),
				)
		: [];
	for (const { actorId } of members) {
		try {
			await recordAttention(actorId, {
				workspaceId: input.workspaceId,
				reason: input.reason,
				subjectKind: input.subjectKind,
				subjectId: input.subjectId,
				conversationId: input.conversationId,
				messageId: input.messageId,
				actorKind: "agent",
				actorId: input.agentId,
			});
		} catch (error) {
			// a recipient who cannot see the subject is not told it exists
			if (error instanceof WorkspaceError && error.code === "not_found")
				continue;
			throw error;
		}
	}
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
		query.workspaceId
			? eq(attention.workspaceId, query.workspaceId)
			: undefined,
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
			workspaceId: attention.workspaceId,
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
			workspaceName: workspace.name,
			issueNumber: issue.number,
			issueTitle: issue.title,
			conversationTitle: conversation.title,
			actorName: sql<string | null>`case ${attention.actorKind}
				when 'user' then coalesce(${user.name}, ${attention.actorId})
				when 'agent' then coalesce(${agent.definition}->>'name', ${attention.actorId})
				else null
			end`,
			cursorAt: sql<string>`to_char(${attention.createdAt}, 'YYYY-MM-DD HH24:MI:SS.US')`,
		})
		.from(attention)
		.leftJoin(conversation, eq(conversation.id, attention.conversationId))
		.leftJoin(workspace, eq(workspace.id, attention.workspaceId))
		.leftJoin(
			user,
			and(eq(attention.actorKind, "user"), eq(user.id, attention.actorId)),
		)
		.leftJoin(
			agent,
			and(eq(attention.actorKind, "agent"), eq(agent.id, attention.actorId)),
		)
		.leftJoin(
			issue,
			sql`${issue.id} = coalesce(
				case when ${attention.subjectKind} = 'issue' then ${attention.subjectId}::uuid end,
				${conversation.issueId}
			)`,
		)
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
	filter: { workspaceId?: string; reason?: AttentionReason } = {},
): Promise<number> {
	const marked = await db
		.update(attention)
		.set({ readAt: sql`now()` })
		.where(
			and(
				eq(attention.userId, userId),
				isNull(attention.readAt),
				filter.workspaceId
					? eq(attention.workspaceId, filter.workspaceId)
					: undefined,
				filter.reason ? eq(attention.reason, filter.reason) : undefined,
			),
		)
		.returning({ id: attention.id });
	return marked.length;
}
