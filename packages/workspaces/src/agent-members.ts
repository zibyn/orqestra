import { db } from "@orqestra/db";
import { user, workspace, workspaceMember } from "@orqestra/db/schema";
import { and, asc, desc, eq, ne, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

/** One Agent Member in a Workspace the caller belongs to, for the Agents roster. */
export type WorkspaceAgentMember = {
	workspaceId: string;
	workspaceName: string;
	workspaceState: "active" | "archived" | "deleting";
	agentId: string;
	role: "editor" | "viewer";
	sponsorUserId: string;
	sponsorName: string;
};

/**
 * The Agent Members across Workspaces the User belongs to, read-only: newest-updated Workspace first, then
 * Workspace name and Agent id. Archived Workspaces stay; a Workspace being purged and other Users' Workspaces do not.
 */
export async function listAgentMembers(
	userId: string,
): Promise<WorkspaceAgentMember[]> {
	const agentMember = alias(workspaceMember, "agent_member");
	const sponsor = alias(user, "sponsor");
	return db
		.select({
			workspaceId: workspace.id,
			workspaceName: workspace.name,
			workspaceState: workspace.state,
			agentId: agentMember.actorId,
			role: sql<"editor" | "viewer">`${agentMember.role}`,
			sponsorUserId: sql<string>`${agentMember.sponsorUserId}`,
			// the Sponsor User's name, or their id when that User row is gone
			sponsorName: sql<string>`coalesce(${sponsor.name}, ${agentMember.sponsorUserId})`,
		})
		.from(agentMember)
		.innerJoin(workspace, eq(workspace.id, agentMember.workspaceId))
		.innerJoin(
			workspaceMember,
			and(
				eq(workspaceMember.workspaceId, agentMember.workspaceId),
				eq(workspaceMember.actorKind, "user"),
				eq(workspaceMember.actorId, userId),
			),
		)
		.leftJoin(sponsor, eq(sponsor.id, agentMember.sponsorUserId))
		.where(
			and(eq(agentMember.actorKind, "agent"), ne(workspace.state, "deleting")),
		)
		.orderBy(
			desc(workspace.updatedAt),
			asc(workspace.name),
			asc(workspace.id),
			asc(agentMember.actorId),
		);
}
