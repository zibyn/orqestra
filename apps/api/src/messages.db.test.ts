import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
} from "bun:test";
import { fauxProvider } from "@earendil-works/pi-ai";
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
import { seedGeneralAgent } from "./test-agent.ts";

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

const ada: User = { id: "ada", name: "Ada", email: "ada@x.io", admin: false };

const addUser = (user: User) =>
	db.execute(`insert into "user" (id, name, email, last_active_at)
		values ('${user.id}', '${user.name}', '${user.email}', now())
		on conflict (id) do update set email = excluded.email`);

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

describe.skipIf(!url)(
	"Messages and Conversation extensions through the api",
	() => {
		let stopWorker: () => Promise<void>;
		beforeAll(async () => {
			stopWorker = await conversations.serveRuns(async () => {});
		});
		afterAll(() => stopWorker?.());

		beforeEach(async () => {
			await db.$client.query(
				'truncate project, conversation, usage, limits, agent, "user" cascade',
			);
			await seedGeneralAgent(db);
		});

		it("starts a personal Conversation and exposes no Thread shape", async () => {
			await addUser(ada);
			const call = app(ada);
			const started = await call("POST", "/api/conversations", {
				agentId: "faux",
				incognito: false,
			});
			expect(started.status).toBe(200);
			const id = started.body.id as string;

			const view = await call("GET", `/api/conversations/${id}`);
			expect(view.body).toMatchObject({
				id,
				project: null,
				private: false,
				messages: [],
			});
			for (const gone of [
				"visibility",
				"participants",
				"issueId",
				"issueTitle",
				"unreadCount",
			])
				expect(gone in (view.body as object)).toBe(false);

			const listed = await call("GET", "/api/conversations");
			expect(listed.body).toEqual([
				expect.objectContaining({ id, contextProjectName: null }),
			]);
			for (const gone of ["projectId", "projectName"])
				expect(gone in (listed.body[0] as object)).toBe(false);

			// the messages route carries no Thread start
			expect(
				(
					await call("POST", "/api/messages", {
						conversationId: id,
						text: "hi",
					})
				).status,
			).toBe(200);
		});

		it("keeps private project Conversations on their own routes", async () => {
			await addUser(ada);
			const call = app(ada);
			const projectId = (await call("POST", "/api/projects", { name: "Paper" }))
				.body.id as string;
			await call("POST", `/api/projects/${projectId}/members`, {
				kind: "agent",
				agentId: "faux",
				role: "editor",
			});
			const created = await call(
				"POST",
				`/api/projects/${projectId}/conversations`,
				{ agentId: "faux" },
			);
			expect(created.status).toBe(200);
			const view = await call("GET", `/api/conversations/${created.body.id}`);
			expect(view.body).toMatchObject({
				private: true,
				contextProjectId: projectId,
				project: { id: projectId, name: "Paper" },
			});
			// a non-Member reads the Project as missing
			await expect(
				conversations.listProjectConversations("other", projectId),
			).rejects.toMatchObject({ code: "not_found" });
		});
	},
);
