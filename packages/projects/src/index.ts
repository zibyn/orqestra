import { db } from "@orqestra/db";
import {
	limits,
	type ProjectRole,
	project,
	projectCollaborator,
	user,
} from "@orqestra/db/schema";
import {
	type AnyColumn,
	and,
	asc,
	desc,
	eq,
	ne,
	type SQL,
	sql,
} from "drizzle-orm";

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
const DEFAULT_MAX_COLLABORATORS_PER_PROJECT = 20;

/** A transaction, or the database itself, for the membership changes that must read and write together. */
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Refuses unless the User is the Project's Owner; a non-Collaborator reads as a missing Project. */
async function requireOwner(tx: Tx, userId: string, projectId: string) {
	const [row] = await tx
		.select({ role: projectCollaborator.role })
		.from(projectCollaborator)
		.where(
			and(
				eq(projectCollaborator.projectId, projectId),
				eq(projectCollaborator.userId, userId),
			),
		);
	if (!row) throw new ProjectError("Project not found", "project", "not_found");
	if (row.role !== "owner")
		throw new ProjectError(
			"Only the Owner may change Collaborators",
			"project",
			"forbidden",
		);
}

export type ProjectInput = {
	name: string;
	description?: string;
};

/** What an Owner or Editor may change; absent fields stay as they are, the Brief replaced whole. */
export type ProjectUpdate = {
	name?: string;
	description?: string;
	brief?: string;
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
				"limit",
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
	return (
		db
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
			// a Project being purged is gone from every list as soon as deletion is asked for
			.where(ne(project.state, "deleting"))
			.orderBy(desc(project.updatedAt))
	);
}

/** A Project as an Admin sees it: its metadata and Owner, never its Brief, Conversations, Files or usage. */
export type AdminProject = {
	id: string;
	name: string;
	owner: { id: string; name: string; email: string | null } | null;
	collaborators: number;
	state: (typeof project.$inferSelect)["state"];
	createdAt: Date;
	updatedAt: Date;
};

/**
 * Every Project on the instance, for the Admin console, most recently updated first: metadata only, read without
 * touching the content columns. A Project whose purge has begun stays visible, marked `deleting`, until it is gone.
 */
