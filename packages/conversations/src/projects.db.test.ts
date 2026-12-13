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
const { createConversations, DEFAULT_LIMITS } = await import("./index.ts");
const { noMcpServerDeletes } = await import("./testing.ts");
const { memoryStore } = await import("@orqestra/db/store");
const { testMemoryService } = await import("@orqestra/memory/testing");
const { addCollaborator, createProject, removeCollaborator, updateProject } =
	await import("@orqestra/projects");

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
		await addCollaborator("owner", projectId, "viewer@x.io", "viewer");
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
		const id = await conversations.start("owner", "plain", { projectId });
		expect(await conversations.get("owner", id)).toEqual(
			expect.objectContaining({
				project: { id: projectId, name: "Paper", role: "owner" },
			}),
		);
		expect(await conversations.get("other", id)).toBeUndefined();
		expect(await conversations.list("other")).toEqual([]);
		expect(await conversations.list("owner")).toEqual([
			expect.objectContaining({
				id,
				projectId,
				projectName: "Paper",
			}),
		]);
	});

	it("refuses Incognito in a Project, and starts one from its first message", async () => {
		const projectId = await createProject("owner", { name: "Paper" });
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
				project: { id: projectId, name: "Paper", role: "owner" },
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
		await addCollaborator("owner", projectId, "viewer@x.io", "viewer");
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

	it("lets only a Conversation's creator or the Owner rename, stop, retry or delete it", async () => {
		await addUser("ed1", "ed1@x.io");
		await addUser("ed2", "ed2@x.io");
		const projectId = await createProject("owner", { name: "Paper" });
		await addCollaborator("owner", projectId, "ed1@x.io", "editor");
		await addCollaborator("owner", projectId, "ed2@x.io", "editor");
		const byEd1 = await conversations.start("ed1", "plain", { projectId });
		for (const action of [
			() => conversations.rename("ed2", byEd1, "mine"),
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
		await addCollaborator("owner", projectId, "ada@x.io", "editor");
		const id = await conversations.start("ada", "plain", { projectId });
		expect(await conversations.get("ada", id)).toBeTruthy();
		await removeCollaborator("owner", projectId, "ada");
		expect(await conversations.get("ada", id)).toBeUndefined();
		// the Conversation is still there for the Owner
		expect(await conversations.get("owner", id)).toBeTruthy();
		expect(
			(await conversations.listProject("owner", projectId))?.map((c) => c.id),
		).toEqual([id]);
	});

	it("lists a Project's top-level Conversations for a Collaborator only", async () => {
		const projectId = await createProject("owner", { name: "Paper" });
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
			sql`truncate project, conversation, usage, limits cascade`,
		);
	});
	// a worker of the test before must not take this one's Runs
	afterEach(async () => {
		await stopWorker?.();
		stopWorker = undefined;
	});

	it("gives a Project Conversation's Run no personal Memory, and a personal one its Memory", async () => {
		const seen: { id: string; memory: boolean }[] = [];
		stopWorker = await conversations.serveRuns(async (run: RunHandle) => {
			seen.push({ id: run.conversationId, memory: !!run.memory });
			await run.save(fauxAssistantMessage("ok"));
			await run.finish();
		});
		const projectId = await createProject("owner", { name: "Paper" });
		const project = await conversations.send("owner", {
			agentId: "plain",
			text: "hi",
			projectId,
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
		await addCollaborator("owner", projectId, "viewer@x.io", "viewer");
		const id = await conversations.send("owner", {
			agentId: "plain",
			text: "hi",
			projectId,
		});
		const view = await waitFor(
			() => conversations.get("owner", id),
			(v) => !!v?.subagents.length,
		);
		const subagentId = view?.subagents[0].id as string;
		expect(await conversations.get("owner", subagentId)).toEqual(
			expect.objectContaining({
				project: { id: projectId, name: "Paper", role: "owner" },
			}),
		);
		// a Viewer reads it but may not stop it
		expect(await conversations.get("viewer", subagentId)).toBeTruthy();
		await expect(
			conversations.stopSubagent("viewer", subagentId),
		).rejects.toMatchObject({ code: "forbidden" });
		// through the parent only: the list and another User leave it out
		expect(await conversations.get("other", subagentId)).toBeUndefined();
		expect((await conversations.list("owner")).map((c) => c.id)).toEqual([id]);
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
		const project = await conversations.send("owner", {
			agentId: "plain",
			text: "hi",
			projectId,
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
