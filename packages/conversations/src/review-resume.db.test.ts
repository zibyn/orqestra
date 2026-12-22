import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import type { AgentDefinition } from "@orqestra/agents";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { RunHandle, Snapshots } from "./index.ts";

// Needs a migrated, throwaway Postgres: TEST_DATABASE_URL is wiped before every test
const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;
const { db } = await import("@orqestra/db");
const schema = await import("@orqestra/db/schema");
const { sql } = await import("drizzle-orm");
const { createConversations, DEFAULT_LIMITS } = await import("./index.ts");
const { noMcpServerDeletes } = await import("./testing.ts");
const { memoryStore } = await import("@orqestra/db/store");
const {
	addAgentMember,
	addUserMember,
	createIssue,
	createWorkspace,
	listAttention,
	markAttentionRead,
} = await import("@orqestra/workspaces");

const faux = fauxProvider({ provider: "faux", models: [{ id: "faux-1" }] });
const agent = (id: string): AgentDefinition => ({
	id,
	name: id,
	description: "test Agent",
	instructions: "",
	default: false,
	pickable: true,
	tools: [],
	skills: [],
});
const config = {
	agents: [agent("plain"), agent("other")],
	models: faux.models,
	defaultAgent: agent("plain"),
	skills: {},
	tools: {},
	mcpServers: {},
	limits: { ...DEFAULT_LIMITS },
} as unknown as Snapshots;
const storage = memoryStore();
const conversations = createConversations({
	capabilities: {
		...noMcpServerDeletes,
		current: async () => config,
		skillFiles: async () => [],
	},
	store: storage.store,
});

const addUser = (id: string, email: string) =>
	db
		.insert(schema.user)
		.values({ id, name: id, email, lastActiveAt: new Date() });

async function workspace() {
	await addUser("owner", "owner@x.io");
	await addUser("ada", "ada@x.io");
	await addUser("viewer", "viewer@x.io");
	const workspaceId = await createWorkspace("owner", { name: "Paper" });
	await addUserMember("owner", workspaceId, {
		email: "ada@x.io",
		role: "editor",
	});
	await addUserMember("owner", workspaceId, {
		email: "viewer@x.io",
		role: "viewer",
	});
	for (const id of ["plain", "other"]) {
		await addAgentMember("owner", workspaceId, {
			agentId: id,
			role: "editor",
		});
	}
	return workspaceId;
}

const contentOf = (run: RunHandle) => {
	const message = run.transcript.messages.at(-1)?.message;
	const content = (message as { content?: unknown } | undefined)?.content;
	return typeof content === "string" ? content : JSON.stringify(content ?? "");
};

async function waitFor<T>(read: () => Promise<T>, ok: (v: T) => boolean) {
	for (let i = 0; i < 200; i++) {
		const value = await read();
		if (ok(value)) return value;
		await new Promise((resolve) => setTimeout(resolve, 25));
	}
	throw new Error("timed out");
}

