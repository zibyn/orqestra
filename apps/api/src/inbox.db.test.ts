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

async function waitFor<T>(read: () => Promise<T>, ok: (value: T) => boolean) {
	for (let i = 0; i < 100; i++) {
		const value = await read();
		if (ok(value)) return value;
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
	throw new Error("timed out");
}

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

	it("aggregates My Work across Workspaces with filters and a cursor", async () => {
		await addUser(ada);
		await addUser(bob);
		const call = app(ada);
		const first = await createWorkspace(call, "Paper");
		await call("POST", `/api/workspaces/${first}/members`, {
			kind: "user",
			email: "bob@x.io",
			role: "editor",
		});
		const issueId = (
			await call("POST", `/api/workspaces/${first}/issues`, {
				title: "Mine",
			})
		).body.issue.id as string;
		await call(
			"POST",
			`/api/workspaces/${first}/issues/${issueId}/participants`,
			{ actorKind: "user", actorId: "bob" },
		);

		const second = await createWorkspace(call, "Other");
		await call("POST", `/api/workspaces/${second}/members`, {
			kind: "user",
			email: "bob@x.io",
			role: "editor",
		});
		const otherIssue = (
			await call("POST", `/api/workspaces/${second}/issues`, {
				title: "Elsewhere",
			})
		).body.issue.id as string;
		await call(
			"POST",
			`/api/workspaces/${second}/issues/${otherIssue}/participants`,
			{ actorKind: "user", actorId: "bob" },
		);

		const work = await app(bob)("GET", "/api/my-work");
		expect(work.status).toBe(200);
		expect(work.body.items).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					kind: "issue",
					id: issueId,
					workspaceId: first,
					workspaceName: "Paper",
				}),
				expect.objectContaining({
					kind: "issue",
					id: otherIssue,
					workspaceId: second,
					workspaceName: "Other",
				}),
			]),
		);
		expect(work.body.items).toHaveLength(2);
		for (const item of work.body.items as Record<string, unknown>[]) {
			expect(item).not.toHaveProperty("type");
			expect(item).not.toHaveProperty("typeId");
		}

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

		// a Workspace filter narrows the list
		const filtered = await app(bob)(
			"GET",
			`/api/my-work?workspaceId=${second}`,
		);
		expect(filtered.body.items).toEqual([
			expect.objectContaining({ id: otherIssue, workspaceId: second }),
		]);
		// a non-Member has nothing, and cannot name a Workspace they are not in
		expect((await app(cara)("GET", "/api/my-work")).body.items).toEqual([]);
		expect(
			(await app(cara)("GET", `/api/my-work?workspaceId=${first}`)).status,
		).toBe(404);
	});

	it("returns Participating, Created and Sponsored agent roles in My Work without Lead, priority or due", async () => {
		await addUser(ada);
		await addUser(bob);
		await addAgentRow("faux", "Faux");
		await addAgentRow("other", "Other");
		const call = app(ada);
		const workspaceId = await createWorkspace(call, "Roles");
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
		await call("POST", `/api/workspaces/${workspaceId}/members`, {
			kind: "agent",
			agentId: "other",
			role: "editor",
			sponsorUserId: "ada",
		});
		const issues = `/api/workspaces/${workspaceId}/issues`;

		const participatingIssue = (
			await call("POST", issues, { title: "Participating" })
		).body.issue.id as string;
		await call("POST", `${issues}/${participatingIssue}/participants`, {
			actorKind: "user",
			actorId: "bob",
		});
		const createdIssue = (await app(bob)("POST", issues, { title: "Created" }))
			.body.issue.id as string;
		await app(bob)("DELETE", `${issues}/${createdIssue}/participants/user/bob`);
		const agentParticipantIssue = (
			await call("POST", issues, { title: "Agent participant" })
		).body.issue.id as string;
		await call("POST", `${issues}/${agentParticipantIssue}/participants`, {
			actorKind: "agent",
			actorId: "faux",
		});
		const agentCommentIssue = (
			await call("POST", issues, { title: "Agent comment" })
		).body.issue.id as string;
		await call("POST", `/api/workspaces/${workspaceId}/handoffs`, {
			submissionId: "inbox-roles-faux",
			issueId: agentCommentIssue,
			instruction: "work",
			agentIds: ["faux"],
		});
		await waitFor(
			async () =>
				(await call("GET", `${issues}/${agentCommentIssue}/comments`)).body,
			(body) =>
				body.comments.some(
					(comment: { authorKind: string | null }) =>
						comment.authorKind === "agent",
				),
		);
		// adding another Agent keeps the old Agent's comment as its work
		await call("POST", `/api/workspaces/${workspaceId}/handoffs`, {
			submissionId: "inbox-roles-other",
			issueId: agentCommentIssue,
			instruction: "also",
			agentIds: ["other"],
		});

		const work = await app(bob)("GET", "/api/my-work");
		expect(work.status).toBe(200);
		const items = work.body.items as {
			id: string;
			roles: string[];
			status: string;
			createdByKind: string;
			createdById: string;
		}[];
		expect(items.map((item) => item.id).sort()).toEqual(
			[
				participatingIssue,
				createdIssue,
				agentParticipantIssue,
				agentCommentIssue,
			].sort(),
		);
		const byId = new Map(items.map((item) => [item.id, item]));
		expect(byId.get(participatingIssue)?.roles).toEqual(["participating"]);
		expect(byId.get(createdIssue)).toMatchObject({
			roles: ["created"],
			createdByKind: "user",
			createdById: "bob",
			status: "open",
		});
		for (const item of items) {
			expect(item).not.toHaveProperty("lead");
			expect(item).not.toHaveProperty("leadUserId");
			expect(item).not.toHaveProperty("priority");
			expect(item).not.toHaveProperty("dueAt");
			expect(item).not.toHaveProperty("statusId");
		}
		expect(byId.get(agentParticipantIssue)?.roles).toEqual(["sponsored"]);
		expect(byId.get(agentCommentIssue)?.roles).toEqual(["sponsored"]);
	});

	it("counts My Work roles across the full result and pages every matching Issue", async () => {
		await addUser(ada);
		await addUser(bob);
		await addUser(cara);
		await addAgentRow("faux", "Faux");
		await addAgentRow("other", "Other");
		const call = app(ada);
		const workspaceId = await createWorkspace(call, "Roles");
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
		await call("POST", `/api/workspaces/${workspaceId}/members`, {
			kind: "agent",
			agentId: "other",
			role: "editor",
			sponsorUserId: "ada",
		});
		const issues = `/api/workspaces/${workspaceId}/issues`;

		// sponsored through the Issue's execution root for bob's Agent
		const conversationAgentIssue = (
			await call("POST", issues, { title: "Conversation Agent" })
		).body.issue.id as string;
		const assigned = await call(
			"POST",
			`/api/workspaces/${workspaceId}/handoffs`,
			{
				submissionId: "inbox-roles-conversation",
				issueId: conversationAgentIssue,
				instruction: "work",
				agentIds: ["faux"],
			},
		);
		expect(assigned.status).toBe(200);
		await waitFor(
			() =>
				conversations.listIssueComments(
					"user",
					"ada",
					workspaceId,
					conversationAgentIssue,
				),
			(page) => page.comments.some((c) => c.authorKind === "agent"),
		);

		const participantIssue = (
			await call("POST", issues, { title: "Participant only" })
		).body.issue.id as string;
		await call("POST", `${issues}/${participantIssue}/participants`, {
			actorKind: "user",
			actorId: "bob",
		});
		const createdParticipantIssue = (
			await app(bob)("POST", issues, { title: "Created and participating" })
		).body.issue.id as string;
		const commentAgentIssue = (
			await call("POST", issues, { title: "Comment Agent" })
		).body.issue.id as string;
		await call("POST", `/api/workspaces/${workspaceId}/handoffs`, {
			submissionId: "inbox-roles-comment-faux",
			issueId: commentAgentIssue,
			instruction: "work",
			agentIds: ["faux"],
		});
		await waitFor(
			async () =>
				(await call("GET", `${issues}/${commentAgentIssue}/comments`)).body,
			(body) =>
				body.comments.some(
					(comment: { authorKind: string | null }) =>
						comment.authorKind === "agent",
				),
		);
		// adding another Agent keeps the sponsored Agent's comment as its work
		await call("POST", `/api/workspaces/${workspaceId}/handoffs`, {
			submissionId: "inbox-roles-comment-other",
			issueId: commentAgentIssue,
			instruction: "also",
			agentIds: ["other"],
		});

		const expected = {
			participating: 2,
			created: 1,
			sponsored: 2,
		};
		const collected: string[] = [];
		let cursor: string | undefined;
		for (let page = 0; page < 3; page++) {
			const response = await app(bob)(
				"GET",
				`/api/my-work?limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
			);
			expect(response.status).toBe(200);
			expect(response.body.counts).toEqual(expected);
			collected.push(
				...(response.body.items as { id: string }[]).map((item) => item.id),
			);
			cursor = response.body.next as string | undefined;
			if (!cursor) break;
		}
		expect(cursor).toBeUndefined();
		expect(collected.sort()).toEqual(
			[
				conversationAgentIssue,
				participantIssue,
				createdParticipantIssue,
				commentAgentIssue,
			].sort(),
		);
		const all = await app(bob)("GET", "/api/my-work?limit=100");
		const byId = new Map(
			(all.body.items as { id: string; roles: string[] }[]).map((item) => [
				item.id,
				item,
			]),
		);
		expect(byId.get(conversationAgentIssue)?.roles).toEqual(["sponsored"]);
		expect(byId.get(commentAgentIssue)?.roles).toEqual(["sponsored"]);
		expect(byId.get(participantIssue)?.roles).toEqual(["participating"]);
		expect(byId.get(createdParticipantIssue)?.roles).toEqual([
			"participating",
			"created",
		]);
		// a non-Member still sees nothing at all
		const none = await app(cara)("GET", "/api/my-work");
		expect(none.body.items).toEqual([]);
		expect(none.body.counts).toEqual({
			participating: 0,
			created: 0,
			sponsored: 0,
		});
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
			(needsMe.body.items as { kind: string }[]).every((item) =>
				["draft", "assigned"].includes(item.kind),
			),
		).toBe(true);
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
