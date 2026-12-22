/** The Work query's Inbox shapes, and the error texts of Members. */

import {
	ATTENTION_REASONS,
	type AttentionReason,
} from "@orqestra/conversations/shared";
import type { api } from "#/lib/api";
import { m } from "#/paraglide/messages";

type WorkPage = NonNullable<
	Awaited<ReturnType<ReturnType<typeof api>["api"]["work"]["get"]>>["data"]
>;

/** One source-backed item of work, as the shared Work query returns it. */
export type WorkItem = WorkPage["items"][number];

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
