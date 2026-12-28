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
	agents: [agent("faux"), agent("other")],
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

const createWorkspace = async (call: ReturnType<typeof app>, name: string) =>
	(await call("POST", "/api/workspaces", { name })).body.id as string;

describe.skipIf(!url)("Inbox and My Work through the api", () => {
	let stopWorker: () => Promise<void>;
	beforeAll(async () => {
		stopWorker = await conversations.serveRuns(async (run) => {
			await run.save(fauxAssistantMessage("on it"));
			await run.finish();
		});
	});
	afterAll(() => stopWorker?.());
	beforeEach(async () => {
		await db.$client.query(
			'truncate workspace, conversation, usage, limits, agent, "user" cascade',
		);
		await seedGeneralAgent(db);
	});

	it("collects a User's Attention, filters it and marks it read, never another User's", async () => {
		await addUser(ada);
		await addUser(bob);
		await addUser(cara);
		const call = app(ada);
		const workspaceId = await createWorkspace(call, "Paper");
		for (const email of ["bob@x.io", "cara@x.io"])
			await call("POST", `/api/workspaces/${workspaceId}/members`, {
				kind: "user",
				email,
				role: "editor",
			});
		const issueId = (
			await call("POST", `/api/workspaces/${workspaceId}/issues`, {
				title: "Discuss",
			})
		).body.issue.id as string;
		const first = await call(
			"POST",
			`/api/workspaces/${workspaceId}/issues/${issueId}/comments`,
			{
				text: "hey @bob",
				mentions: [{ actorKind: "user", actorId: "bob" }],
			},
		);
		expect(first.status).toBe(200);
		await app(bob)(
			"POST",
			`/api/workspaces/${workspaceId}/issues/${issueId}/comments`,
			{ text: "on it" },
		);
		await call(
			"POST",
			`/api/workspaces/${workspaceId}/issues/${issueId}/comments`,
			{ text: "thanks" },
		);
		await call(
			"POST",
			`/api/workspaces/${workspaceId}/issues/${issueId}/participants`,
			{ actorKind: "user", actorId: "bob" },
		);

		const inbox = await app(bob)("GET", "/api/inbox");
		expect(inbox.status).toBe(200);
		const reasons = (inbox.body.items as { reason: string }[]).map(
			(item) => item.reason,
		);
		expect(reasons).toEqual(
			expect.arrayContaining(["mention", "reply", "assigned"]),
		);
		expect(
			(inbox.body.items as { userId: string }[]).every(
				(item) => item.userId === "bob",
			),
		).toBe(true);
		// a Mention names the hidden Conversation, the message to open and its Issue
		expect(inbox.body.items).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					reason: "mention",
					conversationId: first.body.conversationId,
					messageId: expect.any(Number),
					issueId,
				}),
				expect.objectContaining({ reason: "assigned", subjectId: issueId }),
			]),
		);

		expect(
			(await app(bob)("GET", "/api/inbox?reason=mention")).body.items,
		).toHaveLength(1);
		const unread = await app(bob)("GET", "/api/inbox?unread=true");
		expect(unread.body.items.length).toBeGreaterThanOrEqual(3);
		const firstItem = unread.body.items[0] as { id: string };
		expect(
			(await app(bob)("POST", `/api/inbox/${firstItem.id}/read`)).status,
		).toBe(200);
		expect(
			(await app(bob)("GET", "/api/inbox?unread=true")).body.items.map(
				(item: { id: string }) => item.id,
			),
		).not.toContain(firstItem.id);
		expect(
			(await app(bob)("GET", "/api/inbox?unread=false")).body.items.map(
				(item: { id: string }) => item.id,
			),
		).toContain(firstItem.id);
		// read-all leaves nothing unread in the Workspace
		expect(
			await app(bob)("POST", `/api/inbox/read-all?workspaceId=${workspaceId}`),
		).toEqual({ status: 200, body: { marked: expect.any(Number) } });
		expect(
			(await app(bob)("GET", "/api/inbox?unread=true")).body.items,
		).toEqual([]);
		// another User's Inbox is not theirs to read
		expect((await app(cara)("GET", "/api/inbox")).body.items).toEqual([]);
		expect(
			(await app(cara)("POST", `/api/inbox/${firstItem.id}/read`)).status,
		).toBe(404);
	});

	it("suppresses self-assignment and enriches Inbox rows with actor, Workspace and Issue fields", async () => {
		await addUser(ada);
		await addUser(bob);
		const call = app(ada);
		const workspaceId = await createWorkspace(call, "Paper");
		await call("POST", `/api/workspaces/${workspaceId}/members`, {
			kind: "user",
			email: "bob@x.io",
			role: "editor",
		});
		const issues = `/api/workspaces/${workspaceId}/issues`;

		const ownParticipant = await call("POST", issues, {
			title: "Self participant",
		});
		expect(
			(
				await call(
					"POST",
					`${issues}/${ownParticipant.body.issue.id}/participants`,
					{
						actorKind: "user",
						actorId: "ada",
					},
				)
			).status,
		).toBe(200);
		expect(
			(await call("GET", "/api/inbox?reason=assigned")).body.items,
		).toEqual([]);

		const assigned = await call("POST", issues, {
			title: "Review it",
		});
		expect(assigned.status).toBe(200);
		expect(
			(
				await call("POST", `${issues}/${assigned.body.issue.id}/participants`, {
					actorKind: "user",
					actorId: "bob",
				})
			).status,
		).toBe(200);
		await call("POST", `${issues}/${assigned.body.issue.id}/comments`, {
			text: "hey @bob",
			mentions: [{ actorKind: "user", actorId: "bob" }],
		});
		const inbox = await app(bob)("GET", "/api/inbox");
		expect(inbox.status).toBe(200);
		expect(inbox.body.items).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					reason: "assigned",
					subjectId: assigned.body.issue.id,
					workspaceId,
					workspaceName: "Paper",
					issueNumber: assigned.body.issue.number,
					issueTitle: "Review it",
					actorKind: "user",
					actorId: "ada",
					actorName: "Ada",
				}),
				expect.objectContaining({
					reason: "mention",
					issueId: assigned.body.issue.id,
					workspaceId,
					workspaceName: "Paper",
					issueNumber: assigned.body.issue.number,
					issueTitle: "Review it",
					actorKind: "user",
					actorId: "ada",
					actorName: "Ada",
				}),
			]),
		);
	});

	it("serves the shared Work query, scoped and permission-checked, and hides a removed Member's work and detail", async () => {
		await addUser(ada);
		await addUser(bob);
		await addUser(cara);
		const call = app(ada);
		const workspaceId = await createWorkspace(call, "Workbench");
		await call("POST", `/api/workspaces/${workspaceId}/members`, {
			kind: "user",
			email: "bob@x.io",
			role: "editor",
		});
		const issueId = (
			await call("POST", `/api/workspaces/${workspaceId}/issues`, {
				title: "Draft for Bob",
			})
		).body.issue.id as string;
		await call(
			"POST",
			`/api/workspaces/${workspaceId}/issues/${issueId}/participants`,
			{ actorKind: "user", actorId: "bob" },
		);

		const work = await app(bob)("GET", "/api/work");
		expect(work.status).toBe(200);
		expect(work.body.items).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					kind: "draft",
					id: issueId,
					workspaceId,
					issueId,
					issueTitle: "Draft for Bob",
				}),
				expect.objectContaining({
					kind: "assigned",
					issueId,
					workspaceId,
				}),
			]),
		);
		const needsMe = await app(bob)("GET", "/api/work?category=needs_me");
		expect(
			(needsMe.body.items as { kind: string }[]).map((item) => item.kind),
		).toEqual(["assigned"]);
		const drafts = await app(bob)("GET", "/api/work?kind=draft");
		expect(
			(drafts.body.items as { kind: string; id: string }[]).map(
				(item) => item.id,
			),
		).toEqual([issueId]);
		const home = await app(bob)(
			"GET",
			`/api/work?scope=workspace&workspaceId=${workspaceId}`,
		);
		expect(home.status).toBe(200);
		expect(home.body.items).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ kind: "draft", issueId }),
			]),
		);
		// a non-Member cannot open another Workspace's scope
		expect(
			(
				await app(cara)(
					"GET",
					`/api/work?scope=workspace&workspaceId=${workspaceId}`,
				)
			).status,
		).toBe(404);

		expect(
			(await call("DELETE", `/api/workspaces/${workspaceId}/members/user/bob`))
				.status,
		).toBe(200);
		expect((await app(bob)("GET", "/api/work")).body.items).toEqual([]);
		expect((await app(bob)("GET", "/api/inbox")).body.items).toEqual([]);
		expect(
			(
				await app(bob)(
					"GET",
					`/api/workspaces/${workspaceId}/issues/${issueId}`,
				)
			).status,
		).toBe(404);
	});
});
