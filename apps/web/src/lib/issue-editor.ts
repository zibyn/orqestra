/** The editor's working copy of an Issue and the partial PATCH its draft produces. */

import {
	dueDateParam,
	fieldInputValue,
	fieldMissing,
	fieldParam,
	type IssueDetail,
	type IssueFieldValue,
	type IssuePriority,
	type TypeField,
} from "./issues";

/** The editor's working copy: the built-in properties, the due date input and custom Field inputs by key. */
export type IssueDraft = {
	title: string;
	body: string;
	statusId: string;
	priority: IssuePriority;
	typeId: string;
	due: string;
	parentId: string | null;
	fields: Record<string, unknown>;
};

/** The fields a save sends; only the ones the draft changed. */
export type IssuePatch = {
	typeId?: string;
	title?: string;
	body?: string;
	statusId?: string;
	priority?: IssuePriority;
	dueAt?: Date | null;
	parentId?: string | null;
	fields?: Record<string, unknown>;
};

/** What saving a draft does: nothing, refuse to send, or send this PATCH. */
export type IssueSavePlan =
	| { kind: "noop" }
	| { kind: "invalid"; titleRequired: boolean; missingFields: TypeField[] }
	| { kind: "save"; patch: IssuePatch };

/** Custom Field values as the editor's inputs hold them, a person as `kind:id`. */
export function editorFieldValues(fields: IssueFieldValue[]) {
	return Object.fromEntries(
		fields.map((field) => [
			field.key,
			fieldInputValue(field.type, field.value),
		]),
	);
}

/** A due date as the date input shows it in the reader's timezone, so entering it again keeps the day. */
function dueInputValue(dueAt: Date | string | null) {
	if (!dueAt) return "";
	const date = new Date(dueAt);
	const offset = date.getTimezoneOffset() * 60_000;
	return new Date(date.getTime() - offset).toISOString().slice(0, 10);
}

/** The editor's draft of an Issue as the api returned it. */
export function editorDraft(detail: IssueDetail): IssueDraft {
	return {
		title: detail.issue.title,
		body: detail.issue.body,
		statusId: detail.issue.statusId,
		priority: detail.issue.priority,
		typeId: detail.type.id,
		due: dueInputValue(detail.issue.dueAt),
		parentId: detail.issue.parentId ?? null,
		fields: editorFieldValues(detail.fields),
	};
}

/** The PATCH that turns `saved` into `draft`, against the Fields of the draft's Type. */
export function issueSavePlan(
	saved: IssueDraft,
	draft: IssueDraft,
	fields: TypeField[],
): IssueSavePlan {
	const patch: IssuePatch = {};
	const title = draft.title.trim();
	if (title !== saved.title.trim()) {
		if (!title)
			return { kind: "invalid", titleRequired: true, missingFields: [] };
		patch.title = title;
	}
	if (draft.body !== saved.body) patch.body = draft.body;
	if (draft.statusId !== saved.statusId) patch.statusId = draft.statusId;
	if (draft.priority !== saved.priority) patch.priority = draft.priority;
	if (draft.typeId !== saved.typeId) patch.typeId = draft.typeId;
	if (draft.due !== saved.due) patch.dueAt = dueDateParam(draft.due);
	if (draft.parentId !== saved.parentId) patch.parentId = draft.parentId;
	const fieldPatch: Record<string, unknown> = {};
	const missingFields: TypeField[] = [];
	for (const field of fields) {
		const value = draft.fields[field.key];
		const before = saved.fields[field.key];
		if (fieldMissing(field.type, value)) {
			// a Field the editor never held (a new Type's hidden value) is left to the api
			if (fieldMissing(field.type, before)) continue;
			if (field.required) {
				missingFields.push(field);
				continue;
			}
			fieldPatch[field.key] = null;
			continue;
		}
		if (
			!fieldMissing(field.type, before) &&
			JSON.stringify(fieldParam(field.type, value)) ===
				JSON.stringify(fieldParam(field.type, before))
		)
			continue;
		fieldPatch[field.key] = fieldParam(field.type, value);
	}
	if (missingFields.length)
		return { kind: "invalid", titleRequired: false, missingFields };
	if (Object.keys(fieldPatch).length) patch.fields = fieldPatch;
	if (!Object.keys(patch).length) return { kind: "noop" };
	return { kind: "save", patch };
}

/** The Field keys an api error names, so the editor can list the Fields to fill. */
export function fieldErrorKeys(error: unknown): string[] {
	const errors = (
		error as { value?: { errors?: Record<string, unknown> } } | null
	)?.value?.errors;
	return errors ? Object.keys(errors) : [];
}
