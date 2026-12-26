import { describe, expect, it } from "vitest";
import {
	type Comment,
	clearIssueSessions,
	clearWorkspaceSessions,
	commentActivity,
	commentCitation,
	commentSubmissionKey,
	completeCommentSubmission,
	deliverableEvidenceState,
	dropOtherUserDrafts,
	ensureCommentSubmission,
	groupComments,
	hasStoppableExecutions,
	mentionTargets,
	questionAnswer,
	questionStates,
	readCommentDraft,
	readReadingPosition,
	replyTarget,
	respondingAgents,
	saveCommentDraft,
	saveReadingPosition,
	setCommentError,
} from "./comments";

/** A comment with only what the grouping reads. */
const comment = (
	id: number,
	replyToId: number | null = null,
	text = `comment ${id}`,
): Comment => ({
	id,
	authorKind: "user",
	authorId: "ada",
	text,
	message: { role: "user", content: text },
	mentions: [],
	attachments: [],
	replyToId,
	sourceConversationId: null,
	sourceMessageId: null,
	createdAt: new Date(2026, 0, id),
});

describe("groupComments", () => {
	it("keeps top-level comments newest-first and nests replies oldest-first", () => {
		// the api answers newest-first
		const threads = groupComments([
			comment(5, 2, "second reply"),
			comment(4, 2, "first reply"),
			comment(3),
			comment(2),
			comment(1),
		]);
		expect(threads.map((thread) => thread.comment.id)).toEqual([3, 2, 1]);
		expect(threads[1].replies.map((reply) => reply.id)).toEqual([4, 5]);
	});

	it("shows a reply whose parent is on another page as top-level", () => {
		const threads = groupComments([comment(9, 100), comment(8)]);
		expect(threads.map((thread) => thread.comment.id)).toEqual([9, 8]);
		expect(threads[0].replies).toEqual([]);
	});
});

describe("replyTarget", () => {
	it("answers a reply on its parent, keeping one level", () => {
		expect(replyTarget(comment(1))).toBe(1);
		expect(replyTarget(comment(2, 1))).toBe(1);
	});
});

describe("hasStoppableExecutions", () => {
	const execution = (
		status: "idle" | "running" | "failed",
		awaitingReply = false,
		stopped = false,
	) => ({ status, awaitingReply, stopped });

	it("offers Stop all only for running, waiting or failed executions", () => {
		expect(hasStoppableExecutions([])).toBe(false);
		expect(hasStoppableExecutions([execution("idle")])).toBe(false);
		expect(hasStoppableExecutions([execution("running")])).toBe(true);
		expect(hasStoppableExecutions([execution("failed")])).toBe(true);
		expect(hasStoppableExecutions([execution("idle", true)])).toBe(true);
		expect(hasStoppableExecutions([execution("running", false, true)])).toBe(
			false,
		);
	});
});

describe("commentActivity", () => {
	it("reads an ask_user Question and the other tool calls from an Agent comment", () => {
		const agent: Comment = {
			...comment(1),
			authorKind: "agent",
			authorId: "plain",
			message: {
				role: "assistant",
				content: [
					{ type: "text", text: "Let me look." },
					{ type: "toolCall", name: "search", arguments: { query: "pi" } },
					{
						type: "toolCall",
						name: "ask_user",
						arguments: {
							question: "Which one?",
							suggestions: ["First", "Second"],
						},
					},
				],
			},
		};
		expect(commentActivity(agent)).toEqual({
			tools: ["search"],
			question: { question: "Which one?", suggestions: ["First", "Second"] },
		});
	});

	it("collects the tool names without a Question when the Agent did not ask one", () => {
		const agent: Comment = {
			...comment(2),
			authorKind: "agent",
			message: {
				role: "assistant",
				content: [
					{ type: "toolCall", name: "search", arguments: {} },
					{ type: "toolCall", name: "read_file", arguments: {} },
				],
			},
		};
		expect(commentActivity(agent)).toEqual({ tools: ["search", "read_file"] });
	});

	it("produces no activity for a User comment", () => {
		expect(commentActivity(comment(3))).toEqual({ tools: [] });
	});
});

describe("mentionTargets", () => {
	it("finds the Members a comment names", () => {
		const members = [
			{
				actorKind: "user" as const,
				actorId: "ada",
				role: "editor" as const,
				sponsorUserId: null,
				name: "Ada",
				email: "ada@x.io",
				description: null,
			},
			{
				actorKind: "agent" as const,
				actorId: "plain",
				role: "editor" as const,
				sponsorUserId: "ada",
				name: "Plain",
				email: null,
				description: null,
			},
		];
		expect(mentionTargets("hi @Ada and @Plain", members)).toEqual([
			{ actorKind: "user", actorId: "ada" },
			{ actorKind: "agent", actorId: "plain" },
		]);
		expect(respondingAgents("hi @Ada and @Plain", members)).toEqual([
			{
				member: members[1],
				name: "Plain",
				sponsor: "Ada",
			},
		]);
		expect(respondingAgents("code `@Plain`", members)).toEqual([]);
	});
});

