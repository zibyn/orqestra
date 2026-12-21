/** The Inbox and My Work shapes, and the error texts of Members. */

import type { IssueListSummary } from "#/lib/issues";
import type { ActorKind } from "#/lib/threads";
import { m } from "#/paraglide/messages";

export type AttentionReason =
	| "mention"
	| "reply"
	| "assigned"
	| "question"
	| "delivery"
	| "run_failed";

/** One row of the User's Inbox: what happened, where, and whether it was read. */
export type AttentionItem = {
	id: string;
	workspaceId: string | null;
	reason: AttentionReason;
	subjectKind: "issue" | "message";
	subjectId: string;
	conversationId: string | null;
	messageId: number | null;
	/** The Issue the Conversation comments on; null when it is not an Issue comment feed. */
	issueId: string | null;
	workspaceName: string | null;
	issueNumber: number | null;
	issueTitle: string | null;
	conversationTitle: string | null;
	actorKind: ActorKind | "system";
	actorId: string;
	actorName: string | null;
	readAt: Date | string | null;
	createdAt: Date | string;
};

export type InboxGroup = "priority" | "other";

const priorityReasons = new Set<AttentionReason>([
	"question",
	"delivery",
	"run_failed",
	"assigned",
	"mention",
]);

/** Unread Attention that needs action is Priority; replies and read rows are Other. */
export const inboxGroupOf = (
	item: Pick<AttentionItem, "reason" | "readAt">,
): InboxGroup =>
	!item.readAt && priorityReasons.has(item.reason) ? "priority" : "other";

/** The loaded Attention rows in one group, keeping the newest-first order. */
export const filterInbox = (items: AttentionItem[], group: InboxGroup) =>
	items.filter((item) => inboxGroupOf(item) === group);

/** The tabs My Work splits its Issues into. */
export type MyWorkTab = "participating" | "created" | "sponsored";

/** How many Issues the User has in each My Work tab, across every page. */
export type MyWorkCounts = Record<MyWorkTab, number>;

export const myWorkTabs = [
	{ value: "participating", label: m.my_work_tab_participating },
	{ value: "created", label: m.my_work_tab_created },
	{ value: "sponsored", label: m.my_work_tab_sponsored },
] as const;

/** Whether a search value is a My Work tab. */
export const isMyWorkTab = (value: unknown): value is MyWorkTab =>
	typeof value === "string" && myWorkTabs.some((tab) => tab.value === value);

/** A My Work Issue: the API's Issue summary plus its Workspace and the roles that put it there. */
export type MyWorkIssue = IssueListSummary & {
	kind: "issue";
	workspaceName: string;
	roles: MyWorkTab[];
};

export type MyWorkItem = MyWorkIssue;

/** The loaded My Work Issues per tab, in the API's most-recently-active order. */
export function groupMyWork(items: MyWorkItem[]) {
	const groups: Record<MyWorkTab, MyWorkItem[]> = {
		participating: [],
		created: [],
		sponsored: [],
	};
	for (const item of items)
		for (const role of new Set(item.roles)) groups[role].push(item);
	return groups;
}

export const attentionReasonLabels: Record<AttentionReason, () => string> = {
	mention: m.attention_mention,
	reply: m.attention_reply,
	assigned: m.attention_assigned,
	question: m.attention_question,
	delivery: m.attention_delivery,
	run_failed: m.attention_run_failed,
};

/** The Issue detail hash an Attention opens at, locating its exact question, delivery or failed execution. */
export function attentionHash(
	item: Pick<
		AttentionItem,
		"reason" | "subjectKind" | "subjectId" | "conversationId" | "messageId"
	>,
): string | undefined {
	if (item.reason === "question")
		return item.subjectKind === "message"
			? `issue-question-${item.subjectId}`
			: "issue-question";
	if (item.reason === "delivery")
		return item.subjectKind === "message"
			? `issue-delivery-${item.subjectId}`
			: undefined;
	if (item.reason === "run_failed" && item.conversationId)
		return `issue-execution-${item.conversationId}`;
	return undefined;
}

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
