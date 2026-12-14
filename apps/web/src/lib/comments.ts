/** The shapes and pure logic of an Issue's comment feed: the api's comments page, reply nesting and run status. */

import {
	type ActorRef,
	memberName,
	type ProjectMember,
	parseMentions,
} from "#/lib/threads";

export type CommentAttachment = { name: string; path: string };

/** One comment as the api returns it, with the pi message's text and Attachments flattened. */
export type Comment = {
	id: number;
	authorKind: ActorRef["actorKind"] | null;
	authorId: string | null;
	text: string;
	mentions: ActorRef[];
	attachments: CommentAttachment[];
	replyToId: number | null;
	createdAt: Date | string;
};

/** `GET /projects/:id/issues/:issueId/comments`: the Issue's hidden Conversation, its Agent and a page of comments. */
export type CommentPage = {
	conversationId: string | null;
	agent: { id: string; name: string } | null;
	status: string;
	awaitingReply: boolean;
	comments: Comment[];
	next?: string;
	unreadCount: number;
	read: { lastReadMessageId: number } | null;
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

/** The Actors a comment's text names, for the composer's mention list. */
export const mentionTargets = (text: string, members: ProjectMember[]) =>
	parseMentions(text, members);

/** A comment author's display name. */
export const commentAuthor = (comment: Comment, members: ProjectMember[]) =>
	comment.authorKind
		? memberName(members, comment.authorKind, comment.authorId)
		: memberName(members, "user", comment.authorId);
