/** The shapes and pure logic of an Issue's comment feed: the api's comments page, reply nesting and run status. */

import { formatCommentCitation } from "@orqestra/conversations/shared";
import type { api } from "#/lib/api";
import type { IssueExecutionSummary } from "#/lib/issues";
import {
	type ActorRef,
	memberName,
	parseMentions,
	type WorkspaceMember,
} from "#/lib/threads";

type IssueRoute = ReturnType<
	ReturnType<ReturnType<typeof api>["api"]["workspaces"]>["issues"]
>;

/** `GET /workspaces/:id/issues/:issueId/comments`: the Issue's shared Conversation, each execution summary and comments. */
export type CommentPage = NonNullable<
	Awaited<ReturnType<IssueRoute["comments"]["get"]>>["data"]
>;

/** One human-facing Question as the api returns it, with its exact id and state. */
export type IssueQuestion = CommentPage["questions"][number];

/** One explicit deliverable as the api returns it: its public comment, files, links and review state. */
export type IssueDeliverable = CommentPage["deliverables"][number];

/** One comment as the api returns it, with the pi message's text and Attachments flattened. */
export type Comment = CommentPage["comments"][number];

/** A top-level comment and the replies shown under it, oldest first. */
export type CommentThread = { comment: Comment; replies: Comment[] };

/**
 * The comments grouped for display: top-level comments stay in the api's newest-first order, each followed by its
 * replies oldest-first. A reply whose parent is on another page shows as top-level, since it has nowhere to nest.
 */
export function groupComments(comments: Comment[]): CommentThread[] {
	const ids = new Set(comments.map((comment) => comment.id));
	const replies = new Map<number, Comment[]>();
	for (const comment of comments) {
		if (comment.replyToId === null || !ids.has(comment.replyToId)) continue;
		const list = replies.get(comment.replyToId) ?? [];
		list.push(comment);
		replies.set(comment.replyToId, list);
	}
	return comments
		.filter(
			(comment) => comment.replyToId === null || !ids.has(comment.replyToId),
		)
		.map((comment) => ({
			comment,
			replies: (replies.get(comment.id) ?? []).sort((a, b) => a.id - b.id),
		}));
}

/** The top-level comment a reply to `comment` answers: one reply level only, so a reply's target is its parent. */
export const replyTarget = (comment: Comment) =>
	comment.replyToId ?? comment.id;

/** Whether an Issue has any execution running, waiting or failed that Stop all should stop. */
export function hasStoppableExecutions(
	executions: Pick<
		IssueExecutionSummary,
		"status" | "awaitingReply" | "stopped"
	>[],
): boolean {
	return executions.some(
		(execution) =>
			!execution.stopped &&
			(execution.status !== "idle" || execution.awaitingReply),
	);
}

/**
 * Each Agent Question's state in a multi-executor feed: keyed by its own execution conversation (or Agent), so one
 * Agent's newer Question or awaiting state never answers another's. Recorded Questions use their own status.
 */
export function questionStates(
	comments: Comment[],
	executions: Pick<
		IssueExecutionSummary,
		"agentId" | "conversationId" | "awaitingReply"
	>[],
	questions: IssueQuestion[],
): Map<number, "waiting" | "answered" | "withdrawn"> {
	const recorded = new Map<string, IssueQuestion>();
	for (const question of questions) {
		recorded.set(question.id, question);
		if (question.publicMessageId !== null)
			recorded.set(String(question.publicMessageId), question);
	}
	const ownerOf = (comment: Comment) => {
		if (comment.sourceConversationId)
			return `conversation:${comment.sourceConversationId}`;
		if (comment.authorKind === "agent" && comment.authorId)
			return `agent:${comment.authorId}`;
		return "unknown";
	};
	const latest = new Map<string, number>();
	for (const comment of comments) {
		if (!commentActivity(comment).question) continue;
		const key = ownerOf(comment);
		const current = latest.get(key);
		if (current === undefined || comment.id > current)
			latest.set(key, comment.id);
	}
	const states = new Map<number, "waiting" | "answered" | "withdrawn">();
	for (const comment of comments) {
		if (!commentActivity(comment).question) continue;
		const question =
			(comment.questionId ? recorded.get(comment.questionId) : undefined) ??
			recorded.get(String(comment.id));
		if (question) {
			states.set(
				comment.id,
				question.status === "pending"
					? "waiting"
					: question.status === "withdrawn"
						? "withdrawn"
						: "answered",
			);
			continue;
		}
		const execution =
			executions.find(
				(row) =>
					row.conversationId === comment.sourceConversationId ||
					(!comment.sourceConversationId && row.agentId === comment.authorId),
			) ?? null;
		states.set(
			comment.id,
			comment.id === latest.get(ownerOf(comment)) && execution?.awaitingReply
				? "waiting"
				: "answered",
		);
	}
	return states;
}

