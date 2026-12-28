import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import type { AgentDefinition } from "@orqestra/agents";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Snapshots } from "./index.ts";

// Needs a migrated, throwaway Postgres: TEST_DATABASE_URL is wiped before every test
const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;
const { db } = await import("@orqestra/db");
const schema = await import("@orqestra/db/schema");
const { and, eq, sql } = await import("drizzle-orm");
const runs = await import("./runs.ts");
const timers = await import("./timers.ts");
const { createConversations, DEFAULT_LIMITS } = await import("./index.ts");
const { commentToAgents, noMcpServerDeletes } = await import("./testing.ts");
const { memoryStore } = await import("@orqestra/db/store");
const {
	addAgentMember,
	addUserMember,
	createIssue,
	createWorkspace,
	getIssue,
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

async function waitFor<T>(read: () => Promise<T>, ok: (v: T) => boolean) {
	for (let i = 0; i < 200; i++) {
		const value = await read();
		if (ok(value)) return value;
		await new Promise((resolve) => setTimeout(resolve, 25));
	}
	throw new Error("timed out");
}

describe.skipIf(!url)("Issue open/closed collaboration (Postgres)", () => {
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

	it("keeps a closed Issue readable and discussable, refuses execution triggers and late messages, and reopening starts nothing", async () => {
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Pricing draft",
		});
		let runStarts = 0;
		stopWorker = await conversations.serveRuns(async (run) => {
			runStarts++;
			await run.save(fauxAssistantMessage("ok"));
			await run.finish();
		});
		const handed = await commentToAgents(conversations, {
			actorId: "owner",
			workspaceId,
			issueId: issue.id,
			submissionId: "initial",
			instruction: "Check the pricing",
			agentIds: ["plain", "other"],
		});
		const plain = handed.executions.find((e) => e.agentId === "plain")
			?.conversationId as string;
		const other = handed.executions.find((e) => e.agentId === "other")
			?.conversationId as string;
		await waitFor(
			() =>
				conversations.listIssueComments("user", "owner", workspaceId, issue.id),
			(page) =>
				page.comments.filter((c) => c.authorKind === "agent").length === 2 &&
				page.executions.every((e) => e.status === "idle"),
		);
		const closed = await updateIssue("user", "owner", workspaceId, issue.id, {
			status: "closed",
		});
		expect(closed.status).toBe("closed");
		const startsAfterClose = runStarts;
		const before = (
			await conversations.listIssueComments(
				"user",
				"viewer",
				workspaceId,
				issue.id,
			)
		).comments.length;

		// a Viewer still reads and a Writer still posts ordinary discussion
		const read = await conversations.listIssueComments(
			"user",
			"viewer",
			workspaceId,
			issue.id,
		);
		expect(read.comments.length).toBeGreaterThanOrEqual(3);
		const root = await conversations.sendIssueComment(
			"user",
			"ada",
			workspaceId,
			issue.id,
			{
				text: "Still open for discussion",
			},
		);
		const discussed = await conversations.listIssueComments(
			"user",
			"viewer",
			workspaceId,
			issue.id,
		);
		expect(
			discussed.comments.some((c) => c.text === "Still open for discussion"),
		).toBe(true);
		expect(runStarts).toBe(startsAfterClose);

		// an @agent comment cannot trigger execution
		await expect(
			conversations.sendIssueComment("user", "ada", workspaceId, issue.id, {
				text: "@plain please look",
				mentions: [{ actorKind: "agent", actorId: "plain" }],
			}),
		).rejects.toMatchObject({ field: "status", code: "issue_closed" });
		await expect(
			commentToAgents(conversations, {
				actorId: "owner",
				workspaceId,
				issueId: issue.id,
				submissionId: "after-close",
				instruction: "More work",
				agentIds: ["plain"],
			}),
		).rejects.toMatchObject({ field: "status", code: "issue_closed" });
		const closedBefore = await createIssue("user", "owner", workspaceId, {
			title: "Closed before it starts",
			status: "closed",
		});
		await expect(
			commentToAgents(conversations, {
				actorId: "owner",
				workspaceId,
				issueId: closedBefore.id,
				submissionId: "new-closed",
				instruction: "Start anyway",
				agentIds: ["plain"],
			}),
		).rejects.toMatchObject({ field: "status", code: "issue_closed" });
		// a late Agent-to-Agent message is refused without publishing or waking
		await expect(
			conversations.sendIssueAgentMessage(plain, {
				deliveryKey: "late-ask",
				kind: "ask",
				to: "other",
				body: "still there?",
			}),
		).rejects.toMatchObject({ field: "status", code: "issue_closed" });
		// a direct message into an execution root is refused too
		await expect(
			conversations.send("owner", {
				conversationId: other,
				text: "late direct message",
			}),
		).rejects.toMatchObject({
			field: "conversationId",
			code: "not_executable",
		});
		// so is one into the shared comment root
		await expect(
			conversations.send("owner", {
				conversationId: root.conversationId,
				text: "not here",
			}),
		).rejects.toMatchObject({
			field: "conversationId",
			code: "not_executable",
		});

		const unchanged = await conversations.listIssueComments(
			"user",
			"viewer",
			workspaceId,
			issue.id,
		);
		expect(unchanged.comments).toHaveLength(before + 1);
		expect(unchanged.executions.every((e) => e.status === "idle")).toBe(true);
		expect(runStarts).toBe(startsAfterClose);

		// reopening starts nothing by itself
		const reopened = await updateIssue("user", "owner", workspaceId, issue.id, {
			status: "open",
		});
		expect(reopened.status).toBe("open");
		await new Promise((resolve) => setTimeout(resolve, 100));
		expect(runStarts).toBe(startsAfterClose);
		const afterReopen = await conversations.listIssueComments(
			"user",
			"owner",
			workspaceId,
			issue.id,
		);
		expect(afterReopen.comments).toHaveLength(unchanged.comments.length);
		expect(afterReopen.executions.every((e) => e.status === "idle")).toBe(true);
		const activity = (await getIssue("user", "owner", workspaceId, issue.id))
			.activity;
		expect(
			activity
				.filter((event) => event.kind === "status_changed")
				.map((event) => event.payload),
		).toEqual([
			{ from: "open", to: "closed" },
			{ from: "closed", to: "open" },
		]);
		expect(activity[activity.length - 1]?.payload).toEqual({
			from: "closed",
			to: "open",
		});
	}, 20_000);

	it("refuses to close active work and never starts a late wake input or Timer on a closed Issue", async () => {
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Active work",
		});
		let begun!: () => void;
		const running = new Promise<void>((resolve) => {
			begun = resolve;
		});
		stopWorker = await conversations.serveRuns(async (run) => {
			begun();
			await new Promise<void>((resolve) => {
				if (run.signal.aborted) resolve();
				else run.signal.addEventListener("abort", () => resolve());
			});
			await run.finish().catch(() => {});
		});
		const handed = await commentToAgents(conversations, {
			actorId: "owner",
			workspaceId,
			issueId: issue.id,
			submissionId: "active",
			instruction: "Work",
			agentIds: ["plain"],
		});
		const root = handed.executions[0].conversationId;
		await running;
		await expect(
			updateIssue("user", "owner", workspaceId, issue.id, {
				status: "closed",
			}),
		).rejects.toMatchObject({ field: "status", code: "active_work" });

		await conversations.stopIssueExecution(
			"owner",
			workspaceId,
			issue.id,
			root,
		);
		await waitFor(
			() =>
				db
					.select({ status: schema.conversation.status })
					.from(schema.conversation)
					.where(eq(schema.conversation.id, root)),
			(rows) => rows[0]?.status === "idle",
		);
		await expect(
			updateIssue("user", "owner", workspaceId, issue.id, {
				status: "closed",
			}),
		).resolves.toMatchObject({ status: "closed" });

		let handlerRuns = 0;
		await stopWorker?.();
		stopWorker = await conversations.serveRuns(async () => {
			handlerRuns++;
		});

		// a late wake input in the Inbox is dropped without running the Agent
		const [late] = await db
			.insert(schema.inbox)
			.values({
				conversationId: root,
				message: { role: "user", content: "late", timestamp: 0 },
				model: "faux/faux-1",
				thinkingLevel: "off",
				wake: true,
			})
			.returning({ id: schema.inbox.id });
		await runs.ensureRun(root).catch(() => {});
		await waitFor(
			() =>
				db
					.select({ id: schema.inbox.id })
					.from(schema.inbox)
					.where(eq(schema.inbox.id, late.id)),
			(rows) => rows.length === 0,
		);
		expect(handlerRuns).toBe(0);
		expect(
			(
				await db
					.select({ status: schema.conversation.status })
					.from(schema.conversation)
					.where(eq(schema.conversation.id, root))
			)[0]?.status,
		).toBe("idle");

		// a Timer that rings on a closed Issue also delivers nothing and runs no Agent
		const [messageRow] = await db
			.insert(schema.message)
			.values({
				conversationId: root,
				message: { role: "assistant", content: "set", timestamp: 0 },
				model: "faux/faux-1",
				thinkingLevel: "off",
			})
			.returning({ id: schema.message.id });
		const ringsAt = new Date(Date.now() + 60_000);
		await db.insert(schema.timer).values({
			conversationId: root,
			note: "late ring",
			ringsAt,
			messageId: messageRow.id,
			model: "faux/faux-1",
			thinkingLevel: "off",
		});
		await timers.ring(root, ringsAt.getTime());
		await waitFor(
			() =>
				db
					.select({ id: schema.inbox.id })
					.from(schema.inbox)
					.where(eq(schema.inbox.conversationId, root)),
			(rows) => rows.length === 0,
		);
		expect(handlerRuns).toBe(0);
		expect(
			(
				await db
					.select({ status: schema.conversation.status })
					.from(schema.conversation)
					.where(eq(schema.conversation.id, root))
			)[0]?.status,
		).toBe("idle");
	}, 20_000);

	it("serializes closing with a new comment mentioning an Agent on the same Issue", async () => {
		const workspaceId = await workspace();
		stopWorker = await conversations.serveRuns(async (run) => {
			await new Promise<void>((resolve) => {
				if (run.signal.aborted) resolve();
				else run.signal.addEventListener("abort", () => resolve());
			});
			await run.finish().catch(() => {});
		});
		for (let i = 0; i < 3; i++) {
			const issue = await createIssue("user", "owner", workspaceId, {
				title: `Race ${i}`,
			});
			const close = updateIssue("user", "owner", workspaceId, issue.id, {
				status: "closed",
			}).then(
				(value) => ({ ok: true as const, value }),
				(error) => ({ ok: false as const, error }),
			);
			const commented = commentToAgents(conversations, {
				actorId: "owner",
				workspaceId,
				issueId: issue.id,
				submissionId: `race-${i}`,
				instruction: "Go",
				agentIds: ["plain"],
			}).then(
				(value) => ({ ok: true as const, value }),
				(error) => ({ ok: false as const, error }),
			);
			const [closed, handed] = await Promise.all([close, commented]);
			const roots = await db
				.select({ id: schema.conversation.id })
				.from(schema.conversation)
				.where(
					and(
						eq(schema.conversation.issueId, issue.id),
						eq(schema.conversation.purpose, "issue_execution"),
					),
				);
			const inbox = await db.execute<{ count: number }>(sql`
				select count(*)::int as count from inbox i
				join conversation c on c.id = i.conversation_id
				where c.issue_id = ${issue.id}`);
			if (closed.ok) {
				expect(handed.ok).toBe(false);
				expect(handed.ok ? undefined : handed.error).toMatchObject({
					field: "status",
					code: "issue_closed",
				});
				expect(roots).toEqual([]);
				expect(inbox.rows[0].count).toBe(0);
			} else {
				expect(closed.ok ? undefined : closed.error).toMatchObject({
					field: "status",
					code: "active_work",
				});
				expect(handed.ok).toBe(true);
				expect(roots).toHaveLength(1);
				const state = await getIssue("user", "owner", workspaceId, issue.id);
				expect(state.issue.status).toBe("open");
				for (const row of roots)
					await conversations.stopIssueExecution(
						"owner",
						workspaceId,
						issue.id,
						row.id,
					);
			}
		}
	}, 30_000);
});
