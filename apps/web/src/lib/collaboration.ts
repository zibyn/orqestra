/** The Work query's Inbox shapes, and the error texts of Members. */

import {
	ATTENTION_REASONS,
	type AttentionReason,
	type WorkCategory,
	type WorkKind,
} from "@orqestra/conversations/shared";
import type { ActorKind } from "#/lib/threads";
import { m } from "#/paraglide/messages";

export type WorkItem = {
	id: string;
	kind: WorkKind;
	categories: WorkCategory[];
	workspaceId: string;
	workspaceName: string;
	workspaceState: "active" | "archived";
	/** Null for Attention from a Workspace Conversation that is not about an Issue. */
	issueId: string | null;
	issueNumber: number | null;
	issueTitle: string | null;
	issueStatus: "open" | "closed" | null;
	agentId: string | null;
	agentName: string | null;
	conversationId: string | null;
	questionId: string | null;
	deliverableId: string | null;
	messageId: number | null;
	subjectKind: "issue" | "message" | null;
	subjectId: string | null;
	hash: string | undefined;
	attentionId: string | null;
	readAt: Date | string | null;
	unread: boolean;
	reviewedAt: Date | string | null;
	failure: "spending_limit" | "error" | null;
	actorKind: ActorKind | "system" | null;
	actorId: string | null;
	actorName: string | null;
	createdAt: Date | string;
	updatedAt: Date | string;
};

/** The Issue page hash that opens the exact Question, delivery or execution a Work item points at. */
export function workItemHash(
	item: Pick<
		WorkItem,
		| "hash"
		| "kind"
		| "messageId"
		| "questionId"
		| "deliverableId"
		| "conversationId"
	>,
): string | undefined {
	if (item.hash) return item.hash;
	switch (item.kind) {
		case "question":
			return `issue-question-${item.messageId ?? item.questionId}`;
		case "run_failed":
		case "execution":
			return item.conversationId
				? `issue-execution-${item.conversationId}`
				: undefined;
		case "delivery":
			return `issue-delivery-${item.messageId ?? item.deliverableId}`;
		default:
			return undefined;
	}
}

export const attentionReasonLabels: Record<AttentionReason, () => string> = {
	mention: m.attention_mention,
	reply: m.attention_reply,
	assigned: m.attention_assigned,
	question: m.attention_question,
	delivery: m.attention_delivery,
	run_failed: m.attention_run_failed,
};

/** Whether a search value is an Attention reason. */
export const isAttentionReason = (value: unknown): value is AttentionReason =>
	typeof value === "string" &&
	(ATTENTION_REASONS as readonly string[]).includes(value);

type ErrorLike =
	| { value?: { errors?: Record<string, { code?: string }> } }
	| null
	| undefined;

const firstErrorCode = (error: unknown) => {
	const errors = (error as ErrorLike)?.value?.errors;
	return errors && Object.values(errors)[0]?.code;
};

const memberTexts: Record<string, () => string> = {
	email_not_found: m.member_error_email_not_found,
	sponsor_invalid: m.member_error_sponsor_invalid,
	sponsor_has_agents: m.member_error_sponsor_has_agents,
	agent_not_pickable: m.member_error_agent_not_pickable,
	owner_must_be_user: m.member_error_owner_must_be_user,
	limit: m.member_error_limit,
	forbidden: m.member_error_forbidden,
	not_found: m.member_error_not_found,
	required: m.member_error_required,
	too_long: m.member_error_too_long,
};

/** What to show for a failed Member change: its first field error, translated, or a generic failure. */
export function memberErrorText(error: unknown) {
	const code = firstErrorCode(error);
	return (code && memberTexts[code]?.()) || m.member_error_unknown();
}