/** The reply and explicit mention that answer one Agent's Question by source id. */
export function questionAnswer(comment: Comment): {
	replyToId: number;
	mentions: ActorRef[];
} {
	return {
		replyToId: replyTarget(comment),
		mentions:
			comment.authorKind === "agent" && comment.authorId
				? [{ actorKind: "agent", actorId: comment.authorId }]
				: [],
	};
}

/**
 * What an Agent comment's raw pi message carries: the tools it ran and the Question it asked, if any. A User's
 * comment has none.
 */
export function commentActivity(comment: Comment): {
	tools: string[];
	question?: { question: string; suggestions?: string[] };
} {
	if (comment.authorKind !== "agent") return { tools: [] };
	const content = (comment.message as { content?: unknown }).content;
	if (!Array.isArray(content)) return { tools: [] };
	const tools: string[] = [];
	let question: { question: string; suggestions?: string[] } | undefined;
	for (const part of content) {
		if (
			!part ||
			typeof part !== "object" ||
			(part as { type?: string }).type !== "toolCall"
		)
			continue;
		const call = part as { name?: unknown; arguments?: unknown };
		if (call.name === "ask_user") {
			const args = (call.arguments ?? {}) as {
				question?: unknown;
				suggestions?: unknown;
			};
			if (typeof args.question === "string")
				question = {
					question: args.question,
					...(Array.isArray(args.suggestions)
						? {
								suggestions: args.suggestions.filter(
									(suggestion): suggestion is string =>
										typeof suggestion === "string",
								),
							}
						: {}),
				};
		} else if (typeof call.name === "string") {
			tools.push(call.name);
		}
	}
	return question ? { tools, question } : { tools };
}

/** The Actors a comment's text names, for the composer's mention list. */
export const mentionTargets = (text: string, members: WorkspaceMember[]) =>
	parseMentions(text, members);

/** The Agent Members a comment will wake, with their visible identity and Sponsor. */
export function respondingAgents(
	text: string,
	members: WorkspaceMember[],
): { member: WorkspaceMember; name: string; sponsor: string | null }[] {
	const targets = parseMentions(text, members);
	return targets.flatMap((target) => {
		if (target.actorKind !== "agent") return [];
		const member = members.find(
			(candidate) =>
				candidate.actorKind === target.actorKind &&
				candidate.actorId === target.actorId,
		);
		if (!member) return [];
		return [
			{
				member,
				name: memberName(members, member.actorKind, member.actorId),
				sponsor: member.sponsorUserId
					? memberName(members, "user", member.sponsorUserId)
					: null,
			},
		];
	});
}

/** A comment author's display name. */
export const commentAuthor = (comment: Comment, members: WorkspaceMember[]) =>
	comment.authorKind
		? memberName(members, comment.authorKind, comment.authorId)
		: memberName(members, "user", comment.authorId);

/** The block a person will write into the Issue body for one selected conclusion, with its author and link. */
export function commentCitation({
	comment,
	authorName,
	workspaceId,
	issueId,
	text,
}: {
	comment: Pick<Comment, "id">;
	authorName: string;
	workspaceId: string;
	issueId: string;
	text: string;
}): string {
	return formatCommentCitation({
		text,
		authorName,
		commentId: comment.id,
		workspaceId,
		issueId,
	});
}

/** Whether a delivery's basis and review refer to the current bodyVersion, an older one, or are unknown. */
export function deliverableEvidenceState(
	deliverable: Pick<
		IssueDeliverable,
		"basisBodyVersion" | "reviewedBodyVersion" | "reviewedAt"
	>,
	currentBodyVersion: number,
): {
	basis: "unknown" | "current" | "older";
	review: "none" | "unknown" | "current" | "older";
} {
	const basis =
		deliverable.basisBodyVersion === null
			? "unknown"
			: deliverable.basisBodyVersion === currentBodyVersion
				? "current"
				: "older";
	const review = !deliverable.reviewedAt
		? "none"
		: deliverable.reviewedBodyVersion === null
			? "unknown"
			: deliverable.reviewedBodyVersion === currentBodyVersion
				? "current"
				: "older";
	return { basis, review };
}
