/** The pure draft and payload logic of one material share submission. */

import type { IssueStatus } from "@orqestra/conversations/shared";
import type { api } from "#/lib/api";
import { firstFieldErrorText } from "#/lib/form-errors";
import { m } from "#/paraglide/messages";

export type ShareSnippet = {
	conversationId: string;
	messageId: number;
	text: string;
};

export type ShareParticipant = {
	actorKind: "user" | "agent";
	actorId: string;
};

export type ShareDraft = {
	/** An existing Issue, or empty to create a new one in the same submission. */
	issueId?: string | null;
	issueTitle?: string;
	issueBody?: string;
	issueStatus?: IssueStatus;
	participantIds?: ShareParticipant[];
	fileIds?: string[];
	snippets?: ShareSnippet[];
	sandboxPaths?: string[];
};

type WorkspaceRoute = ReturnType<ReturnType<typeof api>["api"]["workspaces"]>;
type ShareRequest = Parameters<WorkspaceRoute["shares"]["post"]>[0];

export type ShareBody = Omit<ShareRequest, "submissionId">;

export type ShareField = "materials" | "title" | "issue";

export type ShareBuild =
	| { ok: true; body: ShareBody }
	| { ok: false; field: ShareField };

/** Whether this Conversation's messages may be shared: only a personal, non-Incognito Conversation. */
export function canShareConversation(conversation: {
	workspace: unknown;
	incognito: boolean;
	purpose: string;
}): boolean {
	return (
		!conversation.workspace &&
		!conversation.incognito &&
		conversation.purpose === "conversation"
	);
}

/** Reads one Issue participant key (`kind:id`) back into its Actor ref. */
export function parseParticipantKey(key: string): ShareParticipant {
	const [actorKind, ...id] = key.split(":");
	return {
		actorKind: actorKind as ShareParticipant["actorKind"],
		actorId: id.join(":"),
	};
}

/** Turns a material share draft into the submission body, refusing what the server would refuse first. */
export function buildShare(draft: ShareDraft): ShareBuild {
	const fileIds = [...new Set((draft.fileIds ?? []).filter(Boolean))];
	const snippets = (draft.snippets ?? []).filter((s) => s.text.trim());
	const sandboxPaths = [
		...new Set((draft.sandboxPaths ?? []).map((p) => p.trim()).filter(Boolean)),
	];
	if (!fileIds.length && !snippets.length && !sandboxPaths.length)
		return { ok: false, field: "materials" };
	let body: ShareBody;
	if (draft.issueId !== undefined && draft.issueId !== null) {
		const issueId = draft.issueId.trim();
		if (!issueId) return { ok: false, field: "issue" };
		body = { issueId };
	} else {
		const title = draft.issueTitle?.trim() ?? "";
		if (!title) return { ok: false, field: "title" };
		body = {
			issue: {
				title,
				...(draft.issueBody !== undefined ? { body: draft.issueBody } : {}),
				...(draft.issueStatus !== undefined
					? { status: draft.issueStatus }
					: {}),
				...(draft.participantIds?.length
					? {
							participantIds: [
								...new Map(
									draft.participantIds.map((participant) => [
										`${participant.actorKind}:${participant.actorId}`,
										participant,
									]),
								).values(),
							],
						}
					: {}),
			},
		};
	}
	if (fileIds.length) body.fileIds = fileIds;
	if (snippets.length) body.snippets = snippets;
	if (sandboxPaths.length) body.sandboxPaths = sandboxPaths;
	return { ok: true, body };
}

/** What to show when a share draft is missing a required field. */
export function shareFieldError(field: ShareField): string {
	switch (field) {
		case "materials":
			return m.share_need_materials();
		case "title":
			return m.share_need_title();
		case "issue":
			return m.share_need_issue();
	}
}

/** That only the selected material is copied into the target Workspace and its Members can see it. */
export const shareVisibility = (workspaceName: string) =>
	m.share_visibility({ workspace: workspaceName });

/** The stronger statement for private material shared from a personal Conversation. */
export const sharePrivateVisibility = (workspaceName: string) =>
	m.share_private_visibility({ workspace: workspaceName });

const errorTexts: Record<string, () => string> = {
	incognito: m.share_error_incognito,
	not_selected: m.share_error_not_selected,
	invalid_path: m.share_error_invalid_path,
	invalid_link: m.share_error_invalid_link,
	required: m.share_error_required,
	not_found: m.share_error_invalid_file,
	too_long: m.issue_error_too_long,
	invalid_status: m.issue_error_invalid_status,
};

/** What to show for a failed share request. */
export function shareErrorText(error: unknown): string {
	return firstFieldErrorText(error, errorTexts, m.share_error_unknown);
}
