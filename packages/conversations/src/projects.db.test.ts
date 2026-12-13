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
const { sql } = await import("drizzle-orm");
const { createConversations, DEFAULT_LIMITS } = await import("./index.ts");
const { noMcpServerDeletes } = await import("./testing.ts");
const { memoryStore } = await import("@orqestra/db/store");
const { testMemoryService } = await import("@orqestra/memory/testing");
const { createProject } = await import("@orqestra/projects");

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

describe.skipIf(!url)("Project Conversations (Postgres)", () => {
	beforeEach(async () => {
		await db.execute(
			sql`truncate project, conversation, usage, limits cascade`,
		);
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
		const projectId = await createProject("owner", { name: "Paper" });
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
