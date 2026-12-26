import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import type { AgentDefinition } from "@orqestra/agents";
import type { IssueCommentOrigin } from "@orqestra/db/schema";
import { Client as PgClient } from "pg";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { RunHandle, Snapshots } from "./index.ts";

// Needs a migrated, throwaway Postgres: TEST_DATABASE_URL is wiped before every test
const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;
const { db } = await import("@orqestra/db");
const schema = await import("@orqestra/db/schema");
const { and, eq, sql } = await import("drizzle-orm");
const timers = await import("./timers.ts");
const { createConversations, DEFAULT_LIMITS } = await import("./index.ts");
const { commentToAgents, noMcpServerDeletes } = await import("./testing.ts");
const { memoryStore } = await import("@orqestra/db/store");
const {
	addAgentMember,
	addUserMember,
	archiveWorkspace,
	createIssue,
	createWorkspace,
	removeMember,
	unarchiveWorkspace,
	updateMemberRole,
} = await import("@orqestra/workspaces");

const faux = fauxProvider({ provider: "faux", models: [{ id: "faux-1" }] });
const agent = (id: string, pickable = true): AgentDefinition => ({
	id,
	name: id,
	description: "test Agent",
	instructions: "",
	default: false,
	pickable,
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

let personalMcpDirectoryReads = 0;
const conversations = createConversations({
	capabilities: {
		...noMcpServerDeletes,
		current: async () => config,
		skillFiles: async () => [],
		personalMcpServers: {
			run: async () => {
				personalMcpDirectoryReads++;
				return undefined;
			},
			preview: async () => {
				personalMcpDirectoryReads++;
				return [];
			},
		},
	},
	store: memoryStore().store,
});

const addUser = (id: string, email: string) =>
	db
		.insert(schema.user)
		.values({ id, name: id, email, lastActiveAt: new Date() });

/** A Workspace with owner, editor ada, viewer and the plain/other Agent Members. */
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
	await addAgentMember("owner", workspaceId, {
		agentId: "plain",
		role: "editor",
	});
	await addAgentMember("owner", workspaceId, {
		agentId: "other",
		role: "editor",
	});
	return workspaceId;
}

const stream = (...chunks: string[]) =>
	new ReadableStream<Uint8Array>({
		start(c) {
			for (const chunk of chunks) c.enqueue(new TextEncoder().encode(chunk));
			c.close();
		},
	});

const contentOf = (run: RunHandle) => {
	const message = run.transcript.messages.at(-1)?.message;
	const content = (message as { content?: unknown } | undefined)?.content;
	return typeof content === "string" ? content : JSON.stringify(content ?? "");
};

async function waitFor<T>(read: () => T | Promise<T>, ok: (v: T) => boolean) {
	for (let i = 0; i < 100; i++) {
		const v = await read();
		if (ok(v)) return v;
		await new Promise((r) => setTimeout(r, 50));
	}
	throw new Error("timed out");
}

describe.skipIf(!url)("Issue execution separation (Postgres)", () => {
	let stopWorker: (() => Promise<void>) | undefined;

	beforeEach(async () => {
		personalMcpDirectoryReads = 0;
		await db.execute(
			sql`truncate workspace, conversation, usage, limits, "user" cascade`,
		);
	});
	afterEach(async () => {
		await stopWorker?.();
		stopWorker = undefined;
	});

	it("publishes only final replies, Questions and Attachments once, keeping tool results and intermediate steps out of the public stream", async () => {
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Deliver something",
		});
		const seenRuns: RunHandle[] = [];
		stopWorker = await conversations.serveRuns(async (run) => {
			seenRuns.push(run);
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
			await run.save(
				fauxAssistantMessage(
					[
						{ type: "text", text: "secret intermediate" },
						{
							type: "toolCall",
							id: "call-read",
							name: "read",
							arguments: { path: "a.txt" },
						},
					],
					{ stopReason: "toolUse" },
				),
			);
			await run.save(fauxAssistantMessage("Final answer"));
			await run.finish();
		});

		const handed = await commentToAgents(conversations, {
			actorId: "ada",
			workspaceId: workspaceId,
			submissionId: "deliver-something",
			issueId: issue.id,
			instruction: "@plain deliver it",
			agentIds: ["plain"],
		});
		const assigned = {
			conversationId: handed.executions[0].conversationId,
			commentConversationId: handed.commentConversationId,
		};
		await waitFor(
			() =>
				conversations.listIssueComments(
					"user",
					"viewer",
					workspaceId,
					issue.id,
				),
			(page) => page.comments.some((c) => c.authorKind === "agent"),
		);

		expect(seenRuns).toHaveLength(1);
		expect(seenRuns[0].conversationId).toBe(assigned.conversationId);
		expect(seenRuns[0].scenario).toBe("workspace");
		expect(seenRuns[0].personalTools).toBe(false);
		expect(seenRuns[0].personalMcp).toBeUndefined();
		expect(personalMcpDirectoryReads).toBe(0);
		const page = await conversations.listIssueComments(
			"user",
			"viewer",
			workspaceId,
			issue.id,
		);
		expect(page.comments.map((c) => c.text)).toEqual([
			"Final answer",
			"@plain deliver it",
		]);
		expect(page.comments[0]).toMatchObject({
			authorKind: "agent",
			authorId: "plain",
			sourceConversationId: assigned.conversationId,
			attachments: [
				expect.objectContaining({
					name: "report.txt",
					path: `/workspace/uploads/${assigned.commentConversationId}/report.txt`,
				}),
			],
		});
		expect(JSON.stringify(page.comments)).not.toContain("secret intermediate");
		expect(JSON.stringify(page.comments)).not.toContain("Attached report.txt");
		expect(JSON.stringify(page.comments)).not.toContain("toolResult");

		// the execution transcript keeps the internal steps, scoped to its Sponsor
		const execution = await conversations.get("owner", assigned.conversationId);
		expect(
			execution?.messages.some((m) => m.message.role === "toolResult"),
		).toBe(true);
		expect(
			execution?.messages.some(
				(m) =>
					m.message.role === "assistant" &&
					JSON.stringify(m.message).includes("secret intermediate"),
			),
		).toBe(true);
		expect(
			await conversations.get("viewer", assigned.conversationId),
		).toBeUndefined();

		// ordinary detail of the shared root cannot expose a tool result either
		await db.insert(schema.message).values({
			conversationId: assigned.commentConversationId,
			message: {
				role: "toolResult",
				toolCallId: "call-hidden",
				toolName: "read",
				content: [{ type: "text", text: "hidden tool output" }],
				isError: false,
				timestamp: Date.now(),
			},
			model: "faux/faux-1",
			thinkingLevel: "off",
		});
		const shared = await conversations.get(
			"viewer",
			assigned.commentConversationId,
		);
		expect(shared).toBeDefined();
		expect(JSON.stringify(shared?.messages)).not.toContain("toolResult");
		expect(JSON.stringify(shared?.messages)).not.toContain(
			"hidden tool output",
		);
		expect(JSON.stringify(shared?.messages)).not.toContain(
			"secret intermediate",
		);
		expect(
			(
				await conversations.listIssueComments(
					"user",
					"viewer",
					workspaceId,
					issue.id,
				)
			).comments.some((c) =>
				JSON.stringify(c.message).includes("hidden tool output"),
			),
		).toBe(false);

		// the published Attachment opens to any Member; the execution-only copy does not
		const opened = await conversations.openFile(
			"viewer",
			assigned.commentConversationId,
			"report.txt",
		);
		expect(opened).toMatchObject({
			file: { name: "report.txt" },
		});
		expect(
			await conversations.openFile(
				"other",
				assigned.conversationId,
				"report.txt",
			),
		).toEqual({
			error: "not_found",
		});
	}, 15_000);

	it("keeps a round's ordered input batches across mid-Run drains and a failure, and starts a fresh round for the next mention", async () => {
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Batch boundaries",
		});
		const observations: {
			attempt: number;
			inputs: RunHandle["inputs"];
			batches: RunHandle["inputBatches"];
			messages: { id: number; message: unknown }[];
		}[] = [];
		let attempt = 0;
		let midId: number | undefined;
		let lateId: number | undefined;
		stopWorker = await conversations.serveRuns(async (run) => {
			if (run.isSubagent) return;
			attempt++;
			if (attempt === 1) {
				await run.save(
					fauxAssistantMessage(
						[
							{
								type: "toolCall",
								id: "call-mid",
								name: "read",
								arguments: { path: "a.txt" },
							},
							{ type: "text", text: "intermediate work" },
						],
						{ stopReason: "toolUse" },
					),
				);
				midId = (
					await conversations.sendIssueComment(
						"user",
						"owner",
						workspaceId,
						issue.id,
						{
							text: "Mid-run delta",
							mentions: [{ actorKind: "agent", actorId: "plain" }],
						},
					)
				).id;
				const delivered = await run.deliver();
				expect(delivered).toHaveLength(1);
				await run.save({
					role: "toolResult",
					toolCallId: "call-mid",
					toolName: "read",
					content: [{ type: "text", text: "stale tool output" }],
					isError: false,
					timestamp: Date.now(),
				});
				lateId = (
					await conversations.sendIssueComment(
						"user",
						"owner",
						workspaceId,
						issue.id,
						{
							text: "Late before failure",
							mentions: [{ actorKind: "agent", actorId: "plain" }],
						},
					)
				).id;
				throw new Error("failed before finishing");
			}
			observations.push({
				attempt,
				inputs: run.inputs,
				batches: run.inputBatches,
				messages: run.transcript.messages.map((m) => ({
					id: m.id,
					message: m.message,
				})),
			});
			await run.save(
				fauxAssistantMessage(
					attempt === 2 ? "Round one done" : "Follow-up done",
				),
			);
			await run.finish();
		});
		const handed = await commentToAgents(conversations, {
			actorId: "ada",
			workspaceId: workspaceId,
			submissionId: "batch-boundaries",
			issueId: issue.id,
			instruction: "Initial ask",
			agentIds: ["plain"],
		});
		const a = handed.executions[0].conversationId;
		await waitFor(
			() => conversations.get("owner", a),
			(view) => view?.status === "failed",
		);
		expect(attempt).toBe(1);
		await conversations.retry("owner", a);
		await waitFor(
			() =>
				conversations.listIssueComments(
					"user",
					"viewer",
					workspaceId,
					issue.id,
				),
			(page) => page.comments.some((c) => c.text === "Round one done"),
		);
		await waitFor(
			() => observations.length,
			(length) => length === 1,
		);
		const first = observations[0];
		expect(first.inputs.map((input) => input.source.kind)).toEqual([
			"human_comment",
			"human_comment",
			"human_comment",
		]);
		expect(first.inputs.map((input) => input.source)).toMatchObject([
			{ publicMessageId: handed.commentId },
			{ publicMessageId: midId, authorId: "owner" },
			{ publicMessageId: lateId, authorId: "owner" },
		]);
		expect(first.batches.map((batch) => batch.kind)).toEqual([
			"start",
			"append",
			"append",
		]);
		expect(first.batches.map((batch) => batch.messageIds)).toEqual(
			first.inputs.map((input) => [input.messageId]),
		);
		const roundId = first.inputs[0].roundId;
		expect(first.inputs.every((input) => input.roundId === roundId)).toBe(true);
		expect(new Set(first.inputs.map((input) => input.batchId)).size).toBe(3);
		expect(new Set(first.inputs.map((input) => input.messageId)).size).toBe(3);
		const texts = first.messages.map((row) => JSON.stringify(row.message));
		expect(texts.some((text) => text.includes("intermediate work"))).toBe(
			false,
		);
		expect(texts.some((text) => text.includes("stale tool output"))).toBe(
			false,
		);
		for (const phrase of [
			"Initial ask",
			"Mid-run delta",
			"Late before failure",
		])
			expect(texts.filter((text) => text.includes(phrase))).toHaveLength(1);
		const at = (phrase: string) =>
			texts.findIndex((text) => text.includes(phrase));
		expect(at("Mid-run delta")).toBeGreaterThan(at("Initial ask"));
		expect(at("Late before failure")).toBeGreaterThan(at("Mid-run delta"));

		// after the round succeeds, an unrelated mention starts a new round with only its own input
		const follow = await conversations.sendIssueComment(
			"user",
			"ada",
			workspaceId,
			issue.id,
			{
				text: "Follow-up ask",
				mentions: [{ actorKind: "agent", actorId: "plain" }],
			},
		);
		await waitFor(
			() =>
				conversations.listIssueComments(
					"user",
					"viewer",
					workspaceId,
					issue.id,
				),
			(page) => page.comments.some((c) => c.text === "Follow-up done"),
		);
		await waitFor(
			() => observations.length,
			(length) => length === 2,
		);
		const next = observations[1];
		expect(next.inputs).toHaveLength(1);
		expect(next.inputs[0].source).toMatchObject({
			kind: "human_comment",
			authority: "human",
			authorId: "ada",
			publicMessageId: follow.id,
		});
		expect(next.inputs[0].roundId).not.toBe(roundId);
		expect(next.batches).toEqual([
			{
				id: next.inputs[0].batchId,
				kind: "start",
				messageIds: [next.inputs[0].messageId],
			},
		]);
	}, 20_000);

	it("records a first mention and Timers with their scope, keeps old invitation inputs, and keeps old in-flight inputs as verifiable gaps without dropping them", async () => {
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Invite and timer",
		});
		const observed: {
			inputs: RunHandle["inputs"];
			recovery: RunHandle["recovery"];
			messages: unknown[];
		}[] = [];
		let ringsAt: Date | undefined;
		stopWorker = await conversations.serveRuns(async (run) => {
			observed.push({
				inputs: run.inputs,
				recovery: run.recovery,
				messages: run.transcript.messages.map((m) => m.message),
			});
			if (observed.length === 1) {
				ringsAt = await run.timer?.set(60, "check the data");
				await run.save(fauxAssistantMessage("invited"));
				await run.finish();
				return;
			}
			await run.save(fauxAssistantMessage(`run ${observed.length}`));
			await run.finish();
		});
		const started = await conversations.sendIssueComment(
			"user",
			"owner",
			workspaceId,
			issue.id,
			{
				submissionId: "mention-sources",
				text: "Start on the data",
				mentions: [{ actorKind: "agent", actorId: "plain" }],
			},
		);
		const conversationId = started.targets[0].conversationId;
		await waitFor(
			() => observed.length,
			(length) => length === 1,
		);
		expect(observed[0].inputs).toHaveLength(1);
		expect(observed[0].inputs[0].source).toMatchObject({
			kind: "human_comment",
			authority: "human",
			authorKind: "user",
			authorId: "owner",
			publicMessageId: started.id,
			publicReplyToId: null,
			scope: {
				workspaceId,
				issueId: issue.id,
				conversationId,
				agentId: "plain",
			},
		});

		await waitFor(
			() => conversations.get("owner", conversationId),
			(view) => !!view && view.status !== "running",
		);
		if (!ringsAt) throw new Error("timer was not set");
		await timers.ring(conversationId, ringsAt.getTime());
		await waitFor(
			() => observed.length,
			(length) => length === 2,
		);
		expect(observed[1].inputs).toHaveLength(1);
		expect(observed[1].inputs[0].source).toMatchObject({
			kind: "timer",
			authority: "system",
			note: "check the data",
			ringsAt: ringsAt.toISOString(),
			scope: {
				workspaceId,
				issueId: issue.id,
				conversationId,
				agentId: "plain",
			},
		});
		expect(observed[1].inputs[0].roundId).not.toBe(
			observed[0].inputs[0].roundId,
		);

		// an old invitation input still carries its historical source and scope
		const invitationId = crypto.randomUUID();
		await db.insert(schema.inbox).values({
			conversationId,
			message: {
				role: "user",
				content: "old invitation input",
				timestamp: Date.now(),
			},
			model: "faux/faux-1",
			thinkingLevel: "off",
			inputSource: {
				kind: "invitation",
				authority: "human",
				scope: {
					workspaceId,
					issueId: issue.id,
					conversationId,
					agentId: "plain",
				},
				authorKind: "user",
				authorId: "owner",
				invitationId,
				submissionId: "old-invite",
				agentId: "plain",
			},
			wake: true,
		});
		await conversations.requeue();
		await waitFor(
			() => observed.length,
			(length) => length === 3,
		);
		expect(observed[2].inputs).toHaveLength(1);
		expect(observed[2].inputs[0].source).toMatchObject({
			kind: "invitation",
			authority: "human",
			authorKind: "user",
			authorId: "owner",
			invitationId,
			submissionId: "old-invite",
			agentId: "plain",
			scope: {
				workspaceId,
				issueId: issue.id,
				conversationId,
				agentId: "plain",
			},
		});

		// an in-flight Inbox row from before sources were recorded: its provenance is a verifiable gap, never guessed
		await db.insert(schema.inbox).values({
			conversationId,
			message: {
				role: "user",
				content: "old in-flight note",
				timestamp: Date.now(),
			},
			model: "faux/faux-1",
			thinkingLevel: "off",
			wake: true,
		});
		await conversations.requeue();
		await waitFor(
			() => observed.length,
			(length) => length === 4,
		);
		const legacy = observed[3];
		expect(legacy.inputs).toHaveLength(1);
		expect(legacy.inputs[0].source).toMatchObject({
			kind: "legacy",
			authority: "unknown",
			reason: "missing_source",
			scope: {
				workspaceId,
				issueId: issue.id,
				conversationId,
				agentId: "plain",
			},
		});
		expect(legacy.recovery.gaps).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					kind: "legacy_input",
					reason: "missing_source",
					messageId: legacy.inputs[0].messageId,
				}),
			]),
		);
		expect(
			legacy.messages
				.map((message) => JSON.stringify(message))
				.filter((text) => text.includes("old in-flight note")),
		).toHaveLength(1);
	}, 20_000);

	it("derives old in-flight input sources from durable ids without matching their role or text", async () => {
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Same old words",
		});
		let runs = 0;
		let captured:
			| {
					inputs: RunHandle["inputs"];
					recovery: RunHandle["recovery"];
					messages: unknown[];
			  }
			| undefined;
		stopWorker = await conversations.serveRuns(async (run) => {
			runs++;
			if (runs === 1) {
				await run.backgroundCalls?.start({
					serverId: "slow",
					toolCallId: "bg-same-words",
					toolName: "crunch",
					reference: {} as never,
				});
				await run.save(fauxAssistantMessage("ready"));
				await run.finish();
				return;
			}
			captured = {
				inputs: run.inputs,
				recovery: run.recovery,
				messages: run.transcript.messages.map((m) => m.message),
			};
			await run.save(fauxAssistantMessage("derived"));
			await run.finish();
		});
		const started = await conversations.sendIssueComment(
			"user",
			"owner",
			workspaceId,
			issue.id,
			{
				submissionId: "start-same-old-words",
				text: "Start the old words",
				mentions: [{ actorKind: "agent", actorId: "plain" }],
			},
		);
		const conversationId = started.targets[0].conversationId;
		await waitFor(
			() => conversations.get("owner", conversationId),
			(view) =>
				view?.status === "idle" &&
				view.messages.some(
					(m) =>
						m.message.role === "assistant" &&
						JSON.stringify(m.message).includes("ready"),
				),
		);
		const comment = await conversations.sendIssueComment(
			"user",
			"ada",
			workspaceId,
			issue.id,
			{ text: "Same old words" },
		);
		const [call] = await db
			.select({ id: schema.backgroundCall.id })
			.from(schema.backgroundCall)
			.where(eq(schema.backgroundCall.conversationId, conversationId));
		if (!call) throw new Error("background call missing");
		const base = {
			role: "user" as const,
			content: "Same old words",
			timestamp: Date.now(),
		};
		await db.insert(schema.inbox).values([
			{
				conversationId,
				message: base,
				model: "faux/faux-1",
				thinkingLevel: "off",
				issueCommentOrigin: {
					workspaceId,
					issueId: issue.id,
					authorKind: "user",
					authorId: "ada",
					publicMessageId: comment.id,
					publicReplyToId: null,
				},
				wake: true,
			},
			{
				conversationId,
				message: base,
				model: "faux/faux-1",
				thinkingLevel: "off",
				backgroundCallId: call.id,
				wake: true,
			},
			{
				conversationId,
				message: base,
				model: "faux/faux-1",
				thinkingLevel: "off",
				wake: true,
			},
		]);
		await conversations.requeue();
		await waitFor(() => captured, Boolean);
		const seen = captured as NonNullable<typeof captured>;
		expect(seen.inputs.map((input) => input.source.kind)).toEqual([
			"human_comment",
			"background_call",
			"legacy",
		]);
		expect(seen.inputs[0].source).toMatchObject({
			kind: "human_comment",
			authority: "human",
			authorKind: "user",
			authorId: "ada",
			publicMessageId: comment.id,
			scope: {
				workspaceId,
				issueId: issue.id,
				conversationId,
				agentId: "plain",
			},
		});
		expect(seen.inputs[1].source).toMatchObject({
			kind: "background_call",
			authority: "system",
			backgroundCallId: call.id,
			toolName: "crunch",
			scope: {
				workspaceId,
				issueId: issue.id,
				conversationId,
				agentId: "plain",
			},
		});
		expect(seen.inputs[2].source).toMatchObject({
			kind: "legacy",
			authority: "unknown",
			reason: "missing_source",
		});
		expect(seen.recovery.gaps).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					kind: "legacy_input",
					reason: "missing_source",
					messageId: seen.inputs[2].messageId,
				}),
			]),
		);
		expect(
			seen.messages
				.map((message) => JSON.stringify(message))
				.filter((text) => text.includes("Same old words")),
		).toHaveLength(3);
	}, 20_000);

	it("treats pre-upgrade history as a verifiable gap instead of guessing inputs, while keeping old messages and Questions usable", async () => {
		const workspaceId = await workspace();
		const firstIssue = await createIssue("user", "owner", workspaceId, {
			title: "Old task",
		});
		const secondIssue = await createIssue("user", "owner", workspaceId, {
			title: "Old question",
		});
		let failed = false;
		let asked = false;
		const captured = new Map<
			string,
			{
				inputs: RunHandle["inputs"];
				recovery: RunHandle["recovery"];
				messages: unknown[];
			}
		>();
		stopWorker = await conversations.serveRuns(async (run) => {
			const content = contentOf(run);
			if (content.includes("Old task") && !failed) {
				failed = true;
				throw new Error("old failure");
			}
			if (content.includes("Old task")) {
				captured.set(run.conversationId, {
					inputs: run.inputs,
					recovery: run.recovery,
					messages: run.transcript.messages.map((m) => m.message),
				});
				await run.save(fauxAssistantMessage("legacy recovered"));
				await run.finish();
				return;
			}
			if (content.includes("Ask legacy") && !asked) {
				asked = true;
				await run.save(
					fauxAssistantMessage(
						[
							{
								type: "toolCall",
								id: "ask-legacy",
								name: "ask_user",
								arguments: { question: "Legacy question?" },
							},
						],
						{ stopReason: "toolUse" },
					),
				);
				await run.finish(undefined, { question: true });
				return;
			}
			if (content.includes("Legacy answer")) {
				captured.set(run.conversationId, {
					inputs: run.inputs,
					recovery: run.recovery,
					messages: run.transcript.messages.map((m) => m.message),
				});
				await run.save(fauxAssistantMessage("old question answered"));
				await run.finish();
				return;
			}
			await run.save(fauxAssistantMessage("ok"));
			await run.finish();
		});
		const first = await commentToAgents(conversations, {
			actorId: "owner",
			workspaceId: workspaceId,
			submissionId: "old-task",
			issueId: firstIssue.id,
			instruction: "Old task",
			agentIds: ["plain"],
		});
		const a1 = first.executions[0].conversationId;
		await waitFor(
			() => conversations.get("owner", a1),
			(view) => view?.status === "failed",
		);
		const [oldInput] = await db
			.select({ id: schema.message.id })
			.from(schema.message)
			.where(eq(schema.message.conversationId, a1))
			.orderBy(schema.message.id);
		if (!oldInput) throw new Error("old input missing");
		// emulate rows written before inputs recorded sources and round boundaries
		await db
			.update(schema.message)
			.set({
				inputSource: null,
				inputRoundId: null,
				inputBatchId: null,
				inputBatchKind: null,
			})
			.where(eq(schema.message.conversationId, a1));
		await db
			.update(schema.conversation)
			.set({
				inputRoundId: null,
				inputUnknowns: null,
				inputRecordedActions: null,
			})
			.where(eq(schema.conversation.id, a1));
		await conversations.retry("owner", a1);
		await waitFor(() => captured.get(a1), Boolean);
		const oldRun = captured.get(a1) as NonNullable<
			ReturnType<typeof captured.get>
		>;
		expect(oldRun.inputs).toEqual([]);
		expect(oldRun.recovery.gaps).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					kind: "legacy_input",
					reason: "pre_upgrade_message",
					messageId: oldInput.id,
				}),
			]),
		);
		expect(
			oldRun.messages
				.map((message) => JSON.stringify(message))
				.filter((text) => text.includes("Old task")),
		).toHaveLength(1);
		expect(
			(
				await conversations.listIssueComments(
					"user",
					"viewer",
					workspaceId,
					firstIssue.id,
				)
			).comments.some((c) => c.text === "legacy recovered"),
		).toBe(true);

		// an old pending Question is still answered through its stable record and wakes its execution
		const second = await commentToAgents(conversations, {
			actorId: "owner",
			workspaceId: workspaceId,
			submissionId: "old-question",
			issueId: secondIssue.id,
			instruction: "Ask legacy",
			agentIds: ["plain"],
		});
		const a2 = second.executions[0].conversationId;
		const waiting = await waitFor(
			() =>
				conversations.listIssueComments(
					"user",
					"viewer",
					workspaceId,
					secondIssue.id,
				),
			(page) => page.questions.some((q) => q.status === "pending"),
		);
		const question = waiting.questions.find((q) => q.status === "pending");
		if (!question) throw new Error("old question missing");
		await db
			.update(schema.message)
			.set({
				inputSource: null,
				inputRoundId: null,
				inputBatchId: null,
				inputBatchKind: null,
			})
			.where(eq(schema.message.conversationId, a2));
		await db
			.update(schema.conversation)
			.set({
				inputRoundId: null,
				inputUnknowns: null,
				inputRecordedActions: null,
			})
			.where(eq(schema.conversation.id, a2));
		await conversations.answerIssueQuestion(
			"owner",
			workspaceId,
			secondIssue.id,
			question.id,
			{ text: "Legacy answer" },
		);
		await waitFor(() => captured.get(a2), Boolean);
		const answered = captured.get(a2) as NonNullable<
			ReturnType<typeof captured.get>
		>;
		expect(answered.inputs).toHaveLength(1);
		expect(answered.inputs[0].source).toMatchObject({
			kind: "question_answer",
			authority: "human",
			questionId: question.id,
		});
		expect(answered.recovery.question).toMatchObject({
			id: question.id,
			question: "Legacy question?",
			status: "answered",
		});
	}, 25_000);

	it("continues a pending Question through its source execution and keeps the old shared root from running", async () => {
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Pick a tier",
		});
		const seen: {
			replyToId: number | null;
			text: string;
			origin?: IssueCommentOrigin | null;
		}[] = [];
		stopWorker = await conversations.serveRuns(async (run) => {
			const last = run.transcript.messages.at(-1);
			seen.push({
				replyToId:
					last?.message.role === "user"
						? ((last.message as { replyToId?: number }).replyToId ?? null)
						: null,
				text: String(
					last?.message.role === "user"
						? typeof last.message.content === "string"
							? last.message.content
							: "content"
						: "",
				),
				origin: last?.issueCommentOrigin,
			});
			if (seen.length === 1) {
				await run.save(
					fauxAssistantMessage(
						[
							{ type: "text", text: "I need one decision." },
							{
								type: "toolCall",
								id: "call-ask",
								name: "ask_user",
								arguments: {
									question: "Which tier?",
									suggestions: ["Starter", "Team"],
								},
							},
						],
						{ stopReason: "toolUse" },
					),
				);
				await run.finish(undefined, { question: true });
			} else {
				await run.save(fauxAssistantMessage("Starter it is"));
				await run.finish();
			}
		});

		const handed = await commentToAgents(conversations, {
			actorId: "ada",
			workspaceId: workspaceId,
			submissionId: "pick-tier",
			issueId: issue.id,
			instruction: "@plain which tier?",
			agentIds: ["plain"],
		});
		const assigned = {
			conversationId: handed.executions[0].conversationId,
			commentConversationId: handed.commentConversationId,
		};
		const waiting = await waitFor(
			() =>
				conversations.listIssueComments(
					"user",
					"viewer",
					workspaceId,
					issue.id,
				),
			(page) =>
				page.executions.some((e) => e.awaitingReply) &&
				page.comments.some((c) => c.authorKind === "agent"),
		);
		const question = waiting.comments.find((c) => c.authorKind === "agent");
		expect(question?.sourceConversationId).toBe(assigned.conversationId);
		expect(JSON.stringify(question?.message)).toContain("Which tier?");
		const questionRecordId = waiting.questions.find(
			(q) => q.publicMessageId === question?.id,
		)?.id;
		expect(questionRecordId).toBeTruthy();
		const executionQuestion = (
			await conversations.get("owner", assigned.conversationId)
		)?.messages.find(
			(m) =>
				m.message.role === "assistant" &&
				JSON.stringify(m.message).includes("Which tier?"),
		);
		expect(executionQuestion).toBeDefined();

		// answer by replying to the Question without mentioning any Agent
		await conversations.sendIssueComment(
			"user",
			"owner",
			workspaceId,
			issue.id,
			{
				text: "Starter",
				replyToId: question?.id,
			},
		);
		const answered = await waitFor(
			() =>
				conversations.listIssueComments(
					"user",
					"viewer",
					workspaceId,
					issue.id,
				),
			(page) =>
				page.comments.some(
					(c) => c.authorKind === "agent" && c.text === "Starter it is",
				),
		);
		expect(seen).toHaveLength(2);
		const answerRow = await db
			.select({ id: schema.message.id, replyToId: schema.message.replyToId })
			.from(schema.message)
			.where(
				and(
					eq(schema.message.conversationId, assigned.conversationId),
					sql`${schema.message.message}->>'content' = 'Starter'`,
				),
			);
		expect(answerRow).toEqual([
			{ id: expect.any(Number), replyToId: executionQuestion?.id },
		]);
		const answer = answered.comments.find((c) => c.text === "Starter");
		expect(answered.comments.filter((c) => c.text === "Starter")).toHaveLength(
			1,
		);
		expect(seen[1].origin).toMatchObject({
			workspaceId,
			issueId: issue.id,
			authorKind: "user",
			authorId: "owner",
			publicMessageId: answer?.id,
			publicReplyToId: question?.id,
			questionId: questionRecordId,
		});
		// the public reply target is the Question comment, not the execution message it came from
		expect(seen[1].origin?.publicReplyToId).not.toBe(executionQuestion?.id);
		expect(answered.executions.every((e) => !e.awaitingReply)).toBe(true);

		// the old shared comment root cannot run or retry
		await expect(
			conversations.retry("owner", assigned.commentConversationId),
		).rejects.toMatchObject({ code: "not_executable" });
		await expect(
			conversations.send("owner", {
				conversationId: assigned.commentConversationId,
				text: "run?",
				wakeAgent: true,
			}),
		).rejects.toMatchObject({ code: "not_executable" });
		// ordinary comment still writes only the shared stream and starts nothing
		await conversations.sendIssueComment(
			"user",
			"owner",
			workspaceId,
			issue.id,
			{ text: "just a note" },
		);
		expect(seen).toHaveLength(2);
	}, 15_000);

	it("records one public origin for each Agent woken by a multi-Agent mention without mixing execution ids", async () => {
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Both Agents",
		});
		const seen = new Map<string, IssueCommentOrigin | null | undefined>();
		stopWorker = await conversations.serveRuns(async (run) => {
			const last = run.transcript.messages.at(-1);
			seen.set(run.conversationId, last?.issueCommentOrigin);
			await run.save(fauxAssistantMessage("done"));
			await run.finish();
		});
		const started = await conversations.sendIssueComment(
			"user",
			"owner",
			workspaceId,
			issue.id,
			{
				submissionId: "origin-start-both",
				text: "Start both",
				mentions: [
					{ actorKind: "agent", actorId: "plain" },
					{ actorKind: "agent", actorId: "other" },
				],
			},
		);
		expect(started.targets).toHaveLength(2);
		const executionIds = started.targets.map((target) => target.conversationId);
		const replies = () =>
			conversations.listIssueComments("user", "owner", workspaceId, issue.id);
		await waitFor(
			replies,
			(page) =>
				page.comments.filter(
					(comment) =>
						comment.authorKind === "agent" && comment.text === "done",
				).length === 2,
		);
		seen.clear();
		const parent = await conversations.sendIssueComment(
			"user",
			"ada",
			workspaceId,
			issue.id,
			{ text: "Original constraint" },
		);
		const trigger = await conversations.sendIssueComment(
			"user",
			"ada",
			workspaceId,
			issue.id,
			{
				text: "Check both",
				replyToId: parent.id,
				mentions: [
					{ actorKind: "agent", actorId: "plain" },
					{ actorKind: "agent", actorId: "other" },
				],
			},
		);
		const page = await waitFor(
			replies,
			(value) =>
				value.comments.filter(
					(comment) =>
						comment.authorKind === "agent" && comment.text === "done",
				).length === 4,
		);
		expect(seen.size).toBe(2);
		const expected = {
			workspaceId,
			issueId: issue.id,
			authorKind: "user",
			authorId: "ada",
			publicMessageId: trigger.id,
			publicReplyToId: parent.id,
		};
		for (const conversationId of executionIds) {
			expect(seen.get(conversationId)).toEqual(expected);
			const execution = await conversations.get("owner", conversationId);
			const input = execution?.messages.find(
				(message) =>
					message.message.role === "user" &&
					message.message.content === "Check both",
			);
			expect(input?.id).toBeDefined();
			expect(input?.id).not.toBe(trigger.id);
		}
		expect(
			page.comments.filter((comment) => comment.text === "Check both"),
		).toHaveLength(1);
		expect(
			page.comments.filter(
				(comment) =>
					comment.authorKind === "agent" &&
					comment.text === "done" &&
					comment.sourceConversationId,
			),
		).toHaveLength(4);
	}, 15_000);

	it("lets a first @ mention enable Agent-to-Agent delivery under the same Sponsor and the existing budget", async () => {
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Mention enables peers",
		});
		stopWorker = await conversations.serveRuns(async (run) => {
			await run.save(fauxAssistantMessage("ok"));
			await run.finish();
		});
		const started = await conversations.sendIssueComment(
			"user",
			"owner",
			workspaceId,
			issue.id,
			{
				submissionId: "mention-pair",
				text: "@plain @other start",
				mentions: [
					{ actorKind: "agent", actorId: "plain" },
					{ actorKind: "agent", actorId: "other" },
				],
			},
		);
		const plain = started.targets.find((target) => target.agentId === "plain")
			?.conversationId as string;
		const other = started.targets.find((target) => target.agentId === "other")
			?.conversationId as string;
		for (const id of [plain, other])
			await waitFor(
				() => conversations.get("owner", id),
				(view) => !!view && view.status !== "running",
			);
		const first = await conversations.sendIssueAgentMessage(plain, {
			deliveryKey: "mention-peer-0",
			kind: "ask",
			to: "other",
			body: "Please check the export",
		});
		expect(first).toMatchObject({
			kind: "ask",
			fromAgentId: "plain",
			toAgentId: "other",
			status: "delivered",
		});
		await waitFor(
			() => conversations.get("owner", other),
			(view) =>
				!!view &&
				view.messages.some((message) =>
					JSON.stringify(message.message).includes("Please check the export"),
				),
		);
		for (let i = 1; i < 8; i++)
			await conversations.sendIssueAgentMessage(plain, {
				deliveryKey: `mention-peer-${i}`,
				kind: "ask",
				to: "other",
				body: `question ${i}`,
			});
		await expect(
			conversations.sendIssueAgentMessage(plain, {
				deliveryKey: "mention-peer-8",
				kind: "ask",
				to: "other",
				body: "too many",
			}),
		).rejects.toMatchObject({ code: "agent_delivery_limit" });
	}, 20_000);

	it("withdraws the old public Question on Retry and publishes the new one once without another execution root", async () => {
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Retry the question",
		});
		let calls = 0;
		const questions = ["First question?", "Second question?"];
		stopWorker = await conversations.serveRuns(async (run) => {
			const prompt = calls++ === 0 ? questions[0] : questions[1];
			await run.save(
				fauxAssistantMessage(
					[
						{
							type: "toolCall",
							id: `call-ask-${calls}`,
							name: "ask_user",
							arguments: { question: prompt, suggestions: ["A", "B"] },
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
			submissionId: "retry-question",
			issueId: issue.id,
			instruction: "@plain ask",
			agentIds: ["plain"],
		});
		const assigned = { conversationId: handed.executions[0].conversationId };
		const first = await waitFor(
			() =>
				conversations.listIssueComments(
					"user",
					"viewer",
					workspaceId,
					issue.id,
				),
			(page) =>
				page.executions.some((e) => e.awaitingReply) &&
				page.comments.some((c) =>
					JSON.stringify(c.message).includes("First question?"),
				),
		);
		expect(first.comments.filter((c) => c.authorKind === "agent")).toHaveLength(
			1,
		);

		expect(await conversations.retry("owner", assigned.conversationId)).toBe(
			true,
		);
		const second = await waitFor(
			() =>
				conversations.listIssueComments(
					"user",
					"viewer",
					workspaceId,
					issue.id,
				),
			(page) =>
				page.executions.some((e) => e.awaitingReply) &&
				page.comments.some((c) =>
					JSON.stringify(c.message).includes("Second question?"),
				),
		);
		const agentComments = second.comments.filter(
			(c) => c.authorKind === "agent",
		);
		expect(agentComments).toHaveLength(1);
		expect(JSON.stringify(agentComments[0].message)).toContain(
			"Second question?",
		);
		expect(JSON.stringify(second.comments)).not.toContain("First question?");
		const roots = await db
			.select({ id: schema.conversation.id })
			.from(schema.conversation)
			.where(
				and(
					eq(schema.conversation.issueId, issue.id),
					eq(schema.conversation.purpose, "issue_execution"),
				),
			);
		expect(roots).toHaveLength(1);
	}, 15_000);

	it("makes concurrent first delegation and its retry publish one instruction and create one execution root", async () => {
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Start once",
		});
		const seen: RunHandle[] = [];
		stopWorker = await conversations.serveRuns(async (run) => {
			seen.push(run);
			await run.save(fauxAssistantMessage("on it"));
			await run.finish();
		});
		const input = {
			actorId: "owner",
			workspaceId,
			submissionId: "start-once",
			issueId: issue.id,
			instruction: "Start once",
			agentIds: ["plain"],
		};
		const [first, second] = await Promise.all([
			commentToAgents(conversations, input),
			commentToAgents(conversations, input),
		]);
		expect(second).toEqual(first);
		const conversationId = first.executions[0].conversationId;
		await waitFor(
			() => conversations.get("owner", conversationId),
			(v) => v?.status === "idle" && v.messages.length >= 2,
		);
		// a retry after the Run finished still adds neither a root nor another public instruction
		const retried = await commentToAgents(conversations, input);
		expect(retried).toEqual(first);
		const page = await conversations.listIssueComments(
			"user",
			"owner",
			workspaceId,
			issue.id,
		);
		expect(
			page.comments.filter(
				(c) => c.authorKind === "user" && c.text === "Start once",
			),
		).toHaveLength(1);
		const roots = await db
			.select({ id: schema.conversation.id })
			.from(schema.conversation)
			.where(
				and(
					eq(schema.conversation.issueId, issue.id),
					eq(schema.conversation.purpose, "issue_execution"),
				),
			);
		expect(roots).toHaveLength(1);
		expect(seen).toHaveLength(1);

		// concurrent first ordinary comments share one comment root and both survive
		const other = await createIssue("user", "owner", workspaceId, {
			title: "Comments first",
		});
		const [one, two] = await Promise.all([
			conversations.sendIssueComment("user", "ada", workspaceId, other.id, {
				text: "one",
			}),
			conversations.sendIssueComment("user", "ada", workspaceId, other.id, {
				text: "two",
			}),
		]);
		expect(one.conversationId).toBe(two.conversationId);
		const otherPage = await conversations.listIssueComments(
			"user",
			"owner",
			workspaceId,
			other.id,
		);
		expect(otherPage.comments.map((c) => c.text).sort()).toEqual([
			"one",
			"two",
		]);
		const otherRoots = await db
			.select({ id: schema.conversation.id })
			.from(schema.conversation)
			.where(
				and(
					eq(schema.conversation.issueId, other.id),
					eq(schema.conversation.purpose, "issue_comments"),
				),
			);
		expect(otherRoots).toHaveLength(1);
	}, 15_000);

	it("recovers a committed wake input left idle by a crash before enqueueing", async () => {
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Recover",
		});
		const runs: string[] = [];
		stopWorker = await conversations.serveRuns(async (run) => {
			runs.push(run.conversationId);
			await run.save(
				fauxAssistantMessage(runs.length === 1 ? "initial" : "recovered"),
			);
			await run.finish();
		});
		const handed = await commentToAgents(conversations, {
			actorId: "owner",
			workspaceId: workspaceId,
			submissionId: "recover-initial",
			issueId: issue.id,
			instruction: "first",
			agentIds: ["plain"],
		});
		const conversationId = handed.executions[0].conversationId;
		await waitFor(
			() => conversations.get("owner", conversationId),
			(v) => v?.status === "idle" && v.messages.length >= 2,
		);
		// the durable state a crash between the commit and the enqueue leaves behind
		await db.insert(schema.inbox).values({
			conversationId,
			message: {
				role: "user",
				content: "recover me",
				timestamp: Date.now(),
				_threadAuthor: {
					actorKind: "user",
					actorId: "owner",
					mentions: [],
				},
			},
			model: "faux/faux-1",
			thinkingLevel: "off",
			wake: true,
		});
		await conversations.requeue();
		const page = await waitFor(
			() =>
				conversations.listIssueComments("user", "owner", workspaceId, issue.id),
			(p) => p.comments.some((c) => c.text === "recovered"),
		);
		expect(page.comments.find((c) => c.text === "recovered")?.authorKind).toBe(
			"agent",
		);
		expect(runs).toHaveLength(2);
	}, 15_000);

	it("invalidates execution roots for good on Agent removal, Sponsor revocation and archive", async () => {
		const workspaceId = await workspace();
		await addUser("bob", "bob@x.io");
		await addUserMember("owner", workspaceId, {
			email: "bob@x.io",
			role: "editor",
		});
		await addAgentMember("owner", workspaceId, {
			agentId: "other",
			role: "editor",
			sponsorUserId: "bob",
		});
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Revocable",
		});
		const runsSeen: RunHandle[] = [];
		stopWorker = await conversations.serveRuns(async (run) => {
			runsSeen.push(run);
			await run.save(fauxAssistantMessage("ok"));
			await run.finish();
		});
		const handed = await commentToAgents(conversations, {
			actorId: "owner",
			workspaceId: workspaceId,
			submissionId: "revocable-initial",
			issueId: issue.id,
			instruction: "Work",
			agentIds: ["plain"],
		});
		const assigned = { conversationId: handed.executions[0].conversationId };
		await waitFor(
			() => conversations.get("owner", assigned.conversationId),
			(v) => v?.status === "idle" && v.messages.length >= 2,
		);
		await conversations.sendIssueComment("user", "ada", workspaceId, issue.id, {
			text: "history stays",
		});

		// removing the Agent revokes its root; re-adding it does not revive or continue it
		await removeMember("owner", workspaceId, {
			actorKind: "agent",
			actorId: "plain",
		});
		expect(await conversations.detachAgent(workspaceId, "plain")).toBe(1);
		let page = await conversations.listIssueComments(
			"user",
			"viewer",
			workspaceId,
			issue.id,
		);
		expect(page.executions).toEqual([]);
		expect(page.comments.map((c) => c.text)).toContain("history stays");
		await addAgentMember("owner", workspaceId, {
			agentId: "plain",
			role: "editor",
		});
		page = await conversations.listIssueComments(
			"user",
			"viewer",
			workspaceId,
			issue.id,
		);
		expect(page.executions).toEqual([]);
		await conversations.sendIssueComment("user", "ada", workspaceId, issue.id, {
			text: "@plain are you back?",
			mentions: [{ actorKind: "agent", actorId: "plain" }],
		});
		expect(
			await db
				.select({ id: schema.inbox.id })
				.from(schema.inbox)
				.where(eq(schema.inbox.conversationId, assigned.conversationId)),
		).toEqual([]);
		const revived = await commentToAgents(conversations, {
			actorId: "owner",
			workspaceId: workspaceId,
			submissionId: "revocable-revived",
			issueId: issue.id,
			instruction: "Again",
			agentIds: ["plain"],
		});
		expect(revived.executions[0].conversationId).not.toBe(
			assigned.conversationId,
		);
		const old = await db
			.select({ revokedAt: schema.conversation.revokedAt })
			.from(schema.conversation)
			.where(eq(schema.conversation.id, assigned.conversationId));
		expect(old[0].revokedAt).not.toBeNull();

		// revoking the Sponsor invalidates its Agent's execution for good
		const sponsoredIssue = await createIssue("user", "owner", workspaceId, {
			title: "Sponsored",
		});
		const sponsoredHandoff = await commentToAgents(conversations, {
			actorId: "owner",
			workspaceId: workspaceId,
			submissionId: "sponsored",
			issueId: sponsoredIssue.id,
			instruction: "Work",
			agentIds: ["other"],
		});
		const sponsored = {
			conversationId: sponsoredHandoff.executions[0].conversationId,
		};
		await waitFor(
			() => conversations.get("bob", sponsored.conversationId),
			(v) => v?.status === "idle" && v.messages.length >= 2,
		);
		// the Sponsor's own Tools are never loaded for a Workspace execution
		const sponsoredRun = runsSeen.find(
			(run) => run.conversationId === sponsored.conversationId,
		);
		expect(sponsoredRun).toMatchObject({
			scenario: "workspace",
			personalTools: false,
		});
		expect(sponsoredRun?.personalMcp).toBeUndefined();
		expect(personalMcpDirectoryReads).toBe(0);
		await updateMemberRole("owner", workspaceId, {
			actorKind: "user",
			actorId: "bob",
			role: "viewer",
		});
		expect(
			(
				await conversations.listIssueComments(
					"user",
					"viewer",
					workspaceId,
					sponsoredIssue.id,
				)
			).executions,
		).toEqual([]);
		const revokedSponsor = await db
			.select({ revokedAt: schema.conversation.revokedAt })
			.from(schema.conversation)
			.where(eq(schema.conversation.id, sponsored.conversationId));
		expect(revokedSponsor[0].revokedAt).not.toBeNull();
		await updateMemberRole("owner", workspaceId, {
			actorKind: "user",
			actorId: "bob",
			role: "editor",
		});
		expect(
			(
				await conversations.listIssueComments(
					"user",
					"viewer",
					workspaceId,
					sponsoredIssue.id,
				)
			).executions,
		).toEqual([]);

		// archiving invalidates executions; unarchiving does not bring them back
		const archiveIssue = await createIssue("user", "owner", workspaceId, {
			title: "Archive",
		});
		const archivedHandoff = await commentToAgents(conversations, {
			actorId: "owner",
			workspaceId: workspaceId,
			submissionId: "archive-root",
			issueId: archiveIssue.id,
			instruction: "Work",
			agentIds: ["plain"],
		});
		const archived = {
			conversationId: archivedHandoff.executions[0].conversationId,
		};
		await waitFor(
			() => conversations.get("owner", archived.conversationId),
			(v) => v?.status === "idle" && v.messages.length >= 2,
		);
		await archiveWorkspace("owner", workspaceId);
		expect(
			(
				await conversations.listIssueComments(
					"user",
					"viewer",
					workspaceId,
					archiveIssue.id,
				)
			).executions,
		).toEqual([]);
		const archivedRow = await db
			.select({ revokedAt: schema.conversation.revokedAt })
			.from(schema.conversation)
			.where(eq(schema.conversation.id, archived.conversationId));
		expect(archivedRow[0].revokedAt).not.toBeNull();
		await unarchiveWorkspace("owner", workspaceId);
		expect(
			(
				await conversations.listIssueComments(
					"user",
					"viewer",
					workspaceId,
					archiveIssue.id,
				)
			).executions,
		).toEqual([]);
	}, 15_000);

	it("mirrors only content-free events to the shared comment stream, never model deltas", async () => {
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Stream safely",
		});
		const sharedId = await conversations.ensureIssueConversation(
			"owner",
			workspaceId,
			issue.id,
		);
		stopWorker = await conversations.serveRuns(async (run) => {
			await run.stream({
				type: "delta",
				kind: "thinking",
				index: 0,
				delta: "SECRET_THINKING",
			});
			await run.stream({
				type: "delta",
				kind: "text",
				index: 0,
				delta: "SECRET_DELTA",
			});
			await run.save(fauxAssistantMessage("public reply"));
			await run.finish();
		});
		const aborted = new AbortController();
		const sse = await conversations.subscribe(
			"viewer",
			sharedId,
			aborted.signal,
		);
		if (!sse) throw new Error("expected the shared comment stream");
		const reader = sse.getReader();
		const chunks: string[] = [];
		const reading = (async () => {
			try {
				for (;;) {
					const { done, value } = await reader.read();
					if (done) break;
					chunks.push(new TextDecoder().decode(value));
					if (chunks.join("").includes('"type":"end"')) break;
				}
			} catch {}
		})();
		await commentToAgents(conversations, {
			actorId: "ada",
			workspaceId: workspaceId,
			submissionId: "stream-safely",
			issueId: issue.id,
			instruction: "@plain stream",
			agentIds: ["plain"],
		});
		await waitFor(
			() =>
				conversations.listIssueComments(
					"user",
					"viewer",
					workspaceId,
					issue.id,
				),
			(page) => page.comments.some((c) => c.text === "public reply"),
		);
		await Promise.race([
			reading,
			new Promise((resolve) => setTimeout(resolve, 1000)),
		]);
		aborted.abort();
		await reading;
		const text = chunks.join("");
		expect(text).toContain('"type":"end"');
		expect(text).not.toContain("SECRET_THINKING");
		expect(text).not.toContain("SECRET_DELTA");
	}, 15_000);

	it("refuses generic conversation deletion for Issue shared and execution roots", async () => {
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Delete roots",
		});
		stopWorker = await conversations.serveRuns(async (run) => {
			await run.save(fauxAssistantMessage("kept"));
			await run.finish();
		});
		const handed = await commentToAgents(conversations, {
			actorId: "owner",
			workspaceId: workspaceId,
			submissionId: "delete-roots",
			issueId: issue.id,
			instruction: "Keep history",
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
			(page) => page.comments.some((c) => c.text === "kept"),
		);

		await expect(
			conversations.delete("owner", handed.commentConversationId),
		).rejects.toMatchObject({ code: "forbidden" });
		await expect(
			conversations.delete("owner", executionId),
		).rejects.toMatchObject({ code: "forbidden" });

		const page = await conversations.listIssueComments(
			"user",
			"viewer",
			workspaceId,
			issue.id,
		);
		expect(page.conversationId).toBe(handed.commentConversationId);
		expect(page.comments.map((c) => c.text)).toEqual(
			expect.arrayContaining(["Keep history", "kept"]),
		);
		expect(page.executions.map((e) => e.conversationId)).toEqual([executionId]);
	}, 15_000);

	it("refuses generic message sends to Issue shared and execution roots", async () => {
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Generic send",
		});
		let calls = 0;
		stopWorker = await conversations.serveRuns(async (run) => {
			if (calls++ === 0) {
				await run.save(
					fauxAssistantMessage(
						[
							{
								type: "toolCall",
								id: "call-ask",
								name: "ask_user",
								arguments: { question: "Still pending?" },
							},
						],
						{ stopReason: "toolUse" },
					),
				);
				await run.finish(undefined, { question: true });
				return;
			}
			await run.save(fauxAssistantMessage("answered"));
			await run.finish();
		});
		const handed = await commentToAgents(conversations, {
			actorId: "owner",
			workspaceId: workspaceId,
			submissionId: "generic-send",
			issueId: issue.id,
			instruction: "Ask",
			agentIds: ["plain"],
		});
		const executionId = handed.executions[0].conversationId;
		const waiting = await waitFor(
			() =>
				conversations.listIssueComments("user", "owner", workspaceId, issue.id),
			(page) =>
				page.executions.some((e) => e.awaitingReply) &&
				page.questions.some((q) => q.status === "pending"),
		);
		const question = waiting.questions.find((q) => q.status === "pending");
		if (!question) throw new Error("question missing");

		await expect(
			conversations.send("owner", {
				conversationId: executionId,
				text: "bypass",
			}),
		).rejects.toMatchObject({ code: "not_executable" });
		await expect(
			conversations.send("owner", {
				conversationId: handed.commentConversationId,
				text: "bypass shared",
			}),
		).rejects.toMatchObject({ code: "not_executable" });

		const after = await conversations.listIssueComments(
			"user",
			"owner",
			workspaceId,
			issue.id,
		);
		expect(after.executions[0]?.awaitingReply).toBe(true);
		expect(after.questions.find((q) => q.id === question.id)?.status).toBe(
			"pending",
		);
		// the Question stays answerable after the refused generic sends
		await conversations.answerIssueQuestion(
			"owner",
			workspaceId,
			issue.id,
			question.id,
			{ text: "Yes" },
		);
		await waitFor(
			() =>
				conversations.listIssueComments("user", "owner", workspaceId, issue.id),
			(page) => page.comments.some((c) => c.text === "answered"),
		);
	}, 15_000);

	it("never opens an Attachment of a hidden message through the shared comment root", async () => {
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Hidden attachment",
		});
		const sharedId = await conversations.ensureIssueConversation(
			"owner",
			workspaceId,
			issue.id,
		);
		const hiddenName = await conversations.upload(
			"ada",
			sharedId,
			"chart.png",
			stream("hidden bytes"),
		);
		const [hidden] = await db
			.insert(schema.message)
			.values({
				conversationId: sharedId,
				message: {
					role: "toolResult",
					toolCallId: "call-hidden",
					toolName: "attach",
					content: [{ type: "text", text: "Attached chart.png" }],
					isError: false,
					timestamp: Date.now(),
				},
				model: "faux/faux-1",
				thinkingLevel: "off",
			})
			.returning({ id: schema.message.id });
		await db
			.update(schema.attachment)
			.set({ messageId: hidden.id })
			.where(
				and(
					eq(schema.attachment.conversationId, sharedId),
					eq(schema.attachment.name, hiddenName?.name as string),
				),
			);
		expect(
			await conversations.openFile(
				"viewer",
				sharedId,
				hiddenName?.name as string,
			),
		).toEqual({ error: "not_found" });

		const publicName = await conversations.upload(
			"ada",
			sharedId,
			"public.txt",
			stream("public bytes"),
		);
		await conversations.sendIssueComment("user", "ada", workspaceId, issue.id, {
			text: "here",
			attachments: [publicName?.name as string],
		});
		expect(
			await conversations.openFile("viewer", sharedId, "public.txt"),
		).toMatchObject({ file: { name: "public.txt" } });
	}, 15_000);

	it("does not publish an aborted partial reply as a comment or Question", async () => {
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Aborted reply",
		});
		stopWorker = await conversations.serveRuns(async (run) => {
			await run.save(
				fauxAssistantMessage(
					[
						{ type: "text", text: "partial reply" },
						{
							type: "toolCall",
							id: "call-ask",
							name: "ask_user",
							arguments: { question: "Half question?" },
						},
					],
					{ stopReason: "aborted" },
				),
			);
			await run.finish();
		});
		const handed = await commentToAgents(conversations, {
			actorId: "owner",
			workspaceId: workspaceId,
			submissionId: "aborted-reply",
			issueId: issue.id,
			instruction: "Start",
			agentIds: ["plain"],
		});
		const executionId = handed.executions[0].conversationId;
		await waitFor(
			() => conversations.get("owner", executionId),
			(view) =>
				view?.status === "idle" &&
				view.messages.some(
					(m) =>
						m.message.role === "assistant" &&
						JSON.stringify(m.message).includes("partial reply"),
				),
		);
		const page = await conversations.listIssueComments(
			"user",
			"owner",
			workspaceId,
			issue.id,
		);
		expect(page.comments.filter((c) => c.authorKind === "agent")).toEqual([]);
		expect(page.questions).toEqual([]);
		expect(page.executions[0]?.awaitingReply).toBe(false);
	}, 15_000);

	it("leaves old round Subagents, finished Background Calls and old Deliverables out of recovery", async () => {
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Old round facts",
		});
		const recoveries: RunHandle["recovery"][] = [];
		let runs = 0;
		stopWorker = await conversations.serveRuns(async (run) => {
			runs++;
			if (runs === 1) {
				await run.save(fauxAssistantMessage("first round done"));
				await run.finish();
				return;
			}
			recoveries.push(run.recovery);
			await run.save(fauxAssistantMessage("second round done"));
			await run.finish();
		});
		const started = await conversations.sendIssueComment(
			"user",
			"owner",
			workspaceId,
			issue.id,
			{
				submissionId: "old-round-start",
				text: "Start the old round",
				mentions: [{ actorKind: "agent", actorId: "plain" }],
			},
		);
		const executionId = started.targets[0].conversationId;
		await waitFor(
			() => conversations.get("owner", executionId),
			(view) =>
				view?.status === "idle" &&
				view.messages.some(
					(m) =>
						m.message.role === "assistant" &&
						JSON.stringify(m.message).includes("first round done"),
				),
		);
		const view = await conversations.get("owner", executionId);
		const oldMessageId = view?.messages[0]?.id;
		if (oldMessageId === undefined)
			throw new Error("the old round's message is missing");
		const oldAt = new Date(Date.now() - 60_000);
		const [oldSubagent] = await db
			.insert(schema.conversation)
			.values({
				userId: "owner",
				actorId: "owner",
				workspaceId,
				parentId: executionId,
				agentId: "plain",
				title: "Old Subagent",
				createdAt: oldAt,
			})
			.returning({ id: schema.conversation.id });
		await db.insert(schema.subagent).values({
			conversationId: oldSubagent.id,
			toolCallId: "old-subagent-call",
			number: 1,
			brief: "old work",
			outcome: "completed",
			result: "old subagent result",
			createdAt: oldAt,
		});
		await db.insert(schema.backgroundCall).values({
			conversationId: executionId,
			toolCallId: "old-background-call",
			mcpServerId: "slow",
			toolName: "crunch",
			reference: {},
			status: "completed",
			jobId: "old-background-job",
			messageId: oldMessageId,
			startedAt: oldAt,
		});
		await db.insert(schema.issueDeliverable).values({
			workspaceId,
			issueId: issue.id,
			agentId: "plain",
			conversationId: executionId,
			sourceMessageId: oldMessageId,
			deliveryKey: "old-delivery",
			links: [],
			createdAt: oldAt,
		});
		await conversations.sendIssueComment(
			"user",
			"owner",
			workspaceId,
			issue.id,
			{
				submissionId: "new-round-start",
				text: "Report the current round",
				mentions: [{ actorKind: "agent", actorId: "plain" }],
			},
		);
		await waitFor(
			() =>
				conversations.listIssueComments(
					"user",
					"viewer",
					workspaceId,
					issue.id,
				),
			(page) => page.comments.some((c) => c.text === "second round done"),
		);
		expect(recoveries).toHaveLength(1);
		const recovery = recoveries[0];
		expect(recovery.roundId).toBeTruthy();
		expect(recovery.subagents).toEqual([]);
		expect(recovery.backgroundCalls).toEqual([]);
		expect(recovery.deliveries).toEqual([]);
	}, 20_000);

	it("fences a stopped round's late cancellation result from the next human instruction's round", async () => {
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Restart clean",
		});
		const rounds: RunHandle["inputs"][] = [];
		const recoveries: RunHandle["recovery"][] = [];
		let first = true;
		stopWorker = await conversations.serveRuns(async (run) => {
			if (first) {
				first = false;
				await run.backgroundCalls?.start({
					serverId: "slow",
					toolCallId: "bg-stop-round",
					toolName: "crunch",
					reference: {} as never,
				});
				await run.save(fauxAssistantMessage("working"));
				await new Promise<void>((resolve) => {
					if (run.signal.aborted) resolve();
					else
						run.signal.addEventListener("abort", () => resolve(), {
							once: true,
						});
				});
				await run.finish().catch(() => {});
				return;
			}
			rounds.push(run.inputs);
			recoveries.push(run.recovery);
			await run.save(fauxAssistantMessage("new work done"));
			await run.finish();
		});
		const handed = await commentToAgents(conversations, {
			actorId: "owner",
			workspaceId: workspaceId,
			submissionId: "restart-clean",
			issueId: issue.id,
			instruction: "Old work",
			agentIds: ["plain"],
		});
		const executionId = handed.executions[0].conversationId;
		await waitFor(
			() => conversations.get("owner", executionId),
			(view) =>
				view?.status === "running" &&
				view.messages.some((m) => m.message.role === "assistant"),
		);
		await conversations.stop("owner", executionId);
		await waitFor(
			() => conversations.get("owner", executionId),
			(view) => view?.status === "idle",
		);
		// a result of the stopped round arriving late stays fenced from the next human instruction's round
		const [call] = await db
			.select({ id: schema.backgroundCall.id })
			.from(schema.backgroundCall)
			.where(eq(schema.backgroundCall.conversationId, executionId));
		if (!call) throw new Error("background call missing");
		await db.insert(schema.inbox).values({
			conversationId: executionId,
			message: {
				role: "user",
				content: "late cancelled result of the stopped round",
				timestamp: Date.now(),
			},
			model: "faux/faux-1",
			thinkingLevel: "off",
			backgroundCallId: call.id,
			inputSource: {
				kind: "background_call",
				authority: "system",
				scope: {
					workspaceId,
					issueId: issue.id,
					conversationId: executionId,
					agentId: "plain",
				},
				backgroundCallId: call.id,
				mcpServerId: "slow",
				toolName: "crunch",
				status: "cancelled",
			},
			wake: false,
		});
		const trigger = await conversations.sendIssueComment(
			"user",
			"owner",
			workspaceId,
			issue.id,
			{
				text: "New work",
				mentions: [{ actorKind: "agent", actorId: "plain" }],
			},
		);
		await waitFor(
			() =>
				conversations.listIssueComments(
					"user",
					"viewer",
					workspaceId,
					issue.id,
				),
			(page) => page.comments.some((c) => c.text === "new work done"),
		);
		expect(rounds).toHaveLength(1);
		expect(rounds[0]).toHaveLength(1);
		expect(rounds[0][0].source).toMatchObject({
			kind: "human_comment",
			authority: "human",
			authorId: "owner",
			publicMessageId: trigger.id,
		});
		expect(recoveries[0].backgroundCalls).toEqual([]);
		const view = await conversations.get("owner", executionId);
		expect(JSON.stringify(view?.messages)).not.toContain(
			"late cancelled result",
		);
	}, 20_000);

	it("fences a stale worker that lost its job ownership from saving or publishing into the retried Run", async () => {
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Stale worker",
		});
		let releaseOld!: () => void;
		const oldGate = new Promise<void>((resolve) => {
			releaseOld = resolve;
		});
		let oldStarted!: () => void;
		const oldStartedP = new Promise<void>((resolve) => {
			oldStarted = resolve;
		});
		let staleRejected = false;
		let attempt = 0;
		stopWorker = await conversations.serveRuns(
			async (run) => {
				attempt++;
				if (attempt === 1) {
					oldStarted();
					await oldGate;
					await run
						.save(fauxAssistantMessage("stale worker reply"))
						.then(() => {})
						.catch(() => {
							staleRejected = true;
						});
					return;
				}
				await run.save(fauxAssistantMessage("retried reply"));
				await run.finish();
			},
			{ stalledInterval: 200 },
		);
		const handed = await commentToAgents(conversations, {
			actorId: "owner",
			workspaceId: workspaceId,
			submissionId: "stale-worker",
			issueId: issue.id,
			instruction: "Start",
			agentIds: ["plain"],
		});
		const executionId = handed.executions[0].conversationId;
		await oldStartedP;
		const [{ jobId }] = await db
			.select({ jobId: schema.conversation.jobId })
			.from(schema.conversation)
			.where(eq(schema.conversation.id, executionId));
		// its worker's lock lapses: the job is marked failed while that handler goes on
		await db.execute(
			sql`update bullmq.job set lock_token = 'lapsed', locked_until_ms = 1, stalled_marked = true where id = ${jobId}`,
		);
		await waitFor(
			() => conversations.get("owner", executionId),
			(view) => view?.status === "failed",
		);
		await conversations.retry("owner", executionId);
		await waitFor(
			() =>
				conversations.listIssueComments(
					"user",
					"viewer",
					workspaceId,
					issue.id,
				),
			(page) => page.comments.some((c) => c.text === "retried reply"),
		);
		releaseOld();
		await waitFor(() => Promise.resolve(staleRejected), Boolean);
		const page = await conversations.listIssueComments(
			"user",
			"viewer",
			workspaceId,
			issue.id,
		);
		expect(page.comments.map((c) => c.text)).toContain("retried reply");
		expect(page.comments.map((c) => c.text)).not.toContain(
			"stale worker reply",
		);
		const view = await conversations.get("owner", executionId);
		expect(JSON.stringify(view?.messages)).not.toContain("stale worker reply");
		expect(view?.status).toBe("idle");
	}, 20_000);

	it("does not publish a completed reply saved after its root was stopped", async () => {
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Late reply",
		});
		let release!: () => void;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		let started!: () => void;
		const begun = new Promise<void>((resolve) => {
			started = resolve;
		});
		stopWorker = await conversations.serveRuns(async (run) => {
			started();
			await gate;
			await run.save(
				fauxAssistantMessage(
					[
						{ type: "text", text: "late completed" },
						{
							type: "toolCall",
							id: "call-late-ask",
							name: "ask_user",
							arguments: { question: "Late question?" },
						},
					],
					{ stopReason: "toolUse" },
				),
			);
			await run.finish().catch(() => {});
		});
		const handed = await commentToAgents(conversations, {
			actorId: "owner",
			workspaceId: workspaceId,
			submissionId: "late-reply",
			issueId: issue.id,
			instruction: "Start",
			agentIds: ["plain"],
		});
		const executionId = handed.executions[0].conversationId;
		await begun;
		await conversations.stop("owner", executionId);
		release();
		await waitFor(
			() => conversations.get("owner", executionId),
			(view) =>
				view?.status !== "running" &&
				!!view?.messages.some(
					(m) =>
						m.message.role === "assistant" &&
						JSON.stringify(m.message).includes("late completed"),
				),
		);
		const page = await conversations.listIssueComments(
			"user",
			"owner",
			workspaceId,
			issue.id,
		);
		expect(page.comments.filter((c) => c.authorKind === "agent")).toEqual([]);
		expect(page.questions).toEqual([]);
	}, 15_000);

	it("does not publish a completed reply saved after its Workspace was archived", async () => {
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Archived late reply",
		});
		let release!: () => void;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		let started!: () => void;
		const begun = new Promise<void>((resolve) => {
			started = resolve;
		});
		stopWorker = await conversations.serveRuns(async (run) => {
			started();
			await gate;
			await run.save(fauxAssistantMessage("archived late"));
			await run.finish().catch(() => {});
		});
		const handed = await commentToAgents(conversations, {
			actorId: "owner",
			workspaceId: workspaceId,
			submissionId: "archived-late-reply",
			issueId: issue.id,
			instruction: "Start",
			agentIds: ["plain"],
		});
		const executionId = handed.executions[0].conversationId;
		await begun;
		await archiveWorkspace("owner", workspaceId);
		release();
		await waitFor(
			() => conversations.get("owner", executionId),
			(view) =>
				!!view?.messages.some(
					(m) =>
						m.message.role === "assistant" &&
						JSON.stringify(m.message).includes("archived late"),
				),
		);
		const page = await conversations.listIssueComments(
			"user",
			"owner",
			workspaceId,
			issue.id,
		);
		expect(page.comments.filter((c) => c.authorKind === "agent")).toEqual([]);
	}, 15_000);

	it("does not publish a completed reply saved after its Issue was closed", async () => {
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Closed late reply",
		});
		let release!: () => void;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		let started!: () => void;
		const begun = new Promise<void>((resolve) => {
			started = resolve;
		});
		stopWorker = await conversations.serveRuns(async (run) => {
			started();
			await gate;
			await run.save(fauxAssistantMessage("closed late"));
			await run.finish().catch(() => {});
		});
		const handed = await commentToAgents(conversations, {
			actorId: "owner",
			workspaceId: workspaceId,
			submissionId: "closed-late-reply",
			issueId: issue.id,
			instruction: "Start",
			agentIds: ["plain"],
		});
		const executionId = handed.executions[0].conversationId;
		await begun;
		await db
			.update(schema.issue)
			.set({ status: "closed" })
			.where(eq(schema.issue.id, issue.id));
		release();
		await waitFor(
			() => conversations.get("owner", executionId),
			(view) =>
				!!view?.messages.some(
					(m) =>
						m.message.role === "assistant" &&
						JSON.stringify(m.message).includes("closed late"),
				),
		);
		const page = await conversations.listIssueComments(
			"user",
			"owner",
			workspaceId,
			issue.id,
		);
		expect(page.comments.filter((c) => c.authorKind === "agent")).toEqual([]);
	}, 15_000);

	it("includes a public Question body in the comment text", async () => {
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Question text",
		});
		stopWorker = await conversations.serveRuns(async (run) => {
			await run.save(
				fauxAssistantMessage(
					[
						{ type: "text", text: "I need one decision." },
						{
							type: "toolCall",
							id: "call-ask",
							name: "ask_user",
							arguments: {
								question: "Which tier should we charge?",
								suggestions: ["Starter", "Team"],
							},
						},
					],
					{ stopReason: "toolUse" },
				),
			);
			await run.finish(undefined, { question: true });
		});
		await commentToAgents(conversations, {
			actorId: "owner",
			workspaceId: workspaceId,
			submissionId: "question-text",
			issueId: issue.id,
			instruction: "Ask",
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
			(value) => value.comments.some((c) => c.authorKind === "agent"),
		);
		const question = page.comments.find((c) => c.authorKind === "agent");
		expect(question?.text).toContain("I need one decision.");
		expect(question?.text).toContain("Which tier should we charge?");
		expect(JSON.stringify(question?.message)).toContain("ask_user");
	}, 15_000);

	it("renames concurrent same-name Attachments published to the shared comment root", async () => {
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Concurrent attachments",
		});
		let arrived = 0;
		let bothArrived!: () => void;
		const both = new Promise<void>((resolve) => {
			bothArrived = resolve;
		});
		let release!: () => void;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		let settled = 0;
		let allSettled!: () => void;
		const handlersDone = new Promise<void>((resolve) => {
			allSettled = resolve;
		});
		const errors: unknown[] = [];
		stopWorker = await conversations.serveRuns(async (run) => {
			arrived++;
			if (arrived === 2) bothArrived();
			await gate;
			try {
				const attached = await run.attach("report.txt", stream("report"));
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
				await run.save(
					fauxAssistantMessage(`reply ${run.agentMember?.id ?? ""}`),
				);
				await run.finish();
			} catch (error) {
				errors.push(error);
				throw error;
			} finally {
				settled++;
				if (settled === 2) allSettled();
			}
		});
		const handed = await commentToAgents(conversations, {
			actorId: "owner",
			workspaceId: workspaceId,
			submissionId: "concurrent-attachments",
			issueId: issue.id,
			instruction: "Both attach",
			agentIds: ["plain", "other"],
		});
		await both;
		const client = new PgClient({ connectionString: process.env.DATABASE_URL });
		const observer = new PgClient({
			connectionString: process.env.DATABASE_URL,
		});
		await client.connect();
		await observer.connect();
		try {
			await client.query("begin");
			const seedId = crypto.randomUUID();
			await client.query(
				`insert into library_file (id, user_id, workspace_id, name, size, key, origin, scope)
				 values ($1, 'owner', $2, 'report.txt', 6, $3, 'agent', 'library')`,
				[seedId, workspaceId, `files/${seedId}`],
			);
			await client.query(
				`insert into attachment (conversation_id, file_id, name, message_id)
				 values ($1, $2, 'report.txt', null)`,
				[handed.commentConversationId, seedId],
			);
			release();
			const until = Date.now() + 5000;
			let waiting = 0;
			while (Date.now() < until) {
				const rows = await observer.query<{ n: number }>(
					`select count(*)::int as n from pg_stat_activity
					 where datname = current_database() and state = 'active'
					   and wait_event_type = 'Lock' and pid <> pg_backend_pid()`,
				);
				waiting = rows.rows[0]?.n ?? 0;
				if (waiting >= 2) break;
				await new Promise((resolve) => setTimeout(resolve, 20));
			}
			expect(waiting).toBeGreaterThanOrEqual(2);
			await client.query("commit");
			await Promise.race([
				handlersDone,
				new Promise((_, reject) =>
					setTimeout(() => reject(new Error("handlers timed out")), 5000),
				),
			]);
		} finally {
			await client.end().catch(() => {});
			await observer.end().catch(() => {});
		}
		expect(errors).toEqual([]);
		const page = await conversations.listIssueComments(
			"user",
			"owner",
			workspaceId,
			issue.id,
		);
		const agentComments = page.comments.filter((c) => c.authorKind === "agent");
		expect(agentComments.map((c) => c.text).sort()).toEqual([
			"reply other",
			"reply plain",
		]);
		const names = agentComments
			.flatMap((c) => c.attachments.map((a) => a.name))
			.sort();
		expect(names).toEqual(["report (1).txt", "report (2).txt"]);
	}, 15_000);
});
