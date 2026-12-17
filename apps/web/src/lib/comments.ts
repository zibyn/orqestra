/** The shapes and pure logic of an Issue's comment feed: the api's comments page, reply nesting and run status. */

import {
	type ActorRef,
	memberName,
	parseMentions,
	type WorkspaceMember,
} from "#/lib/threads";

export type CommentAttachment = { name: string; path: string };

/** One comment as the api returns it, with the pi message's text and Attachments flattened. */
export type Comment = {
	id: number;
	authorKind: ActorRef["actorKind"] | null;
	authorId: string | null;
	text: string;
	/** The raw pi message, so the feed can render an Agent reply's content and tool calls. */
	message: unknown;
	mentions: ActorRef[];
	attachments: CommentAttachment[];
	replyToId: number | null;
	createdAt: Date | string;
};

/** `GET /workspaces/:id/issues/:issueId/comments`: the Issue's hidden Conversation, its Agent and a page of comments. */
export type CommentPage = {
	conversationId: string | null;
	agent: { id: string; name: string } | null;
	status: string;
	awaitingReply: boolean;
	comments: Comment[];
	next?: string;
};

/** A top-level comment and the replies shown under it, oldest first. */
export type CommentThread = { comment: Comment; replies: Comment[] };

/** What the Agent is doing, as the feed's status line says it. */
export type CommentStatus = "working" | "waiting" | "idle";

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

/** The Agent's state, from the comments page. */
export function commentStatus(
	page: Pick<CommentPage, "status" | "awaitingReply">,
): CommentStatus {
	if (page.status === "running") return "working";
	if (page.awaitingReply) return "waiting";
	return "idle";
}

/** The id of the newest loaded Agent comment that asked a Question, if any. */
export function latestQuestionId(comments: Comment[]): number | null {
	let latest: number | null = null;
	for (const comment of comments) {
		if (!commentActivity(comment).question) continue;
		if (latest === null || comment.id > latest) latest = comment.id;
	}
	return latest;
}

/** A Question comment's state: waiting while the Agent awaits a reply to the latest one, else answered. */
export function questionState(
	comment: Comment,
	latestId: number | null,
	awaitingReply: boolean,
): "waiting" | "answered" | null {
	if (!commentActivity(comment).question) return null;
	return comment.id === latestId && awaitingReply ? "waiting" : "answered";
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

/** The mention an answer to a Question carries, so posting it wakes the Issue's Agent. */
export function questionAnswerMentions(
	agentId: string | null | undefined,
): ActorRef[] {
	return agentId ? [{ actorKind: "agent", actorId: agentId }] : [];
}

/** A comment author's display name. */
export const commentAuthor = (comment: Comment, members: WorkspaceMember[]) =>
	comment.authorKind
		? memberName(members, comment.authorKind, comment.authorId)
		: memberName(members, "user", comment.authorId);
