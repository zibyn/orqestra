import { db } from "@orqestra/db";
import {
	agent,
	attention,
	conversation,
	ISSUE_STATUSES,
	type IssueStatus,
	issue,
	issueDeliverable,
	issueParticipant,
	issueQuestion,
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
import { requireMember, requireWriter, WorkspaceError } from "./index.ts";
import { recordIssueEvent, type Tx } from "./issue-refs.ts";
import { askedQuestion } from "./shared.ts";

/** An Issue as stored. */
export type WorkspaceIssue = typeof issue.$inferSelect;

/** A Participant an Issue may take, and an actor must be a Workspace Member to be one. */
export type IssueParticipantInput = {
	actorKind: WorkspaceMemberKind;
	actorId: string;
};

export type CreateIssueInput = {
	title: string;
	body?: string;
	status?: IssueStatus;
	participantIds?: IssueParticipantInput[];
};

export type UpdateIssueInput = {
	title?: string;
	body?: string;
	/** The Issue's bodyVersion from a read; required whenever body is updated. */
	bodyVersion?: number;
	status?: IssueStatus;
};

export type ListIssuesQuery = {
	status?: IssueStatus;
	participantKind?: WorkspaceMemberKind;
	participantId?: string;
	/** "me" narrows to Issues the Actor created, joined, sponsors an Agent on, or is notified about. */
	related?: "me";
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

/** Derived progress read from existing Questions, executions and deliverables; never manually maintained. */
export type IssueProgress = {
	draft: boolean;
	waitingQuestions: number;
	waitingAgents: number;
	runningAgents: number;
	failedAgents: number;
	deliverables: number;
	unreviewedDeliverables: number;
};

export type IssueSummary = WorkspaceIssue & {
	participants: IssueParticipantView[];
	linkCount: number;
	progress: IssueProgress;
};

/** A Question an Issue's Agent is waiting to have answered, with its suggested answers. */
export type IssueAgentQuestion = {
	id?: string;
	issueId?: string;
	agentId?: string;
	conversationId?: string;
	question: string;
	suggestions: string[];
};

/** One exact asked Question, with the execution message it came from. */
export type IssueExecutionQuestion = IssueAgentQuestion & { messageId: number };

/** One Question on an Issue, as the detail and comment pages both return it. */
export type IssueQuestionSummary = Omit<
	typeof issueQuestion.$inferSelect,
	"workspaceId"
>;

/** One deliverable on an Issue, as the detail page returns it. */
export type IssueDeliverableSummary = Omit<
	typeof issueDeliverable.$inferSelect,
	"workspaceId"
>;

/** One Agent's execution root on an Issue, keyed by Agent and Conversation. */
export type IssueExecutionSummary = {
	agentId: string;
	conversationId: string;
	status: (typeof conversation.$inferSelect)["status"];
	awaitingReply: boolean;
	question: IssueExecutionQuestion | null;
	failure: RunFailure | null;
	stopped: boolean;
};

export type IssuePage = {
	issues: IssueSummary[];
	next?: string;
};

const ISSUE_STATUS_VALUES = new Set<string>(ISSUE_STATUSES);

const MAX_TITLE = 200;
const MAX_BODY = 20_000;
const DEFAULT_MAX_ISSUES_PER_WORKSPACE = 500;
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

function issueStatus(raw: IssueStatus): IssueStatus {
	if (!ISSUE_STATUS_VALUES.has(raw))
		throw new WorkspaceError(
			"The status must be open or closed",
			"status",
			"invalid_status",
		);
	return raw;
}

/** The refusal for anything that would start or deliver work on a closed Issue. */
export const issueClosedError = () =>
	new WorkspaceError(
		"This Issue is closed. Reopen it before starting work.",
		"status",
		"issue_closed",
	);

/** The Issue, refusing a missing one as not found and a closed one as closed. */
export async function requireOpenIssue(
	tx: Executor,
	workspaceId: string,
	issueId: string,
): Promise<WorkspaceIssue> {
	const found = await requireIssue(tx, workspaceId, issueId);
	if (found.status !== "open") throw issueClosedError();
	return found;
}

/** Serializes work on one Issue with closing/reopening and other deliveries, without blocking Run row updates. */
export async function lockIssue(tx: Tx, issueId: string) {
	await tx.execute(
		sql`select pg_advisory_xact_lock(hashtextextended(${`issue:${issueId}`}, 0))`,
	);
}

/** Whether an Issue still has queued, running, waiting, descendant, background or timed work. */
async function hasActiveIssueWork(
	tx: Executor,
	issueId: string,
): Promise<boolean> {
	const result = await tx.execute<{ busy: boolean }>(sql`select (
		exists (
			select 1 from issue_question q
			where q.issue_id = ${issueId} and q.status = 'pending'
		)
		or exists (
			select 1 from conversation root
			where root.issue_id = ${issueId} and root.parent_id is null
				and root.purpose = 'issue_execution' and root.revoked_at is null
				and (
					root.status = 'running'
					or root.awaiting_reply
					or exists (
						select 1 from conversation c
						where (c.root_id = root.id or c.id = root.id)
							and (
								c.status = 'running'
								or exists (select 1 from inbox ib where ib.conversation_id = c.id and ib.wake)
								or exists (select 1 from subagent s where s.conversation_id = c.id and s.outcome in ('queued', 'running'))
								or exists (select 1 from background_call b where b.conversation_id = c.id and b.status = 'running')
								or exists (select 1 from timer t where t.conversation_id = c.id)
							)
					)
				)
		)
	) as busy`);
	return result.rows[0]?.busy === true;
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
type Executor = Pick<Tx, "select" | "execute">;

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
	await recordAssignedAttentionIn(
		tx,
		participant,
		{ workspaceId, issueId },
		{ actorKind, actorId },
	);
	return created;
}

/**
 * Creates an Issue inside the caller's transaction: its open/closed Status, the creator and the requested Participants,
 * and Activity, so an Issue and its Thread link or Agent Participant commit together.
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
	if (actorKind !== "user" && input.status !== undefined)
		throw new WorkspaceError(
			"Only a person can open or close an Issue",
			"status",
			"forbidden",
		);
	const status = issueStatus(input.status ?? "open");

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
			title,
			body,
			status,
			createdByKind: actorKind,
			createdById: actorId,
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
			status,
		},
	);
	for (const participant of participants)
		await addParticipantIn(
			tx,
			actorKind,
			actorId,
			workspaceId,
			created.id,
			participant,
		);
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

/** The Questions of an Issue, newest first: shared by the detail and comment projections. */
export async function issueQuestionsOf(
	database: typeof db | Tx,
	workspaceId: string,
	issueId: string,
): Promise<IssueQuestionSummary[]> {
	const rows = await database
		.select()
		.from(issueQuestion)
		.where(
			and(
				eq(issueQuestion.workspaceId, workspaceId),
				eq(issueQuestion.issueId, issueId),
			),
		)
		.orderBy(desc(issueQuestion.createdAt), desc(issueQuestion.id));
	return rows.map(({ workspaceId: _workspaceId, ...row }) => row);
}

/** The deliverables of an Issue, newest first: shared by the detail and comment projections. */
export async function issueDeliverablesOf(
	database: typeof db | Tx,
	workspaceId: string,
	issueId: string,
): Promise<IssueDeliverableSummary[]> {
	return database
		.select({
			id: issueDeliverable.id,
			issueId: issueDeliverable.issueId,
			agentId: issueDeliverable.agentId,
			conversationId: issueDeliverable.conversationId,
			sourceMessageId: issueDeliverable.sourceMessageId,
			publicMessageId: issueDeliverable.publicMessageId,
			deliveryKey: issueDeliverable.deliveryKey,
			links: issueDeliverable.links,
			basisBodyVersion: issueDeliverable.basisBodyVersion,
			reviewedBodyVersion: issueDeliverable.reviewedBodyVersion,
			reviewedAt: issueDeliverable.reviewedAt,
			reviewedById: issueDeliverable.reviewedById,
			createdAt: issueDeliverable.createdAt,
		})
		.from(issueDeliverable)
		.where(
			and(
				eq(issueDeliverable.workspaceId, workspaceId),
				eq(issueDeliverable.issueId, issueId),
			),
		)
		.orderBy(desc(issueDeliverable.createdAt), desc(issueDeliverable.id));
}

/** The Question the conversation's last assistant message asked, with its message id as source id. */
export async function lastAskedQuestion(
	database: typeof db | Tx,
	conversationId: string,
	{ includeId = false }: { includeId?: boolean } = {},
): Promise<IssueExecutionQuestion | null> {
	const [last] = await database
		.select({ id: message.id, message: message.message })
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
	if (!last) return null;
	const asked = askedQuestion(last.message);
	if (!asked) return null;
	return {
		...asked,
		...(includeId ? { id: String(last.id) } : {}),
		messageId: last.id,
	};
}

/** The execution question shape for a recorded pending Question; callers keep only the ids they show. */
export function issueExecutionQuestion(
	pending: IssueQuestionSummary,
	{ includeIds = true }: { includeIds?: boolean } = {},
): IssueExecutionQuestion {
	const question = {
		question: pending.question,
		suggestions: pending.suggestions,
		messageId: pending.sourceMessageId ?? pending.publicMessageId ?? 0,
	};
	return includeIds
		? {
				id: pending.id,
				issueId: pending.issueId,
				agentId: pending.agentId,
				conversationId: pending.conversationId,
				...question,
			}
		: { id: pending.id, ...question };
}

/** One execution root's summary, unified for the Issue detail and comment pages. */
export type IssueExecutionRoot = Pick<
	typeof conversation.$inferSelect,
	"id" | "agentId" | "status" | "failure" | "awaitingReply" | "stoppedAt"
> & { agentId: string };

export function issueExecutionSummary(
	root: IssueExecutionRoot,
	question: IssueExecutionQuestion | null,
): IssueExecutionSummary {
	return {
		agentId: root.agentId,
		conversationId: root.id,
		status: root.status,
		awaitingReply: root.awaitingReply,
		question,
		failure: root.status === "failed" ? (root.failure ?? "error") : null,
		stopped: root.stoppedAt !== null,
	};
}

/** The Issue with its Participants, Activity and Links. */
export async function getIssue(
	actorKind: WorkspaceMemberKind,
	actorId: string,
	workspaceId: string,
	issueId: string,
) {
	await requireMember(actorKind, actorId, workspaceId);
	const found = await requireIssue(db, workspaceId, issueId);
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
	const roots = await db
		.select({
			id: conversation.id,
			agentId: conversation.agentId,
			status: conversation.status,
			failure: conversation.failure,
			awaitingReply: conversation.awaitingReply,
			stoppedAt: conversation.stoppedAt,
		})
		.from(conversation)
		.where(
			and(
				eq(conversation.issueId, issueRecordId),
				eq(conversation.workspaceId, workspaceId),
				eq(conversation.purpose, "issue_execution"),
				isNull(conversation.parentId),
				isNull(conversation.revokedAt),
				// an archived Workspace, removed Agent or revoked Sponsor hides its execution root
				sql`exists (select 1 from workspace w where w.id = ${conversation.workspaceId} and w.state = 'active')`,
				sql`exists (
					select 1 from workspace_member am
					join workspace_member sp on sp.workspace_id = am.workspace_id
						and sp.actor_kind = 'user' and sp.actor_id = am.sponsor_user_id
						and sp.role in ('owner', 'editor')
					where am.workspace_id = ${conversation.workspaceId}
						and am.actor_kind = 'agent' and am.actor_id = ${conversation.agentId}
				)`,
			),
		)
		.orderBy(
			desc(conversation.updatedAt),
			desc(conversation.createdAt),
			desc(conversation.id),
		);
	const questions = await issueQuestionsOf(db, workspaceId, issueRecordId);
	const pendingQuestion = new Map(
		questions
			.filter((question) => question.status === "pending")
			.map((question) => [question.conversationId, question]),
	);
	const executions: IssueExecutionSummary[] = [];
	for (const root of roots) {
		if (!root.agentId) continue;
		const pending = pendingQuestion.get(root.id);
		const question = !root.awaitingReply
			? null
			: pending
				? issueExecutionQuestion(pending)
				: await lastAskedQuestion(db, root.id);
		executions.push(
			issueExecutionSummary({ ...root, agentId: root.agentId }, question),
		);
	}
	const deliverables = await issueDeliverablesOf(
		db,
		workspaceId,
		issueRecordId,
	);
	return {
		issue: found,
		executions,
		questions,
		deliverables,
		participants,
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
		query.status ? eq(issue.status, issueStatus(query.status)) : undefined,
		query.participantKind && query.participantId
			? sql`exists (
				select 1 from issue_participant ip
				where ip.issue_id = ${issue.id}
					and ip.actor_kind = ${query.participantKind}
					and ip.actor_id = ${query.participantId}
			)`
			: undefined,
		query.related === "me"
			? (() => {
					const joined = sql`(
						(${issue.createdByKind} = ${actorKind} and ${issue.createdById} = ${actorId})
						or exists (
							select 1 from issue_participant ip
							where ip.issue_id = ${issue.id}
								and ip.actor_kind = ${actorKind} and ip.actor_id = ${actorId}
						)
					)`;
					if (actorKind !== "user") return joined;
					return sql`(${joined} or exists (
							select 1 from workspace_member am
							where am.workspace_id = ${issue.workspaceId}
								and am.actor_kind = 'agent' and am.sponsor_user_id = ${actorId}
								and (
									exists (
										select 1 from issue_participant ipa
										where ipa.issue_id = ${issue.id}
											and ipa.actor_kind = 'agent' and ipa.actor_id = am.actor_id
									)
									or exists (
										select 1 from conversation ca
										where ca.issue_id = ${issue.id} and ca.workspace_id = ${issue.workspaceId}
											and ca.parent_id is null and ca.agent_id = am.actor_id
											and ca.purpose = 'issue_execution' and ca.revoked_at is null
									)
								)
						)
						or exists (
							select 1 from attention ax
							where ax.user_id = ${actorId} and ax.workspace_id = ${issue.workspaceId}
								and (
									(ax.subject_kind = 'issue' and ax.subject_id = ${issue.id}::text)
									or exists (
										select 1 from conversation ac
										where ac.id = ax.conversation_id and ac.issue_id = ${issue.id}
											and ac.workspace_id = ${issue.workspaceId}
									)
								)
						)
						)`;
				})()
			: undefined,
		query.q
			? (() => {
					const digits = /^#?(\d+)$/.exec(query.q?.trim() ?? "");
					const value = digits ? Number(digits[1]) : undefined;
					const number =
						value !== undefined && value >= 1 && value <= 2_147_483_647
							? value
							: undefined;
					return sql`(${issue.title} ilike ${`%${query.q}%`} or ${issue.body} ilike ${`%${query.q}%`}${number ? sql` or ${issue.number} = ${number}` : sql``})`;
				})()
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
			title: issue.title,
			body: issue.body,
			bodyVersion: issue.bodyVersion,
			status: issue.status,
			createdByKind: issue.createdByKind,
			createdById: issue.createdById,
			createdAt: issue.createdAt,
			updatedAt: issue.updatedAt,
			cursorAt: sql<string>`to_char(${issue.updatedAt}, 'YYYY-MM-DD HH24:MI:SS.US')`,
		})
		.from(issue)
		.where(and(...conditions))
		.orderBy(desc(issue.updatedAt), desc(issue.id))
		.limit(limit + 1);
	const page = rows.slice(0, limit);
	const last = page.at(-1);
	// one query for the page's Participants and one for its Link counts, not one each per Issue
	const ids = page.map((row) => row.id);
	const participantsByIssue = new Map<string, IssueParticipantView[]>();
	const linkCountByIssue = new Map<string, number>();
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
	}
	const progressByIssue = new Map<string, IssueProgress>();
	if (ids.length) {
		for (const id of ids)
			progressByIssue.set(id, {
				draft: false,
				waitingQuestions: 0,
				waitingAgents: 0,
				runningAgents: 0,
				failedAgents: 0,
				deliverables: 0,
				unreviewedDeliverables: 0,
			});
		const waiting = await db
			.select({
				issueId: issueQuestion.issueId,
				count: sql<number>`count(*)::int`,
			})
			.from(issueQuestion)
			.where(
				and(
					eq(issueQuestion.workspaceId, workspaceId),
					inArray(issueQuestion.issueId, ids),
					eq(issueQuestion.status, "pending"),
				),
			)
			.groupBy(issueQuestion.issueId);
		for (const { issueId, count } of waiting) {
			const progress = progressByIssue.get(issueId);
			if (progress) progress.waitingQuestions = count;
		}
		const executions = await db
			.select({
				issueId: conversation.issueId,
				status: conversation.status,
				awaitingReply: conversation.awaitingReply,
				stoppedAt: conversation.stoppedAt,
			})
			.from(conversation)
			.where(
				and(
					eq(conversation.workspaceId, workspaceId),
					inArray(conversation.issueId, ids),
					eq(conversation.purpose, "issue_execution"),
					isNull(conversation.parentId),
					isNull(conversation.revokedAt),
				),
			);
		const hasExecution = new Set<string>();
		for (const row of executions) {
			if (!row.issueId) continue;
			hasExecution.add(row.issueId);
			const progress = progressByIssue.get(row.issueId);
			if (!progress || row.stoppedAt) continue;
			if (row.status === "running") progress.runningAgents += 1;
			if (row.status === "failed") progress.failedAgents += 1;
			if (row.awaitingReply) progress.waitingAgents += 1;
		}
		const deliveries = await db
			.select({
				issueId: issueDeliverable.issueId,
				reviewedAt: issueDeliverable.reviewedAt,
			})
			.from(issueDeliverable)
			.where(
				and(
					eq(issueDeliverable.workspaceId, workspaceId),
					inArray(issueDeliverable.issueId, ids),
				),
			);
		for (const row of deliveries) {
			const progress = progressByIssue.get(row.issueId);
			if (!progress) continue;
			progress.deliverables += 1;
			if (!row.reviewedAt) progress.unreviewedDeliverables += 1;
		}
		for (const row of page) {
			const progress = progressByIssue.get(row.id);
			if (progress)
				progress.draft = row.status === "open" && !hasExecution.has(row.id);
		}
	}
	const issues: IssueSummary[] = page.map(
		({ cursorAt: _cursorAt, ...row }) => ({
			...row,
			participants: participantsByIssue.get(row.id) ?? [],
			linkCount: linkCountByIssue.get(row.id) ?? 0,
			progress: progressByIssue.get(row.id) ?? {
				draft: false,
				waitingQuestions: 0,
				waitingAgents: 0,
				runningAgents: 0,
				failedAgents: 0,
				deliverables: 0,
				unreviewedDeliverables: 0,
			},
		}),
	);
	return {
		issues,
		next:
			rows.length > limit && last
				? encodeCursor({ at: last.cursorAt, id: last.id })
				: undefined,
	};
}

