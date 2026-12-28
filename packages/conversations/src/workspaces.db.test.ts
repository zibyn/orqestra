import {
	createModels,
	fauxAssistantMessage,
	fauxProvider,
} from "@earendil-works/pi-ai";
import type { AgentDefinition } from "@orqestra/agents";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import type { RunHandle, Snapshots } from "./index.ts";

// Needs a migrated, throwaway Postgres: TEST_DATABASE_URL is wiped before every test
const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;
const { db } = await import("@orqestra/db");
const schema = await import("@orqestra/db/schema");
const { and, desc, eq, isNull, sql } = await import("drizzle-orm");
const { createConversations, DEFAULT_LIMITS, summarizeUsage } = await import(
	"./index.ts"
);
const { commentToAgents, noMcpServerDeletes } = await import("./testing.ts");
const { memoryStore } = await import("@orqestra/db/store");
const { memoryOrrery } = await import("@orqestra/integrations/testing");
const { testMemoryService } = await import("@orqestra/memory/testing");
const {
	addAgentMember,
	addUserMember,
	archiveWorkspace,
	createWorkspace,
	createIssue,
	deleteIssue,
	markDeleting,
	removeMember,
	updateWorkspace,
	updateWorkspaceAgentConfig,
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
const plain = {
	...agent("plain"),
	toolPolicy: {
		builtin: [],
		mcp: [],
		skills: [
			"00000000-0000-4000-8000-000000000011",
			"00000000-0000-4000-8000-000000000012",
		],
		personal: false,
	},
};
const piModels = createModels();
piModels.setProvider(faux.provider);
const config = {
	agents: [plain],
	models: faux.models,
	streamSimple: piModels.streamSimple.bind(piModels),
	defaultAgent: plain,
	skills: {
		pdf: {
			id: "00000000-0000-4000-8000-000000000011",
			versionId: 1,
			description: "PDFs",
			disableModelInvocation: false,
		},
		doc: {
			id: "00000000-0000-4000-8000-000000000012",
			versionId: 2,
			description: "Docs",
			disableModelInvocation: false,
		},
	},
	sandboxProvider: { url: "http://o", token: "t", cpu: 2, memory: 2 ** 31 },
	tools: {},
	mcpServers: {},
	limits: { ...DEFAULT_LIMITS },
} as unknown as Snapshots;

const memories = await testMemoryService();
const conversations = createConversations({
	capabilities: {
		...noMcpServerDeletes,
		current: async () => config,
		skillFiles: async (versionId, path) =>
			[
				{
					path: "SKILL.md",
					content: new TextEncoder().encode(
						versionId === 1
							? "---\nname: pdf\n---\nPDF steps."
							: "---\nname: doc\n---\nDoc steps.",
					),
				},
			].filter((file) => path === undefined || file.path === path),
	},
	store: memoryStore().store,
	memoryService: memories.service,
});
afterAll(() => memories.cleanup());

async function waitFor<T>(read: () => Promise<T>, ok: (v: T) => boolean) {
	for (let i = 0; i < 100; i++) {
		const v = await read();
		if (ok(v)) return v;
		await new Promise((r) => setTimeout(r, 50));
	}
	throw new Error("timed out");
}

const idle =
	(n: number) => (v: Awaited<ReturnType<typeof conversations.get>>) =>
		v?.status === "idle" && v.messages.length === n;

/** A User who has signed in at least once, as the email lookup reads them. */
const addUser = (id: string, email: string) =>
	db
		.insert(schema.user)
		.values({ id, name: id, email, lastActiveAt: new Date() });

/** An Issue's shared comment Conversation. */
async function workspaceConversation(actor: string, workspaceId: string) {
	const issue = await createIssue("user", actor, workspaceId, {
		title: crypto.randomUUID(),
	});
	return conversations.ensureIssueConversation(actor, workspaceId, issue.id);
}

/** An Issue's shared comment Conversation, created lazily by the caller. */
async function workspaceCommentConversation(
	actor: string,
	workspaceId: string,
) {
	const issue = await createIssue("user", actor, workspaceId, {
		title: crypto.randomUUID(),
	});
	return conversations.ensureIssueConversation(actor, workspaceId, issue.id);
}

/** Hands a new Issue's text to its `plain` Agent in a fresh execution root and returns that root's id. */
async function sendWorkspace(actor: string, workspaceId: string, text: string) {
	const issue = await createIssue("user", actor, workspaceId, {
		title: crypto.randomUUID(),
	});
	const handed = await commentToAgents(conversations, {
		actorId: actor,
		workspaceId: workspaceId,
		submissionId: crypto.randomUUID(),
		issueId: issue.id,
		instruction: text,
		agentIds: ["plain"],
	});
	return handed.executions[0].conversationId;
}

/** A Workspace's top-level Conversations, for assertions where the sidebar leaves them out. */
const topLevel = (workspaceId: string) =>
	db
		.select({ id: schema.conversation.id })
		.from(schema.conversation)
		.where(
			and(
				eq(schema.conversation.workspaceId, workspaceId),
				isNull(schema.conversation.parentId),
			),
		)
		.orderBy(desc(schema.conversation.createdAt));

describe.skipIf(!url)("Workspace Conversations (Postgres)", () => {
	beforeEach(async () => {
		await db.execute(
			sql`truncate workspace, conversation, usage, limits, "user" cascade`,
		);
	});

	it("refuses a Viewer's write with forbidden and a non-member's with not found", async () => {
		await addUser("viewer", "viewer@x.io");
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addAgentMember("owner", workspaceId, {
			agentId: "plain",
			role: "editor",
		});
		await addUserMember("owner", workspaceId, {
			email: "viewer@x.io",
			role: "viewer",
		});
		const id = await workspaceCommentConversation("owner", workspaceId);
		await expect(
			conversations.send("viewer", { conversationId: id, text: "hi" }),
		).rejects.toMatchObject({ code: "forbidden" });
		await expect(
			conversations.send("other", { conversationId: id, text: "hi" }),
		).rejects.toMatchObject({ code: "not_found" });
	});

	it("refuses a /skill the Workspace Agent Config excludes in an Issue comment before expanding it", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addAgentMember("owner", workspaceId, {
			agentId: "plain",
			role: "editor",
		});
		const definition = {
			name: "plain",
			description: "test Agent",
			instructions: "",
			pickable: true,
			default: false,
			toolPolicy: {
				builtin: "all",
				mcp: "all",
				skills: [
					"00000000-0000-4000-8000-000000000011",
					"00000000-0000-4000-8000-000000000012",
				],
				personal: false,
			},
		};
		await db
			.insert(schema.agent)
			.values({ id: "plain", definition })
			.onConflictDoUpdate({ target: schema.agent.id, set: { definition } });
		await updateWorkspaceAgentConfig("owner", workspaceId, "plain", {
			allowedSkillIds: ["00000000-0000-4000-8000-000000000011"],
		});
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Use a Skill",
		});
		const handed = await commentToAgents(conversations, {
			actorId: "owner",
			workspaceId: workspaceId,
			submissionId: "skill-issue",
			issueId: issue.id,
			instruction: "Start",
			agentIds: ["plain"],
		});
		await conversations.stop("owner", handed.executions[0].conversationId);
		await expect(
			conversations.sendIssueComment("user", "owner", workspaceId, issue.id, {
				text: "/skill:doc do it",
			}),
		).rejects.toThrow("This Skill is unavailable");
		expect(
			(
				await conversations.listIssueComments(
					"user",
					"owner",
					workspaceId,
					issue.id,
				)
			).comments.some((comment) => comment.text.includes("do it")),
		).toBe(false);

		await conversations.sendIssueComment(
			"user",
			"owner",
			workspaceId,
			issue.id,
			{
				text: "/skill:pdf do it",
			},
		);
		const page = await conversations.listIssueComments(
			"user",
			"owner",
			workspaceId,
			issue.id,
		);
		const comment = page.comments.find((c) =>
			JSON.stringify(c.message).includes("PDF steps"),
		) as { message: unknown };
		expect(comment).toBeDefined();
		const content = (comment.message as { content: unknown }).content;
		expect(
			typeof content === "string"
				? content
				: (content as { text?: string }[]).map((p) => p.text).join("\n"),
		).toBe(
			'<skill name="pdf" location="/workspace/.skills/pdf/SKILL.md">\nReferences are relative to /workspace/.skills/pdf.\n\nPDF steps.\n</skill>\n\ndo it',
		);
	});

	it("stores a Workspace Conversation and hides it from a non-Collaborator", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addAgentMember("owner", workspaceId, {
			agentId: "plain",
			role: "editor",
		});
		const id = await workspaceCommentConversation("owner", workspaceId);
		expect(await conversations.get("owner", id)).toEqual(
			expect.objectContaining({
				workspace: {
					id: workspaceId,
					name: "Paper",
					role: "owner",
					state: "active",
				},
			}),
		);
		expect(await conversations.get("other", id)).toBeUndefined();
		expect(await conversations.list("other")).toEqual([]);
		// personal listings stay personal; the Workspace's Threads list on its own page
		expect(await conversations.list("owner")).toEqual([]);
		expect((await topLevel(workspaceId)).map((c) => c.id)).toEqual([id]);
	});

	it("keeps an Issue's shared comment Conversation inside its Workspace", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addAgentMember("owner", workspaceId, {
			agentId: "plain",
			role: "editor",
		});
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Discuss",
		});
		const id = await conversations.ensureIssueConversation(
			"owner",
			workspaceId,
			issue.id,
		);
		await conversations.sendIssueComment(
			"user",
			"owner",
			workspaceId,
			issue.id,
			{ text: "hi" },
		);
		expect(await conversations.get("owner", id)).toEqual(
			expect.objectContaining({
				workspace: {
					id: workspaceId,
					name: "Paper",
					role: "owner",
					state: "active",
				},
			}),
		);
		// a non-Collaborator cannot read or write it either
		expect(await conversations.get("other", id)).toBeUndefined();
		await expect(
			conversations.sendIssueComment("user", "other", workspaceId, issue.id, {
				text: "hi",
			}),
		).rejects.toMatchObject({ code: "not_found" });
	});

	it("lets a Viewer read but refuses every write with forbidden", async () => {
		await addUser("viewer", "viewer@x.io");
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addAgentMember("owner", workspaceId, {
			agentId: "plain",
			role: "editor",
		});
		await addUserMember("owner", workspaceId, {
			email: "viewer@x.io",
			role: "viewer",
		});
		const id = await workspaceCommentConversation("owner", workspaceId);
		expect(await conversations.get("viewer", id)).toBeTruthy();
		const body = () =>
			new ReadableStream<Uint8Array>({
				start(controller) {
					controller.enqueue(new Uint8Array([1]));
					controller.close();
				},
			});
		for (const write of [
			() => conversations.send("viewer", { conversationId: id, text: "hi" }),
			() => conversations.upload("viewer", id, "a.txt", body()),
			() => conversations.rename("viewer", id, "mine"),
			() => conversations.delete("viewer", id),
			() => conversations.stop("viewer", id),
			() => conversations.retry("viewer", id),
			() => conversations.cancelTimer("viewer", id),
			() => conversations.cancelBackgroundCall("viewer", id, "call"),
			() => conversations.undoMemory("viewer", id, "call"),
			() => conversations.seen("viewer", id),
		])
			await expect(write()).rejects.toMatchObject({ code: "forbidden" });
	});

	it("answers a non-member's write as not found", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addAgentMember("owner", workspaceId, {
			agentId: "plain",
			role: "editor",
		});
		const id = await workspaceConversation("owner", workspaceId);
		await expect(
			conversations.send("other", { conversationId: id, text: "hi" }),
		).rejects.toMatchObject({ code: "not_found" });
		for (const write of [
			() => conversations.rename("other", id, "mine"),
			() => conversations.delete("other", id),
			() => conversations.stop("other", id),
			() => conversations.retry("other", id),
			() => conversations.cancelTimer("other", id),
			() => conversations.seen("other", id),
		])
			expect(await write()).toBe(false);
		expect(
			await conversations.upload(
				"other",
				id,
				"a.txt",
				new ReadableStream<Uint8Array>({
					start(controller) {
						controller.close();
					},
				}),
			),
		).toBeUndefined();
	});

	it("refuses writes in an archived Workspace with archived", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addAgentMember("owner", workspaceId, {
			agentId: "plain",
			role: "editor",
		});
		const id = await workspaceConversation("owner", workspaceId);
		await db
			.update(schema.workspace)
			.set({ state: "archived" })
			.where(eq(schema.workspace.id, workspaceId));
		await expect(
			conversations.send("owner", { conversationId: id, text: "hi" }),
		).rejects.toMatchObject({ code: "archived" });
		// reading it still works
		expect(await conversations.get("owner", id)).toBeTruthy();
	});

	it("lets an Editor rename a Thread but only its creator or the Owner stop, retry or delete it", async () => {
		await addUser("ed1", "ed1@x.io");
		await addUser("ed2", "ed2@x.io");
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addAgentMember("owner", workspaceId, {
			agentId: "plain",
			role: "editor",
		});
		await addUserMember("owner", workspaceId, {
			email: "ed1@x.io",
			role: "editor",
		});
		await addUserMember("owner", workspaceId, {
			email: "ed2@x.io",
			role: "editor",
		});
		const byOwner = await workspaceCommentConversation("owner", workspaceId);
		// an Editor may read it, but only its creator or the Owner may rename, stop, retry or delete it
		for (const action of [
			() => conversations.rename("ed1", byOwner, "edited"),
			() => conversations.stop("ed1", byOwner),
			() => conversations.retry("ed1", byOwner),
			() => conversations.delete("ed1", byOwner),
		])
			await expect(action()).rejects.toMatchObject({ code: "forbidden" });
		expect(await conversations.rename("owner", byOwner, "theirs")).toBe(true);
		expect(await conversations.stop("owner", byOwner)).toBeDefined();
		await expect(conversations.retry("owner", byOwner)).rejects.toMatchObject({
			code: "not_executable",
		});
		await expect(conversations.delete("owner", byOwner)).rejects.toMatchObject({
			code: "forbidden",
		});
	});

	it("removes a Collaborator's access while the Workspace's Conversations stay", async () => {
		await addUser("ada", "ada@x.io");
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addAgentMember("owner", workspaceId, {
			agentId: "plain",
			role: "editor",
		});
		await addUserMember("owner", workspaceId, {
			email: "ada@x.io",
			role: "editor",
		});
		const id = await workspaceCommentConversation("ada", workspaceId);
		expect(await conversations.get("ada", id)).toBeTruthy();
		await removeMember("owner", workspaceId, {
			actorKind: "user",
			actorId: "ada",
		});
		expect(await conversations.get("ada", id)).toBeUndefined();
		// the Conversation is still there for the Owner
		expect(await conversations.get("owner", id)).toBeTruthy();
		expect((await topLevel(workspaceId)).map((c) => c.id)).toEqual([id]);
	});

	it("makes a Workspace's content unreadable the moment its deletion is asked for", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addAgentMember("owner", workspaceId, {
			agentId: "plain",
			role: "editor",
		});
		const id = await workspaceCommentConversation("owner", workspaceId);
		await db.insert(schema.libraryFile).values({
			userId: "owner",
			workspaceId,
			name: "a.txt",
			size: 1,
			key: "files/a",
			origin: "upload",
			scope: "library",
		});
		expect(await conversations.get("owner", id)).toBeTruthy();
		expect(
			(await conversations.listFiles("owner", { workspaceId }))?.files,
		).toHaveLength(1);

		await archiveWorkspace("owner", workspaceId);
		// archived stays readable, on its own page
		expect(await conversations.get("owner", id)).toBeTruthy();
		expect((await topLevel(workspaceId)).map((c) => c.id)).toEqual([id]);

		await markDeleting("owner", workspaceId);
		expect(await conversations.get("owner", id)).toBeUndefined();
		expect(
			await conversations.listFiles("owner", { workspaceId }),
		).toBeUndefined();
		expect(await conversations.list("owner")).toEqual([]);
	});

	it("lists an archived Workspace's Conversations only on its own page", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addAgentMember("owner", workspaceId, {
			agentId: "plain",
			role: "editor",
		});
		const id = await workspaceCommentConversation("owner", workspaceId);
		const personal = await conversations.start("owner", "plain");
		await archiveWorkspace("owner", workspaceId);

		expect((await conversations.list("owner")).map((c) => c.id)).toEqual([
			personal,
		]);
		expect(await conversations.get("owner", id)).toBeTruthy();
		expect((await topLevel(workspaceId)).map((c) => c.id)).toEqual([id]);
	});

	it("returns no stream to a non-member and closes a removed Collaborator's", async () => {
		await addUser("ada", "ada@x.io");
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addAgentMember("owner", workspaceId, {
			agentId: "plain",
			role: "editor",
		});
		await addUserMember("owner", workspaceId, {
			email: "ada@x.io",
			role: "editor",
		});
		const id = await workspaceCommentConversation("owner", workspaceId);
		const aborted = new AbortController();
		expect(
			await conversations.subscribe("other", id, aborted.signal),
		).toBeUndefined();

		const stream = await conversations.subscribe("ada", id, aborted.signal);
		expect(stream).toBeDefined();
		const reader = stream?.getReader();
		await removeMember("owner", workspaceId, {
			actorKind: "user",
			actorId: "ada",
		});
		const done = await Promise.race([
			reader?.read().then((r) => r.done),
			new Promise<"timeout">((resolve) =>
				setTimeout(() => resolve("timeout"), 5000),
			),
		]);
		expect(done).toBe(true);
		aborted.abort();
	});

	it("rejects a purge whose storage delete fails, keeping the File row for the retry", async () => {
		const base = memoryStore();
		const purging = createConversations({
			capabilities: {
				...noMcpServerDeletes,
				current: async () => config,
				skillFiles: async () => [],
			},
			store: {
				...base.store,
				delete: async () => {
					throw new Error("storage down");
				},
			},
		});
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addAgentMember("owner", workspaceId, {
			agentId: "plain",
			role: "editor",
		});
		await db.insert(schema.libraryFile).values({
			userId: "owner",
			workspaceId,
			name: "a.txt",
			size: 1,
			key: "files/a",
			origin: "upload",
			scope: "library",
		});

		await expect(purging.purgeWorkspace(workspaceId)).rejects.toThrow(
			"storage down",
		);
		const rows = await db
			.select({ id: schema.libraryFile.id })
			.from(schema.libraryFile)
			.where(eq(schema.libraryFile.workspaceId, workspaceId));
		expect(rows).toHaveLength(1);
	});

	it("lists a Workspace's top-level Conversations for a Collaborator only", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addAgentMember("owner", workspaceId, {
			agentId: "plain",
			role: "editor",
		});
		const included = await workspaceCommentConversation("owner", workspaceId);
		await conversations.start("owner", "plain");
		expect((await topLevel(workspaceId)).map((c) => c.id)).toEqual([included]);
		expect(await conversations.get("other", included)).toBeUndefined();
	});

	it("shares one persistent Sandbox across a Workspace's Issue Conversations", async () => {
		const o = memoryOrrery();
		const provider = config.sandboxProvider as NonNullable<
			typeof config.sandboxProvider
		>;
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		const otherWorkspace = await createWorkspace("owner", { name: "Other" });
		for (const id of [workspaceId, otherWorkspace])
			await addAgentMember("owner", id, {
				agentId: "plain",
				role: "editor",
			});
		const first = await workspaceConversation("owner", workspaceId);
		const second = await workspaceConversation("owner", workspaceId);
		const elsewhere = await workspaceConversation("owner", otherWorkspace);
		const { ensureSandbox } = await import("./index.ts");

		const ids = [
			(await ensureSandbox(first, o.client, provider)).id,
			(await ensureSandbox(second, o.client, provider)).id,
			(await ensureSandbox(elsewhere, o.client, provider)).id,
		];
		expect(ids).toEqual(["sb1", "sb1", "sb2"]);
		expect(o.calls.filter((c) => c.startsWith("createSandbox"))).toHaveLength(
			2,
		);
		const conversations = await db
			.select({
				id: schema.conversation.id,
				sandboxId: schema.conversation.sandboxId,
			})
			.from(schema.conversation);
		expect(conversations.every((c) => c.sandboxId === null)).toBe(true);
		const workspaces = await db
			.select({
				id: schema.workspace.id,
				sandboxId: schema.workspace.sandboxId,
			})
			.from(schema.workspace);
		expect(workspaces.map((w) => [w.id, w.sandboxId]).sort()).toEqual(
			[
				[otherWorkspace, "sb2"],
				[workspaceId, "sb1"],
			].sort(),
		);
	});

	it("claims the Workspace Sandbox once under its row lock when two Issue Conversations ask at once", async () => {
		const o = memoryOrrery();
		const provider = config.sandboxProvider as NonNullable<
			typeof config.sandboxProvider
		>;
		let creates = 0;
		const client: typeof o.client = {
			...o.client,
			createSandbox: async (request, options) => {
				creates++;
				await new Promise((resolve) => setTimeout(resolve, 100));
				return o.client.createSandbox(request, options);
			},
		};
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addAgentMember("owner", workspaceId, {
			agentId: "plain",
			role: "editor",
		});
		const first = await workspaceConversation("owner", workspaceId);
		const second = await workspaceConversation("owner", workspaceId);
		const { ensureSandbox } = await import("./index.ts");

		const [a, b] = await Promise.all([
			ensureSandbox(first, client, provider),
			ensureSandbox(second, client, provider),
		]);
		expect(a.id).toBe(b.id);
		expect(creates).toBe(1);
		const [saved] = await db
			.select({ sandboxId: schema.workspace.sandboxId })
			.from(schema.workspace)
			.where(eq(schema.workspace.id, workspaceId));
		expect(saved.sandboxId).toBe(a.id);
	});

	it("deletes an Issue Conversation without deleting the Workspace Sandbox, keeps it on archive and deletes it on purge", async () => {
		const o = memoryOrrery();
		const provider = config.sandboxProvider as NonNullable<
			typeof config.sandboxProvider
		>;
		const purging = createConversations({
			capabilities: {
				...noMcpServerDeletes,
				current: async () => config,
				skillFiles: async () => [],
			},
			store: memoryStore().store,
			orrery: () => o.client,
		});
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addAgentMember("owner", workspaceId, {
			agentId: "plain",
			role: "editor",
		});
		const firstIssue = await createIssue("user", "owner", workspaceId, {
			title: "First delete",
		});
		const firstHandoff = await commentToAgents(purging, {
			actorId: "owner",
			workspaceId: workspaceId,
			submissionId: "delete-sandbox-first",
			issueId: firstIssue.id,
			instruction: "Work",
			agentIds: ["plain"],
		});
		const first = firstHandoff.executions[0].conversationId;
		await purging.stop("owner", first);
		const secondIssue = await createIssue("user", "owner", workspaceId, {
			title: "Second",
		});
		const secondHandoff = await commentToAgents(purging, {
			actorId: "owner",
			workspaceId: workspaceId,
			submissionId: "delete-sandbox-second",
			issueId: secondIssue.id,
			instruction: "Work",
			agentIds: ["plain"],
		});
		const second = secondHandoff.executions[0].conversationId;
		await purging.stop("owner", second);
		const [sub] = await db
			.insert(schema.conversation)
			.values({
				userId: "owner",
				workspaceId,
				issueId: firstIssue.id,
				parentId: first,
				agentId: "plain",
			})
			.returning();
		const { ensureSandbox } = await import("./index.ts");
		const ids = [
			(await ensureSandbox(first, o.client, provider)).id,
			(await ensureSandbox(second, o.client, provider)).id,
			(await ensureSandbox(sub.id, o.client, provider)).id,
		];
		expect(ids).toEqual(["sb1", "sb1", "sb1"]);

		await deleteIssue("user", "owner", workspaceId, firstIssue.id);
		expect(o.calls).not.toContain("deleteSandbox sb1");
		expect(o.state("sb1")).toBe("ready");
		const [saved] = await db
			.select({ sandboxId: schema.workspace.sandboxId })
			.from(schema.workspace)
			.where(eq(schema.workspace.id, workspaceId));
		expect(saved.sandboxId).toBe("sb1");

		await archiveWorkspace("owner", workspaceId);
		expect(o.calls).not.toContain("deleteSandbox sb1");
		expect(o.state("sb1")).toBe("ready");

		await purging.purgeWorkspace(workspaceId);
		expect(o.calls).toContain("deleteSandbox sb1");
		expect(o.state("sb1")).toBe("deleted");
	});

	it("keeps personal and shared or private Integration Session Sandboxes on their Conversations", async () => {
		const o = memoryOrrery();
		const provider = config.sandboxProvider as NonNullable<
			typeof config.sandboxProvider
		>;
		const purging = createConversations({
			capabilities: {
				...noMcpServerDeletes,
				current: async () => config,
				skillFiles: async () => [],
			},
			store: memoryStore().store,
			orrery: () => o.client,
		});
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addAgentMember("owner", workspaceId, {
			agentId: "plain",
			role: "editor",
		});
		const issueConv = await workspaceConversation("owner", workspaceId);
		const personal = await conversations.start("owner", "plain");
		const shared = await conversations.start("owner", "plain");
		const privateSession = await conversations.start("owner", "plain");
		await db.insert(schema.integrationSession).values([
			{
				kind: "github",
				sessionId: "acme/web#1",
				conversationId: shared,
				shared: true,
			},
			{
				kind: "email",
				sessionId: "mail-1",
				conversationId: privateSession,
				shared: false,
			},
		]);
		const { ensureSandbox } = await import("./index.ts");
		const ids = [
			(await ensureSandbox(issueConv, o.client, provider)).id,
			(await ensureSandbox(personal, o.client, provider)).id,
			(await ensureSandbox(shared, o.client, provider)).id,
			(await ensureSandbox(privateSession, o.client, provider)).id,
		];
		expect(ids).toEqual(["sb1", "sb2", "sb3", "sb4"]);
		const rows = await db
			.select({
				id: schema.conversation.id,
				sandboxId: schema.conversation.sandboxId,
			})
			.from(schema.conversation);
		const stored = new Map(rows.map((r) => [r.id, r.sandboxId]));
		expect(stored.get(issueConv)).toBeNull();
		expect(stored.get(personal)).toBe("sb2");
		expect(stored.get(shared)).toBe("sb3");
		expect(stored.get(privateSession)).toBe("sb4");
		const [savedWorkspace] = await db
			.select({ sandboxId: schema.workspace.sandboxId })
			.from(schema.workspace)
			.where(eq(schema.workspace.id, workspaceId));
		expect(savedWorkspace.sandboxId).toBe("sb1");
		expect(
			await db
				.select({
					sessionId: schema.integrationSession.sessionId,
					shared: schema.integrationSession.shared,
				})
				.from(schema.integrationSession),
		).toEqual(
			expect.arrayContaining([
				{ sessionId: "acme/web#1", shared: true },
				{ sessionId: "mail-1", shared: false },
			]),
		);

		expect(await purging.delete("owner", personal)).toBe(true);
		expect(o.state("sb2")).toBe("deleted");
		for (const id of ["sb1", "sb3", "sb4"])
			expect(o.state(id)).not.toBe("deleted");
	});

	it("copies an Issue Conversation's uploaded attachment into the Workspace Sandbox", async () => {
		const o = memoryOrrery();
		const sandboxed = createConversations({
			capabilities: {
				...noMcpServerDeletes,
				current: async () => config,
				skillFiles: async () => [],
			},
			store: memoryStore().store,
			orrery: () => o.client,
		});
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addAgentMember("owner", workspaceId, {
			agentId: "plain",
			role: "editor",
		});
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Read the file",
		});
		const handed = await commentToAgents(sandboxed, {
			actorId: "owner",
			workspaceId: workspaceId,
			submissionId: "sandbox-issue",
			issueId: issue.id,
			instruction: "Read the file",
			agentIds: ["plain"],
		});
		const conversationId = handed.executions[0].conversationId;
		const commentConversationId = handed.commentConversationId;
		await sandboxed.stop("owner", conversationId);
		const stream = () =>
			new ReadableStream<Uint8Array>({
				start(controller) {
					controller.enqueue(new TextEncoder().encode("hello"));
					controller.close();
				},
			});
		await sandboxed.upload("owner", commentConversationId, "a.txt", stream());
		await sandboxed.sendIssueComment("user", "owner", workspaceId, issue.id, {
			text: "read this",
			attachments: ["a.txt"],
		});

		expect(
			new TextDecoder().decode(
				o.files("sb1").get(`uploads/${commentConversationId}/a.txt`),
			),
		).toBe("hello");
		const [saved] = await db
			.select({ sandboxId: schema.workspace.sandboxId })
			.from(schema.workspace)
			.where(eq(schema.workspace.id, workspaceId));
		expect(saved.sandboxId).toBe("sb1");
		const [conv] = await db
			.select({ sandboxId: schema.conversation.sandboxId })
			.from(schema.conversation)
			.where(eq(schema.conversation.id, conversationId));
		expect(conv.sandboxId).toBeNull();
	});

	it("keeps same-named attachments of two Issue Conversations apart in the shared Workspace Sandbox", async () => {
		const o = memoryOrrery();
		const sandboxed = createConversations({
			capabilities: {
				...noMcpServerDeletes,
				current: async () => config,
				skillFiles: async () => [],
			},
			store: memoryStore().store,
			orrery: () => o.client,
		});
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addAgentMember("owner", workspaceId, {
			agentId: "plain",
			role: "editor",
		});
		const issueOf = async (title: string) => {
			const issue = await createIssue("user", "owner", workspaceId, { title });
			const handed = await commentToAgents(sandboxed, {
				actorId: "owner",
				workspaceId: workspaceId,
				submissionId: crypto.randomUUID(),
				issueId: issue.id,
				instruction: "Attach files",
				agentIds: ["plain"],
			});
			const conversationId = handed.executions[0].conversationId;
			const commentConversationId = handed.commentConversationId;
			await sandboxed.stop("owner", conversationId);
			return { issue, conversationId, commentConversationId };
		};
		const first = await issueOf("First");
		const second = await issueOf("Second");
		const stream = (body: string) =>
			new ReadableStream<Uint8Array>({
				start(controller) {
					controller.enqueue(new TextEncoder().encode(body));
					controller.close();
				},
			});
		await sandboxed.upload(
			"owner",
			first.commentConversationId,
			"report.pdf",
			stream("one"),
		);
		await sandboxed.upload(
			"owner",
			second.commentConversationId,
			"report.pdf",
			stream("two"),
		);
		await sandboxed.sendIssueComment(
			"user",
			"owner",
			workspaceId,
			first.issue.id,
			{
				text: "first",
				attachments: ["report.pdf"],
			},
		);
		await sandboxed.sendIssueComment(
			"user",
			"owner",
			workspaceId,
			second.issue.id,
			{ text: "second", attachments: ["report.pdf"] },
		);

		const commentOf = async (issueId: string) => {
			const page = await sandboxed.listIssueComments(
				"user",
				"owner",
				workspaceId,
				issueId,
			);
			const comment = page.comments.find(
				(candidate) => candidate.attachments.length > 0,
			);
			if (!comment) throw new Error("missing comment");
			return comment;
		};
		const one = await commentOf(first.issue.id);
		const two = await commentOf(second.issue.id);
		const [pathOne, pathTwo] = [
			one.attachments[0].path,
			two.attachments[0].path,
		];
		expect(pathOne).not.toBe(pathTwo);
		const files = o.files("sb1");
		const body = (path: string) =>
			new TextDecoder().decode(files.get(path.slice("/workspace/".length)));
		expect(body(pathOne)).toBe("one");
		expect(body(pathTwo)).toBe("two");
		const prompt = (comment: typeof one) =>
			(
				comment.message as {
					content?: { type: string; text?: string }[];
				}
			).content?.find(
				(part) => part.type === "text" && part.text?.includes("Attached files"),
			)?.text;
		expect(prompt(one)).toContain(pathOne);
		expect(prompt(two)).toContain(pathTwo);
	});
});

