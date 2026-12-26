import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import type { AgentDefinition } from "@orqestra/agents";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { RunHandle, Snapshots } from "./index.ts";

// Needs a migrated, throwaway Postgres: TEST_DATABASE_URL is wiped before every test
const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;
const { db } = await import("@orqestra/db");
const schema = await import("@orqestra/db/schema");
const { eq, sql } = await import("drizzle-orm");
const { createConversations, DEFAULT_LIMITS } = await import("./index.ts");
const { commentToAgents, noMcpServerDeletes } = await import("./testing.ts");
const { memoryStore } = await import("@orqestra/db/store");
const { pollBackgroundCall } = await import("./background-calls.ts");
const { fakeMcpServer } = await import("@orqestra/mcp/testing");
const {
	addAgentMember,
	addUserMember,
	createIssue,
	createWorkspace,
	getIssue,
	listAttention,
	markAttentionRead,
	updateIssue,
} = await import("@orqestra/workspaces");

const faux = fauxProvider({ provider: "faux", models: [{ id: "faux-1" }] });
const agent = (id: string): AgentDefinition => ({
	id,
	name: id,
	description: "test Agent",
	instructions: "",
	default: false,
	pickable: true,
	toolPolicy: { builtin: [], mcp: [], skills: [], personal: false },
});
const config = {
	agents: [agent("plain"), agent("other")],
	models: faux.models,
	defaultAgent: agent("plain"),
	skills: {},
	tools: {},
	mcpServers: {},
	allMcpServers: {},
	limits: { ...DEFAULT_LIMITS },
} as unknown as Snapshots;
const storage = memoryStore();
let mcpFetch: ReturnType<typeof fakeMcpServer>["fetch"] | undefined;
const conversations = createConversations({
	capabilities: {
		...noMcpServerDeletes,
		current: async () => config,
		skillFiles: async () => [],
	},
	store: storage.store,
	fetch: (input, init) =>
		mcpFetch
			? mcpFetch(input as string | URL, init)
			: Promise.reject(new Error("no fake MCP server is routed")),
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
		mcpFetch = undefined;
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
		const handed = await commentToAgents(conversations, {
			actorId: "ada",
			workspaceId: workspaceId,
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

	it("recovers a question answer and two results from different sources across a failed Run and Retry", async () => {
		type ObservedInput = {
			messageId: number;
			position: number;
			roundId: string;
			batchId: string;
			batchKind: string;
			source: {
				kind: string;
				authority: string;
				scope: Record<string, unknown>;
				[key: string]: unknown;
			};
		};
		type ObservedRun = {
			inputs?: ObservedInput[];
			inputBatches?: { id: string; kind: string; messageIds: number[] }[];
			recovery?: {
				roundId?: string | null;
				question?: Record<string, unknown>;
				subagents?: Record<string, unknown>[];
				backgroundCalls?: Record<string, unknown>[];
				gaps?: unknown[];
			};
		};
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Recover inputs",
		});
		const fake = fakeMcpServer({ era: "modern", tools: [] });
		mcpFetch = fake.fetch;
		fake.tasks.set("task-1", {
			status: "completed",
			result: { content: [{ type: "text", text: "background result" }] },
		});
		const servers = config as unknown as {
			mcpServers: Record<string, unknown>;
			allMcpServers: Record<string, unknown>;
		};
		const slow = {
			name: "slow",
			url: "https://slow.example.com/mcp",
			headers: {},
		};
		servers.mcpServers.slow = slow;
		servers.allMcpServers.slow = slow;
		let releaseSub!: () => void;
		const subGate = new Promise<void>((resolve) => {
			releaseSub = resolve;
		});
		let subStarted!: () => void;
		const subStartedP = new Promise<void>((resolve) => {
			subStarted = resolve;
		});
		let plainAttempt = 0;
		let observed: ObservedRun | undefined;
		let recoveredMessages: { id: number; message: unknown }[] = [];
		stopWorker = await conversations.serveRuns(async (run) => {
			if (run.isSubagent) {
				subStarted();
				await subGate;
				await run.save(fauxAssistantMessage("subagent result"));
				await run.finish();
				return;
			}
			if (run.agentMember?.id === "other") {
				await run.save(
					fauxAssistantMessage(
						[
							{
								type: "toolCall",
								id: "ask-other",
								name: "ask_user",
								arguments: { question: "Other question?" },
							},
						],
						{ stopReason: "toolUse" },
					),
				);
				await run.finish(undefined, { question: true });
				return;
			}
			plainAttempt++;
			if (plainAttempt === 1) {
				await run.backgroundCalls?.start({
					serverId: "slow",
					toolCallId: "bg-one",
					toolName: "crunch",
					reference: {
						endpointId: "https://slow.example.com/mcp",
						generation: "v2",
						taskId: "task-1",
						originalOperation: "tools/call",
					} as never,
				});
				await run.subagents?.start("call-sub-one", [
					{ brief: "check", title: "Check" },
				]);
				await run.save(
					fauxAssistantMessage(
						[
							{
								type: "toolCall",
								id: "ask-plain",
								name: "ask_user",
								arguments: {
									question: "Which option?",
									suggestions: ["A", "B"],
								},
							},
						],
						{ stopReason: "toolUse" },
					),
				);
				await run.finish(undefined, { question: true });
				return;
			}
			if (plainAttempt === 2)
				throw new Error("model failed before its first reply");
			observed = run as unknown as ObservedRun;
			recoveredMessages = run.transcript.messages.map((m) => ({
				id: m.id,
				message: m.message,
			}));
			await run.save(fauxAssistantMessage("Recovered answer"));
			await run.finish();
		});

		const handed = await commentToAgents(conversations, {
			actorId: "ada",
			workspaceId: workspaceId,
			submissionId: "recover-inputs",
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
				conversations.listIssueComments(
					"user",
					"viewer",
					workspaceId,
					issue.id,
				),
			(page) =>
				page.executions.length === 2 &&
				page.executions.every((e) => e.awaitingReply) &&
				page.questions.filter((q) => q.status === "pending").length === 2,
		);
		await subStartedP;
		const qA = waiting.questions.find((q) => q.agentId === "plain");
		const qB = waiting.questions.find((q) => q.agentId === "other");
		if (!qA || !qB) throw new Error("pending questions missing");

		// two results from different sources arrive while A waits for its answer, in this order
		const [call] = await db
			.select({
				id: schema.backgroundCall.id,
				jobId: schema.backgroundCall.jobId,
			})
			.from(schema.backgroundCall)
			.where(eq(schema.backgroundCall.conversationId, a));
		if (!call) throw new Error("background call missing");
		await pollBackgroundCall(async () => config, call.id, call.jobId, {
			fetch: fake.fetch,
		});
		await waitFor(
			() =>
				db
					.select({ id: schema.inbox.id })
					.from(schema.inbox)
					.where(eq(schema.inbox.conversationId, a)),
			(rows) => rows.some((row) => row.id > 0),
		);
		releaseSub();
		const subagentId = await waitFor(
			() => conversations.get("owner", a),
			(view) => view?.subagents[0]?.outcome === "completed",
		).then((view) => view?.subagents[0]?.id as string);
		await waitFor(
			() =>
				db
					.select({ id: schema.inbox.id })
					.from(schema.inbox)
					.where(eq(schema.inbox.conversationId, a)),
			(rows) => rows.length >= 2,
		);

		// the person answers only A's Question; the Run fails before its first model reply
		const answer = await conversations.answerIssueQuestion(
			"owner",
			workspaceId,
			issue.id,
			qA.id,
			{ text: "Human choice" },
		);
		await waitFor(
			() => conversations.get("owner", a),
			(view) => view?.status === "failed",
		);
		expect(plainAttempt).toBe(2);
		expect(await conversations.retry("owner", a)).toBe(true);
		await waitFor(
			() =>
				conversations.listIssueComments(
					"user",
					"viewer",
					workspaceId,
					issue.id,
				),
			(page) => page.comments.some((c) => c.text === "Recovered answer"),
		);

		expect(observed?.inputs).toBeDefined();
		const inputs = observed?.inputs ?? [];
		expect(inputs.map((input) => input.source.kind)).toEqual([
			"background_call",
			"subagent_result",
			"question_answer",
		]);
		expect(inputs.map((input) => input.position)).toEqual([0, 1, 2]);
		const ids = inputs.map((input) => input.messageId);
		expect(new Set(ids).size).toBe(3);
		expect([...ids].sort((left, right) => left - right)).toEqual(ids);
		const scope = {
			workspaceId,
			issueId: issue.id,
			conversationId: a,
			agentId: "plain",
		};
		for (const input of inputs) expect(input.source.scope).toEqual(scope);
		expect(inputs[0].source).toMatchObject({
			kind: "background_call",
			authority: "system",
			backgroundCallId: call.id,
			toolName: "crunch",
			status: "completed",
		});
		expect(inputs[1].source).toMatchObject({
			kind: "subagent_result",
			authority: "system",
			subagentConversationId: subagentId,
			subagentNumber: 1,
			outcome: "completed",
		});
		expect(inputs[2].source).toMatchObject({
			kind: "question_answer",
			authority: "human",
			questionId: qA.id,
			publicMessageId: answer.id,
			publicReplyToId: qA.publicMessageId,
			authorKind: "user",
			authorId: "owner",
		});
		const roundId = inputs[0].roundId;
		expect(inputs.every((input) => input.roundId === roundId)).toBe(true);
		expect(new Set(inputs.map((input) => input.batchId)).size).toBe(1);
		expect(inputs.every((input) => input.batchKind === "start")).toBe(true);
		expect(observed?.inputBatches).toEqual([
			{
				id: inputs[0].batchId,
				kind: "start",
				messageIds: ids,
			},
		]);
		expect(observed?.recovery).toMatchObject({
			roundId,
			question: {
				id: qA.id,
				question: "Which option?",
				status: "answered",
				publicMessageId: qA.publicMessageId,
				answerCommentId: answer.id,
			},
		});
		expect(observed?.recovery?.subagents).toEqual([
			expect.objectContaining({
				conversationId: subagentId,
				number: 1,
				outcome: "completed",
				state: "finished",
			}),
		]);
		expect(observed?.recovery?.backgroundCalls).toEqual([
			expect.objectContaining({
				id: call.id,
				conversationId: a,
				toolName: "crunch",
				status: "completed",
				state: "finished",
			}),
		]);
		expect(observed?.recovery?.gaps).toEqual([]);

		// the person's answer and both results are present once, in order; the source Question is in recovery, not replayed as history
		const text = recoveredMessages.map((row) => JSON.stringify(row.message));
		const where = (needle: string) =>
			text.findIndex((value) => value.includes(needle));
		expect(where("background result")).toBeGreaterThanOrEqual(0);
		expect(where("subagent result")).toBeGreaterThan(
			where("background result"),
		);
		expect(where("Human choice")).toBeGreaterThan(where("subagent result"));
		for (const needle of [
			"Human choice",
			"background result",
			"subagent result",
		])
			expect(text.filter((value) => value.includes(needle))).toHaveLength(1);
		expect(
			text.filter((value) => value.includes("Which option?")),
		).toHaveLength(0);

		// duplicate and mismatched answers are still refused; B's Question stays pending
		await expect(
			conversations.answerIssueQuestion("owner", workspaceId, issue.id, qA.id, {
				text: "Human choice again",
			}),
		).rejects.toMatchObject({ code: "question_answered" });
		await expect(
			conversations.answerIssueQuestion("owner", workspaceId, issue.id, qB.id, {
				text: "Wrong agent",
				agentId: "plain",
			}),
		).rejects.toMatchObject({ code: "question_mismatch" });
		const page = await conversations.listIssueComments(
			"user",
			"viewer",
			workspaceId,
			issue.id,
		);
		expect(page.questions.find((q) => q.id === qB.id)?.status).toBe("pending");
		expect(
			page.executions.find((e) => e.agentId === "other")?.awaitingReply,
		).toBe(true);
		expect(page.comments.filter((c) => c.text === "Human choice")).toHaveLength(
			1,
		);
		expect(b).toEqual(expect.any(String));
	}, 25_000);

	it("keeps known deliveries, unfinished work and unknown Tool results across Retry, without treating them as human authority", async () => {
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Recover facts",
		});
		const fake = fakeMcpServer({ era: "modern", tools: [] });
		mcpFetch = fake.fetch;
		fake.tasks.set("task-running", {
			status: "working",
			pollIntervalMs: 60_000,
		});
		const servers = config as unknown as {
			mcpServers: Record<string, unknown>;
			allMcpServers: Record<string, unknown>;
		};
		const slow = {
			name: "slow",
			url: "https://slow.example.com/mcp",
			headers: {},
		};
		servers.mcpServers.slow = slow;
		servers.allMcpServers.slow = slow;
		let releaseSub!: () => void;
		const subGate = new Promise<void>((resolve) => {
			releaseSub = resolve;
		});
		let subStarted!: () => void;
		const subStartedP = new Promise<void>((resolve) => {
			subStarted = resolve;
		});
		const tries: {
			inputs: RunHandle["inputs"];
			recovery: RunHandle["recovery"];
		}[] = [];
		let plainRuns = 0;
		let ringsAt: Date | undefined;
		let a = "";
		try {
			stopWorker = await conversations.serveRuns(async (run) => {
				if (run.isSubagent) {
					subStarted();
					await subGate;
					await run.save(fauxAssistantMessage("subagent checked"));
					await run.finish();
					return;
				}
				plainRuns++;
				if (plainRuns === 1) {
					await run.backgroundCalls?.start({
						serverId: "slow",
						toolCallId: "bg-running",
						toolName: "crunch",
						reference: {
							endpointId: "https://slow.example.com/mcp",
							generation: "v2",
							taskId: "task-running",
							originalOperation: "tools/call",
						} as never,
					});
					await run.subagents?.start("call-running", [
						{ brief: "long work", title: "Long" },
					]);
					ringsAt = await run.timer?.set(60, "follow up");
					await run.save(fauxAssistantMessage("ready"));
					await run.finish();
					return;
				}
				if (plainRuns === 2) {
					await run.save(
						fauxAssistantMessage(
							[
								{
									type: "toolCall",
									id: "deliver-known",
									name: "issue_deliver",
									arguments: { text: "Known result" },
								},
							],
							{ stopReason: "toolUse" },
						),
					);
					await run.save(
						fauxAssistantMessage(
							[
								{
									type: "toolCall",
									id: "write-unknown",
									name: "mcp_write",
									arguments: { record: "draft" },
								},
							],
							{ stopReason: "toolUse" },
						),
					);
					throw new Error("failed after side effects");
				}
				if (plainRuns === 3) throw new Error("failed again before replying");
				tries.push({ inputs: run.inputs, recovery: run.recovery });
				await run.save(fauxAssistantMessage("Recovered after delivery"));
				await run.finish();
			});
			const handed = await commentToAgents(conversations, {
				actorId: "ada",
				workspaceId: workspaceId,
				submissionId: "recover-facts",
				issueId: issue.id,
				instruction: "Start the work",
				agentIds: ["plain"],
			});
			a = handed.executions[0].conversationId;
			await subStartedP;
			await waitFor(
				() =>
					conversations.listIssueComments(
						"user",
						"viewer",
						workspaceId,
						issue.id,
					),
				(page) => page.comments.some((c) => c.text === "ready"),
			);
			if (!ringsAt) throw new Error("timer missing");
			const [call] = await db
				.select({ id: schema.backgroundCall.id })
				.from(schema.backgroundCall)
				.where(eq(schema.backgroundCall.conversationId, a));
			if (!call) throw new Error("running background call missing");
			const subagentId = await waitFor(
				() => conversations.get("owner", a),
				(view) => view?.subagents[0]?.id !== undefined,
			).then((view) => view?.subagents[0]?.id as string);

			const trigger = await conversations.sendIssueComment(
				"user",
				"owner",
				workspaceId,
				issue.id,
				{
					text: "Deliver it now",
					mentions: [{ actorKind: "agent", actorId: "plain" }],
				},
			);
			await waitFor(
				() => conversations.get("owner", a),
				(view) => view?.status === "failed" && plainRuns === 2,
			);
			await conversations.retry("owner", a);
			await waitFor(
				() => conversations.get("owner", a),
				(view) => view?.status === "failed" && plainRuns === 3,
			);
			await conversations.retry("owner", a);
			await waitFor(
				() =>
					conversations.listIssueComments(
						"user",
						"viewer",
						workspaceId,
						issue.id,
					),
				(page) =>
					page.comments.some((c) => c.text === "Recovered after delivery"),
			);
			expect(tries).toHaveLength(1);
			const { inputs, recovery } = tries[0];
			expect(inputs).toHaveLength(1);
			expect(inputs[0].source).toMatchObject({
				kind: "human_comment",
				authority: "human",
				authorId: "owner",
				publicMessageId: trigger.id,
			});
			expect(inputs.every((input) => input.source.authority === "human")).toBe(
				true,
			);
			expect(recovery.roundId).toBe(inputs[0].roundId);
			expect(recovery.subagents).toEqual([
				expect.objectContaining({
					conversationId: subagentId,
					number: 1,
					outcome: "running",
					state: "unfinished",
				}),
			]);
			expect(recovery.backgroundCalls).toEqual([
				expect.objectContaining({
					id: call.id,
					conversationId: a,
					mcpServerId: "slow",
					toolName: "crunch",
					status: "running",
					state: "unfinished",
				}),
			]);
			expect(recovery.timer).toEqual({
				note: "follow up",
				ringsAt,
			});
			const page = await conversations.listIssueComments(
				"user",
				"viewer",
				workspaceId,
				issue.id,
			);
			expect(page.deliverables).toHaveLength(1);
			const delivery = page.deliverables[0];
			expect(delivery).toMatchObject({
				deliveryKey: "deliver-known",
				text: "Known result",
				reviewedAt: null,
			});
			expect(recovery.deliveries).toEqual([
				expect.objectContaining({
					id: delivery.id,
					deliveryKey: "deliver-known",
					publicMessageId: delivery.publicMessageId,
				}),
			]);
			expect(
				recovery.gaps.filter((gap) => gap.kind === "unknown_action"),
			).toEqual([
				expect.objectContaining({
					kind: "unknown_action",
					toolCallId: "write-unknown",
					toolName: "mcp_write",
				}),
			]);
			expect(
				recovery.gaps.some(
					(gap) =>
						gap.kind === "unknown_action" && gap.toolCallId === "deliver-known",
				),
			).toBe(false);
			expect(
				page.comments.filter((comment) => comment.text === "Known result"),
			).toHaveLength(1);
		} finally {
			releaseSub();
			await stopWorker?.();
			stopWorker = undefined;
		}
		await waitFor(
			() => conversations.get("owner", a),
			(view) => view?.subagents[0]?.outcome === "completed",
		);
	}, 30_000);

	it("keeps recorded results of dropped ordinary and Subagent Tool calls across Retry", async () => {
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Recorded write results",
		});
		const tries: {
			recovery: RunHandle["recovery"];
		}[] = [];
		let runs = 0;
		let subagentDone!: () => void;
		const subagentDoneP = new Promise<void>((resolve) => {
			subagentDone = resolve;
		});
		let a = "";
		try {
			stopWorker = await conversations.serveRuns(async (run) => {
				if (run.isSubagent) {
					await run.save(
						fauxAssistantMessage(
							[
								{
									type: "toolCall",
									id: "sub-write",
									name: "mcp_write",
									arguments: { target: "outlook" },
								},
							],
							{ stopReason: "toolUse" },
						),
					);
					await run.save({
						role: "toolResult",
						toolCallId: "sub-write",
						toolName: "mcp_write",
						content: [{ type: "text", text: "subagent recorded write 7" }],
						isError: false,
						timestamp: Date.now(),
					});
					await run.save(fauxAssistantMessage("Subagent finished the write"));
					await run.finish();
					subagentDone();
					return;
				}
				runs++;
				if (runs === 1) {
					await run.save(
						fauxAssistantMessage(
							[
								{
									type: "toolCall",
									id: "root-write",
									name: "mcp_write",
									arguments: { target: "crm" },
								},
							],
							{ stopReason: "toolUse" },
						),
					);
					await run.save({
						role: "toolResult",
						toolCallId: "root-write",
						toolName: "mcp_write",
						content: [{ type: "text", text: "root recorded write 42" }],
						isError: false,
						timestamp: Date.now(),
					});
					await run.subagents?.start("call-sub", [
						{ brief: "do an external write", title: "Write" },
					]);
					await subagentDoneP;
					throw new Error("failed after recorded writes");
				}
				tries.push({ recovery: run.recovery });
				await run.save(fauxAssistantMessage("Recovered with recorded results"));
				await run.finish();
			});
			const started = await conversations.sendIssueComment(
				"user",
				"owner",
				workspaceId,
				issue.id,
				{
					submissionId: "recorded-retry",
					text: "Do the writes",
					mentions: [{ actorKind: "agent", actorId: "plain" }],
				},
			);
			a = started.targets[0].conversationId;
			await waitFor(
				() => conversations.get("owner", a),
				(view) => view?.status === "failed" && runs === 1,
			);
			await conversations.retry("owner", a);
			await waitFor(
				() =>
					conversations.listIssueComments(
						"user",
						"viewer",
						workspaceId,
						issue.id,
					),
				(page) =>
					page.comments.some(
						(c) => c.text === "Recovered with recorded results",
					),
			);
			expect(tries).toHaveLength(1);
			const { recovery } = tries[0];
			expect(recovery.recordedActions).toEqual(
				expect.arrayContaining([
					expect.objectContaining({
						toolCallId: "root-write",
						toolName: "mcp_write",
						messageId: expect.any(Number),
						isError: false,
						result: expect.stringContaining("root recorded write 42"),
					}),
					expect.objectContaining({
						toolCallId: "sub-write",
						toolName: "mcp_write",
						messageId: expect.any(Number),
						isError: false,
						result: expect.stringContaining("subagent recorded write 7"),
					}),
				]),
			);
			expect(recovery.recordedActions).toHaveLength(2);
			expect(
				recovery.gaps.some(
					(gap) =>
						gap.kind === "unknown_action" &&
						(gap.toolCallId === "root-write" || gap.toolCallId === "sub-write"),
				),
			).toBe(false);
		} finally {
			subagentDone();
			await stopWorker?.();
			stopWorker = undefined;
		}
		await waitFor(
			() => conversations.get("owner", a),
			(view) => view?.status === "idle",
		);
	}, 30_000);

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
		const handed = await commentToAgents(conversations, {
			actorId: "owner",
			workspaceId: workspaceId,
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

	it("refuses mismatched, withdrawn and duplicate answers and queues a mention while waiting", async () => {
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

		// a mention while waiting is only queued: it wakes nothing and leaves the Question pending
		const runsBeforeMove = seen.length;
		await commentToAgents(conversations, {
			actorId: "owner",
			workspaceId: workspaceId,
			submissionId: "moving-on",
			issueId: first.issue.id,
			instruction: "moving on",
			agentIds: ["plain"],
		});
		await new Promise((resolve) => setTimeout(resolve, 100));
		expect(seen.length).toBe(runsBeforeMove);
		page = await conversations.listIssueComments(
			"user",
			"owner",
			workspaceId,
			first.issue.id,
		);
		expect(page.executions[0].awaitingReply).toBe(true);
		expect(page.questions.find((q) => q.id === first.question.id)?.status).toBe(
			"pending",
		);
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
		const handed = await commentToAgents(conversations, {
			actorId: "ada",
			workspaceId: workspaceId,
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

	it("keeps a delivery's basis from the Issue bodyVersion actually read, not the latest body", async () => {
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Evidence basis",
		});
		const initial = (await getIssue("user", "owner", workspaceId, issue.id))
			.issue.bodyVersion;
		let changed = initial;
		stopWorker = await conversations.serveRuns(async (run) => {
			const deliver = (key: string) =>
				run.save(
					fauxAssistantMessage(
						[
							{
								type: "toolCall",
								id: key,
								name: "issue_deliver",
								arguments: { text: `Report ${key}` },
							},
						],
						{ stopReason: "toolUse" },
					),
				);
			await deliver("call-unread");
			await run.save({
				role: "toolResult",
				toolCallId: "call-read",
				toolName: "issue_read",
				content: [{ type: "text", text: "read" }],
				details: { issueId: issue.id, bodyVersion: initial },
				isError: false,
				timestamp: Date.now(),
			});
			changed = (
				await updateIssue("user", "owner", workspaceId, issue.id, {
					body: "Changed requirement",
					bodyVersion: initial,
				})
			).bodyVersion;
			await deliver("call-after-read");
			await run.finish();
		});
		await commentToAgents(conversations, {
			actorId: "ada",
			workspaceId: workspaceId,
			submissionId: "deliver-basis",
			issueId: issue.id,
			instruction: "Deliver both",
			agentIds: ["plain"],
		});
		const page = await waitFor(
			() =>
				conversations.listIssueComments(
					"user",
					"viewer",
					workspaceId,
					issue.id,
				),
			(value) => value.deliverables.length === 2,
		);
		const byKey = new Map(
			page.deliverables.map((delivery) => [delivery.deliveryKey, delivery]),
		);
		expect(byKey.get("call-unread")).toMatchObject({
			basisBodyVersion: null,
			reviewedBodyVersion: null,
		});
		expect(byKey.get("call-after-read")).toMatchObject({
			basisBodyVersion: initial,
			reviewedBodyVersion: null,
		});
		expect(changed).not.toBe(initial);
		const opened = await conversations.readIssueDeliverable(
			"user",
			"viewer",
			workspaceId,
			issue.id,
			byKey.get("call-after-read")?.id as string,
		);
		expect(opened).toMatchObject({
			basisBodyVersion: initial,
			reviewedBodyVersion: null,
		});
	}, 20_000);

	it("records the bodyVersion a reviewer saw and keeps an unobserved review version unknown", async () => {
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Review basis",
		});
		const initial = (await getIssue("user", "owner", workspaceId, issue.id))
			.issue.bodyVersion;
		stopWorker = await conversations.serveRuns(async (run) => {
			for (const key of ["review-known", "review-unknown"])
				await run.save(
					fauxAssistantMessage(
						[
							{
								type: "toolCall",
								id: key,
								name: "issue_deliver",
								arguments: { text: `Report ${key}` },
							},
						],
						{ stopReason: "toolUse" },
					),
				);
			await run.finish();
		});
		await commentToAgents(conversations, {
			actorId: "ada",
			workspaceId: workspaceId,
			submissionId: "review-basis",
			issueId: issue.id,
			instruction: "Deliver both",
			agentIds: ["plain"],
		});
		const page = await waitFor(
			() =>
				conversations.listIssueComments(
					"user",
					"viewer",
					workspaceId,
					issue.id,
				),
			(value) => value.deliverables.length === 2,
		);
		const byKey = new Map(
			page.deliverables.map((delivery) => [delivery.deliveryKey, delivery]),
		);
		// the reviewer saw the body before this change; recording the latest version would be a backfill
		await updateIssue("user", "owner", workspaceId, issue.id, {
			body: "New requirement after the delivery",
			bodyVersion: initial,
		});
		const known = await conversations.reviewIssueDeliverable(
			"owner",
			workspaceId,
			issue.id,
			byKey.get("review-known")?.id as string,
			{ bodyVersion: initial },
		);
		expect(known).toMatchObject({
			reviewedBodyVersion: initial,
			reviewedById: "owner",
			reviewedAt: expect.any(Date),
		});
		const unknown = await conversations.reviewIssueDeliverable(
			"owner",
			workspaceId,
			issue.id,
			byKey.get("review-unknown")?.id as string,
		);
		expect(unknown).toMatchObject({
			reviewedBodyVersion: null,
			reviewedById: "owner",
		});
		const after = await conversations.listIssueComments(
			"user",
			"viewer",
			workspaceId,
			issue.id,
		);
		const afterByKey = new Map(
			after.deliverables.map((delivery) => [delivery.deliveryKey, delivery]),
		);
		expect(afterByKey.get("review-known")).toMatchObject({
			reviewedBodyVersion: initial,
		});
		expect(afterByKey.get("review-unknown")).toMatchObject({
			reviewedBodyVersion: null,
		});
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
		const handed = await commentToAgents(conversations, {
			actorId: "ada",
			workspaceId: workspaceId,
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
		const resumed = await commentToAgents(conversations, {
			actorId: "owner",
			workspaceId: workspaceId,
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
		const handed = await commentToAgents(conversations, {
			actorId: "owner",
			workspaceId: workspaceId,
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
		const handed = await commentToAgents(conversations, {
			actorId: "owner",
			workspaceId: workspaceId,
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
