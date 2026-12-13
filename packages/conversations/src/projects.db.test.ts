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
const { eq, sql } = await import("drizzle-orm");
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
	markDeleting,
	removeMember,
	updateProject,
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
const plain = agent("plain");
const piModels = createModels();
piModels.setProvider(faux.provider);
const config = {
	agents: [plain],
	models: faux.models,
	streamSimple: piModels.streamSimple.bind(piModels),
	defaultAgent: plain,
	skills: {},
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
		skillFiles: async () => [],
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
		const id = await conversations.start("owner", "plain", { projectId });
		await expect(
			conversations.send("viewer", { conversationId: id, text: "hi" }),
		).rejects.toMatchObject({ code: "forbidden" });
		await expect(
			conversations.send("other", { conversationId: id, text: "hi" }),
		).rejects.toMatchObject({ code: "not_found" });
	});

	it("stores a Project Conversation and hides it from a non-Collaborator", async () => {
		const projectId = await createProject("owner", { name: "Paper" });
		await addAgentMember("owner", projectId, {
			agentId: "plain",
			role: "editor",
		});
		const id = await conversations.start("owner", "plain", { projectId });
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
		expect(
			(await conversations.listProject("user", "owner", projectId))?.map(
				(c) => c.id,
			),
		).toEqual([id]);
	});

	it("refuses Incognito in a Project, and starts one from its first message", async () => {
		const projectId = await createProject("owner", { name: "Paper" });
		await addAgentMember("owner", projectId, {
			agentId: "plain",
			role: "editor",
		});
		await expect(
			conversations.start("owner", "plain", { projectId, incognito: true }),
		).rejects.toMatchObject({ code: "incognito_project" });
		const id = await conversations.send("owner", {
			agentId: "plain",
			text: "hi",
			projectId,
		});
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
		// a non-Collaborator cannot start one either
		await expect(
			conversations.send("other", { agentId: "plain", text: "hi", projectId }),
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
		const id = await conversations.start("owner", "plain", { projectId });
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
		const id = await conversations.start("owner", "plain", { projectId });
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
		const id = await conversations.start("owner", "plain", { projectId });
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
		const byEd1 = await conversations.start("ed1", "plain", { projectId });
		// the legacy route renames through the Thread's rules: any Editor may
		expect(await conversations.rename("ed2", byEd1, "edited")).toBe(true);
		for (const action of [
			() => conversations.stop("ed2", byEd1),
			() => conversations.retry("ed2", byEd1),
			() => conversations.delete("ed2", byEd1),
		])
			await expect(action()).rejects.toMatchObject({ code: "forbidden" });
		// its creator and the Owner may
		expect(await conversations.rename("ed1", byEd1, "mine")).toBe(true);
		expect(await conversations.rename("owner", byEd1, "theirs")).toBe(true);
		expect(await conversations.stop("owner", byEd1)).toBeDefined();
		await expect(conversations.retry("owner", byEd1)).rejects.toMatchObject({
			code: "nothing_to_retry",
		});
		expect(await conversations.delete("owner", byEd1)).toBe(true);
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
		const id = await conversations.start("ada", "plain", { projectId });
		expect(await conversations.get("ada", id)).toBeTruthy();
		await removeMember("owner", projectId, {
			actorKind: "user",
			actorId: "ada",
		});
		expect(await conversations.get("ada", id)).toBeUndefined();
		// the Conversation is still there for the Owner
		expect(await conversations.get("owner", id)).toBeTruthy();
		expect(
			(await conversations.listProject("owner", projectId))?.map((c) => c.id),
		).toEqual([id]);
	});

	it("makes a Project's content unreadable the moment its deletion is asked for", async () => {
		const projectId = await createProject("owner", { name: "Paper" });
		await addAgentMember("owner", projectId, {
			agentId: "plain",
			role: "editor",
		});
		const id = await conversations.start("owner", "plain", { projectId });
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
		expect(
			(await conversations.listProject("owner", projectId))?.map((c) => c.id),
		).toEqual([id]);

		await markDeleting("owner", projectId);
		expect(await conversations.get("owner", id)).toBeUndefined();
		expect(await conversations.listProject("owner", projectId)).toBeUndefined();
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
		const id = await conversations.start("owner", "plain", { projectId });
		const personal = await conversations.start("owner", "plain");
		await archiveProject("owner", projectId);

		expect((await conversations.list("owner")).map((c) => c.id)).toEqual([
			personal,
		]);
		expect(await conversations.get("owner", id)).toBeTruthy();
		expect(
			(await conversations.listProject("owner", projectId))?.map((c) => c.id),
		).toEqual([id]);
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
		const id = await conversations.start("owner", "plain", { projectId });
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
		const included = await conversations.start("owner", "plain", { projectId });
		await conversations.start("owner", "plain");
		expect(
			(await conversations.listProject("owner", projectId))?.map((c) => c.id),
		).toEqual([included]);
		expect(await conversations.listProject("other", projectId)).toBeUndefined();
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
		const id = await purging.send("owner", {
			agentId: "plain",
			text: "hi",
			projectId,
			wakeAgent: true,
		});
		await waitFor(() => purging.get("owner", id), idle(2));
		// an unsent upload on another Project Conversation goes with the Conversation
		const other = await purging.start("owner", "plain", { projectId });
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
		const first = await conversations.send("owner", {
			agentId: "plain",
			text: "a",
			projectId,
			wakeAgent: true,
		});
		const second = await conversations.send("owner", {
			agentId: "plain",
			text: "b",
			projectId,
			wakeAgent: true,
		});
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
		const project = await conversations.send("owner", {
			agentId: "plain",
			text: "hi",
			projectId,
			wakeAgent: true,
		});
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
		const id = await conversations.send("owner", {
			agentId: "plain",
			text: "hi",
			projectId,
			wakeAgent: true,
		});
		await waitFor(() => conversations.get("owner", id), idle(2));

		expect(seen).toEqual({
			name: "Paper",
			brief: "First.",
			canWrite: true,
			memory: undefined,
			readNow: "Second.",
		});
	});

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
		const id = await conversations.send("owner", {
			agentId: "plain",
			text: "hi",
			projectId,
			wakeAgent: true,
		});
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
		expect(
			(await conversations.listProject("user", "owner", projectId))?.map(
				(t) => t.id,
			),
		).toEqual([id]);
	});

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
		const id = await conversations.start("owner", "plain", { projectId });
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
		const id = await conversations.start("owner", "plain", { projectId });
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
		const id = await conversations.start("owner", "plain", { projectId });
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
		const id = await conversations.start("owner", "plain", { projectId });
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
	});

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
		const project = await conversations.send("owner", {
			agentId: "plain",
			text: "hi",
			projectId,
			wakeAgent: true,
		});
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
