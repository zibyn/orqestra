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
const bob: User = { id: "bob", name: "Bob", email: "bob@x.io", admin: false };
const cara: User = {
	id: "cara",
	name: "Cara",
	email: "cara@x.io",
	admin: false,
};

const addUser = (user: User) =>
	db.execute(`insert into "user" (id, name, email, last_active_at)
		values ('${user.id}', '${user.name}', '${user.email}', now())
		on conflict (id) do update set email = excluded.email`);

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

const createProject = async (call: ReturnType<typeof app>, name: string) =>
	(await call("POST", "/api/projects", { name })).body.id as string;

describe.skipIf(!url)("Inbox and My Work through the api", () => {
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

	it("collects a User's Attention, filters it and marks it read, never another User's", async () => {
		await addUser(ada);
		await addUser(bob);
		await addUser(cara);
		const call = app(ada);
		const projectId = await createProject(call, "Paper");
		for (const email of ["bob@x.io", "cara@x.io"])
			await call("POST", `/api/projects/${projectId}/members`, {
				kind: "user",
				email,
				role: "editor",
			});
		const threadId = (
			await call("POST", `/api/projects/${projectId}/threads`, {
				visibility: "project",
				title: "Plan",
			})
		).body.id as string;

		await conversations.send("ada", {
			threadId,
			text: "hey @bob",
			mentions: [{ actorKind: "user", actorId: "bob" }],
		});
		await conversations.send("bob", { threadId, text: "on it" });
		await conversations.send("ada", { threadId, text: "thanks" });

		const privateId = (
			await call("POST", `/api/projects/${projectId}/threads`, {
				visibility: "private",
				title: "Secret",
			})
		).body.id as string;
		await call(
			"POST",
			`/api/projects/${projectId}/threads/${privateId}/participants`,
			{ actorKind: "user", actorId: "bob" },
		);
		const issueId = (
			await call("POST", `/api/projects/${projectId}/issues`, {
				title: "Assigned",
			})
		).body.issue.id as string;
		await call(
			"POST",
			`/api/projects/${projectId}/issues/${issueId}/participants`,
			{ actorKind: "user", actorId: "bob" },
		);

		const inbox = await app(bob)("GET", "/api/inbox");
		expect(inbox.status).toBe(200);
		const reasons = (inbox.body.items as { reason: string }[]).map(
			(item) => item.reason,
		);
		expect(reasons).toEqual(
			expect.arrayContaining(["mention", "reply", "thread_invite", "assigned"]),
		);
		expect(
			(inbox.body.items as { userId: string }[]).every(
				(item) => item.userId === "bob",
			),
		).toBe(true);
		// a Mention names the Thread and the message to open
		expect(inbox.body.items).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					reason: "mention",
					conversationId: threadId,
					messageId: expect.any(Number),
				}),
				expect.objectContaining({
					reason: "thread_invite",
					conversationId: privateId,
				}),
				expect.objectContaining({ reason: "assigned", subjectId: issueId }),
			]),
		);

		expect(
			(await app(bob)("GET", "/api/inbox?reason=mention")).body.items,
		).toHaveLength(1);
		const unread = await app(bob)("GET", "/api/inbox?unread=true");
		expect(unread.body.items.length).toBeGreaterThanOrEqual(4);
		const first = unread.body.items[0] as { id: string };
		expect((await app(bob)("POST", `/api/inbox/${first.id}/read`)).status).toBe(
			200,
		);
		expect(
			(await app(bob)("GET", "/api/inbox?unread=true")).body.items.map(
				(item: { id: string }) => item.id,
			),
		).not.toContain(first.id);
		expect(
			(await app(bob)("GET", "/api/inbox?unread=false")).body.items.map(
				(item: { id: string }) => item.id,
			),
		).toContain(first.id);
		// read-all leaves nothing unread in the Project
		expect(
			await app(bob)("POST", `/api/inbox/read-all?projectId=${projectId}`),
		).toEqual({ status: 200, body: { marked: expect.any(Number) } });
		expect(
			(await app(bob)("GET", "/api/inbox?unread=true")).body.items,
		).toEqual([]);
		// another User's Inbox is not theirs to read
		expect((await app(cara)("GET", "/api/inbox")).body.items).toEqual([]);
		expect(
			(await app(cara)("POST", `/api/inbox/${first.id}/read`)).status,
		).toBe(404);
	});

	it("aggregates My Work across Projects with filters and a cursor", async () => {
		await addUser(ada);
		await addUser(bob);
		await addAgentRow("faux", "Faux");
		const call = app(ada);
		const first = await createProject(call, "Paper");
		await call("POST", `/api/projects/${first}/members`, {
			kind: "user",
			email: "bob@x.io",
			role: "editor",
		});
		await call("POST", `/api/projects/${first}/members`, {
			kind: "agent",
			agentId: "faux",
			role: "editor",
			sponsorUserId: "bob",
		});
		const issueId = (
			await call("POST", `/api/projects/${first}/issues`, {
				title: "Mine",
			})
		).body.issue.id as string;
		await call(
			"POST",
			`/api/projects/${first}/issues/${issueId}/participants`,
			{ actorKind: "user", actorId: "bob" },
		);
		const privateId = (
			await call("POST", `/api/projects/${first}/threads`, {
				visibility: "private",
				title: "Mine too",
				participantIds: ["bob"],
			})
		).body.id as string;
		const agentThreadId = (
			await call("POST", `/api/projects/${first}/threads`, {
				visibility: "project",
				title: "My Agent's",
				agentId: "faux",
			})
		).body.id as string;
		// a project Thread has no participant rows: mine means created, or written in
		const mineId = (
			await app(bob)("POST", `/api/projects/${first}/threads`, {
				visibility: "project",
				title: "Mine",
			})
		).body.id as string;
		const sharedId = (
			await call("POST", `/api/projects/${first}/threads`, {
				visibility: "project",
				title: "Shared",
			})
		).body.id as string;
		await conversations.send("bob", { threadId: sharedId, text: "in it" });

		const second = await createProject(call, "Other");
		await call("POST", `/api/projects/${second}/members`, {
			kind: "user",
			email: "bob@x.io",
			role: "editor",
		});
		const otherIssue = (
			await call("POST", `/api/projects/${second}/issues`, {
				title: "Elsewhere",
			})
		).body.issue.id as string;
		await call(
			"POST",
			`/api/projects/${second}/issues/${otherIssue}/participants`,
			{ actorKind: "user", actorId: "bob" },
		);

		const work = await app(bob)("GET", "/api/my-work");
		expect(work.status).toBe(200);
		expect(work.body.items).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					kind: "issue",
					id: issueId,
					projectId: first,
					projectName: "Paper",
				}),
				expect.objectContaining({
					kind: "thread",
					id: privateId,
					projectId: first,
				}),
				expect.objectContaining({
					kind: "thread",
					id: mineId,
					projectId: first,
				}),
				expect.objectContaining({
					kind: "thread",
					id: sharedId,
					projectId: first,
				}),
				expect.objectContaining({
					kind: "agent_thread",
					id: agentThreadId,
					agentId: "faux",
					projectId: first,
				}),
				expect.objectContaining({
					kind: "issue",
					id: otherIssue,
					projectId: second,
					projectName: "Other",
				}),
			]),
		);
		expect(work.body.items).toHaveLength(6);

		// one page at a time, the cursor keeping the order
		const one = await app(bob)("GET", "/api/my-work?limit=1");
		expect(one.body.items).toHaveLength(1);
		expect(typeof one.body.next).toBe("string");
		const two = await app(bob)(
			"GET",
			`/api/my-work?limit=1&cursor=${encodeURIComponent(one.body.next)}`,
		);
		expect(two.body.items).toHaveLength(1);
		expect((two.body.items[0] as { id: string }).id).not.toBe(
			(one.body.items[0] as { id: string }).id,
		);

		// a Project filter narrows every part
		const filtered = await app(bob)("GET", `/api/my-work?projectId=${second}`);
		expect(filtered.body.items).toEqual([
			expect.objectContaining({ id: otherIssue, projectId: second }),
		]);
		// a non-Member has nothing, and cannot name a Project they are not in
		expect((await app(cara)("GET", "/api/my-work")).body.items).toEqual([]);
		expect(
			(await app(cara)("GET", `/api/my-work?projectId=${first}`)).status,
		).toBe(404);
	});
});
