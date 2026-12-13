import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
} from "bun:test";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import type { AgentDefinition } from "@orqestra/agents";
import {
	createConversations,
	DEFAULT_LIMITS,
	type Snapshots,
} from "@orqestra/conversations";
import { noMcpServerDeletes } from "@orqestra/conversations/testing";
import { db } from "@orqestra/db";
import { memoryStore } from "@orqestra/db/store";
import { createApp, type User } from "./app.ts";
import { createCapabilities } from "./capabilities.ts";

// Needs a migrated, throwaway Postgres: TEST_DATABASE_URL, wiped before every test (see test-env.ts)
const url = process.env.TEST_DATABASE_URL;

const faux = fauxProvider({ provider: "faux", models: [{ id: "faux-1" }] });
const agent = (id: string): AgentDefinition => ({
	id,
	name: id,
	description: "test Agent",
	instructions: "",
	default: id === "faux",
	pickable: true,
	tools: [],
	skills: [],
});
const config = {
	agents: [agent("faux")],
	models: faux.models,
	defaultAgent: agent("faux"),
	skills: {},
	tools: {},
	mcpServers: {},
	limits: { ...DEFAULT_LIMITS },
} as unknown as Snapshots;
const conversations = createConversations({
	store: memoryStore().store,
	capabilities: {
		...noMcpServerDeletes,
		current: async () => config,
		skillFiles: async () => [],
	},
});

const ada: User = { id: "ada", name: "Ada", admin: false };
const bob: User = { id: "bob", name: "Bob", admin: false };

/** The app, every request signed in as user. */
function app(user: User | null) {
	const api = createApp({
		config: createCapabilities(db, memoryStore().store),
		session: async () => ({ user, cookies: [] }),
		auth: () => new Response(),
		conversations,
	});
	return async (method: string, path: string, body?: unknown) => {
		const response = await api.handle(
			new Request(`http://localhost${path}`, {
				method,
				...(body !== undefined && {
					headers: { "content-type": "application/json" },
					body: JSON.stringify(body),
				}),
			}),
		);
		const text = await response.text();
		return {
			status: response.status,
			body: text ? JSON.parse(text) : undefined,
		};
	};
}

describe.skipIf(!url)("Projects through the api", () => {
	let stopWorker: () => Promise<void>;
	beforeAll(async () => {
		stopWorker = await conversations.serveRuns(async (run) => {
			await run.save(fauxAssistantMessage("ok"));
			await run.finish();
		});
	});
	beforeEach(async () => {
		await db.$client.query(
			"truncate project, conversation, usage, limits cascade",
		);
	});
	afterAll(() => stopWorker?.());

	it("creates, lists and opens a Project for its Owner only", async () => {
		const call = app(ada);
		const created = await call("POST", "/api/projects", { name: "Paper" });
		expect(created.status).toBe(200);
		const id = created.body.id as string;
		expect(await call("GET", "/api/projects")).toEqual({
			status: 200,
			body: [
				expect.objectContaining({
					id,
					name: "Paper",
					role: "owner",
					state: "active",
				}),
			],
		});
		expect(await call("GET", `/api/projects/${id}`)).toEqual({
			status: 200,
			body: expect.objectContaining({
				id,
				name: "Paper",
				role: "owner",
			}),
		});
		expect((await app(bob)("GET", "/api/projects")).body).toEqual([]);
		expect((await app(bob)("GET", `/api/projects/${id}`)).status).toBe(404);
	});

	it("starts a Project Conversation and shows it to its Collaborator only", async () => {
		const projectId = (
			await app(ada)("POST", "/api/projects", { name: "Paper" })
		).body.id as string;
		const started = await app(ada)("POST", "/api/conversations", {
			agentId: "faux",
			incognito: false,
			projectId,
		});
		expect(started.status).toBe(200);
		const id = started.body.id as string;
		expect(await app(ada)("GET", "/api/conversations")).toEqual({
			status: 200,
			body: [
				expect.objectContaining({
					id,
					projectId,
					projectName: "Paper",
				}),
			],
		});
		expect((await app(ada)("GET", `/api/conversations/${id}`)).body).toEqual(
			expect.objectContaining({
				project: { id: projectId, name: "Paper", role: "owner" },
			}),
		);
		// a first message can start one too
		const sent = await app(ada)("POST", "/api/messages", {
			agentId: "faux",
			text: "hi",
			projectId,
		});
		expect(sent.status).toBe(200);
		expect(
			(
				await app(ada)("GET", `/api/projects/${projectId}/conversations`)
			).body.map((c: { id: string }) => c.id),
		).toEqual(expect.arrayContaining([id, sent.body.conversationId]));
		// a personal Conversation has no Project
		const personal = await app(ada)("POST", "/api/conversations", {
			agentId: "faux",
			incognito: false,
		});
		expect(
			(await app(ada)("GET", `/api/conversations/${personal.body.id}`)).body
				.project,
		).toBeNull();
		// not a Collaborator: the Project and its Conversation are not found
		expect(
			(await app(bob)("GET", `/api/projects/${projectId}/conversations`))
				.status,
		).toBe(404);
		expect((await app(bob)("GET", `/api/conversations/${id}`)).status).toBe(
			404,
		);
		expect(
			await app(bob)("POST", "/api/messages", {
				agentId: "faux",
				text: "hi",
				projectId,
			}),
		).toEqual({
			status: 404,
			body: { errors: { conversation: { code: "not_found" } } },
		});
	});

	it("refuses Incognito in a Project", async () => {
		const projectId = (
			await app(ada)("POST", "/api/projects", { name: "Paper" })
		).body.id as string;
		const { status, body } = await app(ada)("POST", "/api/conversations", {
			agentId: "faux",
			incognito: true,
			projectId,
		});
		expect(status).toBe(422);
		expect(body).toEqual({
			errors: { incognito: { code: "incognito_project" } },
		});
	});
});
