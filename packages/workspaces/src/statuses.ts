import { db } from "@orqestra/db";
import {
	type IssueStatusType,
	issue,
	issueStatus,
	type WorkspaceMemberKind,
	workspace,
} from "@orqestra/db/schema";
import { and, asc, eq, sql } from "drizzle-orm";
import { WorkspaceError, workspaceRole } from "./index.ts";

/** A Status as stored, in a Workspace's order. */
export type WorkspaceStatus = typeof issueStatus.$inferSelect;

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Refuses unless the Actor may change Statuses: a non-Member reads as missing, a Viewer as forbidden, an archived Workspace as read-only. */
async function requireWriter(
	actorKind: WorkspaceMemberKind,
	actorId: string,
	workspaceId: string,
) {
	const role = await workspaceRole(actorKind, actorId, workspaceId);
	if (!role)
		throw new WorkspaceError("Workspace not found", "workspace", "not_found");
	if (role === "viewer")
		throw new WorkspaceError(
			"Only the Owner or an Editor may change Statuses",
			"workspace",
			"forbidden",
		);
	const [row] = await db
		.select({ state: workspace.state })
		.from(workspace)
		.where(eq(workspace.id, workspaceId));
	if (row?.state !== "active")
		throw new WorkspaceError(
			"This Workspace is archived and read-only",
			"workspace",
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
		throw new WorkspaceError(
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
	if (!name)
		throw new WorkspaceError("The name is required", "name", "required");
	if (name.length > 50)
		throw new WorkspaceError(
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
	actorKind: WorkspaceMemberKind,
	actorId: string,
	workspaceId: string,
	input: CreateStatusInput,
): Promise<WorkspaceStatus> {
	await requireWriter(actorKind, actorId, workspaceId);
	const name = statusName(input.name);
	const type = statusType(input.type);
	return db.transaction(async (tx: Tx) => {
		const [duplicate] = await tx
			.select({ id: issueStatus.id })
			.from(issueStatus)
			.where(
				and(
					eq(issueStatus.workspaceId, workspaceId),
					eq(issueStatus.name, name),
				),
			);
		if (duplicate)
			throw new WorkspaceError(
				"A Status with this name already exists",
				"name",
				"name_taken",
			);
		const [{ next }] = await tx
			.select({
				next: sql<number>`coalesce(max(${issueStatus.position}), -1) + 1`,
			})
			.from(issueStatus)
			.where(eq(issueStatus.workspaceId, workspaceId));
		const [created] = await tx
			.insert(issueStatus)
			.values({
				workspaceId,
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
	actorKind: WorkspaceMemberKind,
	actorId: string,
	workspaceId: string,
	statusId: string,
	input: UpdateStatusInput,
): Promise<WorkspaceStatus> {
	await requireWriter(actorKind, actorId, workspaceId);
	return db.transaction(async (tx: Tx) => {
		const [current] = await tx
			.select()
			.from(issueStatus)
			.where(
				and(
					eq(issueStatus.id, statusId),
					eq(issueStatus.workspaceId, workspaceId),
				),
			);
		if (!current)
			throw new WorkspaceError("Status not found", "statusId", "not_found");
		const changes: Partial<typeof issueStatus.$inferInsert> = {};
		if (input.name !== undefined) {
			const name = statusName(input.name);
			const [duplicate] = await tx
				.select({ id: issueStatus.id })
				.from(issueStatus)
				.where(
					and(
						eq(issueStatus.workspaceId, workspaceId),
						eq(issueStatus.name, name),
					),
				);
			if (duplicate && duplicate.id !== statusId)
				throw new WorkspaceError(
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
	actorKind: WorkspaceMemberKind,
	actorId: string,
	workspaceId: string,
	statusId: string,
): Promise<void> {
	await requireWriter(actorKind, actorId, workspaceId);
	await db.transaction(async (tx: Tx) => {
		const [current] = await tx
			.select({ id: issueStatus.id })
			.from(issueStatus)
			.where(
				and(
					eq(issueStatus.id, statusId),
					eq(issueStatus.workspaceId, workspaceId),
				),
			);
		if (!current)
			throw new WorkspaceError("Status not found", "statusId", "not_found");
		const [{ count }] = await tx
			.select({ count: sql<number>`count(*)::int` })
			.from(issueStatus)
			.where(eq(issueStatus.workspaceId, workspaceId));
		if (count <= 1)
			throw new WorkspaceError(
				"A Workspace keeps at least one Status",
				"statusId",
				"last_status",
			);
		const [used] = await tx
			.select({ id: issue.id })
			.from(issue)
			.where(eq(issue.statusId, statusId));
		if (used)
			throw new WorkspaceError(
				"An Issue uses this Status",
				"statusId",
				"status_in_use",
			);
		await tx.delete(issueStatus).where(eq(issueStatus.id, statusId));
	});
}

/** The Status a new Issue takes: the first `todo` by position, else the first by position. */
export async function defaultStatusId(
	workspaceId: string,
): Promise<string | undefined> {
	const rows = await db
		.select({ id: issueStatus.id, type: issueStatus.type })
		.from(issueStatus)
		.where(eq(issueStatus.workspaceId, workspaceId))
		.orderBy(asc(issueStatus.position), asc(issueStatus.name));
	return (rows.find((row) => row.type === "todo") ?? rows[0])?.id;
}

export async function listStatuses(
	actorKind: WorkspaceMemberKind,
	actorId: string,
	workspaceId: string,
): Promise<WorkspaceStatus[]> {
	if (!(await workspaceRole(actorKind, actorId, workspaceId)))
		throw new WorkspaceError("Workspace not found", "workspace", "not_found");
	return db
		.select()
		.from(issueStatus)
		.where(eq(issueStatus.workspaceId, workspaceId))
		.orderBy(asc(issueStatus.position), asc(issueStatus.name));
}
