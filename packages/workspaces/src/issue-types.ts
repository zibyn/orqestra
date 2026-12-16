import { db } from "@orqestra/db";
import {
	issue,
	issueType,
	type WorkspaceMemberKind,
} from "@orqestra/db/schema";
import { and, asc, eq, ne, sql } from "drizzle-orm";
import { requireMember, requireWriter, WorkspaceError } from "./index.ts";

/** An Issue Type as stored. */
export type WorkspaceIssueType = typeof issueType.$inferSelect;

export type CreateIssueTypeInput = {
	name: string;
	icon?: string | null;
	color?: string | null;
	position?: number;
	isDefault?: boolean;
};

export type UpdateIssueTypeInput = {
	name?: string;
	icon?: string | null;
	color?: string | null;
	position?: number;
	isDefault?: boolean;
};

/** Trims a Type name and refuses one the table would reject, so callers get the same error shape. */
function typeName(raw: string): string {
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

/** The Issue Types of a Workspace, in order; any Member may read them. */
export async function listIssueTypes(
	actorKind: WorkspaceMemberKind,
	actorId: string,
	workspaceId: string,
): Promise<WorkspaceIssueType[]> {
	await requireMember(actorKind, actorId, workspaceId);
	return db
		.select()
		.from(issueType)
		.where(eq(issueType.workspaceId, workspaceId))
		.orderBy(asc(issueType.position), asc(issueType.name));
}

/** Adds an Issue Type at the end, or at an explicit position; the default moves to it when asked. */
export async function createIssueType(
	actorKind: WorkspaceMemberKind,
	actorId: string,
	workspaceId: string,
	input: CreateIssueTypeInput,
): Promise<WorkspaceIssueType> {
	await requireWriter(actorKind, actorId, workspaceId);
	const name = typeName(input.name);
	return db.transaction(async (tx) => {
		const [duplicate] = await tx
			.select({ id: issueType.id })
			.from(issueType)
			.where(
				and(eq(issueType.workspaceId, workspaceId), eq(issueType.name, name)),
			);
		if (duplicate)
			throw new WorkspaceError(
				"An Issue Type with this name already exists",
				"name",
				"name_taken",
			);
		if (input.isDefault)
			await tx
				.update(issueType)
				.set({ isDefault: false })
				.where(
					and(
						eq(issueType.workspaceId, workspaceId),
						eq(issueType.isDefault, true),
					),
				);
		const [{ next }] = await tx
			.select({
				next: sql<number>`coalesce(max(${issueType.position}), -1) + 1`,
			})
			.from(issueType)
			.where(eq(issueType.workspaceId, workspaceId));
		const [created] = await tx
			.insert(issueType)
			.values({
				workspaceId,
				name,
				icon: input.icon ?? null,
				color: input.color ?? null,
				position: input.position ?? next,
				isDefault: input.isDefault ?? false,
			})
			.returning();
		return created;
	});
}

/** Renames, restyles, reorders or re-defaults a Type; setting one default clears the old one. */
export async function updateIssueType(
	actorKind: WorkspaceMemberKind,
	actorId: string,
	workspaceId: string,
	typeId: string,
	input: UpdateIssueTypeInput,
): Promise<WorkspaceIssueType> {
	await requireWriter(actorKind, actorId, workspaceId);
	return db.transaction(async (tx) => {
		const [current] = await tx
			.select()
			.from(issueType)
			.where(
				and(eq(issueType.id, typeId), eq(issueType.workspaceId, workspaceId)),
			);
		if (!current)
			throw new WorkspaceError("Issue Type not found", "typeId", "not_found");
		const changes: Partial<typeof issueType.$inferInsert> = {};
		if (input.name !== undefined) {
			const name = typeName(input.name);
			const [duplicate] = await tx
				.select({ id: issueType.id })
				.from(issueType)
				.where(
					and(
						eq(issueType.workspaceId, workspaceId),
						eq(issueType.name, name),
						ne(issueType.id, typeId),
					),
				);
			if (duplicate)
				throw new WorkspaceError(
					"An Issue Type with this name already exists",
					"name",
					"name_taken",
				);
			changes.name = name;
		}
		if (input.icon !== undefined) changes.icon = input.icon;
		if (input.color !== undefined) changes.color = input.color;
		if (input.position !== undefined) changes.position = input.position;
		if (input.isDefault === true && !current.isDefault) {
			await tx
				.update(issueType)
				.set({ isDefault: false })
				.where(
					and(
						eq(issueType.workspaceId, workspaceId),
						eq(issueType.isDefault, true),
					),
				);
			changes.isDefault = true;
		} else if (input.isDefault === false && current.isDefault) {
			throw new WorkspaceError(
				"Set another Type as default first",
				"isDefault",
				"invalid_issue_type",
			);
		}
		// nothing to change: the current Type, rather than an update with an empty SET
		if (!Object.keys(changes).length) return current;
		const [saved] = await tx
			.update(issueType)
			.set(changes)
			.where(eq(issueType.id, typeId))
			.returning();
		return saved;
	});
}

/** Deletes an unused, non-default Type; a Workspace keeps at least one. */
export async function deleteIssueType(
	actorKind: WorkspaceMemberKind,
	actorId: string,
	workspaceId: string,
	typeId: string,
): Promise<void> {
	await requireWriter(actorKind, actorId, workspaceId);
	await db.transaction(async (tx) => {
		const [current] = await tx
			.select()
			.from(issueType)
			.where(
				and(eq(issueType.id, typeId), eq(issueType.workspaceId, workspaceId)),
			);
		if (!current)
			throw new WorkspaceError("Issue Type not found", "typeId", "not_found");
		const [{ count }] = await tx
			.select({ count: sql<number>`count(*)::int` })
			.from(issueType)
			.where(eq(issueType.workspaceId, workspaceId));
		if (count <= 1)
			throw new WorkspaceError(
				"A Workspace keeps at least one Issue Type",
				"typeId",
				"last_issue_type",
			);
		if (current.isDefault)
			throw new WorkspaceError(
				"Set another Type as default first",
				"typeId",
				"invalid_issue_type",
			);
		const [used] = await tx
			.select({ id: issue.id })
			.from(issue)
			.where(eq(issue.typeId, typeId));
		if (used)
			throw new WorkspaceError(
				"An Issue uses this Issue Type",
				"typeId",
				"issue_type_in_use",
			);
		await tx.delete(issueType).where(eq(issueType.id, typeId));
	});
}
