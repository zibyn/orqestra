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
import { sql } from "drizzle-orm";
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

const ada: User = { id: "ada", name: "Ada", email: "ada@x.io", admin: false };
const bob: User = { id: "bob", name: "Bob", email: "bob@x.io", admin: false };
const root: User = {
	id: "root",
	name: "Root",
	email: "root@x.io",
	admin: true,
};

/** A User who has signed in at least once, as the Admin list's Owner lookup reads them. */
const addUser = (user: User) =>
	db.execute(sql`insert into "user" (id, name, email, last_active_at)
		values (${user.id}, ${user.name}, ${user.email ?? null}, now())
		on conflict (id) do update set name = excluded.name, email = excluded.email`);

async function waitFor<T>(
	read: () => Promise<T>,
	ok: (value: T) => boolean,
	tries = 200,
) {
	for (let i = 0; i < tries; i++) {
		const value = await read();
		if (ok(value)) return value;
		await new Promise((resolve) => setTimeout(resolve, 25));
	}
	throw new Error("timed out");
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
		// biome-ignore lint/suspicious/noExplicitAny: a test reads whatever JSON shape the route promises
		let parsed: any;
		try {
			parsed = text ? JSON.parse(text) : undefined;
		} catch {
			parsed = text;
		}
		return { status: response.status, body: parsed };
	};
}

