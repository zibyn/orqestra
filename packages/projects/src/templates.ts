import { db } from "@orqestra/db";
import {
	fieldDefinition,
	type IssuePriority,
	issueStatus,
	issueTemplate,
	issueType,
	type ProjectMemberKind,
} from "@orqestra/db/schema";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { ProjectError, requireMember, requireWriter } from "./index.ts";

/** An Issue Template as stored: prefill defaults for a new Issue. */
export type IssueTemplate = typeof issueTemplate.$inferSelect;

export type CreateIssueTemplateInput = {
	name: string;
	typeId?: string | null;
	statusId?: string | null;
	priority?: IssuePriority | null;
	fieldValues?: Record<string, unknown>;
	body?: string;
	position?: number;
};

export type UpdateIssueTemplateInput = {
	name?: string;
	typeId?: string | null;
	statusId?: string | null;
	priority?: IssuePriority | null;
	fieldValues?: Record<string, unknown>;
	body?: string;
	position?: number;
};

const PRIORITIES = new Set<IssuePriority>(["low", "normal", "high", "urgent"]);
const MAX_NAME = 60;
const MAX_BODY = 20_000;

function templateName(raw: unknown): string {
	if (typeof raw !== "string")
		throw new ProjectError("The name is required", "name", "required");
	const name = raw.trim();
	if (!name) throw new ProjectError("The name is required", "name", "required");
	if (name.length > MAX_NAME)
		throw new ProjectError(
			`The name is at most ${MAX_NAME} characters`,
			"name",
			"too_long",
		);
	return name;
}

function templateBody(raw: unknown): string {
	if (typeof raw !== "string")
		throw new ProjectError("The body must be text", "body", "invalid_body");
	if (raw.length > MAX_BODY)
		throw new ProjectError(
			`The body is at most ${MAX_BODY} characters`,
			"body",
			"too_long",
		);
	return raw;
}

function templatePriority(raw: unknown): IssuePriority | null {
	if (raw === null || raw === undefined) return null;
	if (typeof raw !== "string" || !PRIORITIES.has(raw as IssuePriority))
		throw new ProjectError(
			"The priority must be low, normal, high or urgent",
			"priority",
			"invalid_priority",
		);
	return raw as IssuePriority;
}

function templatePosition(raw: unknown): number {
	if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 0)
		throw new ProjectError(
			"The position must be a non-negative integer",
			"position",
			"invalid_position",
		);
	return raw;
}

/** Refuses a Type that is not in the Project; null clears the field. */
async function templateTypeId(
	tx: Pick<typeof db, "select">,
	projectId: string,
	raw: unknown,
): Promise<string | null> {
	if (raw === null || raw === undefined) return null;
	if (typeof raw !== "string")
		throw new ProjectError(
			"The Issue Type does not belong to this Project",
			"typeId",
			"invalid_issue_type",
		);
	const [found] = await tx
		.select({ id: issueType.id })
		.from(issueType)
		.where(and(eq(issueType.id, raw), eq(issueType.projectId, projectId)));
	if (!found)
		throw new ProjectError(
			"The Issue Type does not belong to this Project",
			"typeId",
			"invalid_issue_type",
		);
	return found.id;
}

/** Refuses a Status that is not in the Project; null clears the field. */
async function templateStatusId(
	tx: Pick<typeof db, "select">,
	projectId: string,
	raw: unknown,
): Promise<string | null> {
	if (raw === null || raw === undefined) return null;
	if (typeof raw !== "string")
		throw new ProjectError(
			"The Status does not belong to this Project",
			"statusId",
			"invalid_status",
		);
	const [found] = await tx
		.select({ id: issueStatus.id })
		.from(issueStatus)
		.where(and(eq(issueStatus.id, raw), eq(issueStatus.projectId, projectId)));
	if (!found)
		throw new ProjectError(
			"The Status does not belong to this Project",
			"statusId",
			"invalid_status",
		);
	return found.id;
}

/**
 * Validates Field default keys: a JSON object whose keys are Fields of the Project, so at most as
 * many keys as the Project has Fields. On update, keys stored before their Field was deleted are
 * ignored and dropped; any other unknown key is refused. Values are validated when an Issue is
 * created from the template, through the normal createIssue path.
 */
async function templateFieldValues(
	tx: Pick<typeof db, "select">,
	projectId: string,
	raw: unknown,
	previous?: Record<string, unknown>,
): Promise<Record<string, unknown>> {
	if (typeof raw !== "object" || raw === null || Array.isArray(raw))
		throw new ProjectError(
			"The Field values must be an object",
			"fieldValues",
			"invalid_field_values",
		);
	const input = raw as Record<string, unknown>;
	const keys = Object.keys(input);
	if (!keys.length) return input;
	const known = await tx
		.select({ key: fieldDefinition.key })
		.from(fieldDefinition)
		.where(
			and(
				eq(fieldDefinition.projectId, projectId),
				inArray(fieldDefinition.key, keys),
			),
		);
	const knownKeys = new Set(known.map((row) => row.key));
	const previousKeys = new Set(previous ? Object.keys(previous) : []);
	const unknownKey = keys.find(
		(key) => !knownKeys.has(key) && !previousKeys.has(key),
	);
	if (unknownKey !== undefined)
		throw new ProjectError(
			"The Field does not belong to this Project",
			"fieldValues",
			"invalid_field_values",
		);
	const values: Record<string, unknown> = {};
	for (const key of keys) if (knownKeys.has(key)) values[key] = input[key];
	return values;
}

