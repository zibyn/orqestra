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
import { message } from "@orqestra/db/schema";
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

/** A Workspace with Ada as Owner and its default Issue Types. */
async function workspace(call: ReturnType<typeof app>) {
	const workspaceId = (await call("POST", "/api/workspaces", { name: "Paper" }))
		.body.id as string;
	const types = (
		await call("GET", `/api/workspaces/${workspaceId}/issue-types`)
	).body as { id: string; name: string; isDefault: boolean }[];
	return {
		workspaceId,
		types,
		task: types.find((t) => t.isDefault) as { id: string },
		bug: types.find((t) => t.name === "Bug") as { id: string },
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
	});

	it("uses fixed Issue Statuses and has no Status or Template endpoints", async () => {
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
			status: "todo",
			title: "Review me",
		});
		for (const key of ["statusId", "leadUserId", "priority", "dueAt"])
			expect(created.body.issue).not.toHaveProperty(key);
		expect(created.body).not.toHaveProperty("status");
		expect(created.body).not.toHaveProperty("lead");

		const moved = await call(
			"PATCH",
			`/api/workspaces/${workspaceId}/issues/${issueId}`,
			{ status: "doing" },
		);
		expect(moved).toMatchObject({
			status: 200,
			body: {
				issue: { status: "doing" },
				activity: expect.arrayContaining([
					expect.objectContaining({
						kind: "status_changed",
						payload: { from: "todo", to: "doing" },
					}),
				]),
			},
		});
		for (const status of ["todo", "doing", "done", "canceled"]) {
			const response = await call(
				"PATCH",
				`/api/workspaces/${workspaceId}/issues/${issueId}`,
				{ status },
			);
			expect(response.status).toBe(200);
			expect(response.body.issue.status).toBe(status);
		}
		expect(
			await call("PATCH", `/api/workspaces/${workspaceId}/issues/${issueId}`, {
				status: "active",
			}),
		).toEqual({
			status: 422,
			body: { errors: { status: { code: "invalid_status" } } },
		});
		expect(
			await call("POST", `/api/workspaces/${workspaceId}/issues`, {
				title: "Bad status",
				status: "active",
			}),
		).toEqual({
			status: 422,
			body: { errors: { status: { code: "invalid_status" } } },
		});
		expect(
			(await call("GET", `/api/workspaces/${workspaceId}/issues?status=done`))
				.body.issues,
		).toEqual([]);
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

	it("manages Issue Types and Fields, refusing to strand stored values", async () => {
		await addUser(ada);
		const call = app(ada);
		const { workspaceId, task, bug } = await workspace(call);

		const decision = await call(
			"POST",
			`/api/workspaces/${workspaceId}/issue-types`,
			{ name: "Decision", icon: "gavel", color: "#111111", isDefault: true },
		);
		expect(decision.status).toBe(200);
		const decisionId = decision.body.id as string;
		expect(
			(await call("GET", `/api/workspaces/${workspaceId}/issue-types`)).body,
		).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ id: decisionId, isDefault: true }),
				expect.objectContaining({ id: task.id, isDefault: false }),
			]),
		);
		// the old non-default Types may go; the last one may not
		expect(
			(
				await call(
					"DELETE",
					`/api/workspaces/${workspaceId}/issue-types/${task.id}`,
				)
			).status,
		).toBe(200);
		expect(
			(
				await call(
					"DELETE",
					`/api/workspaces/${workspaceId}/issue-types/${bug.id}`,
				)
			).status,
		).toBe(200);
		const feature = (
			await call("GET", `/api/workspaces/${workspaceId}/issue-types`)
		).body as { id: string; name: string }[];
		const featureId = feature.find((type) => type.name === "Feature")?.id;
		expect(
			(
				await call(
					"DELETE",
					`/api/workspaces/${workspaceId}/issue-types/${featureId}`,
				)
			).status,
		).toBe(200);
		expect(
			await call(
				"DELETE",
				`/api/workspaces/${workspaceId}/issue-types/${decisionId}`,
			),
		).toEqual({
			status: 422,
			body: { errors: { typeId: { code: "last_issue_type" } } },
		});

		const field = await call("POST", `/api/workspaces/${workspaceId}/fields`, {
			key: "impact",
			name: "Impact",
			type: "text",
		});
		const fieldId = field.body.id as string;
		await call(
			"POST",
			`/api/workspaces/${workspaceId}/issue-types/${decisionId}/fields`,
			{ fieldId, required: true },
		);
		const issueId = (
			await call("POST", `/api/workspaces/${workspaceId}/issues`, {
				title: "Decide",
				fields: { impact: "high" },
			})
		).body.issue.id as string;

		// a Field with values keeps its type and cannot be deleted
		expect(
			await call("PATCH", `/api/workspaces/${workspaceId}/fields/${fieldId}`, {
				type: "number",
			}),
		).toEqual({
			status: 409,
			body: { errors: { type: { code: "field_in_use" } } },
		});
		expect(
			await call("DELETE", `/api/workspaces/${workspaceId}/fields/${fieldId}`),
		).toEqual({
			status: 409,
			body: { errors: { fieldId: { code: "field_in_use" } } },
		});
		// detaching hides the value without deleting it
		expect(
			(
				await call(
					"DELETE",
					`/api/workspaces/${workspaceId}/issue-types/${decisionId}/fields/${fieldId}`,
				)
			).status,
		).toBe(200);
		expect(
			(await call("GET", `/api/workspaces/${workspaceId}/issues/${issueId}`))
				.body.fields,
		).toEqual([]);
		// a Type used by an Issue may not be deleted
		await call("POST", `/api/workspaces/${workspaceId}/issue-types`, {
			name: "Decision 2",
			isDefault: true,
		});
		expect(
			await call(
				"DELETE",
				`/api/workspaces/${workspaceId}/issue-types/${decisionId}`,
			),
		).toEqual({
			status: 409,
			body: { errors: { typeId: { code: "issue_type_in_use" } } },
		});
	});

	it("adds Issue Participants, links URLs, and assigns an Agent with a Thread", async () => {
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

		const assigned = await call(
			"POST",
			`/api/workspaces/${workspaceId}/issues/${issueId}/assign`,
			{ agentId: "faux" },
		);
		expect(assigned.status).toBe(200);
		const conversationId = assigned.body.conversationId as string;
		expect(typeof conversationId).toBe("string");
		// assigning again replaces the Agent on the same hidden Conversation
		expect(
			await call(
				"POST",
				`/api/workspaces/${workspaceId}/issues/${issueId}/assign`,
				{
					agentId: "faux",
				},
			),
		).toMatchObject({ status: 200, body: { conversationId } });
		expect(
			await call(
				"POST",
				`/api/workspaces/${workspaceId}/issues/${issueId}/assign`,
				{
					agentId: "helper",
				},
			),
		).toEqual({
			status: 422,
			body: { errors: { agentId: { code: "agent_not_pickable" } } },
		});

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

	it("creates an Issue with its Type, Status and custom Fields, and reads it back", async () => {
		await addUser(ada);
		const call = app(ada);
		const { workspaceId, task } = await workspace(call);
		const field = await call("POST", `/api/workspaces/${workspaceId}/fields`, {
			key: "severity",
			name: "Severity",
			type: "select",
			options: [
				{ id: "low", label: "Low" },
				{ id: "high", label: "High" },
			],
		});
		expect(field.status).toBe(200);
		expect(
			await call(
				"POST",
				`/api/workspaces/${workspaceId}/issue-types/${task.id}/fields`,
				{ fieldId: field.body.id, required: true, position: 0 },
			),
		).toMatchObject({ status: 200, body: { required: true } });

		const created = await call(
			"POST",
			`/api/workspaces/${workspaceId}/issues`,
			{
				title: "Fix the paper",
				body: "A body",
				fields: { severity: "high" },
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
				typeId: task.id,
				status: "todo",
				createdByKind: "user",
				createdById: "ada",
			},
			type: { id: task.id, name: "Task" },
			participants: [
				expect.objectContaining({
					actorKind: "user",
					actorId: "ada",
					name: "Ada",
				}),
			],
			fields: [
				expect.objectContaining({
					key: "severity",
					name: "Severity",
					type: "select",
					required: true,
					value: "high",
				}),
			],
			links: [],
			activity: [
				expect.objectContaining({ kind: "issue_created" }),
				expect.objectContaining({ kind: "issue_participant_added" }),
			],
		});
		// the list shows the Issue with its Type and fixed Status
		expect(await call("GET", `/api/workspaces/${workspaceId}/issues`)).toEqual({
			status: 200,
			body: {
				issues: [
					expect.objectContaining({
						id: issueId,
						title: "Fix the paper",
						type: expect.objectContaining({ id: task.id, name: "Task" }),
						status: "todo",
					}),
				],
			},
		});
		// filtering by Status matches the fixed value
		await call("PATCH", `/api/workspaces/${workspaceId}/issues/${issueId}`, {
			status: "done",
		});
		expect(
			(await call("GET", `/api/workspaces/${workspaceId}/issues?status=done`))
				.body.issues,
		).toEqual([expect.objectContaining({ id: issueId, status: "done" })]);
		expect(
			(await call("GET", `/api/workspaces/${workspaceId}/issues?status=todo`))
				.body.issues,
		).toEqual([]);
		// filtering by another Type leaves it out
		expect(
			(
				await call(
					"GET",
					`/api/workspaces/${workspaceId}/issues?typeId=${(await workspace(call)).bug.id}`,
				)
			).body,
		).toMatchObject({ issues: [] });

		// the detail is the same read
		expect(
			(await call("GET", `/api/workspaces/${workspaceId}/issues/${issueId}`))
				.body,
		).toMatchObject({ issue: { id: issueId }, fields: [{ key: "severity" }] });

		// required, unknown and invalid custom values are refused
		expect(
			await call("POST", `/api/workspaces/${workspaceId}/issues`, {
				title: "Missing field",
			}),
		).toEqual({
			status: 422,
			body: { errors: { severity: { code: "field_required" } } },
		});
		expect(
			await call("POST", `/api/workspaces/${workspaceId}/issues`, {
				title: "Unknown field",
				fields: { priority: 1 },
			}),
		).toEqual({
			status: 422,
			body: { errors: { priority: { code: "field_not_on_type" } } },
		});
		expect(
			await call("POST", `/api/workspaces/${workspaceId}/issues`, {
				title: "Bad option",
				fields: { severity: "nope" },
			}),
		).toEqual({
			status: 422,
			body: { errors: { severity: { code: "field_invalid" } } },
		});

		// a PATCH merges Field values
		const patched = await call(
			"PATCH",
			`/api/workspaces/${workspaceId}/issues/${issueId}`,
			{ fields: { severity: "low" }, title: "Fix the paper v2" },
		);
		expect(patched).toMatchObject({
			status: 200,
			body: {
				issue: { title: "Fix the paper v2" },
				fields: [{ key: "severity", value: "low" }],
			},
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

	it("returns the Issue's Agent conversation summary on the Issue detail API", async () => {
		await addUser(ada);
		await addUser(bob);
		await addUser(cara);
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
				title: "Waiting",
			})
		).body.issue.id as string;
		const detailUrl = `/api/workspaces/${workspaceId}/issues/${issueId}`;

		expect((await call("GET", detailUrl)).body.agentSummary).toBeNull();

		await call("POST", `${detailUrl}/assign`, { agentId: "faux" });
		const detail = await call("GET", detailUrl);
		expect(detail.body.agentSummary).toEqual({
			agentId: "faux",
			status: "idle",
			awaitingReply: false,
			question: null,
			failure: null,
		});
		expect((await app(bob)("GET", detailUrl)).body.agentSummary).toEqual(
			detail.body.agentSummary,
		);
		expect((await app(cara)("GET", detailUrl)).status).toBe(404);

		const conversationId = (await call("GET", `${detailUrl}/comments`)).body
			.conversationId as string;
		await db.execute(
			`update conversation set awaiting_reply = true where id = '${conversationId}'`,
		);
		await db.insert(message).values({
			conversationId,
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
		expect((await call("GET", detailUrl)).body.agentSummary).toEqual({
			agentId: "faux",
			status: "idle",
			awaitingReply: true,
			question: {
				question: "Which one?",
				suggestions: ["Header", "Footer"],
			},
			failure: null,
		});

		await db.execute(
			`update conversation set status = 'failed', failure = 'spending_limit', awaiting_reply = false where id = '${conversationId}'`,
		);
		expect((await call("GET", detailUrl)).body.agentSummary).toEqual({
			agentId: "faux",
			status: "failed",
			awaitingReply: false,
			question: null,
			failure: "spending_limit",
		});
	});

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
		const comments = `/api/workspaces/${workspaceId}/issues/${issueId}/comments`;

		// reading an Issue with no comments creates nothing; a non-Member reads as missing
		expect(await call("GET", comments)).toMatchObject({
			status: 200,
			body: { conversationId: null, agent: null, comments: [] },
		});
		expect((await app(cara)("GET", comments)).status).toBe(404);

		// the assigned Agent shows on the feed
		await call(
			"POST",
			`/api/workspaces/${workspaceId}/issues/${issueId}/assign`,
			{
				agentId: "faux",
			},
		);
		const first = await call("POST", comments, {
			text: "hello @bob",
			mentions: [{ actorKind: "user", actorId: "bob" }],
		});
		expect(first.status).toBe(200);
		const conversationId = first.body.conversationId as string;
		expect(typeof first.body.id).toBe("number");
		// a Viewer reads what the Editor wrote
		const read = await app(bob)("GET", comments);
		expect(read.status).toBe(200);
		expect(read.body).toMatchObject({
			conversationId,
			agent: { id: "faux", name: "faux" },
			comments: [
				expect.objectContaining({
					id: first.body.id,
					authorKind: "user",
					authorId: "ada",
					replyToId: null,
					mentions: [{ actorKind: "user", actorId: "bob" }],
				}),
			],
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
		stopWorker?.();
		stopWorker = await conversations.serveRuns(async (run) => {
			await run.save(fauxAssistantMessage("on it"));
			await run.finish();
		});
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
					(comment: { authorKind: string | null }) =>
						comment.authorKind === "agent",
				),
		);
		expect(
			page.comments.find(
				(comment: { authorKind: string | null }) =>
					comment.authorKind === "agent",
			),
		).toMatchObject({ authorId: "faux", text: "on it" });
		expect(
			page.comments.find(
				(comment: { id: number }) => comment.id === woken.body.id,
			),
		).toMatchObject({
			authorKind: "user",
			authorId: "ada",
			attachments: [expect.objectContaining({ name: "report.txt" })],
		});
	}, 15_000);

	it("keeps Issue payloads flat and ignores removed parent inputs", async () => {
		await addUser(ada);
		const call = app(ada);
		const { workspaceId, task, bug } = await workspace(call);
		const parent = await call("POST", `/api/workspaces/${workspaceId}/issues`, {
			title: "Parent",
			typeId: bug.id,
			status: "done",
		});
		const parentId = parent.body.issue.id as string;
		const child = await call("POST", `/api/workspaces/${workspaceId}/issues`, {
			title: "Child",
			parentId,
		});
		expect(child.status).toBe(200);
		expect(child.body.issue).not.toHaveProperty("parentId");
		expect(child.body.issue.typeId).toBe(task.id);
		expect(child.body.issue.status).toBe("todo");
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
