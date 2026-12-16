import { db } from "@orqestra/db";
import {
	type FieldOption,
	type FieldType,
	fieldDefinition,
	issueFieldValue,
	issueType,
	issueTypeField,
	type WorkspaceMemberKind,
	workspaceMember,
} from "@orqestra/db/schema";
import { and, asc, eq } from "drizzle-orm";
import { requireMember, requireWriter, WorkspaceError } from "./index.ts";

/** A Field Definition as stored. */
export type WorkspaceField = typeof fieldDefinition.$inferSelect;

export type CreateFieldInput = {
	key: string;
	name: string;
	type: FieldType;
	options?: FieldOption[];
};

export type UpdateFieldInput = {
	name?: string;
	type?: FieldType;
	options?: FieldOption[];
};

export type AttachFieldInput = {
	required?: boolean;
	position?: number;
};

/** A Field's attachment to an Issue Type. */
export type AttachedField = typeof issueTypeField.$inferSelect;

/** A Field a Type shows, with its definition and whether the form requires it. */
export type TypeField = {
	id: string;
	key: string;
	name: string;
	type: FieldType;
	options: FieldOption[];
	required: boolean;
	position: number;
};

/**
 * The Fields an Issue Type shows, in order: what a form asks for, and what an Agent's `issue_schema` reads.
 * Any Member may read them.
 */
export async function listTypeFields(
	actorKind: WorkspaceMemberKind,
	actorId: string,
	workspaceId: string,
	typeId: string,
): Promise<TypeField[]> {
	await requireMember(actorKind, actorId, workspaceId);
	const [type] = await db
		.select({ id: issueType.id })
		.from(issueType)
		.where(
			and(eq(issueType.id, typeId), eq(issueType.workspaceId, workspaceId)),
		);
	if (!type)
		throw new WorkspaceError("Issue Type not found", "typeId", "not_found");
	return db
		.select({
			id: fieldDefinition.id,
			key: fieldDefinition.key,
			name: fieldDefinition.name,
			type: fieldDefinition.type,
			options: fieldDefinition.options,
			required: issueTypeField.required,
			position: issueTypeField.position,
		})
		.from(issueTypeField)
		.innerJoin(fieldDefinition, eq(fieldDefinition.id, issueTypeField.fieldId))
		.where(eq(issueTypeField.issueTypeId, typeId))
		.orderBy(asc(issueTypeField.position), asc(fieldDefinition.name));
}

/** One Field's value, resolved and validated but not yet written. */
export type ResolvedFieldValue = {
	fieldId: string;
	key: string;
	value: unknown;
};

const FIELD_TYPES = new Set<FieldType>([
	"text",
	"number",
	"select",
	"multi_select",
	"date",
	"person",
	"url",
	"checkbox",
]);

const SELECT_TYPES = new Set<FieldType>(["select", "multi_select"]);

function fieldKey(raw: string): string {
	const key = raw.trim();
	if (!key) throw new WorkspaceError("The key is required", "key", "required");
	if (key.length > 40)
		throw new WorkspaceError(
			"The key is at most 40 characters",
			"key",
			"too_long",
		);
	return key;
}

function fieldName(raw: string): string {
	const name = raw.trim();
	if (!name)
		throw new WorkspaceError("The name is required", "name", "required");
	if (name.length > 80)
		throw new WorkspaceError(
			"The name is at most 80 characters",
			"name",
			"too_long",
		);
	return name;
}

function fieldType(raw: FieldType): FieldType {
	if (!FIELD_TYPES.has(raw))
		throw new WorkspaceError(
			"The type is not a supported Field type",
			"type",
			"invalid_type",
		);
	return raw;
}

