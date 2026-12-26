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
	toolPolicy: { builtin: [], mcp: [], skills: [], personal: false },
});
const config = {
	agents: [agent("faux"), agent("helper")],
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
const bob: User = { id: "bob", name: "Bob", email: "bob@x.io", admin: false };
const cara: User = {
	id: "cara",
	name: "Cara",
	email: "cara@x.io",
	admin: false,
};

/** A User who has signed in at least once, as the email lookup reads them. */
const addUser = (user: User) =>
	db.execute(`insert into "user" (id, name, email, last_active_at)
		values ('${user.id}', '${user.name}', '${user.email}', now())
		on conflict (id) do update set email = excluded.email`);

/** A JSON body, or the raw text when the API answered with something else. */
function parse(text: string) {
	try {
		return JSON.parse(text);
	} catch {
		return text;
	}
}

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
		return { status: response.status, body: text ? parse(text) : undefined };
	};
}

describe.skipIf(!url)("Workspace Activity through the api", () => {
	let stopWorker: () => Promise<void>;
	beforeAll(async () => {
		stopWorker = await conversations.serveRuns(async () => {});
	});
	beforeEach(async () => {
		await db.$client.query(
			'truncate workspace, conversation, usage, limits, agent, "user" cascade',
		);
		await seedGeneralAgent(db);
	});
	afterAll(() => stopWorker?.());

	it("serves a Workspace's Activity to Members and filters by subject", async () => {
		await addUser(bob);
		const call = app(ada);
		const workspaceId = (
			await call("POST", "/api/workspaces", { name: "Paper" })
		).body.id as string;
		await call("POST", `/api/workspaces/${workspaceId}/members`, {
			kind: "user",
			email: "bob@x.io",
			role: "editor",
		});
		const issueId = (
			await call("POST", `/api/workspaces/${workspaceId}/issues`, {
				title: "Plan",
			})
		).body.issue.id as string;

		const seen = await call("GET", `/api/workspaces/${workspaceId}/activity`);
		expect(seen.status).toBe(200);
		expect(seen.body.events).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					kind: "issue_created",
					subjectKind: "issue",
					subjectId: issueId,
				}),
			]),
		);
		expect(
			(
				await call(
					"GET",
					`/api/workspaces/${workspaceId}/activity?subjectKind=issue&subjectId=${issueId}`,
				)
			).body.events.map((event: { kind: string }) => event.kind),
		).toContain("issue_created");

		// a Member sees it too; a non-Member reads the Workspace as missing
		expect(
			(await app(bob)("GET", `/api/workspaces/${workspaceId}/activity`)).status,
		).toBe(200);
		expect(
			(await app(cara)("GET", `/api/workspaces/${workspaceId}/activity`))
				.status,
		).toBe(404);
	});

	it("answers every removed Thread route as not found", async () => {
		await addUser(bob);
		const call = app(ada);
		const workspaceId = (
			await call("POST", "/api/workspaces", { name: "Paper" })
		).body.id as string;
		const threadId = crypto.randomUUID();
		for (const [method, path, body] of [
			["GET", `/api/workspaces/${workspaceId}/threads`],
			[
				"POST",
				`/api/workspaces/${workspaceId}/threads`,
				{ visibility: "workspace" },
			],
			["GET", `/api/workspaces/${workspaceId}/threads/${threadId}`],
			[
				"POST",
				`/api/workspaces/${workspaceId}/threads/${threadId}/participants`,
				{ actorKind: "user", actorId: bob.id },
			],
			[
				"DELETE",
				`/api/workspaces/${workspaceId}/threads/${threadId}/participants/user/bob`,
			],
			[
				"PATCH",
				`/api/workspaces/${workspaceId}/threads/${threadId}`,
				{ title: "Mine" },
			],
			["DELETE", `/api/workspaces/${workspaceId}/threads/${threadId}`],
			[
				"POST",
				`/api/workspaces/${workspaceId}/threads/${threadId}/read`,
				{ lastReadMessageId: 1 },
			],
			[
				"POST",
				`/api/workspaces/${workspaceId}/threads/${threadId}/link`,
				{ issueId: crypto.randomUUID() },
			],
			["POST", `/api/workspaces/${workspaceId}/threads/${threadId}/unlink`],
		] as const) {
			const response = await call(method, path, body);
			expect([method, path, response.status]).toEqual([method, path, 404]);
		}
	});
});
