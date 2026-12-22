import { db } from "@orqestra/db";
import {
	conversation,
	issue,
	issueQuestion,
	type RunFailure,
	workspace,
	workspaceMember,
} from "@orqestra/db/schema";
import { readableWorkspace } from "@orqestra/workspaces";
import { and, eq, isNotNull, isNull, ne, sql } from "drizzle-orm";

/** How an Agent session stands, derived from its Conversation's existing fields. */
export type AgentRunStatus = "running" | "waiting" | "failed" | "idle";

/** One top-level Workspace Agent session, as the global Agents page lists it. */
export type AgentRun = {
	id: string;
	kind: "issue" | "workspace";
	workspaceId: string;
	workspaceName: string;
	workspaceState: "active" | "archived" | "deleting";
	issueId: string | null;
	issueNumber: number | null;
	issueTitle: string | null;
	/** A private Workspace Conversation's title; null for an Issue conversation or an untitled chat. */
	title: string | null;
	agentId: string;
	agentName: string;
	status: AgentRunStatus;
	awaitingReply: boolean;
	/** The exact pending Question of a waiting Issue execution, when one is recorded. */
	questionId: string | null;
	/** The public Question comment to open; null when only the Question row id locates it. */
	questionMessageId: number | null;
	failure: RunFailure | null;
	updatedAt: Date;
	/** Whether the caller may Stop this Conversation through the existing Conversation stop path. */
	canStop: boolean;
};

export type AgentRunPage = {
	items: AgentRun[];
	next?: string;
};

/** One Workspace Agent's visible top-level sessions, aggregated over all of them. */
export type AgentRunSummary = {
	workspaceId: string;
	agentId: string;
	status: AgentRunStatus;
	/** Sessions that are not idle. */
	activeCount: number;
	totalCount: number;
};

export type ListAgentRunsQuery = {
	workspaceId?: string;
	agentId?: string;
	status?: AgentRunStatus;
	cursor?: string;
	limit?: number;
};

/** Resolves an Agent Definition's display name; the id when it is gone. */
export type AgentRunAgentName = (agentId: string) => string;

const runStatus = sql<AgentRunStatus>`case
	when ${conversation.status} = 'running' then 'running'
	when ${conversation.awaitingReply} then 'waiting'
	when ${conversation.status} = 'failed' then 'failed'
	else 'idle'
end`;

const summaryStatus = sql<AgentRunStatus>`case
	when bool_or((${runStatus}) = 'waiting') then 'waiting'
	when bool_or((${runStatus}) = 'failed') then 'failed'
	when bool_or((${runStatus}) = 'running') then 'running'
	else 'idle'
end`;

const MAX_LIMIT = 100;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const AT = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})(?:\.\d{1,6})?$/;

/** The one visibility predicate for Agent sessions: top-level, with an Agent, in a Workspace the caller may see. */
const visibleAgentRuns = (userId: string) =>
	and(
		isNotNull(conversation.agentId),
		isNotNull(conversation.workspaceId),
		isNull(conversation.parentId),
		ne(workspace.state, "deleting"),
		readableWorkspace("user", userId, conversation.workspaceId),
	);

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

/** `(updated_at, id)` of the last session, as Postgres wrote it, kept opaque and microsecond-precise. */
const encodeCursor = (run: { at: string; id: string }) =>
	Buffer.from(JSON.stringify(run)).toString("base64url");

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

