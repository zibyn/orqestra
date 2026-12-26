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

/** One User's open draft for one Issue in this page session, isolated by User, Workspace and Issue. */
export type DraftOwner = {
	userId: string;
	workspaceId: string;
	issueId: string;
};

export type CommentDraftContent = {
	text: string;
	replyToId?: number;
	files?: File[];
};

export type CommentDraftState = {
	text: string;
	replyToId?: number;
	files: File[];
	/** The stable submission id of the exact draft content, reused when retrying a failed send. */
	submission?: { key: string; id: string };
	/** The last failure for this exact content, ignored when it arrives after the draft changed. */
	error?: string;
};

type StoredDraft = { owner: DraftOwner; state: CommentDraftState };
type StoredScroll = { owner: DraftOwner; top: number };

// In-memory only: drafts survive switching Issues in this page session, never a reload or another device.
const commentDrafts = new Map<string, StoredDraft>();
const readingPositions = new Map<string, StoredScroll>();
const draftListeners = new Set<() => void>();
let draftVersion = 0;

function emitDraftChange() {
	draftVersion += 1;
	for (const listener of draftListeners) listener();
}

/** Subscribes to draft changes, so a mounted composer can adopt a late result for its Issue. */
export function subscribeCommentDrafts(listener: () => void): () => void {
	draftListeners.add(listener);
	return () => {
		draftListeners.delete(listener);
	};
}

/** The current draft store version, compared by a component against its own last write. */
export function commentDraftsVersion(): number {
	return draftVersion;
}

const draftKey = (owner: DraftOwner) =>
	JSON.stringify([owner.userId, owner.workspaceId, owner.issueId]);

/** The submission key for a draft's exact content, so retry reuses one id and edits get a new one. */
export function commentSubmissionKey(
	draft: Pick<CommentDraftContent, "text" | "replyToId" | "files">,
): string {
	return JSON.stringify({
		text: draft.text,
		replyToId: draft.replyToId ?? null,
		files: (draft.files ?? []).map((file) => [
			file.name,
			file.size,
			file.lastModified,
		]),
	});
}

/** The draft for one Issue, or undefined when nothing is being edited. */
export function readCommentDraft(
	owner: DraftOwner,
): CommentDraftState | undefined {
	const stored = commentDrafts.get(draftKey(owner));
	if (!stored) return undefined;
	return {
		...stored.state,
		files: [...stored.state.files],
		...(stored.state.submission
			? { submission: { ...stored.state.submission } }
			: {}),
	};
}

/** Saves the draft for one Issue, dropping an obsolete submission id and error when its content changes. */
export function saveCommentDraft(
	owner: DraftOwner,
	content: CommentDraftContent,
): void {
	const key = draftKey(owner);
	const files = [...(content.files ?? [])];
	if (!content.text && content.replyToId === undefined && files.length === 0) {
		if (commentDrafts.delete(key)) emitDraftChange();
		return;
	}
	const next: CommentDraftContent = {
		text: content.text,
		...(content.replyToId !== undefined
			? { replyToId: content.replyToId }
			: {}),
		files,
	};
	const nextKey = commentSubmissionKey(next);
	const previous = commentDrafts.get(key)?.state;
	const sameContent =
		previous !== undefined && commentSubmissionKey(previous) === nextKey;
	commentDrafts.set(key, {
		owner,
		state: {
			...next,
			files,
			...(sameContent && previous.submission
				? { submission: { ...previous.submission } }
				: {}),
			...(sameContent && previous.error ? { error: previous.error } : {}),
		},
	});
	emitDraftChange();
}

/**
 * Returns the submission id for the draft's current content, creating one when the content is new. Retrying the
 * same content reuses the id and every intentional change gets a fresh one.
 */
export function ensureCommentSubmission(
	owner: DraftOwner,
): { key: string; id: string } | undefined {
	const stored = commentDrafts.get(draftKey(owner));
	if (!stored) return undefined;
	const key = commentSubmissionKey(stored.state);
	if (stored.state.submission?.key === key)
		return { ...stored.state.submission };
	const submission = { key, id: crypto.randomUUID() };
	stored.state.submission = submission;
	emitDraftChange();
	return { ...submission };
}

/**
 * Records a failed send for the draft content it belongs to; a late failure for an older content is ignored.
 */
export function setCommentError(
	owner: DraftOwner,
	key: string,
	error: string,
): void {
	const stored = commentDrafts.get(draftKey(owner));
	if (!stored || commentSubmissionKey(stored.state) !== key) return;
	stored.state.error = error;
	emitDraftChange();
}

/**
 * Applies a successful send. When the draft still holds exactly the sent content it is cleared; a newer edit or
 * another Issue's draft is left untouched. Returns whether the draft was cleared.
 */
export function completeCommentSubmission(
	owner: DraftOwner,
	key: string,
): boolean {
	const storeKey = draftKey(owner);
	const stored = commentDrafts.get(storeKey);
	if (!stored) return false;
	if (commentSubmissionKey(stored.state) === key) {
		commentDrafts.delete(storeKey);
		emitDraftChange();
		return true;
	}
	if (stored.state.submission?.key === key) {
		delete stored.state.submission;
		delete stored.state.error;
		emitDraftChange();
	}
	return false;
}

/** Remembers how far down an Issue's discussion the reader was, for switching back in this page session. */
export function saveReadingPosition(owner: DraftOwner, top: number): void {
	readingPositions.set(draftKey(owner), {
		owner,
		top: Math.max(0, top),
	});
}

/** The saved reading position of one Issue, or 0. */
export function readReadingPosition(owner: DraftOwner): number {
	return readingPositions.get(draftKey(owner))?.top ?? 0;
}

/** Drops one deleted or no-longer-readable Issue's draft and reading position. */
export function clearIssueSessions(owner: DraftOwner): void {
	const key = draftKey(owner);
	if (commentDrafts.delete(key)) emitDraftChange();
	readingPositions.delete(key);
}

/** Drops every draft and reading position a User holds in one Workspace after losing access to it. */
export function clearWorkspaceSessions(
	userId: string,
	workspaceId: string,
): void {
	let changed = false;
	for (const [key, entry] of commentDrafts)
		if (
			entry.owner.userId === userId &&
			entry.owner.workspaceId === workspaceId
		) {
			commentDrafts.delete(key);
			changed = true;
		}
	if (changed) emitDraftChange();
	for (const [key, entry] of readingPositions)
		if (
			entry.owner.userId === userId &&
			entry.owner.workspaceId === workspaceId
		)
			readingPositions.delete(key);
}

/** Drops every cached draft and reading position belonging to another User after the signed-in User changes. */
export function dropOtherUserDrafts(userId: string): void {
	let changed = false;
	for (const [key, entry] of commentDrafts)
		if (entry.owner.userId !== userId) {
			commentDrafts.delete(key);
			changed = true;
		}
	if (changed) emitDraftChange();
	for (const [key, entry] of readingPositions)
		if (entry.owner.userId !== userId) readingPositions.delete(key);
}
