import { db } from "@orqestra/db";
import { issue, issueType, type ProjectMemberKind } from "@orqestra/db/schema";
import { and, asc, eq, ne, sql } from "drizzle-orm";
import { ProjectError, requireMember, requireWriter } from "./index.ts";

/** An Issue Type as stored. */
export type ProjectIssueType = typeof issueType.$inferSelect;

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
	if (!name) throw new ProjectError("The name is required", "name", "required");
	if (name.length > 50)
		throw new ProjectError(
			"The name is at most 50 characters",
			"name",
			"too_long",
		);
	return name;
}

/** The Issue Types of a Project, in order; any Member may read them. */
export async function listIssueTypes(
	actorKind: ProjectMemberKind,
	actorId: string,
	projectId: string,
): Promise<ProjectIssueType[]> {
	await requireMember(actorKind, actorId, projectId);
	return db
		.select()
		.from(issueType)
		.where(eq(issueType.projectId, projectId))
		.orderBy(asc(issueType.position), asc(issueType.name));
}

/** Adds an Issue Type at the end, or at an explicit position; the default moves to it when asked. */
export async function createIssueType(
	actorKind: ProjectMemberKind,
	actorId: string,
	projectId: string,
	input: CreateIssueTypeInput,
): Promise<ProjectIssueType> {
	await requireWriter(actorKind, actorId, projectId);
	const name = typeName(input.name);
	return db.transaction(async (tx) => {
		const [duplicate] = await tx
			.select({ id: issueType.id })
			.from(issueType)
			.where(and(eq(issueType.projectId, projectId), eq(issueType.name, name)));
		if (duplicate)
			throw new ProjectError(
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
						eq(issueType.projectId, projectId),
						eq(issueType.isDefault, true),
					),
				);
		const [{ next }] = await tx
			.select({
				next: sql<number>`coalesce(max(${issueType.position}), -1) + 1`,
			})
			.from(issueType)
			.where(eq(issueType.projectId, projectId));
		const [created] = await tx
			.insert(issueType)
			.values({
				projectId,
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
	actorKind: ProjectMemberKind,
	actorId: string,
	projectId: string,
	typeId: string,
	input: UpdateIssueTypeInput,
): Promise<ProjectIssueType> {
	await requireWriter(actorKind, actorId, projectId);
	return db.transaction(async (tx) => {
		const [current] = await tx
			.select()
			.from(issueType)
			.where(and(eq(issueType.id, typeId), eq(issueType.projectId, projectId)));
		if (!current)
			throw new ProjectError("Issue Type not found", "typeId", "not_found");
		const changes: Partial<typeof issueType.$inferInsert> = {};
		if (input.name !== undefined) {
			const name = typeName(input.name);
			const [duplicate] = await tx
				.select({ id: issueType.id })
				.from(issueType)
				.where(
					and(
						eq(issueType.projectId, projectId),
						eq(issueType.name, name),
						ne(issueType.id, typeId),
					),
				);
			if (duplicate)
				throw new ProjectError(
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
						eq(issueType.projectId, projectId),
						eq(issueType.isDefault, true),
					),
				);
			changes.isDefault = true;
		} else if (input.isDefault === false && current.isDefault) {
			throw new ProjectError(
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

/** Deletes an unused, non-default Type; a Project keeps at least one. */
export async function deleteIssueType(
	actorKind: ProjectMemberKind,
	actorId: string,
	projectId: string,
	typeId: string,
): Promise<void> {
	await requireWriter(actorKind, actorId, projectId);
	await db.transaction(async (tx) => {
		const [current] = await tx
			.select()
			.from(issueType)
			.where(and(eq(issueType.id, typeId), eq(issueType.projectId, projectId)));
		if (!current)
			throw new ProjectError("Issue Type not found", "typeId", "not_found");
		const [{ count }] = await tx
			.select({ count: sql<number>`count(*)::int` })
			.from(issueType)
			.where(eq(issueType.projectId, projectId));
		if (count <= 1)
			throw new ProjectError(
				"A Project keeps at least one Issue Type",
				"typeId",
				"last_issue_type",
			);
		if (current.isDefault)
			throw new ProjectError(
				"Set another Type as default first",
				"typeId",
				"invalid_issue_type",
			);
		const [used] = await tx
			.select({ id: issue.id })
			.from(issue)
			.where(eq(issue.typeId, typeId));
		if (used)
			throw new ProjectError(
				"An Issue uses this Issue Type",
				"typeId",
				"issue_type_in_use",
			);
		await tx.delete(issueType).where(eq(issueType.id, typeId));
	});
}
