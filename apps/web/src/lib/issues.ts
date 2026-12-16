/** The Issue shapes the web reads: the api's Types, Fields, Issues, Links and the Issue Detail view. */

import type {
	ActorKind,
	ThreadParticipant,
	WorkspaceMember,
} from "#/lib/threads";
import { m } from "#/paraglide/messages";

export type { WorkspaceMember } from "#/lib/threads";

export type IssueStatus = "todo" | "doing" | "done" | "canceled";
export const issueStatuses: IssueStatus[] = [
	"todo",
	"doing",
	"done",
	"canceled",
];
export type FieldType =
	| "text"
	| "number"
	| "select"
	| "multi_select"
	| "date"
	| "person"
	| "url"
	| "checkbox";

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
	workspaceId: string;
	number: number;
	typeId: string;
	title: string;
	body: string;
	status: IssueStatus;
	createdByKind: ActorKind;
	createdById: string;
	createdAt: Date | string;
	updatedAt: Date | string;
};

export type IssueLink = {
	id: string;
	workspaceId: string;
	subjectKind: "thread" | "issue";
	subjectId: string;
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
	agentSummary: IssueAgentSummary | null;
	type: IssueType;
	participants: IssueParticipant[];
	fields: IssueFieldValue[];
	activity: IssueEvent[];
	links: IssueLink[];
};

/** One Issue as the list and board read it: the card fields, without the detail's Fields, Activity or Links. */
export type IssueListSummary = IssueRecord & {
	type: IssueType;
	participants: IssueParticipant[];
	linkCount: number;
};

/** The Field attachments of every Type of a Workspace, by Type id. */
export type TypeFields = Record<string, TypeField[]>;

export const statusLabels: Record<IssueStatus, () => string> = {
	todo: m.status_todo,
	doing: m.status_doing,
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

const texts: Record<string, () => string> = {
	required: m.issue_error_required,
	too_long: m.issue_error_too_long,
	name_taken: m.issue_error_name_taken,
	not_found: m.issue_error_not_found,
	forbidden: m.issue_error_forbidden,
	archived: m.issue_error_archived,
	limit: m.issue_error_limit,
	participant_invalid: m.issue_error_participant_invalid,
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
	invalid_link: m.issue_error_invalid_link,
	invalid_run_mode: m.workspace_agents_error_run_mode,
	invalid_skills: m.workspace_agents_error_skills,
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

/** What to show for a failed Workspace request: its first field error, translated, or a generic failure. */
export function issueErrorText(error: unknown) {
	const errors = (
		error as { value?: { errors?: Record<string, { code?: string }> } } | null
	)?.value?.errors;
	const code = errors && Object.values(errors)[0]?.code;
	if (code && code in texts) return texts[code]();
	return m.issue_error_unknown();
}

/** A Member's display name, for the pickers and badges. */
export const memberLabel = (member: WorkspaceMember) =>
	member.name ?? member.email ?? member.actorId;
