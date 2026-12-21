import { describe, expect, it } from "vitest";
import {
	type Comment,
	commentActivity,
	commentKind,
	commentStatus,
	groupComments,
	latestQuestionId,
	mentionTargets,
	questionAnswer,
	questionAnswerMentions,
	questionSource,
	questionState,
	questionStates,
	replyTarget,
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

describe("commentStatus", () => {
	it("reports the Agent working, waiting, or idle", () => {
		expect(commentStatus({ status: "running", awaitingReply: false })).toBe(
			"working",
		);
		expect(commentStatus({ status: "idle", awaitingReply: true })).toBe(
			"waiting",
		);
		expect(commentStatus({ status: "idle", awaitingReply: false })).toBe(
			"idle",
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

describe("questionState", () => {
	const asked = (id: number, question: string): Comment => ({
		...comment(id),
		authorKind: "agent",
		authorId: "plain",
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

	it("waits only for the latest Question while the Agent awaits a reply", () => {
		const older = asked(1, "Older?");
		const latest = asked(3, "Latest?");
		const plain = comment(4);
		expect(latestQuestionId([plain, latest, comment(2), older])).toBe(3);
		expect(latestQuestionId([comment(1)])).toBeNull();
		expect(questionState(latest, 3, true)).toBe("waiting");
		expect(questionState(latest, 3, false)).toBe("answered");
		expect(questionState(older, 3, true)).toBe("answered");
		expect(questionState(plain, 3, true)).toBeNull();
		expect(questionState(comment(5), 5, true)).toBeNull();
	});
});

describe("questionAnswerMentions", () => {
	it("mentions the Issue's Agent so answering its Question wakes it", () => {
		expect(questionAnswerMentions("plain")).toEqual([
			{ actorKind: "agent", actorId: "plain" },
		]);
	});

	it("carries no mention when the Issue has no Agent", () => {
		expect(questionAnswerMentions(null)).toEqual([]);
		expect(questionAnswerMentions(undefined)).toEqual([]);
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
		const states = questionStates([a, b], executions);
		expect(states.get(1)).toBe("waiting");
		expect(states.get(2)).toBe("waiting");
		expect(questionSource(b)).toEqual({
			conversationId: "conv-b",
			messageId: 42,
		});
		// only the latest question of one execution answers older ones
		const newerA = asked(3, "plain", "conv-a", 43, "A again?");
		const next = questionStates([a, b, newerA], executions);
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

	it("classifies deliveries, questions, directed Agent messages and replies distinctly", () => {
		const base = comment(1);
		const delivery: Comment = {
			...base,
			authorKind: "agent",
			authorId: "plain",
			deliverable: { id: "d", deliveryKey: "k" },
		};
		const directed: Comment = {
			...base,
			authorKind: "agent",
			authorId: "plain",
			agentMessage: {
				id: "m",
				kind: "ask",
				fromAgentId: "plain",
				toAgentId: "other",
				requestId: "m",
				status: "delivered",
			},
		};
		const question = {
			...base,
			authorKind: "agent" as const,
			authorId: "plain",
			message: {
				role: "assistant",
				content: [
					{
						type: "toolCall",
						name: "ask_user",
						arguments: { question: "Which?" },
					},
				],
			},
		};
		const reply: Comment = {
			...base,
			authorKind: "agent",
			authorId: "plain",
			message: { role: "assistant", content: "Done" },
		};
		expect(commentKind(delivery)).toBe("delivery");
		expect(commentKind(directed)).toBe("agent_message");
		expect(commentKind(question)).toBe("question");
		expect(commentKind(reply)).toBe("agent_reply");
		expect(commentKind(base)).toBe("comment");
	});
});
