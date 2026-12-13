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
import { createIssue } from "@orqestra/projects";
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

/** An Agent Definition as the console stores it, for the Member list's display fields. */
const addAgentRow = (id: string, name: string) =>
	db.execute(
		`insert into agent (id, definition) values ('${id}', '${JSON.stringify({
			name,
			description: "test Agent",
			instructions: "",
			pickable: true,
			default: false,
			skills: [],
		})}'::jsonb)`,
	);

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

describe.skipIf(!url)("Threads through the api", () => {
	let stopWorker: () => Promise<void>;
	beforeAll(async () => {
		stopWorker = await conversations.serveRuns(async () => {});
	});
	beforeEach(async () => {
		await db.$client.query(
			'truncate project, conversation, usage, limits, agent, "user" cascade',
		);
		await seedGeneralAgent(db);
	});
	afterAll(() => stopWorker?.());

	it("keeps a private Thread to its participants and refuses participant changes on a project Thread", async () => {
		await addUser(bob);
		await addUser(cara);
		const call = app(ada);
		const projectId = (await call("POST", "/api/projects", { name: "Paper" }))
			.body.id as string;
		for (const email of ["bob@x.io", "cara@x.io"])
			await call("POST", `/api/projects/${projectId}/members`, {
				kind: "user",
				email,
				role: "editor",
			});

		const created = await call("POST", `/api/projects/${projectId}/threads`, {
			visibility: "private",
			title: "Secret",
			participantIds: [bob.id],
		});
		expect(created.status).toBe(200);
		const id = created.body.id as string;
		expect(
			created.body.participants.map((p: { actorId: string }) => p.actorId),
		).toEqual(expect.arrayContaining(["ada", "bob"]));

		expect(
			(await app(bob)("GET", `/api/projects/${projectId}/threads/${id}`))
				.status,
		).toBe(200);
		// a Member who is not on the access list reads it as missing
		expect(
			(await app(cara)("GET", `/api/projects/${projectId}/threads/${id}`))
				.status,
		).toBe(404);
		expect(
			(await app(cara)("GET", `/api/projects/${projectId}/threads`)).body.items,
		).toEqual([]);

		// a project Thread has no access list at all
		const publicId = (
			await call("POST", `/api/projects/${projectId}/threads`, {
				visibility: "project",
			})
		).body.id as string;
		expect(
			await call(
				"POST",
				`/api/projects/${projectId}/threads/${publicId}/participants`,
				{
					actorKind: "user",
					actorId: cara.id,
				},
			),
		).toEqual({
			status: 422,
			body: { errors: { threadId: { code: "thread_not_private" } } },
		});

		// a participant may then be invited and removed
		expect(
			await call(
				"POST",
				`/api/projects/${projectId}/threads/${id}/participants`,
				{
					actorKind: "user",
					actorId: cara.id,
				},
			),
		).toMatchObject({ status: 200 });
		expect(
			(await app(cara)("GET", `/api/projects/${projectId}/threads/${id}`))
				.status,
		).toBe(200);
		expect(
			await call(
				"DELETE",
				`/api/projects/${projectId}/threads/${id}/participants/user/cara`,
			),
		).toMatchObject({ status: 200 });
		expect(
			(await app(cara)("GET", `/api/projects/${projectId}/threads/${id}`))
				.status,
		).toBe(404);
	});

	it("tracks read state, links an Issue, switches visibility and deletes the Thread", async () => {
		await addUser(bob);
		await addUser(cara);
		const call = app(ada);
		const projectId = (await call("POST", "/api/projects", { name: "Paper" }))
			.body.id as string;
		for (const email of ["bob@x.io", "cara@x.io"])
			await call("POST", `/api/projects/${projectId}/members`, {
				kind: "user",
				email,
				role: "editor",
			});
		const issueId = (
			await createIssue("user", "ada", projectId, {
				title: "Fix the paper",
			})
		).id;

		const id = (
			await call("POST", `/api/projects/${projectId}/threads`, {
				visibility: "project",
				title: "Plan",
			})
		).body.id as string;
		// Bob comments without waking anyone; the Thread is unread for him until he reads it
		await conversations.send("bob", {
			threadId: id,
			text: "a comment",
			wakeAgent: false,
		});
		const before = await app(bob)(
			"GET",
			`/api/projects/${projectId}/threads/${id}`,
		);
		expect(before.body.unreadCount).toBe(1);
		expect(before.body.messages).toMatchObject([
			{
				message: { content: "a comment" },
				authorKind: "user",
				authorId: "bob",
			},
		]);
		expect(
			await app(bob)("POST", `/api/projects/${projectId}/threads/${id}/read`, {
				lastReadMessageId: before.body.messages[0].id,
			}),
		).toMatchObject({ status: 200 });
		expect(
			(await app(bob)("GET", `/api/projects/${projectId}/threads/${id}`)).body,
		).toMatchObject({
			unreadCount: 0,
			read: { lastReadMessageId: expect.any(Number) },
		});

		const linked = await call(
			"POST",
			`/api/projects/${projectId}/threads/${id}/link`,
			{ issueId },
		);
		expect(linked).toMatchObject({
			status: 200,
			body: { issueId, issue: { id: issueId, title: "Fix the paper" } },
		});
		expect(
			await call("POST", `/api/projects/${projectId}/threads/${id}/unlink`),
		).toMatchObject({ status: 200, body: true });

		// switching to private seeds the message author
		const changed = await call(
			"PATCH",
			`/api/projects/${projectId}/threads/${id}`,
			{ visibility: "private", title: "Plan v2" },
		);
		expect(changed.status).toBe(200);
		expect(changed.body).toMatchObject({
			visibility: "private",
			title: "Plan v2",
		});
		expect(
			(changed.body.participants as { actorId: string }[]).map(
				(p) => p.actorId,
			),
		).toEqual(expect.arrayContaining(["ada", "bob"]));
		expect(
			(await app(cara)("GET", `/api/projects/${projectId}/threads/${id}`))
				.status,
		).toBe(404);

		expect(
			await call("DELETE", `/api/projects/${projectId}/threads/${id}`),
		).toMatchObject({ status: 200 });
		expect(
			(await call("GET", `/api/projects/${projectId}/threads/${id}`)).status,
		).toBe(404);
	});

	it("lists Activity, hiding a private Thread's events from non-participants", async () => {
		await addUser(bob);
		await addUser(cara);
		const call = app(ada);
		const projectId = (await call("POST", "/api/projects", { name: "Paper" }))
			.body.id as string;
		await call("POST", `/api/projects/${projectId}/members`, {
			kind: "user",
			email: "bob@x.io",
			role: "editor",
		});
		await call("POST", `/api/projects/${projectId}/members`, {
			kind: "user",
			email: "cara@x.io",
			role: "viewer",
		});
		const publicId = (
			await call("POST", `/api/projects/${projectId}/threads`, {
				visibility: "project",
				title: "Open",
			})
		).body.id as string;
		const privateId = (
			await call("POST", `/api/projects/${projectId}/threads`, {
				visibility: "private",
				title: "Secret",
				participantIds: [bob.id],
			})
		).body.id as string;

		const seenByOwner = await call(
			"GET",
			`/api/projects/${projectId}/activity`,
		);
		expect(seenByOwner.status).toBe(200);
		expect(
			seenByOwner.body.events.map((e: { subjectId: string }) => e.subjectId),
		).toEqual(expect.arrayContaining([publicId, privateId]));

		const seenByCara = await app(cara)(
			"GET",
			`/api/projects/${projectId}/activity`,
		);
		expect(
			seenByCara.body.events.map((e: { subjectId: string }) => e.subjectId),
		).not.toContain(privateId);

		expect(
			(
				await call(
					"GET",
					`/api/projects/${projectId}/activity?subjectKind=thread&subjectId=${publicId}`,
				)
			).body.events,
		).toEqual([
			expect.objectContaining({ kind: "thread_created", subjectId: publicId }),
		]);

		// a Viewer and a non-Member may not create a Thread; an archived Project is read-only
		expect(
			(
				await app(cara)("POST", `/api/projects/${projectId}/threads`, {
					visibility: "project",
				})
			).status,
		).toBe(403);
		expect(
			(
				await app({ id: "eve", name: "Eve", email: "eve@x.io", admin: false })(
					"GET",
					`/api/projects/${projectId}/activity`,
				)
			).status,
		).toBe(404);
		await call("POST", `/api/projects/${projectId}/archive`);
		expect(
			(
				await call("POST", `/api/projects/${projectId}/threads`, {
					visibility: "project",
				})
			).status,
		).toBe(409);
	});

	it("removes an Agent Member and detaches the Threads it was the Agent of", async () => {
		await addAgentRow("faux", "Faux");
		const call = app(ada);
		const projectId = (await call("POST", "/api/projects", { name: "Paper" }))
			.body.id as string;
		await call("POST", `/api/projects/${projectId}/members`, {
			kind: "agent",
			agentId: "faux",
			role: "editor",
		});
		const threadId = (
			await call("POST", `/api/projects/${projectId}/threads`, {
				visibility: "project",
				title: "With the Agent",
				agentId: "faux",
			})
		).body.id as string;

		expect(
			await call("DELETE", `/api/projects/${projectId}/members/agent/faux`),
		).toMatchObject({ status: 200 });
		expect(
			(await call("GET", `/api/projects/${projectId}/threads/${threadId}`))
				.body,
		).toMatchObject({ agentId: null, agent: null, title: "With the Agent" });

		// a Member with no Thread detaches nothing, and the removal still succeeds
		await call("POST", `/api/projects/${projectId}/members`, {
			kind: "agent",
			agentId: "faux",
			role: "editor",
		});
		expect(
			await call("DELETE", `/api/projects/${projectId}/members/agent/faux`),
		).toMatchObject({ status: 200 });
	});

	it("filters Threads to the caller's own with involving", async () => {
		await addUser(bob);
		const call = app(ada);
		const projectId = (await call("POST", "/api/projects", { name: "Paper" }))
			.body.id as string;
		await call("POST", `/api/projects/${projectId}/members`, {
			kind: "user",
			email: "bob@x.io",
			role: "editor",
		});

		const mine = (
			await call("POST", `/api/projects/${projectId}/threads`, {
				visibility: "project",
				title: "Mine",
			})
		).body.id as string;
		const theirs = (
			await app(bob)("POST", `/api/projects/${projectId}/threads`, {
				visibility: "project",
				title: "Theirs",
			})
		).body.id as string;

		// created by the caller
		expect(
			(
				await call("GET", `/api/projects/${projectId}/threads?involving=true`)
			).body.items.map((thread: { id: string }) => thread.id),
		).toEqual([mine]);
		expect(
			(
				await app(bob)(
					"GET",
					`/api/projects/${projectId}/threads?involving=true`,
				)
			).body.items.map((thread: { id: string }) => thread.id),
		).toEqual([theirs]);

		// a reply counts as taking part, though the caller created neither
		await conversations.send("bob", {
			threadId: mine,
			text: "on it",
			wakeAgent: false,
		});
		expect(
			(
				await app(bob)(
					"GET",
					`/api/projects/${projectId}/threads?involving=true`,
				)
			).body.items.map((thread: { id: string }) => thread.id),
		).toEqual(expect.arrayContaining([mine, theirs]));

		// the plain list still shows every Thread to a Member
		expect(
			(await call("GET", `/api/projects/${projectId}/threads`)).body.items,
		).toHaveLength(2);
	});

	it("creates a project Thread and lists it for Members only", async () => {
		await addUser(bob);
		const call = app(ada);
		const projectId = (await call("POST", "/api/projects", { name: "Paper" }))
			.body.id as string;
		await call("POST", `/api/projects/${projectId}/members`, {
			kind: "user",
			email: "bob@x.io",
			role: "viewer",
		});

		const created = await call("POST", `/api/projects/${projectId}/threads`, {
			visibility: "project",
			title: "Plan",
		});
		expect(created.status).toBe(200);
		expect(created.body).toMatchObject({
			id: expect.any(String),
			projectId,
			title: "Plan",
			visibility: "project",
			participants: [],
			unreadCount: 0,
		});

		expect(await app(bob)("GET", `/api/projects/${projectId}/threads`)).toEqual(
			{
				status: 200,
				body: {
					items: [
						expect.objectContaining({ id: created.body.id, title: "Plan" }),
					],
				},
			},
		);
		// a non-Member reads the Project as missing
		expect(
			(await app(cara)("GET", `/api/projects/${projectId}/threads`)).status,
		).toBe(404);
	});
});
