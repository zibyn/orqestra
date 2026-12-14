/** The Issue shapes the web reads: the api's Statuses, Types, Fields, Issues, Links and the Issue Detail view. */

import type {
	ActorKind,
	ProjectMember,
	ThreadParticipant,
} from "#/lib/threads";
import { m } from "#/paraglide/messages";

export type { ProjectMember } from "#/lib/threads";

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
	number: number;
	typeId: string;
	title: string;
	body: string;
	statusId: string;
	createdByKind: ActorKind;
	createdById: string;
	leadUserId: string | null;
	priority: IssuePriority;
	dueAt: Date | string | null;
	parentId: string | null;
	createdAt: Date | string;
	updatedAt: Date | string;
};

/** The optional human Lead as list and detail responses carry it. */
export type IssueLead = {
	id: string;
	name: string | null;
	email: string | null;
};

/** Another Issue as a parent or sub-issue row shows it. */
export type IssueReference = {
	id: string;
	number: number;
	title: string;
	type: IssueType;
	status: ProjectStatus;
};

/** How an Issue relates to another, from the acting Issue's perspective. */
export type IssueRelationKind = "blocks" | "blocked_by" | "related";

/** One relation as `getIssue` returns it, with the other Issue and the perspective kind. */
export type IssueRelation = {
	id: string;
	kind: IssueRelationKind;
	issue: IssueReference;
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

export type IssueAgentQuestion = {
	question: string;
	suggestions: string[];
};

/** The read-only summary of an Issue's comment conversation Agent, as the Issue detail API returns it. */
export type IssueAgentSummary = {
	agentId: string;
	status: "idle" | "running" | "failed";
	awaitingReply: boolean;
	question: IssueAgentQuestion | null;
	failure: "spending_limit" | "error" | null;
};

export type IssueDetail = {
	issue: IssueRecord;
	lead: IssueLead | null;
	parent: IssueReference | null;
	subIssues: IssueReference[];
	progress: { total: number; done: number };
	relations: IssueRelation[];
	agentSummary: IssueAgentSummary | null;
	type: IssueType;
	status: ProjectStatus;
	participants: IssueParticipant[];
	fields: IssueFieldValue[];
	activity: IssueEvent[];
	links: IssueLink[];
};

/** One Issue as the list and board read it: the card fields, without the detail's Fields, Activity or Links. */
export type IssueListSummary = IssueRecord & {
	type: IssueType;
	status: ProjectStatus;
	lead: IssueLead | null;
	participants: IssueParticipant[];
	linkCount: number;
	subIssueTotal: number;
	subIssueDone: number;
};

/** The Field attachments of every Type of a Project, by Type id. */
export type TypeFields = Record<string, TypeField[]>;

/** A Project-defined prefill for new Issues, as the api returns it. */
export type IssueTemplate = {
	id: string;
	projectId: string;
	name: string;
	typeId: string | null;
	statusId: string | null;
	priority: IssuePriority | null;
	fieldValues: Record<string, unknown>;
	body: string;
	position: number;
	createdByKind: ActorKind;
	createdById: string;
	createdAt: Date | string;
	updatedAt: Date | string;
};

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

/** What the sentinel Select value means for a cleared Lead. */
export const NO_LEAD = "__none__";

/** What the sentinel Select value means for "start from no Issue Template". */
export const NO_TEMPLATE = "__none__";

/** How the Issue's Agent conversation currently stands, for the Issue header's status entry. */
export type IssueAgentStatus = "idle" | "running" | "waiting" | "failed";

export function issueAgentStatus(page: {
	status: string;
	awaitingReply: boolean;
}): IssueAgentStatus {
	if (page.status === "failed") return "failed";
	if (page.status === "running") return "running";
	if (page.awaitingReply) return "waiting";
	return "idle";
}

export const agentStatusLabels: Record<IssueAgentStatus, () => string> = {
	idle: m.issue_agent_status_idle,
	running: m.issue_agent_status_running,
	waiting: m.issue_agent_status_waiting,
	failed: m.issue_agent_status_failed,
};

/** A Type's display name, with its icon when one is set. */
export const typeLabel = (type: IssueType) =>
	type.icon ? `${type.icon} ${type.name}` : type.name;

/** Whether a value counts as missing for a required Field of the given type. */
export function fieldMissing(type: FieldType, value: unknown) {
	if (value === undefined || value === null || value === "") return true;
	if (type === "multi_select")
		return !Array.isArray(value) || value.length === 0;
	return false;
}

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

/** Stored Field defaults converted to the Input values the Issue form edits, ignoring unknown keys. */
export function templateFieldInputValues(
	fieldValues: Record<string, unknown>,
	fields: TypeField[],
): Record<string, unknown> {
	const values: Record<string, unknown> = {};
	for (const field of fields) {
		if (!Object.hasOwn(fieldValues, field.key)) continue;
		const value = fieldValues[field.key];
		if (value === undefined) continue;
		values[field.key] = fieldInputValue(field.type, value);
	}
	return values;
}

/** The Issue form state a template prefills; deleted Type/Status refs and removed Fields are ignored. */
export function templatePrefill(
	template: IssueTemplate,
	context: {
		typeId: string;
		types: IssueType[];
		statuses: ProjectStatus[];
		typeFields: TypeFields;
	},
) {
	const templateTypeId =
		template.typeId && context.types.some((type) => type.id === template.typeId)
			? template.typeId
			: null;
	const statusId =
		template.statusId &&
		context.statuses.some((status) => status.id === template.statusId)
			? template.statusId
			: null;
	const fields = context.typeFields[templateTypeId ?? context.typeId] ?? [];
	return {
		typeId: templateTypeId,
		statusId,
		priority: template.priority,
		body: template.body,
		values: templateFieldInputValues(template.fieldValues, fields),
	};
}

/**
 * The Issue form state after choosing a template, or the form baseline when none is chosen.
 * Fields omitted by the template fall back to the baseline; its body and Field values replace what was there.
 */
export function templateFormPrefill(
	template: IssueTemplate | null,
	context: {
		defaultTypeId: string;
		defaultStatusId: string;
		defaultPriority: IssuePriority;
		types: IssueType[];
		statuses: ProjectStatus[];
		typeFields: TypeFields;
	},
) {
	if (!template)
		return {
			templateId: null,
			typeId: context.defaultTypeId,
			statusId: context.defaultStatusId,
			priority: context.defaultPriority,
			body: "",
			values: {} as Record<string, unknown>,
		};
	const prefill = templatePrefill(template, {
		typeId: context.defaultTypeId,
		types: context.types,
		statuses: context.statuses,
		typeFields: context.typeFields,
	});
	return {
		templateId: template.id,
		typeId: prefill.typeId ?? context.defaultTypeId,
		statusId: prefill.statusId ?? context.defaultStatusId,
		priority: prefill.priority ?? context.defaultPriority,
		body: prefill.body,
		values: prefill.values,
	};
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
	lead_invalid: m.issue_error_lead_invalid,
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
	invalid_parent: m.issue_error_invalid_parent,
	parent_cycle: m.issue_error_parent_cycle,
	parent_depth: m.issue_error_parent_depth,
	parent_limit: m.issue_error_parent_limit,
	relation_duplicate: m.issue_error_relation_duplicate,
	invalid_relation: m.issue_error_invalid_relation,
	invalid_run_mode: m.project_agents_error_run_mode,
	invalid_skills: m.project_agents_error_skills,
	invalid_config: m.project_view_error_invalid_config,
	invalid_reference: m.project_view_error_invalid_reference,
	invalid_position: m.project_view_error_invalid_position,
	invalid_default: m.project_view_error_invalid_default,
	invalid_scope: m.project_view_error_invalid_scope,
	invalid_body: m.project_template_error_invalid_body,
	invalid_field_values: m.project_template_error_invalid_field_values,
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