/** Checks the controlled options of a select Field; other types store none. */
function fieldOptions(
	raw: FieldOption[] | undefined,
	type: FieldType,
): FieldOption[] {
	if (!SELECT_TYPES.has(type)) {
		if (raw?.length)
			throw new WorkspaceError(
				"Only select Fields have options",
				"options",
				"invalid_options",
			);
		return [];
	}
	const seen = new Set<string>();
	return (raw ?? []).map((option) => {
		if (
			typeof option?.id !== "string" ||
			!option.id.trim() ||
			typeof option.label !== "string" ||
			!option.label.trim()
		)
			throw new WorkspaceError(
				"Every option needs an id and a label",
				"options",
				"invalid_options",
			);
		if (seen.has(option.id))
			throw new WorkspaceError(
				"Option ids must be unique",
				"options",
				"invalid_options",
			);
		seen.add(option.id);
		return {
			id: option.id,
			label: option.label,
			...(option.color ? { color: option.color } : {}),
		};
	});
}

async function requireField(
	tx: Pick<typeof db, "select">,
	workspaceId: string,
	fieldId: string,
): Promise<WorkspaceField> {
	const [row] = await tx
		.select()
		.from(fieldDefinition)
		.where(
			and(
				eq(fieldDefinition.id, fieldId),
				eq(fieldDefinition.workspaceId, workspaceId),
			),
		);
	if (!row) throw new WorkspaceError("Field not found", "fieldId", "not_found");
	return row;
}

/** The Fields a Workspace defines, in name order; any Member may read them. */
export async function listFields(
	actorKind: WorkspaceMemberKind,
	actorId: string,
	workspaceId: string,
): Promise<WorkspaceField[]> {
	await requireMember(actorKind, actorId, workspaceId);
	return db
		.select()
		.from(fieldDefinition)
		.where(eq(fieldDefinition.workspaceId, workspaceId))
		.orderBy(asc(fieldDefinition.name), asc(fieldDefinition.key));
}

/** Defines a Field with a stable, unique key; its type decides the values it accepts. */
export async function createField(
	actorKind: WorkspaceMemberKind,
	actorId: string,
	workspaceId: string,
	input: CreateFieldInput,
): Promise<WorkspaceField> {
	await requireWriter(actorKind, actorId, workspaceId);
	const key = fieldKey(input.key);
	const name = fieldName(input.name);
	const type = fieldType(input.type);
	const options = fieldOptions(input.options, type);
	return db.transaction(async (tx) => {
		const [duplicate] = await tx
			.select({ id: fieldDefinition.id })
			.from(fieldDefinition)
			.where(
				and(
					eq(fieldDefinition.workspaceId, workspaceId),
					eq(fieldDefinition.key, key),
				),
			);
		if (duplicate)
			throw new WorkspaceError(
				"A Field with this key already exists",
				"key",
				"key_taken",
			);
		const [created] = await tx
			.insert(fieldDefinition)
			.values({ workspaceId, key, name, type, options })
			.returning();
		return created;
	});
}

/**
 * Changes a Field's name, options or (while it has no values) its type; the key never changes.
 * A type change with stored values is refused, so no existing value becomes unreadable.
 */
export async function updateField(
	actorKind: WorkspaceMemberKind,
	actorId: string,
	workspaceId: string,
	fieldId: string,
	input: UpdateFieldInput,
): Promise<WorkspaceField> {
	await requireWriter(actorKind, actorId, workspaceId);
	return db.transaction(async (tx) => {
		const current = await requireField(tx, workspaceId, fieldId);
		const changes: Partial<typeof fieldDefinition.$inferInsert> = {};
		if (input.name !== undefined) changes.name = fieldName(input.name);
		const type =
			input.type !== undefined ? fieldType(input.type) : current.type;
		if (input.type !== undefined && input.type !== current.type) {
			const [used] = await tx
				.select({ fieldId: issueFieldValue.fieldId })
				.from(issueFieldValue)
				.where(eq(issueFieldValue.fieldId, fieldId))
				.limit(1);
			if (used)
				throw new WorkspaceError(
					"A Field with values cannot change type",
					"type",
					"field_in_use",
				);
			changes.type = type;
		}
		if (input.options !== undefined || input.type !== undefined)
			changes.options = fieldOptions(input.options ?? current.options, type);
		// nothing to change: the current Field, rather than an update with an empty SET
		if (!Object.keys(changes).length) return current;
		const [saved] = await tx
			.update(fieldDefinition)
			.set(changes)
			.where(eq(fieldDefinition.id, fieldId))
			.returning();
		return saved;
	});
}

