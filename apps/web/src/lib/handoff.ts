/** The pure draft and payload logic of one handoff submission. */

import type { IssueStatus } from "@orqestra/conversations/shared";
import type { api } from "#/lib/api";
import { m } from "#/paraglide/messages";

export type HandoffSnippet = {
	conversationId: string;
	messageId: number;
	text: string;
};

export type HandoffParticipant = {
	actorKind: "user" | "agent";
	actorId: string;
};

export type HandoffDraft = {
	/** An existing Issue, or empty to create a new one in the same submission. */
	issueId?: string | null;
	issueTitle?: string;
	issueBody?: string;
	issueStatus?: IssueStatus;
	participantIds?: HandoffParticipant[];
	instruction: string;
	agentIds: string[];
	fileIds?: string[];
	snippets?: HandoffSnippet[];
	sandboxPaths?: string[];
};

type WorkspaceRoute = ReturnType<ReturnType<typeof api>["api"]["workspaces"]>;
type HandoffRequest = Parameters<WorkspaceRoute["handoffs"]["post"]>[0];

export type HandoffBody = Omit<HandoffRequest, "submissionId">;

export type HandoffField = "targets" | "instruction" | "title" | "issue";

export type HandoffBuild =
	| { ok: true; body: HandoffBody }
	| { ok: false; field: HandoffField };

/** Whether this Conversation's messages may be handed off: only a personal, non-Incognito Conversation. */
export function canHandOffConversation(conversation: {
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

/** Adds or removes one explicit recipient, never duplicating it. */
export function toggleAgent(selected: string[], agentId: string): string[] {
	return selected.includes(agentId)
		? selected.filter((id) => id !== agentId)
		: [...selected, agentId];
}

/** Reads one Issue participant key (`kind:id`) back into its Actor ref. */
export function parseParticipantKey(key: string): HandoffParticipant {
	const [actorKind, ...id] = key.split(":");
	return {
		actorKind: actorKind as HandoffParticipant["actorKind"],
		actorId: id.join(":"),
	};
}

/** Turns a handoff draft into the submission body, refusing what the server would refuse first. */
export function buildHandoff(draft: HandoffDraft): HandoffBuild {
	const agentIds = [
		...new Set(draft.agentIds.map((id) => id.trim()).filter(Boolean)),
	];
	if (!agentIds.length) return { ok: false, field: "targets" };
	const instruction = draft.instruction.trim();
	if (!instruction) return { ok: false, field: "instruction" };
	const fileIds = [...new Set((draft.fileIds ?? []).filter(Boolean))];
	const snippets = (draft.snippets ?? []).filter((s) => s.text.trim());
	const sandboxPaths = [
		...new Set((draft.sandboxPaths ?? []).map((p) => p.trim()).filter(Boolean)),
	];
	let body: HandoffBody;
	if (draft.issueId !== undefined && draft.issueId !== null) {
		const issueId = draft.issueId.trim();
		if (!issueId) return { ok: false, field: "issue" };
		body = { issueId, instruction, agentIds };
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
			instruction,
			agentIds,
		};
	}
	if (fileIds.length) body.fileIds = fileIds;
	if (snippets.length) body.snippets = snippets;
	if (sandboxPaths.length) body.sandboxPaths = sandboxPaths;
	return { ok: true, body };
}

/** What to show when a handoff draft is missing a required field. */
export function handoffFieldError(field: HandoffField): string {
	switch (field) {
		case "targets":
			return m.handoff_need_recipients();
		case "instruction":
			return m.handoff_need_instruction();
		case "title":
			return m.handoff_need_title();
		case "issue":
			return m.handoff_need_issue();
	}
}

/** That only the selected material is copied into the target Workspace and its Members can see it. */
export const handoffVisibility = (workspaceName: string) =>
	m.handoff_visibility({ workspace: workspaceName });

/** The stronger statement for private material handed off from a personal Conversation. */
export const handoffPrivateVisibility = (workspaceName: string) =>
	m.handoff_private_visibility({ workspace: workspaceName });

const errorTexts: Record<string, () => string> = {
	incognito: m.handoff_error_incognito,
	not_selected: m.handoff_error_not_selected,
	invalid_path: m.handoff_error_invalid_path,
	spending_limit_reached: m.handoff_error_spending_limit,
	agent_offline: m.handoff_error_agent_offline,
	agent_not_pickable: m.handoff_error_agent_not_pickable,
	required: m.handoff_error_required,
	not_found: m.handoff_error_invalid_file,
	invalid_status: m.issue_error_invalid_status,
	active_work: m.issue_error_active_work,
	issue_closed: m.issue_error_issue_closed,
};

/** What to show for a failed handoff request. */
export function handoffErrorText(error: unknown): string {
	const errors = (
		error as { value?: { errors?: Record<string, { code?: string }> } } | null
	)?.value?.errors;
	const code = errors && Object.values(errors)[0]?.code;
	return (code && errorTexts[code]?.()) || m.handoff_error_unknown();
}
