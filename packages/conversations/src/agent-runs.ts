import { db } from "@orqestra/db";
import {
	conversation,
	issue,
	project,
	projectMember,
	type RunFailure,
} from "@orqestra/db/schema";
import { readableProject } from "@orqestra/projects";
import { and, eq, isNotNull, isNull, ne, or, sql } from "drizzle-orm";

/** How an Agent session stands, derived from its Conversation's existing fields. */
export type AgentRunStatus = "running" | "waiting" | "failed" | "idle";

/** One top-level Project Agent session, as the global Agents page lists it. */
export type AgentRun = {
	id: string;
	kind: "issue" | "project";
	projectId: string;
	projectName: string;
	projectState: "active" | "archived" | "deleting";
	issueId: string | null;
	issueNumber: number | null;
	issueTitle: string | null;
	/** A private Project Conversation's title; null for an Issue conversation or an untitled chat. */
	title: string | null;
	agentId: string;
	agentName: string;
	status: AgentRunStatus;
	awaitingReply: boolean;
	failure: RunFailure | null;
	updatedAt: Date;
	/** Whether the caller may Stop this Conversation through the existing Conversation stop path. */
	canStop: boolean;
};

export type AgentRunPage = {
	items: AgentRun[];
	next?: string;
};

/** One Project Agent's visible top-level sessions, aggregated over all of them. */
export type AgentRunSummary = {
	projectId: string;
	agentId: string;
	status: AgentRunStatus;
	/** Sessions that are not idle. */
	activeCount: number;
	totalCount: number;
};

export type ListAgentRunsQuery = {
	projectId?: string;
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

const effectiveProjectId = sql`coalesce(${conversation.projectId}, ${conversation.contextProjectId})`;

const summaryStatus = sql<AgentRunStatus>`case
	when bool_or((${runStatus}) = 'waiting') then 'waiting'
	when bool_or((${runStatus}) = 'failed') then 'failed'
	when bool_or((${runStatus}) = 'running') then 'running'
	else 'idle'
end`;

const MAX_LIMIT = 100;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const AT = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})(?:\.\d{1,6})?$/;

/** The one visibility predicate for Agent sessions: top-level, with an Agent, in a Project the caller may see. */
const visibleAgentRuns = (userId: string) =>
	and(
		isNotNull(conversation.agentId),
		isNull(conversation.parentId),
		ne(project.state, "deleting"),
		or(
			and(
				isNotNull(conversation.projectId),
				readableProject("user", userId, conversation.projectId),
			),
			and(
				isNull(conversation.projectId),
				isNotNull(conversation.contextProjectId),
				eq(conversation.userId, userId),
			),
		),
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

/** The caller's visible top-level Project Agent sessions, newest first; read-only. */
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
			conversationProjectId: conversation.projectId,
			projectId: project.id,
			projectName: project.name,
			projectState: project.state,
			myRole: projectMember.role,
			issueId: issue.id,
			issueNumber: issue.number,
			issueTitle: issue.title,
			title: conversation.title,
			agentId: sql<string>`${conversation.agentId}`,
			status: runStatus,
			awaitingReply: conversation.awaitingReply,
			failure: conversation.failure,
			updatedAt: conversation.updatedAt,
			cursorAt: sql<string>`to_char(${conversation.updatedAt}, 'YYYY-MM-DD HH24:MI:SS.US')`,
		})
		.from(conversation)
		.innerJoin(project, sql`${project.id} = ${effectiveProjectId}`)
		.leftJoin(issue, eq(issue.id, conversation.issueId))
		.leftJoin(
			projectMember,
			and(
				eq(projectMember.projectId, project.id),
				eq(projectMember.actorKind, "user"),
				eq(projectMember.actorId, userId),
			),
		)
		.where(
			and(
				visibleAgentRuns(userId),
				query.projectId ? eq(project.id, query.projectId) : undefined,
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
		({
			cursorAt: _cursorAt,
			conversationProjectId,
			userId: ownerId,
			myRole,
			...row
		}): AgentRun => {
			// Stop has the existing Conversation checks: a private Project Conversation's owner may stop it;
			// an Issue conversation's Owner, or its Editor when it is theirs; never in an archived Project.
			const canStop =
				row.projectState === "active" &&
				(conversationProjectId === null ||
					myRole === "owner" ||
					(myRole === "editor" && ownerId === userId));
			return {
				id: row.id,
				kind: row.issueId ? "issue" : "project",
				projectId: row.projectId,
				projectName: row.projectName,
				projectState: row.projectState,
				issueId: row.issueId,
				issueNumber: row.issueNumber,
				issueTitle: row.issueTitle,
				title: row.title,
				agentId: row.agentId,
				agentName: agentName(row.agentId),
				status: row.status,
				awaitingReply: row.awaitingReply,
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

/** Aggregates the caller's visible Project Agent sessions per Project and Agent; read-only. */
export async function summarizeAgentRunsOf(
	userId: string,
): Promise<AgentRunSummary[]> {
	return db
		.select({
			projectId: project.id,
			agentId: sql<string>`${conversation.agentId}`,
			status: summaryStatus,
			activeCount: sql<number>`(count(*) filter (where (${runStatus}) <> 'idle'))::int`,
			totalCount: sql<number>`count(*)::int`,
		})
		.from(conversation)
		.innerJoin(project, sql`${project.id} = ${effectiveProjectId}`)
		.where(visibleAgentRuns(userId))
		.groupBy(project.id, conversation.agentId)
		.orderBy(project.id, conversation.agentId);
}
