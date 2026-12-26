/** The Issue shapes the web reads: the api's Issues, Links and the Issue Detail view. */

import {
	ISSUE_STATUSES,
	type IssueStatus,
} from "@orqestra/conversations/shared";
import type { api } from "#/lib/api";
import { firstFieldErrorText } from "#/lib/form-errors";
import { m } from "#/paraglide/messages";

export type { WorkspaceMember } from "#/lib/threads";

export const issueStatuses = ISSUE_STATUSES;
export type LegacyIssueStatus = "todo" | "doing" | "done" | "canceled";

type WorkspaceRoute = ReturnType<ReturnType<typeof api>["api"]["workspaces"]>;
type IssueRoute = ReturnType<WorkspaceRoute["issues"]>;
type IssueDetailResponse = NonNullable<
	Awaited<ReturnType<IssueRoute["get"]>>["data"]
>;
type IssueListResponse = NonNullable<
	Awaited<ReturnType<WorkspaceRoute["issues"]["get"]>>["data"]
>;

export type IssueParticipant = IssueDetailResponse["participants"][number];
export type IssueRecord = IssueDetailResponse["issue"];
export type IssueLink = IssueDetailResponse["links"][number];
export type IssueEvent = IssueDetailResponse["activity"][number];

/** One Agent's execution root on an Issue, keyed by Agent and Conversation. */
export type IssueExecutionSummary = IssueDetailResponse["executions"][number];

export type IssueDetail = IssueDetailResponse;

/** One Issue as the list reads it: the row fields, without the detail's Activity or Links. */
export type IssueListSummary = IssueListResponse["issues"][number];

export const statusLabels: Record<IssueStatus, () => string> = {
	open: m.status_open,
	closed: m.status_closed,
};

/** Old four-value Statuses, kept so historical Activity and migration events stay readable. */
const legacyStatusLabels: Record<LegacyIssueStatus, () => string> = {
	todo: m.status_todo,
	doing: m.status_doing,
	done: m.status_done,
	canceled: m.status_canceled,
};

/** A Status value as it should read, including legacy values kept in old Activity. */
export function statusValueLabel(value: string): string {
	if (value === "open" || value === "closed") return statusLabels[value]();
	if (value in legacyStatusLabels)
		return legacyStatusLabels[value as LegacyIssueStatus]();
	return value;
}

/** A `status_changed` Event's detail with both values translated, or null without a valid payload. */
export function issueStatusChangeText(payload: unknown): string | null {
	if (!payload || typeof payload !== "object") return null;
	const { from, to } = payload as { from?: unknown; to?: unknown };
	if (typeof from !== "string" || typeof to !== "string") return null;
	return m.activity_status_changed_from_to({
		from: statusValueLabel(from),
		to: statusValueLabel(to),
	});
}

/** The Issue page element id of a Question, delivery, execution or comment, shared by links and the feed. */
export const issueHash = (
	kind: "question" | "execution" | "delivery" | "comment",
	id: string | number,
) => `issue-${kind}-${id}`;

/** Where an Issue page's router hash points: an element id, and whether it falls back to the question area. */
export function issueHashTarget(hash: string): {
	id: string;
	questionFallback: boolean;
} | null {
	if (!hash) return null;
	return {
		id: hash,
		questionFallback:
			hash === "issue-question" || hash.startsWith("issue-question-"),
	};
}

/** What an Issue page hash asks the page to do once its rendered elements and Deliverables are known. */
export type IssueHashAction =
	| { kind: "focus"; id: string }
	| { kind: "question" }
	| { kind: "load-comment"; commentId: number; anchorId: string }
	| { kind: "none" };

/**
 * Resolves an Issue page hash against the rendered elements and the Issue's Deliverables: focus an element
 * already on the page, follow a Deliverable's comment link to its delivery anchor, load a comment beyond the
 * first page by id, or enter the question area.
 */
export function resolveIssueHash({
	hash,
	hasElement,
	deliverables,
}: {
	hash: string;
	hasElement: (id: string) => boolean;
	deliverables: readonly { publicMessageId: number | null }[];
}): IssueHashAction {
	const target = issueHashTarget(hash);
	if (!target) return { kind: "none" };
	if (hasElement(target.id)) return { kind: "focus", id: target.id };
	const commentId = /^issue-comment-([1-9]\d*)$/.exec(hash)?.at(1);
	if (commentId !== undefined) {
		const numericId = Number(commentId);
		if (Number.isSafeInteger(numericId)) {
			const deliveryAnchor = issueCommentAnchor(numericId, true);
			if (
				deliverables.some((item) => item.publicMessageId === numericId) &&
				hasElement(deliveryAnchor)
			)
				return { kind: "focus", id: deliveryAnchor };
			return {
				kind: "load-comment",
				commentId: numericId,
				anchorId: issueCommentAnchor(numericId, false),
			};
		}
	}
	return target.questionFallback ? { kind: "question" } : { kind: "none" };
}

/** The rendered anchor of a comment: its delivery anchor when it is an explicit Deliverable. */
export function issueCommentAnchor(
	commentId: number,
	isDeliverable: boolean,
): string {
	return issueHash(isDeliverable ? "delivery" : "comment", commentId);
}

/** Whether the Issue allows starting or handing off work: a Writer on an open Issue only. */
export function canTriggerIssueWork(
	issue: Pick<IssueRecord, "status">,
	canWrite: boolean,
): boolean {
	return canWrite && issue.status === "open";
}

/** Whether taking over this execution should stop it first: only a current, running execution. */
export function shouldStopOnTakeOver(
	executions: Pick<IssueExecutionSummary, "conversationId" | "stopped">[],
	conversationId: string,
): boolean {
	return executions.some(
		(execution) =>
			execution.conversationId === conversationId && !execution.stopped,
	);
}

const texts: Record<string, () => string> = {
	required: m.issue_error_required,
	too_long: m.issue_error_too_long,
	not_found: m.issue_error_not_found,
	forbidden: m.issue_error_forbidden,
	archived: m.issue_error_archived,
	limit: m.issue_error_limit,
	participant_invalid: m.issue_error_participant_invalid,
	invalid_status: m.issue_error_invalid_status,
	active_work: m.issue_error_active_work,
	issue_closed: m.issue_error_issue_closed,
	body_conflict: m.issue_error_body_conflict,
	body_version_required: m.issue_error_body_version_required,
	agent_not_pickable: m.issue_error_agent_not_pickable,
	agent_offline: m.issue_error_agent_offline,
	spending_limit_reached: m.issue_error_spending_limit,
	invalid_link: m.issue_error_invalid_link,
	invalid_skills: m.workspace_agents_error_skills,
	reply_depth: m.comment_reply_depth,
	question_answered: m.issue_error_question_answered,
	question_withdrawn: m.issue_error_question_withdrawn,
	question_stale: m.issue_error_question_stale,
	question_mismatch: m.issue_error_question_mismatch,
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
	return firstFieldErrorText(error, texts, m.issue_error_unknown);
}