/** Deletes a Field with no stored values; detaching it from a Type keeps its values hidden, not deleted. */
export async function deleteField(
	actorKind: WorkspaceMemberKind,
	actorId: string,
	workspaceId: string,
	fieldId: string,
): Promise<void> {
	await requireWriter(actorKind, actorId, workspaceId);
	await db.transaction(async (tx) => {
		await requireField(tx, workspaceId, fieldId);
		const [used] = await tx
			.select({ fieldId: issueFieldValue.fieldId })
			.from(issueFieldValue)
			.where(eq(issueFieldValue.fieldId, fieldId))
			.limit(1);
		if (used)
			throw new WorkspaceError(
				"A Field with values cannot be deleted",
				"fieldId",
				"field_in_use",
			);
		await tx.delete(fieldDefinition).where(eq(fieldDefinition.id, fieldId));
	});
}

/** Attaches a Field to an Issue Type; attaching twice updates the same row instead of duplicating it. */
export async function attachField(
	actorKind: WorkspaceMemberKind,
	actorId: string,
	workspaceId: string,
	typeId: string,
	fieldId: string,
	input: AttachFieldInput = {},
): Promise<AttachedField> {
	await requireWriter(actorKind, actorId, workspaceId);
	return db.transaction(async (tx) => {
		const [type] = await tx
			.select({ id: issueType.id })
			.from(issueType)
			.where(
				and(eq(issueType.id, typeId), eq(issueType.workspaceId, workspaceId)),
			);
		if (!type)
			throw new WorkspaceError("Issue Type not found", "typeId", "not_found");
		await requireField(tx, workspaceId, fieldId);
		const [existing] = await tx
			.select()
			.from(issueTypeField)
			.where(
				and(
					eq(issueTypeField.issueTypeId, typeId),
					eq(issueTypeField.fieldId, fieldId),
				),
			);
		if (existing) {
			const changes: Partial<typeof issueTypeField.$inferInsert> = {};
			if (input.required !== undefined) changes.required = input.required;
			if (input.position !== undefined) changes.position = input.position;
			if (!Object.keys(changes).length) return existing;
			const [saved] = await tx
				.update(issueTypeField)
				.set(changes)
				.where(
					and(
						eq(issueTypeField.issueTypeId, typeId),
						eq(issueTypeField.fieldId, fieldId),
					),
				)
				.returning();
			return saved;
		}
		const [created] = await tx
			.insert(issueTypeField)
			.values({
				issueTypeId: typeId,
				fieldId,
				required: input.required ?? false,
				position: input.position ?? 0,
			})
			.returning();
		return created;
	});
}

/** Detaches a Field from an Issue Type: the Type stops showing it, and its stored values stay untouched. */
export async function detachField(
	actorKind: WorkspaceMemberKind,
	actorId: string,
	workspaceId: string,
	typeId: string,
	fieldId: string,
): Promise<void> {
	await requireWriter(actorKind, actorId, workspaceId);
	await db.transaction(async (tx) => {
		const [type] = await tx
			.select({ id: issueType.id })
			.from(issueType)
			.where(
				and(eq(issueType.id, typeId), eq(issueType.workspaceId, workspaceId)),
			);
		if (!type)
			throw new WorkspaceError("Issue Type not found", "typeId", "not_found");
		await tx
			.delete(issueTypeField)
			.where(
				and(
					eq(issueTypeField.issueTypeId, typeId),
					eq(issueTypeField.fieldId, fieldId),
				),
			);
	});
}

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

function validDate(text: string): boolean {
	const match = DATE.exec(text);
	if (!match) return false;
	const [year, month, day] = match.slice(1).map(Number);
	if (month < 1 || month > 12) return false;
	const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
	const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
	return day >= 1 && day <= days[month - 1];
}

function invalidValue(key: string, message: string): never {
	throw new WorkspaceError(message, key, "field_invalid");
}