describe("per-issue comment drafts", () => {
	const file = (name: string) =>
		({ name, size: 3, lastModified: 1 }) as unknown as File;
	const owner = (userId: string, workspaceId: string, issueId: string) => ({
		userId,
		workspaceId,
		issueId,
	});
	const ada24 = owner("ada", "ws-1", "ws-1:24");
	const ada23 = owner("ada", "ws-1", "ws-1:23");
	const adaOther = owner("ada", "ws-2", "ws-2:1");
	const bob24 = owner("bob", "ws-1", "ws-1:24");

	it("keeps text, reply target, attachment selection and reading position per user, workspace and issue", () => {
		const csv = file("export.csv");
		saveCommentDraft(ada24, {
			text: "check 8 rows",
			replyToId: 7,
			files: [csv],
		});
		saveCommentDraft(ada23, { text: "stop the export" });
		saveReadingPosition(ada24, 320);
		expect(readCommentDraft(ada24)).toMatchObject({
			text: "check 8 rows",
			replyToId: 7,
			files: [csv],
		});
		expect(readCommentDraft(ada23)).toMatchObject({
			text: "stop the export",
			files: [],
		});
		expect(readCommentDraft(bob24)).toBeUndefined();
		expect(readReadingPosition(ada24)).toBe(320);
		expect(readReadingPosition(ada23)).toBe(0);

		// switching issues never carries the attachment to the other Issue
		saveCommentDraft(ada23, { text: "now without files", replyToId: 9 });
		expect(readCommentDraft(ada23)).toMatchObject({
			text: "now without files",
			replyToId: 9,
			files: [],
		});
		expect(readCommentDraft(ada24)?.files).toEqual([csv]);

		clearIssueSessions(ada24);
		expect(readCommentDraft(ada24)).toBeUndefined();
		expect(readReadingPosition(ada24)).toBe(0);
		expect(readCommentDraft(ada23)?.text).toBe("now without files");
	});

	it("drops drafts on user change, Workspace revocation and deletion", () => {
		saveCommentDraft(ada24, { text: "ada 1" });
		saveCommentDraft(adaOther, { text: "ada 2" });
		saveCommentDraft(bob24, { text: "bob 1" });
		saveReadingPosition(ada24, 100);
		saveReadingPosition(bob24, 200);

		dropOtherUserDrafts("bob");
		expect(readCommentDraft(ada24)).toBeUndefined();
		expect(readCommentDraft(adaOther)).toBeUndefined();
		expect(readReadingPosition(ada24)).toBe(0);
		expect(readCommentDraft(bob24)?.text).toBe("bob 1");
		expect(readReadingPosition(bob24)).toBe(200);

		saveCommentDraft(ada24, { text: "ada 1 again" });
		saveCommentDraft(adaOther, { text: "ada 2 again" });
		clearWorkspaceSessions("ada", "ws-1");
		expect(readCommentDraft(ada24)).toBeUndefined();
		expect(readCommentDraft(adaOther)?.text).toBe("ada 2 again");
		expect(readCommentDraft(bob24)?.text).toBe("bob 1");
	});

	it("keeps one submission id per draft for retry, and ignores late errors or completions from an older request", () => {
		saveCommentDraft(ada24, { text: "first", replyToId: 2 });
		const firstKey = commentSubmissionKey({ text: "first", replyToId: 2 });
		const first = ensureCommentSubmission(ada24);
		expect(first?.key).toBe(firstKey);
		expect(ensureCommentSubmission(ada24)?.id).toBe(first?.id);
		setCommentError(ada24, firstKey, "network failed");
		expect(readCommentDraft(ada24)?.error).toBe("network failed");

		// the reader edits before switching: the old request's error must not follow the new draft
		saveCommentDraft(ada24, { text: "edited", replyToId: 2 });
		setCommentError(ada24, firstKey, "old failure");
		expect(readCommentDraft(ada24)?.error).toBeUndefined();
		const editedKey = commentSubmissionKey({ text: "edited", replyToId: 2 });
		expect(editedKey).not.toBe(firstKey);
		const second = ensureCommentSubmission(ada24);
		expect(second?.key).toBe(editedKey);
		expect(second?.id).not.toBe(first?.id);
		// a late response for the old submission leaves the edited draft alone
		expect(completeCommentSubmission(ada24, firstKey)).toBe(false);
		expect(readCommentDraft(ada24)?.text).toBe("edited");

		// switching to #23 and completing #24 must only clear #24
		saveCommentDraft(ada23, {
			text: "keep me",
			replyToId: 3,
			files: [file("a.csv")],
		});
		expect(completeCommentSubmission(ada24, editedKey)).toBe(true);
		expect(readCommentDraft(ada24)).toBeUndefined();
		expect(readCommentDraft(ada23)).toMatchObject({
			text: "keep me",
			replyToId: 3,
		});
	});

	it("gives a fresh submission id when the same text is sent again intentionally", () => {
		saveCommentDraft(ada24, { text: "again" });
		const first = ensureCommentSubmission(ada24);
		const key = first?.key ?? "";
		expect(completeCommentSubmission(ada24, key)).toBe(true);
		saveCommentDraft(ada24, { text: "again" });
		const second = ensureCommentSubmission(ada24);
		expect(second?.id).not.toBe(first?.id);
	});
});

