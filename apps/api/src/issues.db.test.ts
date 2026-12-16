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

/** A Workspace with Ada as Owner and a default Status and Type, with its ids. */
async function workspace(call: ReturnType<typeof app>) {
	const workspaceId = (await call("POST", "/api/workspaces", { name: "Paper" }))
		.body.id as string;
	const statuses = (
		await call("GET", `/api/workspaces/${workspaceId}/statuses`)
	).body as { id: string; name: string; type: string }[];
	const types = (
		await call("GET", `/api/workspaces/${workspaceId}/issue-types`)
	).body as { id: string; name: string; isDefault: boolean }[];
	return {
		workspaceId,
		statuses,
		types,
		todo: statuses.find((s) => s.type === "todo") as { id: string },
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

	it("manages Statuses and moves an Issue through a custom Review Status", async () => {
		await addUser(ada);
		await addUser(bob);
		const call = app(ada);
		const { workspaceId, todo } = await workspace(call);
		await call("POST", `/api/workspaces/${workspaceId}/members`, {
			kind: "user",
			email: "bob@x.io",
			role: "viewer",
		});

		const review = await call(
			"POST",
			`/api/workspaces/${workspaceId}/statuses`,
			{
				name: "Review",
				type: "active",
				position: 3,
			},
		);
		expect(review.status).toBe(200);
		const reviewId = review.body.id as string;
		expect(
			(await call("GET", `/api/workspaces/${workspaceId}/statuses`)).body,
		).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					id: reviewId,
					name: "Review",
					type: "active",
				}),
			]),
		);

		const issueId = (
			await call("POST", `/api/workspaces/${workspaceId}/issues`, {
				title: "Review me",
			})
		).body.issue.id as string;
		const moved = await call(
			"PATCH",
			`/api/workspaces/${workspaceId}/issues/${issueId}`,
			{ statusId: reviewId },
		);
		expect(moved).toMatchObject({
			status: 200,
			body: {
				status: { id: reviewId, name: "Review" },
				activity: expect.arrayContaining([
					expect.objectContaining({ kind: "status_changed" }),
				]),
			},
		});
		// a Status still used by an Issue cannot be deleted
		expect(
			await call(
				"DELETE",
				`/api/workspaces/${workspaceId}/statuses/${reviewId}`,
			),
		).toEqual({
			status: 409,
			body: { errors: { statusId: { code: "status_in_use" } } },
		});
		// one from another Workspace is not a Status of this one
		const other = await workspace(call);
		expect(
			await call("PATCH", `/api/workspaces/${workspaceId}/issues/${issueId}`, {
				statusId: other.todo.id,
			}),
		).toEqual({
			status: 422,
			body: { errors: { statusId: { code: "invalid_status" } } },
		});
		const unused = await call(
			"POST",
			`/api/workspaces/${workspaceId}/statuses`,
			{
				name: "Won't do",
				type: "canceled",
			},
		);
		expect(
			(
				await call(
					"DELETE",
					`/api/workspaces/${workspaceId}/statuses/${unused.body.id}`,
				)
			).status,
		).toBe(200);
		// a Viewer cannot manage Statuses, a non-Member reads the Workspace as missing
		expect(
			(
				await app(bob)("POST", `/api/workspaces/${workspaceId}/statuses`, {
					name: "Nope",
					type: "todo",
				})
			).status,
		).toBe(403);
		expect(
			(await app(cara)("GET", `/api/workspaces/${workspaceId}/statuses`))
				.status,
		).toBe(404);
		// archived Workspaces are read-only
		await call("POST", `/api/workspaces/${workspaceId}/archive`);
		expect(
			(
				await call("POST", `/api/workspaces/${workspaceId}/statuses`, {
					name: "Late",
					type: "todo",
				})
			).status,
		).toBe(409);
		// the default Status is still there
		expect(typeof todo.id).toBe("string");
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

	it("sets, clears and returns an Issue's Lead through the api", async () => {
		await addUser(ada);
		await addUser(bob);
		await addUser(cara);
		await addUser({
			id: "dave",
			name: "Dave",
			email: "dave@x.io",
			admin: false,
		});
		await addAgentRow("faux", "Faux");
		const call = app(ada);
		const { workspaceId } = await workspace(call);
		for (const [email, role] of [
			["bob@x.io", "editor"],
			["cara@x.io", "viewer"],
		] as const)
			expect(
				(
					await call("POST", `/api/workspaces/${workspaceId}/members`, {
						kind: "user",
						email,
						role,
					})
				).status,
			).toBe(200);
		expect(
			(
				await call("POST", `/api/workspaces/${workspaceId}/members`, {
					kind: "agent",
					agentId: "faux",
					role: "editor",
				})
			).status,
		).toBe(200);

		const created = await call(
			"POST",
			`/api/workspaces/${workspaceId}/issues`,
			{
				title: "Led from the start",
				leadUserId: "bob",
			},
		);
		expect(created).toMatchObject({
			status: 200,
			body: {
				issue: { leadUserId: "bob" },
				lead: { id: "bob", name: "Bob", email: "bob@x.io" },
			},
		});
		const issueId = created.body.issue.id as string;
		expect(created.body.activity).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					kind: "issue_lead_changed",
					subjectKind: "issue",
					subjectId: issueId,
					payload: { previous: null, next: "bob" },
				}),
			]),
		);
		expect((await app(bob)("GET", "/api/inbox")).body.items).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					reason: "assigned",
					subjectKind: "issue",
					subjectId: issueId,
				}),
			]),
		);
		expect(
			(await call("GET", `/api/workspaces/${workspaceId}/issues`)).body.issues,
		).toEqual([
			expect.objectContaining({
				id: issueId,
				leadUserId: "bob",
				lead: { id: "bob", name: "Bob", email: "bob@x.io" },
			}),
		]);

		const cleared = await call(
			"PATCH",
			`/api/workspaces/${workspaceId}/issues/${issueId}`,
			{ leadUserId: null },
		);
		expect(cleared).toMatchObject({
			status: 200,
			body: {
				issue: { leadUserId: null },
				lead: null,
			},
		});
		expect(
			cleared.body.activity
				.filter(
					(event: { kind: string }) => event.kind === "issue_lead_changed",
				)
				.map((event: { payload: unknown }) => event.payload),
		).toEqual([
			{ previous: null, next: "bob" },
			{ previous: "bob", next: null },
		]);

		// only User Members may be the Lead
		for (const leadUserId of ["faux", "dave"]) {
			const refused = await call(
				"POST",
				`/api/workspaces/${workspaceId}/issues`,
				{
					title: "Bad lead",
					leadUserId,
				},
			);
			expect(refused).toEqual({
				status: 422,
				body: { errors: { leadUserId: { code: "lead_invalid" } } },
			});
			expect(
				await call(
					"PATCH",
					`/api/workspaces/${workspaceId}/issues/${issueId}`,
					{
						leadUserId,
					},
				),
			).toEqual({
				status: 422,
				body: { errors: { leadUserId: { code: "lead_invalid" } } },
			});
		}

		// a Viewer writes no Lead; an archived Workspace is read-only
		const viewer = app(cara);
		expect(
			await viewer("POST", `/api/workspaces/${workspaceId}/issues`, {
				title: "No",
				leadUserId: "bob",
			}),
		).toEqual({
			status: 403,
			body: { errors: { workspace: { code: "forbidden" } } },
		});
		expect(
			await viewer(
				"PATCH",
				`/api/workspaces/${workspaceId}/issues/${issueId}`,
				{
					leadUserId: "bob",
				},
			),
		).toEqual({
			status: 403,
			body: { errors: { workspace: { code: "forbidden" } } },
		});
		await call("POST", `/api/workspaces/${workspaceId}/archive`);
		expect(
			await call("PATCH", `/api/workspaces/${workspaceId}/issues/${issueId}`, {
				leadUserId: "bob",
			}),
		).toEqual({
			status: 409,
			body: { errors: { workspace: { code: "archived" } } },
		});
		expect(
			await call("POST", `/api/workspaces/${workspaceId}/issues`, {
				title: "Late",
				leadUserId: "bob",
			}),
		).toEqual({
			status: 409,
			body: { errors: { workspace: { code: "archived" } } },
		});
	});

	it("creates an Issue with its Type, Status and custom Fields, and reads it back", async () => {
		await addUser(ada);
		const call = app(ada);
		const { workspaceId, todo, task } = await workspace(call);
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
				statusId: todo.id,
				createdByKind: "user",
				createdById: "ada",
			},
			type: { id: task.id, name: "Task" },
			status: { id: todo.id, name: "Todo", type: "todo" },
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
		// the list shows the Issue with its Type and Status
		expect(await call("GET", `/api/workspaces/${workspaceId}/issues`)).toEqual({
			status: 200,
			body: {
				issues: [
					expect.objectContaining({
						id: issueId,
						title: "Fix the paper",
						type: expect.objectContaining({ id: task.id, name: "Task" }),
						status: expect.objectContaining({ id: todo.id, name: "Todo" }),
					}),
				],
			},
		});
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

	it("creates and moves sub-issues, returns hierarchy shapes and maps parent errors", async () => {
		await addUser(ada);
		const call = app(ada);
		const { workspaceId, statuses, todo, bug } = await workspace(call);
		const done = statuses.find((status) => status.type === "done") as {
			id: string;
		};
		const createdParent = await call(
			"POST",
			`/api/workspaces/${workspaceId}/issues`,
			{ title: "Parent", typeId: bug.id, priority: "urgent" },
		);
		expect(createdParent.status).toBe(200);
		expect(createdParent.body).toMatchObject({
			issue: {
				title: "Parent",
				parentId: null,
				number: 1,
				typeId: bug.id,
				priority: "urgent",
			},
			parent: null,
			subIssues: [],
			progress: { total: 0, done: 0 },
		});
		const parentId = createdParent.body.issue.id as string;

		const createdChild = await call(
			"POST",
			`/api/workspaces/${workspaceId}/issues`,
			{ title: "Child", parentId },
		);
		expect(createdChild.status).toBe(200);
		expect(createdChild.body).toMatchObject({
			issue: {
				title: "Child",
				parentId,
				number: 2,
				typeId: bug.id,
				priority: "urgent",
				statusId: todo.id,
			},
			parent: {
				id: parentId,
				number: 1,
				title: "Parent",
				type: { id: bug.id, name: "Bug" },
				status: { id: todo.id, name: "Todo", type: "todo" },
			},
			subIssues: [],
			progress: { total: 0, done: 0 },
		});
		const childId = createdChild.body.issue.id as string;

		expect(
			(await call("GET", `/api/workspaces/${workspaceId}/issues/${parentId}`))
				.body,
		).toMatchObject({
			parent: null,
			subIssues: [
				{
					id: childId,
					number: 2,
					title: "Child",
					type: { id: bug.id, name: "Bug" },
					status: { id: todo.id, name: "Todo", type: "todo" },
				},
			],
			progress: { total: 1, done: 0 },
		});

		expect(
			(
				await call(
					"PATCH",
					`/api/workspaces/${workspaceId}/issues/${childId}`,
					{
						statusId: done.id,
					},
				)
			).status,
		).toBe(200);
		expect(
			(await call("GET", `/api/workspaces/${workspaceId}/issues/${parentId}`))
				.body,
		).toMatchObject({ progress: { total: 1, done: 1 } });

		const list = await call("GET", `/api/workspaces/${workspaceId}/issues`);
		expect(list.status).toBe(200);
		const rows = new Map(
			(list.body.issues as { title: string }[]).map((row) => [row.title, row]),
		);
		expect(rows.get("Parent")).toMatchObject({
			parentId: null,
			subIssueTotal: 1,
			subIssueDone: 1,
		});
		expect(rows.get("Child")).toMatchObject({
			parentId,
			subIssueTotal: 0,
			subIssueDone: 0,
		});

		const missingId = "00000000-0000-0000-0000-000000000000";
		expect(
			await call("POST", `/api/workspaces/${workspaceId}/issues`, {
				title: "Missing parent",
				parentId: missingId,
			}),
		).toEqual({
			status: 404,
			body: { errors: { parentId: { code: "not_found" } } },
		});
		const other = await workspace(call);
		const foreignId = (
			await call("POST", `/api/workspaces/${other.workspaceId}/issues`, {
				title: "Foreign",
			})
		).body.issue.id as string;
		expect(
			await call("POST", `/api/workspaces/${workspaceId}/issues`, {
				title: "Foreign parent",
				parentId: foreignId,
			}),
		).toEqual({
			status: 422,
			body: { errors: { parentId: { code: "invalid_parent" } } },
		});
		expect(
			await call("PATCH", `/api/workspaces/${workspaceId}/issues/${parentId}`, {
				parentId,
			}),
		).toEqual({
			status: 422,
			body: { errors: { parentId: { code: "parent_cycle" } } },
		});
		expect(
			await call("PATCH", `/api/workspaces/${workspaceId}/issues/${parentId}`, {
				parentId: childId,
			}),
		).toEqual({
			status: 422,
			body: { errors: { parentId: { code: "parent_cycle" } } },
		});
		expect(
			await call("PATCH", `/api/workspaces/${workspaceId}/issues/${childId}`, {
				parentId: "not-a-uuid",
			}),
		).toMatchObject({ status: 422 });

		const removed = await call(
			"PATCH",
			`/api/workspaces/${workspaceId}/issues/${childId}`,
			{ parentId: null },
		);
		expect(removed).toMatchObject({
			status: 200,
			body: {
				issue: { parentId: null },
				parent: null,
			},
		});
		expect(removed.body.activity).toContainEqual(
			expect.objectContaining({
				kind: "issue_parent_changed",
				payload: { from: parentId, to: null },
			}),
		);
		expect(
			(await call("GET", `/api/workspaces/${workspaceId}/issues/${parentId}`))
				.body,
		).toMatchObject({ subIssues: [], progress: { total: 0, done: 0 } });

		let leaf = parentId;
		for (let level = 2; level <= 8; level++) {
			const nested = await call(
				"POST",
				`/api/workspaces/${workspaceId}/issues`,
				{
					title: `Level ${level}`,
					parentId: leaf,
				},
			);
			expect(nested.status).toBe(200);
			leaf = nested.body.issue.id as string;
		}
		expect(
			await call("POST", `/api/workspaces/${workspaceId}/issues`, {
				title: "Too deep",
				parentId: leaf,
			}),
		).toEqual({
			status: 422,
			body: { errors: { parentId: { code: "parent_depth" } } },
		});
	});

	it("adds and removes Issue relations through the api and returns them on both sides", async () => {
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

		const added = await call(
			"POST",
			`/api/workspaces/${workspaceId}/issues/${issueA}/relations`,
			{ relatedIssueId: issueB, kind: "blocks" },
		);
		expect(added).toMatchObject({
			status: 200,
			body: {
				kind: "blocks",
				issue: {
					id: issueB,
					number: 2,
					title: "B",
					type: expect.objectContaining({ name: "Task" }),
					status: expect.objectContaining({ name: "Todo", type: "todo" }),
				},
			},
		});
		const relationId = added.body.id as string;
		expect(typeof relationId).toBe("string");

		const detailA = (
			await call("GET", `/api/workspaces/${workspaceId}/issues/${issueA}`)
		).body;
		expect(detailA.relations).toEqual([
			expect.objectContaining({
				id: relationId,
				kind: "blocks",
				issue: {
					id: issueB,
					number: 2,
					title: "B",
					type: expect.objectContaining({ name: "Task", isDefault: true }),
					status: expect.objectContaining({
						name: "Todo",
						type: "todo",
						position: 0,
					}),
				},
			}),
		]);
		expect(detailA.activity).toContainEqual(
			expect.objectContaining({
				kind: "issue_relation_added",
				subjectKind: "issue",
				subjectId: issueA,
				payload: {
					relationId,
					relatedIssueId: issueB,
					kind: "blocks",
					relatedNumber: 2,
					relatedTitle: "B",
				},
			}),
		);
		const detailB = (
			await call("GET", `/api/workspaces/${workspaceId}/issues/${issueB}`)
		).body;
		expect(detailB.relations).toEqual([
			expect.objectContaining({
				id: relationId,
				kind: "blocked_by",
				issue: expect.objectContaining({ id: issueA, number: 1, title: "A" }),
			}),
		]);

		// removing from the opposite side works through its endpoint
		expect(
			(
				await call(
					"DELETE",
					`/api/workspaces/${workspaceId}/issues/${issueB}/relations/${relationId}`,
				)
			).status,
		).toBe(200);
		expect(
			(await call("GET", `/api/workspaces/${workspaceId}/issues/${issueA}`))
				.body.relations,
		).toEqual([]);
		expect(
			(await call("GET", `/api/workspaces/${workspaceId}/issues/${issueB}`))
				.body.relations,
		).toEqual([]);
		expect(
			(await call("GET", `/api/workspaces/${workspaceId}/issues/${issueB}`))
				.body.activity,
		).toContainEqual(
			expect.objectContaining({
				kind: "issue_relation_removed",
				subjectId: issueB,
				payload: {
					relationId,
					relatedIssueId: issueA,
					kind: "blocked_by",
					relatedNumber: 1,
					relatedTitle: "A",
				},
			}),
		);
	});

	it("maps relation errors to the Workspace envelope and enforces roles", async () => {
		await addUser(ada);
		await addUser(bob);
		const call = app(ada);
		const { workspaceId } = await workspace(call);
		await call("POST", `/api/workspaces/${workspaceId}/members`, {
			kind: "user",
			email: "bob@x.io",
			role: "viewer",
		});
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
		const issueC = (
			await call("POST", `/api/workspaces/${workspaceId}/issues`, {
				title: "C",
			})
		).body.issue.id as string;
		const missingId = "00000000-0000-0000-0000-000000000000";
		const relationsUrl = `/api/workspaces/${workspaceId}/issues/${issueA}/relations`;

		const added = await call("POST", relationsUrl, {
			relatedIssueId: issueB,
			kind: "related",
		});
		expect(added.status).toBe(200);
		const relationId = added.body.id as string;

		// a Viewer reads from either side, and gets 403 on writes
		const viewer = app(bob);
		expect(
			(await viewer("GET", `/api/workspaces/${workspaceId}/issues/${issueB}`))
				.body.relations,
		).toEqual([expect.objectContaining({ id: relationId, kind: "related" })]);
		expect(
			await viewer("POST", relationsUrl, {
				relatedIssueId: issueC,
				kind: "blocks",
			}),
		).toEqual({
			status: 403,
			body: { errors: { workspace: { code: "forbidden" } } },
		});
		expect(
			await viewer(
				"DELETE",
				`/api/workspaces/${workspaceId}/issues/${issueA}/relations/${relationId}`,
			),
		).toEqual({
			status: 403,
			body: { errors: { workspace: { code: "forbidden" } } },
		});
		// a non-Member reads the Workspace as missing
		expect(
			await app(cara)("POST", relationsUrl, {
				relatedIssueId: issueC,
				kind: "blocks",
			}),
		).toEqual({
			status: 404,
			body: { errors: { workspace: { code: "not_found" } } },
		});

		// duplicate, self and cross-Workspace are 422; missing related Issue is 404
		expect(
			await call("POST", relationsUrl, {
				relatedIssueId: issueB,
				kind: "blocks",
			}),
		).toEqual({
			status: 422,
			body: { errors: { relatedIssueId: { code: "relation_duplicate" } } },
		});
		expect(
			await call("POST", relationsUrl, {
				relatedIssueId: issueA,
				kind: "blocks",
			}),
		).toEqual({
			status: 422,
			body: { errors: { relatedIssueId: { code: "invalid_relation" } } },
		});
		const other = await workspace(call);
		const foreignId = (
			await call("POST", `/api/workspaces/${other.workspaceId}/issues`, {
				title: "Foreign",
			})
		).body.issue.id as string;
		expect(
			await call("POST", relationsUrl, {
				relatedIssueId: foreignId,
				kind: "blocks",
			}),
		).toEqual({
			status: 422,
			body: { errors: { relatedIssueId: { code: "invalid_relation" } } },
		});
		expect(
			await call("POST", relationsUrl, {
				relatedIssueId: missingId,
				kind: "blocks",
			}),
		).toEqual({
			status: 404,
			body: { errors: { relatedIssueId: { code: "not_found" } } },
		});
		expect(
			await call(
				"POST",
				`/api/workspaces/${workspaceId}/issues/${missingId}/relations`,
				{ relatedIssueId: issueB, kind: "blocks" },
			),
		).toEqual({
			status: 404,
			body: { errors: { issueId: { code: "not_found" } } },
		});
		expect(
			await call(
				"POST",
				`/api/workspaces/${workspaceId}/issues/${foreignId}/relations`,
				{ relatedIssueId: issueB, kind: "blocks" },
			),
		).toEqual({
			status: 404,
			body: { errors: { issueId: { code: "not_found" } } },
		});
		// unknown kind and malformed body are refused
		expect(
			(
				await call("POST", relationsUrl, {
					relatedIssueId: issueC,
					kind: "owns",
				})
			).status,
		).toBe(422);
		expect((await call("POST", relationsUrl, { kind: "blocks" })).status).toBe(
			422,
		);

		// deleting through the wrong Issue or a missing relation is 404
		expect(
			await call(
				"DELETE",
				`/api/workspaces/${workspaceId}/issues/${issueC}/relations/${relationId}`,
			),
		).toEqual({
			status: 404,
			body: { errors: { relationId: { code: "not_found" } } },
		});
		expect(
			await call(
				"DELETE",
				`/api/workspaces/${workspaceId}/issues/${issueA}/relations/${missingId}`,
			),
		).toEqual({
			status: 404,
			body: { errors: { relationId: { code: "not_found" } } },
		});
		expect(
			await call(
				"DELETE",
				`/api/workspaces/${workspaceId}/issues/${missingId}/relations/${relationId}`,
			),
		).toEqual({
			status: 404,
			body: { errors: { issueId: { code: "not_found" } } },
		});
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

	it("creates and lists Issue Templates through the api", async () => {
		await addUser(ada);
		await addUser(cara);
		const call = app(ada);
		const { workspaceId, todo, task } = await workspace(call);
		await call("POST", `/api/workspaces/${workspaceId}/members`, {
			kind: "user",
			email: "cara@x.io",
			role: "viewer",
		});

		const created = await call(
			"POST",
			`/api/workspaces/${workspaceId}/issue-templates`,
			{
				name: "  Bug report  ",
				typeId: task.id,
				statusId: todo.id,
				priority: "high",
				fieldValues: {},
				body: "## Steps",
			},
		);
		expect(created).toEqual({
			status: 200,
			body: expect.objectContaining({
				workspaceId,
				name: "Bug report",
				typeId: task.id,
				statusId: todo.id,
				priority: "high",
				body: "## Steps",
				position: 0,
				createdByKind: "user",
				createdById: "ada",
			}),
		});
		expect(
			await app(cara)("GET", `/api/workspaces/${workspaceId}/issue-templates`),
		).toEqual({ status: 200, body: [created.body] });
	});

	it("updates, deletes and validates Issue Templates with roles and archive", async () => {
		await addUser(ada);
		await addUser(bob);
		await addUser(cara);
		const owner = app(ada);
		const editor = app(bob);
		const viewer = app(cara);
		const eve = app({
			id: "eve",
			name: "Eve",
			email: "eve@x.io",
			admin: false,
		});
		const { workspaceId, todo, task } = await workspace(owner);
		await owner("POST", `/api/workspaces/${workspaceId}/members`, {
			kind: "user",
			email: "bob@x.io",
			role: "editor",
		});
		await owner("POST", `/api/workspaces/${workspaceId}/members`, {
			kind: "user",
			email: "cara@x.io",
			role: "viewer",
		});
		const field = await owner("POST", `/api/workspaces/${workspaceId}/fields`, {
			key: "impact",
			name: "Impact",
			type: "text",
		});
		expect(field.status).toBe(200);

		const created = await owner(
			"POST",
			`/api/workspaces/${workspaceId}/issue-templates`,
			{
				name: "Crash",
				typeId: task.id,
				statusId: todo.id,
				priority: "high",
				fieldValues: { impact: "Data loss" },
				body: "## Steps",
			},
		);
		const templateId = created.body.id as string;
		expect(
			await editor(
				"PATCH",
				`/api/workspaces/${workspaceId}/issue-templates/${templateId}`,
				{
					name: "Crash report",
					priority: "urgent",
					fieldValues: { impact: "Crash" },
					body: "New body",
					position: 2,
				},
			),
		).toEqual({
			status: 200,
			body: expect.objectContaining({
				id: templateId,
				name: "Crash report",
				priority: "urgent",
				fieldValues: { impact: "Crash" },
				body: "New body",
				position: 2,
			}),
		});
		expect(
			await editor(
				"PATCH",
				`/api/workspaces/${workspaceId}/issue-templates/${templateId}`,
				{ typeId: null, statusId: null, priority: null },
			),
		).toEqual({
			status: 200,
			body: expect.objectContaining({
				typeId: null,
				statusId: null,
				priority: null,
			}),
		});

		for (const call of [
			() =>
				viewer("POST", `/api/workspaces/${workspaceId}/issue-templates`, {
					name: "Nope",
				}),
			() =>
				viewer(
					"PATCH",
					`/api/workspaces/${workspaceId}/issue-templates/${templateId}`,
					{ name: "Nope" },
				),
			() =>
				viewer(
					"DELETE",
					`/api/workspaces/${workspaceId}/issue-templates/${templateId}`,
				),
		]) {
			expect(await call()).toEqual({
				status: 403,
				body: { errors: { workspace: { code: "forbidden" } } },
			});
		}
		expect(
			await eve("GET", `/api/workspaces/${workspaceId}/issue-templates`),
		).toEqual({
			status: 404,
			body: { errors: { workspace: { code: "not_found" } } },
		});
		expect(
			await eve("POST", `/api/workspaces/${workspaceId}/issue-templates`, {
				name: "Eve",
			}),
		).toEqual({
			status: 404,
			body: { errors: { workspace: { code: "not_found" } } },
		});

		const badBodies = [
			["name", { name: "" }],
			["name", { name: "x".repeat(61) }],
			["priority", { name: "Bad", priority: "highest" }],
			["body", { name: "Bad", body: "b".repeat(20_001) }],
			["fieldValues", { name: "Bad", fieldValues: [] }],
			["position", { name: "Bad", position: -1 }],
		] as const;
		for (const [field, body] of badBodies) {
			const response = await owner(
				"POST",
				`/api/workspaces/${workspaceId}/issue-templates`,
				body,
			);
			expect(response.status).toBe(422);
			expect(response.body.errors[field]).toBeDefined();
		}
		const other = await workspace(owner);
		expect(
			await owner("POST", `/api/workspaces/${workspaceId}/issue-templates`, {
				name: "Bad",
				typeId: other.task.id,
			}),
		).toEqual({
			status: 422,
			body: { errors: { typeId: { code: "invalid_issue_type" } } },
		});
		expect(
			await owner("POST", `/api/workspaces/${workspaceId}/issue-templates`, {
				name: "Bad",
				statusId: other.todo.id,
			}),
		).toEqual({
			status: 422,
			body: { errors: { statusId: { code: "invalid_status" } } },
		});
		expect(
			await owner("POST", `/api/workspaces/${workspaceId}/issue-templates`, {
				name: "Bad",
				fieldValues: { missing: "x" },
			}),
		).toEqual({
			status: 422,
			body: { errors: { fieldValues: { code: "invalid_field_values" } } },
		});

		// deleting a referenced Type, Status or Field clears or keeps the template's stored values
		const tempType = await owner(
			"POST",
			`/api/workspaces/${workspaceId}/issue-types`,
			{ name: "Temporary type" },
		);
		const tempStatus = await owner(
			"POST",
			`/api/workspaces/${workspaceId}/statuses`,
			{ name: "Temporary status", type: "active" },
		);
		const stale = await owner(
			"POST",
			`/api/workspaces/${workspaceId}/issue-templates`,
			{
				name: "Stale",
				typeId: tempType.body.id,
				statusId: tempStatus.body.id,
				fieldValues: { impact: "Kept" },
			},
		);
		expect(
			(
				await owner(
					"DELETE",
					`/api/workspaces/${workspaceId}/fields/${field.body.id}`,
				)
			).status,
		).toBe(200);
		await owner(
			"DELETE",
			`/api/workspaces/${workspaceId}/issue-types/${tempType.body.id}`,
		);
		await owner(
			"DELETE",
			`/api/workspaces/${workspaceId}/statuses/${tempStatus.body.id}`,
		);
		expect(
			(
				await owner("GET", `/api/workspaces/${workspaceId}/issue-templates`)
			).body.find((item: { id: string }) => item.id === stale.body.id),
		).toEqual(
			expect.objectContaining({
				typeId: null,
				statusId: null,
				fieldValues: { impact: "Kept" },
			}),
		);

		expect(
			(
				await editor(
					"DELETE",
					`/api/workspaces/${workspaceId}/issue-templates/${templateId}`,
				)
			).status,
		).toBe(200);
		expect(
			await editor(
				"DELETE",
				`/api/workspaces/${workspaceId}/issue-templates/${templateId}`,
			),
		).toEqual({
			status: 404,
			body: { errors: { templateId: { code: "not_found" } } },
		});
		expect(
			(
				await owner("GET", `/api/workspaces/${workspaceId}/issue-templates`)
			).body.map((item: { name: string }) => item.name),
		).toEqual(["Stale"]);

		await owner("POST", `/api/workspaces/${workspaceId}/archive`);
		expect(
			(await viewer("GET", `/api/workspaces/${workspaceId}/issue-templates`))
				.status,
		).toBe(200);
		expect(
			await owner("POST", `/api/workspaces/${workspaceId}/issue-templates`, {
				name: "Too late",
			}),
		).toEqual({
			status: 409,
			body: { errors: { workspace: { code: "archived" } } },
		});
		expect(
			await owner(
				"PATCH",
				`/api/workspaces/${workspaceId}/issue-templates/${stale.body.id}`,
				{ name: "Too late" },
			),
		).toEqual({
			status: 409,
			body: { errors: { workspace: { code: "archived" } } },
		});
		expect(
			await owner(
				"DELETE",
				`/api/workspaces/${workspaceId}/issue-templates/${stale.body.id}`,
			),
		).toEqual({
			status: 409,
			body: { errors: { workspace: { code: "archived" } } },
		});
	});
});