/** Edits an Issue's title, body or open/closed status; only a person may change the status. */
export async function updateIssue(
	actorKind: WorkspaceMemberKind,
	actorId: string,
	workspaceId: string,
	issueId: string,
	input: UpdateIssueInput,
): Promise<WorkspaceIssue> {
	await requireWriter(actorKind, actorId, workspaceId);
	return db.transaction(async (tx) => {
		// serializes closing/reopening with deliveries and starts on this Issue
		await lockIssue(tx, issueId);
		const [current] = await tx
			.select()
			.from(issue)
			.where(and(eq(issue.id, issueId), eq(issue.workspaceId, workspaceId)));
		if (!current)
			throw new WorkspaceError("Issue not found", "issueId", "not_found");
		const changes: Partial<typeof issue.$inferInsert> = {};
		if (input.title !== undefined) changes.title = issueTitle(input.title);
		let expectedBodyVersion: number | undefined;
		if (input.body !== undefined) {
			changes.body = issueBody(input.body);
			changes.bodyVersion = sql`${issue.bodyVersion} + 1` as never;
			if (input.bodyVersion === undefined)
				throw new WorkspaceError(
					"Changing the body requires the bodyVersion from reading the Issue. Read the Issue again before saving.",
					"bodyVersion",
					"body_version_required",
				);
			expectedBodyVersion = input.bodyVersion;
		}
		if (input.status !== undefined) {
			const next = issueStatus(input.status);
			if (actorKind !== "user")
				throw new WorkspaceError(
					"Only a person can open or close an Issue",
					"status",
					"forbidden",
				);
			if (next === "closed" && current.status !== "closed") {
				if (await hasActiveIssueWork(tx, current.id))
					throw new WorkspaceError(
						"Stop running or queued work, answer pending Questions and wait for descendant work before closing this Issue",
						"status",
						"active_work",
					);
			}
			changes.status = next;
		}
		// nothing to change: the current Issue, rather than an update with an empty SET
		if (!Object.keys(changes).length) return current;
		changes.updatedAt = new Date();
		const [saved] = await tx
			.update(issue)
			.set(changes)
			.where(
				expectedBodyVersion === undefined
					? eq(issue.id, current.id)
					: and(
							eq(issue.id, current.id),
							eq(issue.bodyVersion, expectedBodyVersion),
						),
			)
			.returning();
		if (!saved) {
			if (expectedBodyVersion !== undefined)
				throw new WorkspaceError(
					"This Issue's body changed since you read it. Read the latest body before deciding how to save; no draft was overwritten.",
					"bodyVersion",
					"body_conflict",
				);
			throw new WorkspaceError("Issue not found", "issueId", "not_found");
		}
		if (changes.status !== undefined && changes.status !== current.status)
			await recordIssueEvent(
				tx,
				workspaceId,
				actorKind,
				actorId,
				"status_changed",
				current.id,
				{ from: current.status, to: changes.status },
			);
		return saved;
	});
}

