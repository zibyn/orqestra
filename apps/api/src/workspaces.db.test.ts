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
import {
	agent as agentTable,
	skill,
	skillVersion,
	usage,
	workspace,
} from "@orqestra/db/schema";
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
	toolPolicy: { builtin: [], mcp: [], skills: [], personal: false },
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
	skillIds: string[] = [],
) =>
	db.execute(sql`insert into agent (id, definition)
		values (${id}, ${JSON.stringify({
			name,
			description,
			instructions: "",
			pickable: true,
			default: false,
			toolPolicy: {
				builtin: "all",
				mcp: "all",
				skills: skillIds,
				personal: false,
			},
		})}::jsonb)`);

/** An Agent Definition stored as the console writes it. */
const setAgentDefinition = (id: string, definition: Record<string, unknown>) =>
	db
		.insert(agentTable)
		.values({ id, definition })
		.onConflictDoUpdate({ target: agentTable.id, set: { definition } });

/** A platform Skill with one current version. */
async function addPlatformSkill(
	id: string,
	name: string,
	description: string,
	enabled = true,
) {
	await db.insert(skill).values({ id, name, enabled });
	const [version] = await db
		.insert(skillVersion)
		.values({
			skillId: id,
			number: 1,
			description,
			disableModelInvocation: false,
		})
		.returning({ id: skillVersion.id });
	await db
		.update(skill)
		.set({ currentVersionId: version.id })
		.where(eq(skill.id, id));
}

