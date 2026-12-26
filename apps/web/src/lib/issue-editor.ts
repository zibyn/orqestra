/** The editor's working copy of an Issue and the partial PATCH its draft produces. */

import {
	appendCitationToBody,
	type IssueStatus,
} from "@orqestra/conversations/shared";
import type { IssueDetail } from "./issues";

/** The editor's working copy: the Issue's title, body and fixed Status. */
export type IssueDraft = {
	title: string;
	body: string;
	status: IssueStatus;
};

/** The fields a save sends; only the ones the draft changed. */
export type IssuePatch = {
	title?: string;
	body?: string;
	bodyVersion?: number;
	status?: IssueStatus;
};

/** What saving a draft does: nothing, refuse to send, or send this PATCH. */
export type IssueSavePlan =
	| { kind: "noop" }
	| { kind: "invalid"; titleRequired: boolean }
	| { kind: "save"; patch: IssuePatch };

/** The editor's draft of an Issue as the api returned it. */
export function editorDraft(detail: {
	issue: Pick<IssueDetail["issue"], "title" | "body" | "status">;
}): IssueDraft {
	return {
		title: detail.issue.title,
		body: detail.issue.body,
		status: detail.issue.status,
	};
}

/** One Issue's saved editor baseline and the body version that matches its body. */
export type IssueBaseline = {
	saved: IssueDraft;
	bodyVersion: number;
};

/**
 * Applies a successful PATCH response to the saved baseline. Body and bodyVersion advance only as a
 * matched pair: a title or Status save can return a body another writer changed meanwhile, so adopt
 * it only when the local editor has no body draft; otherwise keep the old pair so the next body
 * PATCH is refused with body_conflict instead of overwriting the other writer's body.
 */
export function reconcilePatchBaseline({
	previous,
	snapshot,
	current,
	returned,
}: {
	previous: IssueBaseline;
	snapshot: IssueDraft;
	current: IssueDraft;
	returned: { body: string; bodyVersion: number };
}): { baseline: IssueBaseline; draft: IssueDraft } {
	if (returned.body === snapshot.body) {
		return {
			baseline: {
				saved: { ...snapshot, body: returned.body },
				bodyVersion: returned.bodyVersion,
			},
			draft: current,
		};
	}
	const localBodyDraft =
		current.body !== previous.saved.body ||
		snapshot.body !== previous.saved.body;
	if (!localBodyDraft) {
		return {
			baseline: {
				saved: { ...snapshot, body: returned.body },
				bodyVersion: returned.bodyVersion,
			},
			draft: { ...current, body: returned.body },
		};
	}
	return {
		baseline: {
			saved: { ...snapshot, body: previous.saved.body },
			bodyVersion: previous.bodyVersion,
		},
		draft: current,
	};
}

/** The PATCH that turns `saved` into `draft`, carrying the saved body baseline for a body change. */
export function issueSavePlan(
	saved: IssueDraft,
	draft: IssueDraft,
	bodyVersion: number,
): IssueSavePlan {
	const patch: IssuePatch = {};
	const title = draft.title.trim();
	if (title !== saved.title.trim()) {
		if (!title) return { kind: "invalid", titleRequired: true };
		patch.title = title;
	}
	if (draft.body !== saved.body) {
		patch.body = draft.body;
		patch.bodyVersion = bodyVersion;
	}
	if (draft.status !== saved.status) patch.status = draft.status;
	if (!Object.keys(patch).length) return { kind: "noop" };
	return { kind: "save", patch };
}

/** Appends one chosen conclusion's citation block to the editor's body, keeping existing text. */
export const appendBodyCitation = appendCitationToBody;
