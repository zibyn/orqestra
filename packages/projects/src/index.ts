import { db } from "@orqestra/db";
import {
	limits,
	type ProjectRole,
	project,
	projectCollaborator,
} from "@orqestra/db/schema";
import { type AnyColumn, and, desc, eq, type SQL, sql } from "drizzle-orm";

/** A request about a Project that may not be made as it stands; `field` and `code` say why, for the api's error body. */
export class ProjectError extends Error {
	override name = "ProjectError";
	constructor(
		message: string,
		readonly field: string,
		readonly code: string,
	) {
		super(message);
	}
}

/** The Limits' value until an Admin saves one. */
const DEFAULT_MAX_PROJECTS_PER_USER = 20;

export type ProjectInput = {
	name: string;
	description?: string;
};

/**
 * Creates a Project and the Owner's Collaborator row in one transaction, refusing one past the Limits'
 * maxProjectsPerUser, counted over the Projects the User owns.
 */
export async function createProject(
	userId: string,
	input: ProjectInput,
): Promise<string> {
	return db.transaction(async (tx) => {
		const [stored] = await tx
			.select({ max: limits.maxProjectsPerUser })
			.from(limits);
		const maxProjects = stored?.max ?? DEFAULT_MAX_PROJECTS_PER_USER;
		const [{ owned }] = await tx
			.select({ owned: sql<number>`count(*)::int` })
			.from(projectCollaborator)
			.where(
				and(
					eq(projectCollaborator.userId, userId),
					eq(projectCollaborator.role, "owner"),
				),
			);
		if (owned >= maxProjects)
			throw new ProjectError(
				"You have reached the limit of Projects",
				"name",
				"max_projects_reached",
			);
		const [{ id }] = await tx
			.insert(project)
			.values({
				name: input.name,
				description: input.description ?? "",
			})
			.returning({ id: project.id });
		await tx
			.insert(projectCollaborator)
			.values({ projectId: id, userId, role: "owner" });
		return id;
	});
}

/** The Projects the User takes part in, with their role, most recently updated first. */
export async function listProjects(userId: string) {
	return db
		.select({
			id: project.id,
			name: project.name,
			description: project.description,
			state: project.state,
			role: projectCollaborator.role,
			createdAt: project.createdAt,
			updatedAt: project.updatedAt,
		})
		.from(project)
		.innerJoin(
			projectCollaborator,
			and(
				eq(projectCollaborator.projectId, project.id),
				eq(projectCollaborator.userId, userId),
			),
		)
		.orderBy(desc(project.updatedAt));
}

/** A Project the User takes part in, with their role; undefined when they do not, so a route answers 404. */
export async function getProject(userId: string, id: string) {
	const [row] = await db
		.select({
			id: project.id,
			name: project.name,
			description: project.description,
			brief: project.brief,
			state: project.state,
			role: projectCollaborator.role,
			createdAt: project.createdAt,
			updatedAt: project.updatedAt,
		})
		.from(project)
		.innerJoin(
			projectCollaborator,
			and(
				eq(projectCollaborator.projectId, project.id),
				eq(projectCollaborator.userId, userId),
			),
		)
		.where(eq(project.id, id));
	return row;
}

/** The User's role in the Project, or undefined when they are not a Collaborator. */
export async function projectRole(
	userId: string,
	projectId: string,
): Promise<ProjectRole | undefined> {
	const [row] = await db
		.select({ role: projectCollaborator.role })
		.from(projectCollaborator)
		.where(
			and(
				eq(projectCollaborator.projectId, projectId),
				eq(projectCollaborator.userId, userId),
			),
		);
	return row?.role;
}

/**
 * The one SQL predicate for read access to a Project: any Collaborator may read it. Takes the column holding the
 * Project id, so a Conversation's, a File's or the Projects table's all use the same check.
 */
export const readableProject = (
	userId: string,
	projectId: AnyColumn | SQL,
): SQL => sql`exists (
	select 1 from project_collaborator pc
	where pc.project_id = ${projectId} and pc.user_id = ${userId}
)`;

/** The one SQL predicate for write access to a Project: an Owner or Editor of an active one. */
export const writableProject = (
	userId: string,
	projectId: AnyColumn | SQL,
): SQL => sql`exists (
	select 1 from project_collaborator pc
	join project p on p.id = pc.project_id
	where pc.project_id = ${projectId} and pc.user_id = ${userId}
		and pc.role in ('owner', 'editor') and p.state = 'active'
)`;
