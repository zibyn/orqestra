/** The Issue shapes the web reads: the api's Statuses, Types, Fields, Issues, Links and the Issue Detail view. */

import type {
	ActorKind,
	ProjectMember,
	ThreadParticipant,
} from "#/lib/threads";
import { m } from "#/paraglide/messages";

export type { ProjectMember, ThreadItem } from "#/lib/threads";

export type StatusType = "todo" | "active" | "done" | "canceled";
export type IssuePriority = "low" | "normal" | "high" | "urgent";
export type FieldType =
	| "text"
	| "number"
	| "select"
	| "multi_select"
	| "date"
	| "person"
	| "url"
	| "checkbox";
export type LinkKind = "url" | "pull_request" | "document";

export type ProjectStatus = {
	id: string;
	name: string;
	type: StatusType;
	position: number;
};

export type IssueType = {
	id: string;
	name: string;
	icon: string | null;
	color: string | null;
	position: number;
	isDefault: boolean;
};

export type FieldOption = { id: string; label: string; color?: string };

export type FieldDefinition = {
	id: string;
	key: string;
	name: string;
	type: FieldType;
	options: FieldOption[];
};

/** A Field as one Issue Type shows it: its definition, whether the form requires it, and its order. */
export type TypeField = {
	id: string;
	key: string;
	name: string;
	type: FieldType;
	options: FieldOption[];
	required: boolean;
	position: number;
};

export type IssueParticipant = ThreadParticipant & {
	name: string | null;
	email: string | null;
	description: string | null;
};

export type IssueRecord = {
	id: string;
	projectId: string;
	typeId: string;
	title: string;
	body: string;
	statusId: string;
	createdByKind: ActorKind;
	createdById: string;
	priority: IssuePriority;
	dueAt: Date | string | null;
	createdAt: Date | string;
	updatedAt: Date | string;
};

export type IssueLink = {
	id: string;
	projectId: string;
	subjectKind: "thread" | "issue";
	subjectId: string;
	kind: LinkKind;
	url: string;
	title: string;
	createdByKind: ActorKind;
	createdById: string;
	createdAt: Date | string;
};

export type IssueThreadRef = {
	id: string;
	title: string | null;
	visibility: "project" | "private";
	agentId: string | null;
	status: string;
	createdAt: Date | string;
	updatedAt: Date | string;
};

export type IssueFieldValue = {
	id: string;
	key: string;
	name: string;
	type: FieldType;
	options: FieldOption[];
	required: boolean;
	position: number;
	value: unknown;
};

export type IssueEvent = {
	id: string;
	actorKind: ActorKind | "system";
	actorId: string;
	kind: string;
	payload: unknown;
	createdAt: Date | string;
};

export type IssueDetail = {
	issue: IssueRecord;
	type: IssueType;
	status: ProjectStatus;
	participants: IssueParticipant[];
	fields: IssueFieldValue[];
	activity: IssueEvent[];
	links: IssueLink[];
	threads: IssueThreadRef[];
};

/** The files one linked Thread's messages carry. */
export type IssueAttachment = { name: string; path: string; threadId: string };

/** The Field attachments of every Type of a Project, by Type id. */
export type TypeFields = Record<string, TypeField[]>;

export const priorityLabels: Record<IssuePriority, () => string> = {
	low: m.issue_priority_low,
	normal: m.issue_priority_normal,
	high: m.issue_priority_high,
	urgent: m.issue_priority_urgent,
};

export const statusTypeLabels: Record<StatusType, () => string> = {
	todo: m.status_todo,
	active: m.status_active,
	done: m.status_done,
	canceled: m.status_canceled,
};

export const fieldTypeLabels: Record<FieldType, () => string> = {
	text: m.field_type_text,
	number: m.field_type_number,
	select: m.field_type_select,
	multi_select: m.field_type_multi_select,
	date: m.field_type_date,
	person: m.field_type_person,
	url: m.field_type_url,
	checkbox: m.field_type_checkbox,
};

export const linkKindLabels: Record<LinkKind, () => string> = {
	url: m.link_kind_url,
	pull_request: m.link_kind_pull_request,
	document: m.link_kind_document,
};

/** A Type's display name, with its icon when one is set. */
export const typeLabel = (type: IssueType) =>
	type.icon ? `${type.icon} ${type.name}` : type.name;

/** The Field a value belongs to, looked up in the Issue's shown Fields. */
export const fieldValue = (fields: IssueFieldValue[], key: string) =>
	fields.find((field) => field.key === key)?.value;

export const emptyFieldValue = (type: FieldType) =>
	type === "checkbox"
		? false
		: type === "multi_select"
			? []
			: type === "number"
				? ""
				: "";

/** Whether a value counts as missing for a required Field of the given type. */
export function fieldMissing(type: FieldType, value: unknown) {
	if (value === undefined || value === null || value === "") return true;
	if (type === "multi_select")
		return !Array.isArray(value) || value.length === 0;
	return false;
}

/** The values an Issue's fields map to by key, as the form holds them. */
export const valuesByKey = (fields: IssueFieldValue[]) =>
	Object.fromEntries(
		fields.map((field) => [
			field.key,
			field.value === null || field.value === undefined
				? emptyFieldValue(field.type)
				: field.value,
		]),
	);

/** A due date as a date input shows it, leaving the date/time alone. */
export const dueDateValue = (dueAt: Date | string | null) =>
	dueAt ? new Date(dueAt).toISOString().slice(0, 10) : "";