/** Validates one value against its Field's controlled type, including person membership. */
async function validateValue(
	workspaceId: string,
	field: { key: string; type: FieldType; options: FieldOption[] },
	value: unknown,
): Promise<unknown> {
	switch (field.type) {
		case "text":
			if (typeof value !== "string")
				invalidValue(field.key, "The value must be text");
			return value;
		case "number":
			if (typeof value !== "number" || !Number.isFinite(value))
				invalidValue(field.key, "The value must be a number");
			return value;
		case "checkbox":
			if (typeof value !== "boolean")
				invalidValue(field.key, "The value must be true or false");
			return value;
		case "url":
			if (typeof value !== "string")
				invalidValue(field.key, "The value must be a URL");
			try {
				new URL(value);
			} catch {
				invalidValue(field.key, "The value must be a valid URL");
			}
			return value;
		case "date":
			if (typeof value !== "string" || !validDate(value))
				invalidValue(field.key, "The value must be an ISO date");
			return value;
		case "select":
			if (
				typeof value !== "string" ||
				!field.options.some((option) => option.id === value)
			)
				invalidValue(field.key, "The value must be one of the Field's options");
			return value;
		case "multi_select":
			if (
				!Array.isArray(value) ||
				!value.every(
					(item) =>
						typeof item === "string" &&
						field.options.some((option) => option.id === item),
				)
			)
				invalidValue(
					field.key,
					"The value must be a list of the Field's options",
				);
			return value;
		case "person": {
			const person = value as { actorKind?: unknown; actorId?: unknown };
			if (
				typeof person !== "object" ||
				person === null ||
				(person.actorKind !== "user" && person.actorKind !== "agent") ||
				typeof person.actorId !== "string"
			)
				invalidValue(field.key, "The value must be an actorKind and actorId");
			const [member] = await db
				.select({ actorId: workspaceMember.actorId })
				.from(workspaceMember)
				.where(
					and(
						eq(workspaceMember.workspaceId, workspaceId),
						eq(workspaceMember.actorKind, person.actorKind),
						eq(workspaceMember.actorId, person.actorId),
					),
				);
			if (!member)
				invalidValue(field.key, "The person must be a Workspace Member");
			return { actorKind: person.actorKind, actorId: person.actorId };
		}
	}
}

/**
 * Validates a complete set of keyed values against an Issue Type: every key must be attached to it, every required
 * Field present, and every value valid for its type. Used by create and update, which merge before calling it.
 */
export async function resolveFieldValues(
	issueTypeId: string,
	keyedValues: Record<string, unknown>,
): Promise<ResolvedFieldValue[]> {
	const [type] = await db
		.select({ workspaceId: issueType.workspaceId })
		.from(issueType)
		.where(eq(issueType.id, issueTypeId));
	if (!type)
		throw new WorkspaceError("Issue Type not found", "typeId", "not_found");
	const attached = await db
		.select({
			fieldId: fieldDefinition.id,
			key: fieldDefinition.key,
			type: fieldDefinition.type,
			options: fieldDefinition.options,
			required: issueTypeField.required,
		})
		.from(issueTypeField)
		.innerJoin(fieldDefinition, eq(fieldDefinition.id, issueTypeField.fieldId))
		.where(eq(issueTypeField.issueTypeId, issueTypeId))
		.orderBy(asc(issueTypeField.position), asc(fieldDefinition.name));
	const byKey = new Map(attached.map((field) => [field.key, field]));
	for (const key of Object.keys(keyedValues))
		if (!byKey.has(key))
			throw new WorkspaceError(
				"This Field is not on the Issue Type",
				key,
				"field_not_on_type",
			);
	for (const field of attached)
		if (field.required && keyedValues[field.key] == null)
			throw new WorkspaceError(
				"This Field is required",
				field.key,
				"field_required",
			);
	const resolved: ResolvedFieldValue[] = [];
	for (const [key, value] of Object.entries(keyedValues)) {
		if (value === undefined) continue;
		const field = byKey.get(key);
		if (!field) continue;
		resolved.push({
			fieldId: field.fieldId,
			key,
			value:
				value === null
					? null
					: await validateValue(type.workspaceId, field, value),
		});
	}
	return resolved;
}