/** The caller's visible top-level Workspace Agent sessions, newest first; read-only. */
export async function listAgentRunsOf(
	userId: string,
	query: ListAgentRunsQuery,
	agentName: AgentRunAgentName,
): Promise<AgentRunPage> {
	const limit = Math.min(Math.max(query.limit ?? 50, 1), MAX_LIMIT);
	const cursor = decodeCursor(query.cursor);
	const rows = await db
		.select({
			id: conversation.id,
			userId: conversation.userId,
			workspaceId: workspace.id,
			workspaceName: workspace.name,
			workspaceState: workspace.state,
			myRole: workspaceMember.role,
			issueId: issue.id,
			issueNumber: issue.number,
			issueTitle: issue.title,
			title: conversation.title,
			agentId: sql<string>`${conversation.agentId}`,
			status: runStatus,
			awaitingReply: conversation.awaitingReply,
			questionId: issueQuestion.id,
			questionMessageId: issueQuestion.publicMessageId,
			failure: conversation.failure,
			updatedAt: conversation.updatedAt,
			cursorAt: sql<string>`to_char(${conversation.updatedAt}, 'YYYY-MM-DD HH24:MI:SS.US')`,
		})
		.from(conversation)
		.innerJoin(workspace, eq(workspace.id, conversation.workspaceId))
		.leftJoin(issue, eq(issue.id, conversation.issueId))
		.leftJoin(
			issueQuestion,
			and(
				eq(issueQuestion.conversationId, conversation.id),
				eq(issueQuestion.status, "pending"),
			),
		)
		.leftJoin(
			workspaceMember,
			and(
				eq(workspaceMember.workspaceId, workspace.id),
				eq(workspaceMember.actorKind, "user"),
				eq(workspaceMember.actorId, userId),
			),
		)
		.where(
			and(
				visibleAgentRuns(userId),
				query.workspaceId ? eq(workspace.id, query.workspaceId) : undefined,
				query.agentId ? eq(conversation.agentId, query.agentId) : undefined,
				query.status ? sql`${runStatus} = ${query.status}` : undefined,
				cursor
					? sql`(${conversation.updatedAt}, ${conversation.id}) < (${cursor.at}::timestamp, ${cursor.id}::uuid)`
					: undefined,
			),
		)
		// matches conversation_agent_idx's pathkeys, so the global list reads it in order without sorting
		.orderBy(
			sql`${conversation.updatedAt} desc nulls last`,
			sql`${conversation.id} desc nulls last`,
		)
		.limit(limit + 1);
	const page = rows.slice(0, limit);
	const last = page.at(-1);
	const items = page.map(
		({ cursorAt: _cursorAt, userId: ownerId, myRole, ...row }): AgentRun => {
			// Stop has the existing Conversation checks: an Issue conversation's Owner, or its Editor when it is theirs;
			// never in an archived Workspace.
			const canStop =
				row.workspaceState === "active" &&
				(myRole === "owner" || (myRole === "editor" && ownerId === userId));
			return {
				id: row.id,
				kind: row.issueId ? "issue" : "workspace",
				workspaceId: row.workspaceId,
				workspaceName: row.workspaceName,
				workspaceState: row.workspaceState,
				issueId: row.issueId,
				issueNumber: row.issueNumber,
				issueTitle: row.issueTitle,
				// Issue execution transcripts are private to their Sponsor; the Issue carries the public title
				title: row.issueId ? null : row.title,
				agentId: row.agentId,
				agentName: agentName(row.agentId),
				status: row.status,
				awaitingReply: row.awaitingReply,
				questionId: row.questionId,
				questionMessageId: row.questionMessageId,
				failure: row.status === "failed" ? (row.failure ?? "error") : null,
				updatedAt: row.updatedAt,
				canStop,
			};
		},
	);
	return {
		items,
		next:
			rows.length > limit && last
				? encodeCursor({ at: last.cursorAt, id: last.id })
				: undefined,
	};
}

/** Aggregates the caller's visible Workspace Agent sessions per Workspace and Agent; read-only. */
export async function summarizeAgentRunsOf(
	userId: string,
): Promise<AgentRunSummary[]> {
	return db
		.select({
			workspaceId: workspace.id,
			agentId: sql<string>`${conversation.agentId}`,
			status: summaryStatus,
			activeCount: sql<number>`(count(*) filter (where (${runStatus}) <> 'idle'))::int`,
			totalCount: sql<number>`count(*)::int`,
		})
		.from(conversation)
		.innerJoin(workspace, eq(workspace.id, conversation.workspaceId))
		.where(visibleAgentRuns(userId))
		.groupBy(workspace.id, conversation.agentId)
		.orderBy(workspace.id, conversation.agentId);
}