/** The due date the api takes from a date input, or null. */
export const dueDateParam = (value: string) =>
	value ? new Date(`${value}T00:00:00`) : null;

/** A value to show in a Field input: a person adds up as `kind:id`. */
export const fieldInputValue = (type: FieldType, value: unknown) => {
	if (type === "person" && value && typeof value === "object") {
		const person = value as { actorKind?: string; actorId?: string };
		return person.actorKind && person.actorId
			? `${person.actorKind}:${person.actorId}`
			: "";
	}
	if (type === "checkbox") return value === true;
	if (type === "multi_select") return Array.isArray(value) ? value : [];
	if (type === "number")
		return value === null || value === undefined ? "" : value;
	return value ?? "";
};

/** A form value as the api takes it for a Field's controlled type. */
export function fieldParam(type: FieldType, value: unknown): unknown {
	if (type === "checkbox") return value === true;
	if (type === "multi_select") return Array.isArray(value) ? value : [];
	if (type === "number")
		return value === "" || value === null || value === undefined
			? null
			: Number(value);
	if (type === "person") {
		if (typeof value !== "string" || !value) return null;
		const [actorKind, ...id] = value.split(":");
		return { actorKind, actorId: id.join(":") };
	}
	return value === "" || value === undefined ? null : value;
}

/** The values of the shown Fields as creation takes them, omitting empty optional ones. */
export function issueFieldParams(
	fields: TypeField[],
	values: Record<string, unknown>,
) {
	const params: Record<string, unknown> = {};
	for (const field of fields) {
		const value = values[field.key];
		if (fieldMissing(field.type, value)) {
			if (field.required) continue;
			if (field.type !== "checkbox") continue;
		}
		params[field.key] = fieldParam(field.type, value);
	}
	return params;
}

/**
 * The values of the shown Fields as an edit takes them: an empty optional Field is sent as `null`, so the api
 * deletes its stored value. An empty required Field is left to the form's check.
 */
export function issueFieldParamsForUpdate(
	fields: TypeField[],
	values: Record<string, unknown>,
) {
	const params: Record<string, unknown> = {};
	for (const field of fields) {
		const value = values[field.key];
		if (fieldMissing(field.type, value)) {
			if (!field.required) params[field.key] = null;
			continue;
		}
		params[field.key] = fieldParam(field.type, value);
	}
	return params;
}

/** Parses option lines (`id|label`, or a label whose id is its slug) for a select Field. */
export function parseOptions(text: string): FieldOption[] {
	return text
		.split("\n")
		.map((line) => line.trim())
		.filter(Boolean)
		.map((line) => {
			const [first, ...rest] = line.split("|");
			const label = rest.length ? rest.join("|").trim() : first.trim();
			const id = rest.length
				? first.trim()
				: label
						.toLowerCase()
						.replace(/[^a-z0-9]+/g, "-")
						.replace(/^-|-$/g, "") || label;
			return { id, label };
		});
}

/** Options as the edit form shows them, keeping each id explicit. */
export const optionsText = (options: FieldOption[]) =>
	options.map((option) => `${option.id}|${option.label}`).join("\n");

const texts: Record<string, () => string> = {
	required: m.issue_error_required,
	too_long: m.issue_error_too_long,
	name_taken: m.issue_error_name_taken,
	not_found: m.issue_error_not_found,
	forbidden: m.issue_error_forbidden,
	archived: m.issue_error_archived,
	limit: m.issue_error_limit,
	invalid_priority: m.issue_error_invalid_priority,
	invalid_due_at: m.issue_error_invalid_due_at,
	participant_invalid: m.issue_error_participant_invalid,
	thread_in_use: m.issue_error_thread_in_use,
	invalid_status: m.issue_error_invalid_status,
	agent_not_pickable: m.issue_error_agent_not_pickable,
	issue_type_in_use: m.issue_type_error_in_use,
	last_issue_type: m.issue_type_error_last,
	invalid_issue_type: m.issue_type_error_invalid,
	field_in_use: m.field_error_in_use,
	field_required: m.field_error_required,
	field_invalid: m.field_error_invalid,
	field_not_on_type: m.field_error_not_on_type,
	key_taken: m.field_error_key_taken,
	invalid_options: m.field_error_invalid_options,
	invalid_type: m.field_error_invalid_type,
	status_in_use: m.status_error_in_use,
	last_status: m.status_error_last,
	invalid_link: m.issue_error_invalid_link,
	reply_depth: m.comment_reply_depth,
};

/** Throws the error Eden returns (`{ data, error }`), including from a Promise.all of calls. */
export function throwEdenError(value: unknown): void {
	if (Array.isArray(value)) {
		for (const item of value) throwEdenError(item);
		return;
	}
	if (value && typeof value === "object" && "error" in value) {
		const error = (value as { error?: unknown }).error;
		if (error) throw error;
	}
}

/** What to show for a failed Project request: its first field error, translated, or a generic failure. */
export function issueErrorText(error: unknown) {
	const errors = (
		error as { value?: { errors?: Record<string, { code?: string }> } } | null
	)?.value?.errors;
	const code = errors && Object.values(errors)[0]?.code;
	if (code && code in texts) return texts[code]();
	return m.issue_error_unknown();
}

/** A Member's display name, for the pickers and badges. */
export const memberLabel = (member: ProjectMember) =>
	member.name ?? member.email ?? member.actorId;