describe.skipIf(!url)("Issue review and resume (Postgres)", () => {
	let stopWorker: (() => Promise<void>) | undefined;

	beforeEach(async () => {
		await db.execute(
			sql`truncate workspace, conversation, usage, limits, "user" cascade`,
		);
	});
	afterEach(async () => {
		await stopWorker?.();
		stopWorker = undefined;
	});

	it("gives each pending question its own Issue, Agent, Conversation and id and answers only the one asked", async () => {
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Two questions",
		});
		const answers: string[] = [];
		stopWorker = await conversations.serveRuns(async (run) => {
			const agentId = run.agentMember?.id ?? "";
			const text = contentOf(run);
			if (text.includes("Answer for other")) {
				answers.push(agentId);
				await run.save(fauxAssistantMessage("other got it"));
				await run.finish();
				return;
			}
			await run.save(
				fauxAssistantMessage(
					[
						{
							type: "toolCall",
							id: `ask-${agentId}`,
							name: "ask_user",
							arguments: {
								question: `Question from ${agentId}?`,
								suggestions: ["Yes", "No"],
							},
						},
					],
					{ stopReason: "toolUse" },
				),
			);
			await run.finish(undefined, { question: true });
		});
		const handed = await conversations.handoff("user", "ada", workspaceId, {
			submissionId: "two-questions",
			issueId: issue.id,
			instruction: "Both ask a question",
			agentIds: ["plain", "other"],
		});
		const waiting = await waitFor(
			() =>
				conversations.listIssueComments(
					"user",
					"viewer",
					workspaceId,
					issue.id,
				),
			(page) =>
				page.executions.length === 2 &&
				page.executions.every((e) => e.awaitingReply) &&
				page.questions?.length === 2 &&
				page.questions.every((q) => q.status === "pending") &&
				page.comments.filter((c) => c.authorKind === "agent").length === 2,
		);
		const plainExecution = handed.executions.find(
			(e) => e.agentId === "plain",
		)?.conversationId;
		const otherExecution = handed.executions.find(
			(e) => e.agentId === "other",
		)?.conversationId;
		expect(
			waiting.questions.map((q) => ({
				issueId: q.issueId,
				agentId: q.agentId,
				conversationId: q.conversationId,
				status: q.status,
			})),
		).toEqual(
			expect.arrayContaining([
				{
					issueId: issue.id,
					agentId: "plain",
					conversationId: plainExecution,
					status: "pending",
				},
				{
					issueId: issue.id,
					agentId: "other",
					conversationId: otherExecution,
					status: "pending",
				},
			]),
		);
		for (const q of waiting.questions) {
			expect(q.id).toEqual(expect.any(String));
			expect(q.sourceMessageId).toEqual(expect.any(Number));
			expect(q.publicMessageId).toEqual(expect.any(Number));
			expect(q.question).toBe(`Question from ${q.agentId}?`);
			expect(q.suggestions).toEqual(["Yes", "No"]);
		}
		const otherQuestion = waiting.questions.find((q) => q.agentId === "other");
		if (!otherQuestion)
			throw new Error("the other Agent's question is missing");

		const answer = await conversations.answerIssueQuestion(
			"owner",
			workspaceId,
			issue.id,
			otherQuestion.id,
			{ text: "Answer for other" },
		);
		const after = await waitFor(
			() =>
				conversations.listIssueComments(
					"user",
					"viewer",
					workspaceId,
					issue.id,
				),
			(page) => page.comments.some((c) => c.text === "other got it"),
		);
		expect(answers).toEqual(["other"]);
		const plainAfter = after.executions.find((e) => e.agentId === "plain");
		const otherAfter = after.executions.find((e) => e.agentId === "other");
		expect(plainAfter?.awaitingReply).toBe(true);
		expect(otherAfter?.awaitingReply).toBe(false);
		const plainQuestion = after.questions.find((q) => q.agentId === "plain");
		const otherAfterQuestion = after.questions.find(
			(q) => q.agentId === "other",
		);
		expect(plainQuestion?.status).toBe("pending");
		expect(otherAfterQuestion?.status).toBe("answered");
		expect(otherAfterQuestion?.answerCommentId).toBe(answer.id);
		expect(after.comments.find((c) => c.id === answer.id)?.replyToId).toBe(
			otherQuestion.publicMessageId,
		);
	}, 20_000);

	async function askOne(
		workspaceId: string,
		issueTitle: string,
		seen: string[],
		answers: { text: string; reply: string }[] = [],
	) {
		const issue = await createIssue("user", "owner", workspaceId, {
			title: issueTitle,
		});
		await stopWorker?.();
		stopWorker = await conversations.serveRuns(async (run) => {
			const text = contentOf(run);
			seen.push(text);
			const answer = answers.find((item) => text.includes(item.text));
			if (answer) {
				await run.save(fauxAssistantMessage(answer.reply));
				await run.finish();
				return;
			}
			const agentId = run.agentMember?.id ?? "";
			await run.save(
				fauxAssistantMessage(
					[
						{
							type: "toolCall",
							id: `ask-${agentId}-${seen.length}`,
							name: "ask_user",
							arguments: {
								question: `${issueTitle}?`,
								suggestions: ["A", "B"],
							},
						},
					],
					{ stopReason: "toolUse" },
				),
			);
			await run.finish(undefined, { question: true });
		});
		const handed = await conversations.handoff("user", "owner", workspaceId, {
			submissionId: `handoff-${issueTitle}`,
			issueId: issue.id,
			instruction: "Ask me",
			agentIds: ["plain"],
		});
		const executionId = handed.executions[0].conversationId;
		const page = await waitFor(
			() =>
				conversations.listIssueComments("user", "owner", workspaceId, issue.id),
			(p) => p.questions?.some((q) => q.status === "pending") ?? false,
		);
		const question = page.questions.find((q) => q.status === "pending");
		if (!question) throw new Error("no pending question");
		return { issue, executionId, question };
	}

	it("refuses mismatched, stale, withdrawn and duplicate answers", async () => {
		const workspaceId = await workspace();
		const seen: string[] = [];
		const answers = [{ text: "First answer", reply: "first reply" }];
		const first = await askOne(workspaceId, "First", seen, answers);

		// mismatched Agent or Conversation is refused without moving the execution
		await expect(
			conversations.answerIssueQuestion(
				"owner",
				workspaceId,
				first.issue.id,
				first.question.id,
				{ text: "First answer", agentId: "other" },
			),
		).rejects.toMatchObject({ code: "question_mismatch" });
		await expect(
			conversations.answerIssueQuestion(
				"owner",
				workspaceId,
				first.issue.id,
				first.question.id,
				{ text: "First answer", conversationId: `${first.executionId}x` },
			),
		).rejects.toMatchObject({ code: "question_mismatch" });
		// an ordinary mention while waiting keeps the Question pending and wakes nothing
		const runsBefore = seen.length;
		await conversations.sendIssueComment(
			"user",
			"owner",
			workspaceId,
			first.issue.id,
			{
				text: "just a note @plain",
				mentions: [{ actorKind: "agent", actorId: "plain" }],
			},
		);
		await new Promise((resolve) => setTimeout(resolve, 100));
		expect(seen.length).toBe(runsBefore);
		let page = await conversations.listIssueComments(
			"user",
			"owner",
			workspaceId,
			first.issue.id,
		);
		expect(page.executions[0].awaitingReply).toBe(true);
		expect(page.questions.find((q) => q.id === first.question.id)?.status).toBe(
			"pending",
		);

		// a new handoff that moves the execution on makes the old Question stale
		await stopWorker?.();
		stopWorker = undefined;
		await conversations.handoff("user", "owner", workspaceId, {
			submissionId: "moving-on",
			issueId: first.issue.id,
			instruction: "moving on",
			agentIds: ["plain"],
		});
		await expect(
			conversations.answerIssueQuestion(
				"owner",
				workspaceId,
				first.issue.id,
				first.question.id,
				{ text: "First answer" },
			),
		).rejects.toMatchObject({ code: "question_stale" });
		await conversations.stopIssueExecution(
			"owner",
			workspaceId,
			first.issue.id,
			first.executionId,
		);

		// stopping a waiting execution withdraws its Question
		const second = await askOne(workspaceId, "Second", seen);
		await conversations.stopIssueExecution(
			"owner",
			workspaceId,
			second.issue.id,
			second.executionId,
		);
		await expect(
			conversations.answerIssueQuestion(
				"owner",
				workspaceId,
				second.issue.id,
				second.question.id,
				{ text: "Second answer" },
			),
		).rejects.toMatchObject({ code: "question_withdrawn" });

		// a valid answer succeeds once; replaying it is refused
		const third = await askOne(workspaceId, "Third", seen, [
			{ text: "Third answer", reply: "third reply" },
		]);
		const accepted = await conversations.answerIssueQuestion(
			"owner",
			workspaceId,
			third.issue.id,
			third.question.id,
			{ text: "Third answer" },
		);
		expect(accepted.id).toEqual(expect.any(Number));
		await waitFor(
			() =>
				conversations.listIssueComments(
					"user",
					"owner",
					workspaceId,
					third.issue.id,
				),
			(p) => p.comments.some((c) => c.text === "third reply"),
		);
		await expect(
			conversations.answerIssueQuestion(
				"owner",
				workspaceId,
				third.issue.id,
				third.question.id,
				{ text: "Third answer" },
			),
		).rejects.toMatchObject({ code: "question_answered" });
		page = await conversations.listIssueComments(
			"user",
			"owner",
			workspaceId,
			third.issue.id,
		);
		expect(page.comments.filter((c) => c.text === "Third answer")).toHaveLength(
			1,
		);
	}, 30_000);

	const stream = (...chunks: string[]) =>
		new ReadableStream<Uint8Array>({
			start(c) {
				for (const chunk of chunks) c.enqueue(new TextEncoder().encode(chunk));
				c.close();
			},
		});

	it("publishes an explicit delivery once, with its Attachments and Links, reviews it without moving the Issue, and notifies recipients", async () => {
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Deliver the report",
		});
		await db.insert(schema.user).values({
			id: "bob",
			name: "Bob",
			email: "bob@x.io",
			lastActiveAt: new Date(),
		});
		await addUserMember("owner", workspaceId, {
			email: "bob@x.io",
			role: "editor",
		});
		await conversations.sendIssueComment(
			"user",
			"owner",
			workspaceId,
			issue.id,
			{
				text: "start",
			},
		);
		let runs = 0;
		stopWorker = await conversations.serveRuns(async (run) => {
			runs++;
			const attached = await run.attach("report.txt", stream("hello"));
			await run.save({
				role: "toolResult",
				toolCallId: "call-attach",
				toolName: "attach",
				content: [{ type: "text", text: "Attached report.txt" }],
				details: {
					attachment: {
						path: `/workspace/uploads/${run.conversationId}/report.txt`,
						...attached,
					},
				},
				isError: false,
				timestamp: Date.now(),
			});
			const delivery = fauxAssistantMessage(
				[
					{
						type: "toolCall",
						id: "call-deliver",
						name: "issue_deliver",
						arguments: {
							text: "Here is the pricing report",
							links: [
								{
									url: "https://example.com/report",
									title: "Report",
								},
							],
						},
					},
				],
				{ stopReason: "toolUse" },
			);
			// the same delivery event arriving twice creates one public record
			await run.save(delivery);
			await run.save(delivery);
			await run.finish();
		});
		const handed = await conversations.handoff("user", "ada", workspaceId, {
			submissionId: "deliver-report",
			issueId: issue.id,
			instruction: "Prepare the report",
			agentIds: ["plain"],
		});
		const executionId = handed.executions[0].conversationId;
		await waitFor(
			() =>
				conversations.listIssueComments(
					"user",
					"viewer",
					workspaceId,
					issue.id,
				),
			(p) => (p.deliverables?.length ?? 0) > 0,
		);
		await new Promise((resolve) => setTimeout(resolve, 100));
		const after = await conversations.listIssueComments(
			"user",
			"viewer",
			workspaceId,
			issue.id,
		);
		expect(after.deliverables).toHaveLength(1);
		const delivery = after.deliverables[0];
		expect(delivery).toMatchObject({
			issueId: issue.id,
			agentId: "plain",
			conversationId: executionId,
			deliveryKey: "call-deliver",
			text: "Here is the pricing report",
			reviewedAt: null,
			reviewedById: null,
			attachments: [expect.objectContaining({ name: "report.txt" })],
			links: [
				expect.objectContaining({
					url: "https://example.com/report",
					title: "Report",
				}),
			],
		});
		expect(delivery.publicMessageId).toEqual(expect.any(Number));
		expect(delivery.id).toEqual(expect.any(String));
		const publicComment = after.comments.find(
			(c) => c.id === delivery.publicMessageId,
		);
		expect(publicComment).toMatchObject({
			authorKind: "agent",
			authorId: "plain",
			text: "Here is the pricing report",
			deliverable: { id: delivery.id, deliveryKey: "call-deliver" },
			attachments: [expect.objectContaining({ name: "report.txt" })],
		});
		// the Issue's links carry it too, and the Issue's Status is untouched
		const issueView = await (await import("@orqestra/workspaces")).getIssue(
			"user",
			"owner",
			workspaceId,
			issue.id,
		);
		expect(issueView.issue.status).toBe("open");
		expect(issueView.links.map((l) => l.url)).toContain(
			"https://example.com/report",
		);
		// the public Attachment opens to any Member, never to a non-Member or through the execution root
		expect(
			await conversations.openFile(
				"viewer",
				handed.commentConversationId,
				"report.txt",
			),
		).toMatchObject({ file: { name: "report.txt" } });
		expect(
			await conversations.openFile(
				"stranger",
				handed.commentConversationId,
				"report.txt",
			),
		).toEqual({ error: "not_found" });
		expect(
			await conversations.openFile("viewer", executionId, "report.txt"),
		).toEqual({ error: "not_found" });

		// a delivery Attention reaches the Sponsor and starter, not for Agent-to-Agent traffic
		const ownerInbox = await listAttention("owner", { reason: "delivery" });
		expect(ownerInbox.items).toHaveLength(1);
		expect(ownerInbox.items[0]).toMatchObject({
			reason: "delivery",
			subjectKind: "message",
			subjectId: String(delivery.publicMessageId),
			messageId: delivery.publicMessageId,
			issueId: issue.id,
			conversationId: executionId,
			actorKind: "agent",
			actorId: "plain",
		});
		expect((await listAttention("bob", { reason: "delivery" })).items).toEqual(
			[],
		);

		// reading the Attention and marking the delivery reviewed are independent
		await markAttentionRead("owner", ownerInbox.items[0].id);
		expect(
			(
				await conversations.listIssueComments(
					"user",
					"viewer",
					workspaceId,
					issue.id,
				)
			).deliverables[0].reviewedAt,
		).toBeNull();
		await expect(
			conversations.reviewIssueDeliverable(
				"viewer",
				workspaceId,
				issue.id,
				delivery.id,
			),
		).rejects.toMatchObject({ code: "forbidden" });
		const reviewed = await conversations.reviewIssueDeliverable(
			"owner",
			workspaceId,
			issue.id,
			delivery.id,
		);
		expect(reviewed).toMatchObject({
			id: delivery.id,
			reviewedById: "owner",
			reviewedAt: expect.any(Date),
		});
		const reviewedPage = await conversations.listIssueComments(
			"user",
			"viewer",
			workspaceId,
			issue.id,
		);
		expect(reviewedPage.deliverables[0].reviewedAt).toBeTruthy();
		await expect(
			(await import("@orqestra/workspaces"))
				.getIssue("user", "owner", workspaceId, issue.id)
				.then((view) => view.issue.status),
		).resolves.toBe("open");
		expect(
			(await listAttention("owner", { reason: "delivery", unread: true }))
				.items,
		).toEqual([]);
		expect(runs).toBe(1);
	}, 20_000);

	it("takes over one execution, preserves the other's delivery, withdraws its Question, and resumes after a human instruction", async () => {
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Take over",
		});
		const plainRuns: string[] = [];
		stopWorker = await conversations.serveRuns(async (run) => {
			const agentId = run.agentMember?.id ?? "";
			const text = contentOf(run);
			if (agentId === "other") {
				await run.save(
					fauxAssistantMessage(
						[
							{
								type: "toolCall",
								id: `deliver-${Math.random()}`,
								name: "issue_deliver",
								arguments: { text: "B delivered the draft" },
							},
						],
						{ stopReason: "toolUse" },
					),
				);
				await run.finish();
				return;
			}
			plainRuns.push(text);
			if (text.includes("Resume after edit")) {
				await run.save(fauxAssistantMessage("A resumed the work"));
				await run.finish();
				return;
			}
			await run.save(
				fauxAssistantMessage(
					[
						{
							type: "toolCall",
							id: "a-asks",
							name: "ask_user",
							arguments: {
								question: "A needs a decision?",
								suggestions: ["Yes"],
							},
						},
					],
					{ stopReason: "toolUse" },
				),
			);
			await run.finish(undefined, { question: true });
		});
		const handed = await conversations.handoff("user", "ada", workspaceId, {
			submissionId: "takeover-start",
			issueId: issue.id,
			instruction: "Start both",
			agentIds: ["plain", "other"],
		});
		const a = handed.executions.find((e) => e.agentId === "plain")
			?.conversationId as string;
		const b = handed.executions.find((e) => e.agentId === "other")
			?.conversationId as string;
		const waiting = await waitFor(
			() =>
				conversations.listIssueComments("user", "owner", workspaceId, issue.id),
			(p) =>
				(p.deliverables?.length ?? 0) === 1 &&
				p.questions.some((q) => q.status === "pending"),
		);
		const question = waiting.questions.find((q) => q.status === "pending");
		if (!question) throw new Error("question missing");

		// taking over A stops only A and withdraws its pending Question
		await conversations.stopIssueExecution("owner", workspaceId, issue.id, a);
		const taken = await conversations.listIssueComments(
			"user",
			"owner",
			workspaceId,
			issue.id,
		);
		expect(taken.executions.find((e) => e.agentId === "plain")?.stopped).toBe(
			true,
		);
		expect(taken.executions.find((e) => e.agentId === "other")?.stopped).toBe(
			false,
		);
		expect(taken.questions.find((q) => q.id === question.id)?.status).toBe(
			"withdrawn",
		);
		expect(taken.deliverables).toHaveLength(1);
		expect((await conversations.get("owner", a))?.status).not.toBe("running");

		// a late Agent message cannot revive the stopped execution
		await expect(
			conversations.sendIssueAgentMessage(b, {
				deliveryKey: "late-to-taken-over",
				kind: "ask",
				to: "plain",
				body: "late message",
			}),
		).rejects.toMatchObject({ code: "agent_unavailable" });
		await new Promise((resolve) => setTimeout(resolve, 100));
		expect(plainRuns).toHaveLength(1);

		// the person edits and hands a new instruction to the same Agent; its history and B's delivery stay
		await (await import("@orqestra/workspaces")).updateIssue(
			"user",
			"owner",
			workspaceId,
			issue.id,
			{
				body: "Updated context",
				bodyVersion: issue.bodyVersion,
			},
		);
		const resumed = await conversations.handoff("user", "owner", workspaceId, {
			submissionId: "takeover-resume",
			issueId: issue.id,
			instruction: "Resume after edit",
			agentIds: ["plain"],
		});
		expect(resumed.executions[0].conversationId).toBe(a);
		const after = await waitFor(
			() =>
				conversations.listIssueComments(
					"user",
					"viewer",
					workspaceId,
					issue.id,
				),
			(p) =>
				p.executions.find((e) => e.agentId === "plain")?.stopped === false &&
				p.comments.some((c) => c.text === "A resumed the work"),
		);
		expect(after.deliverables).toHaveLength(1);
		expect(after.questions.find((q) => q.id === question.id)?.status).toBe(
			"withdrawn",
		);
		expect(plainRuns).toHaveLength(2);
		expect(plainRuns[1]).toContain("Resume after edit");
		const view = await (await import("@orqestra/workspaces")).getIssue(
			"user",
			"owner",
			workspaceId,
			issue.id,
		);
		expect(view.issue.body).toBe("Updated context");
		expect(view.issue.status).toBe("open");
	}, 25_000);

	it("does not deliver just because a Run ended while its Subagent still runs", async () => {
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Busy root",
		});
		let releaseSub!: () => void;
		const gate = new Promise<void>((resolve) => {
			releaseSub = resolve;
		});
		let subStarted!: () => void;
		const subStartedP = new Promise<void>((resolve) => {
			subStarted = resolve;
		});
		stopWorker = await conversations.serveRuns(async (run) => {
			if (run.isSubagent) {
				subStarted();
				await gate;
				await run.finish();
				return;
			}
			await run.subagents?.start("call-busy", [
				{ brief: "wait", title: "Wait" },
			]);
			await run.save(fauxAssistantMessage("Working on it"));
			await run.finish();
		});
		const handed = await conversations.handoff("user", "owner", workspaceId, {
			submissionId: "busy-root",
			issueId: issue.id,
			instruction: "Do the work",
			agentIds: ["plain"],
		});
		const rootId = handed.executions[0].conversationId;
		await subStartedP;
		await waitFor(
			() => conversations.get("owner", rootId),
			(view) =>
				view?.status === "idle" &&
				view.messages.some((m) => m.message.role === "assistant"),
		);
		const page = await waitFor(
			() =>
				conversations.listIssueComments("user", "owner", workspaceId, issue.id),
			(p) => p.comments.some((c) => c.text === "Working on it"),
		);
		expect(page.deliverables).toEqual([]);
		expect(await listAttention("owner", { reason: "delivery" })).toMatchObject({
			items: [],
		});
		releaseSub();
		await waitFor(
			() => conversations.get("owner", rootId),
			(view) => view?.subagents[0]?.outcome === "completed",
		);
	}, 20_000);

	it("keeps a Question waiting through ordinary comments and Agent-to-Agent messages", async () => {
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Keep waiting",
		});
		const seen: string[] = [];
		stopWorker = await conversations.serveRuns(async (run) => {
			const text = contentOf(run);
			seen.push(`${run.agentMember?.id}:${text}`);
			if (text.includes("Human answer")) {
				await run.save(fauxAssistantMessage("got the human answer"));
				await run.finish();
				return;
			}
			const agentId = run.agentMember?.id ?? "";
			await run.save(
				fauxAssistantMessage(
					[
						{
							type: "toolCall",
							id: `ask-${agentId}`,
							name: "ask_user",
							arguments: { question: `${agentId}?` },
						},
					],
					{ stopReason: "toolUse" },
				),
			);
			await run.finish(undefined, { question: true });
		});
		const handed = await conversations.handoff("user", "owner", workspaceId, {
			submissionId: "keep-waiting",
			issueId: issue.id,
			instruction: "Both ask",
			agentIds: ["plain", "other"],
		});
		const b = handed.executions.find((e) => e.agentId === "other")
			?.conversationId as string;
		const waiting = await waitFor(
			() =>
				conversations.listIssueComments("user", "owner", workspaceId, issue.id),
			(p) =>
				p.executions.length === 2 &&
				p.executions.every((e) => e.awaitingReply) &&
				p.questions.filter((q) => q.status === "pending").length === 2,
		);
		const plainQuestion = waiting.questions.find((q) => q.agentId === "plain");
		if (!plainQuestion) throw new Error("plain question missing");

		// an Agent message to a waiting Agent queues without clearing its Question
		await conversations.sendIssueAgentMessage(b, {
			deliveryKey: "ask-waiting",
			kind: "ask",
			to: "plain",
			body: "cross-check",
		});
		// a plain comment not answering the Question changes nothing
		await conversations
			.sendIssueComment("user", "viewer", workspaceId, issue.id, {
				text: "not an answer",
			})
			.catch(() => {});
		await conversations.sendIssueComment(
			"user",
			"owner",
			workspaceId,
			issue.id,
			{ text: "still not an answer" },
		);
		await new Promise((resolve) => setTimeout(resolve, 100));
		expect(seen.filter((row) => row.includes("Human answer"))).toEqual([]);
		const still = await conversations.listIssueComments(
			"user",
			"owner",
			workspaceId,
			issue.id,
		);
		expect(
			still.executions.find((e) => e.agentId === "plain")?.awaitingReply,
		).toBe(true);
		expect(still.questions.find((q) => q.id === plainQuestion.id)?.status).toBe(
			"pending",
		);

		await conversations.answerIssueQuestion(
			"owner",
			workspaceId,
			issue.id,
			plainQuestion.id,
			{ text: "Human answer" },
		);
		const after = await waitFor(
			() =>
				conversations.listIssueComments(
					"user",
					"viewer",
					workspaceId,
					issue.id,
				),
			(p) => p.comments.some((c) => c.text === "got the human answer"),
		);
		expect(
			after.executions.find((e) => e.agentId === "plain")?.awaitingReply,
		).toBe(false);
		expect(
			after.executions.find((e) => e.agentId === "other")?.awaitingReply,
		).toBe(true);
		expect(seen.filter((row) => row.includes("Human answer"))).toHaveLength(1);
	}, 25_000);
});
