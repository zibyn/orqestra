/** The editor's working copy of an Issue and the partial PATCH its draft produces. */

import {
	fieldInputValue,
	fieldMissing,
	fieldParam,
	type IssueDetail,
	type IssueFieldValue,
	type IssueStatus,
	type TypeField,
} from "./issues";

/** The editor's working copy: the built-in properties and custom Field inputs by key. */
export type IssueDraft = {
	title: string;
	body: string;
	status: IssueStatus;
	typeId: string;
	fields: Record<string, unknown>;
};

/** The fields a save sends; only the ones the draft changed. */
export type IssuePatch = {
	typeId?: string;
	title?: string;
	body?: string;
	status?: IssueStatus;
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

/** The editor's draft of an Issue as the api returned it. */
export function editorDraft(detail: IssueDetail): IssueDraft {
	return {
		title: detail.issue.title,
		body: detail.issue.body,
		status: detail.issue.status,
		typeId: detail.type.id,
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
	if (draft.status !== saved.status) patch.status = draft.status;
	if (draft.typeId !== saved.typeId) patch.typeId = draft.typeId;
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
