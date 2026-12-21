/** The Work query's Inbox shapes, and the error texts of Members. */

import type { ActorKind } from "#/lib/threads";
import { m } from "#/paraglide/messages";

export type AttentionReason =
	| "mention"
	| "reply"
	| "assigned"
	| "question"
	| "delivery"
	| "run_failed";

/** One kind of actionable work the API's shared Work query returns. */
export type WorkKind =
	| "question"
	| "run_failed"
	| "delivery"
	| "execution"
	| "mention"
	| "reply"
	| "assigned"
	| "draft";

/** The Workbench sections: waiting on a person, running, or recently delivered. */
export type WorkCategory = "needs_me" | "in_progress" | "delivery";

export type WorkItem = {
	id: string;
	kind: WorkKind;
	categories: WorkCategory[];
	workspaceId: string;
	workspaceName: string;
	workspaceState: "active" | "archived";
	issueId: string;
	issueNumber: number;
	issueTitle: string;
	issueStatus: "open" | "closed";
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

/** Split the Work query's items into the Workbench's three sections, keeping order and no repeats. */
export function workSections(items: WorkItem[]) {
	const sections: Record<WorkCategory, WorkItem[]> = {
		needs_me: [],
		in_progress: [],
		delivery: [],
	};
	const seen: Record<WorkCategory, Set<string>> = {
		needs_me: new Set(),
		in_progress: new Set(),
		delivery: new Set(),
	};
	for (const item of items)
		for (const category of item.categories) {
			if (seen[category].has(item.id)) continue;
			seen[category].add(item.id);
			sections[category].push(item);
		}
	return sections;
}

export const attentionReasonLabels: Record<AttentionReason, () => string> = {
	mention: m.attention_mention,
	reply: m.attention_reply,
	assigned: m.attention_assigned,
	question: m.attention_question,
	delivery: m.attention_delivery,
	run_failed: m.attention_run_failed,
};

const reasonNames = Object.keys(attentionReasonLabels) as AttentionReason[];

/** Whether a search value is an Attention reason. */
export const isAttentionReason = (value: unknown): value is AttentionReason =>
	typeof value === "string" && (reasonNames as string[]).includes(value);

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