describe("multi-executor question targeting", () => {
	const asked = (
		id: number,
		agent: string,
		conversation: string,
		sourceMessageId: number,
		question: string,
	): Comment => ({
		...comment(id),
		authorKind: "agent",
		authorId: agent,
		sourceConversationId: conversation,
		sourceMessageId,
		message: {
			role: "assistant",
			content: [
				{
					type: "toolCall",
					name: "ask_user",
					arguments: { question },
				},
			],
		},
	});

	it("maps each Agent's Question by its execution conversation and source message id", () => {
		const a = asked(1, "plain", "conv-a", 41, "A?");
		const b = asked(2, "other", "conv-b", 42, "B?");
		const executions = [
			{
				agentId: "plain",
				conversationId: "conv-a",
				status: "idle" as const,
				awaitingReply: true,
				question: { question: "A?", suggestions: [] },
				failure: null,
			},
			{
				agentId: "other",
				conversationId: "conv-b",
				status: "idle" as const,
				awaitingReply: true,
				question: { question: "B?", suggestions: [] },
				failure: null,
			},
		];
		const states = questionStates([a, b], executions, []);
		expect(states.get(1)).toBe("waiting");
		expect(states.get(2)).toBe("waiting");
		// only the latest question of one execution answers older ones
		const newerA = asked(3, "plain", "conv-a", 43, "A again?");
		const next = questionStates([a, b, newerA], executions, []);
		expect(next.get(1)).toBe("answered");
		expect(next.get(3)).toBe("waiting");
		expect(next.get(2)).toBe("waiting");
	});

	it("answers one Agent's Question by its comment id and author, never the other", () => {
		const a = asked(1, "plain", "conv-a", 41, "A?");
		const b = asked(2, "other", "conv-b", 42, "B?");
		expect(questionAnswer(b)).toEqual({
			replyToId: 2,
			mentions: [{ actorKind: "agent", actorId: "other" }],
		});
		expect(questionAnswer(a)).toEqual({
			replyToId: 1,
			mentions: [{ actorKind: "agent", actorId: "plain" }],
		});
	});

	it("uses each recorded Question's own state when the server returns question records", () => {
		const a = asked(1, "plain", "conv-a", 41, "A?");
		const b = asked(2, "other", "conv-b", 42, "B?");
		const questions = [
			{
				id: "qa",
				issueId: "i",
				agentId: "plain",
				conversationId: "conv-a",
				sourceMessageId: 41,
				publicMessageId: 1,
				question: "A?",
				suggestions: [],
				status: "pending" as const,
				answerCommentId: null,
				answeredAt: null,
				withdrawnAt: null,
				createdAt: new Date(),
			},
			{
				id: "qb",
				issueId: "i",
				agentId: "other",
				conversationId: "conv-b",
				sourceMessageId: 42,
				publicMessageId: 2,
				question: "B?",
				suggestions: [],
				status: "answered" as const,
				answerCommentId: 9,
				answeredAt: new Date(),
				withdrawnAt: null,
				createdAt: new Date(),
			},
		];
		const states = questionStates([a, b], [], questions);
		expect(states.get(1)).toBe("waiting");
		expect(states.get(2)).toBe("answered");
	});
});

describe("commentCitation", () => {
	it("uses the edited conclusion while keeping the author and original comment link", () => {
		expect(
			commentCitation({
				comment: comment(7),
				authorName: "Ada",
				workspaceId: "w1",
				issueId: "i1",
				text: "Decision: only fix future exports",
			}),
		).toBe(
			"> Decision: only fix future exports\n>\n> — Ada · [comment #7](/workspaces/w1/issues/i1#issue-comment-7)",
		);
	});
});

describe("deliverableEvidenceState", () => {
	const reviewed = new Date();
	it("marks missing or old evidence as unknown or older rather than current", () => {
		expect(
			deliverableEvidenceState(
				{ basisBodyVersion: null, reviewedBodyVersion: null, reviewedAt: null },
				3,
			),
		).toEqual({ basis: "unknown", review: "none" });
		expect(
			deliverableEvidenceState(
				{ basisBodyVersion: 3, reviewedBodyVersion: 3, reviewedAt: reviewed },
				3,
			),
		).toEqual({ basis: "current", review: "current" });
		expect(
			deliverableEvidenceState(
				{ basisBodyVersion: 1, reviewedBodyVersion: 1, reviewedAt: reviewed },
				3,
			),
		).toEqual({ basis: "older", review: "older" });
		expect(
			deliverableEvidenceState(
				{
					basisBodyVersion: 3,
					reviewedBodyVersion: null,
					reviewedAt: reviewed,
				},
				3,
			),
		).toEqual({ basis: "current", review: "unknown" });
	});
});
