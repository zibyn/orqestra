import { db } from "@orqestra/db";
import {
	type IssueStatusType,
	issue,
	issueStatus,
	type ProjectMemberKind,
	project,
} from "@orqestra/db/schema";
import { and, asc, eq, sql } from "drizzle-orm";
import { ProjectError, projectRole } from "./index.ts";

/** A Status as stored, in a Project's order. */
export type ProjectStatus = typeof issueStatus.$inferSelect;

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Refuses unless the Actor may change Statuses: a non-Member reads as missing, a Viewer as forbidden, an archived Project as read-only. */
async function requireWriter(
	actorKind: ProjectMemberKind,
	actorId: string,
	projectId: string,
) {
	const role = await projectRole(actorKind, actorId, projectId);
	if (!role)
		throw new ProjectError("Project not found", "project", "not_found");
	if (role === "viewer")
		throw new ProjectError(
			"Only the Owner or an Editor may change Statuses",
			"project",
			"forbidden",
		);
	const [row] = await db
		.select({ state: project.state })
		.from(project)
		.where(eq(project.id, projectId));
	if (row?.state !== "active")
		throw new ProjectError(
			"This Project is archived and read-only",
			"project",
			"archived",
		);
}

const STATUS_TYPES = new Set<IssueStatusType>([
	"todo",
	"active",
	"done",
	"canceled",
]);

/** Refuses a type the table would reject, so callers get the same error shape. */
function statusType(type: IssueStatusType): IssueStatusType {
	if (!STATUS_TYPES.has(type))
		throw new ProjectError(
			"The type must be todo, active, done or canceled",
			"type",
			"invalid_type",
		);
	return type;
}

/** Trims a Status name and refuses one the table would reject, so callers get the same error shape. */ function statusName(
	raw: string,
): string {
	const name = raw.trim();
	if (!name) throw new ProjectError("The name is required", "name", "required");
	if (name.length > 50)
		throw new ProjectError(
			"The name is at most 50 characters",
			"name",
			"too_long",
		);
	return name;
}

export type CreateStatusInput = {
	name: string;
	type: IssueStatusType;
	position?: number;
};

export async function createStatus(
	actorKind: ProjectMemberKind,
	actorId: string,
	projectId: string,
	input: CreateStatusInput,
): Promise<ProjectStatus> {
	await requireWriter(actorKind, actorId, projectId);
	const name = statusName(input.name);
	const type = statusType(input.type);
	return db.transaction(async (tx: Tx) => {
		const [duplicate] = await tx
			.select({ id: issueStatus.id })
			.from(issueStatus)
			.where(
				and(eq(issueStatus.projectId, projectId), eq(issueStatus.name, name)),
			);
		if (duplicate)
			throw new ProjectError(
				"A Status with this name already exists",
				"name",
				"name_taken",
			);
		const [{ next }] = await tx
			.select({
				next: sql<number>`coalesce(max(${issueStatus.position}), -1) + 1`,
			})
			.from(issueStatus)
			.where(eq(issueStatus.projectId, projectId));
		const [created] = await tx
			.insert(issueStatus)
			.values({
				projectId,
				name,
				type,
				position: input.position ?? next,
			})
			.returning();
		return created;
	});
}

export type UpdateStatusInput = {
	name?: string;
	type?: IssueStatusType;
	position?: number;
};

export async function updateStatus(
	actorKind: ProjectMemberKind,
	actorId: string,
	projectId: string,
	statusId: string,
	input: UpdateStatusInput,
): Promise<ProjectStatus> {
	await requireWriter(actorKind, actorId, projectId);
	return db.transaction(async (tx: Tx) => {
		const [current] = await tx
			.select()
			.from(issueStatus)
			.where(
				and(eq(issueStatus.id, statusId), eq(issueStatus.projectId, projectId)),
			);
		if (!current)
			throw new ProjectError("Status not found", "statusId", "not_found");
		const changes: Partial<typeof issueStatus.$inferInsert> = {};
		if (input.name !== undefined) {
			const name = statusName(input.name);
			const [duplicate] = await tx
				.select({ id: issueStatus.id })
				.from(issueStatus)
				.where(
					and(eq(issueStatus.projectId, projectId), eq(issueStatus.name, name)),
				);
			if (duplicate && duplicate.id !== statusId)
				throw new ProjectError(
					"A Status with this name already exists",
					"name",
					"name_taken",
				);
			changes.name = name;
		}
		if (input.type !== undefined) changes.type = statusType(input.type);
		if (input.position !== undefined) changes.position = input.position;
		// nothing to change: the current Status, rather than an update with an empty SET
		if (!Object.keys(changes).length) return current;
		const [saved] = await tx
			.update(issueStatus)
			.set(changes)
			.where(eq(issueStatus.id, statusId))
			.returning();
		return saved;
	});
}

export async function deleteStatus(
	actorKind: ProjectMemberKind,
	actorId: string,
	projectId: string,
	statusId: string,
): Promise<void> {
	await requireWriter(actorKind, actorId, projectId);
	await db.transaction(async (tx: Tx) => {
		const [current] = await tx
			.select({ id: issueStatus.id })
			.from(issueStatus)
			.where(
				and(eq(issueStatus.id, statusId), eq(issueStatus.projectId, projectId)),
			);
		if (!current)
			throw new ProjectError("Status not found", "statusId", "not_found");
		const [{ count }] = await tx
			.select({ count: sql<number>`count(*)::int` })
			.from(issueStatus)
			.where(eq(issueStatus.projectId, projectId));
		if (count <= 1)
			throw new ProjectError(
				"A Project keeps at least one Status",
				"statusId",
				"last_status",
			);
		const [used] = await tx
			.select({ id: issue.id })
			.from(issue)
			.where(eq(issue.statusId, statusId));
		if (used)
			throw new ProjectError(
				"An Issue uses this Status",
				"statusId",
				"status_in_use",
			);
		await tx.delete(issueStatus).where(eq(issueStatus.id, statusId));
	});
}

/** The Status a new Issue takes: the first `todo` by position, else the first by position. */
export async function defaultStatusId(
	projectId: string,
): Promise<string | undefined> {
	const rows = await db
		.select({ id: issueStatus.id, type: issueStatus.type })
		.from(issueStatus)
		.where(eq(issueStatus.projectId, projectId))
		.orderBy(asc(issueStatus.position), asc(issueStatus.name));
	return (rows.find((row) => row.type === "todo") ?? rows[0])?.id;
}

export async function listStatuses(
	actorKind: ProjectMemberKind,
	actorId: string,
	projectId: string,
): Promise<ProjectStatus[]> {
	if (!(await projectRole(actorKind, actorId, projectId)))
		throw new ProjectError("Project not found", "project", "not_found");
	return db
		.select()
		.from(issueStatus)
		.where(eq(issueStatus.projectId, projectId))
		.orderBy(asc(issueStatus.position), asc(issueStatus.name));
}
