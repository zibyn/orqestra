import { db } from "@orqestra/db";
import { project, projectMember, user } from "@orqestra/db/schema";
import { and, asc, desc, eq, ne, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

/** One Agent Member in a Project the caller belongs to, for the Agents roster. */
export type ProjectAgentMember = {
	projectId: string;
	projectName: string;
	projectState: "active" | "archived" | "deleting";
	agentId: string;
	role: "editor" | "viewer";
	sponsorUserId: string;
	sponsorName: string;
};

/**
 * The Agent Members across Projects the User belongs to, read-only: newest-updated Project first, then
 * Project name and Agent id. Archived Projects stay; a Project being purged and other Users' Projects do not.
 */
export async function listAgentMembers(
	userId: string,
): Promise<ProjectAgentMember[]> {
	const agentMember = alias(projectMember, "agent_member");
	const sponsor = alias(user, "sponsor");
	return db
		.select({
			projectId: project.id,
			projectName: project.name,
			projectState: project.state,
			agentId: agentMember.actorId,
			role: sql<"editor" | "viewer">`${agentMember.role}`,
			sponsorUserId: sql<string>`${agentMember.sponsorUserId}`,
			// the Sponsor User's name, or their id when that User row is gone
			sponsorName: sql<string>`coalesce(${sponsor.name}, ${agentMember.sponsorUserId})`,
		})
		.from(agentMember)
		.innerJoin(project, eq(project.id, agentMember.projectId))
		.innerJoin(
			projectMember,
			and(
				eq(projectMember.projectId, agentMember.projectId),
				eq(projectMember.actorKind, "user"),
				eq(projectMember.actorId, userId),
			),
		)
		.leftJoin(sponsor, eq(sponsor.id, agentMember.sponsorUserId))
		.where(
			and(eq(agentMember.actorKind, "agent"), ne(project.state, "deleting")),
		)
		.orderBy(
			desc(project.updatedAt),
			asc(project.name),
			asc(project.id),
			asc(agentMember.actorId),
		);
}