describe.skipIf(!url)("Admin Workspaces through the api", () => {
	let stopWorker: () => Promise<void>;
	/** A reply that never comes: it ends only when the Run is stopped. */
	let hang = false;
	/** Resolves once the hanging handler is really running, not merely queued. */
	let begun = Promise.resolve();
	let markBegun = () => {};

	beforeAll(async () => {
		stopWorker = await conversations.serveRuns(async (run) => {
			if (hang) {
				markBegun();
				await new Promise<void>((resolve) =>
					run.signal.aborted
						? resolve()
						: run.signal.addEventListener("abort", () => resolve(), {
								once: true,
							}),
				);
				throw new Error("aborted");
			}
			await run.save(fauxAssistantMessage("ok"));
			await run.finish();
		});
	});
	beforeEach(async () => {
		hang = false;
		begun = Promise.resolve();
		markBegun = () => {};
		await db.$client.query(
			'truncate workspace, conversation, usage, limits, "user" cascade',
		);
	});
	afterAll(() => stopWorker?.());

	it("lists every Workspace's metadata and counts to an Admin, and no Brief, Conversation, Issue or File content", async () => {
		await addUser(ada);
		await addUser(bob);
		const call = app(ada);
		const id = (await call("POST", "/api/workspaces", { name: "Paper" })).body
			.id as string;
		await call("PATCH", `/api/workspaces/${id}`, {
			description: "a private description",
			brief: "a private Brief",
		});
		await call("POST", `/api/workspaces/${id}/members`, {
			kind: "user",
			email: "bob@x.io",
			role: "viewer",
		});
		await call("POST", `/api/workspaces/${id}/members`, {
			kind: "agent",
			agentId: "faux",
			role: "editor",
		});
		const open = await call("POST", `/api/workspaces/${id}/issues`, {
			title: "Open one",
		});
		await call(
			"POST",
			`/api/workspaces/${id}/issues/${open.body.issue.id as string}/comments`,
			{ text: "Looking at it" },
		);
		const done = await call("POST", `/api/workspaces/${id}/issues`, {
			title: "Done one",
		});
		const statuses = (await call("GET", `/api/workspaces/${id}/statuses`))
			.body as {
			id: string;
			type: string;
		}[];
		await call(
			"PATCH",
			`/api/workspaces/${id}/issues/${done.body.issue.id as string}`,
			{ statusId: statuses.find((status) => status.type === "done")?.id },
		);

		const listed = await app(root)("GET", "/api/admin/workspaces");
		expect(listed.status).toBe(200);
		expect(listed.body).toEqual([
			{
				id,
				name: "Paper",
				owner: { id: "ada", name: "Ada", email: "ada@x.io" },
				memberCount: 3,
				agentCount: 1,
				conversationCount: 1,
				issueCount: 2,
				openIssueCount: 1,
				state: "active",
				createdAt: expect.any(String),
				updatedAt: expect.any(String),
			},
		]);
		expect(Object.keys(listed.body[0]).sort()).toEqual([
			"agentCount",
			"conversationCount",
			"createdAt",
			"id",
			"issueCount",
			"memberCount",
			"name",
			"openIssueCount",
			"owner",
			"state",
			"updatedAt",
		]);
		// metadata only: no Brief, description, comment text or Issue title travels to the console
		const serialized = JSON.stringify(listed.body);
		for (const content of [
			"a private Brief",
			"a private description",
			"Plan",
			"Open one",
			"Done one",
		])
			expect(serialized).not.toContain(content);
	});

	it("refuses every Admin Workspace route to a signed-out request and to a Member", async () => {
		const id = "00000000-0000-0000-0000-000000000000";
		const routes = [
			["GET", "/api/admin/workspaces", undefined],
			["POST", `/api/admin/workspaces/${id}/owner`, { userId: "ada" }],
			["POST", `/api/admin/workspaces/${id}/archive`, undefined],
		] as const;
		for (const [method, path, body] of routes) {
			expect(
				(await app(null)(method, path, body)).status,
				`signed out ${method} ${path}`,
			).toBe(401);
			expect(
				await app(ada)(method, path, body),
				`Member ${method} ${path}`,
			).toEqual({
				status: 403,
				body: { errors: { session: { code: "forbidden" } } },
			});
		}
	});

	it("transfers a Workspace's Owner to any existing User, and answers an unknown Workspace or User 404", async () => {
		await addUser(ada);
		await addUser(bob);
		const id = (await app(ada)("POST", "/api/workspaces", { name: "Paper" }))
			.body.id as string;
		// bob is not a Collaborator: the recovery path makes him the Owner anyway
		expect(
			await app(root)("POST", `/api/admin/workspaces/${id}/owner`, {
				userId: "bob",
			}),
		).toMatchObject({ status: 200 });
		const collaborators = (
			await app(ada)("GET", `/api/workspaces/${id}/members`)
		).body as { actorId: string; role: string }[];
		expect(
			Object.fromEntries(collaborators.map((c) => [c.actorId, c.role])),
		).toEqual({ ada: "editor", bob: "owner" });
		expect(
			(await app(root)("GET", "/api/admin/workspaces")).body.find(
				(row: { id: string }) => row.id === id,
			).owner,
		).toEqual({ id: "bob", name: "Bob", email: "bob@x.io" });

		expect(
			await app(root)("POST", `/api/admin/workspaces/${id}/owner`, {
				userId: "nobody",
			}),
		).toEqual({
			status: 404,
			body: { errors: { userId: { code: "not_found" } } },
		});
		expect(
			await app(root)(
				"POST",
				"/api/admin/workspaces/00000000-0000-0000-0000-000000000000/owner",
				{ userId: "ada" },
			),
		).toEqual({
			status: 404,
			body: { errors: { workspace: { code: "not_found" } } },
		});
	});

	it("refuses an Agent as the Owner with owner_must_be_user", async () => {
		await addUser(ada);
		const call = app(ada);
		const id = (await call("POST", "/api/workspaces", { name: "Paper" })).body
			.id as string;
		await call("POST", `/api/workspaces/${id}/members`, {
			kind: "agent",
			agentId: "faux",
			role: "editor",
		});
		expect(
			await app(root)("POST", `/api/admin/workspaces/${id}/owner`, {
				userId: "faux",
			}),
		).toEqual({
			status: 422,
			body: { errors: { userId: { code: "owner_must_be_user" } } },
		});
	});

	it("archives any Workspace for an Admin, stopping its running Run, and answers a missing Workspace 404", async () => {
		await addUser(ada);
		const call = app(ada);
		const id = (await call("POST", "/api/workspaces", { name: "Paper" })).body
			.id as string;
		await call("POST", `/api/workspaces/${id}/members`, {
			kind: "agent",
			agentId: "faux",
			role: "editor",
		});
		const issueId = (
			await call("POST", `/api/workspaces/${id}/issues`, { title: "Work" })
		).body.issue.id as string;
		await call("POST", `/api/workspaces/${id}/issues/${issueId}/assign`, {
			agentId: "faux",
		});
		hang = true;
		begun = new Promise<void>((resolve) => {
			markBegun = resolve;
		});
		const conversationId = (
			await call("POST", `/api/workspaces/${id}/issues/${issueId}/comments`, {
				text: "hi",
				mentions: [{ actorKind: "agent", actorId: "faux" }],
			})
		).body.conversationId as string;
		await begun;
		expect(
			(await call("GET", `/api/conversations/${conversationId}`)).body.status,
		).toBe("running");

		expect(
			await app(root)("POST", `/api/admin/workspaces/${id}/archive`),
		).toEqual({ status: 200, body: { id, state: "archived" } });
		expect((await app(ada)("GET", `/api/workspaces/${id}`)).body.state).toBe(
			"archived",
		);
		await waitFor(
			() => conversations.get("ada", conversationId),
			(view) => view?.status !== "running",
		);
		expect(
			await app(root)(
				"POST",
				"/api/admin/workspaces/00000000-0000-0000-0000-000000000000/archive",
			),
		).toEqual({
			status: 404,
			body: { errors: { workspace: { code: "not_found" } } },
		});
	});
});
