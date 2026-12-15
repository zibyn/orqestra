import { db } from "@orqestra/db";
import { issue, project, projectMember } from "@orqestra/db/schema";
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

/** A Project the workspace search returns: its id and name. */
export type SearchProject = {
	id: string;
	name: string;
};

/** An Issue the workspace search returns, with the Project it belongs to. */
export type SearchIssue = {
	id: string;
	projectId: string;
	projectName: string;
	number: number;
	title: string;
};

/** The Projects and Issues one workspace search finds, at most 10 of each. */
export type WorkspaceSearch = {
	projects: SearchProject[];
	issues: SearchIssue[];
};

/**
 * Searches the Projects the User is a member of, by name, and their Issues, by title or exact
 * `#N`/`N` number. Projects being deleted are gone, as they are from every list.
 */
export async function searchWorkspace(
	userId: string,
	query: string,
): Promise<WorkspaceSearch> {
	const q = query.trim();
	if (!q) return { projects: [], issues: [] };
	const matches = likePattern(q);
	const number = issueNumber(q);
	const projects = await db
		.select({ id: project.id, name: project.name })
		.from(project)
		.innerJoin(
			projectMember,
			and(
				eq(projectMember.projectId, project.id),
				eq(projectMember.actorKind, "user"),
				eq(projectMember.actorId, userId),
			),
		)
		.where(and(ne(project.state, "deleting"), ilike(project.name, matches)))
		.orderBy(sql`lower(${project.name})`, asc(project.id))
		.limit(SEARCH_LIMIT);
	const issues = await db
		.select({
			id: issue.id,
			projectId: issue.projectId,
			projectName: project.name,
			number: issue.number,
			title: issue.title,
		})
		.from(issue)
		.innerJoin(project, eq(project.id, issue.projectId))
		.innerJoin(
			projectMember,
			and(
				eq(projectMember.projectId, project.id),
				eq(projectMember.actorKind, "user"),
				eq(projectMember.actorId, userId),
			),
		)
		.where(
			and(
				ne(project.state, "deleting"),
				number === undefined
					? ilike(issue.title, matches)
					: or(ilike(issue.title, matches), eq(issue.number, number)),
			),
		)
		.orderBy(desc(issue.updatedAt), desc(issue.id))
		.limit(SEARCH_LIMIT);
	return { projects, issues };
}
