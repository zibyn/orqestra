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
const { noMcpServerDeletes } = await import("./testing.ts");
const { memoryStore } = await import("@orqestra/db/store");
const { memoryOrrery } = await import("@orqestra/integrations/testing");
const { testMemoryService } = await import("@orqestra/memory/testing");
const {
	addAgentMember,
	addUserMember,
	archiveProject,
	createProject,
	createIssue,
	markDeleting,
	removeMember,
	updateProject,
	updateProjectAgentConfig,
} = await import("@orqestra/projects");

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
const plain = { ...agent("plain"), skills: ["pdf", "doc"] };
const piModels = createModels();
piModels.setProvider(faux.provider);
const config = {
	agents: [plain],
	models: faux.models,
	streamSimple: piModels.streamSimple.bind(piModels),
	defaultAgent: plain,
	skills: {
		pdf: { versionId: 1, description: "PDFs", disableModelInvocation: false },
		doc: { versionId: 2, description: "Docs", disableModelInvocation: false },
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

/** An Issue's hidden comment Conversation, project-scoped, with the `plain` Agent assigned. */
async function projectConversation(actor: string, projectId: string) {
	const issue = await createIssue("user", actor, projectId, {
		title: crypto.randomUUID(),
	});
	const { conversationId } = await conversations.setIssueAgent(
		"user",
		actor,
		projectId,
		issue.id,
		{ agentId: "plain" },
	);
	return conversationId;
}

/** A Project Conversation's first message, waking its Agent, and its id. */
async function sendProject(actor: string, projectId: string, text: string) {
	const id = await projectConversation(actor, projectId);
	await conversations.send(actor, {
		conversationId: id,
		text,
		wakeAgent: true,
	});
	return id;
}

/** A Project's top-level Conversations, for assertions where the sidebar leaves them out. */
const topLevel = (projectId: string) =>
	db
		.select({ id: schema.conversation.id })
		.from(schema.conversation)
		.where(
			and(
				eq(schema.conversation.projectId, projectId),
				isNull(schema.conversation.parentId),
			),
		)
		.orderBy(desc(schema.conversation.createdAt));

describe.skipIf(!url)("Project Conversations (Postgres)", () => {
	beforeEach(async () => {
		await db.execute(
			sql`truncate project, conversation, usage, limits, "user" cascade`,
		);
	});

	it("refuses a Viewer's write with forbidden and a non-member's with not found", async () => {
		await addUser("viewer", "viewer@x.io");
		const projectId = await createProject("owner", { name: "Paper" });
		await addAgentMember("owner", projectId, {
			agentId: "plain",
			role: "editor",
		});
		await addUserMember("owner", projectId, {
			email: "viewer@x.io",
			role: "viewer",
		});
		const id = await projectConversation("owner", projectId);
		await expect(
			conversations.send("viewer", { conversationId: id, text: "hi" }),
		).rejects.toMatchObject({ code: "forbidden" });
		await expect(
			conversations.send("other", { conversationId: id, text: "hi" }),
		).rejects.toMatchObject({ code: "not_found" });
	});

	it("refuses a /skill the Project Agent Config excludes in an Issue comment before expanding it", async () => {
		const projectId = await createProject("owner", { name: "Paper" });
		await addAgentMember("owner", projectId, {
			agentId: "plain",
			role: "editor",
		});
		const definition = {
			name: "plain",
			description: "test Agent",
			instructions: "",
			pickable: true,
			default: false,
			skills: ["pdf", "doc"],
		};
		await db
			.insert(schema.agent)
			.values({ id: "plain", definition })
			.onConflictDoUpdate({ target: schema.agent.id, set: { definition } });
		await updateProjectAgentConfig("owner", projectId, "plain", {
			allowedSkillIds: ["pdf"],
		});
		const issue = await createIssue("user", "owner", projectId, {
			title: "Use a Skill",
		});
		await conversations.setIssueAgent("user", "owner", projectId, issue.id, {
			agentId: "plain",
		});
		await expect(
			conversations.sendIssueComment("user", "owner", projectId, issue.id, {
				text: "/skill:doc do it",
			}),
		).rejects.toThrow("This Skill is unavailable");
		expect(
			(
				await conversations.listIssueComments(
					"user",
					"owner",
					projectId,
					issue.id,
				)
			).comments,
		).toEqual([]);

		await conversations.sendIssueComment("user", "owner", projectId, issue.id, {
			text: "/skill:pdf do it",
		});
		const page = await conversations.listIssueComments(
			"user",
			"owner",
			projectId,
			issue.id,
		);
		expect(page.comments).toHaveLength(1);
		const comment = page.comments[0] as { message: unknown };
		const content = (comment.message as { content: unknown }).content;
		expect(
			typeof content === "string"
				? content
				: (content as { text?: string }[]).map((p) => p.text).join("\n"),
		).toBe(
			'<skill name="pdf" location="/workspace/.skills/pdf/SKILL.md">\nReferences are relative to /workspace/.skills/pdf.\n\nPDF steps.\n</skill>\n\ndo it',
		);
	});

	it("stores a Project Conversation and hides it from a non-Collaborator", async () => {
		const projectId = await createProject("owner", { name: "Paper" });
		await addAgentMember("owner", projectId, {
			agentId: "plain",
			role: "editor",
		});
		const id = await projectConversation("owner", projectId);
		expect(await conversations.get("owner", id)).toEqual(
			expect.objectContaining({
				project: {
					id: projectId,
					name: "Paper",
					role: "owner",
					state: "active",
				},
			}),
		);
		expect(await conversations.get("other", id)).toBeUndefined();
		expect(await conversations.list("other")).toEqual([]);
		// personal listings stay personal; the Project's Threads list on its own page
		expect(await conversations.list("owner")).toEqual([]);
		expect((await topLevel(projectId)).map((c) => c.id)).toEqual([id]);
	});

	it("refuses Incognito in a Project, and starts one from its first message", async () => {
		const projectId = await createProject("owner", { name: "Paper" });
		await addAgentMember("owner", projectId, {
			agentId: "plain",
			role: "editor",
		});
		const id = await projectConversation("owner", projectId);
		await conversations.send("owner", { conversationId: id, text: "hi" });
		expect(await conversations.get("owner", id)).toEqual(
			expect.objectContaining({
				project: {
					id: projectId,
					name: "Paper",
					role: "owner",
					state: "active",
				},
			}),
		);
		// a non-Collaborator cannot read or write it either
		expect(await conversations.get("other", id)).toBeUndefined();
		await expect(
			conversations.send("other", { conversationId: id, text: "hi" }),
		).rejects.toMatchObject({ code: "not_found" });
	});

	it("lets a Viewer read but refuses every write with forbidden", async () => {
		await addUser("viewer", "viewer@x.io");
		const projectId = await createProject("owner", { name: "Paper" });
		await addAgentMember("owner", projectId, {
			agentId: "plain",
			role: "editor",
		});
		await addUserMember("owner", projectId, {
			email: "viewer@x.io",
			role: "viewer",
		});
		const id = await projectConversation("owner", projectId);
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
		const projectId = await createProject("owner", { name: "Paper" });
		await addAgentMember("owner", projectId, {
			agentId: "plain",
			role: "editor",
		});
		const id = await projectConversation("owner", projectId);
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

	it("refuses writes in an archived Project with archived", async () => {
		const projectId = await createProject("owner", { name: "Paper" });
		await addAgentMember("owner", projectId, {
			agentId: "plain",
			role: "editor",
		});
		const id = await projectConversation("owner", projectId);
		await db
			.update(schema.project)
			.set({ state: "archived" })
			.where(eq(schema.project.id, projectId));
		await expect(
			conversations.send("owner", { conversationId: id, text: "hi" }),
		).rejects.toMatchObject({ code: "archived" });
		// reading it still works
		expect(await conversations.get("owner", id)).toBeTruthy();
	});

	it("lets an Editor rename a Thread but only its creator or the Owner stop, retry or delete it", async () => {
		await addUser("ed1", "ed1@x.io");
		await addUser("ed2", "ed2@x.io");
		const projectId = await createProject("owner", { name: "Paper" });
		await addAgentMember("owner", projectId, {
			agentId: "plain",
			role: "editor",
		});
		await addUserMember("owner", projectId, {
			email: "ed1@x.io",
			role: "editor",
		});
		await addUserMember("owner", projectId, {
			email: "ed2@x.io",
			role: "editor",
		});
		const byOwner = await projectConversation("owner", projectId);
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
			code: "nothing_to_retry",
		});
		expect(await conversations.delete("owner", byOwner)).toBe(true);
	});

	it("removes a Collaborator's access while the Project's Conversations stay", async () => {
		await addUser("ada", "ada@x.io");
		const projectId = await createProject("owner", { name: "Paper" });
		await addAgentMember("owner", projectId, {
			agentId: "plain",
			role: "editor",
		});
		await addUserMember("owner", projectId, {
			email: "ada@x.io",
			role: "editor",
		});
		const id = await projectConversation("ada", projectId);
		expect(await conversations.get("ada", id)).toBeTruthy();
		await removeMember("owner", projectId, {
			actorKind: "user",
			actorId: "ada",
		});
		expect(await conversations.get("ada", id)).toBeUndefined();
		// the Conversation is still there for the Owner
		expect(await conversations.get("owner", id)).toBeTruthy();
		expect((await topLevel(projectId)).map((c) => c.id)).toEqual([id]);
	});

	it("makes a Project's content unreadable the moment its deletion is asked for", async () => {
		const projectId = await createProject("owner", { name: "Paper" });
		await addAgentMember("owner", projectId, {
			agentId: "plain",
			role: "editor",
		});
		const id = await projectConversation("owner", projectId);
		await db.insert(schema.libraryFile).values({
			userId: "owner",
			projectId,
			name: "a.txt",
			size: 1,
			key: "files/a",
			origin: "upload",
			scope: "library",
		});
		expect(await conversations.get("owner", id)).toBeTruthy();
		expect(
			(await conversations.listFiles("owner", { projectId }))?.files,
		).toHaveLength(1);

		await archiveProject("owner", projectId);
		// archived stays readable, on its own page
		expect(await conversations.get("owner", id)).toBeTruthy();
		expect((await topLevel(projectId)).map((c) => c.id)).toEqual([id]);

		await markDeleting("owner", projectId);
		expect(await conversations.get("owner", id)).toBeUndefined();
		expect(
			await conversations.listFiles("owner", { projectId }),
		).toBeUndefined();
		expect(await conversations.list("owner")).toEqual([]);
	});

	it("lists an archived Project's Conversations only on its own page", async () => {
		const projectId = await createProject("owner", { name: "Paper" });
		await addAgentMember("owner", projectId, {
			agentId: "plain",
			role: "editor",
		});
		const id = await projectConversation("owner", projectId);
		const personal = await conversations.start("owner", "plain");
		await archiveProject("owner", projectId);

		expect((await conversations.list("owner")).map((c) => c.id)).toEqual([
			personal,
		]);
		expect(await conversations.get("owner", id)).toBeTruthy();
		expect((await topLevel(projectId)).map((c) => c.id)).toEqual([id]);
	});

	it("returns no stream to a non-member and closes a removed Collaborator's", async () => {
		await addUser("ada", "ada@x.io");
		const projectId = await createProject("owner", { name: "Paper" });
		await addAgentMember("owner", projectId, {
			agentId: "plain",
			role: "editor",
		});
		await addUserMember("owner", projectId, {
			email: "ada@x.io",
			role: "editor",
		});
		const id = await projectConversation("owner", projectId);
		const aborted = new AbortController();
		expect(
			await conversations.subscribe("other", id, aborted.signal),
		).toBeUndefined();

		const stream = await conversations.subscribe("ada", id, aborted.signal);
		expect(stream).toBeDefined();
		const reader = stream?.getReader();
		await removeMember("owner", projectId, {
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
		const projectId = await createProject("owner", { name: "Paper" });
		await addAgentMember("owner", projectId, {
			agentId: "plain",
			role: "editor",
		});
		await db.insert(schema.libraryFile).values({
			userId: "owner",
			projectId,
			name: "a.txt",
			size: 1,
			key: "files/a",
			origin: "upload",
			scope: "library",
		});

		await expect(purging.purgeProject(projectId)).rejects.toThrow(
			"storage down",
		);
		const rows = await db
			.select({ id: schema.libraryFile.id })
			.from(schema.libraryFile)
			.where(eq(schema.libraryFile.projectId, projectId));
		expect(rows).toHaveLength(1);
	});

	it("lists a Project's top-level Conversations for a Collaborator only", async () => {
		const projectId = await createProject("owner", { name: "Paper" });
		await addAgentMember("owner", projectId, {
			agentId: "plain",
			role: "editor",
		});
		const included = await projectConversation("owner", projectId);
		await conversations.start("owner", "plain");
		expect((await topLevel(projectId)).map((c) => c.id)).toEqual([included]);
		expect(await conversations.get("other", included)).toBeUndefined();
	});
});

describe.skipIf(!url)("Project Runs (Postgres, scripted Runs)", () => {
	let stopWorker: (() => Promise<void>) | undefined;
	beforeEach(async () => {
		await db.execute(
			sql`truncate project, conversation, usage, limits, "user" cascade`,
		);
	});
	// a worker of the test before must not take this one's Runs
	afterEach(async () => {
		await stopWorker?.();
		stopWorker = undefined;
	});

	it("purges a Project's Conversations, Files, objects, Sandbox and row, keeps Usage, and is safe to run twice", async () => {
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
		const projectId = await createProject("owner", { name: "Paper" });
		await addAgentMember("owner", projectId, {
			agentId: "plain",
			role: "editor",
		});
		const id = await projectConversation("owner", projectId);
		await purging.send("owner", {
			conversationId: id,
			text: "hi",
			wakeAgent: true,
		});
		await waitFor(() => purging.get("owner", id), idle(2));
		// an unsent upload on another Project Conversation goes with the Conversation
		const other = await projectConversation("owner", projectId);
		await purging.upload(
			"owner",
			other,
			"draft.txt",
			new Blob(["draft"]).stream(),
		);
		// the Project's own Sandbox, which Phase A normally leaves unset
		const sandbox = await o.client.createSandbox({ cpu: 1, memory: 1 });
		await db
			.update(schema.project)
			.set({ sandboxId: sandbox.id })
			.where(eq(schema.project.id, projectId));
		// Usage outlives its Project
		await db.insert(schema.usage).values({
			userId: "owner",
			provider: "faux",
			modelId: "faux-1",
			conversationId: id,
			projectId,
			purpose: "step",
			inputTokens: 1,
			outputTokens: 1,
			cacheReadTokens: 0,
			cacheWriteTokens: 0,
			cost: 0,
		});
		expect(s.objects.size).toBe(2);

		await purging.purgeProject(projectId);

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
			await db.select({ id: schema.project.id }).from(schema.project),
		).toEqual([]);

		// a retry after a crash mid-purge finds nothing to do
		await purging.purgeProject(projectId);
	});

	it("takes up again a Project a crash left deleting when the worker starts", async () => {
		const projectId = await createProject("owner", { name: "Paper" });
		await addAgentMember("owner", projectId, {
			agentId: "plain",
			role: "editor",
		});
		await archiveProject("owner", projectId);
		await markDeleting("owner", projectId);
		// the startup requeue finds it, and this process's purge worker removes it
		stopWorker = await conversations.serveRuns(async () => {});
		await waitFor(
			() => db.select({ id: schema.project.id }).from(schema.project),
			(rows) => rows.length === 0,
		);
	});

	it("stops every Running Conversation of a Project, with no user check, and only them", async () => {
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
		const projectId = await createProject("owner", { name: "Paper" });
		await addAgentMember("owner", projectId, {
			agentId: "plain",
			role: "editor",
		});
		const first = await sendProject("owner", projectId, "a");
		const second = await sendProject("owner", projectId, "b");
		const personal = await conversations.send("owner", {
			agentId: "plain",
			text: "c",
		});
		await waitFor(
			async () => seen.length,
			(n) => n === 3,
		);

		await conversations.stopProject(projectId);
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
		// the personal Conversation is not the Project's
		expect((await conversations.get("owner", personal))?.status).toBe(
			"running",
		);
		await conversations.stop("owner", personal);
		await waitFor(
			() => conversations.get("owner", personal),
			(v) => v?.status !== "running",
		);
		// safe when nothing runs
		await conversations.stopProject(projectId);
	});

	it("gives a Project Conversation's Run no personal Memory, and a personal one its Memory", async () => {
		const seen: { id: string; memory: boolean }[] = [];
		stopWorker = await conversations.serveRuns(async (run: RunHandle) => {
			seen.push({ id: run.conversationId, memory: !!run.memory });
			await run.save(fauxAssistantMessage("ok"));
			await run.finish();
		});
		const projectId = await createProject("owner", { name: "Paper" });
		await addAgentMember("owner", projectId, {
			agentId: "plain",
			role: "editor",
		});
		const project = await sendProject("owner", projectId, "hi");
		const personal = await conversations.send("owner", {
			agentId: "plain",
			text: "hi",
		});
		await waitFor(() => conversations.get("owner", project), idle(2));
		await waitFor(() => conversations.get("owner", personal), idle(2));
		const byId = Object.fromEntries(seen.map((s) => [s.id, s.memory]));
		expect(byId[personal]).toBe(true);
		expect(byId[project]).toBe(false);
	});

	it("gives each Run the Brief as it started, and a fresh read the stored one", async () => {
		const projectId = await createProject("owner", { name: "Paper" });
		await addAgentMember("owner", projectId, {
			agentId: "plain",
			role: "editor",
		});
		await updateProject("owner", projectId, { brief: "First." });
		let seen: unknown;
		stopWorker = await conversations.serveRuns(async (run: RunHandle) => {
			const atStart = {
				name: run.project?.name,
				brief: run.project?.brief,
				canWrite: run.project?.canWrite,
				memory: run.memory,
			};
			// an edit while the Run goes applies from the next Run
			await updateProject("owner", projectId, { brief: "Second." });
			seen = { ...atStart, readNow: await run.project?.readBrief() };
			await run.save(fauxAssistantMessage("ok"));
			await run.finish();
		});
		const id = await sendProject("owner", projectId, "hi");
		await waitFor(() => conversations.get("owner", id), idle(2));

		expect(seen).toEqual({
			name: "Paper",
			brief: "First.",
			canWrite: true,
			memory: undefined,
			readNow: "Second.",
		});
	});

	it("puts the Agent Member's Project config on Project Runs and leaves personal and Incognito Runs unchanged", async () => {
		const projectId = await createProject("owner", { name: "Paper" });
		await addAgentMember("owner", projectId, {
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
					skills: ["pdf", "doc"],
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
						skills: ["pdf", "doc"],
					},
				},
			});
		await updateProjectAgentConfig("owner", projectId, "plain", {
			guidance: "Always ask before deleting.",
			runMode: "plan_first",
			allowedSkillIds: ["pdf"],
		});
		const seen = new Map<
			string,
			{
				project?: { guidance: string; runMode: string };
				skills: string[];
			}
		>();
		stopWorker = await conversations.serveRuns(async (run: RunHandle) => {
			seen.set(run.conversationId, {
				...(run.project && {
					project: {
						guidance: run.project.guidance,
						runMode: run.project.runMode,
					},
				}),
				skills: run.turn.agent.skills,
			});
			await run.save(fauxAssistantMessage("ok"));
			await run.finish();
		});
		const project = await sendProject("owner", projectId, "hi");
		const personal = await conversations.send("owner", {
			agentId: "plain",
			text: "hi",
		});
		const incognito = await conversations.send("owner", {
			agentId: "plain",
			text: "hi",
			incognito: true,
		});
		await waitFor(() => conversations.get("owner", project), idle(2));
		await waitFor(() => conversations.get("owner", personal), idle(2));
		await waitFor(() => conversations.get("owner", incognito), idle(2));

		expect(seen.get(project)).toEqual({
			project: {
				guidance: "Always ask before deleting.",
				runMode: "plan_first",
			},
			skills: ["pdf"],
		});
		// personal and Incognito Runs keep the Agent Definition's full Skills and no Project config
		expect(seen.get(personal)).toEqual({ skills: ["pdf", "doc"] });
		expect(seen.get(incognito)).toEqual({ skills: ["pdf", "doc"] });
	});

	it("reloads the Project config for each Run, so an edit applies from the next Run", async () => {
		const projectId = await createProject("owner", { name: "Paper" });
		await addAgentMember("owner", projectId, {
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
					skills: ["pdf", "doc"],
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
						skills: ["pdf", "doc"],
					},
				},
			});
		await updateProjectAgentConfig("owner", projectId, "plain", {
			guidance: "First guidance.",
			runMode: "ask_sensitive",
			allowedSkillIds: null,
		});
		const seen: {
			guidance?: string;
			runMode?: string;
			skills: string[];
			afterEdit?: { guidance?: string; runMode?: string };
		}[] = [];
		stopWorker = await conversations.serveRuns(async (run: RunHandle) => {
			const current = {
				guidance: run.project?.guidance,
				runMode: run.project?.runMode,
				skills: run.turn.agent.skills,
			};
			if (seen.length === 0) {
				await updateProjectAgentConfig("owner", projectId, "plain", {
					guidance: "Second guidance.",
					runMode: "auto_until_review",
					allowedSkillIds: ["doc"],
				});
				// the Run keeps the config it started with
				seen.push({
					...current,
					afterEdit: {
						guidance: run.project?.guidance,
						runMode: run.project?.runMode,
					},
				});
			} else seen.push(current);
			await run.save(fauxAssistantMessage("ok"));
			await run.finish();
		});
		const id = await sendProject("owner", projectId, "first");
		await waitFor(() => conversations.get("owner", id), idle(2));
		await conversations.send("owner", {
			conversationId: id,
			text: "second",
			wakeAgent: true,
		});
		await waitFor(() => conversations.get("owner", id), idle(4));

		expect(seen).toEqual([
			{
				guidance: "First guidance.",
				runMode: "ask_sensitive",
				skills: ["pdf", "doc"],
				afterEdit: {
					guidance: "First guidance.",
					runMode: "ask_sensitive",
				},
			},
			{
				guidance: "Second guidance.",
				runMode: "auto_until_review",
				skills: ["doc"],
			},
		]);
	});

	it("carries Project guidance and runMode into a Subagent while its template keeps its own Skills", async () => {
		const projectId = await createProject("owner", { name: "Paper" });
		await addAgentMember("owner", projectId, {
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
					skills: ["pdf", "doc"],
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
						skills: ["pdf", "doc"],
					},
				},
			});
		await updateProjectAgentConfig("owner", projectId, "plain", {
			guidance: "Parent guidance.",
			runMode: "plan_first",
			allowedSkillIds: ["pdf"],
		});
		let started = false;
		const seen: {
			sub: boolean;
			guidance?: string;
			runMode?: string;
			skills: string[];
		}[] = [];
		stopWorker = await conversations.serveRuns(async (run: RunHandle) => {
			seen.push({
				sub: run.isSubagent,
				guidance: run.project?.guidance,
				runMode: run.project?.runMode,
				skills: run.turn.agent.skills,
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
		const id = await sendProject("owner", projectId, "hi");
		await waitFor(() => conversations.get("owner", id), idle(2));
		await waitFor(
			() => Promise.resolve(seen.length),
			(n) => n >= 2,
		);

		expect(seen.find((entry) => !entry.sub)).toEqual({
			sub: false,
			guidance: "Parent guidance.",
			runMode: "plan_first",
			skills: ["pdf"],
		});
		expect(seen.find((entry) => entry.sub)).toEqual({
			sub: true,
			guidance: "Parent guidance.",
			runMode: "plan_first",
			skills: ["pdf", "doc"],
		});
	}, 15_000);

	it("carries the Project into its Subagent, visible only through the parent", async () => {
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
		const projectId = await createProject("owner", { name: "Paper" });
		await addAgentMember("owner", projectId, {
			agentId: "plain",
			role: "editor",
		});
		await addUserMember("owner", projectId, {
			email: "viewer@x.io",
			role: "viewer",
		});
		const id = await sendProject("owner", projectId, "hi");
		const view = await waitFor(
			() => conversations.get("owner", id),
			(v) => !!v?.subagents.length,
		);
		const subagentId = view?.subagents[0].id as string;
		expect(await conversations.get("owner", subagentId)).toEqual(
			expect.objectContaining({
				project: {
					id: projectId,
					name: "Paper",
					role: "owner",
					state: "active",
				},
			}),
		);
		// a Viewer reads it but may not stop it
		expect(await conversations.get("viewer", subagentId)).toBeTruthy();
		await expect(
			conversations.stopSubagent("viewer", subagentId),
		).rejects.toMatchObject({ code: "forbidden" });
		// through the parent only: the personal list and another User leave it out
		expect(await conversations.get("other", subagentId)).toBeUndefined();
		expect(await conversations.list("owner")).toEqual([]);
		expect((await topLevel(projectId)).map((c) => c.id)).toEqual([id]);
	}, 15_000);

	it("runs a Project Conversation as the Thread's Sponsor", async () => {
		await addUser("ada", "ada@x.io");
		const projectId = await createProject("owner", { name: "Paper" });
		await addAgentMember("owner", projectId, {
			agentId: "plain",
			role: "editor",
		});
		await addUserMember("owner", projectId, {
			email: "ada@x.io",
			role: "editor",
		});
		const seen: { conversationId: string; userId: string }[] = [];
		stopWorker = await conversations.serveRuns(async (run: RunHandle) => {
			seen.push({ conversationId: run.conversationId, userId: run.userId });
			await run.save(fauxAssistantMessage("ok"));
			await run.finish();
		});
		const id = await projectConversation("owner", projectId);
		await conversations.send("ada", {
			conversationId: id,
			text: "hi",
			wakeAgent: true,
		});
		await waitFor(() => conversations.get("owner", id), idle(2));
		expect(seen.find((s) => s.conversationId === id)?.userId).toBe("owner");
	});

	it("records a Project Run's Usage for the Thread's Sponsor", async () => {
		await addUser("ada", "ada@x.io");
		const projectId = await createProject("owner", { name: "Paper" });
		await addAgentMember("owner", projectId, {
			agentId: "plain",
			role: "editor",
		});
		await addUserMember("owner", projectId, {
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
		const id = await projectConversation("owner", projectId);
		await conversations.send("ada", {
			conversationId: id,
			text: "hi",
			wakeAgent: true,
		});
		await waitFor(() => conversations.get("owner", id), idle(2));
		const rows = await summarizeUsage({
			from: new Date(Date.now() - 60_000),
			to: new Date(Date.now() + 60_000),
			group: "user",
			project: projectId,
		});
		expect(rows.map((r) => r.key)).toEqual(["owner"]);
	});

	it("attributes a Project Run a Retry starts to the Thread's Sponsor", async () => {
		await addUser("ada", "ada@x.io");
		const projectId = await createProject("owner", { name: "Paper" });
		await addAgentMember("owner", projectId, {
			agentId: "plain",
			role: "editor",
		});
		await addUserMember("owner", projectId, {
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
		const id = await projectConversation("owner", projectId);
		await conversations.send("ada", {
			conversationId: id,
			text: "hi",
			wakeAgent: true,
		});
		await waitFor(
			() => conversations.get("owner", id),
			(v) => v?.status === "failed",
		);
		expect(await conversations.retry("owner", id)).toBe(true);
		await waitFor(() => conversations.get("owner", id), idle(2));
		expect(seen).toEqual(["owner", "owner"]);
	});

	it("runs a Project Conversation's Subagent as the Thread's Sponsor", async () => {
		await addUser("ada", "ada@x.io");
		const projectId = await createProject("owner", { name: "Paper" });
		await addAgentMember("owner", projectId, {
			agentId: "plain",
			role: "editor",
		});
		await addUserMember("owner", projectId, {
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
		const id = await projectConversation("owner", projectId);
		await conversations.send("ada", {
			conversationId: id,
			text: "hi",
			wakeAgent: true,
		});
		const view = await waitFor(
			() => conversations.get("owner", id),
			(v) => !!v?.subagents.length,
		);
		const subagentId = view?.subagents[0].id as string;
		await waitFor(() => conversations.get("owner", subagentId), idle(2));
		expect(seen.find((s) => s.id === subagentId)?.userId).toBe("owner");
	}, 15_000);

	it("records a Project Run's Usage with the Project id, a personal Run's with null", async () => {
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
		const projectId = await createProject("owner", { name: "Paper" });
		await addAgentMember("owner", projectId, {
			agentId: "plain",
			role: "editor",
		});
		const project = await sendProject("owner", projectId, "hi");
		await waitFor(() => conversations.get("owner", project), idle(2));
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
						projectId: schema.usage.projectId,
					})
					.from(schema.usage),
			(r) => r.length === 2,
		);
		expect(
			Object.fromEntries(rows.map((r) => [r.conversationId, r.projectId])),
		).toEqual({ [project]: projectId, [personal]: null });
	});
});
