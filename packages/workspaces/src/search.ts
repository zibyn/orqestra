import { db } from "@orqestra/db";
import { issue, workspace, workspaceMember } from "@orqestra/db/schema";
import { and, asc, desc, eq, ilike, ne, or, sql } from "drizzle-orm";

const SEARCH_LIMIT = 10;

const escapeLike = (value: string) => value.replace(/[\\%_]/g, "\\$&");

const likePattern = (query: string) => `%${escapeLike(query)}%`;

/** The Issue number a query names as `#N` or `N`, if it names one. */
function issueNumber(query: string): number | undefined {
	const match = /^#?(\d+)$/.exec(query);
	if (!match) return undefined;
	const number = Number(match[1]);
	return number >= 1 && number <= 2_147_483_647 ? number : undefined;
}

/** A Workspace the workspace search returns: its id and name. */
export type SearchWorkspace = {
	id: string;
	name: string;
};

/** An Issue the workspace search returns, with the Workspace it belongs to. */
export type SearchIssue = {
	id: string;
	workspaceId: string;
	workspaceName: string;
	number: number;
	title: string;
};

/** The Workspaces and Issues one workspace search finds, at most 10 of each. */
export type WorkspaceSearchResults = {
	workspaces: SearchWorkspace[];
	issues: SearchIssue[];
};

/**
 * Searches the Workspaces the User is a member of, by name, and their Issues, by title or exact
 * `#N`/`N` number. Workspaces being deleted are gone, as they are from every list.
 */
export async function searchWorkspace(
	userId: string,
	query: string,
): Promise<WorkspaceSearchResults> {
	const q = query.trim();
	if (!q) return { workspaces: [], issues: [] };
	const matches = likePattern(q);
	const number = issueNumber(q);
	const workspaces = await db
		.select({ id: workspace.id, name: workspace.name })
		.from(workspace)
		.innerJoin(
			workspaceMember,
			and(
				eq(workspaceMember.workspaceId, workspace.id),
				eq(workspaceMember.actorKind, "user"),
				eq(workspaceMember.actorId, userId),
			),
		)
		.where(and(ne(workspace.state, "deleting"), ilike(workspace.name, matches)))
		.orderBy(sql`lower(${workspace.name})`, asc(workspace.id))
		.limit(SEARCH_LIMIT);
	const issues = await db
		.select({
			id: issue.id,
			workspaceId: issue.workspaceId,
			workspaceName: workspace.name,
			number: issue.number,
			title: issue.title,
		})
		.from(issue)
		.innerJoin(workspace, eq(workspace.id, issue.workspaceId))
		.innerJoin(
			workspaceMember,
			and(
				eq(workspaceMember.workspaceId, workspace.id),
				eq(workspaceMember.actorKind, "user"),
				eq(workspaceMember.actorId, userId),
			),
		)
		.where(
			and(
				ne(workspace.state, "deleting"),
				number === undefined
					? ilike(issue.title, matches)
					: or(ilike(issue.title, matches), eq(issue.number, number)),
			),
		)
		.orderBy(desc(issue.updatedAt), desc(issue.id))
		.limit(SEARCH_LIMIT);
	return { workspaces, issues };
}
