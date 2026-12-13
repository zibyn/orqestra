/** The Inbox and My Work shapes, and the error texts of Members and Statuses. */

import type {
	ActorKind,
	IssueSummary,
	ThreadAgent,
	ThreadParticipant,
} from "#/lib/threads";
import { m } from "#/paraglide/messages";

export type AttentionReason =
	| "mention"
	| "reply"
	| "assigned"
	| "question"
	| "run_failed"
	| "thread_invite";

/** One row of the User's Inbox: what happened, where, and whether it was read. */
export type AttentionItem = {
	id: string;
	projectId: string | null;
	reason: AttentionReason;
	subjectKind: "thread" | "issue" | "message";
	subjectId: string;
	conversationId: string | null;
	messageId: number | null;
	actorKind: ActorKind | "system";
	actorId: string;
	readAt: Date | string | null;
	createdAt: Date | string;
};

/** A My Work row's Actor, with the name the issue detail carries when it has one. */
export type MyWorkParticipant = ThreadParticipant & {
	name?: string | null;
	email?: string | null;
};

export type MyWorkIssue = {
	kind: "issue";
	id: string;
	projectId: string;
	projectName: string;
	title: string;
	status: { id: string; name: string; type: string };
	type?: {
		id: string;
		name: string;
		icon: string | null;
		color: string | null;
	};
	updatedAt: Date | string;
	participants?: MyWorkParticipant[];
};

export type MyWorkThread = {
	kind: "thread" | "agent_thread";
	id: string;
	projectId: string;
	projectName: string;
	title: string | null;
	visibility: "project" | "private";
	agentId: string | null;
	agent: ThreadAgent | null;
	issueId: string | null;
	issue: IssueSummary | null;
	participants?: MyWorkParticipant[];
	unreadCount: number;
	updatedAt: Date | string;
	lastMessageAt?: Date | string | null;
};

export type MyWorkItem = MyWorkIssue | MyWorkThread;

export const attentionReasonLabels: Record<AttentionReason, () => string> = {
	mention: m.attention_mention,
	reply: m.attention_reply,
	assigned: m.attention_assigned,
	question: m.attention_question,
	run_failed: m.attention_run_failed,
	thread_invite: m.attention_thread_invite,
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

const statusTexts: Record<string, () => string> = {
	status_in_use: m.status_error_in_use,
	last_status: m.status_error_last,
	name_taken: m.status_error_name_taken,
	invalid_type: m.status_error_invalid_type,
	forbidden: m.status_error_forbidden,
	archived: m.status_error_archived,
	not_found: m.status_error_not_found,
	required: m.status_error_required,
	too_long: m.status_error_too_long,
};

/** What to show for a failed Status change: its first field error, translated, or a generic failure. */
export function statusErrorText(error: unknown) {
	const code = firstErrorCode(error);
	return (code && statusTexts[code]?.()) || m.status_error_unknown();
}
