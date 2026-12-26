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
import * as schema from "@orqestra/db/schema";
import { memoryStore } from "@orqestra/db/store";
import { eq } from "drizzle-orm";
import { createApp, type User } from "./app.ts";
import { createCapabilities } from "./capabilities.ts";
import { seedGeneralAgent } from "./test-agent.ts";

// Needs a migrated, throwaway Postgres: TEST_DATABASE_URL, wiped before every test (see test-env.ts)
const url = process.env.TEST_DATABASE_URL;

const faux = fauxProvider({ provider: "faux", models: [{ id: "faux-1" }] });
const agent = (id: string, name: string): AgentDefinition => ({
	id,
	name,
	description: "test Agent",
	instructions: "",
	default: id === "faux",
	pickable: true,
	toolPolicy: { builtin: [], mcp: [], skills: [], personal: false },
});
const config = {
	agents: [agent("faux", "Faux Agent"), agent("other", "Other Agent")],
	models: faux.models,
	defaultAgent: agent("faux", "Faux Agent"),
	skills: {},
	tools: {},
	mcpServers: {},
	limits: { ...DEFAULT_LIMITS },
} as unknown as Snapshots;
const store = memoryStore();
const conversations = createConversations({
	store: store.store,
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
const ed: User = { id: "ed", name: "Ed", email: "ed@x.io", admin: false };
const admin: User = {
	id: "admin",
	name: "Admin",
	email: "admin@x.io",
	admin: true,
};

const addUser = (user: User) =>
	db.execute(`insert into "user" (id, name, email, last_active_at)
		values ('${user.id}', '${user.name}', '${user.email}', now())
		on conflict (id) do update set email = excluded.email`);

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

async function waitFor<T>(read: () => Promise<T>, ok: (value: T) => boolean) {
	for (let i = 0; i < 100; i++) {
		const value = await read();
		if (ok(value)) return value;
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
	throw new Error("timed out");
}

/** A Workspace with `ada` as Owner and `faux` as an Agent Member. */
async function workspace(call: ReturnType<typeof app>, name = "Paper") {
	const workspaceId = (await call("POST", "/api/workspaces", { name })).body
		.id as string;
	await call("POST", `/api/workspaces/${workspaceId}/members`, {
		kind: "agent",
		agentId: "faux",
		role: "editor",
	});
	return workspaceId;
}

/** An Issue with its execution Conversation assigned to `agentId`. */
async function issueConversation(
	call: ReturnType<typeof app>,
	workspaceId: string,
	title: string,
	agentId = "faux",
) {
	const issue = (
		await call("POST", `/api/workspaces/${workspaceId}/issues`, {
			title,
		})
	).body.issue as { id: string; number: number; title: string };
	const commentsUrl = `/api/workspaces/${workspaceId}/issues/${issue.id}/comments`;
	const started = await call("POST", commentsUrl, {
		submissionId: `agent-run-${crypto.randomUUID()}`,
		text: `@${agentId} start`,
		mentions: [{ actorKind: "agent", actorId: agentId }],
	});
	expect(started.status).toBe(200);
	const conversationId = started.body.targets[0].conversationId as string;
	const [owner] = await db
		.select({ userId: schema.conversation.userId })
		.from(schema.conversation)
		.where(eq(schema.conversation.id, conversationId));
	await waitFor(
		() => conversations.get(owner.userId, conversationId),
		(view) => view?.status === "idle" && !!view.messages.length,
	);
	const comments = await call("GET", commentsUrl);
	return {
		issue,
		conversationId,
		commentConversationId: comments.body.conversationId as string,
	};
}

describe.skipIf(!url)("Agent runs through the api", () => {
	let stopWorker: () => Promise<void>;
	beforeAll(async () => {
		stopWorker = await conversations.serveRuns(async (run) => {
			await run.save(fauxAssistantMessage("ok"));
			await run.finish();
		});
	});
	afterAll(() => stopWorker?.());
	beforeEach(async () => {
		await db.$client.query(
			'truncate workspace, conversation, usage, limits, agent, "user" cascade',
		);
		store.objects.clear();
		await seedGeneralAgent(db);
	});

	it("lists a Workspace Issue agent session with its Workspace, Issue, Agent and state", async () => {
		await addUser(ada);
		const call = app(ada);
		const workspaceId = await workspace(call);
		const { issue, conversationId } = await issueConversation(
			call,
			workspaceId,
			"Fix the build",
		);

		const listed = await call("GET", "/api/agents/runs");
		expect(listed.status).toBe(200);
		expect(listed.body.items).toEqual([
			expect.objectContaining({
				id: conversationId,
				kind: "issue",
				workspaceId,
				workspaceName: "Paper",
				workspaceState: "active",
				issueId: issue.id,
				issueNumber: 1,
				issueTitle: "Fix the build",
				title: null,
				agentId: "faux",
				agentName: "Faux Agent",
				status: "idle",
				awaitingReply: false,
				failure: null,
				canStop: true,
				updatedAt: expect.any(String),
			}),
		]);
	});

	it("returns Workspace Issue sessions to Members, never personal or Subagent sessions", async () => {
		await addUser(ada);
		await addUser(bob);
		await addUser(cara);
		await addUser(admin);
		const callAda = app(ada);
		const workspaceId = await workspace(callAda);
		await callAda("POST", `/api/workspaces/${workspaceId}/members`, {
			kind: "user",
			email: "bob@x.io",
			role: "viewer",
		});
		const { conversationId: issueConversationId } = await issueConversation(
			callAda,
			workspaceId,
			"Fix the build",
		);
		const personalId = (
			await callAda("POST", "/api/conversations", {
				agentId: "faux",
				incognito: false,
			})
		).body.id as string;
		const [subagent] = await db
			.insert(schema.conversation)
			.values({
				userId: "ada",
				actorId: "ada",
				workspaceId,
				parentId: issueConversationId,
				agentId: "faux",
			})
			.returning({ id: schema.conversation.id });

		const adaRuns = await callAda("GET", "/api/agents/runs");
		expect(adaRuns.status).toBe(200);
		expect(adaRuns.body.items.map((row: { id: string }) => row.id)).toEqual([
			issueConversationId,
		]);

		const bobRuns = await app(bob)("GET", "/api/agents/runs");
		expect(bobRuns.status).toBe(200);
		expect(bobRuns.body.items.map((row: { id: string }) => row.id)).toEqual([
			issueConversationId,
		]);
		expect(
			bobRuns.body.items.map((row: { id: string }) => row.id),
		).not.toContain(personalId);
		expect(
			bobRuns.body.items.map((row: { id: string }) => row.id),
		).not.toContain(subagent.id);

		for (const outsider of [cara, admin]) {
			const listed = await app(outsider)("GET", "/api/agents/runs");
			expect(listed.status).toBe(200);
			expect(listed.body.items).toEqual([]);
		}
	});

	it("maps existing Conversation state to running, waiting, failed and idle, and filters by status", async () => {
		await addUser(ada);
		const call = app(ada);
		const workspaceId = await workspace(call);
		const ids: string[] = [];
		for (const title of ["running", "waiting", "failed", "idle", "both"])
			ids.push(
				(await issueConversation(call, workspaceId, title)).conversationId,
			);
		const [runningId, waitingId, failedId, idleId, runningWaitingId] = ids;
		await db.execute(
			`update conversation set status = 'running', awaiting_reply = false where id = '${runningId}'`,
		);
		await db.execute(
			`update conversation set status = 'idle', awaiting_reply = true where id = '${waitingId}'`,
		);
		await db.execute(
			`update conversation set status = 'failed', failure = 'spending_limit', awaiting_reply = false where id = '${failedId}'`,
		);
		await db.execute(
			`update conversation set status = 'running', awaiting_reply = true where id = '${runningWaitingId}'`,
		);

		const listed = await call(
			"GET",
			`/api/agents/runs?workspaceId=${workspaceId}`,
		);
		expect(listed.status).toBe(200);
		const byId = new Map<string, Record<string, unknown>>(
			listed.body.items.map((row: { id: string }) => [row.id, row]),
		);
		expect(byId.get(runningId)).toMatchObject({
			status: "running",
			awaitingReply: false,
			failure: null,
		});
		expect(byId.get(waitingId)).toMatchObject({
			status: "waiting",
			awaitingReply: true,
			failure: null,
		});
		expect(byId.get(failedId)).toMatchObject({
			status: "failed",
			awaitingReply: false,
			failure: "spending_limit",
		});
		expect(byId.get(idleId)).toMatchObject({
			status: "idle",
			awaitingReply: false,
			failure: null,
		});
		expect(byId.get(runningWaitingId)).toMatchObject({
			status: "running",
			awaitingReply: true,
		});

		const filtered = async (status: string) =>
			(
				(
					await call(
						"GET",
						`/api/agents/runs?workspaceId=${workspaceId}&status=${status}`,
					)
				).body.items as { id: string }[]
			).map((row) => row.id);
		expect(await filtered("running")).toEqual(
			expect.arrayContaining([runningId, runningWaitingId]),
		);
		expect(await filtered("running")).toHaveLength(2);
		expect(await filtered("waiting")).toEqual([waitingId]);
		expect(await filtered("failed")).toEqual([failedId]);
		expect(await filtered("idle")).toEqual([idleId]);
	});

	it("filters by Workspace and Agent without leaking another Workspace's sessions", async () => {
		await addUser(ada);
		await addUser(bob);
		await addUser(cara);
		const callAda = app(ada);
		const paper = await workspace(callAda, "Paper");
		const other = await workspace(callAda, "Other");
		await callAda("POST", `/api/workspaces/${paper}/members`, {
			kind: "user",
			email: "bob@x.io",
			role: "viewer",
		});
		await callAda("POST", `/api/workspaces/${paper}/members`, {
			kind: "agent",
			agentId: "other",
			role: "editor",
		});
		await callAda("POST", `/api/workspaces/${other}/members`, {
			kind: "agent",
			agentId: "other",
			role: "editor",
		});
		const { conversationId: paperIssue } = await issueConversation(
			callAda,
			paper,
			"Paper issue",
		);
		const { conversationId: paperOther } = await issueConversation(
			callAda,
			paper,
			"Paper other issue",
			"other",
		);
		const { conversationId: otherIssue } = await issueConversation(
			callAda,
			other,
			"Other issue",
			"other",
		);

		const ids = async (path: string, call = callAda) =>
			((await call("GET", path)).body.items as { id: string }[]).map(
				(row) => row.id,
			);
		expect(await ids(`/api/agents/runs?workspaceId=${paper}`)).toEqual(
			expect.arrayContaining([paperIssue, paperOther]),
		);
		expect(await ids(`/api/agents/runs?workspaceId=${paper}`)).toHaveLength(2);
		expect(await ids(`/api/agents/runs?agentId=other`)).toEqual(
			expect.arrayContaining([paperOther, otherIssue]),
		);
		expect(
			await ids(`/api/agents/runs?workspaceId=${paper}&agentId=faux`),
		).toEqual([paperIssue]);
		expect(
			await ids(`/api/agents/runs?workspaceId=${other}&agentId=faux`),
		).toEqual([]);
		expect(
			await ids(`/api/agents/runs?workspaceId=${other}&agentId=other`),
		).toEqual([otherIssue]);

		// a non-Member filtering to a Workspace learns nothing of it
		expect(
			await ids(`/api/agents/runs?workspaceId=${paper}`, app(cara)),
		).toEqual([]);
		// Bob is in Paper but not Other
		const callBob = app(bob);
		expect(await ids(`/api/agents/runs?workspaceId=${paper}`, callBob)).toEqual(
			expect.arrayContaining([paperIssue, paperOther]),
		);
		expect(await ids(`/api/agents/runs?workspaceId=${other}`, callBob)).toEqual(
			[],
		);
	});

	it("pages newest first with a cursor and caps limit at 100", async () => {
		await addUser(ada);
		const call = app(ada);
		const workspaceId = await workspace(call);
		const ids: string[] = [];
		for (const title of ["oldest", "middle", "newest"])
			ids.push(
				(await issueConversation(call, workspaceId, title)).conversationId,
			);
		const [oldest, middle, newest] = ids;
		await db.execute(
			`update conversation set updated_at = '2026-01-01 10:00:00' where id = '${oldest}'`,
		);
		await db.execute(
			`update conversation set updated_at = '2026-01-01 11:00:00' where id = '${middle}'`,
		);
		await db.execute(
			`update conversation set updated_at = '2026-01-01 12:00:00' where id = '${newest}'`,
		);

		const first = await call(
			"GET",
			`/api/agents/runs?workspaceId=${workspaceId}&limit=2`,
		);
		expect(first.status).toBe(200);
		expect(first.body.items.map((row: { id: string }) => row.id)).toEqual([
			newest,
			middle,
		]);
		expect(typeof first.body.next).toBe("string");
		const second = await call(
			"GET",
			`/api/agents/runs?workspaceId=${workspaceId}&limit=2&cursor=${encodeURIComponent(first.body.next)}`,
		);
		expect(second.status).toBe(200);
		expect(second.body.items.map((row: { id: string }) => row.id)).toEqual([
			oldest,
		]);
		expect(second.body.next).toBeUndefined();

		expect(
			(
				await call(
					"GET",
					`/api/agents/runs?workspaceId=${workspaceId}&limit=101`,
				)
			).status,
		).toBe(422);
		expect(
			(await call("GET", `/api/agents/runs?workspaceId=${workspaceId}&limit=0`))
				.status,
		).toBe(422);
		expect(
			(
				await call(
					"GET",
					`/api/agents/runs?workspaceId=${workspaceId}&status=bogus`,
				)
			).status,
		).toBe(422);
		expect(
			(await call("GET", `/api/agents/runs?workspaceId=not-a-uuid`)).status,
		).toBe(422);
	});

	it("signals Stop by the existing Conversation permissions and keeps archived Workspaces readable", async () => {
		await addUser(ada);
		await addUser(bob);
		await addUser(ed);
		const callAda = app(ada);
		const workspaceId = await workspace(callAda);
		await callAda("POST", `/api/workspaces/${workspaceId}/members`, {
			kind: "user",
			email: "bob@x.io",
			role: "viewer",
		});
		await callAda("POST", `/api/workspaces/${workspaceId}/members`, {
			kind: "user",
			email: "ed@x.io",
			role: "editor",
		});
		await callAda("POST", `/api/workspaces/${workspaceId}/members`, {
			kind: "agent",
			agentId: "other",
			role: "editor",
			sponsorUserId: "ed",
		});
		const { conversationId: byAda } = await issueConversation(
			callAda,
			workspaceId,
			"Ada's issue",
		);
		const { conversationId: byEd } = await issueConversation(
			app(ed),
			workspaceId,
			"Ed's issue",
			"other",
		);

		const canStopById = async (user: User) => {
			const listed = await app(user)("GET", "/api/agents/runs");
			return Object.fromEntries(
				listed.body.items.map((row: { id: string; canStop: boolean }) => [
					row.id,
					row.canStop,
				]),
			);
		};
		expect(await canStopById(ada)).toEqual({
			[byAda]: true,
			[byEd]: true,
		});
		expect(await canStopById(bob)).toEqual({
			[byAda]: false,
			[byEd]: false,
		});
		expect(await canStopById(ed)).toEqual({
			[byAda]: false,
			[byEd]: true,
		});

		// every canStop=true Member may actually Stop: the Owner may stop another Sponsor's execution
		expect(
			(await callAda("POST", `/api/conversations/${byEd}/stop`)).status,
		).toBe(200);
		expect(
			(await app(ed)("POST", `/api/conversations/${byAda}/stop`)).status,
		).toBe(404);
		expect(
			(await callAda("POST", `/api/conversations/${byAda}/stop`)).status,
		).toBe(200);

		const archived = await callAda(
			"POST",
			`/api/workspaces/${workspaceId}/archive`,
		);
		expect(archived.status).toBe(200);
		const archivedRuns = await callAda("GET", "/api/agents/runs");
		expect(archivedRuns.status).toBe(200);
		expect(archivedRuns.body.items).toHaveLength(2);
		for (const row of archivedRuns.body.items) {
			expect(row.workspaceState).toBe("archived");
			expect(row.canStop).toBe(false);
		}
		expect(
			(await callAda("POST", `/api/conversations/${byAda}/stop`)).status,
		).toBe(409);
	});
});
