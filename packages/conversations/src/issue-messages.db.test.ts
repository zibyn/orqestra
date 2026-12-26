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
const timers = await import("./timers.ts");
const { createConversations, DEFAULT_LIMITS } = await import("./index.ts");
const { commentToAgents, noMcpServerDeletes } = await import("./testing.ts");
const { memoryStore } = await import("@orqestra/db/store");
const {
	addAgentMember,
	addUserMember,
	createIssue,
	createWorkspace,
	removeMember,
	updateMemberRole,
	archiveWorkspace,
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
	agents: [agent("plain"), agent("other"), agent("third")],
	models: faux.models,
	defaultAgent: agent("plain"),
	skills: {},
	tools: {},
	mcpServers: {},
	allMcpServers: {},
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

/** A Workspace with owner, editor ada, viewer and the plain/other/third Agent Members. */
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
	await addAgentMember("owner", workspaceId, {
		agentId: "third",
		role: "editor",
	});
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

describe.skipIf(!url)("Issue Agent messages (Postgres)", () => {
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

	it("lets one Issue Agent ask another and delivers only the explicit message to the recipient", async () => {
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Pricing draft",
		});
		const seen: { conversationId: string; agentId: string; content: string }[] =
			[];
		stopWorker = await conversations.serveRuns(async (run) => {
			seen.push({
				conversationId: run.conversationId,
				agentId: run.agentMember?.id ?? "",
				content: contentOf(run),
			});
			await run.save(fauxAssistantMessage(`ok ${run.agentMember?.id}`));
			await run.finish();
		});
		const handed = await commentToAgents(conversations, {
			actorId: "owner",
			workspaceId: workspaceId,
			submissionId: "ask-b",
			issueId: issue.id,
			instruction: "Check the pricing",
			agentIds: ["plain", "other"],
		});
		const a = handed.executions.find((e) => e.agentId === "plain")
			?.conversationId as string;
		const b = handed.executions.find((e) => e.agentId === "other")
			?.conversationId as string;
		await waitFor(
			() =>
				conversations.listIssueComments("user", "owner", workspaceId, issue.id),
			(page) =>
				page.comments.filter((c) => c.authorKind === "agent").length === 2,
		);
		seen.length = 0;

		const asked = await conversations.sendIssueAgentMessage(a, {
			deliveryKey: "call-ask-1",
			kind: "ask",
			to: "other",
			body: "Which pricing tier did you assume?",
		});
		expect(asked).toMatchObject({
			kind: "ask",
			fromAgentId: "plain",
			toAgentId: "other",
			requestId: asked.id,
			status: "delivered",
		});

		const runs = await waitFor(
			() => Promise.resolve(seen),
			(rows) => rows.some((row) => row.agentId === "other"),
		);
		const bRuns = runs.filter((row) => row.agentId === "other");
		expect(bRuns).toHaveLength(1);
		expect(bRuns[0].conversationId).toBe(b);
		expect(bRuns[0].content).toContain("<agent-message");
		expect(bRuns[0].content).toContain('from-agent="plain"');
		expect(bRuns[0].content).toContain('to-agent="other"');
		expect(bRuns[0].content).toContain(`request="${asked.id}"`);
		expect(bRuns[0].content).toContain("Which pricing tier did you assume?");
		// the asker's Run ended; asking does not hold its slot or restate its transcript
		expect(runs.some((row) => row.agentId === "plain")).toBe(false);

		const page = await waitFor(
			() =>
				conversations.listIssueComments("user", "owner", workspaceId, issue.id),
			(page) =>
				page.comments.some(
					(c) =>
						(c.agentMessage as { kind?: string } | null | undefined)?.kind ===
						"ask",
				),
		);
		const record = page.comments.find(
			(c) =>
				(c.agentMessage as { kind?: string } | null | undefined)?.kind ===
				"ask",
		);
		expect(record?.text).toBe("Which pricing tier did you assume?");
		expect(record?.authorKind).toBe("agent");
		expect(record?.authorId).toBe("plain");
		expect(record?.agentMessage).toMatchObject({
			id: asked.id,
			kind: "ask",
			fromAgentId: "plain",
			toAgentId: "other",
			requestId: asked.id,
			status: "delivered",
		});
	});

	it("binds a reply to the original request and wakes the asker with it", async () => {
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Pricing round",
		});
		const seen: { agentId: string; content: string }[] = [];
		stopWorker = await conversations.serveRuns(async (run) => {
			seen.push({
				agentId: run.agentMember?.id ?? "",
				content: contentOf(run),
			});
			await run.save(fauxAssistantMessage(`ok ${run.agentMember?.id}`));
			await run.finish();
		});
		const handed = await commentToAgents(conversations, {
			actorId: "owner",
			workspaceId: workspaceId,
			submissionId: "ask-reply",
			issueId: issue.id,
			instruction: "Work together",
			agentIds: ["plain", "other"],
		});
		const a = handed.executions.find((e) => e.agentId === "plain")
			?.conversationId as string;
		const b = handed.executions.find((e) => e.agentId === "other")
			?.conversationId as string;
		await waitFor(
			() =>
				conversations.listIssueComments("user", "owner", workspaceId, issue.id),
			(page) =>
				page.comments.filter((c) => c.authorKind === "agent").length === 2,
		);
		seen.length = 0;
		const asked = await conversations.sendIssueAgentMessage(a, {
			deliveryKey: "ask-1",
			kind: "ask",
			to: "other",
			body: "Which tier?",
		});
		await waitFor(
			() => Promise.resolve(seen),
			(rows) => rows.some((row) => row.agentId === "other"),
		);
		seen.length = 0;

		const replied = await conversations.sendIssueAgentMessage(b, {
			deliveryKey: "reply-1",
			kind: "reply",
			requestId: asked.id,
			body: "The Team tier.",
		});
		expect(replied).toMatchObject({
			kind: "reply",
			fromAgentId: "other",
			toAgentId: "plain",
			requestId: asked.id,
			status: "delivered",
		});
		expect(replied.id).not.toBe(asked.id);

		const runs = await waitFor(
			() => Promise.resolve(seen),
			(rows) => rows.some((row) => row.agentId === "plain"),
		);
		expect(runs.filter((row) => row.agentId === "plain")).toHaveLength(1);
		expect(runs.some((row) => row.agentId === "other")).toBe(false);
		const aRun = runs.find((row) => row.agentId === "plain");
		expect(aRun?.content).toContain('kind="reply"');
		expect(aRun?.content).toContain(`request="${asked.id}"`);
		expect(aRun?.content).toContain('from-agent="other"');
		expect(aRun?.content).toContain("The Team tier.");

		const page = await waitFor(
			() =>
				conversations.listIssueComments("user", "owner", workspaceId, issue.id),
			(page) =>
				page.comments.some(
					(c) =>
						(c.agentMessage as { kind?: string } | null | undefined)?.kind ===
						"reply",
				),
		);
		const askRecord = page.comments.find(
			(c) =>
				(c.agentMessage as { id?: string } | null | undefined)?.id === asked.id,
		);
		const replyRecord = page.comments.find(
			(c) =>
				(c.agentMessage as { id?: string } | null | undefined)?.id ===
				replied.id,
		);
		expect(replyRecord?.text).toBe("The Team tier.");
		expect(replyRecord?.replyToId).toBe(askRecord?.id);
		expect(replyRecord?.agentMessage).toMatchObject({
			kind: "reply",
			fromAgentId: "other",
			toAgentId: "plain",
			requestId: asked.id,
		});
		const [delivery] = await db
			.select({ deliveries: schema.issueHandoff.agentDeliveries })
			.from(schema.issueHandoff)
			.where(eq(schema.issueHandoff.issueId, issue.id));
		expect(delivery?.deliveries).toBe(2);
	});

	it("records peer asks and replies with their sender, recipient, request and scope as Agent authority", async () => {
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Peer sources",
		});
		const seen: {
			agentId: string;
			inputs: RunHandle["inputs"];
			content: string;
		}[] = [];
		stopWorker = await conversations.serveRuns(async (run) => {
			seen.push({
				agentId: run.agentMember?.id ?? "",
				inputs: run.inputs,
				content: contentOf(run),
			});
			await run.save(fauxAssistantMessage(`ok ${run.agentMember?.id}`));
			await run.finish();
		});
		const handed = await commentToAgents(conversations, {
			actorId: "owner",
			workspaceId: workspaceId,
			submissionId: "peer-sources",
			issueId: issue.id,
			instruction: "Work together",
			agentIds: ["plain", "other"],
		});
		const a = handed.executions.find((e) => e.agentId === "plain")
			?.conversationId as string;
		const b = handed.executions.find((e) => e.agentId === "other")
			?.conversationId as string;
		await waitFor(
			() =>
				conversations.listIssueComments("user", "owner", workspaceId, issue.id),
			(page) =>
				page.comments.filter((c) => c.authorKind === "agent").length === 2,
		);
		seen.length = 0;
		const asked = await conversations.sendIssueAgentMessage(a, {
			deliveryKey: "source-ask",
			kind: "ask",
			to: "other",
			body: "Need your numbers",
		});
		const afterAsk = await waitFor(
			() =>
				conversations.listIssueComments("user", "owner", workspaceId, issue.id),
			(page) =>
				page.comments.some(
					(c) =>
						(c.agentMessage as { id?: string } | null | undefined)?.id ===
						asked.id,
				),
		);
		const askComment = afterAsk.comments.find(
			(c) =>
				(c.agentMessage as { id?: string } | null | undefined)?.id === asked.id,
		);
		const askedRun = await waitFor(
			() => Promise.resolve(seen.find((row) => row.agentId === "other")),
			Boolean,
		);
		expect(askedRun?.inputs).toHaveLength(1);
		const askSource = askedRun?.inputs[0].source;
		expect(askSource).toMatchObject({
			kind: "agent_ask",
			authority: "agent",
			agentMessageId: asked.id,
			requestId: asked.requestId,
			handoffId: expect.any(String),
			senderAgentId: "plain",
			senderConversationId: a,
			recipientAgentId: "other",
			recipientConversationId: b,
			publicMessageId: askComment?.id,
			status: "delivered",
			scope: {
				workspaceId,
				issueId: issue.id,
				conversationId: b,
				agentId: "other",
			},
		});
		seen.length = 0;
		const replied = await conversations.sendIssueAgentMessage(b, {
			deliveryKey: "source-reply",
			kind: "reply",
			requestId: asked.requestId,
			body: "Numbers are 120",
		});
		const afterReply = await waitFor(
			() =>
				conversations.listIssueComments("user", "owner", workspaceId, issue.id),
			(page) =>
				page.comments.some(
					(c) =>
						(c.agentMessage as { id?: string } | null | undefined)?.id ===
						replied.id,
				),
		);
		const replyComment = afterReply.comments.find(
			(c) =>
				(c.agentMessage as { id?: string } | null | undefined)?.id ===
				replied.id,
		);
		const repliedRun = await waitFor(
			() => Promise.resolve(seen.find((row) => row.agentId === "plain")),
			Boolean,
		);
		expect(repliedRun?.inputs).toHaveLength(1);
		expect(repliedRun?.inputs[0].source).toMatchObject({
			kind: "agent_reply",
			authority: "agent",
			agentMessageId: replied.id,
			requestId: asked.requestId,
			handoffId: (askSource as { handoffId?: string }).handoffId,
			senderAgentId: "other",
			senderConversationId: b,
			recipientAgentId: "plain",
			recipientConversationId: a,
			publicMessageId: replyComment?.id,
			status: "delivered",
			scope: {
				workspaceId,
				issueId: issue.id,
				conversationId: a,
				agentId: "plain",
			},
		});
	}, 20_000);

	it("does not let an Agent enable or wake another Agent outside a human handoff", async () => {
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "No bypass",
		});
		stopWorker = await conversations.serveRuns(async (run) => {
			await run.save(fauxAssistantMessage("ok"));
			await run.finish();
		});
		const only = await commentToAgents(conversations, {
			actorId: "owner",
			workspaceId: workspaceId,
			submissionId: "only-plain",
			issueId: issue.id,
			instruction: "Start",
			agentIds: ["plain"],
		});
		const plain = only.executions[0].conversationId;
		await expect(
			conversations.sendIssueAgentMessage(plain, {
				deliveryKey: "enable-other",
				kind: "ask",
				to: "other",
				body: "wake up",
			}),
		).rejects.toMatchObject({ code: "agent_unavailable" });
		expect(
			await db
				.select({ id: schema.conversation.id })
				.from(schema.conversation)
				.where(eq(schema.conversation.agentId, "other")),
		).toEqual([]);

		const both = await commentToAgents(conversations, {
			actorId: "owner",
			workspaceId: workspaceId,
			submissionId: "enable-both",
			issueId: issue.id,
			instruction: "Both work",
			agentIds: ["plain", "other"],
		});
		const b = both.executions.find((e) => e.agentId === "other")
			?.conversationId as string;
		const [otherRow] = await db
			.select({ id: schema.conversation.id })
			.from(schema.conversation)
			.where(eq(schema.conversation.agentId, "other"));
		expect(otherRow?.id).toBe(b);
	});

	it("lists only other enabled executable same-Sponsor Agents and refuses invalid targets", async () => {
		await db.insert(schema.user).values({
			id: "bob",
			name: "bob",
			email: "bob@x.io",
			lastActiveAt: new Date(),
		});
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Recipients",
		});
		const handed = await commentToAgents(conversations, {
			actorId: "owner",
			workspaceId: workspaceId,
			submissionId: "recipients-a",
			issueId: issue.id,
			instruction: "Work",
			agentIds: ["plain", "other"],
		});
		const a = handed.executions.find((e) => e.agentId === "plain")
			?.conversationId as string;
		expect(await conversations.listIssueAgentRecipients(a)).toEqual([
			{ agentId: "other", name: "other" },
		]);
		// self is refused
		await expect(
			conversations.sendIssueAgentMessage(a, {
				deliveryKey: "self",
				kind: "ask",
				to: "plain",
				body: "me?",
			}),
		).rejects.toMatchObject({ code: "self_target" });

		// cross-Issue: third is enabled on another Issue, not this one
		const issue2 = await createIssue("user", "owner", workspaceId, {
			title: "Elsewhere",
		});
		await commentToAgents(conversations, {
			actorId: "owner",
			workspaceId: workspaceId,
			submissionId: "recipients-b",
			issueId: issue2.id,
			instruction: "Elsewhere",
			agentIds: ["third"],
		});
		await expect(
			conversations.sendIssueAgentMessage(a, {
				deliveryKey: "cross",
				kind: "ask",
				to: "third",
				body: "cross issue?",
			}),
		).rejects.toMatchObject({ code: "agent_unavailable" });

		// removed Member
		await removeMember("owner", workspaceId, {
			actorKind: "agent",
			actorId: "other",
		});
		await conversations.detachAgent(workspaceId, "other");
		expect(await conversations.listIssueAgentRecipients(a)).toEqual([]);
		await expect(
			conversations.sendIssueAgentMessage(a, {
				deliveryKey: "removed",
				kind: "ask",
				to: "other",
				body: "hello?",
			}),
		).rejects.toMatchObject({ code: "agent_unavailable" });

		// a second Workspace with a viewer target and a different-Sponsor target
		const otherWs = await createWorkspace("owner", { name: "Other" });
		await addUserMember("owner", otherWs, {
			email: "ada@x.io",
			role: "editor",
		});
		await addUserMember("owner", otherWs, {
			email: "bob@x.io",
			role: "editor",
		});
		await addAgentMember("owner", otherWs, {
			agentId: "plain",
			role: "editor",
			sponsorUserId: "owner",
		});
		await addAgentMember("owner", otherWs, {
			agentId: "third",
			role: "viewer",
			sponsorUserId: "owner",
		});
		await addAgentMember("owner", otherWs, {
			agentId: "other",
			role: "editor",
			sponsorUserId: "bob",
		});
		const issue3 = await createIssue("user", "owner", otherWs, {
			title: "Permissions",
		});
		const perms = await commentToAgents(conversations, {
			actorId: "owner",
			workspaceId: otherWs,
			submissionId: "perms",
			issueId: issue3.id,
			instruction: "Work",
			agentIds: ["plain", "third", "other"],
		});
		const plain2 = perms.executions.find((e) => e.agentId === "plain")
			?.conversationId as string;
		expect(await conversations.listIssueAgentRecipients(plain2)).toEqual([]);
		await expect(
			conversations.sendIssueAgentMessage(plain2, {
				deliveryKey: "viewer",
				kind: "ask",
				to: "third",
				body: "read-only?",
			}),
		).rejects.toMatchObject({ code: "read_only" });
		await expect(
			conversations.sendIssueAgentMessage(plain2, {
				deliveryKey: "sponsor",
				kind: "ask",
				to: "other",
				body: "other sponsor?",
			}),
		).rejects.toMatchObject({ code: "sponsor_mismatch" });

		// offline/disabled Agent
		const issue4 = await createIssue("user", "owner", workspaceId, {
			title: "Offline",
		});
		// owner removed other above, so re-add
		await addAgentMember("owner", workspaceId, {
			agentId: "other",
			role: "editor",
		});
		const both = await commentToAgents(conversations, {
			actorId: "owner",
			workspaceId: workspaceId,
			submissionId: "offline",
			issueId: issue4.id,
			instruction: "Work",
			agentIds: ["plain", "other"],
		});
		const plain4 = both.executions.find((e) => e.agentId === "plain")
			?.conversationId as string;
		const savedAgents = config.agents;
		try {
			(config as { agents: AgentDefinition[] }).agents = savedAgents.filter(
				(item) => item.id !== "other",
			);
			expect(await conversations.listIssueAgentRecipients(plain4)).toEqual([]);
			await expect(
				conversations.sendIssueAgentMessage(plain4, {
					deliveryKey: "offline",
					kind: "ask",
					to: "other",
					body: "are you there?",
				}),
			).rejects.toMatchObject({ code: "agent_unavailable" });
		} finally {
			(config as { agents: AgentDefinition[] }).agents = savedAgents;
		}
		// read-only sender
		await db
			.update(schema.workspaceMember)
			.set({ role: "viewer" })
			.where(
				and(
					eq(schema.workspaceMember.workspaceId, workspaceId),
					eq(schema.workspaceMember.actorKind, "agent"),
					eq(schema.workspaceMember.actorId, "plain"),
				),
			);
		expect(await conversations.listIssueAgentRecipients(plain4)).toEqual([]);
		await expect(
			conversations.sendIssueAgentMessage(plain4, {
				deliveryKey: "readonly-sender",
				kind: "ask",
				to: "other",
				body: "hi",
			}),
		).rejects.toMatchObject({ code: "forbidden" });
		await db
			.update(schema.workspaceMember)
			.set({ role: "editor" })
			.where(
				and(
					eq(schema.workspaceMember.workspaceId, workspaceId),
					eq(schema.workspaceMember.actorKind, "agent"),
					eq(schema.workspaceMember.actorId, "plain"),
				),
			);

		// archived Workspace
		await archiveWorkspace("owner", workspaceId);
		await expect(
			conversations.sendIssueAgentMessage(a, {
				deliveryKey: "archived",
				kind: "ask",
				to: "other",
				body: "hi",
			}),
		).rejects.toMatchObject({ code: "not_executable" });
	});

	it("shares one 8-delivery budget per human instruction across replies, replays, concurrency and restarts without resetting limits", async () => {
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Budget",
		});
		stopWorker = await conversations.serveRuns(async (run) => {
			await run.save(fauxAssistantMessage(`ok ${run.agentMember?.id}`));
			await run.finish();
		});
		const handed = await commentToAgents(conversations, {
			actorId: "owner",
			workspaceId: workspaceId,
			submissionId: "budget",
			issueId: issue.id,
			instruction: "Talk",
			agentIds: ["plain", "other"],
		});
		const a = handed.executions.find((e) => e.agentId === "plain")
			?.conversationId as string;
		const b = handed.executions.find((e) => e.agentId === "other")
			?.conversationId as string;
		await waitFor(
			() =>
				conversations.listIssueComments("user", "owner", workspaceId, issue.id),
			(page) =>
				page.comments.filter((c) => c.authorKind === "agent").length === 2,
		);
		const first = await conversations.sendIssueAgentMessage(a, {
			deliveryKey: "budget-ask-1",
			kind: "ask",
			to: "other",
			body: "One?",
		});
		// a fresh service instance (as after a process restart) keeps the DB count
		const restarted = createConversations({
			capabilities: {
				...noMcpServerDeletes,
				current: async () => config,
				skillFiles: async () => [],
			},
			store: storage.store,
		});
		const replied = await restarted.sendIssueAgentMessage(b, {
			deliveryKey: "budget-reply-1",
			kind: "reply",
			requestId: first.id,
			body: "One.",
		});
		expect(replied.id).not.toBe(first.id);
		for (let i = 2; i <= 6; i++)
			await restarted.sendIssueAgentMessage(a, {
				deliveryKey: `budget-ask-${i}`,
				kind: "ask",
				to: "other",
				body: `Ask ${i}?`,
			});
		// existing auto-execution counters are not reset by Agent messages
		await db
			.update(schema.conversation)
			.set({ subagentsSinceUser: 3, timerRingsSinceUser: 4 })
			.where(eq(schema.conversation.id, b));
		await db
			.update(schema.conversation)
			.set({ subagentsSinceUser: 5, timerRingsSinceUser: 6 })
			.where(eq(schema.conversation.id, a));

		const settled = await Promise.allSettled([
			restarted.sendIssueAgentMessage(a, {
				deliveryKey: "budget-race-a",
				kind: "ask",
				to: "other",
				body: "Last?",
			}),
			restarted.sendIssueAgentMessage(a, {
				deliveryKey: "budget-race-b",
				kind: "ask",
				to: "other",
				body: "Also last?",
			}),
		]);
		const ok = settled.filter((r) => r.status === "fulfilled");
		const failed = settled.filter((r) => r.status === "rejected");
		expect(ok).toHaveLength(1);
		expect(failed).toHaveLength(1);
		expect((failed[0] as PromiseRejectedResult).reason).toMatchObject({
			code: "agent_delivery_limit",
		});
		expect((failed[0] as PromiseRejectedResult).reason.message).toContain("8");

		const rows = await db
			.select({
				deliveryKey: schema.issueAgentMessage.deliveryKey,
				status: schema.issueAgentMessage.status,
				blockedReason: schema.issueAgentMessage.blockedReason,
				id: schema.issueAgentMessage.id,
			})
			.from(schema.issueAgentMessage)
			.where(eq(schema.issueAgentMessage.issueId, issue.id));
		expect(rows.filter((r) => r.status === "delivered")).toHaveLength(8);
		expect(rows.filter((r) => r.status === "blocked")).toEqual([]);

		const deliveries = await db
			.select({ deliveries: schema.issueHandoff.agentDeliveries })
			.from(schema.issueHandoff)
			.where(eq(schema.issueHandoff.instructionMessageId, handed.commentId));
		expect(deliveries[0].deliveries).toBe(8);

		// replaying a delivered key returns the same record and spends nothing
		const replay = await restarted.sendIssueAgentMessage(a, {
			deliveryKey: "budget-ask-1",
			kind: "ask",
			to: "other",
			body: "One?",
		});
		expect(replay).toEqual(first);
		expect(
			(
				await db
					.select({ id: schema.issueAgentMessage.id })
					.from(schema.issueAgentMessage)
					.where(eq(schema.issueAgentMessage.issueId, issue.id))
			).length,
		).toBe(8);

		// replaying the over-budget key stays refused and writes no blocked comment
		const blockedKey =
			settled[0].status === "rejected" ? "budget-race-a" : "budget-race-b";
		await expect(
			restarted.sendIssueAgentMessage(a, {
				deliveryKey: blockedKey,
				kind: "ask",
				to: "other",
				body: "blocked replay",
			}),
		).rejects.toMatchObject({ code: "agent_delivery_limit" });

		// all delivered content stays and no extra blocked comment is created
		const page = await conversations.listIssueComments(
			"user",
			"owner",
			workspaceId,
			issue.id,
		);
		const records = page.comments.filter((c) => c.agentMessage);
		expect(
			records.filter(
				(c) =>
					(c.agentMessage as { status?: string } | null)?.status ===
					"delivered",
			),
		).toHaveLength(8);
		expect(
			records.filter(
				(c) =>
					(c.agentMessage as { status?: string } | null)?.status === "blocked",
			),
		).toHaveLength(0);
		expect(records.some((c) => c.text === "One?" && c.agentMessage)).toBe(true);
		expect(records.some((c) => c.text === "One." && c.agentMessage)).toBe(true);

		// counters are intact
		const [bRow] = await db
			.select({
				subagents: schema.conversation.subagentsSinceUser,
				timers: schema.conversation.timerRingsSinceUser,
			})
			.from(schema.conversation)
			.where(eq(schema.conversation.id, b));
		const [aRow] = await db
			.select({
				subagents: schema.conversation.subagentsSinceUser,
				timers: schema.conversation.timerRingsSinceUser,
			})
			.from(schema.conversation)
			.where(eq(schema.conversation.id, a));
		expect(bRow).toEqual({ subagents: 3, timers: 4 });
		expect(aRow).toEqual({ subagents: 5, timers: 6 });
	});

	it("queues Agent messages while the recipient waits for a person and never answers its Question", async () => {
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Waiting",
		});
		let askedId = "";
		let runsOfA = 0;
		let runsOfB = 0;
		const aTranscripts: string[] = [];
		const bTranscripts: string[] = [];
		let askAttempted!: () => void;
		const askAttemptedDone = new Promise<void>((resolve) => {
			askAttempted = resolve;
		});
		const transcriptOf = (run: RunHandle) =>
			run.transcript.messages
				.map((m) => {
					const message = m.message as { content?: unknown };
					return typeof message.content === "string"
						? message.content
						: JSON.stringify(message.content ?? "");
				})
				.join("\n");
		stopWorker = await conversations.serveRuns(async (run) => {
			const agentId = run.agentMember?.id;
			if (agentId === "plain") {
				runsOfA++;
				aTranscripts.push(transcriptOf(run));
				if (runsOfA === 1) {
					const sent = await conversations.sendIssueAgentMessage(
						run.conversationId,
						{
							deliveryKey: "ask-during-run",
							kind: "ask",
							to: "other",
							body: "What tier?",
						},
					);
					askedId = sent.id;
					askAttempted();
					await run.save(
						fauxAssistantMessage(
							[
								{
									type: "text",
									text: "I need a human decision.",
								},
								{
									type: "toolCall",
									id: "ask-human",
									name: "ask_user",
									arguments: {
										question: "Proceed with B's tier?",
										suggestions: ["Yes", "No"],
									},
								},
							],
							{ stopReason: "toolUse" },
						),
					);
					await run.finish(undefined, { question: true });
					return;
				}
				await run.save(fauxAssistantMessage("A continued"));
				await run.finish();
				return;
			}
			runsOfB++;
			bTranscripts.push(transcriptOf(run));
			await askAttemptedDone;
			await run.save(fauxAssistantMessage("B ok"));
			let next = await run.finish();
			while (next.length) {
				bTranscripts.push(JSON.stringify(next));
				await run.save(fauxAssistantMessage("B handled"));
				next = await run.finish();
			}
		});
		const handed = await commentToAgents(conversations, {
			actorId: "owner",
			workspaceId: workspaceId,
			submissionId: "waiting",
			issueId: issue.id,
			instruction: "Work",
			agentIds: ["plain", "other"],
		});
		const a = handed.executions.find((e) => e.agentId === "plain")
			?.conversationId as string;
		const b = handed.executions.find((e) => e.agentId === "other")
			?.conversationId as string;
		await waitFor(
			() => conversations.get("owner", a),
			(view) => view?.status === "idle" && view.awaitingReply === true,
		);
		await waitFor(
			() => conversations.get("owner", b),
			(view) =>
				view?.status === "idle" &&
				view.messages.some(
					(m) =>
						m.message.role === "user" &&
						JSON.stringify(m.message).includes("What tier?"),
				),
		);
		expect(runsOfA).toBe(1);
		expect(runsOfB).toBe(1);
		expect(askedId).not.toBe("");
		// A asks B again while B is idle; B answers, which must not answer A's human Question
		await db
			.update(schema.conversation)
			.set({ awaitingReply: true })
			.where(eq(schema.conversation.id, b));
		runsOfB = 0;
		await conversations.sendIssueAgentMessage(a, {
			deliveryKey: "queued-ask",
			kind: "ask",
			to: "other",
			body: "Queued while waiting",
		});
		expect(runsOfB).toBe(0);
		const bView = await conversations.get("owner", b);
		expect(bView?.awaitingReply).toBe(true);
		expect(runsOfB).toBe(0);

		// B replies to the first ask while A is awaiting a person: queued, not waking A
		const beforeA = runsOfA;
		await conversations.sendIssueAgentMessage(b, {
			deliveryKey: "reply-while-waiting",
			kind: "reply",
			requestId: askedId,
			body: "B's answer for A",
		});
		await new Promise((resolve) => setTimeout(resolve, 100));
		expect(runsOfA).toBe(beforeA);
		const aWaiting = await conversations.get("owner", a);
		expect(aWaiting?.awaitingReply).toBe(true);
		expect(aWaiting?.status).toBe("idle");
		// the queued messages sit in A's inbox, not in its transcript yet
		expect(
			aWaiting?.messages.some(
				(m) =>
					m.queued && JSON.stringify(m.message).includes("B's answer for A"),
			),
		).toBe(true);

		// a person answers A; one Run receives both the human answer and B's queued reply
		const withQuestion = await waitFor(
			() =>
				conversations.listIssueComments("user", "owner", workspaceId, issue.id),
			(page) =>
				page.comments.some(
					(c) =>
						c.sourceConversationId === a &&
						JSON.stringify(c.message).includes("Proceed with B's tier?"),
				),
		);
		const askQuestion = withQuestion.comments.find(
			(c) =>
				c.sourceConversationId === a &&
				JSON.stringify(c.message).includes("Proceed with B's tier?"),
		);
		if (!askQuestion) throw new Error("missing Question");
		await conversations.sendIssueComment(
			"user",
			"owner",
			workspaceId,
			issue.id,
			{
				text: "Human says yes",
				replyToId: askQuestion.id,
			},
		);
		await waitFor(
			() => conversations.get("owner", a),
			(view) =>
				view?.status === "idle" &&
				view.messages.some(
					(m) =>
						!m.queued &&
						m.message.role === "assistant" &&
						JSON.stringify(m.message).includes("A continued"),
				),
		);
		expect(runsOfA).toBe(beforeA + 1);
		const lastA = aTranscripts.at(-1) ?? "";
		expect(lastA).toContain("B's answer for A");
		expect(lastA).toContain("Human says yes");
		expect(lastA).toContain('kind="reply"');
	});

	it("stops one execution root with its subtree, timer and background call while another root keeps working", async () => {
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Stop one",
		});
		let aActive!: () => void;
		const aActiveP = new Promise<void>((resolve) => {
			aActive = resolve;
		});
		let subActive!: () => void;
		const subActiveP = new Promise<void>((resolve) => {
			subActive = resolve;
		});
		let aAborted!: () => void;
		const aAbortedP = new Promise<void>((resolve) => {
			aAborted = resolve;
		});
		let subAborted!: () => void;
		const subAbortedP = new Promise<void>((resolve) => {
			subAborted = resolve;
		});
		let releaseB!: () => void;
		const bGate = new Promise<void>((resolve) => {
			releaseB = resolve;
		});
		let aRunAborted = false;
		let bRunAborted = false;
		stopWorker = await conversations.serveRuns(async (run) => {
			if (run.isSubagent) {
				subActive();
				await new Promise<void>((resolve) => {
					if (run.signal.aborted) resolve();
					else
						run.signal.addEventListener("abort", () => resolve(), {
							once: true,
						});
				});
				subAborted();
				await run.finish().catch(() => {});
				return;
			}
			if (run.agentMember?.id === "other") {
				await bGate;
				if (run.signal.aborted) bRunAborted = true;
				await run.save(fauxAssistantMessage("B still works"));
				await run.finish();
				return;
			}
			await run.timer?.set(60, "check later");
			await run.backgroundCalls?.start({
				serverId: "slow",
				toolCallId: "bg-stop",
				toolName: "crunch",
				reference: {} as never,
			});
			await run.subagents?.start("call-sub-stop", [
				{ brief: "wait", title: "Wait" },
			]);
			aActive();
			await new Promise<void>((resolve) => {
				if (run.signal.aborted) resolve();
				else
					run.signal.addEventListener("abort", () => resolve(), {
						once: true,
					});
			});
			aRunAborted = true;
			aAborted();
			await run.finish().catch(() => {});
		});
		const handed = await commentToAgents(conversations, {
			actorId: "owner",
			workspaceId: workspaceId,
			submissionId: "stop-one",
			issueId: issue.id,
			instruction: "Run both",
			agentIds: ["plain", "other"],
		});
		const a = handed.executions.find((e) => e.agentId === "plain")
			?.conversationId as string;
		const b = handed.executions.find((e) => e.agentId === "other")
			?.conversationId as string;
		await aActiveP;
		await subActiveP;
		const beforeA = await conversations.get("owner", a);
		expect(beforeA?.timer).not.toBeNull();
		expect(beforeA?.backgroundCalls.length).toBe(1);
		expect(beforeA?.status).toBe("running");
		expect((await conversations.get("owner", b))?.status).toBe("running");

		await conversations.stop("owner", a);
		await aAbortedP;
		await subAbortedP;
		await waitFor(
			() => conversations.get("owner", a),
			(view) => view?.status === "idle",
		);
		const afterA = await conversations.get("owner", a);
		expect(aRunAborted).toBe(true);
		expect(afterA?.timer).toBeNull();
		expect(afterA?.subagents[0]?.outcome).toBe("stopped");
		expect(afterA?.backgroundCalls[0]?.status).toBe("cancelled");

		// B keeps working and can no longer message the stopped A
		expect(bRunAborted).toBe(false);
		expect((await conversations.get("owner", b))?.status).toBe("running");
		expect(await conversations.listIssueAgentRecipients(b)).toEqual([]);
		releaseB();
		await waitFor(
			() => conversations.get("owner", b),
			(view) =>
				view?.status === "idle" &&
				view.messages.some(
					(m) =>
						m.message.role === "assistant" &&
						JSON.stringify(m.message).includes("B still works"),
				),
		);
	}, 15_000);

	it("keeps stopped roots from being woken by late replies, old queue items and timers", async () => {
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Stop all",
		});
		const runIds: string[] = [];
		stopWorker = await conversations.serveRuns(async (run) => {
			runIds.push(run.conversationId);
			await run.save(fauxAssistantMessage(`ok ${run.agentMember?.id}`));
			await run.finish();
		});
		const handed = await commentToAgents(conversations, {
			actorId: "owner",
			workspaceId: workspaceId,
			submissionId: "stop-all",
			issueId: issue.id,
			instruction: "Work",
			agentIds: ["plain", "other"],
		});
		const a = handed.executions.find((e) => e.agentId === "plain")
			?.conversationId as string;
		const b = handed.executions.find((e) => e.agentId === "other")
			?.conversationId as string;
		await waitFor(
			() =>
				conversations.listIssueComments("user", "owner", workspaceId, issue.id),
			(page) =>
				page.comments.filter((c) => c.authorKind === "agent").length === 2,
		);
		const asked = await conversations.sendIssueAgentMessage(a, {
			deliveryKey: "stop-all-ask",
			kind: "ask",
			to: "other",
			body: "Ask before stop",
		});
		await waitFor(
			() => conversations.get("owner", b),
			(view) =>
				view?.status === "idle" &&
				view.messages.some((m) =>
					JSON.stringify(m.message).includes("Ask before stop"),
				),
		);
		await conversations.stop("owner", handed.commentConversationId);
		await waitFor(
			() => conversations.get("owner", a),
			(view) => view?.status !== "running",
		);
		await waitFor(
			() => conversations.get("owner", b),
			(view) => view?.status !== "running",
		);
		const stoppedRows = await db
			.select({
				id: schema.conversation.id,
				stoppedAt: schema.conversation.stoppedAt,
			})
			.from(schema.conversation)
			.where(
				and(
					eq(schema.conversation.workspaceId, workspaceId),
					eq(schema.conversation.purpose, "issue_execution"),
				),
			);
		expect(stoppedRows.every((row) => row.stoppedAt !== null)).toBe(true);

		runIds.length = 0;
		await expect(
			conversations.sendIssueAgentMessage(b, {
				deliveryKey: "late-reply",
				kind: "reply",
				requestId: asked.id,
				body: "Late reply",
			}),
		).rejects.toMatchObject({ code: "not_executable" });
		await new Promise((resolve) => setTimeout(resolve, 100));
		expect(runIds).toEqual([]);

		// a stale Timer job for the stopped root delivers nothing and wakes nobody
		const [lastMessage] = await db
			.select({ id: schema.message.id })
			.from(schema.message)
			.where(eq(schema.message.conversationId, a))
			.orderBy(schema.message.id);
		const ringsAt = new Date(Date.now() - 1000);
		await db.insert(schema.timer).values({
			conversationId: a,
			note: "stale timer",
			ringsAt,
			messageId: lastMessage.id,
			model: "faux/faux-1",
			thinkingLevel: "off",
		});
		await timers.ring(a, ringsAt.getTime());
		await new Promise((resolve) => setTimeout(resolve, 100));
		const aAfterRing = await conversations.get("owner", a);
		expect(aAfterRing?.messages.some((m) => m.queued)).toBe(false);
		expect(runIds).toEqual([]);

		// an old queue item (a leftover running row with a wake input) does not start a Run
		await db.insert(schema.inbox).values({
			conversationId: a,
			message: {
				role: "user",
				content: "stale queued item",
				timestamp: Date.now(),
			},
			model: "faux/faux-1",
			thinkingLevel: "off",
			wake: true,
		});
		await db
			.update(schema.conversation)
			.set({ status: "running", jobId: null })
			.where(eq(schema.conversation.id, a));
		await conversations.requeue();
		await waitFor(
			() => conversations.get("owner", a),
			(view) => view?.status === "idle",
		);
		await new Promise((resolve) => setTimeout(resolve, 100));
		expect(runIds).toEqual([]);
	}, 15_000);

	it("stops using a Spend-Sponsor's authority when it fails instead of falling back to an old Sponsor", async () => {
		await addUser("bob", "bob@x.io");
		const workspaceId = await workspace();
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
			title: "Sponsor",
		});
		const runs: string[] = [];
		stopWorker = await conversations.serveRuns(async (run) => {
			runs.push(run.agentMember?.id ?? "");
			await run.save(fauxAssistantMessage("ok"));
			await run.finish();
		});
		const handed = await commentToAgents(conversations, {
			actorId: "owner",
			workspaceId: workspaceId,
			submissionId: "sponsor",
			issueId: issue.id,
			instruction: "Work",
			agentIds: ["other"],
		});
		const otherRoot = handed.executions[0].conversationId;
		await waitFor(
			() => conversations.get("bob", otherRoot),
			(view) =>
				view?.status === "idle" &&
				view.messages.some((m) => m.message.role === "assistant"),
		);
		expect(runs).toEqual(["other"]);
		await updateMemberRole("owner", workspaceId, {
			actorKind: "user",
			actorId: "bob",
			role: "viewer",
		});
		await expect(
			conversations.send("bob", {
				conversationId: otherRoot,
				text: "wake after sponsor revoked",
				wakeAgent: true,
			}),
		).rejects.toMatchObject({ code: "forbidden" });
		await expect(
			conversations.sendIssueComment("user", "owner", workspaceId, issue.id, {
				submissionId: "sponsor-revoked-mention",
				text: "still stopped",
				mentions: [{ actorKind: "agent", actorId: "other" }],
			}),
		).rejects.toMatchObject({ code: "agent_offline" });
		await new Promise((resolve) => setTimeout(resolve, 100));
		expect(runs).toEqual(["other"]);
		const page = await conversations.listIssueComments(
			"user",
			"owner",
			workspaceId,
			issue.id,
		);
		expect(page.executions).toEqual([]);
		expect(
			page.comments.some((comment) => comment.text === "still stopped"),
		).toBe(false);
		const [sponsorRow] = await db
			.select({ revokedAt: schema.conversation.revokedAt })
			.from(schema.conversation)
			.where(eq(schema.conversation.id, otherRoot));
		expect(sponsorRow.revokedAt).not.toBeNull();
	});

	it("bounds blocked replies to a stopped asker by the shared delivery budget", async () => {
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Blocked budget",
		});
		stopWorker = await conversations.serveRuns(async (run) => {
			await run.save(fauxAssistantMessage(`ok ${run.agentMember?.id}`));
			await run.finish();
		});
		const handed = await commentToAgents(conversations, {
			actorId: "owner",
			workspaceId: workspaceId,
			submissionId: "blocked-budget",
			issueId: issue.id,
			instruction: "Talk",
			agentIds: ["plain", "other"],
		});
		const a = handed.executions.find((e) => e.agentId === "plain")
			?.conversationId as string;
		const b = handed.executions.find((e) => e.agentId === "other")
			?.conversationId as string;
		await waitFor(
			() =>
				conversations.listIssueComments("user", "owner", workspaceId, issue.id),
			(page) =>
				page.comments.filter((c) => c.authorKind === "agent").length === 2,
		);
		const asked = await conversations.sendIssueAgentMessage(a, {
			deliveryKey: "ask-to-stopped",
			kind: "ask",
			to: "other",
			body: "Question",
		});
		await conversations.stopIssueExecution("owner", workspaceId, issue.id, a);

		const codes: string[] = [];
		for (let i = 0; i < 10; i++) {
			try {
				await conversations.sendIssueAgentMessage(b, {
					deliveryKey: `blocked-reply-${i}`,
					kind: "reply",
					requestId: asked.id,
					body: `Reply ${i}`,
				});
				codes.push("ok");
			} catch (error) {
				codes.push((error as { code?: string }).code ?? "unknown");
			}
		}
		expect(codes.filter((code) => code === "agent_unavailable")).toHaveLength(
			7,
		);
		expect(
			codes.filter((code) => code === "agent_delivery_limit"),
		).toHaveLength(3);

		const rows = await db
			.select({
				status: schema.issueAgentMessage.status,
				blockedReason: schema.issueAgentMessage.blockedReason,
			})
			.from(schema.issueAgentMessage)
			.where(eq(schema.issueAgentMessage.issueId, issue.id));
		expect(rows.filter((row) => row.status === "delivered")).toHaveLength(1);
		expect(
			rows
				.filter((row) => row.status === "blocked")
				.map((row) => row.blockedReason),
		).toEqual(Array(7).fill("target_stopped"));
		const [handoffRow] = await db
			.select({ deliveries: schema.issueHandoff.agentDeliveries })
			.from(schema.issueHandoff)
			.where(eq(schema.issueHandoff.instructionMessageId, handed.commentId));
		expect(handoffRow.deliveries).toBe(8);

		const page = await conversations.listIssueComments(
			"user",
			"owner",
			workspaceId,
			issue.id,
		);
		expect(
			page.comments.filter(
				(c) =>
					(c.agentMessage as { status?: string } | null)?.status === "blocked",
			),
		).toHaveLength(7);

		// replaying a recorded blocked key returns the same refusal and writes nothing
		await expect(
			conversations.sendIssueAgentMessage(b, {
				deliveryKey: "blocked-reply-0",
				kind: "reply",
				requestId: asked.id,
				body: "Reply 0",
			}),
		).rejects.toMatchObject({ code: "agent_unavailable" });
		expect(
			await db
				.select({ id: schema.issueAgentMessage.id })
				.from(schema.issueAgentMessage)
				.where(eq(schema.issueAgentMessage.issueId, issue.id)),
		).toHaveLength(8);
	});
});