/** A Usage row: one request, ten input and twenty output tokens, at a cost. */
const used = (
	userId: string,
	workspaceId: string | null,
	cost: number,
	at = "2026-01-05T00:00:00Z",
) =>
	db.insert(usage).values({
		userId,
		workspaceId,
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

/** A JSON body, or the raw text when the API answered with something else. */
function parseBody(text: string) {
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
		return {
			status: response.status,
			body: text ? parseBody(text) : undefined,
		};
	};
}

describe.skipIf(!url)("Workspaces through the api", () => {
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
			'truncate workspace, conversation, usage, limits, agent, skill, "user" cascade',
		);
		await seedGeneralAgent(db);
	});
	afterAll(() => stopWorker?.());

	it("creates, lists and opens a Workspace for its Owner only", async () => {
		const call = app(ada);
		const created = await call("POST", "/api/workspaces", { name: "Paper" });
		expect(created.status).toBe(200);
		const id = created.body.id as string;
		expect(await call("GET", "/api/workspaces")).toEqual({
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
		const listed = (await call("GET", "/api/workspaces")).body[0];
		expect(listed).not.toHaveProperty("latestUpdateHealth");
		expect(listed).not.toHaveProperty("latestUpdateAt");
		expect(await call("GET", `/api/workspaces/${id}`)).toEqual({
			status: 200,
			body: expect.objectContaining({
				id,
				name: "Paper",
				role: "owner",
			}),
		});
		expect((await app(bob)("GET", "/api/workspaces")).body).toEqual([]);
		expect((await app(bob)("GET", `/api/workspaces/${id}`)).status).toBe(404);
	});

	it("answers every removed Workspace Update and saved View route as not found", async () => {
		await addUser(ada);
		const call = app(ada);
		const id = (await call("POST", "/api/workspaces", { name: "Paper" })).body
			.id as string;
		const updateId = crypto.randomUUID();
		const viewId = crypto.randomUUID();
		for (const [method, path, body] of [
			["GET", `/api/workspaces/${id}/updates`],
			[
				"POST",
				`/api/workspaces/${id}/updates`,
				{ health: "on_track", body: "Update." },
			],
			["PATCH", `/api/workspaces/${id}/updates/${updateId}`, { body: "Edit." }],
			["DELETE", `/api/workspaces/${id}/updates/${updateId}`],
			["GET", `/api/workspaces/${id}/views`],
			[
				"POST",
				`/api/workspaces/${id}/views`,
				{ name: "Mine", scope: "shared", config: {} },
			],
			["PATCH", `/api/workspaces/${id}/views/${viewId}`, { name: "Edit" }],
			["DELETE", `/api/workspaces/${id}/views/${viewId}`],
		] as const) {
			const response = await call(method, path, body);
			expect([method, path, response.status]).toEqual([method, path, 404]);
		}
		expect(
			(
				await call(
					"GET",
					`/api/workspaces/${id}/activity?subjectKind=workspace_update`,
				)
			).status,
		).toBe(422);
		expect((await call("GET", `/api/workspaces/${id}/activity`)).status).toBe(
			200,
		);
		expect((await call("GET", `/api/workspaces/${id}/stats`)).status).toBe(200);
	});

	it("creates a Workspace with no seeded Issue Types and no Issue Type or Field routes", async () => {
		const call = app(ada);
		const zh = await call("POST", "/api/workspaces", {
			name: "文章",
			locale: "zh",
		});
		expect(zh.status).toBe(200);
		expect(
			(await call("GET", `/api/workspaces/${zh.body.id}/issue-types`)).status,
		).toBe(404);
		expect(
			(await call("GET", `/api/workspaces/${zh.body.id}/fields`)).status,
		).toBe(404);

		const invalid = await call("POST", "/api/workspaces", {
			name: "Bad",
			locale: "fr",
		});
		// locale no longer exists; the unknown field is ignored as any unknown input is
		expect(invalid.status).toBe(200);
	});

	it("adds a User by exact email, lists the Members, changes and removes them", async () => {
		await addUser(bob);
		const call = app(ada);
		const id = (await call("POST", "/api/workspaces", { name: "Paper" })).body
			.id as string;
		expect(
			await call("POST", `/api/workspaces/${id}/members`, {
				kind: "user",
				email: "BOB@X.IO",
				role: "editor",
			}),
		).toMatchObject({ status: 200 });
		expect(await app(bob)("GET", `/api/workspaces/${id}/members`)).toEqual({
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
			await app(bob)("PATCH", `/api/workspaces/${id}/members/user/ada`, {
				role: "viewer",
			}),
		).toMatchObject({ status: 403 });
		expect(
			await call("PATCH", `/api/workspaces/${id}/members/user/bob`, {
				role: "viewer",
			}),
		).toMatchObject({ status: 200 });
		expect(
			(await app(bob)("GET", `/api/workspaces/${id}/members`)).body.find(
				(c: { actorId: string }) => c.actorId === "bob",
			),
		).toMatchObject({ role: "viewer" });
		expect(
			await call("DELETE", `/api/workspaces/${id}/members/user/bob`),
		).toMatchObject({ status: 200 });
		expect((await app(bob)("GET", `/api/workspaces/${id}`)).status).toBe(404);
		// a non-Collaborator cannot list them either
		expect(
			(await app(cara)("GET", `/api/workspaces/${id}/members`)).status,
		).toBe(404);
	});

	it("transfers ownership to an existing Member", async () => {
		await addUser(bob);
		const call = app(ada);
		const id = (await call("POST", "/api/workspaces", { name: "Paper" })).body
			.id as string;
		await call("POST", `/api/workspaces/${id}/members`, {
			kind: "user",
			email: "bob@x.io",
			role: "editor",
		});
		expect(
			await call("POST", `/api/workspaces/${id}/owner`, { userId: "bob" }),
		).toMatchObject({ status: 200 });
		const collaborators = (
			await app(bob)("GET", `/api/workspaces/${id}/members`)
		).body as { actorId: string; role: string }[];
		expect(
			Object.fromEntries(collaborators.map((c) => [c.actorId, c.role])),
		).toEqual({ ada: "editor", bob: "owner" });
		// the old Owner no longer changes membership
		expect(
			(await app(ada)("DELETE", `/api/workspaces/${id}/members/user/bob`))
				.status,
		).toBe(403);
	});

	it("answers an unknown email 404 and the Member limit 422", async () => {
		await addUser(bob);
		const call = app(ada);
		const id = (await call("POST", "/api/workspaces", { name: "Paper" })).body
			.id as string;
		expect(
			await call("POST", `/api/workspaces/${id}/members`, {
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
			spending_limit, reset_time_zone, max_workspaces_per_user, max_collaborators_per_workspace)
			values (1, 10, 3600, 10, 50, 1800, 2, '{"mode":"unlimited"}', 'UTC', 20, 1)`);
		// the Owner already fills the one place
		expect(
			await call("POST", `/api/workspaces/${id}/members`, {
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
		const workspaceId = (
			await call("POST", "/api/workspaces", { name: "Paper" })
		).body.id as string;
		await call("POST", `/api/workspaces/${workspaceId}/members`, {
			kind: "user",
			email: "bob@x.io",
			role: "viewer",
		});
		const issueId = (
			await call("POST", `/api/workspaces/${workspaceId}/issues`, {
				title: "Discuss",
			})
		).body.issue.id as string;
		const id = (
			await call(
				"POST",
				`/api/workspaces/${workspaceId}/issues/${issueId}/comments`,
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

	it("archives, unarchives and deletes a Workspace for its Owner only, answering 202 and hiding it at once", async () => {
		await addUser(bob);
		const call = app(ada);
		const id = (await call("POST", "/api/workspaces", { name: "Paper" })).body
			.id as string;
		await call("POST", `/api/workspaces/${id}/members`, {
			kind: "user",
			email: "bob@x.io",
			role: "editor",
		});

		expect(
			(await app(bob)("POST", `/api/workspaces/${id}/archive`)).status,
		).toBe(403);
		expect(
			(await app(cara)("POST", `/api/workspaces/${id}/archive`)).status,
		).toBe(404);
		const archived = await call("POST", `/api/workspaces/${id}/archive`);
		expect(archived).toMatchObject({ status: 200 });
		expect((await call("GET", `/api/workspaces/${id}`)).body.state).toBe(
			"archived",
		);
		// Member changes are writes: an archived Workspace refuses them with 409
		expect(
			(
				await call("POST", `/api/workspaces/${id}/members`, {
					kind: "user",
					email: "cara@x.io",
					role: "viewer",
				})
			).status,
		).toBe(409);
		expect(
			(
				await call("PATCH", `/api/workspaces/${id}/members/user/bob`, {
					role: "viewer",
				})
			).status,
		).toBe(409);
		expect(
			(await call("DELETE", `/api/workspaces/${id}/members/user/bob`)).status,
		).toBe(409);
		expect(
			(await call("POST", `/api/workspaces/${id}/owner`, { userId: "bob" }))
				.status,
		).toBe(409);

		expect(
			(await app(bob)("POST", `/api/workspaces/${id}/unarchive`)).status,
		).toBe(403);
		expect((await call("POST", `/api/workspaces/${id}/unarchive`)).status).toBe(
			200,
		);
		// deletion is only from an archived Workspace
		expect((await call("DELETE", `/api/workspaces/${id}`)).status).toBe(409);
		await call("POST", `/api/workspaces/${id}/archive`);
		expect((await app(bob)("DELETE", `/api/workspaces/${id}`)).status).toBe(
			403,
		);
		expect((await app(cara)("DELETE", `/api/workspaces/${id}`)).status).toBe(
			404,
		);

		const deleted = await call("DELETE", `/api/workspaces/${id}`);
		expect(deleted).toMatchObject({
			status: 202,
			body: { id, state: "deleting" },
		});
		// the background purge has not run in this test: the row is briefly there, but in no list
		expect((await call("GET", "/api/workspaces")).body).toEqual([]);
		expect((await app(bob)("GET", "/api/workspaces")).body).toEqual([]);
	});

	it("stops a running Workspace Run when its Owner archives the Workspace", async () => {
		const call = app(ada);
		const workspaceId = (
			await call("POST", "/api/workspaces", { name: "Paper" })
		).body.id as string;
		await call("POST", `/api/workspaces/${workspaceId}/members`, {
			kind: "agent",
			agentId: "faux",
			role: "editor",
		});
		const issueId = (
			await call("POST", `/api/workspaces/${workspaceId}/issues`, {
				title: "Work",
			})
		).body.issue.id as string;
		hang = true;
		begun = new Promise<void>((resolve) => {
			markBegun = resolve;
		});
		const started = await call(
			"POST",
			`/api/workspaces/${workspaceId}/issues/${issueId}/comments`,
			{
				submissionId: "archive-running",
				text: "@faux work",
				mentions: [{ actorKind: "agent", actorId: "faux" }],
			},
		);
		expect(started.status).toBe(200);
		const id = started.body.targets[0].conversationId as string;
		// the worker really has the Run, not merely a queued job
		await begun;
		expect((await call("GET", `/api/conversations/${id}`)).body.status).toBe(
			"running",
		);

		expect(
			(await call("POST", `/api/workspaces/${workspaceId}/archive`)).status,
		).toBe(200);
		await waitFor(
			() => conversations.get("ada", id),
			(view) => view?.status !== "running",
		);
	});

	it("purges an archived Workspace's row after DELETE", async () => {
		const call = app(ada);
		const id = (await call("POST", "/api/workspaces", { name: "Paper" })).body
			.id as string;
		await call("POST", `/api/workspaces/${id}/archive`);
		expect((await call("DELETE", `/api/workspaces/${id}`)).status).toBe(202);
		// the real purge worker started with serveRuns removes the rows
		await waitFor(
			() => db.select().from(workspace).where(eq(workspace.id, id)),
			(rows) => rows.length === 0,
		);
		expect(
			await db.select().from(workspace).where(eq(workspace.id, id)),
		).toHaveLength(0);
	});

	it("validates PATCH field lengths and answers an empty update with the Workspace", async () => {
		const call = app(ada);
		const id = (await call("POST", "/api/workspaces", { name: "Paper" })).body
			.id as string;

		expect(await call("PATCH", `/api/workspaces/${id}`, {})).toEqual({
			status: 200,
			body: expect.objectContaining({ id, name: "Paper", state: "active" }),
		});
		for (const [field, value] of [
			["name", "x".repeat(101)],
			["description", "x".repeat(501)],
			["brief", "x".repeat(20_001)],
		] as const) {
			const response = await call("PATCH", `/api/workspaces/${id}`, {
				[field]: value,
			});
			expect(response.status, field).toBe(422);
			expect(response.body.errors[field].code, field).toBe("invalid");
		}
	});

	it("updates the Brief through PATCH for an Owner or Editor, and refuses a Viewer, non-member or archived Workspace", async () => {
		await addUser(ada);
		await addUser(bob);
		await addUser(cara);
		const id = (await app(ada)("POST", "/api/workspaces", { name: "Paper" }))
			.body.id as string;
		await app(ada)("POST", `/api/workspaces/${id}/members`, {
			kind: "user",
			email: "bob@x.io",
			role: "editor",
		});
		await app(ada)("POST", `/api/workspaces/${id}/members`, {
			kind: "user",
			email: "cara@x.io",
			role: "viewer",
		});

		expect(
			await app(bob)("PATCH", `/api/workspaces/${id}`, {
				brief: "Goal: reproduce.",
			}),
		).toEqual({
			status: 200,
			body: expect.objectContaining({ id, brief: "Goal: reproduce." }),
		});
		expect((await app(ada)("GET", `/api/workspaces/${id}`)).body.brief).toBe(
			"Goal: reproduce.",
		);

		expect(
			await app(cara)("PATCH", `/api/workspaces/${id}`, { brief: "Mine." }),
		).toEqual({
			status: 403,
			body: { errors: { workspace: { code: "forbidden" } } },
		});
		expect(
			await app({
				id: "eve",
				name: "Eve",
				email: "eve@x.io",
				admin: false,
			})("PATCH", `/api/workspaces/${id}`, { brief: "Mine." }),
		).toEqual({
			status: 404,
			body: { errors: { workspace: { code: "not_found" } } },
		});
		expect(
			await app(ada)("PATCH", `/api/workspaces/${id}`, {
				brief: "x".repeat(20_001),
			}),
		).toEqual({
			status: 422,
			body: {
				errors: { brief: { code: "invalid", detail: expect.any(String) } },
			},
		});

		await db.execute(
			sql`update workspace set state = 'archived' where id = ${id}`,
		);
		expect(
			await app(ada)("PATCH", `/api/workspaces/${id}`, { brief: "Too late." }),
		).toEqual({
			status: 409,
			body: { errors: { workspace: { code: "archived" } } },
		});
	});

	it("shows a Workspace's Usage to its Collaborators, by User or Model, with totals", async () => {
		await addUser(ada);
		await addUser(bob);
		const id = (await app(ada)("POST", "/api/workspaces", { name: "Paper" }))
			.body.id as string;
		await app(ada)("POST", `/api/workspaces/${id}/members`, {
			kind: "user",
			email: "bob@x.io",
			role: "viewer",
		});
		const other = (await app(bob)("POST", "/api/workspaces", { name: "Other" }))
			.body.id as string;
		await used("ada", id, 2);
		await used("bob", id, 4);
		// neither a personal row nor another Workspace's reaches this Workspace
		await used("ada", null, 1);
		await used("bob", other, 8);
		// outside the range
		await used("ada", id, 99, "2026-02-01T00:00:00Z");

		// a Viewer reads it, grouped by the User who ran each request
		const { status, body } = await app(bob)(
			"GET",
			`/api/workspaces/${id}/usage?${january}`,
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
					`/api/workspaces/${id}/usage?${january}&group=model`,
				)
			).body.rows,
		).toMatchObject([{ key: "faux/faux-1", requests: 2, cost: 6 }]);
		// a non-member reads as a missing Workspace; an unknown group is refused
		expect(
			await app(cara)("GET", `/api/workspaces/${id}/usage?${january}`),
		).toEqual({
			status: 404,
			body: { errors: { workspace: { code: "not_found" } } },
		});
		expect(
			(
				await app(bob)(
					"GET",
					`/api/workspaces/${id}/usage?${january}&group=agent`,
				)
			).status,
		).toBe(422);
	});

	it("loads and saves the two Workspace Limits, which the api then enforces", async () => {
		await addUser(ada);
		await addUser(bob);
		const admin = app(root);
		const saved = (await admin("GET", "/api/limits")).body.limits;
		expect(saved).toMatchObject({
			maxWorkspacesPerUser: 20,
			maxCollaboratorsPerWorkspace: 20,
		});
		expect(
			await admin("PUT", "/api/limits", {
				...saved,
				maxWorkspacesPerUser: 1,
				maxCollaboratorsPerWorkspace: 1,
			}),
		).toEqual({ status: 200, body: { errors: {} } });
		expect((await admin("GET", "/api/limits")).body.limits).toMatchObject({
			maxWorkspacesPerUser: 1,
			maxCollaboratorsPerWorkspace: 1,
		});

		const call = app(ada);
		const id = (await call("POST", "/api/workspaces", { name: "One" })).body
			.id as string;
		expect(await call("POST", "/api/workspaces", { name: "Two" })).toEqual({
			status: 422,
			body: { errors: { name: { code: "limit" } } },
		});
		// the Owner fills the only Collaborator place
		expect(
			await call("POST", `/api/workspaces/${id}/members`, {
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
		const id = (await call("POST", "/api/workspaces", { name: "Paper" })).body
			.id as string;

		expect(
			await call("POST", `/api/workspaces/${id}/members`, {
				kind: "user",
				email: "bob@x.io",
				role: "editor",
			}),
		).toMatchObject({ status: 200 });
		expect(
			await call("POST", `/api/workspaces/${id}/members`, {
				kind: "agent",
				agentId: "faux",
				role: "viewer",
			}),
		).toMatchObject({ status: 200 });

		// both kinds, with the Agent's Sponsor and display fields from its definition
		expect(await call("GET", `/api/workspaces/${id}/members`)).toEqual({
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
		// the Workspace itself now names the caller's role and counts both kinds
		expect((await call("GET", `/api/workspaces/${id}`)).body).toMatchObject({
			myRole: "owner",
			memberCount: 3,
			userMemberCount: 2,
			agentMemberCount: 1,
		});

		expect(
			await call("PATCH", `/api/workspaces/${id}/members/agent/faux`, {
				role: "editor",
			}),
		).toMatchObject({ status: 200 });
		expect(
			(await call("GET", `/api/workspaces/${id}/members`)).body.find(
				(m: { actorId: string }) => m.actorId === "faux",
			),
		).toMatchObject({ role: "editor" });

		expect(
			await call("DELETE", `/api/workspaces/${id}/members/user/bob`),
		).toMatchObject({ status: 200 });
		expect(
			await call("DELETE", `/api/workspaces/${id}/members/agent/faux`),
		).toMatchObject({ status: 200 });
		expect(
			(await call("GET", `/api/workspaces/${id}/members`)).body,
		).toHaveLength(1);

		// only the Owner changes membership; a non-member reads 404
		await call("POST", `/api/workspaces/${id}/members`, {
			kind: "user",
			email: "bob@x.io",
			role: "editor",
		});
		expect(
			await app(bob)("POST", `/api/workspaces/${id}/members`, {
				kind: "user",
				email: "bob@x.io",
				role: "viewer",
			}),
		).toMatchObject({ status: 403 });
		expect(
			(await app(cara)("GET", `/api/workspaces/${id}/members`)).status,
		).toBe(404);

		// an invalid role is refused by the request schema
		const invalid = await call(
			"PATCH",
			`/api/workspaces/${id}/members/user/bob`,
			{ role: "owner" },
		);
		expect(invalid.status).toBe(422);
		expect(invalid.body.errors.role.code).toBe("invalid");

		// ownership moves to a User Member; an Agent id cannot receive it
		expect(
			await call("POST", `/api/workspaces/${id}/owner`, { userId: "bob" }),
		).toMatchObject({ status: 200 });
		expect((await app(bob)("GET", `/api/workspaces/${id}`)).body.myRole).toBe(
			"owner",
		);
		await app(bob)("POST", `/api/workspaces/${id}/members`, {
			kind: "agent",
			agentId: "faux",
			role: "viewer",
		});
		expect(
			await app(bob)("POST", `/api/workspaces/${id}/owner`, {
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
		const id = (await call("POST", "/api/workspaces", { name: "Paper" })).body
			.id as string;

		// an unknown Agent and one not pickable
		expect(
			await call("POST", `/api/workspaces/${id}/members`, {
				kind: "agent",
				agentId: "nobody",
				role: "viewer",
			}),
		).toEqual({
			status: 404,
			body: { errors: { agentId: { code: "not_found" } } },
		});
		expect(
			await call("POST", `/api/workspaces/${id}/members`, {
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
			await call("POST", `/api/workspaces/${id}/members`, {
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
			await call("POST", `/api/workspaces/${id}/members`, {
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
		await call("POST", `/api/workspaces/${id}/members`, {
			kind: "user",
			email: "bob@x.io",
			role: "editor",
		});
		expect(
			await call("POST", `/api/workspaces/${id}/members`, {
				kind: "agent",
				agentId: "faux",
				role: "viewer",
				sponsorUserId: "bob",
			}),
		).toMatchObject({ status: 200 });
		expect(
			await call("DELETE", `/api/workspaces/${id}/members/user/bob`),
		).toEqual({
			status: 409,
			body: { errors: { actorId: { code: "sponsor_has_agents" } } },
		});
	});

	it("exposes exact Issue stats", async () => {
		await addUser(ada);
		const call = app(ada);
		const id = (await call("POST", "/api/workspaces", { name: "Paper" })).body
			.id as string;

		for (const [title, status] of [
			["Open one", undefined],
			["Open two", undefined],
			["Open three", "open"],
			["Closed one", "closed"],
			["Closed two", "closed"],
		] as const) {
			expect(
				(
					await call("POST", `/api/workspaces/${id}/issues`, {
						title,
						...(status ? { status } : {}),
					})
				).status,
			).toBe(200);
		}
		expect(await call("GET", `/api/workspaces/${id}/stats`)).toEqual({
			status: 200,
			body: {
				issues: { total: 5, open: 3, closed: 2 },
			},
		});
		expect(
			await app({
				id: "eve",
				name: "Eve",
				email: "eve@x.io",
				admin: false,
			})("GET", `/api/workspaces/${id}/stats`),
		).toEqual({
			status: 404,
			body: { errors: { workspace: { code: "not_found" } } },
		});
	});

	it("keeps Agent instructions and preview details out of the global agent options", async () => {
		const definition = {
			...agent("faux"),
			instructions: "Private instructions.",
			toolPolicy: {
				builtin: ["search"],
				mcp: [],
				skills: [],
				personal: false,
			},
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

	it("serves only platform Skill choices from the Agent Definition to Members, even while no Model is enabled", async () => {
		const pdfId = "00000000-0000-4000-8000-000000000001";
		const docId = "00000000-0000-4000-8000-000000000002";
		await addPlatformSkill(pdfId, "pdf", "PDFs");
		await addPlatformSkill(docId, "doc", "Docs");
		const call = app(ada);
		const id = (await call("POST", "/api/workspaces", { name: "Paper" })).body
			.id as string;
		await call("POST", `/api/workspaces/${id}/members`, {
			kind: "agent",
			agentId: "faux",
			role: "editor",
		});
		const path = `/api/workspaces/${id}/agents/faux/config`;
		const definition = {
			...agent("faux"),
			instructions: "You are Faux.",
			toolPolicy: {
				builtin: "all",
				mcp: "all",
				skills: [pdfId, docId],
				personal: false,
			},
		};
		await withSnapshot(
			{
				agents: [definition],
				models: [],
				skills: {
					pdf: {
						id: pdfId,
						versionId: 1,
						description: "PDFs",
						disableModelInvocation: false,
					},
					doc: {
						id: docId,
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
				// no Model: the global options are empty
				expect(await app(ada)("GET", "/api/agent-options")).toEqual({
					status: 200,
					body: [],
				});
				// a non-Member cannot read the configuration
				expect(
					await app({
						id: "eve",
						name: "Eve",
						email: "eve@x.io",
						admin: false,
					})("GET", path),
				).toEqual({
					status: 404,
					body: { errors: { workspace: { code: "not_found" } } },
				});
				// Members get platform Skill choices by ID without instructions, tools or connection names
				const response = await app(ada)("GET", path);
				expect(response).toEqual({
					status: 200,
					body: expect.objectContaining({
						workspaceId: id,
						agentId: "faux",
						definition: {
							allowedSkillIds: [pdfId, docId],
							skills: [
								{
									id: pdfId,
									name: "pdf",
									description: "PDFs",
									available: true,
								},
								{
									id: docId,
									name: "doc",
									description: "Docs",
									available: true,
								},
							],
						},
					}),
				});
				expect(JSON.stringify(response.body)).not.toContain("You are Faux.");
				expect(JSON.stringify(response.body)).not.toContain("GitHub");
			},
		);
	});

	it("refuses a Workspace Skill outside the Agent selection", async () => {
		await addUser(ada);
		const pdfId = "00000000-0000-4000-8000-000000000001";
		const docId = "00000000-0000-4000-8000-000000000002";
		await addPlatformSkill(pdfId, "pdf", "PDFs");
		await addPlatformSkill(docId, "doc", "Docs");
		const toolPolicy = {
			builtin: [],
			mcp: [],
			skills: [pdfId],
			personal: false,
		};
		await setAgentDefinition("faux", {
			name: "faux",
			description: "test Agent",
			instructions: "",
			pickable: true,
			default: false,
			toolPolicy,
		});
		const call = app(ada);
		const workspaceId = (
			await call("POST", "/api/workspaces", { name: "Paper" })
		).body.id as string;
		await call("POST", `/api/workspaces/${workspaceId}/members`, {
			kind: "agent",
			agentId: "faux",
			role: "editor",
		});
		const path = `/api/workspaces/${workspaceId}/agents/faux/config`;
		await withSnapshot(
			{
				agents: [
					{
						...agent("faux"),
						toolPolicy,
					},
				],
			},
			async () => {
				expect(await call("PUT", path, { allowedSkillIds: [docId] })).toEqual({
					status: 422,
					body: { errors: { allowedSkillIds: { code: "invalid_skills" } } },
				});
				expect(
					await call("PUT", path, { allowedSkillIds: [pdfId] }),
				).toMatchObject({
					status: 200,
					body: { allowedSkillIds: [pdfId] },
				});
			},
		);
	});

	it("omits a disallowed Workspace Skill from the preview and rejects its command", async () => {
		await addUser(ada);
		const pdfId = "00000000-0000-4000-8000-000000000001";
		const docId = "00000000-0000-4000-8000-000000000002";
		await addPlatformSkill(pdfId, "pdf", "PDFs");
		await addPlatformSkill(docId, "doc", "Docs");
		const toolPolicy = {
			builtin: [],
			mcp: [],
			skills: [pdfId, docId],
			personal: false,
		};
		await setAgentDefinition("faux", {
			name: "Faux",
			description: "test Agent",
			instructions: "",
			pickable: true,
			default: false,
			toolPolicy,
		});
		const call = app(ada);
		const workspaceId = (
			await call("POST", "/api/workspaces", { name: "Paper" })
		).body.id as string;
		await call("POST", `/api/workspaces/${workspaceId}/members`, {
			kind: "agent",
			agentId: "faux",
			role: "editor",
		});
		const issueId = (
			await call("POST", `/api/workspaces/${workspaceId}/issues`, {
				title: "Use a Skill",
			})
		).body.issue.id as string;
		await withSnapshot(
			{
				agents: [
					{
						...agent("faux"),
						toolPolicy,
					},
				],
				skills: {
					pdf: {
						id: pdfId,
						versionId: 1,
						description: "PDFs",
						disableModelInvocation: false,
					},
					doc: {
						id: docId,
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
			},
			async () => {
				expect(
					await call(
						"PUT",
						`/api/workspaces/${workspaceId}/agents/faux/config`,
						{
							allowedSkillIds: [pdfId],
						},
					),
				).toMatchObject({ status: 200 });
				const started = await call(
					"POST",
					`/api/workspaces/${workspaceId}/issues/${issueId}/comments`,
					{
						submissionId: "preview-skill",
						text: "@faux work",
						mentions: [{ actorKind: "agent", actorId: "faux" }],
					},
				);
				expect(started.status).toBe(200);
				const conversationId = started.body.targets[0].conversationId as string;
				const preview = await call(
					"GET",
					`/api/tool-preview?conversationId=${conversationId}`,
				);
				expect(preview.status).toBe(200);
				expect(preview.body.agentId).toBe("faux");
				expect(preview.body.scenario).toBe("workspace");
				expect(
					preview.body.skills.map((skill: { name: string }) => skill.name),
				).toEqual(["pdf"]);
				expect(preview.body.unavailable.skills).toEqual([
					expect.objectContaining({
						id: docId,
						name: "doc",
						reason: "restricted",
					}),
				]);
				expect(
					await call(
						"POST",
						`/api/workspaces/${workspaceId}/issues/${issueId}/comments`,
						{ text: "/skill:doc do it" },
					),
				).toEqual({
					status: 422,
					body: { errors: { text: { code: "skill_unavailable" } } },
				});
			},
		);
	});

	it("reads and saves an Agent Member's config through the api and records Activity", async () => {
		const pdfId = "00000000-0000-4000-8000-000000000001";
		const docId = "00000000-0000-4000-8000-000000000002";
		await addPlatformSkill(pdfId, "pdf", "PDFs");
		await addPlatformSkill(docId, "doc", "Docs");
		const call = app(ada);
		const id = (await call("POST", "/api/workspaces", { name: "Paper" })).body
			.id as string;
		await call("POST", `/api/workspaces/${id}/members`, {
			kind: "agent",
			agentId: "faux",
			role: "editor",
		});
		const toolPolicy = {
			builtin: [],
			mcp: [],
			skills: [pdfId, docId],
			personal: false,
		};
		await setAgentDefinition("faux", {
			name: "Faux",
			description: "test Agent",
			instructions: "",
			pickable: true,
			default: false,
			toolPolicy,
		});
		const definition = {
			allowedSkillIds: [pdfId, docId],
			skills: [
				{ id: pdfId, name: "pdf", description: "PDFs", available: true },
				{ id: docId, name: "doc", description: "Docs", available: true },
			],
		};

		await withSnapshot(
			{
				agents: [
					{
						...agent("faux"),
						toolPolicy,
					},
				],
				sandboxProvider: {
					url: "http://o",
					token: "t",
					cpu: 2,
					memory: 2 ** 31,
				},
			},
			async () => {
				expect(
					await call("GET", `/api/workspaces/${id}/agents/faux/config`),
				).toEqual({
					status: 200,
					body: {
						workspaceId: id,
						agentId: "faux",
						guidance: "",
						allowedSkillIds: null,
						configured: false,
						updatedByUserId: null,
						updatedAt: null,
						definition,
					},
				});
				const saved = await call(
					"PUT",
					`/api/workspaces/${id}/agents/faux/config`,
					{
						guidance: "Cite primary sources.",
						allowedSkillIds: [pdfId],
					},
				);
				expect(saved).toEqual({
					status: 200,
					body: {
						workspaceId: id,
						agentId: "faux",
						guidance: "Cite primary sources.",
						allowedSkillIds: [pdfId],
						configured: true,
						updatedByUserId: "ada",
						updatedAt: expect.any(String),
					},
				});
				expect(
					await call("GET", `/api/workspaces/${id}/agents/faux/config`),
				).toEqual({ status: 200, body: { ...saved.body, definition } });
				expect(await call("GET", `/api/workspaces/${id}/activity`)).toEqual({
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
									changed: ["guidance", "allowedSkillIds"],
								},
							}),
						]),
					}),
				});
			},
		);
	});

	it("distinguishes inheriting, disabling and omitting the Workspace Skill subset", async () => {
		const pdfId = "00000000-0000-4000-8000-000000000001";
		const docId = "00000000-0000-4000-8000-000000000002";
		await addPlatformSkill(pdfId, "pdf", "PDFs");
		await addPlatformSkill(docId, "doc", "Docs");
		const toolPolicy = {
			builtin: [],
			mcp: [],
			skills: [pdfId, docId],
			personal: false,
		};
		await setAgentDefinition("faux", {
			name: "Faux",
			description: "test Agent",
			instructions: "",
			pickable: true,
			default: false,
			toolPolicy,
		});
		const call = app(ada);
		const id = (await call("POST", "/api/workspaces", { name: "Paper" })).body
			.id as string;
		await call("POST", `/api/workspaces/${id}/members`, {
			kind: "agent",
			agentId: "faux",
			role: "editor",
		});
		const path = `/api/workspaces/${id}/agents/faux/config`;

		expect(
			await call("PUT", path, { guidance: "First.", allowedSkillIds: [pdfId] }),
		).toMatchObject({
			status: 200,
			body: { guidance: "First.", allowedSkillIds: [pdfId], configured: true },
		});
		// omitted allowedSkillIds keeps the stored selection
		expect(await call("PUT", path, { guidance: "Second." })).toMatchObject({
			status: 200,
			body: { guidance: "Second.", allowedSkillIds: [pdfId], configured: true },
		});
		// an empty list disables Skills instead of inheriting
		expect(await call("PUT", path, { allowedSkillIds: [] })).toMatchObject({
			status: 200,
			body: { allowedSkillIds: [], configured: true },
		});
		// null restores inheritance
		expect(await call("PUT", path, { allowedSkillIds: null })).toMatchObject({
			status: 200,
			body: { allowedSkillIds: null, configured: true },
		});
		expect(await call("GET", `/api/workspaces/${id}/activity`)).toMatchObject({
			status: 200,
			body: {
				events: expect.arrayContaining([
					expect.objectContaining({
						kind: "agent_config_changed",
						payload: {
							agentId: "faux",
							changed: ["allowedSkillIds"],
						},
					}),
				]),
			},
		});
	});

	it("accepts an offline platform Skill the Definition selects and refuses personal or unknown Skill IDs", async () => {
		const pdfId = "00000000-0000-4000-8000-000000000001";
		const docId = "00000000-0000-4000-8000-000000000002";
		const personalId = "00000000-0000-4000-8000-000000000099";
		await addPlatformSkill(pdfId, "pdf", "PDFs");
		await addPlatformSkill(docId, "doc", "Docs", false);
		const toolPolicy = {
			builtin: [],
			mcp: [],
			skills: "all",
			personal: false,
		};
		await setAgentDefinition("faux", {
			name: "Faux",
			description: "test Agent",
			instructions: "",
			pickable: true,
			default: false,
			toolPolicy,
		});
		const call = app(ada);
		const id = (await call("POST", "/api/workspaces", { name: "Paper" })).body
			.id as string;
		await call("POST", `/api/workspaces/${id}/members`, {
			kind: "agent",
			agentId: "faux",
			role: "editor",
		});
		const path = `/api/workspaces/${id}/agents/faux/config`;
		await withSnapshot(
			{
				agents: [
					{
						...agent("faux"),
						toolPolicy,
					},
				],
				sandboxProvider: {
					url: "http://o",
					token: "t",
					cpu: 2,
					memory: 2 ** 31,
				},
			},
			async () => {
				expect(
					await call("PUT", path, { allowedSkillIds: [docId] }),
				).toMatchObject({
					status: 200,
					body: { allowedSkillIds: [docId] },
				});
				const read = await call("GET", path);
				expect(read.body.definition).toEqual({
					allowedSkillIds: [docId, pdfId],
					skills: [
						{ id: docId, name: "doc", description: "Docs", available: false },
						{ id: pdfId, name: "pdf", description: "PDFs", available: true },
					],
				});
				for (const id of [personalId, "doc"])
					expect(await call("PUT", path, { allowedSkillIds: [id] })).toEqual({
						status: 422,
						body: {
							errors: { allowedSkillIds: { code: "invalid_skills" } },
						},
					});
			},
		);
	});

	it("enforces config permissions, archival, Agent Member target and input validation", async () => {
		const pdfId = "00000000-0000-4000-8000-000000000001";
		const docId = "00000000-0000-4000-8000-000000000002";
		await addPlatformSkill(pdfId, "pdf", "PDFs");
		await addPlatformSkill(docId, "doc", "Docs");
		await addUser(bob);
		await addUser(cara);
		const call = app(ada);
		const id = (await call("POST", "/api/workspaces", { name: "Paper" })).body
			.id as string;
		await addAgentRow("faux", "Faux", "test Agent", [pdfId]);
		await call("POST", `/api/workspaces/${id}/members`, {
			kind: "agent",
			agentId: "faux",
			role: "editor",
		});
		await call("POST", `/api/workspaces/${id}/members`, {
			kind: "user",
			email: "bob@x.io",
			role: "viewer",
		});
		await call("POST", `/api/workspaces/${id}/members`, {
			kind: "user",
			email: "cara@x.io",
			role: "editor",
		});
		const path = `/api/workspaces/${id}/agents/faux/config`;

		expect((await app(bob)("GET", path)).status).toBe(200);
		expect(
			await app(cara)("PUT", path, { guidance: "Editor guidance." }),
		).toMatchObject({ status: 200, body: { guidance: "Editor guidance." } });
		// an Editor may narrow to the Definition's platform Skill, never beyond it
		expect(
			await app(cara)("PUT", path, { allowedSkillIds: [pdfId] }),
		).toMatchObject({ status: 200, body: { allowedSkillIds: [pdfId] } });
		expect(await app(cara)("PUT", path, { allowedSkillIds: [docId] })).toEqual({
			status: 422,
			body: { errors: { allowedSkillIds: { code: "invalid_skills" } } },
		});
		expect(await app(bob)("PUT", path, { guidance: "Nope." })).toEqual({
			status: 403,
			body: { errors: { workspace: { code: "forbidden" } } },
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
			body: { errors: { workspace: { code: "not_found" } } },
		});
		expect(
			await call("GET", `/api/workspaces/${id}/agents/ada/config`),
		).toEqual({
			status: 404,
			body: { errors: { agentId: { code: "not_found" } } },
		});
		expect(
			await call(
				"GET",
				`/api/workspaces/${crypto.randomUUID()}/agents/faux/config`,
			),
		).toEqual({
			status: 404,
			body: { errors: { workspace: { code: "not_found" } } },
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

		await call("POST", `/api/workspaces/${id}/archive`);
		expect((await app(bob)("GET", path)).status).toBe(200);
		expect(await call("PUT", path, { guidance: "Too late." })).toEqual({
			status: 409,
			body: { errors: { workspace: { code: "archived" } } },
		});
	});
});
