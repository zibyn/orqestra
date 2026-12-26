import { db } from "@orqestra/db";
import {
	ATTENTION_REASONS,
	type AttentionReason,
	agent,
	attention,
	conversation,
	type IssueStatus,
	issue,
	issueParticipant,
	message,
	type RunFailure,
	user,
	WORK_KINDS,
	type WorkCategory,
	type WorkKind,
	type WorkKindFilter,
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

export type {
	AttentionReason,
	WorkCategory,
	WorkKind,
	WorkKindFilter,
} from "@orqestra/db/schema";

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

const REASONS = new Set<AttentionReason>(ATTENTION_REASONS);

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
		// a removed Member no longer sees the Workspace's rows, and a purging Workspace is gone
		sql`exists (
			select 1 from workspace_member wm
			where wm.workspace_id = ${attention.workspaceId}
				and wm.actor_kind = 'user' and wm.actor_id = ${userId}
		)`,
		sql`exists (
			select 1 from workspace w
			where w.id = ${attention.workspaceId} and w.state <> 'deleting'
		)`,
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

export type ListWorkQuery = {
	workspaceId?: string;
	/** `mine` is the personal Workbench; `workspace` is a Workspace's own home. */
	scope?: "mine" | "workspace";
	category?: WorkCategory;
	kind?: WorkKindFilter;
	/** The legacy Inbox reason filter; mapped onto kinds. */
	reason?: string;
	group?: "priority" | "other";
	unread?: boolean;
	cursor?: string;
	limit?: number;
};

/** One source-backed item of work, deduplicated by its real executor and source. */
export type WorkItem = {
	/** The source row's id: Question, deliverable, execution Conversation, Attention or draft Issue. */
	id: string;
	kind: WorkKind;
	categories: WorkCategory[];
	workspaceId: string;
	workspaceName: string;
	workspaceState: "active" | "archived";
	/** Null for Attention from a Workspace Conversation that is not about an Issue. */
	issueId: string | null;
	issueNumber: number | null;
	issueTitle: string | null;
	issueStatus: IssueStatus | null;
	agentId: string | null;
	agentName: string | null;
	conversationId: string | null;
	questionId: string | null;
	deliverableId: string | null;
	messageId: number | null;
	subjectKind: "issue" | "message" | null;
	subjectId: string | null;
	/** The Issue page hash that locates this exact Question, delivery or execution. */
	hash: string | undefined;
	attentionId: string | null;
	readAt: Date | null;
	unread: boolean;
	reviewedAt: Date | null;
	failure: RunFailure | null;
	actorKind: WorkspaceMemberKind | "system" | null;
	actorId: string | null;
	actorName: string | null;
	createdAt: Date;
	updatedAt: Date;
};

export type WorkPage = {
	items: WorkItem[];
	next?: string;
};

type RawWorkRow = {
	kind: WorkKind;
	source_id: string;
	needs_me: boolean;
	in_progress: boolean;
	delivery: boolean;
	workspace_id: string;
	workspace_name: string;
	workspace_state: "active" | "archived";
	issue_id: string | null;
	issue_number: number | null;
	issue_title: string | null;
	issue_status: IssueStatus | null;
	agent_id: string | null;
	agent_name: string | null;
	conversation_id: string | null;
	question_id: string | null;
	deliverable_id: string | null;
	message_id: number | string | null;
	subject_kind: "issue" | "message" | null;
	subject_id: string | null;
	attention_id: string | null;
	read_at: Date | string | null;
	reviewed_at: Date | string | null;
	failure: RunFailure | null;
	actor_kind: WorkspaceMemberKind | "system" | null;
	actor_id: string | null;
	actor_name: string | null;
	created_at: Date | string;
	updated_at: Date | string;
	cursor_at: string;
};

const workHash = (row: {
	kind: WorkKind;
	message_id: number | string | null;
	question_id: string | null;
	deliverable_id: string | null;
	conversation_id: string | null;
}): string | undefined => {
	switch (row.kind) {
		case "question":
			return `issue-question-${row.message_id ?? row.question_id}`;
		case "run_failed":
		case "execution":
			return row.conversation_id
				? `issue-execution-${row.conversation_id}`
				: undefined;
		case "delivery":
			return `issue-delivery-${row.message_id ?? row.deliverable_id}`;
		default:
			return undefined;
	}
};

const dateValue = (value: Date | string): Date =>
	value instanceof Date ? value : new Date(value);

const workKindFilter = (
	kind: WorkKindFilter | undefined,
	reason: string | undefined,
): SQL | undefined => {
	if (kind === "review")
		return sql`and kind = 'delivery' and reviewed_at is null`;
	if (kind) return sql`and kind = ${kind}`;
	if (reason === undefined) return undefined;
	const allowed = WORK_KINDS.find((candidate) => candidate === reason);
	if (!allowed)
		throw new WorkspaceError("Unknown Work reason", "reason", "invalid");
	return sql`and kind = ${allowed}`;
};

/**
 * One User's visible, related work across Issues: pending Questions, failed executions, unreviewed deliverables,
 * running executions, recent deliverables and inbox Attention. Each source is one row keyed by its real executor
 * and source; read state never removes a pending Question or unreviewed delivery. Newest first with a cursor.
 */
export async function listWork(
	userId: string,
	query: ListWorkQuery = {},
): Promise<WorkPage> {
	if (query.workspaceId) await requireMember("user", userId, query.workspaceId);
	const scope = query.scope ?? "mine";
	if (scope === "workspace" && !query.workspaceId)
		throw new WorkspaceError(
			"Workspace is required",
			"workspaceId",
			"required",
		);
	const limit = Math.min(Math.max(query.limit ?? 50, 1), MAX_LIMIT);
	const cursor = decodeCursor(query.cursor);

	const rows = await db.execute<RawWorkRow>(sql`
		with visible_workspaces as (
			select w.id as workspace_id
			from workspace w
			where w.state <> 'deleting'
				and exists (
					select 1 from workspace_member wm
					where wm.workspace_id = w.id
						and wm.actor_kind = 'user' and wm.actor_id = ${userId}
				)
		),
		issue_scope as (
			select
				i.id as issue_id,
				i.workspace_id,
				(
					(i.created_by_kind = 'user' and i.created_by_id = ${userId})
					or exists (
						select 1 from issue_participant ip
						where ip.issue_id = i.id and ip.actor_kind = 'user' and ip.actor_id = ${userId}
					)
				) as directly_related,
				exists (
					select 1 from workspace_member am
					where am.workspace_id = i.workspace_id
						and am.actor_kind = 'agent' and am.sponsor_user_id = ${userId}
						and (
							exists (
								select 1 from issue_participant ipa
								where ipa.issue_id = i.id and ipa.actor_kind = 'agent' and ipa.actor_id = am.actor_id
							)
							or exists (
								select 1 from conversation ca
								where ca.issue_id = i.id and ca.workspace_id = i.workspace_id
									and ca.parent_id is null and ca.agent_id = am.actor_id
									and ca.purpose = 'issue_execution' and ca.revoked_at is null
							)
						)
				) as agent_related,
				exists (
					select 1 from attention ax
					where ax.user_id = ${userId} and ax.workspace_id = i.workspace_id
						and (
							(ax.subject_kind = 'issue' and ax.subject_id = i.id::text)
							or exists (
								select 1 from conversation ac
								where ac.id = ax.conversation_id and ac.issue_id = i.id
									and ac.workspace_id = i.workspace_id
							)
						)
				) as issue_attention_related
			from issue i
		),
		sponsored_agents as (
			select am.workspace_id, am.actor_id as agent_id
			from workspace_member am
			where am.actor_kind = 'agent' and am.sponsor_user_id = ${userId}
		),
		attention_conversations as (
			select distinct a.workspace_id, a.conversation_id
			from attention a
			where a.user_id = ${userId} and a.conversation_id is not null and a.workspace_id is not null
		),
		items as (
			select
				'question'::text as kind,
				q.id as source_id,
				true as needs_me,
				false as in_progress,
				false as delivery,
				q.workspace_id,
				w.name as workspace_name,
				w.state as workspace_state,
				i.id as issue_id,
				i.number as issue_number,
				i.title as issue_title,
				i.status as issue_status,
				q.agent_id,
				coalesce(ag.definition->>'name', q.agent_id) as agent_name,
				q.conversation_id,
				q.id as question_id,
				null::uuid as deliverable_id,
				q.public_message_id as message_id,
				null::text as subject_kind,
				null::text as subject_id,
				att.id as attention_id,
				att.read_at,
				null::timestamptz as reviewed_at,
				null::text as failure,
				'agent'::text as actor_kind,
				q.agent_id as actor_id,
				coalesce(ag.definition->>'name', q.agent_id) as actor_name,
				q.created_at,
				q.created_at as updated_at,
				q.created_at as sort_at
			from issue_question q
			join issue i on i.id = q.issue_id
			join workspace w on w.id = q.workspace_id
			left join agent ag on ag.id = q.agent_id
			left join lateral (
				select a.id, a.read_at
				from attention a
				where a.user_id = ${userId} and a.reason = 'question'
					and a.workspace_id = q.workspace_id
					and (a.conversation_id = q.conversation_id or a.conversation_id is null)
					and (
						(q.public_message_id is not null and a.subject_kind = 'message' and a.subject_id = q.public_message_id::text)
						or (a.subject_kind = 'issue' and a.subject_id = q.issue_id::text)
					)
				order by a.created_at desc
				limit 1
			) att on true
			where q.status = 'pending'

			union all

			select
				'run_failed'::text as kind,
				c.id as source_id,
				true as needs_me,
				false as in_progress,
				false as delivery,
				c.workspace_id,
				w.name,
				w.state,
				i.id,
				i.number,
				i.title,
				i.status,
				c.agent_id,
				coalesce(ag.definition->>'name', c.agent_id) as agent_name,
				c.id as conversation_id,
				null::uuid as question_id,
				null::uuid as deliverable_id,
				null::bigint as message_id,
				null::text as subject_kind,
				null::text as subject_id,
				att.id as attention_id,
				att.read_at,
				null::timestamptz as reviewed_at,
				coalesce(c.failure, 'error') as failure,
				'agent'::text as actor_kind,
				c.agent_id as actor_id,
				coalesce(ag.definition->>'name', c.agent_id) as actor_name,
				c.created_at,
				c.updated_at,
				c.updated_at as sort_at
			from conversation c
			join issue i on i.id = c.issue_id
			join workspace w on w.id = c.workspace_id
			left join agent ag on ag.id = c.agent_id
			left join lateral (
				select a.id, a.read_at
				from attention a
				where a.user_id = ${userId} and a.reason = 'run_failed'
					and a.workspace_id = c.workspace_id
					and (a.conversation_id = c.id or a.conversation_id is null)
				order by a.created_at desc
				limit 1
			) att on true
			where c.purpose = 'issue_execution' and c.parent_id is null
				and c.revoked_at is null and c.status = 'failed'

			union all

			select
				'delivery'::text as kind,
				d.id as source_id,
				(d.reviewed_at is null) as needs_me,
				false as in_progress,
				true as delivery,
				d.workspace_id,
				w.name,
				w.state,
				i.id,
				i.number,
				i.title,
				i.status,
				d.agent_id,
				coalesce(ag.definition->>'name', d.agent_id) as agent_name,
				d.conversation_id,
				null::uuid as question_id,
				d.id as deliverable_id,
				d.public_message_id as message_id,
				null::text as subject_kind,
				null::text as subject_id,
				att.id as attention_id,
				att.read_at,
				d.reviewed_at,
				null::text as failure,
				'agent'::text as actor_kind,
				d.agent_id as actor_id,
				coalesce(ag.definition->>'name', d.agent_id) as actor_name,
				d.created_at,
				d.created_at as updated_at,
				d.created_at as sort_at
			from issue_deliverable d
			join issue i on i.id = d.issue_id
			join workspace w on w.id = d.workspace_id
			left join agent ag on ag.id = d.agent_id
			left join lateral (
				select a.id, a.read_at
				from attention a
				where a.user_id = ${userId} and a.reason = 'delivery'
					and a.workspace_id = d.workspace_id
					and (a.conversation_id = d.conversation_id or a.conversation_id is null)
					and (
						(d.public_message_id is not null and a.subject_kind = 'message' and a.subject_id = d.public_message_id::text)
						or (a.subject_kind = 'issue' and a.subject_id = d.issue_id::text)
					)
				order by a.created_at desc
				limit 1
			) att on true

			union all

			select
				'execution'::text as kind,
				c.id as source_id,
				false as needs_me,
				true as in_progress,
				false as delivery,
				c.workspace_id,
				w.name,
				w.state,
				i.id,
				i.number,
				i.title,
				i.status,
				c.agent_id,
				coalesce(ag.definition->>'name', c.agent_id) as agent_name,
				c.id as conversation_id,
				null::uuid as question_id,
				null::uuid as deliverable_id,
				null::bigint as message_id,
				null::text as subject_kind,
				null::text as subject_id,
				null::uuid as attention_id,
				null::timestamptz as read_at,
				null::timestamptz as reviewed_at,
				null::text as failure,
				'agent'::text as actor_kind,
				c.agent_id as actor_id,
				coalesce(ag.definition->>'name', c.agent_id) as actor_name,
				c.created_at,
				c.updated_at,
				c.updated_at as sort_at
			from conversation c
			join issue i on i.id = c.issue_id
			join workspace w on w.id = c.workspace_id
			left join agent ag on ag.id = c.agent_id
			where c.purpose = 'issue_execution' and c.parent_id is null
				and c.revoked_at is null and c.status = 'running'
				and not exists (
					select 1 from issue_question q
					where q.conversation_id = c.id and q.status = 'pending'
				)

			union all

			select
				a.reason as kind,
				a.id as source_id,
				(a.read_at is null and a.reason in ('mention', 'assigned')) as needs_me,
				false as in_progress,
				false as delivery,
				a.workspace_id,
				w.name,
				w.state,
				i.id,
				i.number,
				i.title,
				i.status,
				null::text as agent_id,
				null::text as agent_name,
				a.conversation_id,
				null::uuid as question_id,
				null::uuid as deliverable_id,
				a.message_id,
				a.subject_kind,
				a.subject_id,
				a.id as attention_id,
				a.read_at,
				null::timestamptz as reviewed_at,
				null::text as failure,
				a.actor_kind,
				a.actor_id,
				case a.actor_kind
					when 'user' then coalesce(au.name, a.actor_id)
					when 'agent' then coalesce(aag.definition->>'name', a.actor_id)
					else null
				end as actor_name,
				a.created_at,
				a.created_at as updated_at,
				a.created_at as sort_at
			from attention a
			join workspace w on w.id = a.workspace_id
			left join issue i on i.id = coalesce(
				case when a.subject_kind = 'issue' then a.subject_id::uuid end,
				(select c.issue_id from conversation c where c.id = a.conversation_id)
			)
			left join conversation ac on ac.id = a.conversation_id
			left join "user" au on a.actor_kind = 'user' and au.id = a.actor_id
			left join agent aag on a.actor_kind = 'agent' and aag.id = a.actor_id
			where a.user_id = ${userId}
				and a.reason in ('mention', 'reply', 'assigned')
				and a.workspace_id is not null

			union all

			select
				'draft'::text as kind,
				i.id as source_id,
				false as needs_me,
				false as in_progress,
				false as delivery,
				i.workspace_id,
				w.name,
				w.state,
				i.id as issue_id,
				i.number as issue_number,
				i.title as issue_title,
				i.status as issue_status,
				null::text as agent_id,
				null::text as agent_name,
				null::uuid as conversation_id,
				null::uuid as question_id,
				null::uuid as deliverable_id,
				null::bigint as message_id,
				null::text as subject_kind,
				null::text as subject_id,
				null::uuid as attention_id,
				null::timestamptz as read_at,
				null::timestamptz as reviewed_at,
				null::text as failure,
				i.created_by_kind as actor_kind,
				i.created_by_id as actor_id,
				case i.created_by_kind
					when 'user' then coalesce(cu.name, i.created_by_id)
					when 'agent' then coalesce(cag.definition->>'name', i.created_by_id)
					else null
				end as actor_name,
				i.created_at,
				i.updated_at,
				i.updated_at as sort_at
			from issue i
			join workspace w on w.id = i.workspace_id
			left join "user" cu on i.created_by_kind = 'user' and cu.id = i.created_by_id
			left join agent cag on i.created_by_kind = 'agent' and cag.id = i.created_by_id
			where i.status = 'open'
				and not exists (
					select 1 from conversation c
					where c.issue_id = i.id and c.workspace_id = i.workspace_id
						and c.purpose = 'issue_execution' and c.parent_id is null
						and c.revoked_at is null
				)

		)
		select items.*, to_char(items.sort_at, 'YYYY-MM-DD HH24:MI:SS.US') as cursor_at
		from items
		join visible_workspaces vw on vw.workspace_id = items.workspace_id
		left join issue_scope scope on scope.issue_id = items.issue_id
		where true
			${
				scope === "mine"
					? sql`and (
						items.kind in ('mention', 'reply', 'assigned')
						or scope.directly_related
						or (
							items.kind = 'draft'
							and (scope.agent_related or scope.issue_attention_related)
						)
						or (
							items.kind <> 'draft'
							and (
								exists (
									select 1 from sponsored_agents sa
									where sa.workspace_id = items.workspace_id and sa.agent_id = items.agent_id
								)
								or exists (
									select 1 from attention_conversations ac
									where ac.workspace_id = items.workspace_id
										and ac.conversation_id = items.conversation_id
								)
							)
						)
					)`
					: sql``
			}
			${
				query.category === "needs_me"
					? sql`and items.needs_me`
					: query.category === "in_progress"
						? sql`and items.in_progress`
						: query.category === "delivery"
							? sql`and items.delivery`
							: sql``
			}
			${workKindFilter(query.kind, query.reason)}
			${query.workspaceId ? sql`and items.workspace_id = ${query.workspaceId}` : sql``}
			${
				query.unread === true
					? sql`and items.attention_id is not null and items.read_at is null`
					: query.unread === false
						? sql`and items.attention_id is not null and items.read_at is not null`
						: sql``
			}
			${query.group === "priority" ? sql`and items.needs_me` : query.group === "other" ? sql`and not items.needs_me` : sql``}
			${
				cursor
					? sql`and (items.sort_at, items.source_id) < (${cursor.at}::timestamptz, ${cursor.id}::uuid)`
					: sql``
			}
		order by items.sort_at desc, items.source_id desc
		limit ${limit + 1}
	`);
	const page = rows.rows.slice(0, limit);
	const last = page.at(-1);
	const items: WorkItem[] = page.map((row) => {
		const categories: WorkCategory[] = [];
		if (row.needs_me) categories.push("needs_me");
		if (row.in_progress) categories.push("in_progress");
		if (row.delivery) categories.push("delivery");
		return {
			id: row.source_id,
			kind: row.kind,
			categories,
			workspaceId: row.workspace_id,
			workspaceName: row.workspace_name,
			workspaceState: row.workspace_state,
			issueId: row.issue_id,
			issueNumber: row.issue_number,
			issueTitle: row.issue_title,
			issueStatus: row.issue_status,
			agentId: row.agent_id,
			agentName: row.agent_name,
			conversationId: row.conversation_id,
			questionId: row.question_id,
			deliverableId: row.deliverable_id,
			messageId: row.message_id === null ? null : Number(row.message_id),
			subjectKind: row.subject_kind,
			subjectId: row.subject_id,
			hash: workHash(row),
			attentionId: row.attention_id,
			readAt: row.read_at === null ? null : dateValue(row.read_at),
			unread: row.attention_id !== null && row.read_at === null,
			reviewedAt: row.reviewed_at === null ? null : dateValue(row.reviewed_at),
			failure: row.failure,
			actorKind: row.actor_kind,
			actorId: row.actor_id,
			actorName: row.actor_name,
			createdAt: dateValue(row.created_at),
			updatedAt: dateValue(row.updated_at),
		};
	});
	return {
		items,
		next:
			rows.rows.length > limit && last
				? encodeCursor({ at: last.cursor_at, id: last.source_id })
				: undefined,
	};
}
