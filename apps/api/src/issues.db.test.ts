import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
} from "bun:test";
import {
	fauxAssistantMessage,
	fauxProvider,
	fauxToolCall,
} from "@earendil-works/pi-ai";
import type { AgentDefinition } from "@orqestra/agents";
import {
	createConversations,
	DEFAULT_LIMITS,
	type RunHandle,
	type Snapshots,
} from "@orqestra/conversations";
import { noMcpServerDeletes } from "@orqestra/conversations/testing";
import { db } from "@orqestra/db";
import {
	backgroundCall,
	conversation,
	inbox,
	issueQuestion,
	libraryFile,
	message,
	subagent,
	timer,
} from "@orqestra/db/schema";
import { memoryStore } from "@orqestra/db/store";
import { fakeMcpServer } from "@orqestra/mcp/testing";
import { eq } from "drizzle-orm";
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
	agents: [agent("faux"), agent("other")],
	models: faux.models,
	defaultAgent: agent("faux"),
	skills: {},
	tools: {},
	mcpServers: {},
	allMcpServers: {},
	limits: { ...DEFAULT_LIMITS },
} as unknown as Snapshots;
type Fetch = (input: string | URL, init?: RequestInit) => Promise<Response>;
let mcpFetch: Fetch = (input, init) => fetch(input, init);
const storage = memoryStore();
const conversations = createConversations({
	store: storage.store,
	fetch: (input, init) => mcpFetch(input, init),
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

async function waitFor<T>(read: () => Promise<T>, ok: (value: T) => boolean) {
	for (let i = 0; i < 100; i++) {
		const value = await read();
		if (ok(value)) return value;
		await new Promise((resolve) => setTimeout(resolve, 50));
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
		return { status: response.status, body: text ? parse(text) : undefined };
	};
}

/** A Workspace with Ada as Owner. */
async function workspace(call: ReturnType<typeof app>) {
	const workspaceId = (await call("POST", "/api/workspaces", { name: "Paper" }))
		.body.id as string;
	return { workspaceId };
}

/** Posts a real comment mentioning one Agent Member and returns its stable result. */
async function mentionAgent(
	call: ReturnType<typeof app>,
	workspaceId: string,
	issueId: string,
	agentId: string,
	text = `@${agentId} start`,
	submissionId = `mention-${agentId}-${crypto.randomUUID()}`,
) {
	const response = await call(
		"POST",
		`/api/workspaces/${workspaceId}/issues/${issueId}/comments`,
		{
			submissionId,
			text,
			mentions: [{ actorKind: "agent", actorId: agentId }],
		},
	);
	if (response.status !== 200)
		throw new Error(`mention failed: ${JSON.stringify(response)}`);
	return response.body as {
		id: number;
		conversationId: string;
		targets: {
			agentId: string;
			conversationId: string;
			started: boolean;
			woken: boolean;
		}[];
	};
}

describe.skipIf(!url)("Issues through the api", () => {
	let stopWorker: () => Promise<void>;
	beforeAll(async () => {
		stopWorker = await conversations.serveRuns(async () => {});
	});
	afterAll(() => stopWorker?.());
	beforeEach(async () => {
		await db.$client.query(
			'truncate workspace, conversation, usage, limits, agent, "user" cascade',
		);
		await seedGeneralAgent(db);
		config.mcpServers = {};
		config.allMcpServers = {};
		mcpFetch = (input, init) => fetch(input, init);
	});

	it("has no Issue Type or Field endpoints and creates Issues without Type or Fields", async () => {
		await addUser(ada);
		const call = app(ada);
		const workspaceId = (
			await call("POST", "/api/workspaces", { name: "Paper" })
		).body.id as string;
		const typeId = "00000000-0000-0000-0000-000000000000";
		for (const [method, path, body] of [
			["GET", `/api/workspaces/${workspaceId}/issue-types`],
			["POST", `/api/workspaces/${workspaceId}/issue-types`, { name: "Task" }],
			[
				"PATCH",
				`/api/workspaces/${workspaceId}/issue-types/${typeId}`,
				{ name: "Renamed" },
			],
			["DELETE", `/api/workspaces/${workspaceId}/issue-types/${typeId}`],
			["GET", `/api/workspaces/${workspaceId}/issue-types/${typeId}/fields`],
			[
				"POST",
				`/api/workspaces/${workspaceId}/issue-types/${typeId}/fields`,
				{ fieldId: typeId },
			],
			[
				"DELETE",
				`/api/workspaces/${workspaceId}/issue-types/${typeId}/fields/${typeId}`,
			],
			["GET", `/api/workspaces/${workspaceId}/fields`],
			[
				"POST",
				`/api/workspaces/${workspaceId}/fields`,
				{ key: "notes", name: "Notes", type: "text" },
			],
			[
				"PATCH",
				`/api/workspaces/${workspaceId}/fields/${typeId}`,
				{ name: "Renamed" },
			],
			["DELETE", `/api/workspaces/${workspaceId}/fields/${typeId}`],
		] as const)
			expect(await call(method, path, body), `${method} ${path}`).toMatchObject(
				{ status: 404 },
			);

		const created = await call(
			"POST",
			`/api/workspaces/${workspaceId}/issues`,
			{
				title: "Lean",
				body: "Just the essentials",
			},
		);
		expect(created.status).toBe(200);
		expect(created.body.issue).toMatchObject({
			title: "Lean",
			body: "Just the essentials",
			status: "open",
		});
		for (const key of ["typeId", "type", "fields"])
			expect(created.body).not.toHaveProperty(key);
		expect(created.body.issue).not.toHaveProperty("typeId");
		const listed = await call("GET", `/api/workspaces/${workspaceId}/issues`);
		expect(listed.body.issues[0]).not.toHaveProperty("type");
		expect(listed.body.issues[0]).not.toHaveProperty("typeId");
	});

	it("uses open/closed Issue Statuses and has no Status or Template endpoints", async () => {
		await addUser(ada);
		const call = app(ada);
		const { workspaceId } = await workspace(call);

		const issueId = (
			await call("POST", `/api/workspaces/${workspaceId}/issues`, {
				title: "Review me",
				priority: "urgent",
				leadUserId: "ada",
				dueAt: "2026-02-01T00:00:00Z",
				statusId: "00000000-0000-0000-0000-000000000000",
			})
		).body.issue.id as string;
		const created = await call(
			"GET",
			`/api/workspaces/${workspaceId}/issues/${issueId}`,
		);
		expect(created.body.issue).toMatchObject({
			id: issueId,
			status: "open",
			title: "Review me",
		});
		for (const key of ["statusId", "leadUserId", "priority", "dueAt"])
			expect(created.body.issue).not.toHaveProperty(key);
		expect(created.body).not.toHaveProperty("status");
		expect(created.body).not.toHaveProperty("lead");

		const moved = await call(
			"PATCH",
			`/api/workspaces/${workspaceId}/issues/${issueId}`,
			{ status: "closed" },
		);
		expect(moved).toMatchObject({
			status: 200,
			body: {
				issue: { status: "closed" },
				activity: expect.arrayContaining([
					expect.objectContaining({
						kind: "status_changed",
						payload: { from: "open", to: "closed" },
					}),
				]),
			},
		});
		const reopened = await call(
			"PATCH",
			`/api/workspaces/${workspaceId}/issues/${issueId}`,
			{ status: "open" },
		);
		expect(reopened.status).toBe(200);
		expect(reopened.body.issue.status).toBe("open");
		for (const status of ["todo", "doing", "done", "canceled", "active"]) {
			expect(
				await call(
					"PATCH",
					`/api/workspaces/${workspaceId}/issues/${issueId}`,
					{
						status,
					},
				),
			).toEqual({
				status: 422,
				body: { errors: { status: { code: "invalid_status" } } },
			});
			expect(
				await call("POST", `/api/workspaces/${workspaceId}/issues`, {
					title: "Bad status",
					status,
				}),
			).toEqual({
				status: 422,
				body: { errors: { status: { code: "invalid_status" } } },
			});
		}
		await call("PATCH", `/api/workspaces/${workspaceId}/issues/${issueId}`, {
			status: "closed",
		});
		expect(
			(await call("GET", `/api/workspaces/${workspaceId}/issues?status=closed`))
				.body.issues,
		).toEqual([expect.objectContaining({ id: issueId, status: "closed" })]);
		expect(
			(await call("GET", `/api/workspaces/${workspaceId}/issues?status=open`))
				.body.issues,
		).toEqual([]);
		expect(
			await call("GET", `/api/workspaces/${workspaceId}/issues?status=done`),
		).toEqual({
			status: 422,
			body: { errors: { status: { code: "invalid_status" } } },
		});
		expect(
			await call("GET", `/api/workspaces/${workspaceId}/issues?status=active`),
		).toEqual({
			status: 422,
			body: { errors: { status: { code: "invalid_status" } } },
		});

		// the custom Status and Template routes are gone
		for (const [method, path, body] of [
			["GET", `/api/workspaces/${workspaceId}/statuses`, undefined],
			[
				"POST",
				`/api/workspaces/${workspaceId}/statuses`,
				{ name: "Review", type: "active" },
			],
			[
				"PATCH",
				`/api/workspaces/${workspaceId}/statuses/00000000-0000-0000-0000-000000000000`,
				{ name: "Nope" },
			],
			[
				"DELETE",
				`/api/workspaces/${workspaceId}/statuses/00000000-0000-0000-0000-000000000000`,
				undefined,
			],
			["GET", `/api/workspaces/${workspaceId}/issue-templates`, undefined],
			[
				"POST",
				`/api/workspaces/${workspaceId}/issue-templates`,
				{ name: "Crash" },
			],
			[
				"PATCH",
				`/api/workspaces/${workspaceId}/issue-templates/00000000-0000-0000-0000-000000000000`,
				{ name: "Nope" },
			],
			[
				"DELETE",
				`/api/workspaces/${workspaceId}/issue-templates/00000000-0000-0000-0000-000000000000`,
				undefined,
			],
		] as const)
			expect(await call(method, path, body), `${method} ${path}`).toMatchObject(
				{ status: 404 },
			);
	});

	it("adds Issue Participants and links URLs", async () => {
		await addUser(ada);
		await addUser(bob);
		await addAgentRow("faux", "Faux");
		const call = app(ada);
		const { workspaceId } = await workspace(call);
		await call("POST", `/api/workspaces/${workspaceId}/members`, {
			kind: "user",
			email: "bob@x.io",
			role: "editor",
		});
		await call("POST", `/api/workspaces/${workspaceId}/members`, {
			kind: "agent",
			agentId: "faux",
			role: "editor",
		});
		const issueId = (
			await call("POST", `/api/workspaces/${workspaceId}/issues`, {
				title: "Work on it",
			})
		).body.issue.id as string;

		expect(
			await call(
				"POST",
				`/api/workspaces/${workspaceId}/issues/${issueId}/participants`,
				{ actorKind: "user", actorId: "bob" },
			),
		).toMatchObject({ status: 200 });
		expect(
			(await call("GET", `/api/workspaces/${workspaceId}/issues/${issueId}`))
				.body.participants,
		).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ actorId: "bob", name: "Bob" }),
			]),
		);
		expect(
			await call(
				"POST",
				`/api/workspaces/${workspaceId}/issues/${issueId}/participants`,
				{ actorKind: "user", actorId: "cara" },
			),
		).toEqual({
			status: 422,
			body: { errors: { participantIds: { code: "participant_invalid" } } },
		});
		expect(
			(
				await call(
					"DELETE",
					`/api/workspaces/${workspaceId}/issues/${issueId}/participants/user/bob`,
				)
			).status,
		).toBe(200);

		// adding an Agent Participant joins the Issue but creates no execution root and starts nothing
		await call(
			"POST",
			`/api/workspaces/${workspaceId}/issues/${issueId}/participants`,
			{ actorKind: "agent", actorId: "faux" },
		);
		expect(
			(await call("GET", `/api/workspaces/${workspaceId}/issues/${issueId}`))
				.body.executions,
		).toEqual([]);

		// a URL Link on the Issue, through the generic and the convenience route
		const link = await call(
			"POST",
			`/api/workspaces/${workspaceId}/links?subjectKind=issue&subjectId=${issueId}`,
			{ url: "https://example.com/pr/1", title: "PR 1" },
		);
		expect(link.status).toBe(200);
		expect(link.body).toMatchObject({
			subjectKind: "issue",
			subjectId: issueId,
			title: "PR 1",
		});
		expect(
			(
				await call(
					"POST",
					`/api/workspaces/${workspaceId}/issues/${issueId}/links`,
					{ url: "https://example.com/doc" },
				)
			).status,
		).toBe(200);
		expect(
			(
				await call(
					"GET",
					`/api/workspaces/${workspaceId}/links?subjectKind=issue&subjectId=${issueId}`,
				)
			).body,
		).toHaveLength(2);
		expect(
			(
				await call(
					"DELETE",
					`/api/workspaces/${workspaceId}/links/${link.body.id}`,
				)
			).status,
		).toBe(200);
		expect(
			(
				await call(
					"GET",
					`/api/workspaces/${workspaceId}/links?subjectKind=issue&subjectId=${issueId}`,
				)
			).body,
		).toHaveLength(1);
	});

	it("adds an external Link without granting access to the linked resource or this Issue", async () => {
		await addUser(ada);
		await addUser(bob);
		await addUser(cara);
		const call = app(ada);
		const { workspaceId } = await workspace(call);
		const issueId = (
			await call("POST", `/api/workspaces/${workspaceId}/issues`, {
				title: "Pricing draft",
			})
		).body.issue.id as string;
		const bobWorkspace = (
			await app(bob)("POST", "/api/workspaces", { name: "Bob's private work" })
		).body.id as string;
		const bobIssue = (
			await app(bob)("POST", `/api/workspaces/${bobWorkspace}/issues`, {
				title: "Bob's secret issue",
			})
		).body.issue.id as string;

		const added = await call(
			"POST",
			`/api/workspaces/${workspaceId}/issues/${issueId}/links`,
			{
				url: `https://orqestra.example/workspaces/${bobWorkspace}/issues/${bobIssue}`,
				title: "Private issue elsewhere",
			},
		);
		expect(added.status).toBe(200);
		expect(
			(await call("GET", `/api/workspaces/${workspaceId}/issues/${issueId}`))
				.body.links,
		).toEqual([
			expect.objectContaining({
				url: `https://orqestra.example/workspaces/${bobWorkspace}/issues/${bobIssue}`,
				title: "Private issue elsewhere",
			}),
		]);

		// the link is only a reference: neither a non-member nor the editor of this Issue can read it
		expect(
			(
				await app(bob)(
					"GET",
					`/api/workspaces/${workspaceId}/issues/${issueId}`,
				)
			).status,
		).toBe(404);
		expect(
			(
				await app(cara)(
					"GET",
					`/api/workspaces/${workspaceId}/issues/${issueId}`,
				)
			).status,
		).toBe(404);
		expect(
			(await call("GET", `/api/workspaces/${bobWorkspace}/issues/${bobIssue}`))
				.status,
		).toBe(404);
		expect(
			(
				await app(bob)(
					"GET",
					`/api/workspaces/${bobWorkspace}/issues/${bobIssue}`,
				)
			).status,
		).toBe(200);
	});

	it("refuses a client-supplied number on create and update, and returns the allocated number", async () => {
		await addUser(ada);
		const call = app(ada);
		const { workspaceId } = await workspace(call);

		expect(
			await call("POST", `/api/workspaces/${workspaceId}/issues`, {
				title: "Numbered",
				number: 99,
			}),
		).toMatchObject({
			status: 422,
			body: { errors: { number: { code: "invalid" } } },
		});

		const created = await call(
			"POST",
			`/api/workspaces/${workspaceId}/issues`,
			{
				title: "Numbered",
			},
		);
		expect(created).toMatchObject({
			status: 200,
			body: { issue: { number: 1 } },
		});
		const issueId = created.body.issue.id as string;
		expect(
			await call("PATCH", `/api/workspaces/${workspaceId}/issues/${issueId}`, {
				number: 7,
			}),
		).toMatchObject({
			status: 422,
			body: { errors: { number: { code: "invalid" } } },
		});
		expect(
			await call("PATCH", `/api/workspaces/${workspaceId}/issues/${issueId}`, {
				title: "Renamed",
			}),
		).toMatchObject({ status: 200, body: { issue: { number: 1 } } });
		expect(
			(await call("GET", `/api/workspaces/${workspaceId}/issues/${issueId}`))
				.body,
		).toMatchObject({ issue: { number: 1 } });
		expect(
			(await call("GET", `/api/workspaces/${workspaceId}/issues`)).body,
		).toMatchObject({ issues: [expect.objectContaining({ number: 1 })] });
	});

	it("creates an Issue with title, body and Status, and reads it back", async () => {
		await addUser(ada);
		const call = app(ada);
		const { workspaceId } = await workspace(call);

		const created = await call(
			"POST",
			`/api/workspaces/${workspaceId}/issues`,
			{
				title: "Fix the paper",
				body: "A body",
				status: "open",
			},
		);
		expect(created.status).toBe(200);
		const issueId = created.body.issue.id as string;
		expect(issueId).toMatch(/^[0-9a-f-]{36}$/);
		expect(created.body).toMatchObject({
			issue: {
				id: expect.any(String),
				workspaceId,
				title: "Fix the paper",
				body: "A body",
				status: "open",
				createdByKind: "user",
				createdById: "ada",
			},
			participants: [
				expect.objectContaining({
					actorKind: "user",
					actorId: "ada",
					name: "Ada",
				}),
			],
			links: [],
			activity: [
				expect.objectContaining({ kind: "issue_created" }),
				expect.objectContaining({ kind: "issue_participant_added" }),
			],
		});
		expect(created.body.issue).not.toHaveProperty("typeId");
		expect(created.body).not.toHaveProperty("type");
		expect(created.body).not.toHaveProperty("fields");
		// the list shows the Issue with its fixed Status and no Type
		expect(await call("GET", `/api/workspaces/${workspaceId}/issues`)).toEqual({
			status: 200,
			body: {
				issues: [
					expect.objectContaining({
						id: issueId,
						title: "Fix the paper",
						status: "open",
					}),
				],
			},
		});
		expect(
			(await call("GET", `/api/workspaces/${workspaceId}/issues`)).body
				.issues[0],
		).not.toHaveProperty("type");
		// filtering by Status matches the fixed value
		await call("PATCH", `/api/workspaces/${workspaceId}/issues/${issueId}`, {
			status: "closed",
		});
		expect(
			(await call("GET", `/api/workspaces/${workspaceId}/issues?status=closed`))
				.body.issues,
		).toEqual([expect.objectContaining({ id: issueId, status: "closed" })]);
		expect(
			(await call("GET", `/api/workspaces/${workspaceId}/issues?status=open`))
				.body.issues,
		).toEqual([]);

		// the detail is the same read
		expect(
			(await call("GET", `/api/workspaces/${workspaceId}/issues/${issueId}`))
				.body,
		).toMatchObject({ issue: { id: issueId } });
		const detail = await call(
			"GET",
			`/api/workspaces/${workspaceId}/issues/${issueId}`,
		);
		expect(detail.body).not.toHaveProperty("type");
		expect(detail.body).not.toHaveProperty("fields");

		const patched = await call(
			"PATCH",
			`/api/workspaces/${workspaceId}/issues/${issueId}`,
			{ title: "Fix the paper v2" },
		);
		expect(patched).toMatchObject({
			status: 200,
			body: { issue: { title: "Fix the paper v2" } },
		});

		// only the creator or the Owner may delete
		await addUser(bob);
		await call("POST", `/api/workspaces/${workspaceId}/members`, {
			kind: "user",
			email: "bob@x.io",
			role: "editor",
		});
		expect(
			(
				await app(bob)(
					"DELETE",
					`/api/workspaces/${workspaceId}/issues/${issueId}`,
				)
			).status,
		).toBe(403);
		expect(
			(await call("DELETE", `/api/workspaces/${workspaceId}/issues/${issueId}`))
				.status,
		).toBe(200);
		expect(
			(await call("GET", `/api/workspaces/${workspaceId}/issues/${issueId}`))
				.status,
		).toBe(404);
	});

	it("returns each Agent's execution summary with its Conversation id on the Issue detail API", async () => {
		await addUser(ada);
		await addUser(bob);
		await addUser(cara);
		await addAgentRow("faux", "Faux");
		await addAgentRow("other", "Other");
		const call = app(ada);
		const { workspaceId } = await workspace(call);
		await call("POST", `/api/workspaces/${workspaceId}/members`, {
			kind: "user",
			email: "bob@x.io",
			role: "viewer",
		});
		await call("POST", `/api/workspaces/${workspaceId}/members`, {
			kind: "agent",
			agentId: "faux",
			role: "editor",
		});
		await call("POST", `/api/workspaces/${workspaceId}/members`, {
			kind: "agent",
			agentId: "other",
			role: "editor",
		});
		const issueId = (
			await call("POST", `/api/workspaces/${workspaceId}/issues`, {
				title: "Waiting",
			})
		).body.issue.id as string;
		const detailUrl = `/api/workspaces/${workspaceId}/issues/${issueId}`;
		expect((await call("GET", detailUrl)).body.executions).toEqual([]);

		const [first] = await db
			.insert(conversation)
			.values({
				userId: "ada",
				actorId: "ada",
				workspaceId,
				issueId,
				agentId: "faux",
				purpose: "issue_execution",
			})
			.returning({ id: conversation.id });
		const [second] = await db
			.insert(conversation)
			.values({
				userId: "ada",
				actorId: "ada",
				workspaceId,
				issueId,
				agentId: "other",
				purpose: "issue_execution",
			})
			.returning({ id: conversation.id });
		const detail = await call("GET", detailUrl);
		expect(detail.body.executions).toEqual(
			expect.arrayContaining([
				{
					agentId: "faux",
					conversationId: first.id,
					status: "idle",
					awaitingReply: false,
					question: null,
					failure: null,
					stopped: false,
				},
				{
					agentId: "other",
					conversationId: second.id,
					status: "idle",
					awaitingReply: false,
					question: null,
					failure: null,
					stopped: false,
				},
			]),
		);
		expect((await app(bob)("GET", detailUrl)).body.executions).toEqual(
			detail.body.executions,
		);
		expect((await app(cara)("GET", detailUrl)).status).toBe(404);

		await db
			.update(conversation)
			.set({ awaitingReply: true })
			.where(eq(conversation.id, first.id));
		await db.insert(message).values({
			conversationId: first.id,
			authorKind: "agent",
			authorId: "faux",
			message: {
				role: "assistant",
				content: [
					{
						type: "toolCall",
						id: "call-1",
						name: "ask_user",
						arguments: {
							question: "Which one?",
							suggestions: ["Header", "Footer"],
						},
					},
				],
			},
			model: "faux/faux-1",
			thinkingLevel: "off",
		});
		const asked = (await call("GET", detailUrl)).body.executions.find(
			(e: { agentId: string }) => e.agentId === "faux",
		);
		expect(asked).toEqual({
			agentId: "faux",
			conversationId: first.id,
			status: "idle",
			awaitingReply: true,
			question: {
				question: "Which one?",
				suggestions: ["Header", "Footer"],
				messageId: expect.any(Number),
			},
			failure: null,
			stopped: false,
		});
		const otherSummary = (await call("GET", detailUrl)).body.executions.find(
			(e: { agentId: string }) => e.agentId === "other",
		);
		expect(otherSummary.awaitingReply).toBe(false);

		await db
			.update(conversation)
			.set({
				status: "failed",
				failure: "spending_limit",
				awaitingReply: false,
			})
			.where(eq(conversation.id, first.id));
		expect(
			(await call("GET", detailUrl)).body.executions.find(
				(e: { agentId: string }) => e.agentId === "faux",
			),
		).toEqual({
			agentId: "faux",
			conversationId: first.id,
			status: "failed",
			awaitingReply: false,
			question: null,
			failure: "spending_limit",
			stopped: false,
		});
	});

	it("stops an invalidated execution fully when GET Issue settles a revoked Sponsor", async () => {
		await addUser(ada);
		await addUser(bob);
		await addAgentRow("faux", "Faux");
		const call = app(ada);
		const { workspaceId } = await workspace(call);
		await call("POST", `/api/workspaces/${workspaceId}/members`, {
			kind: "user",
			email: "bob@x.io",
			role: "editor",
		});
		await call("POST", `/api/workspaces/${workspaceId}/members`, {
			kind: "agent",
			agentId: "faux",
			role: "editor",
			sponsorUserId: "bob",
		});
		const issueId = (
			await call("POST", `/api/workspaces/${workspaceId}/issues`, {
				title: "Revoke sponsor",
			})
		).body.issue.id as string;
		const detailUrl = `/api/workspaces/${workspaceId}/issues/${issueId}`;
		const serverUrl = "http://127.0.0.1:9/mcp";
		const fake = fakeMcpServer({ era: "modern" });
		fake.tasks.set("task-1", { status: "working" });
		mcpFetch = fake.fetch;
		const server = { name: "Slow", url: serverUrl, headers: {} };
		config.mcpServers = { slow: server };
		config.allMcpServers = { slow: server };
		const [root] = await db
			.insert(conversation)
			.values({
				userId: "ada",
				actorId: "ada",
				workspaceId,
				issueId,
				agentId: "faux",
				purpose: "issue_execution",
				humanEnabled: true,
			})
			.returning({ id: conversation.id });
		const [said] = await db
			.insert(message)
			.values({
				conversationId: root.id,
				message: { role: "user", content: "work", timestamp: 0 },
				model: "faux/faux-1",
				thinkingLevel: "off",
			})
			.returning({ id: message.id });
		await db.insert(backgroundCall).values({
			conversationId: root.id,
			toolCallId: "bg-revoke",
			mcpServerId: "slow",
			toolName: "crunch",
			reference: {
				endpointId: serverUrl,
				generation: "v2",
				taskId: "task-1",
				originalOperation: "tools/call",
			},
			jobId: "job-bg-revoke",
			messageId: said.id,
		});
		await db.insert(timer).values({
			conversationId: root.id,
			note: "check later",
			ringsAt: new Date(Date.now() + 60_000),
			messageId: said.id,
			model: "faux/faux-1",
			thinkingLevel: "off",
		});
		const [child] = await db
			.insert(conversation)
			.values({
				userId: "ada",
				workspaceId,
				issueId,
				parentId: root.id,
				agentId: "faux",
			})
			.returning({ id: conversation.id });
		await db.insert(subagent).values({
			conversationId: child.id,
			toolCallId: "call-sub-revoke",
			number: 1,
			brief: "wait",
			outcome: "queued",
		});

		await call("PATCH", `/api/workspaces/${workspaceId}/members/user/bob`, {
			role: "viewer",
		});
		const detail = await call("GET", detailUrl);
		expect(detail.status).toBe(200);
		expect(detail.body.executions).toEqual([]);
		await waitFor(
			() =>
				Promise.resolve(fake.requests.some((r) => r.method === "tasks/cancel")),
			Boolean,
		);
		const view = await conversations.get("ada", root.id);
		expect(view?.timer).toBeNull();
		expect(view?.backgroundCalls[0]?.status).toBe("cancelled");
		expect(view?.subagents[0]?.outcome).toBe("stopped");
	}, 20_000);

	it("lists each Issue once for the workspace panel with derived progress and keeps personal Work and Inbox scoped", async () => {
		await addUser(ada);
		await addUser(bob);
		await addAgentRow("faux", "Faux");
		await addAgentRow("other", "Other");
		const call = app(ada);
		const { workspaceId } = await workspace(call);
		await call("POST", `/api/workspaces/${workspaceId}/members`, {
			kind: "user",
			email: "bob@x.io",
			role: "editor",
		});
		for (const agentId of ["faux", "other"])
			await call("POST", `/api/workspaces/${workspaceId}/members`, {
				kind: "agent",
				agentId,
				role: "editor",
			});
		const create = async (user: typeof ada, body: Record<string, unknown>) =>
			(await app(user)("POST", `/api/workspaces/${workspaceId}/issues`, body))
				.body.issue as { id: string; number: number };

		// #22: a human draft created by Bob with Ada as Participant
		const draft = await create(bob, {
			title: "Human draft",
			participantIds: [{ actorKind: "user", actorId: "ada" }],
		});
		// #23: a running execution
		const running = await create(ada, { title: "Running export" });
		await db.insert(conversation).values({
			userId: "ada",
			workspaceId,
			issueId: running.id,
			purpose: "issue_execution",
			agentId: "other",
			humanEnabled: true,
			status: "running",
		});
		// #24: two pending Questions from two Agents
		const asked = await create(ada, { title: "CSV has 128 rows" });
		const shared = (
			await db
				.insert(conversation)
				.values({
					userId: "ada",
					workspaceId,
					issueId: asked.id,
					purpose: "issue_comments",
				})
				.returning({ id: conversation.id })
		)[0].id;
		const questions: { agentId: string; messageId: number }[] = [];
		for (const agentId of ["faux", "other"]) {
			const root = (
				await db
					.insert(conversation)
					.values({
						userId: "ada",
						workspaceId,
						issueId: asked.id,
						purpose: "issue_execution",
						agentId,
						humanEnabled: true,
						awaitingReply: true,
					})
					.returning({ id: conversation.id })
			)[0].id;
			const messageId = (
				await db
					.insert(message)
					.values({
						conversationId: shared,
						authorKind: "agent",
						authorId: agentId,
						message: {
							role: "assistant",
							content: [
								{
									type: "toolCall",
									id: `ask-${agentId}`,
									name: "ask_user",
									arguments: { question: `Question from ${agentId}` },
								},
							],
						},
						model: "faux/faux-1",
						thinkingLevel: "off",
					})
					.returning({ id: message.id })
			)[0].id;
			await db.insert(issueQuestion).values({
				workspaceId,
				issueId: asked.id,
				agentId,
				conversationId: root,
				publicMessageId: messageId,
				question: `Question from ${agentId}`,
				suggestions: [],
			});
			questions.push({ agentId, messageId });
		}
		// #25: Bob's own Issue, unrelated to Ada
		const bobOnly = await create(bob, { title: "Bob only" });

		const listed = await call(
			"GET",
			`/api/workspaces/${workspaceId}/issues?related=me&limit=100`,
		);
		expect(listed.status).toBe(200);
		const rows = listed.body.issues as {
			id: string;
			progress: {
				draft: boolean;
				waitingQuestions: number;
				runningAgents: number;
			};
		}[];
		expect(new Set(rows.map((row) => row.id))).toEqual(
			new Set([draft.id, running.id, asked.id]),
		);
		expect(rows.map((row) => row.id)).toHaveLength(3);
		const progress = new Map(rows.map((row) => [row.id, row.progress]));
		expect(progress.get(draft.id)).toEqual(
			expect.objectContaining({ draft: true, waitingQuestions: 0 }),
		);
		expect(progress.get(running.id)).toEqual(
			expect.objectContaining({ draft: false, runningAgents: 1 }),
		);
		expect(progress.get(asked.id)).toEqual(
			expect.objectContaining({ draft: false, waitingQuestions: 2 }),
		);
		expect(
			(
				await app(bob)(
					"GET",
					`/api/workspaces/${workspaceId}/issues?related=me&limit=100`,
				)
			).body.issues.map((row: { id: string }) => row.id),
		).toEqual(expect.arrayContaining([draft.id, bobOnly.id]));
		expect(
			(
				await app(bob)(
					"GET",
					`/api/workspaces/${workspaceId}/issues?related=me&limit=100`,
				)
			).body.issues.some((row: { id: string }) => row.id === asked.id),
		).toBe(false);

		// search applies before the page limit, so an older matching Issue is not lost
		expect(
			(
				await call("GET", `/api/workspaces/${workspaceId}/issues?q=128&limit=1`)
			).body.issues.map((row: { id: string }) => row.id),
		).toEqual([asked.id]);

		// each pending Question keeps its own asking Agent and public reply target
		const page = await call(
			"GET",
			`/api/workspaces/${workspaceId}/issues/${asked.id}/comments`,
		);
		expect(
			page.body.questions
				.map((question: { agentId: string; publicMessageId: number }) => ({
					agentId: question.agentId,
					publicMessageId: question.publicMessageId,
				}))
				.sort((a: { agentId: string }, b: { agentId: string }) =>
					a.agentId.localeCompare(b.agentId),
				),
		).toEqual(
			questions
				.map((item) => ({
					agentId: item.agentId,
					publicMessageId: item.messageId,
				}))
				.sort((a, b) => a.agentId.localeCompare(b.agentId)),
		);
		const commentIds = new Set(
			page.body.comments.map((comment: { id: number }) => comment.id),
		);
		for (const question of questions)
			expect(commentIds.has(question.messageId)).toBe(true);

		// a draft is recoverable through kind=draft but never counted as needing me
		const needsMe = await call("GET", "/api/work?category=needs_me");
		expect(
			needsMe.body.items.some(
				(item: { kind: string; issueId: string | null }) =>
					item.kind === "draft" && item.issueId === draft.id,
			),
		).toBe(false);
		const drafts = await call("GET", "/api/work?kind=draft");
		expect(
			drafts.body.items.map((item: { kind: string; id: string }) => [
				item.kind,
				item.id,
			]),
		).toContainEqual(["draft", draft.id]);

		// Bob's Inbox neither shows Ada's reminders nor counts them as his
		const adaInbox = await call("GET", "/api/inbox");
		expect(adaInbox.body.items.length).toBeGreaterThan(0);
		expect((await app(bob)("GET", "/api/inbox")).body.items).toEqual([]);
	}, 20_000);

	it("posts Issue comments, enforces roles and replies, and wakes the Agent", async () => {
		await addUser(ada);
		await addUser(bob);
		await addAgentRow("faux", "Faux");
		const call = app(ada);
		const { workspaceId } = await workspace(call);
		await call("POST", `/api/workspaces/${workspaceId}/members`, {
			kind: "user",
			email: "bob@x.io",
			role: "viewer",
		});
		await call("POST", `/api/workspaces/${workspaceId}/members`, {
			kind: "agent",
			agentId: "faux",
			role: "editor",
		});
		const issueId = (
			await call("POST", `/api/workspaces/${workspaceId}/issues`, {
				title: "Discuss",
			})
		).body.issue.id as string;
		const detailUrl = `/api/workspaces/${workspaceId}/issues/${issueId}`;
		const comments = `${detailUrl}/comments`;

		// reading an Issue with no comments creates nothing; a non-Member reads as missing
		expect(await call("GET", comments)).toMatchObject({
			status: 200,
			body: { conversationId: null, executions: [], comments: [] },
		});
		expect((await app(cara)("GET", comments)).status).toBe(404);

		// the first @ comment creates the execution root and its first reply
		stopWorker?.();
		stopWorker = await conversations.serveRuns(async (run) => {
			const last = run.transcript.messages.at(-1)?.message;
			const input = last?.role === "user" ? JSON.stringify(last.content) : "";
			await run.save(
				fauxAssistantMessage(input.includes("look") ? "woken reply" : "on it"),
			);
			await run.finish();
		});
		const started = await mentionAgent(
			call,
			workspaceId,
			issueId,
			"faux",
			"@faux start",
			"comment-issue-start",
		);
		const executionId = started.targets[0].conversationId;
		const conversationId = started.conversationId;
		await waitFor(
			async () => (await app(bob)("GET", comments)).body,
			(body) => body.comments.some((c: { text: string }) => c.text === "on it"),
		);
		const first = await call("POST", comments, {
			text: "hello @bob",
			mentions: [{ actorKind: "user", actorId: "bob" }],
		});
		expect(first.status).toBe(200);
		expect(first.body.conversationId).toBe(conversationId);
		expect(typeof first.body.id).toBe("number");
		// a Viewer reads what the Editor wrote
		const read = await app(bob)("GET", comments);
		expect(read.status).toBe(200);
		expect(read.body).toMatchObject({
			conversationId,
			executions: [
				expect.objectContaining({
					agentId: "faux",
					name: "faux",
					conversationId: executionId,
				}),
			],
			comments: expect.arrayContaining([
				expect.objectContaining({
					id: first.body.id,
					authorKind: "user",
					authorId: "ada",
					replyToId: null,
					mentions: [{ actorKind: "user", actorId: "bob" }],
				}),
			]),
		});

		// a reply goes one level; a reply to a reply is refused
		const reply = await call("POST", comments, {
			text: "reply",
			replyToId: first.body.id,
		});
		expect(reply.status).toBe(200);
		expect(
			await call("POST", comments, {
				text: "too deep",
				replyToId: reply.body.id,
			}),
		).toEqual({
			status: 422,
			body: { errors: { replyToId: { code: "reply_depth" } } },
		});
		// a Viewer writes nothing
		expect(await app(bob)("POST", comments, { text: "viewer" })).toMatchObject({
			status: 403,
		});

		// an attachment, then an @agent comment wakes the Agent and its reply is a comment
		const raw = createApp({
			config: createCapabilities(db, memoryStore().store),
			session: async () => ({ user: ada, cookies: [] }),
			auth: () => new Response(),
			conversations,
		});
		const uploaded = await raw.handle(
			new Request(
				`http://localhost/api/conversations/${conversationId}/uploads?name=report.txt`,
				{ method: "POST", body: new TextEncoder().encode("hello") },
			),
		);
		const { name } = (await uploaded.json()) as { name: string };
		const woken = await call("POST", comments, {
			text: "@faux look",
			mentions: [{ actorKind: "agent", actorId: "faux" }],
			attachments: [name],
		});
		expect(woken.status).toBe(200);
		const page = await waitFor(
			async () => (await app(bob)("GET", comments)).body,
			(body) =>
				body.comments.some(
					(comment: { text: string }) => comment.text === "woken reply",
				),
		);
		expect(
			page.comments.find(
				(comment: { text: string }) => comment.text === "woken reply",
			),
		).toMatchObject({ authorId: "faux", text: "woken reply" });
		expect(
			page.comments.find(
				(comment: { id: number }) => comment.id === woken.body.id,
			),
		).toMatchObject({
			authorKind: "user",
			authorId: "ada",
			attachments: [expect.objectContaining({ name: "report.txt" })],
		});

		// an archived Workspace keeps its comments readable and refuses new ones
		expect(
			(await call("POST", `/api/workspaces/${workspaceId}/archive`)).status,
		).toBe(200);
		expect((await app(bob)("GET", comments)).status).toBe(200);
		expect(await call("POST", comments, { text: "after archive" })).toEqual({
			status: 409,
			body: { errors: { workspace: { code: "archived" } } },
		});
	}, 15_000);

	it("reads one exact public comment by id through the API and keeps its reply relation and scope", async () => {
		await addUser(ada);
		await addUser(bob);
		await addUser(cara);
		const call = app(ada);
		const { workspaceId } = await workspace(call);
		await call("POST", `/api/workspaces/${workspaceId}/members`, {
			kind: "user",
			email: "bob@x.io",
			role: "viewer",
		});
		const issueId = (
			await call("POST", `/api/workspaces/${workspaceId}/issues`, {
				title: "Exact API reads",
			})
		).body.issue.id as string;
		const comments = `/api/workspaces/${workspaceId}/issues/${issueId}/comments`;
		const root = await call("POST", comments, { text: "same text" });
		const sameText = await call("POST", comments, { text: "same text" });
		const reply = await call("POST", comments, {
			text: "reply text",
			replyToId: root.body.id,
		});
		const otherIssueId = (
			await call("POST", `/api/workspaces/${workspaceId}/issues`, {
				title: "Other Issue",
			})
		).body.issue.id as string;
		const other = await call(
			"POST",
			`/api/workspaces/${workspaceId}/issues/${otherIssueId}/comments`,
			{ text: "elsewhere" },
		);
		expect(root.status).toBe(200);
		expect(sameText.status).toBe(200);
		expect(reply.status).toBe(200);

		// a Viewer reads one exact comment with its reply target
		const exact = await app(bob)(
			"GET",
			`${comments}?commentId=${reply.body.id}`,
		);
		expect(exact.status).toBe(200);
		expect(exact.body.comments).toHaveLength(1);
		expect(exact.body.comments[0]).toMatchObject({
			id: reply.body.id,
			authorKind: "user",
			authorId: "ada",
			text: "reply text",
			replyToId: root.body.id,
		});
		expect(exact.body.next).toBeUndefined();
		const exactSameText = await app(bob)(
			"GET",
			`${comments}?commentId=${root.body.id}`,
		);
		expect(
			exactSameText.body.comments.map((c: { id: number }) => c.id),
		).toEqual([root.body.id]);

		// mixing id and cursor is a clear validation error
		expect(
			await call(
				"GET",
				`${comments}?commentId=${reply.body.id}&cursor=${reply.body.id}`,
			),
		).toEqual({
			status: 422,
			body: { errors: { cursor: { code: "invalid" } } },
		});
		// another Issue's comment, an unknown id and a non-Member are unavailable
		for (const [requester, id] of [
			[call, other.body.id],
			[call, other.body.id + 10_000],
			[app(cara), reply.body.id],
		] as const)
			expect(
				(await requester("GET", `${comments}?commentId=${id}`)).status,
			).toBe(404);
		// ordinary viewing and comments created no execution
		expect(
			(await call("GET", `/api/workspaces/${workspaceId}/issues/${issueId}`))
				.body.executions,
		).toEqual([]);
		// after the Issue (and its shared comments) is deleted the original is unavailable
		expect(
			(await call("DELETE", `/api/workspaces/${workspaceId}/issues/${issueId}`))
				.status,
		).toBe(200);
		expect(
			(await call("GET", `${comments}?commentId=${reply.body.id}`)).status,
		).toBe(404);
	}, 15_000);

	it("starts an Agent from the first @ comment on a fresh Issue and continues the same execution with a fresh context on the next one", async () => {
		await addUser(ada);
		await addAgentRow("faux", "Faux");
		const call = app(ada);
		const { workspaceId } = await workspace(call);
		await call("POST", `/api/workspaces/${workspaceId}/members`, {
			kind: "agent",
			agentId: "faux",
			role: "editor",
		});
		const issueId = (
			await call("POST", `/api/workspaces/${workspaceId}/issues`, {
				title: "Mention directly",
			})
		).body.issue.id as string;
		const detailUrl = `/api/workspaces/${workspaceId}/issues/${issueId}`;
		const commentsUrl = `${detailUrl}/comments`;
		expect((await call("GET", detailUrl)).body.executions).toEqual([]);
		const runs: {
			conversationId: string;
			inputs: RunHandle["inputs"];
			messages: unknown[];
		}[] = [];
		stopWorker?.();
		stopWorker = await conversations.serveRuns(async (run) => {
			const index = runs.length;
			runs.push({
				conversationId: run.conversationId,
				inputs: run.inputs,
				messages: run.transcript.messages.map((row) => row.message),
			});
			await run.save(fauxAssistantMessage(`reply-${index}`));
			await run.finish();
		});
		const first = await call("POST", commentsUrl, {
			submissionId: "first-mention",
			text: "@faux 看一下导出多了哪几行",
			mentions: [{ actorKind: "agent", actorId: "faux" }],
		});
		expect(first.status).toBe(200);
		expect(first.body.id).toEqual(expect.any(Number));
		expect(first.body.conversationId).toEqual(expect.any(String));
		expect(first.body.targets).toHaveLength(1);
		expect(first.body.targets[0]).toMatchObject({
			agentId: "faux",
			started: true,
			woken: true,
		});
		const executionId = first.body.targets[0].conversationId as string;
		expect(executionId).toEqual(expect.any(String));
		const page = await waitFor(
			async () => (await call("GET", commentsUrl)).body,
			(body) =>
				body.comments.some((c: { text: string }) => c.text === "reply-0"),
		);
		expect(
			page.comments.filter(
				(c: { text: string }) => c.text === "@faux 看一下导出多了哪几行",
			),
		).toHaveLength(1);
		expect(page.executions).toEqual([
			expect.objectContaining({
				agentId: "faux",
				conversationId: executionId,
			}),
		]);
		expect(runs).toHaveLength(1);
		expect(runs[0].conversationId).toBe(executionId);
		expect(runs[0].inputs).toHaveLength(1);
		expect(runs[0].inputs[0].source).toMatchObject({
			kind: "human_comment",
			authority: "human",
			authorKind: "user",
			authorId: "ada",
			publicMessageId: first.body.id,
			publicReplyToId: null,
		});
		const firstRequest = JSON.stringify(runs[0].messages);
		expect(firstRequest).toContain("看一下导出多了哪几行");
		expect(firstRequest).not.toContain("invited you to participate");
		const detail = await call("GET", detailUrl);
		expect(detail.body.participants).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ actorKind: "agent", actorId: "faux" }),
			]),
		);

		const second = await call("POST", commentsUrl, {
			submissionId: "second-mention",
			text: "@faux 再核对一下",
			mentions: [{ actorKind: "agent", actorId: "faux" }],
		});
		expect(second.status).toBe(200);
		expect(second.body.targets).toMatchObject([
			{
				agentId: "faux",
				conversationId: executionId,
				started: false,
				woken: true,
			},
		]);
		await waitFor(
			async () => (await call("GET", commentsUrl)).body,
			(body) =>
				body.comments.some((c: { text: string }) => c.text === "reply-1"),
		);
		expect(runs).toHaveLength(2);
		expect(runs[1].conversationId).toBe(executionId);
		expect(runs[1].inputs).toHaveLength(1);
		expect(runs[1].inputs[0].source).toMatchObject({
			kind: "human_comment",
			publicMessageId: second.body.id,
		});
		const secondRequest = JSON.stringify(runs[1].messages);
		expect(secondRequest).toContain("再核对一下");
		expect(secondRequest).not.toContain("看一下导出多了哪几行");
		expect((await call("GET", detailUrl)).body.executions).toHaveLength(1);
	}, 20_000);

	it("deduplicates one comment submission, keeps two intentional sends, and shares one execution root across concurrent first requests", async () => {
		await addUser(ada);
		await addAgentRow("faux", "Faux");
		await addAgentRow("other", "Other");
		const call = app(ada);
		const { workspaceId } = await workspace(call);
		for (const agentId of ["faux", "other"])
			expect(
				(
					await call("POST", `/api/workspaces/${workspaceId}/members`, {
						kind: "agent",
						agentId,
						role: "editor",
					})
				).status,
			).toBe(200);
		const issueId = async (title: string) =>
			(
				await call("POST", `/api/workspaces/${workspaceId}/issues`, {
					title,
				})
			).body.issue.id as string;
		const issueA = await issueId("Same submission");
		const issueB = await issueId("Concurrent first requests");
		const runs = new Map<string, number>();
		const received: string[] = [];
		stopWorker?.();
		stopWorker = await conversations.serveRuns(async (run) => {
			for (const row of run.transcript.messages) {
				const message = row.message as { role?: string; content?: unknown };
				if (message.role === "user")
					received.push(JSON.stringify(message.content));
			}
			runs.set(run.conversationId, (runs.get(run.conversationId) ?? 0) + 1);
			await run.save(fauxAssistantMessage("ok"));
			await run.finish();
		});

		const urlA = `/api/workspaces/${workspaceId}/issues/${issueA}/comments`;
		const body = {
			submissionId: "retry-one",
			text: "@faux one",
			mentions: [{ actorKind: "agent", actorId: "faux" }],
		};
		const [first, second] = await Promise.all([
			call("POST", urlA, body),
			call("POST", urlA, body),
		]);
		expect(first.status).toBe(200);
		expect(first.body.id).toEqual(expect.any(Number));
		expect(first.body.targets).toHaveLength(1);
		expect(first.body.targets[0]).toMatchObject({
			agentId: "faux",
			started: true,
			woken: true,
		});
		expect(second.body).toEqual(first.body);
		expect((await call("POST", urlA, body)).body).toEqual(first.body);
		const conversationA = first.body.targets[0].conversationId as string;
		await waitFor(
			async () => runs.get(conversationA) ?? 0,
			(count) => count >= 1,
		);
		await new Promise((resolve) => setTimeout(resolve, 100));
		expect(runs.get(conversationA)).toBe(1);
		expect(
			(await call("GET", urlA)).body.comments.filter(
				(comment: { text: string }) => comment.text === "@faux one",
			),
		).toHaveLength(1);
		expect(received.filter((text) => text.includes("@faux one"))).toHaveLength(
			1,
		);

		const intentional = await call("POST", urlA, {
			...body,
			submissionId: "retry-two",
		});
		expect(intentional.status).toBe(200);
		expect(intentional.body.id).not.toBe(first.body.id);
		expect(intentional.body.targets[0]).toMatchObject({
			agentId: "faux",
			conversationId: conversationA,
			started: false,
			woken: true,
		});
		await waitFor(
			async () => received.filter((text) => text.includes("@faux one")).length,
			(count) => count >= 2,
		);
		expect(
			(await call("GET", urlA)).body.comments.filter(
				(comment: { text: string }) => comment.text === "@faux one",
			),
		).toHaveLength(2);
		expect(
			(await call("GET", `/api/workspaces/${workspaceId}/issues/${issueA}`))
				.body.executions,
		).toHaveLength(1);

		const urlB = `/api/workspaces/${workspaceId}/issues/${issueB}/comments`;
		const bodyA = {
			submissionId: "co-a",
			text: "@other first request",
			mentions: [{ actorKind: "agent", actorId: "other" }],
		};
		const bodyB = {
			submissionId: "co-b",
			text: "@other second request",
			mentions: [{ actorKind: "agent", actorId: "other" }],
		};
		const [a, b] = await Promise.all([
			call("POST", urlB, bodyA),
			call("POST", urlB, bodyB),
		]);
		expect(a.status).toBe(200);
		expect(b.status).toBe(200);
		expect(a.body.targets[0].conversationId).toBe(
			b.body.targets[0].conversationId,
		);
		expect(
			[a.body.targets[0].started, b.body.targets[0].started].sort(),
		).toEqual([false, true]);
		await waitFor(
			async () =>
				received.some((text) => text.includes("first request")) &&
				received.some((text) => text.includes("second request")),
			Boolean,
		);
		expect(
			received.filter((text) => text.includes("first request")),
		).toHaveLength(1);
		expect(
			received.filter((text) => text.includes("second request")),
		).toHaveLength(1);
		expect(
			(await call("GET", `/api/workspaces/${workspaceId}/issues/${issueB}`))
				.body.executions,
		).toHaveLength(1);
		expect((await call("POST", urlB, bodyA)).body).toEqual(a.body);
		expect((await call("POST", urlB, bodyB)).body).toEqual(b.body);

		// one comment can mention several Agents, and repeating a mention delivers once per target
		const issueC = await issueId("Two targets");
		const urlC = `/api/workspaces/${workspaceId}/issues/${issueC}/comments`;
		const multi = await call("POST", urlC, {
			submissionId: "multi-target",
			text: "@faux @other @faux both check",
			mentions: [
				{ actorKind: "agent", actorId: "faux" },
				{ actorKind: "agent", actorId: "other" },
				{ actorKind: "agent", actorId: "faux" },
			],
		});
		expect(multi.status).toBe(200);
		expect(multi.body.targets).toHaveLength(2);
		expect(
			multi.body.targets
				.map((target: { agentId: string }) => target.agentId)
				.sort(),
		).toEqual(["faux", "other"]);
		expect(
			multi.body.targets.every(
				(target: { started: boolean; woken: boolean }) =>
					target.started && target.woken,
			),
		).toBe(true);
		await waitFor(
			async () => received.filter((text) => text.includes("both check")).length,
			(count) => count >= 2,
		);
		expect(received.filter((text) => text.includes("both check"))).toHaveLength(
			2,
		);
		const pageC = await call("GET", urlC);
		const multiComments = pageC.body.comments.filter(
			(comment: { text: string }) =>
				comment.text === "@faux @other @faux both check",
		);
		expect(multiComments).toHaveLength(1);
		expect(multiComments[0].mentions).toHaveLength(2);
		expect(pageC.body.executions).toHaveLength(2);
	}, 20_000);

	it("queues an @ mention while the execution waits for an answer without clearing the Question or resetting budget", async () => {
		await addUser(ada);
		await addAgentRow("faux", "Faux");
		const call = app(ada);
		const { workspaceId } = await workspace(call);
		await call("POST", `/api/workspaces/${workspaceId}/members`, {
			kind: "agent",
			agentId: "faux",
			role: "editor",
		});
		const issueId = (
			await call("POST", `/api/workspaces/${workspaceId}/issues`, {
				title: "Already waiting",
			})
		).body.issue.id as string;
		const detailUrl = `/api/workspaces/${workspaceId}/issues/${issueId}`;
		const commentsUrl = `${detailUrl}/comments`;
		let runs = 0;
		stopWorker?.();
		stopWorker = await conversations.serveRuns(async (run) => {
			runs++;
			if (runs === 1) {
				await run.save(
					fauxAssistantMessage(
						fauxToolCall("ask_user", {
							question: "Which option?",
							suggestions: ["A", "B"],
						}),
					),
				);
				await run.finish(undefined, { question: true });
			} else {
				await run.save(fauxAssistantMessage(`reply-${runs}`));
				await run.finish();
			}
		});
		const first = await mentionAgent(
			call,
			workspaceId,
			issueId,
			"faux",
			"@faux ask",
			"pending-start",
		);
		const conversationId = first.targets[0].conversationId;
		await waitFor(
			async () => (await call("GET", detailUrl)).body,
			(body) =>
				body.executions.some(
					(execution: {
						awaitingReply: boolean;
						question?: { question: string };
					}) =>
						execution.awaitingReply &&
						execution.question?.question === "Which option?",
				),
		);
		await db
			.update(conversation)
			.set({ subagentsSinceUser: 5, timerRingsSinceUser: 2 })
			.where(eq(conversation.id, conversationId));

		const repeat = await call("POST", commentsUrl, {
			submissionId: "pending-mention-2",
			text: "@faux check",
			mentions: [{ actorKind: "agent", actorId: "faux" }],
		});
		expect(repeat.status).toBe(200);
		expect(repeat.body.targets).toEqual([
			{
				agentId: "faux",
				conversationId,
				started: false,
				woken: false,
			},
		]);
		const replay = await call("POST", commentsUrl, {
			submissionId: "pending-mention-2",
			text: "@faux check",
			mentions: [{ actorKind: "agent", actorId: "faux" }],
		});
		expect(replay.body).toEqual(repeat.body);
		await new Promise((resolve) => setTimeout(resolve, 150));
		expect(runs).toBe(1);
		const detail = await call("GET", detailUrl);
		expect(detail.body.executions).toEqual([
			expect.objectContaining({
				agentId: "faux",
				conversationId,
				awaitingReply: true,
				question: expect.objectContaining({ question: "Which option?" }),
			}),
		]);
		const page = await call("GET", commentsUrl);
		expect(
			page.body.comments.filter(
				(comment: { text: string }) => comment.text === "@faux check",
			),
		).toHaveLength(1);
		expect(
			page.body.questions.filter(
				(question: { status: string }) => question.status === "pending",
			),
		).toHaveLength(1);
		const [budget] = await db
			.select({
				subagentsSinceUser: conversation.subagentsSinceUser,
				timerRingsSinceUser: conversation.timerRingsSinceUser,
			})
			.from(conversation)
			.where(eq(conversation.id, conversationId));
		expect(budget).toEqual({
			subagentsSinceUser: 5,
			timerRingsSinceUser: 2,
		});
	}, 20_000);

	it("resumes a stopped execution from a later @ comment and refuses a removed Agent Member", async () => {
		await addUser(ada);
		await addAgentRow("faux", "Faux");
		const call = app(ada);
		const { workspaceId } = await workspace(call);
		await call("POST", `/api/workspaces/${workspaceId}/members`, {
			kind: "agent",
			agentId: "faux",
			role: "editor",
		});
		const issueId = (
			await call("POST", `/api/workspaces/${workspaceId}/issues`, {
				title: "Stop and resume",
			})
		).body.issue.id as string;
		const detailUrl = `/api/workspaces/${workspaceId}/issues/${issueId}`;
		const commentsUrl = `${detailUrl}/comments`;
		let runs = 0;
		stopWorker?.();
		stopWorker = await conversations.serveRuns(async (run) => {
			runs++;
			await run.save(fauxAssistantMessage(`run-${runs}`));
			await run.finish();
		});
		const first = await mentionAgent(
			call,
			workspaceId,
			issueId,
			"faux",
			"@faux first",
			"resume-first",
		);
		const conversationId = first.targets[0].conversationId;
		await waitFor(
			async () => (await call("GET", commentsUrl)).body,
			(body) => body.comments.some((c: { text: string }) => c.text === "run-1"),
		);
		expect(
			(await call("POST", `${detailUrl}/executions/${conversationId}/stop`))
				.status,
		).toBe(200);
		await waitFor(
			async () => (await call("GET", detailUrl)).body,
			(body) =>
				body.executions.some(
					(execution: { conversationId: string; stopped: boolean }) =>
						execution.conversationId === conversationId && execution.stopped,
				),
		);
		const resumed = await mentionAgent(
			call,
			workspaceId,
			issueId,
			"faux",
			"@faux resume now",
			"resume-second",
		);
		expect(resumed.targets).toEqual([
			{
				agentId: "faux",
				conversationId,
				started: false,
				woken: true,
			},
		]);
		await waitFor(
			async () => (await call("GET", commentsUrl)).body,
			(body) => body.comments.some((c: { text: string }) => c.text === "run-2"),
		);
		expect(runs).toBe(2);
		const active = await call("GET", detailUrl);
		expect(active.body.executions).toEqual([
			expect.objectContaining({
				agentId: "faux",
				conversationId,
				stopped: false,
			}),
		]);

		expect(
			(
				await call(
					"DELETE",
					`/api/workspaces/${workspaceId}/members/agent/faux`,
				)
			).status,
		).toBe(200);
		const removed = await call("POST", commentsUrl, {
			submissionId: "after-removal",
			text: "@faux are you still here",
			mentions: [{ actorKind: "agent", actorId: "faux" }],
		});
		expect(removed).toEqual({
			status: 422,
			body: { errors: { agentId: { code: "agent_not_pickable" } } },
		});
		expect(
			(await call("GET", commentsUrl)).body.comments.some(
				(comment: { text: string }) =>
					comment.text === "@faux are you still here",
			),
		).toBe(false);
		expect(runs).toBe(2);
	}, 20_000);

	it("refuses @ mentions for closed, archived, viewer, lost sponsor, unavailable, over-limit and partial-invalid cases without leaving work", async () => {
		await addUser(ada);
		await addUser(bob);
		await addUser(cara);
		await addAgentRow("faux", "Faux");
		await addAgentRow("other", "Other");
		const call = app(ada);
		const { workspaceId } = await workspace(call);
		await call("POST", `/api/workspaces/${workspaceId}/members`, {
			kind: "user",
			email: "bob@x.io",
			role: "editor",
		});
		await call("POST", `/api/workspaces/${workspaceId}/members`, {
			kind: "user",
			email: "cara@x.io",
			role: "viewer",
		});
		await call("POST", `/api/workspaces/${workspaceId}/members`, {
			kind: "agent",
			agentId: "faux",
			role: "editor",
		});
		await call("POST", `/api/workspaces/${workspaceId}/members`, {
			kind: "agent",
			agentId: "other",
			role: "editor",
			sponsorUserId: "bob",
		});
		const issueId = (
			await call("POST", `/api/workspaces/${workspaceId}/issues`, {
				title: "Guarded mention",
			})
		).body.issue.id as string;
		const detailUrl = `/api/workspaces/${workspaceId}/issues/${issueId}`;
		const commentsUrl = `${detailUrl}/comments`;
		let runs = 0;
		stopWorker?.();
		stopWorker = await conversations.serveRuns(async () => {
			runs++;
		});
		const mention = (submissionId: string, agentIds: string[], user = ada) =>
			app(user)("POST", commentsUrl, {
				submissionId,
				text: `${agentIds.map((id) => `@${id}`).join(" ")} ping`,
				mentions: agentIds.map((actorId) => ({
					actorKind: "agent",
					actorId,
				})),
			});

		expect(await mention("viewer", ["faux"], cara)).toEqual({
			status: 403,
			body: { errors: { workspace: { code: "forbidden" } } },
		});
		expect(
			await app({
				id: "stranger",
				name: "Stranger",
				email: "stranger@x.io",
				admin: false,
			})("POST", commentsUrl, {
				submissionId: "stranger",
				text: "@faux ping",
				mentions: [{ actorKind: "agent", actorId: "faux" }],
			}),
		).toEqual({
			status: 404,
			body: { errors: { workspace: { code: "not_found" } } },
		});

		await call("PATCH", detailUrl, { status: "closed" });
		expect(await mention("closed", ["faux"])).toEqual({
			status: 409,
			body: { errors: { status: { code: "issue_closed" } } },
		});
		await call("PATCH", detailUrl, { status: "open" });

		expect(await mention("missing", ["ghost"])).toEqual({
			status: 422,
			body: { errors: { agentId: { code: "agent_not_pickable" } } },
		});
		expect(await mention("partial", ["faux", "ghost"])).toEqual({
			status: 422,
			body: { errors: { agentId: { code: "agent_not_pickable" } } },
		});

		const originalAgents = config.agents;
		config.agents = originalAgents.filter((item) => item.id !== "faux");
		try {
			expect(await mention("offline", ["faux"])).toEqual({
				status: 422,
				body: { errors: { agentId: { code: "agent_offline" } } },
			});
		} finally {
			config.agents = originalAgents;
		}

		await call("PATCH", `/api/workspaces/${workspaceId}/members/user/bob`, {
			role: "viewer",
		});
		expect(await mention("lost-sponsor", ["other"])).toEqual({
			status: 422,
			body: { errors: { agentId: { code: "agent_offline" } } },
		});
		await call("PATCH", `/api/workspaces/${workspaceId}/members/user/bob`, {
			role: "editor",
		});

		await db.execute(
			`update "user" set spending_limit = '{"mode":"limited","usd":0}'::jsonb where id = 'bob'`,
		);
		expect(await mention("limit", ["other"])).toEqual({
			status: 422,
			body: { errors: { agentId: { code: "spending_limit_reached" } } },
		});
		expect(runs).toBe(0);
		expect((await call("GET", detailUrl)).body.executions).toEqual([]);
		expect((await call("GET", commentsUrl)).body.comments).toEqual([]);

		await call("POST", `/api/workspaces/${workspaceId}/archive`);
		expect(await mention("archived", ["faux"])).toEqual({
			status: 409,
			body: { errors: { workspace: { code: "archived" } } },
		});
	}, 20_000);

	it("starts no Agent from creation, ordinary comments, edits, adding a Participant or a plain @ name, and starts or continues on a real @ mention", async () => {
		await addUser(ada);
		await addUser(bob);
		await addAgentRow("faux", "Faux");
		await addAgentRow("other", "Other");
		const call = app(ada);
		const { workspaceId } = await workspace(call);
		await call("POST", `/api/workspaces/${workspaceId}/members`, {
			kind: "user",
			email: "bob@x.io",
			role: "editor",
		});
		for (const agentId of ["faux", "other"])
			await call("POST", `/api/workspaces/${workspaceId}/members`, {
				kind: "agent",
				agentId,
				role: "editor",
			});
		const runs = new Map<string, number>();
		stopWorker?.();
		stopWorker = await conversations.serveRuns(async (run) => {
			const count = (runs.get(run.conversationId) ?? 0) + 1;
			runs.set(run.conversationId, count);
			await run.save(fauxAssistantMessage(`answer ${count}`));
			await run.finish();
		});
		const created = await call(
			"POST",
			`/api/workspaces/${workspaceId}/issues`,
			{
				title: "Quiet issue",
				body: "Initial body",
				participantIds: [{ actorKind: "agent", actorId: "faux" }],
			},
		);
		expect(created.status).toBe(200);
		const issueId = created.body.issue.id as string;
		const detailUrl = `/api/workspaces/${workspaceId}/issues/${issueId}`;
		const commentsUrl = `${detailUrl}/comments`;
		expect((await call("GET", detailUrl)).body.executions).toEqual([]);

		const quietBaseline = (await call("GET", detailUrl)).body.issue.bodyVersion;
		expect(
			(
				await call("PATCH", detailUrl, {
					title: "Quiet issue edited",
					body: "Edited body",
					bodyVersion: quietBaseline,
				})
			).status,
		).toBe(200);
		expect(
			(await call("POST", commentsUrl, { text: "An ordinary comment" })).status,
		).toBe(200);
		expect(
			(
				await call("POST", commentsUrl, {
					text: "A body name @Faux is not a member mention",
				})
			).status,
		).toBe(200);
		expect(
			(
				await call("POST", commentsUrl, {
					text: "hello @bob",
					mentions: [{ actorKind: "user", actorId: "bob" }],
				})
			).status,
		).toBe(200);
		expect(
			(
				await call("POST", `${detailUrl}/participants`, {
					actorKind: "agent",
					actorId: "other",
				})
			).status,
		).toBe(200);
		await call("PATCH", detailUrl, { status: "closed" });
		await call("PATCH", detailUrl, { status: "open" });
		await new Promise((resolve) => setTimeout(resolve, 150));
		expect(runs.size).toBe(0);
		const before = await call("GET", detailUrl);
		expect(before.body.executions).toEqual([]);
		expect(
			(await call("GET", commentsUrl)).body.comments.some(
				(comment: { text: string }) => comment.text === "An ordinary comment",
			),
		).toBe(true);

		const started = await mentionAgent(
			call,
			workspaceId,
			issueId,
			"faux",
			"@Faux start",
			"wake-mention",
		);
		const conversationId = started.targets[0].conversationId;
		await waitFor(
			async () => (await call("GET", commentsUrl)).body,
			(body) =>
				body.comments.some(
					(comment: { text: string }) => comment.text === "answer 1",
				),
		);
		expect(runs.get(conversationId)).toBe(1);
		expect(
			(
				await call("POST", commentsUrl, {
					submissionId: "wake-follow-up",
					text: "@Faux follow up",
					mentions: [{ actorKind: "agent", actorId: "faux" }],
				})
			).status,
		).toBe(200);
		await waitFor(
			async () => (await call("GET", commentsUrl)).body,
			(body) =>
				body.comments.some(
					(comment: { text: string }) => comment.text === "answer 2",
				),
		);
		expect(runs.get(conversationId)).toBe(2);
		const after = await call("GET", detailUrl);
		expect(after.body.executions).toEqual([
			expect.objectContaining({
				agentId: "faux",
				conversationId,
			}),
		]);
	}, 20_000);

	it("shares selected conversation text into an existing Issue without starting an Agent", async () => {
		await addUser(ada);
		const call = app(ada);
		const { workspaceId } = await workspace(call);
		await call("POST", `/api/workspaces/${workspaceId}/members`, {
			kind: "agent",
			agentId: "faux",
			role: "editor",
		});
		const issueId = (
			await call("POST", `/api/workspaces/${workspaceId}/issues`, {
				title: "Share target",
			})
		).body.issue.id as string;
		const detailUrl = `/api/workspaces/${workspaceId}/issues/${issueId}`;
		const commentsUrl = `${detailUrl}/comments`;
		let runs = 0;
		stopWorker?.();
		stopWorker = await conversations.serveRuns(async (run) => {
			runs++;
			await run.save(fauxAssistantMessage("ok"));
			await run.finish();
		});
		const [personal] = await db
			.insert(conversation)
			.values({ userId: "ada", actorId: "ada" })
			.returning({ id: conversation.id });
		const [source] = await db
			.insert(message)
			.values({
				conversationId: personal.id,
				authorKind: "user",
				authorId: "ada",
				message: {
					role: "user",
					content:
						"UNSELECTED intro. SELECTED pricing paragraph. UNSELECTED outro.",
				},
				model: "faux/faux-1",
				thinkingLevel: "off",
			})
			.returning({ id: message.id });
		const body = {
			submissionId: "share-selected-snippet",
			issueId,
			snippets: [
				{
					conversationId: personal.id,
					messageId: source.id,
					text: "SELECTED pricing paragraph.",
				},
			],
		};
		const shared = await call(
			"POST",
			`/api/workspaces/${workspaceId}/shares`,
			body,
		);
		expect(shared.status).toBe(200);
		expect(shared.body.issueId).toBe(issueId);
		expect(typeof shared.body.commentConversationId).toBe("string");
		expect(typeof shared.body.commentId).toBe("number");
		const page = (await call("GET", commentsUrl)).body;
		const comment = page.comments.find(
			(item: { id: number }) => item.id === shared.body.commentId,
		);
		expect(comment).toMatchObject({ authorKind: "user", authorId: "ada" });
		expect(comment.text).toContain("SELECTED pricing paragraph.");
		expect(comment.text).not.toContain("UNSELECTED");
		expect(page.executions).toEqual([]);
		expect((await call("GET", detailUrl)).body.executions).toEqual([]);
		expect(runs).toBe(0);

		const retried = await call(
			"POST",
			`/api/workspaces/${workspaceId}/shares`,
			body,
		);
		expect(retried.body).toEqual(shared.body);
		expect((await call("GET", commentsUrl)).body.comments).toHaveLength(1);
		expect(
			(await call("GET", `/api/workspaces/${workspaceId}/issues`)).body.issues,
		).toHaveLength(1);

		// the old handoff launch endpoint is gone
		expect(
			(
				await call("POST", `/api/workspaces/${workspaceId}/handoffs`, {
					submissionId: "retired-handoff",
					issueId,
					instruction: "go",
					agentIds: ["faux"],
				})
			).status,
		).toBe(404);
	}, 20_000);

	it("shares personal Files as a copy into a new Issue, reuses Workspace Files, and refuses private or inaccessible material", async () => {
		await addUser(ada);
		await addUser(bob);
		const call = app(ada);
		const { workspaceId } = await workspace(call);
		const otherWorkspaceId = (
			await app(bob)("POST", "/api/workspaces", { name: "Other" })
		).body.id as string;
		let runs = 0;
		stopWorker?.();
		stopWorker = await conversations.serveRuns(async (run) => {
			runs++;
			await run.save(fauxAssistantMessage("ok"));
			await run.finish();
		});
		const [personal] = await db
			.insert(conversation)
			.values({ userId: "ada", actorId: "ada" })
			.returning({ id: conversation.id });
		const [source] = await db
			.insert(message)
			.values({
				conversationId: personal.id,
				authorKind: "user",
				authorId: "ada",
				message: { role: "user", content: "Intro only" },
				model: "faux/faux-1",
				thinkingLevel: "off",
			})
			.returning({ id: message.id });
		const [incognito] = await db
			.insert(conversation)
			.values({ userId: "ada", actorId: "ada", incognito: true })
			.returning({ id: conversation.id });
		const [incognitoMessage] = await db
			.insert(message)
			.values({
				conversationId: incognito.id,
				authorKind: "user",
				authorId: "ada",
				message: { role: "user", content: "secret incognito" },
				model: "faux/faux-1",
				thinkingLevel: "off",
			})
			.returning({ id: message.id });
		const addFile = async ({
			userId,
			workspace,
			name,
			body,
			scope = "library",
			sourceConversationId,
		}: {
			userId: string;
			workspace: string | null;
			name: string;
			body: string;
			scope?: "library" | "conversation";
			sourceConversationId?: string;
		}) => {
			const id = crypto.randomUUID();
			await storage.store.put(
				`files/${id}`,
				new Blob([new TextEncoder().encode(body)]).stream(),
			);
			await db.insert(libraryFile).values({
				id,
				userId,
				workspaceId: workspace,
				name,
				size: body.length,
				key: `files/${id}`,
				origin: "upload",
				scope,
				sourceConversationId,
			});
			return id;
		};
		const personalFileId = await addFile({
			userId: "ada",
			workspace: null,
			name: "notes.txt",
			body: "private attachment",
			sourceConversationId: personal.id,
		});
		const sharedFileId = await addFile({
			userId: "ada",
			workspace: workspaceId,
			name: "shared.txt",
			body: "workspace attachment",
		});
		const bobFileId = await addFile({
			userId: "bob",
			workspace: null,
			name: "bob.txt",
			body: "bob",
		});
		const crossFileId = await addFile({
			userId: "bob",
			workspace: otherWorkspaceId,
			name: "cross.txt",
			body: "cross",
		});
		const incognitoFileId = await addFile({
			userId: "ada",
			workspace: null,
			name: "hidden.txt",
			body: "hidden",
			scope: "conversation",
			sourceConversationId: incognito.id,
		});
		const targetId = (
			await call("POST", `/api/workspaces/${workspaceId}/issues`, {
				title: "Materials target",
			})
		).body.issue.id as string;
		const targetComments = `/api/workspaces/${workspaceId}/issues/${targetId}/comments`;
		const shareUrl = `/api/workspaces/${workspaceId}/shares`;
		for (const [suffix, input, status, code] of [
			["bob-file", { fileIds: [bobFileId] }, 404, "not_found"],
			["cross-file", { fileIds: [crossFileId] }, 404, "not_found"],
			["incognito-file", { fileIds: [incognitoFileId] }, 422, "incognito"],
			[
				"incognito-snippet",
				{
					snippets: [
						{
							conversationId: incognito.id,
							messageId: incognitoMessage.id,
							text: "secret incognito",
						},
					],
				},
				422,
				"incognito",
			],
			[
				"unselected",
				{
					snippets: [
						{
							conversationId: personal.id,
							messageId: source.id,
							text: "NOT IN THE MESSAGE",
						},
					],
				},
				422,
				"not_selected",
			],
			["empty", {}, 422, "required"],
		] as const) {
			const bad = await call("POST", shareUrl, {
				submissionId: `bad-${suffix}`,
				issueId: targetId,
				...input,
			});
			expect(bad.status).toBe(status);
			expect(Object.values(bad.body.errors)[0]).toEqual({ code });
		}
		expect((await call("GET", targetComments)).body.comments).toEqual([]);
		expect(runs).toBe(0);

		const shared = await call("POST", shareUrl, {
			submissionId: "share-files-new-issue",
			issue: { title: "Shared files", body: "Draft with files" },
			fileIds: [personalFileId, sharedFileId],
		});
		expect(shared.status).toBe(200);
		const issueId = shared.body.issueId as string;
		const detail = await call(
			"GET",
			`/api/workspaces/${workspaceId}/issues/${issueId}`,
		);
		expect(detail.body.issue).toMatchObject({
			title: "Shared files",
			body: "Draft with files",
		});
		expect(detail.body.executions).toEqual([]);
		const page = (
			await call(
				"GET",
				`/api/workspaces/${workspaceId}/issues/${issueId}/comments`,
			)
		).body;
		expect(page.executions).toEqual([]);
		expect(page.comments).toHaveLength(1);
		expect(page.comments[0]).toMatchObject({
			authorKind: "user",
			authorId: "ada",
			attachments: [
				expect.objectContaining({ name: "notes.txt" }),
				expect.objectContaining({ name: "shared.txt" }),
			],
		});
		const copies = await db
			.select()
			.from(libraryFile)
			.where(eq(libraryFile.workspaceId, workspaceId));
		expect(copies.filter((file) => file.name === "notes.txt")).toHaveLength(1);
		expect(copies.find((file) => file.name === "notes.txt")?.id).not.toBe(
			personalFileId,
		);
		expect(
			copies.filter((file) => file.name === "shared.txt").map((f) => f.id),
		).toEqual([sharedFileId]);
		const opened = await conversations.openFile(
			"ada",
			page.conversationId as string,
			"notes.txt",
		);
		expect("file" in opened && opened.file.name).toBe("notes.txt");
		if ("file" in opened)
			expect(await new Response(opened.file.body).text()).toBe(
				"private attachment",
			);
		expect(runs).toBe(0);
		const retried = await call("POST", shareUrl, {
			submissionId: "share-files-new-issue",
			issue: { title: "Shared files", body: "Draft with files" },
			fileIds: [personalFileId, sharedFileId],
		});
		expect(retried.body).toEqual(shared.body);
		expect(
			(
				await db
					.select({ id: libraryFile.id })
					.from(libraryFile)
					.where(eq(libraryFile.workspaceId, workspaceId))
			).filter((file) => file.id !== sharedFileId),
		).toHaveLength(1);
		expect(
			(
				await call(
					"GET",
					`/api/workspaces/${workspaceId}/issues/${issueId}/comments`,
				)
			).body.comments,
		).toHaveLength(1);
		expect(runs).toBe(0);
	}, 20_000);

	it("shares into an Issue with an active execution without waking it, clearing a Question or resetting budget", async () => {
		await addUser(ada);
		const call = app(ada);
		const { workspaceId } = await workspace(call);
		await call("POST", `/api/workspaces/${workspaceId}/members`, {
			kind: "agent",
			agentId: "faux",
			role: "editor",
		});
		const issueId = (
			await call("POST", `/api/workspaces/${workspaceId}/issues`, {
				title: "Quiet share",
			})
		).body.issue.id as string;
		const detailUrl = `/api/workspaces/${workspaceId}/issues/${issueId}`;
		const commentsUrl = `${detailUrl}/comments`;
		let runs = 0;
		stopWorker?.();
		stopWorker = await conversations.serveRuns(async (run) => {
			runs++;
			await run.save(
				fauxAssistantMessage(
					fauxToolCall("ask_user", {
						question: "Which option?",
						suggestions: ["A", "B"],
					}),
				),
			);
			await run.finish(undefined, { question: true });
		});
		const started = await mentionAgent(
			call,
			workspaceId,
			issueId,
			"faux",
			"@faux ask",
			"share-existing-execution",
		);
		const conversationId = started.targets[0].conversationId;
		await waitFor(
			async () => (await call("GET", detailUrl)).body,
			(body) =>
				body.executions.some(
					(execution: { awaitingReply: boolean }) => execution.awaitingReply,
				),
		);
		await db
			.update(conversation)
			.set({ subagentsSinceUser: 5, timerRingsSinceUser: 2 })
			.where(eq(conversation.id, conversationId));
		const inboxBefore = await db.select({ id: inbox.id }).from(inbox);
		const shared = await call("POST", `/api/workspaces/${workspaceId}/shares`, {
			submissionId: "share-quiet",
			issueId,
			links: [{ url: "https://example.com/ref", title: "Reference" }],
		});
		expect(shared.status).toBe(200);
		await new Promise((resolve) => setTimeout(resolve, 150));
		expect(runs).toBe(1);
		expect(await db.select({ id: inbox.id }).from(inbox)).toHaveLength(
			inboxBefore.length,
		);
		const detail = await call("GET", detailUrl);
		expect(detail.body.executions).toEqual([
			expect.objectContaining({
				agentId: "faux",
				conversationId,
				awaitingReply: true,
				question: expect.objectContaining({ question: "Which option?" }),
			}),
		]);
		expect(detail.body.links).toEqual([
			expect.objectContaining({
				url: "https://example.com/ref",
				title: "Reference",
			}),
		]);
		const page = (await call("GET", commentsUrl)).body;
		expect(
			page.questions.filter(
				(question: { status: string }) => question.status === "pending",
			),
		).toHaveLength(1);
		expect(
			page.comments.some(
				(comment: { id: number }) => comment.id === shared.body.commentId,
			),
		).toBe(true);
		const [budget] = await db
			.select({
				subagentsSinceUser: conversation.subagentsSinceUser,
				timerRingsSinceUser: conversation.timerRingsSinceUser,
			})
			.from(conversation)
			.where(eq(conversation.id, conversationId));
		expect(budget).toEqual({
			subagentsSinceUser: 5,
			timerRingsSinceUser: 2,
		});
	}, 20_000);

	it("retires the old handoff launch routes and rejects sharing for a Viewer", async () => {
		await addUser(ada);
		await addUser(bob);
		await addAgentRow("faux", "Faux");
		const call = app(ada);
		const { workspaceId } = await workspace(call);
		await call("POST", `/api/workspaces/${workspaceId}/members`, {
			kind: "user",
			email: "bob@x.io",
			role: "viewer",
		});
		await call("POST", `/api/workspaces/${workspaceId}/members`, {
			kind: "agent",
			agentId: "faux",
			role: "editor",
		});
		const issueId = (
			await call("POST", `/api/workspaces/${workspaceId}/issues`, {
				title: "Retired handoff",
			})
		).body.issue.id as string;
		const body = {
			submissionId: "old-handoff",
			issue: { title: "Hand off through the API", body: "Draft" },
			instruction: "Compare the options",
			agentIds: ["faux"],
		};
		for (const path of [
			`/api/workspaces/${workspaceId}/handoffs`,
			`/api/workspaces/${workspaceId}/handoff`,
			`/api/workspaces/${workspaceId}/issues/${issueId}/handoffs`,
			`/api/workspaces/${workspaceId}/issues/${issueId}/handoff`,
			`/api/workspaces/${workspaceId}/issues/${issueId}/invitations`,
		])
			expect((await call("POST", path, body)).status).toBe(404);
		expect(
			(
				await call(
					"POST",
					`/api/workspaces/${workspaceId}/issues/${issueId}/assign`,
					{ agentId: "faux" },
				)
			).status,
		).toBe(404);
		expect(
			(
				await app(bob)("POST", `/api/workspaces/${workspaceId}/shares`, {
					submissionId: "viewer-share",
					issueId,
					links: [{ url: "https://example.com/viewer" }],
				})
			).status,
		).toBe(403);
	}, 20_000);

	it("checks delete permission before stopping Issue execution roots and keeps the Workspace Sandbox", async () => {
		await addUser(ada);
		await addUser(bob);
		await addAgentRow("faux", "Faux");
		const call = app(ada);
		const { workspaceId } = await workspace(call);
		await call("POST", `/api/workspaces/${workspaceId}/members`, {
			kind: "user",
			email: "bob@x.io",
			role: "editor",
		});
		await call("POST", `/api/workspaces/${workspaceId}/members`, {
			kind: "agent",
			agentId: "faux",
			role: "editor",
		});
		const issueId = (
			await call("POST", `/api/workspaces/${workspaceId}/issues`, {
				title: "Running work",
			})
		).body.issue.id as string;
		await db.execute(
			`update workspace set sandbox_id = 'workspace-sandbox' where id = '${workspaceId}'`,
		);
		stopWorker?.();
		let begun!: () => void;
		const running = new Promise<void>((resolve) => {
			begun = resolve;
		});
		let aborted!: () => void;
		const stopped = new Promise<void>((resolve) => {
			aborted = resolve;
		});
		stopWorker = await conversations.serveRuns(async (run) => {
			begun();
			await new Promise<void>((resolve) => {
				if (run.signal.aborted) resolve();
				else run.signal.addEventListener("abort", () => resolve());
			});
			aborted();
			await run.finish().catch(() => {});
		});
		const started = await mentionAgent(
			call,
			workspaceId,
			issueId,
			"faux",
			"@faux work",
			"delete-running",
		);
		const executionId = started.targets[0].conversationId;
		await running;
		expect(
			(await call("GET", `/api/conversations/${executionId}`)).body.status,
		).toBe("running");
		expect(
			(
				await app(bob)(
					"DELETE",
					`/api/workspaces/${workspaceId}/issues/${issueId}`,
				)
			).status,
		).toBe(403);
		// the unauthorised delete had no side effect: the Run keeps running
		expect(
			(await call("GET", `/api/conversations/${executionId}`)).body.status,
		).toBe("running");
		expect(
			(await call("GET", `/api/workspaces/${workspaceId}/issues/${issueId}`))
				.status,
		).toBe(200);

		expect(
			(await call("DELETE", `/api/workspaces/${workspaceId}/issues/${issueId}`))
				.status,
		).toBe(200);
		await stopped;
		expect(
			(await call("GET", `/api/workspaces/${workspaceId}/issues/${issueId}`))
				.status,
		).toBe(404);
		expect(await conversations.get("ada", executionId)).toBeUndefined();
		const sandbox = await db.execute<{ sandbox_id: string | null }>(
			`select sandbox_id from workspace where id = '${workspaceId}'`,
		);
		expect(sandbox.rows[0].sandbox_id).toBe("workspace-sandbox");
		await stopWorker?.();
		stopWorker = await conversations.serveRuns(async () => {});
	}, 15_000);

	it("stops running Background Calls and Subagents before deleting an Issue", async () => {
		await addUser(ada);
		await addUser(bob);
		await addAgentRow("faux", "Faux");
		const call = app(ada);
		const { workspaceId } = await workspace(call);
		await call("POST", `/api/workspaces/${workspaceId}/members`, {
			kind: "user",
			email: "bob@x.io",
			role: "editor",
		});
		await call("POST", `/api/workspaces/${workspaceId}/members`, {
			kind: "agent",
			agentId: "faux",
			role: "editor",
		});
		const issueId = (
			await call("POST", `/api/workspaces/${workspaceId}/issues`, {
				title: "Delete running work",
			})
		).body.issue.id as string;
		const serverUrl = "http://127.0.0.1:9/mcp";
		const fake = fakeMcpServer({ era: "modern" });
		fake.tasks.set("task-1", { status: "working" });
		mcpFetch = fake.fetch;
		const server = { name: "Slow", url: serverUrl, headers: {} };
		config.mcpServers = { slow: server };
		config.allMcpServers = { slow: server };
		stopWorker?.();
		let rootStarted!: () => void;
		const rootStartedP = new Promise<void>((resolve) => {
			rootStarted = resolve;
		});
		let subStarted!: () => void;
		const subStartedP = new Promise<void>((resolve) => {
			subStarted = resolve;
		});
		let rootAborted = false;
		let subAborted = false;
		stopWorker = await conversations.serveRuns(async (run) => {
			if (run.isSubagent) {
				subStarted();
				await new Promise<void>((resolve) => {
					if (run.signal.aborted) resolve();
					else
						run.signal.addEventListener("abort", () => resolve(), {
							once: true,
						});
				});
				subAborted = true;
				await run.finish().catch(() => {});
				return;
			}
			await run.timer?.set(60, "check later");
			await run.backgroundCalls?.start({
				serverId: "slow",
				toolCallId: "bg-delete",
				toolName: "crunch",
				reference: {
					endpointId: serverUrl,
					generation: "v2",
					taskId: "task-1",
					originalOperation: "tools/call",
				} as never,
			});
			await run.subagents?.start("call-sub-delete", [
				{ brief: "wait", title: "Wait" },
			]);
			rootStarted();
			await new Promise<void>((resolve) => {
				if (run.signal.aborted) resolve();
				else
					run.signal.addEventListener("abort", () => resolve(), {
						once: true,
					});
			});
			rootAborted = true;
			await run.finish().catch(() => {});
		});
		await mentionAgent(
			call,
			workspaceId,
			issueId,
			"faux",
			"@faux work",
			"delete-running-work",
		);
		await rootStartedP;
		await subStartedP;
		expect(
			(
				await app(bob)(
					"DELETE",
					`/api/workspaces/${workspaceId}/issues/${issueId}`,
				)
			).status,
		).toBe(403);
		expect(
			(await call("DELETE", `/api/workspaces/${workspaceId}/issues/${issueId}`))
				.status,
		).toBe(200);
		await waitFor(
			() =>
				Promise.resolve(fake.requests.some((r) => r.method === "tasks/cancel")),
			Boolean,
		);
		await waitFor(() => Promise.resolve(rootAborted && subAborted), Boolean);
		expect(fake.requests.map((r) => r.method)).toContain("tasks/cancel");
		await stopWorker?.();
		stopWorker = await conversations.serveRuns(async () => {});
	}, 20_000);

	it("closes/reopens for human Writers only, refuses active work and closed execution triggers, and keeps closed Issues readable", async () => {
		await addUser(ada);
		await addUser(bob);
		await addAgentRow("faux", "Faux");
		const call = app(ada);
		const { workspaceId } = await workspace(call);
		await call("POST", `/api/workspaces/${workspaceId}/members`, {
			kind: "user",
			email: "bob@x.io",
			role: "viewer",
		});
		await call("POST", `/api/workspaces/${workspaceId}/members`, {
			kind: "agent",
			agentId: "faux",
			role: "editor",
		});
		const created = await call(
			"POST",
			`/api/workspaces/${workspaceId}/issues`,
			{
				title: "Close me",
			},
		);
		const issueId = created.body.issue.id as string;
		const detailUrl = `/api/workspaces/${workspaceId}/issues/${issueId}`;
		const commentsUrl = `${detailUrl}/comments`;
		expect(created.body.issue.status).toBe("open");
		expect(
			(await app(bob)("PATCH", detailUrl, { status: "closed" })).status,
		).toBe(403);

		stopWorker?.();
		let runs = 0;
		stopWorker = await conversations.serveRuns(async (run) => {
			runs++;
			await new Promise<void>((resolve) => {
				if (run.signal.aborted) resolve();
				else run.signal.addEventListener("abort", () => resolve());
			});
			await run.finish().catch(() => {});
		});
		const started = await mentionAgent(
			call,
			workspaceId,
			issueId,
			"faux",
			"@faux work",
			"close-racing-work",
		);
		const executionId = started.targets[0].conversationId;
		await waitFor(
			async () => (await call("GET", `/api/conversations/${executionId}`)).body,
			(body) => body.status === "running",
		);
		expect(await call("PATCH", detailUrl, { status: "closed" })).toEqual({
			status: 409,
			body: { errors: { status: { code: "active_work" } } },
		});

		expect((await call("POST", `${detailUrl}/stop`)).status).toBe(200);
		await waitFor(
			async () => (await call("GET", `/api/conversations/${executionId}`)).body,
			(body) => body.status !== "running",
		);
		const closed = await call("PATCH", detailUrl, { status: "closed" });
		expect(closed).toMatchObject({
			status: 200,
			body: {
				issue: { status: "closed" },
				activity: expect.arrayContaining([
					expect.objectContaining({
						kind: "status_changed",
						payload: { from: "open", to: "closed" },
					}),
				]),
			},
		});

		// a closed Issue stays readable and discussable
		expect((await app(bob)("GET", detailUrl)).status).toBe(200);
		expect((await app(bob)("GET", commentsUrl)).status).toBe(200);
		expect(
			(await call("POST", commentsUrl, { text: "Still discussing" })).status,
		).toBe(200);
		// but it cannot trigger or deliver Agent work
		expect(
			await call("POST", commentsUrl, {
				text: "@faux look",
				mentions: [{ actorKind: "agent", actorId: "faux" }],
			}),
		).toEqual({
			status: 409,
			body: { errors: { status: { code: "issue_closed" } } },
		});
		// sharing material into a closed Issue adds it as discussion without starting work
		expect(
			(
				await call("POST", `/api/workspaces/${workspaceId}/shares`, {
					submissionId: "closed-share",
					issueId,
					links: [{ url: "https://example.com/closed" }],
				})
			).status,
		).toBe(200);
		const runsBeforeReopen = runs;
		const reopened = await call("PATCH", detailUrl, { status: "open" });
		expect(reopened).toMatchObject({
			status: 200,
			body: { issue: { status: "open" } },
		});
		await new Promise((resolve) => setTimeout(resolve, 100));
		expect(runs).toBe(runsBeforeReopen);
		expect(
			(await call("GET", `/api/conversations/${executionId}`)).body.status,
		).not.toBe("running");

		// an archived Workspace is read-only, including close/reopen
		expect(
			(await call("POST", `/api/workspaces/${workspaceId}/archive`)).status,
		).toBe(200);
		expect(await call("PATCH", detailUrl, { status: "closed" })).toEqual({
			status: 409,
			body: { errors: { workspace: { code: "archived" } } },
		});
		await stopWorker?.();
		stopWorker = await conversations.serveRuns(async () => {});
	}, 20_000);

	it("closes an Issue after stopping an execution whose Subagent leaves a non-waking inbox row", async () => {
		await addUser(ada);
		await addAgentRow("faux", "Faux");
		const call = app(ada);
		const { workspaceId } = await workspace(call);
		await call("POST", `/api/workspaces/${workspaceId}/members`, {
			kind: "agent",
			agentId: "faux",
			role: "editor",
		});
		const issueId = (
			await call("POST", `/api/workspaces/${workspaceId}/issues`, {
				title: "Stop then close",
			})
		).body.issue.id as string;
		const detailUrl = `/api/workspaces/${workspaceId}/issues/${issueId}`;
		const [root] = await db
			.insert(conversation)
			.values({
				userId: "ada",
				actorId: "ada",
				workspaceId,
				issueId,
				agentId: "faux",
				purpose: "issue_execution",
				humanEnabled: true,
			})
			.returning({ id: conversation.id });
		const [child] = await db
			.insert(conversation)
			.values({
				userId: "ada",
				workspaceId,
				issueId,
				parentId: root.id,
				agentId: "faux",
			})
			.returning({ id: conversation.id });
		await db.insert(subagent).values({
			conversationId: child.id,
			toolCallId: "call-sub-close",
			number: 1,
			brief: "wait",
			outcome: "queued",
		});
		await db.insert(inbox).values({
			conversationId: child.id,
			message: { role: "user", content: "wait", timestamp: 0 },
			model: "faux/faux-1",
			thinkingLevel: "off",
			wake: true,
		});
		expect(await call("PATCH", detailUrl, { status: "closed" })).toEqual({
			status: 409,
			body: { errors: { status: { code: "active_work" } } },
		});

		expect((await call("POST", `${detailUrl}/stop`)).status).toBe(200);
		await waitFor(
			() => conversations.get("ada", child.id),
			(view) => view?.status === "idle" && view.messages.some((m) => m.queued),
		);
		const closed = await call("PATCH", detailUrl, { status: "closed" });
		expect(closed.status).toBe(200);
		expect(closed.body.issue.status).toBe("closed");
	}, 20_000);

	it("keeps Issue payloads flat and ignores removed parent inputs", async () => {
		await addUser(ada);
		const call = app(ada);
		const { workspaceId } = await workspace(call);
		const parent = await call("POST", `/api/workspaces/${workspaceId}/issues`, {
			title: "Parent",
			status: "closed",
		});
		const parentId = parent.body.issue.id as string;
		const child = await call("POST", `/api/workspaces/${workspaceId}/issues`, {
			title: "Child",
			parentId,
		});
		expect(child.status).toBe(200);
		expect(child.body.issue).not.toHaveProperty("parentId");
		expect(child.body.issue).not.toHaveProperty("typeId");
		expect(child.body.issue.status).toBe("open");
		for (const key of ["statusId", "leadUserId", "priority", "dueAt"])
			expect(child.body.issue).not.toHaveProperty(key);
		for (const key of ["parent", "subIssues", "progress", "relations"])
			expect(child.body).not.toHaveProperty(key);
		const childId = child.body.issue.id as string;

		const detail = await call(
			"GET",
			`/api/workspaces/${workspaceId}/issues/${childId}`,
		);
		expect(detail.body.issue).not.toHaveProperty("parentId");
		for (const key of ["parent", "subIssues", "progress", "relations"])
			expect(detail.body).not.toHaveProperty(key);

		const list = await call("GET", `/api/workspaces/${workspaceId}/issues`);
		for (const row of list.body.issues as Record<string, unknown>[]) {
			expect(row).not.toHaveProperty("parentId");
			expect(row).not.toHaveProperty("subIssueTotal");
			expect(row).not.toHaveProperty("subIssueDone");
		}

		const patched = await call(
			"PATCH",
			`/api/workspaces/${workspaceId}/issues/${childId}`,
			{ title: "Child renamed", parentId },
		);
		expect(patched.status).toBe(200);
		expect(patched.body.issue).not.toHaveProperty("parentId");
		for (const key of ["parent", "subIssues", "progress", "relations"])
			expect(patched.body).not.toHaveProperty(key);

		const garbageParent = await call(
			"POST",
			`/api/workspaces/${workspaceId}/issues`,
			{ title: "Garbage parent", parentId: "not-a-uuid" },
		);
		expect(garbageParent.status).toBe(200);
		expect(garbageParent.body.issue).not.toHaveProperty("parentId");
		expect(
			(
				await call(
					"PATCH",
					`/api/workspaces/${workspaceId}/issues/${childId}`,
					{ parentId: "not-a-uuid" },
				)
			).status,
		).toBe(200);
	});

	it("accepts only the first body write from the same read baseline and rejects a stale one", async () => {
		await addUser(ada);
		const call = app(ada);
		const { workspaceId } = await workspace(call);
		const created = await call(
			"POST",
			`/api/workspaces/${workspaceId}/issues`,
			{
				title: "Shared body",
				body: "Base",
			},
		);
		const issueId = created.body.issue.id as string;
		const detailUrl = `/api/workspaces/${workspaceId}/issues/${issueId}`;
		const readerA = await call("GET", detailUrl);
		const readerB = await call("GET", detailUrl);
		const baselineA = readerA.body.issue.bodyVersion;
		const baselineB = readerB.body.issue.bodyVersion;
		expect(typeof baselineA).toBe("number");
		expect(baselineB).toBe(baselineA);

		const first = await call("PATCH", detailUrl, {
			body: "First",
			bodyVersion: baselineA,
		});
		expect(first.status).toBe(200);
		expect(first.body.issue.body).toBe("First");
		expect(first.body.issue.bodyVersion).not.toBe(baselineA);

		expect(
			await call("PATCH", detailUrl, {
				body: "Second",
				bodyVersion: baselineB,
			}),
		).toEqual({
			status: 409,
			body: { errors: { bodyVersion: { code: "body_conflict" } } },
		});
		expect((await call("GET", detailUrl)).body.issue).toMatchObject({
			body: "First",
			bodyVersion: first.body.issue.bodyVersion,
		});

		// an explicit re-read gives the new baseline; only then can the new text be saved
		const latest = await call("GET", detailUrl);
		const retried = await call("PATCH", detailUrl, {
			body: "Second",
			bodyVersion: latest.body.issue.bodyVersion,
		});
		expect(retried.status).toBe(200);
		expect(retried.body.issue.body).toBe("Second");
	});

	it("accepts exactly one of two concurrent body writes from the same baseline", async () => {
		await addUser(ada);
		const call = app(ada);
		const { workspaceId } = await workspace(call);
		const created = await call(
			"POST",
			`/api/workspaces/${workspaceId}/issues`,
			{ title: "Concurrent body", body: "Base" },
		);
		const issueId = created.body.issue.id as string;
		const detailUrl = `/api/workspaces/${workspaceId}/issues/${issueId}`;
		const baseline = created.body.issue.bodyVersion as number;

		const results = await Promise.all([
			call("PATCH", detailUrl, { body: "Alpha", bodyVersion: baseline }),
			call("PATCH", detailUrl, { body: "Beta", bodyVersion: baseline }),
		]);
		expect(results.map((result) => result.status).sort()).toEqual([200, 409]);
		const won = results.find((result) => result.status === 200);
		const lost = results.find((result) => result.status === 409);
		expect(lost).toEqual({
			status: 409,
			body: { errors: { bodyVersion: { code: "body_conflict" } } },
		});
		expect(won?.body.issue.body).toBe(
			results[0]?.status === 200 ? "Alpha" : "Beta",
		);
		expect((await call("GET", detailUrl)).body.issue).toMatchObject({
			body: won?.body.issue.body,
			bodyVersion: won?.body.issue.bodyVersion,
		});
	});

	it("requires the read baseline for body updates without changing non-body PATCH rules", async () => {
		await addUser(ada);
		const call = app(ada);
		const { workspaceId } = await workspace(call);
		const created = await call(
			"POST",
			`/api/workspaces/${workspaceId}/issues`,
			{
				title: "Guarded body",
				body: "Base",
			},
		);
		const issueId = created.body.issue.id as string;
		const detailUrl = `/api/workspaces/${workspaceId}/issues/${issueId}`;
		const baseline = created.body.issue.bodyVersion;
		expect(typeof baseline).toBe("number");

		expect(await call("PATCH", detailUrl, { body: "No baseline" })).toEqual({
			status: 422,
			body: { errors: { bodyVersion: { code: "body_version_required" } } },
		});
		expect((await call("GET", detailUrl)).body.issue).toMatchObject({
			body: "Base",
			bodyVersion: baseline,
		});

		// non-body PATCHes keep their rules and leave the body baseline untouched
		expect(await call("PATCH", detailUrl, { title: "Renamed" })).toMatchObject({
			status: 200,
			body: {
				issue: { title: "Renamed", body: "Base", bodyVersion: baseline },
			},
		});
		expect(await call("PATCH", detailUrl, { status: "closed" })).toMatchObject({
			status: 200,
			body: {
				issue: { status: "closed", body: "Base", bodyVersion: baseline },
			},
		});
		expect((await call("PATCH", detailUrl, { status: "open" })).status).toBe(
			200,
		);

		const saved = await call("PATCH", detailUrl, {
			body: "Now",
			bodyVersion: baseline,
		});
		expect(saved.status).toBe(200);
		expect(saved.body.issue.body).toBe("Now");
		expect(saved.body.issue.bodyVersion).not.toBe(baseline);
	});

	it("writes a selected comment conclusion into the Issue body with author, link and bodyVersion, without starting work", async () => {
		await addUser(ada);
		await addUser(bob);
		const call = app(ada);
		const { workspaceId } = await workspace(call);
		await call("POST", `/api/workspaces/${workspaceId}/members`, {
			kind: "user",
			email: "bob@x.io",
			role: "viewer",
		});
		const detailUrl = `/api/workspaces/${workspaceId}/issues/`;
		const issue = (
			await call("POST", `/api/workspaces/${workspaceId}/issues`, {
				title: "Export",
			})
		).body.issue as { id: string; bodyVersion: number };
		const issueUrl = `${detailUrl}${issue.id}`;
		const commentsUrl = `${issueUrl}/comments`;
		const old = await call("POST", commentsUrl, {
			text: "Old suggestion: recalculate everything",
		});
		const source = await call("POST", commentsUrl, {
			text: "Answer: only fix future exports",
			replyToId: old.body.id,
		});
		const citeUrl = `${issueUrl}/citations`;
		expect(
			(
				await app(bob)("POST", citeUrl, {
					commentId: source.body.id,
					text: "Decision",
					bodyVersion: issue.bodyVersion,
				})
			).status,
		).toBe(403);
		expect(
			await call("POST", citeUrl, {
				commentId: source.body.id,
				text: "Decision",
				bodyVersion: issue.bodyVersion + 1,
			}),
		).toMatchObject({
			status: 409,
			body: { errors: { bodyVersion: { code: "body_conflict" } } },
		});
		const otherIssue = (
			await call("POST", `/api/workspaces/${workspaceId}/issues`, {
				title: "Other",
			})
		).body.issue as { id: string };
		const otherComment = await call(
			"POST",
			`${detailUrl}${otherIssue.id}/comments`,
			{ text: "Not this Issue" },
		);
		expect(
			(
				await call("POST", citeUrl, {
					commentId: otherComment.body.id,
					text: "Decision",
					bodyVersion: issue.bodyVersion,
				})
			).status,
		).toBe(404);
		const cited = await call("POST", citeUrl, {
			commentId: source.body.id,
			text: "Decision: only fix future exports",
			bodyVersion: issue.bodyVersion,
		});
		expect(cited.status).toBe(200);
		expect(cited.body.issue.body).toContain(
			"> Decision: only fix future exports",
		);
		expect(cited.body.issue.body).toContain(
			`— Ada · [comment #${source.body.id}](/workspaces/${workspaceId}/issues/${issue.id}#issue-comment-${source.body.id})`,
		);
		expect(cited.body.issue.bodyVersion).toBeGreaterThan(issue.bodyVersion);
		expect(cited.body.issue.body).not.toContain("Old suggestion");
		// retrying the organizing step with the old baseline is refused and writes no duplicate
		const retry = await call("POST", citeUrl, {
			commentId: source.body.id,
			text: "Decision: only fix future exports",
			bodyVersion: issue.bodyVersion,
		});
		expect(retry.status).toBe(409);
		expect((await call("GET", issueUrl)).body.issue.body).toBe(
			cited.body.issue.body,
		);
		// citing writes no execution or extra public comment
		const rows = await db
			.select({
				purpose: conversation.purpose,
				issueId: conversation.issueId,
			})
			.from(conversation);
		expect(
			rows.filter(
				(row) => row.issueId === issue.id && row.purpose === "issue_execution",
			),
		).toEqual([]);
		const comments = await call("GET", commentsUrl);
		expect(comments.body.comments).toHaveLength(2);
	});

	it("has no Issue relation endpoints", async () => {
		await addUser(ada);
		const call = app(ada);
		const { workspaceId } = await workspace(call);
		const issueA = (
			await call("POST", `/api/workspaces/${workspaceId}/issues`, {
				title: "A",
			})
		).body.issue.id as string;
		const issueB = (
			await call("POST", `/api/workspaces/${workspaceId}/issues`, {
				title: "B",
			})
		).body.issue.id as string;
		const base = `/api/workspaces/${workspaceId}/issues/${issueA}/relations`;
		const added = await call("POST", base, {
			relatedIssueId: issueB,
			kind: "blocks",
		});
		expect(added.status).toBe(404);
		const removed = await call(
			"DELETE",
			`${base}/00000000-0000-0000-0000-000000000000`,
		);
		expect(removed.status).toBe(404);
		expect(removed.body).not.toEqual({
			errors: { relationId: { code: "not_found" } },
		});
	});
});
