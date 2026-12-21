import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import type { AgentDefinition } from "@orqestra/agents";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { RunHandle, Snapshots } from "./index.ts";

// Needs a migrated, throwaway Postgres: TEST_DATABASE_URL is wiped before every test
const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;
const { db } = await import("@orqestra/db");
const schema = await import("@orqestra/db/schema");
const { and, eq, sql } = await import("drizzle-orm");
const { createConversations, DEFAULT_LIMITS } = await import("./index.ts");
const { noMcpServerDeletes } = await import("./testing.ts");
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

const conversations = createConversations({
	capabilities: {
		...noMcpServerDeletes,
		current: async () => config,
		skillFiles: async () => [],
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

async function waitFor<T>(read: () => Promise<T>, ok: (v: T) => boolean) {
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
		const assigned = await conversations.setIssueAgent(
			"user",
			"owner",
			workspaceId,
			issue.id,
			{ agentId: "plain" },
		);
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

		await conversations.sendIssueComment("user", "ada", workspaceId, issue.id, {
			text: "@plain deliver it",
			mentions: [{ actorKind: "agent", actorId: "plain" }],
		});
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

	it("continues a pending Question through its source execution and keeps the old shared root from running", async () => {
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Pick a tier",
		});
		const assigned = await conversations.setIssueAgent(
			"user",
			"owner",
			workspaceId,
			issue.id,
			{ agentId: "plain" },
		);
		const seen: { replyToId: number | null; text: string }[] = [];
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

		await conversations.sendIssueComment("user", "ada", workspaceId, issue.id, {
			text: "@plain which tier?",
			mentions: [{ actorKind: "agent", actorId: "plain" }],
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
				page.executions.some((e) => e.awaitingReply) &&
				page.comments.some((c) => c.authorKind === "agent"),
		);
		const question = waiting.comments.find((c) => c.authorKind === "agent");
		expect(question?.sourceConversationId).toBe(assigned.conversationId);
		expect(JSON.stringify(question?.message)).toContain("Which tier?");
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
		expect(answered.comments.filter((c) => c.text === "Starter")).toHaveLength(
			1,
		);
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
		await conversations.send("owner", {
			conversationId: assigned.commentConversationId,
			text: "just a note",
		});
		expect(seen).toHaveLength(2);
	}, 15_000);

	it("withdraws the old public Question on Retry and publishes the new one once without another execution root", async () => {
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Retry the question",
		});
		const assigned = await conversations.setIssueAgent(
			"user",
			"owner",
			workspaceId,
			issue.id,
			{ agentId: "plain" },
		);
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

		await conversations.sendIssueComment("user", "ada", workspaceId, issue.id, {
			text: "@plain ask",
			mentions: [{ actorKind: "agent", actorId: "plain" }],
		});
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
		const [first, second] = await Promise.all([
			conversations.setIssueAgent("user", "owner", workspaceId, issue.id, {
				agentId: "plain",
				wake: true,
			}),
			conversations.setIssueAgent("user", "owner", workspaceId, issue.id, {
				agentId: "plain",
				wake: true,
			}),
		]);
		expect(second.conversationId).toBe(first.conversationId);
		expect(second.commentConversationId).toBe(first.commentConversationId);
		await waitFor(
			() => conversations.get("owner", first.conversationId),
			(v) => v?.status === "idle" && v.messages.length >= 2,
		);
		// a retry after the Run finished still adds neither a root nor another public instruction
		const retried = await conversations.setIssueAgent(
			"user",
			"owner",
			workspaceId,
			issue.id,
			{ agentId: "plain", wake: true },
		);
		expect(retried.conversationId).toBe(first.conversationId);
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
		const assigned = await conversations.setIssueAgent(
			"user",
			"owner",
			workspaceId,
			issue.id,
			{ agentId: "plain" },
		);
		// the durable state a crash between the commit and the enqueue leaves behind
		await db.insert(schema.inbox).values({
			conversationId: assigned.conversationId,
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
		stopWorker = await conversations.serveRuns(async (run) => {
			await run.save(fauxAssistantMessage("recovered"));
			await run.finish();
		});
		await conversations.requeue();
		const page = await waitFor(
			() =>
				conversations.listIssueComments("user", "owner", workspaceId, issue.id),
			(p) => p.comments.some((c) => c.authorKind === "agent"),
		);
		expect(page.comments.find((c) => c.authorKind === "agent")?.text).toBe(
			"recovered",
		);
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
		const assigned = await conversations.setIssueAgent(
			"user",
			"owner",
			workspaceId,
			issue.id,
			{ agentId: "plain" },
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
		const revived = await conversations.setIssueAgent(
			"user",
			"owner",
			workspaceId,
			issue.id,
			{ agentId: "plain" },
		);
		expect(revived.conversationId).not.toBe(assigned.conversationId);
		const old = await db
			.select({ revokedAt: schema.conversation.revokedAt })
			.from(schema.conversation)
			.where(eq(schema.conversation.id, assigned.conversationId));
		expect(old[0].revokedAt).not.toBeNull();

		// revoking the Sponsor invalidates its Agent's execution for good
		const sponsoredIssue = await createIssue("user", "owner", workspaceId, {
			title: "Sponsored",
		});
		const sponsored = await conversations.setIssueAgent(
			"user",
			"owner",
			workspaceId,
			sponsoredIssue.id,
			{ agentId: "other" },
		);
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
		const archived = await conversations.setIssueAgent(
			"user",
			"owner",
			workspaceId,
			archiveIssue.id,
			{ agentId: "plain" },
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
		const assigned = await conversations.setIssueAgent(
			"user",
			"owner",
			workspaceId,
			issue.id,
			{ agentId: "plain" },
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
			assigned.commentConversationId,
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
		await conversations.sendIssueComment("user", "ada", workspaceId, issue.id, {
			text: "@plain stream",
			mentions: [{ actorKind: "agent", actorId: "plain" }],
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
});