/** Opens or closes an Issue as a person; no Event when it stays put and reopening starts nothing. */
export async function changeStatus(
	actorKind: WorkspaceMemberKind,
	actorId: string,
	workspaceId: string,
	issueId: string,
	status: IssueStatus,
): Promise<WorkspaceIssue> {
	return updateIssue(actorKind, actorId, workspaceId, issueId, { status });
}

/** The Issue, refusing an unauthorized delete or one in an archived Workspace. */
async function requireDeletableIssue(
	tx: Executor,
	role: Awaited<ReturnType<typeof requireMember>>,
	actorKind: WorkspaceMemberKind,
	actorId: string,
	workspaceId: string,
	issueId: string,
): Promise<WorkspaceIssue> {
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
	return current;
}

/**
 * Refuses deleting an Issue unless the Actor created it or owns an active Workspace. A caller that stops Issue
 * work before deleting checks this first, so a refused delete has no side effect.
 */
export async function requireIssueDeletion(
	actorKind: WorkspaceMemberKind,
	actorId: string,
	workspaceId: string,
	issueId: string,
): Promise<void> {
	const role = await requireMember(actorKind, actorId, workspaceId);
	await requireDeletableIssue(
		db,
		role,
		actorKind,
		actorId,
		workspaceId,
		issueId,
	);
}

/**
 * Deletes an Issue the Actor created or owns, with its Participants and Link rows, in one transaction.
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
		const current = await requireDeletableIssue(
			tx,
			role,
			actorKind,
			actorId,
			workspaceId,
			issueId,
		);
		// permission is settled: stop every root and descendant of the Issue before its rows go
		const trees = await tx.execute<{ id: string }>(
			sql`select id from conversation
				where issue_id = ${current.id}
					or root_id in (select id from conversation where issue_id = ${current.id})`,
		);
		for (const conv of trees.rows)
			await tx.execute(sql`select pg_notify('conversation_stop', ${conv.id})`);
		await tx
			.delete(issueParticipant)
			.where(eq(issueParticipant.issueId, issueId));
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
