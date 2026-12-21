/** The shapes and pure logic of an Issue's comment feed: the api's comments page, reply nesting and run status. */

import type { AgentMessageMetadata } from "@orqestra/conversations/shared";
import type { IssueExecutionSummary } from "#/lib/issues";
import {
	type ActorRef,
	memberName,
	parseMentions,
	type WorkspaceMember,
} from "#/lib/threads";

export type CommentAttachment = { name: string; path: string };

export type DeliverableLink = { id: string; url: string; title: string };

export type CommentDeliverable = { id: string; deliveryKey: string };

/** One human-facing Question as the api returns it, with its exact id and state. */
export type IssueQuestion = {
	id: string;
	issueId: string;
	agentId: string;
	conversationId: string;
	sourceMessageId: number | null;
	publicMessageId: number | null;
	question: string;
	suggestions: string[];
	status: "pending" | "answered" | "withdrawn";
	answerCommentId: number | null;
	answeredAt: Date | string | null;
	withdrawnAt: Date | string | null;
	createdAt: Date | string;
};

/** One explicit deliverable as the api returns it: its public comment, files, links and review state. */
export type IssueDeliverable = {
	id: string;
	issueId: string;
	agentId: string;
	conversationId: string;
	sourceMessageId: number | null;
	publicMessageId: number | null;
	deliveryKey: string;
	links: DeliverableLink[];
	reviewedAt: Date | string | null;
	reviewedById: string | null;
	createdAt: Date | string;
	text: string;
	attachments: CommentAttachment[];
};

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
	/** The execution message this public comment came from, used to answer the right Agent's Question. */
	sourceConversationId?: string | null;
	sourceMessageId?: number | null;
	/** The targeted Agent-to-Agent message record, when this public comment is one. */
	agentMessage?: AgentMessageMetadata | null;
	/** The recorded Question this public comment asked, when it is one. */
	questionId?: string;
	questionStatus?: IssueQuestion["status"];
	/** The explicit delivery record this public comment is, when it is one. */
	deliverable?: CommentDeliverable | null;
	createdAt: Date | string;
};

/** `GET /workspaces/:id/issues/:issueId/comments`: the Issue's shared Conversation, each execution summary and comments. */
export type CommentPage = {
	conversationId: string | null;
	executions: IssueExecutionSummary[];
	questions?: IssueQuestion[];
	deliverables?: IssueDeliverable[];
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

/** One execution's state, for a status line. */
export function commentStatus(
	page: Pick<IssueExecutionSummary, "status" | "awaitingReply">,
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
 * Each Agent Question's state in a multi-executor feed: keyed by its own execution conversation (or Agent), so one
 * Agent's newer Question or awaiting state never answers another's. Recorded Questions use their own status.
 */
export function questionStates(
	comments: Comment[],
	executions: IssueExecutionSummary[],
	questions?: IssueQuestion[],
): Map<number, "waiting" | "answered" | "withdrawn"> {
	const recorded = new Map<string, IssueQuestion>();
	for (const question of questions ?? []) {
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

/** The execution source a public comment came from, for locating its Question by id. */
export function questionSource(comment: Comment): {
	conversationId: string | null;
	messageId: number | null;
} {
	return {
		conversationId: comment.sourceConversationId ?? null,
		messageId: comment.sourceMessageId ?? null,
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

/** What a public comment is, so final deliveries, questions, directed messages and replies read distinctly. */
export type CommentKind =
	| "delivery"
	| "question"
	| "agent_message"
	| "agent_reply"
	| "comment";

export function commentKind(comment: Comment): CommentKind {
	if (comment.deliverable) return "delivery";
	if (comment.agentMessage) return "agent_message";
	if (comment.authorKind === "agent" && commentActivity(comment).question)
		return "question";
	if (comment.authorKind === "agent") return "agent_reply";
	return "comment";
}

/** The Actors a comment's text names, for the composer's mention list. */
export const mentionTargets = (text: string, members: WorkspaceMember[]) =>
	parseMentions(text, members);

/** The mention an answer to a Question carries, so posting it wakes that Agent's execution. */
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
