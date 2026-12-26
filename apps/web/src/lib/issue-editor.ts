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

export type IssueEditorSaveState = "idle" | "saving" | "saved" | "failed";
export type IssueEditorErrorTarget = "" | "title" | "body" | "properties";

/** One Issue editor's unsaved working copy, saved baseline and conflict state for this page session. */
export type IssueEditorSession = {
	draft: IssueDraft;
	saved: IssueDraft;
	bodyVersion: number;
	saveState: IssueEditorSaveState;
	saveError: string;
	saveErrorTarget: IssueEditorErrorTarget;
	conflict: boolean;
	latestDetail: IssueDetail | null;
};

export type IssueEditorOwner = {
	userId: string;
	workspaceId: string;
	issueId: string;
};

const issueEditorSessions = new Map<
	string,
	{ owner: IssueEditorOwner; session: IssueEditorSession }
>();
const editorListeners = new Set<() => void>();
let editorVersion = 0;

function emitEditorChange() {
	editorVersion += 1;
	for (const listener of editorListeners) listener();
}

/** Subscribes to editor session changes, so a remounted Issue adopts a late save result. */
export function subscribeIssueEditorSessions(listener: () => void): () => void {
	editorListeners.add(listener);
	return () => {
		editorListeners.delete(listener);
	};
}

/** The current editor store version, compared by a component against its own last write. */
export function issueEditorSessionsVersion(): number {
	return editorVersion;
}

const editorKey = (owner: IssueEditorOwner) =>
	JSON.stringify([owner.userId, owner.workspaceId, owner.issueId]);

/** The editor session an Issue opens with: its saved fields as the draft, nothing pending. */
export function initialIssueEditorSession(
	detail: IssueDetail,
): IssueEditorSession {
	const draft = editorDraft(detail);
	return {
		draft: { ...draft },
		saved: { ...draft },
		bodyVersion: detail.issue.bodyVersion,
		saveState: "idle",
		saveError: "",
		saveErrorTarget: "",
		conflict: false,
		latestDetail: null,
	};
}

/** The saved editor session for one Issue, or undefined when it has no local changes or conflict. */
export function readIssueEditorSession(
	owner: IssueEditorOwner,
): IssueEditorSession | undefined {
	const stored = issueEditorSessions.get(editorKey(owner));
	if (!stored) return undefined;
	const { session } = stored;
	return {
		...session,
		draft: { ...session.draft },
		saved: { ...session.saved },
		latestDetail: session.latestDetail,
	};
}

/** Persists one Issue's editor session; another User's or Issue's session is never touched. */
export function saveIssueEditorSession(
	owner: IssueEditorOwner,
	session: IssueEditorSession,
): void {
	issueEditorSessions.set(editorKey(owner), {
		owner,
		session: {
			...session,
			draft: { ...session.draft },
			saved: { ...session.saved },
		},
	});
	emitEditorChange();
}

/** Drops one deleted or no-longer-readable Issue's editor session. */
export function clearIssueEditorSession(owner: IssueEditorOwner): void {
	if (issueEditorSessions.delete(editorKey(owner))) emitEditorChange();
}

/** Drops a User's editor sessions in one Workspace after losing access to it. */
export function clearIssueEditorWorkspace(
	userId: string,
	workspaceId: string,
): void {
	let changed = false;
	for (const [key, entry] of issueEditorSessions)
		if (
			entry.owner.userId === userId &&
			entry.owner.workspaceId === workspaceId
		) {
			issueEditorSessions.delete(key);
			changed = true;
		}
	if (changed) emitEditorChange();
}

/** Drops every cached editor session belonging to another User after the signed-in User changes. */
export function dropOtherUserEditorSessions(userId: string): void {
	let changed = false;
	for (const [key, entry] of issueEditorSessions)
		if (entry.owner.userId !== userId) {
			issueEditorSessions.delete(key);
			changed = true;
		}
	if (changed) emitEditorChange();
}