/** The Project's Issue Templates in display order; any Member may read them. */
export async function listIssueTemplates(
	actorKind: ProjectMemberKind,
	actorId: string,
	projectId: string,
): Promise<IssueTemplate[]> {
	await requireMember(actorKind, actorId, projectId);
	return db
		.select()
		.from(issueTemplate)
		.where(eq(issueTemplate.projectId, projectId))
		.orderBy(asc(issueTemplate.position), asc(issueTemplate.createdAt));
}

/** Creates an Issue Template at the end of the list, or at an explicit position. */
export async function createIssueTemplate(
	actorKind: ProjectMemberKind,
	actorId: string,
	projectId: string,
	input: CreateIssueTemplateInput,
): Promise<IssueTemplate> {
	await requireWriter(actorKind, actorId, projectId);
	const name = templateName(input.name);
	const body = templateBody(input.body ?? "");
	const priority = templatePriority(input.priority);
	const position =
		input.position === undefined ? undefined : templatePosition(input.position);
	return db.transaction(async (tx) => {
		const typeId = await templateTypeId(tx, projectId, input.typeId);
		const statusId = await templateStatusId(tx, projectId, input.statusId);
		const fieldValues = await templateFieldValues(
			tx,
			projectId,
			input.fieldValues === undefined ? {} : input.fieldValues,
		);
		let next = position;
		if (next === undefined) {
			const [{ max }] = await tx
				.select({
					max: sql<number>`coalesce(max(${issueTemplate.position}), -1) + 1`,
				})
				.from(issueTemplate)
				.where(eq(issueTemplate.projectId, projectId));
			next = max;
		}
		const [created] = await tx
			.insert(issueTemplate)
			.values({
				projectId,
				name,
				typeId,
				statusId,
				priority,
				fieldValues,
				body,
				position: next,
				createdByKind: actorKind,
				createdById: actorId,
			})
			.returning();
		return created;
	});
}

/** Changes any of a template's fields; absent fields stay as they are, null clears a nullable one. */
export async function updateIssueTemplate(
	actorKind: ProjectMemberKind,
	actorId: string,
	projectId: string,
	templateId: string,
	input: UpdateIssueTemplateInput,
): Promise<IssueTemplate> {
	await requireWriter(actorKind, actorId, projectId);
	return db.transaction(async (tx) => {
		const [current] = await tx
			.select()
			.from(issueTemplate)
			.where(
				and(
					eq(issueTemplate.id, templateId),
					eq(issueTemplate.projectId, projectId),
				),
			);
		if (!current)
			throw new ProjectError("Template not found", "templateId", "not_found");
		const changes: Partial<typeof issueTemplate.$inferInsert> = {};
		if (input.name !== undefined) changes.name = templateName(input.name);
		if (input.body !== undefined) changes.body = templateBody(input.body);
		if (input.priority !== undefined)
			changes.priority = templatePriority(input.priority);
		if (input.position !== undefined)
			changes.position = templatePosition(input.position);
		if (input.typeId !== undefined)
			changes.typeId = await templateTypeId(tx, projectId, input.typeId);
		if (input.statusId !== undefined)
			changes.statusId = await templateStatusId(tx, projectId, input.statusId);
		if (input.fieldValues !== undefined)
			changes.fieldValues = await templateFieldValues(
				tx,
				projectId,
				input.fieldValues,
				current.fieldValues,
			);
		if (!Object.keys(changes).length) return current;
		const [saved] = await tx
			.update(issueTemplate)
			.set({ ...changes, updatedAt: new Date() })
			.where(
				and(
					eq(issueTemplate.id, templateId),
					eq(issueTemplate.projectId, projectId),
				),
			)
			.returning();
		return saved;
	});
}

/** Deletes a template; Issues created from it are unaffected. */
export async function deleteIssueTemplate(
	actorKind: ProjectMemberKind,
	actorId: string,
	projectId: string,
	templateId: string,
): Promise<void> {
	await requireWriter(actorKind, actorId, projectId);
	await db.transaction(async (tx) => {
		const [current] = await tx
			.select({ id: issueTemplate.id })
			.from(issueTemplate)
			.where(
				and(
					eq(issueTemplate.id, templateId),
					eq(issueTemplate.projectId, projectId),
				),
			);
		if (!current)
			throw new ProjectError("Template not found", "templateId", "not_found");
		await tx.delete(issueTemplate).where(eq(issueTemplate.id, templateId));
	});
}