describe.skipIf(!url)("Workspace Runs (Postgres, scripted Runs)", () => {
	let stopWorker: (() => Promise<void>) | undefined;
	beforeEach(async () => {
		await db.execute(
			sql`truncate workspace, conversation, usage, limits, "user" cascade`,
		);
	});
	// a worker of the test before must not take this one's Runs
	afterEach(async () => {
		await stopWorker?.();
		stopWorker = undefined;
	});

	it("exposes the Issue's immutable number on the RunHandle", async () => {
		let seen: RunHandle["issue"];
		stopWorker = await conversations.serveRuns(async (run: RunHandle) => {
			seen = run.issue;
			await run.save(fauxAssistantMessage("ok"));
			await run.finish();
		});
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addAgentMember("owner", workspaceId, {
			agentId: "plain",
			role: "editor",
		});
		const id = await sendWorkspace("owner", workspaceId, "hi");
		await waitFor(() => conversations.get("owner", id), idle(2));

		expect(seen).toMatchObject({ number: 1 });
	});

	it("purges a Workspace's Conversations, Files, objects, Sandbox and row, keeps Usage, and is safe to run twice", async () => {
		const s = memoryStore();
		const o = memoryOrrery();
		const purging = createConversations({
			capabilities: {
				...noMcpServerDeletes,
				current: async () => config,
				skillFiles: async () => [],
			},
			store: s.store,
			orrery: () => o.client,
		});
		stopWorker = await purging.serveRuns(async (run) => {
			await run.attach("notes.txt", new Blob(["hello"]).stream());
			await run.save(fauxAssistantMessage("ok"));
			await run.finish();
		});
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addAgentMember("owner", workspaceId, {
			agentId: "plain",
			role: "editor",
		});
		const purgeIssue = await createIssue("user", "owner", workspaceId, {
			title: "Purge run",
		});
		const handed = await commentToAgents(purging, {
			actorId: "owner",
			workspaceId: workspaceId,
			submissionId: "purge-run",
			issueId: purgeIssue.id,
			instruction: "hi",
			agentIds: ["plain"],
		});
		const id = handed.executions[0].conversationId;
		await waitFor(() => purging.get("owner", id), idle(2));
		// an unsent upload on another Workspace Conversation goes with the Conversation
		const otherIssue = await createIssue("user", "owner", workspaceId, {
			title: "Other purge",
		});
		const other = await purging.ensureIssueConversation(
			"owner",
			workspaceId,
			otherIssue.id,
		);
		await purging.upload(
			"owner",
			other,
			"draft.txt",
			new Blob(["draft"]).stream(),
		);
		// the Workspace's own Sandbox, which Phase A normally leaves unset
		const sandbox = await o.client.createSandbox({ cpu: 1, memory: 1 });
		await db
			.update(schema.workspace)
			.set({ sandboxId: sandbox.id })
			.where(eq(schema.workspace.id, workspaceId));
		// Usage outlives its Workspace
		await db.insert(schema.usage).values({
			userId: "owner",
			provider: "faux",
			modelId: "faux-1",
			conversationId: id,
			workspaceId,
			purpose: "step",
			inputTokens: 1,
			outputTokens: 1,
			cacheReadTokens: 0,
			cacheWriteTokens: 0,
			cost: 0,
		});
		expect(s.objects.size).toBe(2);

		await purging.purgeWorkspace(workspaceId);

		expect(await purging.get("owner", id)).toBeUndefined();
		expect(await purging.get("owner", other)).toBeUndefined();
		expect(
			await db.select({ id: schema.conversation.id }).from(schema.conversation),
		).toEqual([]);
		expect(
			await db.select({ id: schema.libraryFile.id }).from(schema.libraryFile),
		).toEqual([]);
		expect(s.objects.size).toBe(0);
		expect(o.state(sandbox.id)).toBe("deleted");
		expect(
			await db.select({ id: schema.usage.id }).from(schema.usage),
		).toHaveLength(1);
		expect(
			await db.select({ id: schema.workspace.id }).from(schema.workspace),
		).toEqual([]);

		// a retry after a crash mid-purge finds nothing to do
		await purging.purgeWorkspace(workspaceId);
	});

	it("takes up again a Workspace a crash left deleting when the worker starts", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addAgentMember("owner", workspaceId, {
			agentId: "plain",
			role: "editor",
		});
		await archiveWorkspace("owner", workspaceId);
		await markDeleting("owner", workspaceId);
		// the startup requeue finds it, and this process's purge worker removes it
		stopWorker = await conversations.serveRuns(async () => {});
		await waitFor(
			() => db.select({ id: schema.workspace.id }).from(schema.workspace),
			(rows) => rows.length === 0,
		);
	});

	it("stops every Running Conversation of a Workspace, with no user check, and only them", async () => {
		const seen: string[] = [];
		stopWorker = await conversations.serveRuns(
			async (run: RunHandle) => {
				seen.push(run.conversationId);
				await new Promise<void>((resolve) => {
					if (run.signal.aborted) resolve();
					else run.signal.addEventListener("abort", () => resolve());
				});
				await run.finish();
			},
			{ concurrency: 3 },
		);
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addAgentMember("owner", workspaceId, {
			agentId: "plain",
			role: "editor",
		});
		const first = await sendWorkspace("owner", workspaceId, "a");
		const second = await sendWorkspace("owner", workspaceId, "b");
		const personal = await conversations.send("owner", {
			agentId: "plain",
			text: "c",
		});
		await waitFor(
			async () => seen.length,
			(n) => n === 3,
		);

		await conversations.stopWorkspace(workspaceId);
		await waitFor(
			() => conversations.get("owner", first),
			(v) => v?.status !== "running",
		);
		await waitFor(
			() => conversations.get("owner", second),
			(v) => v?.status !== "running",
		);
		expect((await conversations.get("owner", first))?.status).toBe("idle");
		expect((await conversations.get("owner", second))?.status).toBe("idle");
		// the personal Conversation is not the Workspace's
		expect((await conversations.get("owner", personal))?.status).toBe(
			"running",
		);
		await conversations.stop("owner", personal);
		await waitFor(
			() => conversations.get("owner", personal),
			(v) => v?.status !== "running",
		);
		// safe when nothing runs
		await conversations.stopWorkspace(workspaceId);
	});

	it("gives a Workspace Conversation's Run no personal Memory, and a personal one its Memory", async () => {
		const seen: { id: string; memory: boolean }[] = [];
		stopWorker = await conversations.serveRuns(async (run: RunHandle) => {
			seen.push({ id: run.conversationId, memory: !!run.memory });
			await run.save(fauxAssistantMessage("ok"));
			await run.finish();
		});
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addAgentMember("owner", workspaceId, {
			agentId: "plain",
			role: "editor",
		});
		const workspace = await sendWorkspace("owner", workspaceId, "hi");
		const personal = await conversations.send("owner", {
			agentId: "plain",
			text: "hi",
		});
		await waitFor(() => conversations.get("owner", workspace), idle(2));
		await waitFor(() => conversations.get("owner", personal), idle(2));
		const byId = Object.fromEntries(seen.map((s) => [s.id, s.memory]));
		expect(byId[personal]).toBe(true);
		expect(byId[workspace]).toBe(false);
	});

	// Preserved behavior (ticket 01): personal Conversations keep Memory and Recall, while a Workspace Issue
	// comment Run reads neither the Sponsor's personal Memory nor their past personal Conversations.
	it("gives a Workspace Issue comment Run no personal Memory or Recall, while a personal Run keeps both", async () => {
		const seen = new Map<string, { memory: boolean; recall: string[] }>();
		stopWorker = await conversations.serveRuns(async (run: RunHandle) => {
			const recalled = await run.recall.search("kiwi");
			seen.set(run.conversationId, {
				memory: !!run.memory,
				recall: recalled.map((row) => row.conversationId),
			});
			if (run.memory) await run.memory.close();
			await run.save(fauxAssistantMessage("ok"));
			await run.finish();
		});
		// a past personal Conversation the personal Run may recall
		const [past] = await db
			.insert(schema.conversation)
			.values({ userId: "owner", agentId: "plain" })
			.returning({ id: schema.conversation.id });
		await db.insert(schema.message).values({
			conversationId: past.id,
			message: { role: "user", content: "kiwi", timestamp: 0 },
			model: "faux/faux-1",
			thinkingLevel: "off",
		});
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addAgentMember("owner", workspaceId, {
			agentId: "plain",
			role: "editor",
		});
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Shared",
		});
		const handed = await commentToAgents(conversations, {
			actorId: "owner",
			workspaceId: workspaceId,
			submissionId: "no-memory-issue",
			issueId: issue.id,
			instruction: "@plain go",
			agentIds: ["plain"],
		});
		const issueConversation = handed.executions[0].conversationId;
		await waitFor(() => conversations.get("owner", issueConversation), idle(2));
		const personal = await conversations.send("owner", {
			agentId: "plain",
			text: "hi",
		});
		await waitFor(() => conversations.get("owner", personal), idle(2));

		expect(seen.get(issueConversation)).toEqual({
			memory: false,
			recall: [],
		});
		expect(seen.get(personal)).toEqual({
			memory: true,
			recall: [past.id],
		});
	});

	it("gives each Run the Brief as it started, and a fresh read the stored one", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addAgentMember("owner", workspaceId, {
			agentId: "plain",
			role: "editor",
		});
		await updateWorkspace("owner", workspaceId, { brief: "First." });
		let seen: unknown;
		stopWorker = await conversations.serveRuns(async (run: RunHandle) => {
			const atStart = {
				name: run.workspace?.name,
				brief: run.workspace?.brief,
				canWrite: run.workspace?.canWrite,
				memory: run.memory,
			};
			// an edit while the Run goes applies from the next Run
			await updateWorkspace("owner", workspaceId, { brief: "Second." });
			seen = { ...atStart, readNow: await run.workspace?.readBrief() };
			await run.save(fauxAssistantMessage("ok"));
			await run.finish();
		});
		const id = await sendWorkspace("owner", workspaceId, "hi");
		await waitFor(() => conversations.get("owner", id), idle(2));

		expect(seen).toEqual({
			name: "Paper",
			brief: "First.",
			canWrite: true,
			memory: undefined,
			readNow: "Second.",
		});
	});

	it("puts the Agent Member's Workspace config on Workspace Runs and leaves personal and Incognito Runs unchanged", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addAgentMember("owner", workspaceId, {
			agentId: "plain",
			role: "editor",
		});
		await db
			.insert(schema.agent)
			.values({
				id: "plain",
				definition: {
					name: "plain",
					description: "test Agent",
					instructions: "",
					pickable: true,
					default: false,
					toolPolicy: {
						builtin: "all",
						mcp: "all",
						skills: [
							"00000000-0000-4000-8000-000000000011",
							"00000000-0000-4000-8000-000000000012",
						],
						personal: false,
					},
				},
			})
			.onConflictDoUpdate({
				target: schema.agent.id,
				set: {
					definition: {
						name: "plain",
						description: "test Agent",
						instructions: "",
						pickable: true,
						default: false,
						toolPolicy: {
							builtin: "all",
							mcp: "all",
							skills: [
								"00000000-0000-4000-8000-000000000011",
								"00000000-0000-4000-8000-000000000012",
							],
							personal: false,
						},
					},
				},
			});
		await updateWorkspaceAgentConfig("owner", workspaceId, "plain", {
			guidance: "Always ask before deleting.",
			allowedSkillIds: ["00000000-0000-4000-8000-000000000011"],
		});
		const seen = new Map<
			string,
			{
				workspace?: { guidance: string };
				skills: string[];
				scenario: string;
				personalTools: boolean;
				scopeSkills: string[];
				docFiles: number;
				pdfFiles: number;
			}
		>();
		stopWorker = await conversations.serveRuns(async (run: RunHandle) => {
			seen.set(run.conversationId, {
				...(run.workspace && {
					workspace: {
						guidance: run.workspace.guidance,
					},
				}),
				skills: run.toolScope?.skills.map((s) => s.name) ?? [],
				scenario: run.scenario,
				personalTools: run.personalTools,
				scopeSkills: run.toolScope?.skills.map((s) => s.id) ?? [],
				docFiles: (await run.skillFiles(2)).length,
				pdfFiles: (await run.skillFiles(1)).length,
			});
			await run.save(fauxAssistantMessage("ok"));
			await run.finish();
		});
		const workspace = await sendWorkspace("owner", workspaceId, "hi");
		const personal = await conversations.send("owner", {
			agentId: "plain",
			text: "hi",
		});
		const incognito = await conversations.send("owner", {
			agentId: "plain",
			text: "hi",
			incognito: true,
		});
		await waitFor(() => conversations.get("owner", workspace), idle(2));
		await waitFor(() => conversations.get("owner", personal), idle(2));
		await waitFor(() => conversations.get("owner", incognito), idle(2));

		expect(seen.get(workspace)).toEqual({
			workspace: {
				guidance: "Always ask before deleting.",
			},
			skills: ["pdf"],
			scenario: "workspace",
			personalTools: false,
			scopeSkills: ["00000000-0000-4000-8000-000000000011"],
			// the Worker cannot read a Skill version its effective scope excludes
			docFiles: 0,
			pdfFiles: 1,
		});
		// personal and Incognito Runs keep the Agent Definition's full Skills and no Workspace config
		expect(seen.get(personal)).toEqual({
			skills: ["pdf", "doc"],
			scenario: "personal",
			personalTools: false,
			scopeSkills: [
				"00000000-0000-4000-8000-000000000011",
				"00000000-0000-4000-8000-000000000012",
			],
			docFiles: 1,
			pdfFiles: 1,
		});
		expect(seen.get(incognito)).toEqual({
			skills: ["pdf", "doc"],
			scenario: "incognito",
			personalTools: false,
			scopeSkills: [
				"00000000-0000-4000-8000-000000000011",
				"00000000-0000-4000-8000-000000000012",
			],
			docFiles: 1,
			pdfFiles: 1,
		});
	});

	it("reloads the Workspace config for each Run, so an edit applies from the next Run", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addAgentMember("owner", workspaceId, {
			agentId: "plain",
			role: "editor",
		});
		await db
			.insert(schema.agent)
			.values({
				id: "plain",
				definition: {
					name: "plain",
					description: "test Agent",
					instructions: "",
					pickable: true,
					default: false,
					toolPolicy: {
						builtin: "all",
						mcp: "all",
						skills: [
							"00000000-0000-4000-8000-000000000011",
							"00000000-0000-4000-8000-000000000012",
						],
						personal: false,
					},
				},
			})
			.onConflictDoUpdate({
				target: schema.agent.id,
				set: {
					definition: {
						name: "plain",
						description: "test Agent",
						instructions: "",
						pickable: true,
						default: false,
						toolPolicy: {
							builtin: "all",
							mcp: "all",
							skills: [
								"00000000-0000-4000-8000-000000000011",
								"00000000-0000-4000-8000-000000000012",
							],
							personal: false,
						},
					},
				},
			});
		await updateWorkspaceAgentConfig("owner", workspaceId, "plain", {
			guidance: "First guidance.",
			allowedSkillIds: null,
		});
		const seen: {
			guidance?: string;
			skills: string[];
			scopeSkills: string[];
			afterEdit?: { guidance?: string; scopeSkills: string[] };
		}[] = [];
		stopWorker = await conversations.serveRuns(async (run: RunHandle) => {
			const current = {
				guidance: run.workspace?.guidance,
				skills: run.toolScope?.skills.map((s) => s.name) ?? [],
				scopeSkills: run.toolScope?.skills.map((s) => s.id) ?? [],
			};
			if (seen.length === 0) {
				await updateWorkspaceAgentConfig("owner", workspaceId, "plain", {
					guidance: "Second guidance.",
					allowedSkillIds: ["00000000-0000-4000-8000-000000000012"],
				});
				// the Run keeps the config and scope it started with
				seen.push({
					...current,
					afterEdit: {
						guidance: run.workspace?.guidance,
						scopeSkills: run.toolScope?.skills.map((s) => s.id) ?? [],
					},
				});
			} else seen.push(current);
			await run.save(fauxAssistantMessage("ok"));
			await run.finish();
		});
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Reload config",
		});
		const first = await commentToAgents(conversations, {
			actorId: "owner",
			workspaceId: workspaceId,
			submissionId: "reload-first",
			issueId: issue.id,
			instruction: "first",
			agentIds: ["plain"],
		});
		const id = first.executions[0].conversationId;
		await waitFor(() => conversations.get("owner", id), idle(2));
		await commentToAgents(conversations, {
			actorId: "owner",
			workspaceId: workspaceId,
			submissionId: "reload-second",
			issueId: issue.id,
			instruction: "second",
			agentIds: ["plain"],
		});
		await waitFor(() => conversations.get("owner", id), idle(4));

		expect(seen).toEqual([
			{
				guidance: "First guidance.",
				skills: ["pdf", "doc"],
				scopeSkills: [
					"00000000-0000-4000-8000-000000000011",
					"00000000-0000-4000-8000-000000000012",
				],
				afterEdit: {
					guidance: "First guidance.",
					scopeSkills: [
						"00000000-0000-4000-8000-000000000011",
						"00000000-0000-4000-8000-000000000012",
					],
				},
			},
			{
				guidance: "Second guidance.",
				skills: ["doc"],
				scopeSkills: ["00000000-0000-4000-8000-000000000012"],
			},
		]);
	});

	it("inherits the Agent's Skills for a null Workspace list and disables them all for an empty list", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addAgentMember("owner", workspaceId, {
			agentId: "plain",
			role: "editor",
		});
		const definition = {
			name: "plain",
			description: "test Agent",
			instructions: "",
			pickable: true,
			default: false,
			toolPolicy: {
				builtin: "all",
				mcp: "all",
				skills: [
					"00000000-0000-4000-8000-000000000011",
					"00000000-0000-4000-8000-000000000012",
				],
				personal: false,
			},
		};
		await db
			.insert(schema.agent)
			.values({ id: "plain", definition })
			.onConflictDoUpdate({
				target: schema.agent.id,
				set: { definition },
			});
		await updateWorkspaceAgentConfig("owner", workspaceId, "plain", {
			allowedSkillIds: null,
		});
		const seen: string[][] = [];
		stopWorker = await conversations.serveRuns(async (run: RunHandle) => {
			seen.push(run.toolScope?.skills.map((s) => s.name) ?? []);
			await run.save(fauxAssistantMessage("ok"));
			await run.finish();
		});
		const inherited = await sendWorkspace("owner", workspaceId, "hi");
		await waitFor(() => conversations.get("owner", inherited), idle(2));
		expect(seen).toEqual([["pdf", "doc"]]);

		await updateWorkspaceAgentConfig("owner", workspaceId, "plain", {
			allowedSkillIds: [],
		});
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "No Skills",
		});
		const handed = await commentToAgents(conversations, {
			actorId: "owner",
			workspaceId,
			submissionId: "empty-skills",
			issueId: issue.id,
			instruction: "hi",
			agentIds: ["plain"],
		});
		const disabled = handed.executions[0].conversationId;
		await waitFor(() => conversations.get("owner", disabled), idle(2));
		expect(seen).toEqual([["pdf", "doc"], []]);
		await expect(
			conversations.sendIssueComment("user", "owner", workspaceId, issue.id, {
				text: "/skill:pdf do it",
			}),
		).rejects.toThrow("This Skill is unavailable");
		expect(
			(
				await conversations.listIssueComments(
					"user",
					"owner",
					workspaceId,
					issue.id,
				)
			).comments.some((comment) => comment.text.includes("do it")),
		).toBe(false);
	});

	it("carries Workspace guidance into a Subagent while its template keeps its own Skills", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addAgentMember("owner", workspaceId, {
			agentId: "plain",
			role: "editor",
		});
		await db
			.insert(schema.agent)
			.values({
				id: "plain",
				definition: {
					name: "plain",
					description: "test Agent",
					instructions: "",
					pickable: true,
					default: false,
					toolPolicy: {
						builtin: "all",
						mcp: "all",
						skills: [
							"00000000-0000-4000-8000-000000000011",
							"00000000-0000-4000-8000-000000000012",
						],
						personal: false,
					},
				},
			})
			.onConflictDoUpdate({
				target: schema.agent.id,
				set: {
					definition: {
						name: "plain",
						description: "test Agent",
						instructions: "",
						pickable: true,
						default: false,
						toolPolicy: {
							builtin: "all",
							mcp: "all",
							skills: [
								"00000000-0000-4000-8000-000000000011",
								"00000000-0000-4000-8000-000000000012",
							],
							personal: false,
						},
					},
				},
			});
		await updateWorkspaceAgentConfig("owner", workspaceId, "plain", {
			guidance: "Parent guidance.",
			allowedSkillIds: ["00000000-0000-4000-8000-000000000011"],
		});
		let started = false;
		const seen: {
			sub: boolean;
			guidance?: string;
			skills: string[];
		}[] = [];
		stopWorker = await conversations.serveRuns(async (run: RunHandle) => {
			seen.push({
				sub: run.isSubagent,
				guidance: run.workspace?.guidance,
				skills: run.toolScope?.skills.map((s) => s.name) ?? [],
			});
			if (!run.isSubagent && run.subagents && !started) {
				started = true;
				await run.subagents.start("call-1", [
					{ brief: "look", title: "look", template: "plain" },
				]);
			}
			await run.save(fauxAssistantMessage("ok"));
			await run.finish(run.isSubagent ? { outcome: "completed" } : undefined);
		});
		const id = await sendWorkspace("owner", workspaceId, "hi");
		await waitFor(
			() => conversations.get("owner", id),
			(v) => v?.status === "idle" && v.messages.length >= 2,
		);
		await waitFor(
			() => Promise.resolve(seen.length),
			(n) => n >= 2,
		);

		expect(seen.find((entry) => !entry.sub)).toEqual({
			sub: false,
			guidance: "Parent guidance.",
			skills: ["pdf"],
		});
		expect(seen.find((entry) => entry.sub)).toEqual({
			sub: true,
			guidance: "Parent guidance.",
			skills: ["pdf", "doc"],
		});
	}, 15_000);

	it("carries the Workspace into its Subagent, visible only through the parent", async () => {
		let started = false;
		stopWorker = await conversations.serveRuns(async (run: RunHandle) => {
			if (!run.isSubagent && run.subagents && !started) {
				started = true;
				await run.subagents.start("call-1", [{ brief: "look", title: "look" }]);
			}
			await run.save(fauxAssistantMessage("ok"));
			await run.finish(run.isSubagent ? { outcome: "completed" } : undefined);
		});
		await addUser("viewer", "viewer@x.io");
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addAgentMember("owner", workspaceId, {
			agentId: "plain",
			role: "editor",
		});
		await addUserMember("owner", workspaceId, {
			email: "viewer@x.io",
			role: "viewer",
		});
		const id = await sendWorkspace("owner", workspaceId, "hi");
		const view = await waitFor(
			() => conversations.get("owner", id),
			(v) => !!v?.subagents.length,
		);
		const subagentId = view?.subagents[0].id as string;
		expect(await conversations.get("owner", subagentId)).toEqual(
			expect.objectContaining({
				workspace: {
					id: workspaceId,
					name: "Paper",
					role: "owner",
					state: "active",
				},
			}),
		);
		// a Subagent of an execution is scoped to its Sponsor, not every Workspace Member
		expect(await conversations.get("viewer", subagentId)).toBeUndefined();
		expect(await conversations.stopSubagent("viewer", subagentId)).toBe(false);
		// through the parent only: the personal list and another User leave it out
		expect(await conversations.get("other", subagentId)).toBeUndefined();
		expect(await conversations.list("owner")).toEqual([]);
		expect((await topLevel(workspaceId)).map((c) => c.id)).toEqual(
			expect.arrayContaining([id]),
		);
	}, 15_000);

	it("runs a Workspace Conversation as the Thread's Sponsor", async () => {
		await addUser("ada", "ada@x.io");
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addAgentMember("owner", workspaceId, {
			agentId: "plain",
			role: "editor",
		});
		await addUserMember("owner", workspaceId, {
			email: "ada@x.io",
			role: "editor",
		});
		const seen: { conversationId: string; userId: string }[] = [];
		stopWorker = await conversations.serveRuns(async (run: RunHandle) => {
			seen.push({ conversationId: run.conversationId, userId: run.userId });
			await run.save(fauxAssistantMessage("ok"));
			await run.finish();
		});
		const issue = await createIssue("user", "owner", workspaceId, {
			title: crypto.randomUUID(),
		});
		const handed = await commentToAgents(conversations, {
			actorId: "ada",
			workspaceId: workspaceId,
			submissionId: "sponsor-run",
			issueId: issue.id,
			instruction: "hi",
			agentIds: ["plain"],
		});
		const id = handed.executions[0].conversationId;
		await waitFor(() => conversations.get("owner", id), idle(2));
		expect(seen.find((s) => s.conversationId === id)?.userId).toBe("owner");
	});

	it("records a Workspace Run's Usage for the Thread's Sponsor", async () => {
		await addUser("ada", "ada@x.io");
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addAgentMember("owner", workspaceId, {
			agentId: "plain",
			role: "editor",
		});
		await addUserMember("owner", workspaceId, {
			email: "ada@x.io",
			role: "editor",
		});
		stopWorker = await conversations.serveRuns(
			async (run: RunHandle) => {
				faux.setResponses([fauxAssistantMessage("counted")]);
				const stream = await run.streamSimple("step")(faux.getModel(), {
					messages: [{ role: "user", content: "hi", timestamp: 0 }],
				});
				await stream.result();
				await run.save(fauxAssistantMessage("ok"));
				await run.finish();
			},
			{ concurrency: 1 },
		);
		const issue = await createIssue("user", "owner", workspaceId, {
			title: crypto.randomUUID(),
		});
		const handed = await commentToAgents(conversations, {
			actorId: "ada",
			workspaceId: workspaceId,
			submissionId: "usage-sponsor",
			issueId: issue.id,
			instruction: "hi",
			agentIds: ["plain"],
		});
		const id = handed.executions[0].conversationId;
		await waitFor(() => conversations.get("owner", id), idle(2));
		const rows = await summarizeUsage({
			from: new Date(Date.now() - 60_000),
			to: new Date(Date.now() + 60_000),
			group: "user",
			workspace: workspaceId,
		});
		expect(rows.map((r) => r.key)).toEqual(["owner"]);
	});

	it("attributes a Workspace Run a Retry starts to the Thread's Sponsor", async () => {
		await addUser("ada", "ada@x.io");
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addAgentMember("owner", workspaceId, {
			agentId: "plain",
			role: "editor",
		});
		await addUserMember("owner", workspaceId, {
			email: "ada@x.io",
			role: "editor",
		});
		const seen: string[] = [];
		stopWorker = await conversations.serveRuns(async (run: RunHandle) => {
			seen.push(run.userId);
			if (seen.length === 1) throw new Error("boom");
			await run.save(fauxAssistantMessage("ok"));
			await run.finish();
		});
		const issue = await createIssue("user", "owner", workspaceId, {
			title: crypto.randomUUID(),
		});
		const handed = await commentToAgents(conversations, {
			actorId: "ada",
			workspaceId: workspaceId,
			submissionId: "retry-sponsor",
			issueId: issue.id,
			instruction: "hi",
			agentIds: ["plain"],
		});
		const id = handed.executions[0].conversationId;
		await waitFor(
			() => conversations.get("owner", id),
			(v) => v?.status === "failed",
		);
		expect(await conversations.retry("owner", id)).toBe(true);
		await waitFor(() => conversations.get("owner", id), idle(2));
		expect(seen).toEqual(["owner", "owner"]);
	});

	it("runs a Workspace Conversation's Subagent as the Thread's Sponsor", async () => {
		await addUser("ada", "ada@x.io");
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addAgentMember("owner", workspaceId, {
			agentId: "plain",
			role: "editor",
		});
		await addUserMember("owner", workspaceId, {
			email: "ada@x.io",
			role: "editor",
		});
		const seen: { id: string; userId: string }[] = [];
		let started = false;
		stopWorker = await conversations.serveRuns(async (run: RunHandle) => {
			seen.push({ id: run.conversationId, userId: run.userId });
			if (!run.isSubagent && run.subagents && !started) {
				started = true;
				await run.subagents.start("call-1", [{ brief: "look", title: "look" }]);
			}
			await run.save(fauxAssistantMessage("ok"));
			await run.finish(run.isSubagent ? { outcome: "completed" } : undefined);
		});
		const issue = await createIssue("user", "owner", workspaceId, {
			title: crypto.randomUUID(),
		});
		const handed = await commentToAgents(conversations, {
			actorId: "ada",
			workspaceId: workspaceId,
			submissionId: "subagent-sponsor",
			issueId: issue.id,
			instruction: "hi",
			agentIds: ["plain"],
		});
		const id = handed.executions[0].conversationId;
		const view = await waitFor(
			() => conversations.get("owner", id),
			(v) => !!v?.subagents.length,
		);
		const subagentId = view?.subagents[0].id as string;
		await waitFor(() => conversations.get("owner", subagentId), idle(2));
		expect(seen.find((s) => s.id === subagentId)?.userId).toBe("owner");
	}, 15_000);

	it("records a Workspace Run's Usage with the Workspace id, a personal Run's with null", async () => {
		stopWorker = await conversations.serveRuns(
			async (run: RunHandle) => {
				faux.setResponses([fauxAssistantMessage("counted")]);
				const stream = await run.streamSimple("step")(faux.getModel(), {
					messages: [{ role: "user", content: "hi", timestamp: 0 }],
				});
				await stream.result();
				await run.save(fauxAssistantMessage("ok"));
				await run.finish();
			},
			{ concurrency: 1 },
		);
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addAgentMember("owner", workspaceId, {
			agentId: "plain",
			role: "editor",
		});
		const workspace = await sendWorkspace("owner", workspaceId, "hi");
		await waitFor(() => conversations.get("owner", workspace), idle(2));
		const personal = await conversations.send("owner", {
			agentId: "plain",
			text: "hi",
		});
		await waitFor(() => conversations.get("owner", personal), idle(2));
		const rows = await waitFor(
			() =>
				db
					.select({
						conversationId: schema.usage.conversationId,
						workspaceId: schema.usage.workspaceId,
					})
					.from(schema.usage),
			(r) => r.length === 2,
		);
		expect(
			Object.fromEntries(rows.map((r) => [r.conversationId, r.workspaceId])),
		).toEqual({ [workspace]: workspaceId, [personal]: null });
	});
});