export async function listProjectsForAdmin(): Promise<AdminProject[]> {
	const rows = await db
		.select({
			id: project.id,
			name: project.name,
			state: project.state,
			createdAt: project.createdAt,
			updatedAt: project.updatedAt,
			ownerId: user.id,
			ownerName: user.name,
			ownerEmail: user.email,
			collaborators: sql<number>`(
				select count(*) from project_collaborator pc where pc.project_id = ${project.id}
			)::int`,
		})
		.from(project)
		.leftJoin(
			projectCollaborator,
			and(
				eq(projectCollaborator.projectId, project.id),
				eq(projectCollaborator.role, "owner"),
			),
		)
		.leftJoin(user, eq(user.id, projectCollaborator.userId))
		.orderBy(desc(project.updatedAt));
	return rows.map((row) => ({
		id: row.id,
		name: row.name,
		owner: row.ownerId
			? { id: row.ownerId, name: row.ownerName ?? "", email: row.ownerEmail }
			: null,
		collaborators: row.collaborators,
		state: row.state,
		createdAt: row.createdAt,
		updatedAt: row.updatedAt,
	}));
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

/** Changes the name, description or Brief; the latter two as a whole, last writer winning. */
export async function updateProject(
	userId: string,
	id: string,
	input: ProjectUpdate,
) {
	const [member] = await db
		.select({ role: projectCollaborator.role, state: project.state })
		.from(projectCollaborator)
		.innerJoin(project, eq(project.id, projectCollaborator.projectId))
		.where(
			and(
				eq(projectCollaborator.projectId, id),
				eq(projectCollaborator.userId, userId),
			),
		);
	if (!member)
		throw new ProjectError("Project not found", "project", "not_found");
	if (member.role === "viewer")
		throw new ProjectError(
			"Only the Owner or an Editor may change the Project",
			"project",
			"forbidden",
		);
	if (member.state !== "active")
		throw new ProjectError(
			"This Project is archived and read-only",
			"project",
			"archived",
		);
	const changes: Partial<typeof project.$inferInsert> = {};
	if (input.name !== undefined) {
		const name = input.name.trim();
		if (!name)
			throw new ProjectError("The name is required", "name", "required");
		if (name.length > 100)
			throw new ProjectError(
				"The name is at most 100 characters",
				"name",
				"too_long",
			);
		changes.name = name;
	}
	if (input.description !== undefined) {
		if (input.description.length > 500)
			throw new ProjectError(
				"The description is at most 500 characters",
				"description",
				"too_long",
			);
		changes.description = input.description;
	}
	if (input.brief !== undefined) {
		if (input.brief.length > 20_000)
			throw new ProjectError(
				"The Brief is at most 20,000 characters",
				"brief",
				"too_long",
			);
		changes.brief = input.brief;
	}
	const [saved] = await db
		.update(project)
		.set(changes)
		.where(eq(project.id, id))
		.returning();
	return saved;
}

/**
 * Adds an existing User, found by exact email, to the Project as an Editor or Viewer; an existing Collaborator's
 * role is updated instead. Only the Owner may add, and the Limits' maxCollaboratorsPerProject caps membership.
 */
export async function addCollaborator(
	ownerId: string,
	projectId: string,
	email: string,
	role: Exclude<ProjectRole, "owner">,
): Promise<void> {
	await db.transaction(async (tx) => {
		await requireOwner(tx, ownerId, projectId);
		const [target] = await tx
			.select({ id: user.id })
			.from(user)
			.where(sql`lower(${user.email}) = lower(${email})`);
		if (!target)
			throw new ProjectError(
				"No User has this email",
				"email",
				"email_not_found",
			);
		const [existing] = await tx
			.select({ role: projectCollaborator.role })
			.from(projectCollaborator)
			.where(
				and(
					eq(projectCollaborator.projectId, projectId),
					eq(projectCollaborator.userId, target.id),
				),
			);
		if (existing) {
			// the Owner changes only by transfer
			if (existing.role === "owner")
				throw new ProjectError(
					"The Owner's role changes only by transfer",
					"userId",
					"forbidden",
				);
			await tx
				.update(projectCollaborator)
				.set({ role })
				.where(
					and(
						eq(projectCollaborator.projectId, projectId),
						eq(projectCollaborator.userId, target.id),
					),
				);
			return;
		}
		const [stored] = await tx
			.select({ max: limits.maxCollaboratorsPerProject })
			.from(limits);
		const max = stored?.max ?? DEFAULT_MAX_COLLABORATORS_PER_PROJECT;
		const [{ members }] = await tx
			.select({ members: sql<number>`count(*)::int` })
			.from(projectCollaborator)
			.where(eq(projectCollaborator.projectId, projectId));
		if (members >= max)
			throw new ProjectError(
				"This Project has reached its Collaborator limit",
				"email",
				"limit",
			);
		await tx
			.insert(projectCollaborator)
			.values({ projectId, userId: target.id, role });
	});
}

/** Changes an Editor's or Viewer's role; the Owner changes only by transfer. */
export async function updateCollaboratorRole(
	ownerId: string,
	projectId: string,
	userId: string,
	role: Exclude<ProjectRole, "owner">,
): Promise<void> {
	await db.transaction(async (tx) => {
		await requireOwner(tx, ownerId, projectId);
		const [target] = await tx
			.select({ role: projectCollaborator.role })
			.from(projectCollaborator)
			.where(
				and(
					eq(projectCollaborator.projectId, projectId),
					eq(projectCollaborator.userId, userId),
				),
			);
		if (!target)
			throw new ProjectError(
				"This User is not a Collaborator",
				"userId",
				"not_found",
			);
		if (target.role === "owner")
			throw new ProjectError(
				"The Owner's role changes only by transfer",
				"userId",
				"forbidden",
			);
		await tx
			.update(projectCollaborator)
			.set({ role })
			.where(
				and(
					eq(projectCollaborator.projectId, projectId),
					eq(projectCollaborator.userId, userId),
				),
			);
	});
}

/** Removes an Editor or Viewer; the Owner must transfer first, so may not remove themselves. */
export async function removeCollaborator(
	ownerId: string,
	projectId: string,
	userId: string,
): Promise<void> {
	await db.transaction(async (tx) => {
		await requireOwner(tx, ownerId, projectId);
		if (userId === ownerId)
			throw new ProjectError(
				"The Owner may not remove themselves; transfer ownership first",
				"userId",
				"forbidden",
			);
		const [removed] = await tx
			.delete(projectCollaborator)
			.where(
				and(
					eq(projectCollaborator.projectId, projectId),
					eq(projectCollaborator.userId, userId),
				),
			)
			.returning({ userId: projectCollaborator.userId });
		if (!removed)
			throw new ProjectError(
				"This User is not a Collaborator",
				"userId",
				"not_found",
			);
	});
}

/**
 * Hands the Project to an existing Collaborator in one transaction: the old Owner becomes an Editor, then the target
 * becomes the Owner, so the one-owner index never sees two.
 */
export async function transferOwner(
	ownerId: string,
	projectId: string,
	userId: string,
): Promise<void> {
	await db.transaction(async (tx) => {
		await requireOwner(tx, ownerId, projectId);
		if (userId === ownerId) return;
		const [target] = await tx
			.select({ role: projectCollaborator.role })
			.from(projectCollaborator)
			.where(
				and(
					eq(projectCollaborator.projectId, projectId),
					eq(projectCollaborator.userId, userId),
				),
			);
		if (!target)
			throw new ProjectError(
				"Only a Collaborator may become the Owner",
				"userId",
				"not_found",
			);
		await tx
			.update(projectCollaborator)
			.set({ role: "editor" })
			.where(
				and(
					eq(projectCollaborator.projectId, projectId),
					eq(projectCollaborator.userId, ownerId),
				),
			);
		await tx
			.update(projectCollaborator)
			.set({ role: "owner" })
			.where(
				and(
					eq(projectCollaborator.projectId, projectId),
					eq(projectCollaborator.userId, userId),
				),
			);
	});
}

/**
 * The Admin's recovery path: hands the Project to any existing User, whether or not they are a Collaborator yet, in
 * one transaction. The old Owner becomes an Editor first, so the one-owner index never sees two.
 */
export async function transferOwnerAsAdmin(
	projectId: string,
	userId: string,
): Promise<void> {
	await db.transaction(async (tx) => {
		const [target] = await tx
			.select({ id: user.id })
			.from(user)
			.where(eq(user.id, userId));
		if (!target)
			throw new ProjectError("User not found", "userId", "not_found");
		const [current] = await tx
			.select({ userId: projectCollaborator.userId })
			.from(projectCollaborator)
			.where(
				and(
					eq(projectCollaborator.projectId, projectId),
					eq(projectCollaborator.role, "owner"),
				),
			);
		if (!current)
			throw new ProjectError("Project not found", "project", "not_found");
		if (current.userId === userId) return;
		await tx
			.update(projectCollaborator)
			.set({ role: "editor" })
			.where(
				and(
					eq(projectCollaborator.projectId, projectId),
					eq(projectCollaborator.userId, current.userId),
				),
			);
		const [existing] = await tx
			.select({ userId: projectCollaborator.userId })
			.from(projectCollaborator)
			.where(
				and(
					eq(projectCollaborator.projectId, projectId),
					eq(projectCollaborator.userId, userId),
				),
			);
		if (existing)
			await tx
				.update(projectCollaborator)
				.set({ role: "owner" })
				.where(
					and(
						eq(projectCollaborator.projectId, projectId),
						eq(projectCollaborator.userId, userId),
					),
				);
		else
			await tx
				.insert(projectCollaborator)
				.values({ projectId, userId, role: "owner" });
	});
}

/** Refuses an archive or unarchive of a Project whose purge is under way: it must not come back. */ async function requireNotDeleting(
	tx: Tx,
	projectId: string,
) {
	const [row] = await tx
		.select({ state: project.state })
		.from(project)
		.where(eq(project.id, projectId));
	if (row?.state === "deleting")
		throw new ProjectError(
			"This Project is being deleted",
			"project",
			"deleting",
		);
}

/** Freezes a Project for all its Collaborators; only the Owner may, and the Project stays readable. */
export async function archiveProject(
	ownerId: string,
	id: string,
): Promise<void> {
	await db.transaction(async (tx) => {
		await requireOwner(tx, ownerId, id);
		await requireNotDeleting(tx, id);
		await tx
			.update(project)
			.set({ state: "archived" })
			.where(eq(project.id, id));
	});
}

/**
 * The Admin's archive, the same state change as the Owner's without the Owner check: a Project being purged is
 * refused, and one already archived stays so.
 */
export async function archiveProjectAsAdmin(id: string): Promise<void> {
	await db.transaction(async (tx) => {
		const [row] = await tx
			.select({ state: project.state })
			.from(project)
			.where(eq(project.id, id));
		if (!row)
			throw new ProjectError("Project not found", "project", "not_found");
		if (row.state === "deleting")
			throw new ProjectError(
				"This Project is being deleted",
				"project",
				"deleting",
			);
		await tx
			.update(project)
			.set({ state: "archived" })
			.where(eq(project.id, id));
	});
}

/** Returns an archived Project to active, so its Collaborators may write again; only the Owner may. */
export async function unarchiveProject(
	ownerId: string,
	id: string,
): Promise<void> {
	await db.transaction(async (tx) => {
		await requireOwner(tx, ownerId, id);
		await requireNotDeleting(tx, id);
		await tx.update(project).set({ state: "active" }).where(eq(project.id, id));
	});
}

/**
 * Starts a permanent deletion: only the Owner of an archived Project may, and the Project leaves every list at once.
 * The purge itself is the caller's, once this has committed.
 */
export async function markDeleting(ownerId: string, id: string): Promise<void> {
	await db.transaction(async (tx) => {
		await requireOwner(tx, ownerId, id);
		const [row] = await tx
			.select({ state: project.state })
			.from(project)
			.where(eq(project.id, id));
		if (!row)
			throw new ProjectError("Project not found", "project", "not_found");
		if (row.state !== "archived")
			throw new ProjectError(
				"Only an archived Project can be deleted",
				"project",
				"not_archived",
			);
		await tx
			.update(project)
			.set({ state: "deleting" })
			.where(eq(project.id, id));
	});
}

/** The Projects whose purge has begun, for the worker to take up again after a crash. */
export async function deletingProjects(): Promise<string[]> {
	const rows = await db
		.select({ id: project.id })
		.from(project)
		.where(eq(project.state, "deleting"));
	return rows.map((row) => row.id);
}

/** The purge's last step: the Collaborator rows and the Project row, in one transaction; running it again deletes nothing. */
export async function finishPurge(id: string): Promise<void> {
	await db.transaction(async (tx) => {
		await tx
			.delete(projectCollaborator)
			.where(eq(projectCollaborator.projectId, id));
		await tx.delete(project).where(eq(project.id, id));
	});
}

/** The Project's Collaborators with their roles, the Owner first. */
export async function listCollaborators(projectId: string) {
	return (
		db
			.select({
				userId: projectCollaborator.userId,
				name: user.name,
				email: user.email,
				role: projectCollaborator.role,
				createdAt: projectCollaborator.createdAt,
			})
			.from(projectCollaborator)
			// a Collaborator whose `user` row is gone still counts, and still shows
			.leftJoin(user, eq(user.id, projectCollaborator.userId))
			.where(eq(projectCollaborator.projectId, projectId))
			.orderBy(asc(projectCollaborator.createdAt), asc(user.name))
	);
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
