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
import { project, usage } from "@orqestra/db/schema";
import { memoryStore } from "@orqestra/db/store";
import { eq, sql } from "drizzle-orm";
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
const hidden = { ...agent("hidden"), pickable: false };
const config = {
	agents: [agent("faux"), hidden],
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

/** Runs `fn` with the shared capabilities snapshot patched, restoring it afterwards. */
async function withSnapshot<T>(
	patch: Partial<Record<keyof Snapshots, unknown>>,
	fn: () => Promise<T>,
) {
	const snapshot = config as unknown as Record<string, unknown>;
	const before = Object.fromEntries(
		Object.keys(patch).map((key) => [key, snapshot[key]]),
	);
	Object.assign(snapshot, patch);
	try {
		return await fn();
	} finally {
		Object.assign(snapshot, before);
	}
}

const ada: User = { id: "ada", name: "Ada", email: "ada@x.io", admin: false };
const bob: User = { id: "bob", name: "Bob", email: "bob@x.io", admin: false };
const cara: User = {
	id: "cara",
	name: "Cara",
	email: "cara@x.io",
	admin: false,
};
const root: User = {
	id: "root",
	name: "Root",
	email: "root@x.io",
	admin: true,
};

/** A User who has signed in at least once, as the email lookup reads them. */
const addUser = (user: User) =>
	db.execute(sql`insert into "user" (id, name, email, last_active_at)
		values (${user.id}, ${user.name}, ${user.email ?? null}, now())
		on conflict (id) do update set email = excluded.email`);

/** An Agent Definition as the console stores it, for the Member list's display fields. */
const addAgentRow = (
	id: string,
	name: string,
	description: string,
	skills: string[] = [],
) =>
	db.execute(sql`insert into agent (id, definition)
		values (${id}, ${JSON.stringify({
			name,
			description,
			instructions: "",
			pickable: true,
			default: false,
			skills,
		})}::jsonb)`);

/** A Usage row: one request, ten input and twenty output tokens, at a cost. */
const used = (
	userId: string,
	projectId: string | null,
	cost: number,
	at = "2026-01-05T00:00:00Z",
) =>
	db.insert(usage).values({
		userId,
		projectId,
		agentId: null,
		agentName: null,
		provider: "faux",
		modelId: "faux-1",
		conversationId: crypto.randomUUID(),
		purpose: "step",
		inputTokens: 10,
		outputTokens: 20,
		cacheReadTokens: 1,
		cacheWriteTokens: 2,
		cost,
		createdAt: new Date(at),
	});

const january = "from=2026-01-01T00%3A00%3A00Z&to=2026-02-01T00%3A00%3A00Z";

/** Resolves once `signal` aborts, at once if it already has: a Stop can land before the handler listens. */
const untilAborted = (signal: AbortSignal) =>
	new Promise<void>((resolve) =>
		signal.aborted
			? resolve()
			: signal.addEventListener("abort", () => resolve(), { once: true }),
	);

/** A reply that never comes: it ends only when the Run is stopped. */
let hang = false;
/** Resolves once the hanging handler is really running, not merely queued. */
let begun = Promise.resolve();
let markBegun = () => {};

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
			if (hang) {
				markBegun();
				await untilAborted(run.signal);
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
			'truncate project, conversation, usage, limits, agent, "user" cascade',
		);
		await seedGeneralAgent(db);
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

	it("seeds default Statuses and Issue Types by locale and refuses an unknown locale", async () => {
		const call = app(ada);
		const zh = await call("POST", "/api/projects", {
			name: "文章",
			locale: "zh",
		});
		expect(zh.status).toBe(200);
		expect(
			(await call("GET", `/api/projects/${zh.body.id}/statuses`)).body.map(
				(status: { name: string; type: string }) => [status.name, status.type],
			),
		).toEqual([
			["待办", "todo"],
			["进行中", "active"],
			["已完成", "done"],
		]);
		expect(
			(await call("GET", `/api/projects/${zh.body.id}/issue-types`)).body.map(
				(type: { name: string; isDefault: boolean }) => [
					type.name,
					type.isDefault,
				],
			),
		).toEqual([
			["任务", true],
			["缺陷", false],
			["功能", false],
		]);

		const en = await call("POST", "/api/projects", {
			name: "Paper",
			locale: "en",
		});
		expect(
			(await call("GET", `/api/projects/${en.body.id}/statuses`)).body.map(
				(status: { name: string }) => status.name,
			),
		).toEqual(["Todo", "Doing", "Done"]);
		expect(
			(await call("GET", `/api/projects/${en.body.id}/issue-types`)).body.map(
				(type: { name: string }) => type.name,
			),
		).toEqual(["Task", "Bug", "Feature"]);

		const plain = await call("POST", "/api/projects", { name: "Legacy" });
		expect(
			(await call("GET", `/api/projects/${plain.body.id}/statuses`)).body.map(
				(status: { name: string }) => status.name,
			),
		).toEqual(["Todo", "Doing", "Done"]);

		const invalid = await call("POST", "/api/projects", {
			name: "Bad",
			locale: "fr",
		});
		expect(invalid.status).toBe(422);
		expect(invalid.body.errors.locale.code).toBe("invalid");
	});

	it("adds a User by exact email, lists the Members, changes and removes them", async () => {
		await addUser(bob);
		const call = app(ada);
		const id = (await call("POST", "/api/projects", { name: "Paper" })).body
			.id as string;
		expect(
			await call("POST", `/api/projects/${id}/members`, {
				kind: "user",
				email: "BOB@X.IO",
				role: "editor",
			}),
		).toMatchObject({ status: 200 });
		expect(await app(bob)("GET", `/api/projects/${id}/members`)).toEqual({
			status: 200,
			body: [
				expect.objectContaining({
					actorKind: "user",
					actorId: "ada",
					role: "owner",
				}),
				expect.objectContaining({
					actorKind: "user",
					actorId: "bob",
					email: "bob@x.io",
					role: "editor",
				}),
			],
		});
		// an Editor is not the Owner
		expect(
			await app(bob)("PATCH", `/api/projects/${id}/members/user/ada`, {
				role: "viewer",
			}),
		).toMatchObject({ status: 403 });
		expect(
			await call("PATCH", `/api/projects/${id}/members/user/bob`, {
				role: "viewer",
			}),
		).toMatchObject({ status: 200 });
		expect(
			(await app(bob)("GET", `/api/projects/${id}/members`)).body.find(
				(c: { actorId: string }) => c.actorId === "bob",
			),
		).toMatchObject({ role: "viewer" });
		expect(
			await call("DELETE", `/api/projects/${id}/members/user/bob`),
		).toMatchObject({ status: 200 });
		expect((await app(bob)("GET", `/api/projects/${id}`)).status).toBe(404);
		// a non-Collaborator cannot list them either
		expect((await app(cara)("GET", `/api/projects/${id}/members`)).status).toBe(
			404,
		);
	});

	it("transfers ownership to an existing Member", async () => {
		await addUser(bob);
		const call = app(ada);
		const id = (await call("POST", "/api/projects", { name: "Paper" })).body
			.id as string;
		await call("POST", `/api/projects/${id}/members`, {
			kind: "user",
			email: "bob@x.io",
			role: "editor",
		});
		expect(
			await call("POST", `/api/projects/${id}/owner`, { userId: "bob" }),
		).toMatchObject({ status: 200 });
		const collaborators = (await app(bob)("GET", `/api/projects/${id}/members`))
			.body as { actorId: string; role: string }[];
		expect(
			Object.fromEntries(collaborators.map((c) => [c.actorId, c.role])),
		).toEqual({ ada: "editor", bob: "owner" });
		// the old Owner no longer changes membership
		expect(
			(await app(ada)("DELETE", `/api/projects/${id}/members/user/bob`)).status,
		).toBe(403);
	});

	it("answers an unknown email 404 and the Member limit 422", async () => {
		await addUser(bob);
		const call = app(ada);
		const id = (await call("POST", "/api/projects", { name: "Paper" })).body
			.id as string;
		expect(
			await call("POST", `/api/projects/${id}/members`, {
				kind: "user",
				email: "nobody@x.io",
				role: "editor",
			}),
		).toEqual({
			status: 404,
			body: { errors: { email: { code: "email_not_found" } } },
		});
		await db.execute(sql`insert into limits (id, max_scheduled_tasks_per_user, min_firing_interval,
			timer_rings_per_user_message, unattended_max_steps, unattended_max_duration, max_subagent_depth,
			spending_limit, reset_time_zone, max_projects_per_user, max_collaborators_per_project)
			values (1, 10, 3600, 10, 50, 1800, 2, '{"mode":"unlimited"}', 'UTC', 20, 1)`);
		// the Owner already fills the one place
		expect(
			await call("POST", `/api/projects/${id}/members`, {
				kind: "user",
				email: "bob@x.io",
				role: "viewer",
			}),
		).toEqual({
			status: 422,
			body: { errors: { email: { code: "limit" } } },
		});
	});

	it("answers a Viewer's write 403 and a non-member's 404", async () => {
		await addUser(bob);
		const call = app(ada);
		const projectId = (await call("POST", "/api/projects", { name: "Paper" }))
			.body.id as string;
		await call("POST", `/api/projects/${projectId}/members`, {
			kind: "user",
			email: "bob@x.io",
			role: "viewer",
		});
		const issueId = (
			await call("POST", `/api/projects/${projectId}/issues`, {
				title: "Discuss",
			})
		).body.issue.id as string;
		const id = (
			await call(
				"POST",
				`/api/projects/${projectId}/issues/${issueId}/comments`,
				{ text: "first" },
			)
		).body.conversationId as string;
		// the Viewer reads the Issue's comment Conversation
		expect((await app(bob)("GET", `/api/conversations/${id}`)).status).toBe(
			200,
		);
		for (const [method, path, body] of [
			["POST", "/api/messages", { conversationId: id, text: "hi" }],
			["PATCH", `/api/conversations/${id}`, { title: "mine" }],
			["DELETE", `/api/conversations/${id}`, undefined],
			["POST", `/api/conversations/${id}/stop`, undefined],
			["POST", `/api/conversations/${id}/retry`, undefined],
			["POST", `/api/conversations/${id}/seen`, undefined],
			["DELETE", `/api/conversations/${id}/timer`, undefined],
		] as const) {
			expect(
				(await app(bob)(method, path, body)).status,
				`${method} ${path}`,
			).toBe(403);
			expect(
				(await app(cara)(method, path, body)).status,
				`${method} ${path}`,
			).toBe(404);
		}
		// uploads are a write too, on their own raw-body route
		const owner = createApp({
			config: createCapabilities(db, memoryStore().store),
			session: async () => ({ user: bob, cookies: [] }),
			auth: () => new Response(),
			conversations,
		});
		expect(
			(
				await owner.handle(
					new Request(
						`http://localhost/api/conversations/${id}/uploads?name=a.txt`,
						{ method: "POST", body: new Uint8Array([1]) },
					),
				)
			).status,
		).toBe(403);
	});

	it("starts a private Project Conversation and shows it to its User only", async () => {
		await addUser(bob);
		const projectId = (
			await app(ada)("POST", "/api/projects", { name: "Paper" })
		).body.id as string;
		await app(ada)("POST", `/api/projects/${projectId}/members`, {
			kind: "agent",
			agentId: "faux",
			role: "editor",
		});
		const started = await app(ada)(
			"POST",
			`/api/projects/${projectId}/conversations`,
			{ agentId: "faux" },
		);
		expect(started.status).toBe(200);
		const id = started.body.id as string;
		// the sidebar lists it as personal, with the Project it is about
		expect(await app(ada)("GET", "/api/conversations")).toEqual({
			status: 200,
			body: [
				expect.objectContaining({
					id,
					contextProjectName: "Paper",
				}),
			],
		});
		// the Project page lists the caller's chats
		expect(
			(
				await app(ada)("GET", `/api/projects/${projectId}/conversations`)
			).body.map((c: { id: string }) => c.id),
		).toEqual([id]);
		expect((await app(ada)("GET", `/api/conversations/${id}`)).body).toEqual(
			expect.objectContaining({
				project: {
					id: projectId,
					name: "Paper",
					role: "owner",
					state: "active",
				},
				private: true,
				contextProjectId: projectId,
			}),
		);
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
				conversationId: id,
				text: "hi",
			}),
		).toEqual({
			status: 404,
			body: { errors: { conversation: { code: "not_found" } } },
		});
		// let the Runs those messages started end before the next test truncates
		for (const conversationId of [id, personal.body.id])
			for (let i = 0; i < 200; i++) {
				const view = await conversations.get("ada", conversationId);
				if (view?.status !== "running") break;
				await new Promise((resolve) => setTimeout(resolve, 25));
			}
	});

	it("starts a private Project Conversation through its own route", async () => {
		const projectId = (
			await app(ada)("POST", "/api/projects", { name: "Paper" })
		).body.id as string;
		await app(ada)("POST", `/api/projects/${projectId}/members`, {
			kind: "agent",
			agentId: "faux",
			role: "editor",
		});
		const started = await app(ada)(
			"POST",
			`/api/projects/${projectId}/conversations`,
			{ agentId: "faux" },
		);
		expect(started.status).toBe(200);
		expect(
			(await app(ada)("GET", `/api/conversations/${started.body.id}`)).body,
		).toMatchObject({
			private: true,
			contextProjectId: projectId,
			project: { id: projectId, name: "Paper" },
		});
	});

	it("archives, unarchives and deletes a Project for its Owner only, answering 202 and hiding it at once", async () => {
		await addUser(bob);
		const call = app(ada);
		const id = (await call("POST", "/api/projects", { name: "Paper" })).body
			.id as string;
		await call("POST", `/api/projects/${id}/members`, {
			kind: "user",
			email: "bob@x.io",
			role: "editor",
		});

		expect((await app(bob)("POST", `/api/projects/${id}/archive`)).status).toBe(
			403,
		);
		expect(
			(await app(cara)("POST", `/api/projects/${id}/archive`)).status,
		).toBe(404);
		const archived = await call("POST", `/api/projects/${id}/archive`);
		expect(archived).toMatchObject({ status: 200 });
		expect((await call("GET", `/api/projects/${id}`)).body.state).toBe(
			"archived",
		);
		// Member changes are writes: an archived Project refuses them with 409
		expect(
			(
				await call("POST", `/api/projects/${id}/members`, {
					kind: "user",
					email: "cara@x.io",
					role: "viewer",
				})
			).status,
		).toBe(409);
		expect(
			(
				await call("PATCH", `/api/projects/${id}/members/user/bob`, {
					role: "viewer",
				})
			).status,
		).toBe(409);
		expect(
			(await call("DELETE", `/api/projects/${id}/members/user/bob`)).status,
		).toBe(409);
		expect(
			(await call("POST", `/api/projects/${id}/owner`, { userId: "bob" }))
				.status,
		).toBe(409);

		expect(
			(await app(bob)("POST", `/api/projects/${id}/unarchive`)).status,
		).toBe(403);
		expect((await call("POST", `/api/projects/${id}/unarchive`)).status).toBe(
			200,
		);
		// deletion is only from an archived Project
		expect((await call("DELETE", `/api/projects/${id}`)).status).toBe(409);
		await call("POST", `/api/projects/${id}/archive`);
		expect((await app(bob)("DELETE", `/api/projects/${id}`)).status).toBe(403);
		expect((await app(cara)("DELETE", `/api/projects/${id}`)).status).toBe(404);

		const deleted = await call("DELETE", `/api/projects/${id}`);
		expect(deleted).toMatchObject({
			status: 202,
			body: { id, state: "deleting" },
		});
		// the background purge has not run in this test: the row is briefly there, but in no list
		expect((await call("GET", "/api/projects")).body).toEqual([]);
		expect((await app(bob)("GET", "/api/projects")).body).toEqual([]);
	});

	it("stops a running Project Run when its Owner archives the Project", async () => {
		const call = app(ada);
		const projectId = (await call("POST", "/api/projects", { name: "Paper" }))
			.body.id as string;
		await call("POST", `/api/projects/${projectId}/members`, {
			kind: "agent",
			agentId: "faux",
			role: "editor",
		});
		const issueId = (
			await call("POST", `/api/projects/${projectId}/issues`, {
				title: "Work",
			})
		).body.issue.id as string;
		await call("POST", `/api/projects/${projectId}/issues/${issueId}/assign`, {
			agentId: "faux",
		});
		hang = true;
		begun = new Promise<void>((resolve) => {
			markBegun = resolve;
		});
		const id = (
			await call(
				"POST",
				`/api/projects/${projectId}/issues/${issueId}/comments`,
				{
					text: "hi",
					mentions: [{ actorKind: "agent", actorId: "faux" }],
				},
			)
		).body.conversationId as string;
		// the worker really has the Run, not merely a queued job
		await begun;
		expect((await call("GET", `/api/conversations/${id}`)).body.status).toBe(
			"running",
		);

		expect(
			(await call("POST", `/api/projects/${projectId}/archive`)).status,
		).toBe(200);
		await waitFor(
			() => conversations.get("ada", id),
			(view) => view?.status !== "running",
		);
	});

	it("purges an archived Project's row after DELETE", async () => {
		const call = app(ada);
		const id = (await call("POST", "/api/projects", { name: "Paper" })).body
			.id as string;
		await call("POST", `/api/projects/${id}/archive`);
		expect((await call("DELETE", `/api/projects/${id}`)).status).toBe(202);
		// the real purge worker started with serveRuns removes the rows
		await waitFor(
			() => db.select().from(project).where(eq(project.id, id)),
			(rows) => rows.length === 0,
		);
		expect(
			await db.select().from(project).where(eq(project.id, id)),
		).toHaveLength(0);
	});

	it("validates PATCH field lengths and answers an empty update with the Project", async () => {
		const call = app(ada);
		const id = (await call("POST", "/api/projects", { name: "Paper" })).body
			.id as string;

		expect(await call("PATCH", `/api/projects/${id}`, {})).toEqual({
			status: 200,
			body: expect.objectContaining({ id, name: "Paper", state: "active" }),
		});
		for (const [field, value] of [
			["name", "x".repeat(101)],
			["description", "x".repeat(501)],
			["brief", "x".repeat(20_001)],
		] as const) {
			const response = await call("PATCH", `/api/projects/${id}`, {
				[field]: value,
			});
			expect(response.status, field).toBe(422);
			expect(response.body.errors[field].code, field).toBe("invalid");
		}
	});

	it("updates the Brief through PATCH for an Owner or Editor, and refuses a Viewer, non-member or archived Project", async () => {
		await addUser(ada);
		await addUser(bob);
		await addUser(cara);
		const id = (await app(ada)("POST", "/api/projects", { name: "Paper" })).body
			.id as string;
		await app(ada)("POST", `/api/projects/${id}/members`, {
			kind: "user",
			email: "bob@x.io",
			role: "editor",
		});
		await app(ada)("POST", `/api/projects/${id}/members`, {
			kind: "user",
			email: "cara@x.io",
			role: "viewer",
		});

		expect(
			await app(bob)("PATCH", `/api/projects/${id}`, {
				brief: "Goal: reproduce.",
			}),
		).toEqual({
			status: 200,
			body: expect.objectContaining({ id, brief: "Goal: reproduce." }),
		});
		expect((await app(ada)("GET", `/api/projects/${id}`)).body.brief).toBe(
			"Goal: reproduce.",
		);

		expect(
			await app(cara)("PATCH", `/api/projects/${id}`, { brief: "Mine." }),
		).toEqual({
			status: 403,
			body: { errors: { project: { code: "forbidden" } } },
		});
		expect(
			await app({
				id: "eve",
				name: "Eve",
				email: "eve@x.io",
				admin: false,
			})("PATCH", `/api/projects/${id}`, { brief: "Mine." }),
		).toEqual({
			status: 404,
			body: { errors: { project: { code: "not_found" } } },
		});
		expect(
			await app(ada)("PATCH", `/api/projects/${id}`, {
				brief: "x".repeat(20_001),
			}),
		).toEqual({
			status: 422,
			body: {
				errors: { brief: { code: "invalid", detail: expect.any(String) } },
			},
		});

		await db.execute(
			sql`update project set state = 'archived' where id = ${id}`,
		);
		expect(
			await app(ada)("PATCH", `/api/projects/${id}`, { brief: "Too late." }),
		).toEqual({
			status: 409,
			body: { errors: { project: { code: "archived" } } },
		});
	});

	it("shows a Project's Usage to its Collaborators, by User or Model, with totals", async () => {
		await addUser(ada);
		await addUser(bob);
		const id = (await app(ada)("POST", "/api/projects", { name: "Paper" })).body
			.id as string;
		await app(ada)("POST", `/api/projects/${id}/members`, {
			kind: "user",
			email: "bob@x.io",
			role: "viewer",
		});
		const other = (await app(bob)("POST", "/api/projects", { name: "Other" }))
			.body.id as string;
		await used("ada", id, 2);
		await used("bob", id, 4);
		// neither a personal row nor another Project's reaches this Project
		await used("ada", null, 1);
		await used("bob", other, 8);
		// outside the range
		await used("ada", id, 99, "2026-02-01T00:00:00Z");

		// a Viewer reads it, grouped by the User who ran each request
		const { status, body } = await app(bob)(
			"GET",
			`/api/projects/${id}/usage?${january}`,
		);
		expect(status).toBe(200);
		expect(body.rows).toEqual([
			{
				key: "bob",
				name: "Bob",
				requests: 1,
				inputTokens: 10,
				outputTokens: 20,
				cacheReadTokens: 1,
				cacheWriteTokens: 2,
				cost: 4,
			},
			{
				key: "ada",
				name: "Ada",
				requests: 1,
				inputTokens: 10,
				outputTokens: 20,
				cacheReadTokens: 1,
				cacheWriteTokens: 2,
				cost: 2,
			},
		]);
		expect(body.totals).toEqual({
			requests: 2,
			inputTokens: 20,
			outputTokens: 40,
			cacheReadTokens: 2,
			cacheWriteTokens: 4,
			cost: 6,
		});
		// a Model drill-down is allowed
		expect(
			(
				await app(bob)(
					"GET",
					`/api/projects/${id}/usage?${january}&group=model`,
				)
			).body.rows,
		).toMatchObject([{ key: "faux/faux-1", requests: 2, cost: 6 }]);
		// a non-member reads as a missing Project; an unknown group is refused
		expect(
			await app(cara)("GET", `/api/projects/${id}/usage?${january}`),
		).toEqual({
			status: 404,
			body: { errors: { project: { code: "not_found" } } },
		});
		expect(
			(
				await app(bob)(
					"GET",
					`/api/projects/${id}/usage?${january}&group=agent`,
				)
			).status,
		).toBe(422);
	});

	it("loads and saves the two Project Limits, which the api then enforces", async () => {
		await addUser(ada);
		await addUser(bob);
		const admin = app(root);
		const saved = (await admin("GET", "/api/limits")).body.limits;
		expect(saved).toMatchObject({
			maxProjectsPerUser: 20,
			maxCollaboratorsPerProject: 20,
		});
		expect(
			await admin("PUT", "/api/limits", {
				...saved,
				maxProjectsPerUser: 1,
				maxCollaboratorsPerProject: 1,
			}),
		).toEqual({ status: 200, body: { errors: {} } });
		expect((await admin("GET", "/api/limits")).body.limits).toMatchObject({
			maxProjectsPerUser: 1,
			maxCollaboratorsPerProject: 1,
		});

		const call = app(ada);
		const id = (await call("POST", "/api/projects", { name: "One" })).body
			.id as string;
		expect(await call("POST", "/api/projects", { name: "Two" })).toEqual({
			status: 422,
			body: { errors: { name: { code: "limit" } } },
		});
		// the Owner fills the only Collaborator place
		expect(
			await call("POST", `/api/projects/${id}/members`, {
				kind: "user",
				email: "bob@x.io",
				role: "viewer",
			}),
		).toEqual({
			status: 422,
			body: { errors: { email: { code: "limit" } } },
		});
	});

	it("adds, lists, changes, removes and transfers User and Agent Members", async () => {
		await addUser(bob);
		await addAgentRow("faux", "Faux", "the test Agent");
		const call = app(ada);
		const id = (await call("POST", "/api/projects", { name: "Paper" })).body
			.id as string;

		expect(
			await call("POST", `/api/projects/${id}/members`, {
				kind: "user",
				email: "bob@x.io",
				role: "editor",
			}),
		).toMatchObject({ status: 200 });
		expect(
			await call("POST", `/api/projects/${id}/members`, {
				kind: "agent",
				agentId: "faux",
				role: "viewer",
			}),
		).toMatchObject({ status: 200 });

		// both kinds, with the Agent's Sponsor and display fields from its definition
		expect(await call("GET", `/api/projects/${id}/members`)).toEqual({
			status: 200,
			body: expect.arrayContaining([
				expect.objectContaining({
					actorKind: "user",
					actorId: "ada",
					role: "owner",
				}),
				expect.objectContaining({
					actorKind: "user",
					actorId: "bob",
					role: "editor",
					email: "bob@x.io",
				}),
				expect.objectContaining({
					actorKind: "agent",
					actorId: "faux",
					role: "viewer",
					sponsorUserId: "ada",
					name: "Faux",
					description: "the test Agent",
					email: null,
				}),
			]),
		});
		// the Project itself now names the caller's role and counts both kinds
		expect((await call("GET", `/api/projects/${id}`)).body).toMatchObject({
			myRole: "owner",
			memberCount: 3,
			userMemberCount: 2,
			agentMemberCount: 1,
		});

		expect(
			await call("PATCH", `/api/projects/${id}/members/agent/faux`, {
				role: "editor",
			}),
		).toMatchObject({ status: 200 });
		expect(
			(await call("GET", `/api/projects/${id}/members`)).body.find(
				(m: { actorId: string }) => m.actorId === "faux",
			),
		).toMatchObject({ role: "editor" });

		expect(
			await call("DELETE", `/api/projects/${id}/members/user/bob`),
		).toMatchObject({ status: 200 });
		expect(
			await call("DELETE", `/api/projects/${id}/members/agent/faux`),
		).toMatchObject({ status: 200 });
		expect(
			(await call("GET", `/api/projects/${id}/members`)).body,
		).toHaveLength(1);

		// only the Owner changes membership; a non-member reads 404
		await call("POST", `/api/projects/${id}/members`, {
			kind: "user",
			email: "bob@x.io",
			role: "editor",
		});
		expect(
			await app(bob)("POST", `/api/projects/${id}/members`, {
				kind: "user",
				email: "bob@x.io",
				role: "viewer",
			}),
		).toMatchObject({ status: 403 });
		expect((await app(cara)("GET", `/api/projects/${id}/members`)).status).toBe(
			404,
		);

		// an invalid role is refused by the request schema
		const invalid = await call(
			"PATCH",
			`/api/projects/${id}/members/user/bob`,
			{ role: "owner" },
		);
		expect(invalid.status).toBe(422);
		expect(invalid.body.errors.role.code).toBe("invalid");

		// ownership moves to a User Member; an Agent id cannot receive it
		expect(
			await call("POST", `/api/projects/${id}/owner`, { userId: "bob" }),
		).toMatchObject({ status: 200 });
		expect((await app(bob)("GET", `/api/projects/${id}`)).body.myRole).toBe(
			"owner",
		);
		await app(bob)("POST", `/api/projects/${id}/members`, {
			kind: "agent",
			agentId: "faux",
			role: "viewer",
		});
		expect(
			await app(bob)("POST", `/api/projects/${id}/owner`, {
				userId: "faux",
			}),
		).toEqual({
			status: 422,
			body: { errors: { userId: { code: "owner_must_be_user" } } },
		});
	});

	it("enforces Agent pickability, the Sponsor rule and the Sponsor's removal", async () => {
		await addUser(bob);
		const call = app(ada);
		const id = (await call("POST", "/api/projects", { name: "Paper" })).body
			.id as string;

		// an unknown Agent and one not pickable
		expect(
			await call("POST", `/api/projects/${id}/members`, {
				kind: "agent",
				agentId: "nobody",
				role: "viewer",
			}),
		).toEqual({
			status: 404,
			body: { errors: { agentId: { code: "not_found" } } },
		});
		expect(
			await call("POST", `/api/projects/${id}/members`, {
				kind: "agent",
				agentId: "hidden",
				role: "viewer",
			}),
		).toEqual({
			status: 422,
			body: { errors: { agentId: { code: "agent_not_pickable" } } },
		});

		// an unknown User
		expect(
			await call("POST", `/api/projects/${id}/members`, {
				kind: "user",
				email: "nobody@x.io",
				role: "viewer",
			}),
		).toEqual({
			status: 404,
			body: { errors: { email: { code: "email_not_found" } } },
		});

		// a Sponsor must be an Owner or Editor Member
		expect(
			await call("POST", `/api/projects/${id}/members`, {
				kind: "agent",
				agentId: "faux",
				role: "viewer",
				sponsorUserId: "bob",
			}),
		).toEqual({
			status: 422,
			body: {
				errors: { sponsorUserId: { code: "sponsor_invalid" } },
			},
		});

		// a User who still sponsors an Agent cannot be removed
		await call("POST", `/api/projects/${id}/members`, {
			kind: "user",
			email: "bob@x.io",
			role: "editor",
		});
		expect(
			await call("POST", `/api/projects/${id}/members`, {
				kind: "agent",
				agentId: "faux",
				role: "viewer",
				sponsorUserId: "bob",
			}),
		).toMatchObject({ status: 200 });
		expect(
			await call("DELETE", `/api/projects/${id}/members/user/bob`),
		).toEqual({
			status: 409,
			body: { errors: { actorId: { code: "sponsor_has_agents" } } },
		});
	});

	it("posts and lists Project Updates through the api, recording Activity", async () => {
		await addUser(ada);
		const call = app(ada);
		const id = (await call("POST", "/api/projects", { name: "Paper" })).body
			.id as string;

		const created = await call("POST", `/api/projects/${id}/updates`, {
			health: "on_track",
			body: "**Shipped** the first draft.",
		});
		expect(created).toEqual({
			status: 200,
			body: expect.objectContaining({
				projectId: id,
				authorUserId: "ada",
				health: "on_track",
				body: "**Shipped** the first draft.",
			}),
		});
		expect(await call("GET", `/api/projects/${id}/updates`)).toEqual({
			status: 200,
			body: { updates: [created.body] },
		});
		const activity = await call("GET", `/api/projects/${id}/activity`);
		expect(activity).toEqual({
			status: 200,
			body: expect.objectContaining({
				events: [
					expect.objectContaining({
						actorKind: "user",
						actorId: "ada",
						kind: "project_update_posted",
						subjectKind: "project_update",
						subjectId: created.body.id,
					}),
				],
			}),
		});
	});

	it("validates Project Updates and refuses Viewers, non-members and archived Projects", async () => {
		await addUser(ada);
		await addUser(bob);
		await addUser(cara);
		const owner = app(ada);
		const id = (await owner("POST", "/api/projects", { name: "Paper" })).body
			.id as string;
		await owner("POST", `/api/projects/${id}/members`, {
			kind: "user",
			email: "bob@x.io",
			role: "editor",
		});
		await owner("POST", `/api/projects/${id}/members`, {
			kind: "user",
			email: "cara@x.io",
			role: "viewer",
		});

		for (const [body, field] of [
			[{ health: "great", body: "Fine." }, "health"],
			[{ health: "on_track", body: "   " }, "body"],
			[{ health: "on_track", body: "x".repeat(20_001) }, "body"],
		] as const) {
			const response = await owner("POST", `/api/projects/${id}/updates`, body);
			expect(response.status, field).toBe(422);
			expect(response.body.errors[field].code, field).toBe("invalid");
		}

		expect(
			await app(bob)("POST", `/api/projects/${id}/updates`, {
				health: "at_risk",
				body: "Editor post.",
			}),
		).toEqual({
			status: 200,
			body: expect.objectContaining({
				authorUserId: "bob",
				health: "at_risk",
				body: "Editor post.",
			}),
		});
		expect(
			await app(cara)("POST", `/api/projects/${id}/updates`, {
				health: "on_track",
				body: "Viewer post.",
			}),
		).toEqual({
			status: 403,
			body: { errors: { project: { code: "forbidden" } } },
		});
		expect(
			await app({
				id: "eve",
				name: "Eve",
				email: "eve@x.io",
				admin: false,
			})("GET", `/api/projects/${id}/updates`),
		).toEqual({
			status: 404,
			body: { errors: { project: { code: "not_found" } } },
		});
		expect((await app(cara)("GET", `/api/projects/${id}/updates`)).status).toBe(
			200,
		);

		await db.execute(
			sql`update project set state = 'archived' where id = ${id}`,
		);
		expect(
			await owner("POST", `/api/projects/${id}/updates`, {
				health: "off_track",
				body: "Too late.",
			}),
		).toEqual({
			status: 409,
			body: { errors: { project: { code: "archived" } } },
		});
		expect((await app(cara)("GET", `/api/projects/${id}/updates`)).status).toBe(
			200,
		);
	});

	it("edits Project Updates only as their creator, and deletes them as their creator or the Project Owner, recording Activity", async () => {
		await addUser(ada);
		await addUser(bob);
		await addUser(cara);
		const owner = app(ada);
		const editor = app(bob);
		const viewer = app(cara);
		const id = (await owner("POST", "/api/projects", { name: "Paper" })).body
			.id as string;
		await owner("POST", `/api/projects/${id}/members`, {
			kind: "user",
			email: "bob@x.io",
			role: "editor",
		});
		await owner("POST", `/api/projects/${id}/members`, {
			kind: "user",
			email: "cara@x.io",
			role: "viewer",
		});
		const created = await editor("POST", `/api/projects/${id}/updates`, {
			health: "on_track",
			body: "First",
		});
		const updateId = created.body.id as string;
		const patched = await editor(
			"PATCH",
			`/api/projects/${id}/updates/${updateId}`,
			{ health: "at_risk", body: "Second" },
		);
		expect(patched).toEqual({
			status: 200,
			body: expect.objectContaining({
				id: updateId,
				authorUserId: "bob",
				health: "at_risk",
				body: "Second",
				createdAt: created.body.createdAt,
				updatedAt: expect.any(String),
			}),
		});
		expect(patched.body.updatedAt).not.toEqual(created.body.updatedAt);
		const badHealth = await editor(
			"PATCH",
			`/api/projects/${id}/updates/${updateId}`,
			{ health: "great", body: "Fine." },
		);
		expect(badHealth.status).toBe(422);
		expect(badHealth.body.errors.health.code).toBe("invalid");
		const blankBody = await editor(
			"PATCH",
			`/api/projects/${id}/updates/${updateId}`,
			{ body: "   " },
		);
		expect(blankBody.status).toBe(422);
		expect(blankBody.body.errors.body.code).toBe("invalid");
		expect(
			await owner("PATCH", `/api/projects/${id}/updates/${updateId}`, {
				body: "Nope.",
			}),
		).toEqual({
			status: 403,
			body: { errors: { updateId: { code: "forbidden" } } },
		});
		expect(
			await viewer("PATCH", `/api/projects/${id}/updates/${updateId}`, {
				body: "Nope.",
			}),
		).toEqual({
			status: 403,
			body: { errors: { project: { code: "forbidden" } } },
		});
		expect(
			await app({
				id: "eve",
				name: "Eve",
				email: "eve@x.io",
				admin: false,
			})("PATCH", `/api/projects/${id}/updates/${updateId}`, {
				body: "Nope.",
			}),
		).toEqual({
			status: 404,
			body: { errors: { project: { code: "not_found" } } },
		});
		const dan: User = {
			id: "dan",
			name: "Dan",
			email: "dan@x.io",
			admin: false,
		};
		await addUser(dan);
		await owner("POST", `/api/projects/${id}/members`, {
			kind: "user",
			email: "dan@x.io",
			role: "editor",
		});
		expect(
			await app(dan)("DELETE", `/api/projects/${id}/updates/${updateId}`),
		).toEqual({
			status: 403,
			body: { errors: { updateId: { code: "forbidden" } } },
		});
		expect(
			await viewer("DELETE", `/api/projects/${id}/updates/${updateId}`),
		).toEqual({
			status: 403,
			body: { errors: { project: { code: "forbidden" } } },
		});
		// the Project Owner may delete another User's Update
		expect(
			await owner("DELETE", `/api/projects/${id}/updates/${updateId}`),
		).toMatchObject({ status: 200 });
		expect(await editor("GET", `/api/projects/${id}/updates`)).toEqual({
			status: 200,
			body: { updates: [] },
		});
		expect(await owner("GET", `/api/projects/${id}/activity`)).toEqual({
			status: 200,
			body: expect.objectContaining({
				events: expect.arrayContaining([
					expect.objectContaining({
						kind: "project_update_edited",
						subjectId: updateId,
					}),
					expect.objectContaining({
						kind: "project_update_deleted",
						subjectId: updateId,
						actorId: "ada",
					}),
				]),
			}),
		});
		// its creator may still delete their own Update
		const own = await editor("POST", `/api/projects/${id}/updates`, {
			health: "on_track",
			body: "Own.",
		});
		expect(
			await editor("DELETE", `/api/projects/${id}/updates/${own.body.id}`),
		).toMatchObject({ status: 200 });

		const kept = await editor("POST", `/api/projects/${id}/updates`, {
			health: "on_track",
			body: "Kept.",
		});
		await db.execute(
			sql`update project set state = 'archived' where id = ${id}`,
		);
		expect(
			await editor("PATCH", `/api/projects/${id}/updates/${kept.body.id}`, {
				body: "Late.",
			}),
		).toEqual({
			status: 409,
			body: { errors: { project: { code: "archived" } } },
		});
		expect(
			await editor("DELETE", `/api/projects/${id}/updates/${kept.body.id}`),
		).toEqual({
			status: 409,
			body: { errors: { project: { code: "archived" } } },
		});
	});

	it("paginates Project Updates and exposes exact Issue stats", async () => {
		await addUser(ada);
		const call = app(ada);
		const id = (await call("POST", "/api/projects", { name: "Paper" })).body
			.id as string;

		for (const body of ["First", "Second", "Third"]) {
			expect(
				(
					await call("POST", `/api/projects/${id}/updates`, {
						health: "on_track",
						body,
					})
				).status,
			).toBe(200);
			await new Promise((resolve) => setTimeout(resolve, 5));
		}
		const page1 = await call("GET", `/api/projects/${id}/updates?limit=2`);
		expect(page1.status).toBe(200);
		expect(
			page1.body.updates.map((update: { body: string }) => update.body),
		).toEqual(["Third", "Second"]);
		expect(page1.body.next).toEqual(expect.any(String));
		const page2 = await call(
			"GET",
			`/api/projects/${id}/updates?limit=2&cursor=${encodeURIComponent(page1.body.next)}`,
		);
		expect(page2.status).toBe(200);
		expect(
			page2.body.updates.map((update: { body: string }) => update.body),
		).toEqual(["First"]);
		expect(page2.body.next).toBeUndefined();

		const statuses = (await call("GET", `/api/projects/${id}/statuses`))
			.body as { id: string; type: string }[];
		const statusOf = (type: string) =>
			statuses.find((status) => status.type === type)?.id;
		const canceled = (
			await call("POST", `/api/projects/${id}/statuses`, {
				name: "Canceled",
				type: "canceled",
			})
		).body as { id: string };
		for (const [title, statusId] of [
			["Todo one", undefined],
			["Todo two", undefined],
			["Active", statusOf("active")],
			["Done", statusOf("done")],
			["Canceled", canceled.id],
		] as const) {
			expect(
				(
					await call("POST", `/api/projects/${id}/issues`, {
						title,
						...(statusId ? { statusId } : {}),
					})
				).status,
			).toBe(200);
		}
		expect(await call("GET", `/api/projects/${id}/stats`)).toEqual({
			status: 200,
			body: {
				issues: { total: 5, todo: 2, active: 1, done: 1, canceled: 1 },
			},
		});
		expect(
			await app({
				id: "eve",
				name: "Eve",
				email: "eve@x.io",
				admin: false,
			})("GET", `/api/projects/${id}/stats`),
		).toEqual({
			status: 404,
			body: { errors: { project: { code: "not_found" } } },
		});
	});

	it("keeps Agent instructions and preview details out of the global agent options", async () => {
		const definition = {
			...agent("faux"),
			instructions: "Private instructions.",
			skills: ["pdf"],
			tools: ["search"],
		};
		await withSnapshot({ agents: [definition] }, async () => {
			const { status, body } = await app(ada)("GET", "/api/agent-options");
			expect(status).toBe(200);
			expect(body).toEqual([
				expect.objectContaining({
					id: "faux",
					name: "faux",
					description: "test Agent",
					skills: [],
					tools: ["search"],
				}),
			]);
			for (const field of ["instructions", "allowedSkills", "mcpServers"])
				expect(body[0]).not.toHaveProperty(field);
		});
	});

	it("serves the Agent Definition preview only to Project Members, even while no Model is enabled", async () => {
		const call = app(ada);
		const id = (await call("POST", "/api/projects", { name: "Paper" })).body
			.id as string;
		await call("POST", `/api/projects/${id}/members`, {
			kind: "agent",
			agentId: "faux",
			role: "editor",
		});
		const path = `/api/projects/${id}/agents/faux/config`;
		const definition = {
			...agent("faux"),
			instructions: "You are Faux.",
			skills: ["pdf", "doc"],
			tools: undefined,
		};
		await withSnapshot(
			{
				agents: [definition],
				models: [],
				skills: {
					pdf: {
						versionId: 1,
						description: "PDFs",
						disableModelInvocation: false,
					},
					doc: {
						versionId: 2,
						description: "Docs",
						disableModelInvocation: false,
					},
				},
				sandboxProvider: {
					url: "http://o",
					token: "t",
					cpu: 2,
					memory: 2 ** 31,
				},
				tools: { search: {} },
				mcpServers: { github: { name: "GitHub" } },
				allMcpServers: { github: { name: "GitHub" } },
			},
			async () => {
				// no Model: the global options are empty and offer no Definition preview
				expect(await app(ada)("GET", "/api/agent-options")).toEqual({
					status: 200,
					body: [],
				});
				// a non-Member cannot read the preview through the Project route
				expect(
					await app({
						id: "eve",
						name: "Eve",
						email: "eve@x.io",
						admin: false,
					})("GET", path),
				).toEqual({
					status: 404,
					body: { errors: { project: { code: "not_found" } } },
				});
				// a Project Member gets the preview, including the Definition's instructions and allowed Skills
				expect(await app(ada)("GET", path)).toEqual({
					status: 200,
					body: expect.objectContaining({
						projectId: id,
						agentId: "faux",
						definition: {
							instructions: "You are Faux.",
							allowedSkills: ["pdf", "doc"],
							skills: [
								{ name: "pdf", description: "PDFs" },
								{ name: "doc", description: "Docs" },
							],
							tools: ["search", "GitHub"],
							mcpServers: ["GitHub"],
						},
					}),
				});
			},
		);
	});

	it("reads and saves an Agent Member's config through the api and records Activity", async () => {
		const call = app(ada);
		const id = (await call("POST", "/api/projects", { name: "Paper" })).body
			.id as string;
		await call("POST", `/api/projects/${id}/members`, {
			kind: "agent",
			agentId: "faux",
			role: "editor",
		});
		await addAgentRow("faux", "Faux", "test Agent", ["pdf", "doc"]);
		const definition = {
			instructions: "",
			allowedSkills: [],
			skills: [],
			tools: [],
			mcpServers: [],
		};

		expect(await call("GET", `/api/projects/${id}/agents/faux/config`)).toEqual(
			{
				status: 200,
				body: {
					projectId: id,
					agentId: "faux",
					guidance: "",
					runMode: "ask_sensitive",
					allowedSkillIds: null,
					configured: false,
					updatedByUserId: null,
					updatedAt: null,
					definition,
				},
			},
		);
		const saved = await call("PUT", `/api/projects/${id}/agents/faux/config`, {
			guidance: "Cite primary sources.",
			runMode: "plan_first",
			allowedSkillIds: ["pdf"],
		});
		expect(saved).toEqual({
			status: 200,
			body: {
				projectId: id,
				agentId: "faux",
				guidance: "Cite primary sources.",
				runMode: "plan_first",
				allowedSkillIds: ["pdf"],
				configured: true,
				updatedByUserId: "ada",
				updatedAt: expect.any(String),
			},
		});
		expect(await call("GET", `/api/projects/${id}/agents/faux/config`)).toEqual(
			{ status: 200, body: { ...saved.body, definition } },
		);
		expect(await call("GET", `/api/projects/${id}/activity`)).toEqual({
			status: 200,
			body: expect.objectContaining({
				events: expect.arrayContaining([
					expect.objectContaining({
						actorKind: "user",
						actorId: "ada",
						kind: "agent_config_changed",
						subjectKind: "member",
						subjectId: "faux",
						payload: {
							agentId: "faux",
							changed: ["guidance", "runMode", "allowedSkillIds"],
						},
					}),
				]),
			}),
		});
	});

	it("enforces config permissions, archival, Agent Member target and input validation", async () => {
		await addUser(bob);
		await addUser(cara);
		const call = app(ada);
		const id = (await call("POST", "/api/projects", { name: "Paper" })).body
			.id as string;
		await addAgentRow("faux", "Faux", "test Agent", ["pdf", "doc"]);
		await call("POST", `/api/projects/${id}/members`, {
			kind: "agent",
			agentId: "faux",
			role: "editor",
		});
		await call("POST", `/api/projects/${id}/members`, {
			kind: "user",
			email: "bob@x.io",
			role: "viewer",
		});
		await call("POST", `/api/projects/${id}/members`, {
			kind: "user",
			email: "cara@x.io",
			role: "editor",
		});
		const path = `/api/projects/${id}/agents/faux/config`;

		expect((await app(bob)("GET", path)).status).toBe(200);
		expect(
			await app(cara)("PUT", path, { guidance: "Editor guidance." }),
		).toMatchObject({ status: 200, body: { guidance: "Editor guidance." } });
		expect(await app(bob)("PUT", path, { guidance: "Nope." })).toEqual({
			status: 403,
			body: { errors: { project: { code: "forbidden" } } },
		});
		expect(
			await app({
				id: "eve",
				name: "Eve",
				email: "eve@x.io",
				admin: false,
			})("GET", path),
		).toEqual({
			status: 404,
			body: { errors: { project: { code: "not_found" } } },
		});
		expect(await call("GET", `/api/projects/${id}/agents/ada/config`)).toEqual({
			status: 404,
			body: { errors: { agentId: { code: "not_found" } } },
		});
		expect(
			await call(
				"GET",
				`/api/projects/${crypto.randomUUID()}/agents/faux/config`,
			),
		).toEqual({
			status: 404,
			body: { errors: { project: { code: "not_found" } } },
		});

		expect(await call("PUT", path, { runMode: "always" })).toEqual({
			status: 422,
			body: {
				errors: { runMode: { code: "invalid", detail: expect.any(String) } },
			},
		});
		expect(await call("PUT", path, { guidance: "x".repeat(20_001) })).toEqual({
			status: 422,
			body: {
				errors: { guidance: { code: "invalid", detail: expect.any(String) } },
			},
		});
		expect(await call("PUT", path, { allowedSkillIds: ["nope"] })).toEqual({
			status: 422,
			body: { errors: { allowedSkillIds: { code: "invalid_skills" } } },
		});
		expect(await call("PUT", path, { allowedSkillIds: "pdf" })).toEqual({
			status: 422,
			body: {
				errors: {
					allowedSkillIds: { code: "invalid", detail: expect.any(String) },
				},
			},
		});
		expect(await call("PUT", path, { allowedSkillIds: null })).toEqual({
			status: 200,
			body: expect.objectContaining({ allowedSkillIds: null }),
		});

		await call("POST", `/api/projects/${id}/archive`);
		expect((await app(bob)("GET", path)).status).toBe(200);
		expect(await call("PUT", path, { guidance: "Too late." })).toEqual({
			status: 409,
			body: { errors: { project: { code: "archived" } } },
		});
	});

	it("creates and lists Project views through the api", async () => {
		await addUser(ada);
		const call = app(ada);
		const id = (await call("POST", "/api/projects", { name: "Paper" })).body
			.id as string;
		const config = {
			view: "list",
			group: "priority",
			order: "created",
			typeId: null,
			statusId: null,
			statusTypes: ["todo", "active"],
			priority: "high",
			person: "me",
			q: "crash",
			display: ["status", "updated"],
		};

		const created = await call("POST", `/api/projects/${id}/views`, {
			name: "Crash list",
			scope: "shared",
			config,
		});
		expect(created).toEqual({
			status: 200,
			body: expect.objectContaining({
				projectId: id,
				name: "Crash list",
				scope: "shared",
				ownerUserId: null,
				config,
				position: 0,
				isDefault: false,
				createdByUserId: "ada",
			}),
		});
		expect(await call("GET", `/api/projects/${id}/views`)).toEqual({
			status: 200,
			body: [created.body],
		});
	});

	it("enforces view permissions and maps view validation and archive errors", async () => {
		await addUser(ada);
		await addUser(bob);
		await addUser(cara);
		const owner = app(ada);
		const editor = app(bob);
		const viewer = app(cara);
		const id = (await owner("POST", "/api/projects", { name: "Paper" })).body
			.id as string;
		await owner("POST", `/api/projects/${id}/members`, {
			kind: "user",
			email: "bob@x.io",
			role: "editor",
		});
		await owner("POST", `/api/projects/${id}/members`, {
			kind: "user",
			email: "cara@x.io",
			role: "viewer",
		});
		const config = {
			view: "board",
			group: "status",
			order: "updated",
			typeId: null,
			statusId: null,
			priority: null,
			person: "all",
			q: "",
			display: ["status", "priority", "participants", "links", "updated"],
		};
		const shared = await owner("POST", `/api/projects/${id}/views`, {
			name: "Shared",
			scope: "shared",
			config,
		});
		expect(shared.status).toBe(200);

		expect(
			await editor("PATCH", `/api/projects/${id}/views/${shared.body.id}`, {
				name: "Edited",
				position: 2,
				config: { ...config, view: "list", statusTypes: ["done"] },
			}),
		).toEqual({
			status: 200,
			body: expect.objectContaining({
				name: "Edited",
				position: 2,
				config: expect.objectContaining({
					view: "list",
					statusTypes: ["done"],
				}),
			}),
		});
		expect(
			await viewer("PATCH", `/api/projects/${id}/views/${shared.body.id}`, {
				name: "Nope",
			}),
		).toEqual({
			status: 403,
			body: { errors: { project: { code: "forbidden" } } },
		});
		expect(
			await viewer("DELETE", `/api/projects/${id}/views/${shared.body.id}`),
		).toEqual({
			status: 403,
			body: { errors: { project: { code: "forbidden" } } },
		});
		expect(
			await viewer("POST", `/api/projects/${id}/views`, {
				name: "Nope",
				scope: "shared",
				config,
			}),
		).toEqual({
			status: 403,
			body: { errors: { project: { code: "forbidden" } } },
		});

		const viewerView = await viewer("POST", `/api/projects/${id}/views`, {
			name: "Viewer mine",
			scope: "personal",
			config,
		});
		expect(viewerView).toEqual({
			status: 200,
			body: expect.objectContaining({
				name: "Viewer mine",
				scope: "personal",
				ownerUserId: "cara",
			}),
		});
		expect(
			await viewer("PATCH", `/api/projects/${id}/views/${viewerView.body.id}`, {
				name: "Viewer renamed",
				isDefault: true,
			}),
		).toEqual({
			status: 200,
			body: expect.objectContaining({
				name: "Viewer renamed",
				isDefault: true,
			}),
		});
		expect(
			await owner("PATCH", `/api/projects/${id}/views/${viewerView.body.id}`, {
				name: "Taken",
			}),
		).toEqual({
			status: 404,
			body: { errors: { viewId: { code: "not_found" } } },
		});
		expect(
			(
				await viewer(
					"DELETE",
					`/api/projects/${id}/views/${viewerView.body.id}`,
				)
			).status,
		).toBe(200);

		expect(
			await owner("POST", `/api/projects/${id}/views`, {
				name: "Bad",
				scope: "team",
				config,
			}),
		).toEqual({
			status: 422,
			body: {
				errors: { scope: { code: "invalid", detail: expect.any(String) } },
			},
		});
		expect(
			await owner("POST", `/api/projects/${id}/views`, {
				name: "   ",
				scope: "shared",
				config,
			}),
		).toEqual({
			status: 422,
			body: { errors: { name: { code: "required" } } },
		});
		expect(
			await owner("POST", `/api/projects/${id}/views`, {
				name: "Bad",
				scope: "shared",
				config: { ...config, extra: true },
			}),
		).toEqual({
			status: 422,
			body: { errors: { config: { code: "invalid_config" } } },
		});
		const other = (await owner("POST", "/api/projects", { name: "Other" })).body
			.id as string;
		const otherType = (
			await owner("POST", `/api/projects/${other}/issue-types`, {
				name: "Other type",
			})
		).body.id as string;
		const otherStatus = (
			await owner("POST", `/api/projects/${other}/statuses`, {
				name: "Other status",
				type: "active",
			})
		).body.id as string;
		for (const bad of [
			{ ...config, typeId: otherType },
			{ ...config, statusId: otherStatus },
		]) {
			expect(
				await owner("POST", `/api/projects/${id}/views`, {
					name: "Bad",
					scope: "shared",
					config: bad,
				}),
			).toEqual({
				status: 422,
				body: { errors: { config: { code: "invalid_reference" } } },
			});
		}

		const eve = app({
			id: "eve",
			name: "Eve",
			email: "eve@x.io",
			admin: false,
		});
		expect(await eve("GET", `/api/projects/${id}/views`)).toEqual({
			status: 404,
			body: { errors: { project: { code: "not_found" } } },
		});
		expect(
			await eve("POST", `/api/projects/${id}/views`, {
				name: "Eve",
				scope: "personal",
				config,
			}),
		).toEqual({
			status: 404,
			body: { errors: { project: { code: "not_found" } } },
		});

		await owner("POST", `/api/projects/${id}/archive`);
		expect((await viewer("GET", `/api/projects/${id}/views`)).status).toBe(200);
		expect(
			await owner("PATCH", `/api/projects/${id}/views/${shared.body.id}`, {
				name: "Too late",
			}),
		).toEqual({
			status: 409,
			body: { errors: { project: { code: "archived" } } },
		});
		expect(
			await owner("DELETE", `/api/projects/${id}/views/${shared.body.id}`),
		).toEqual({
			status: 409,
			body: { errors: { project: { code: "archived" } } },
		});
		expect(
			await owner("POST", `/api/projects/${id}/views`, {
				name: "Too late",
				scope: "shared",
				config,
			}),
		).toEqual({
			status: 409,
			body: { errors: { project: { code: "archived" } } },
		});
	});
});
