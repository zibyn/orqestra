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
		return { status: response.status, payload: text ? parse(text) : undefined };
	};
}

/** A JSON body, or the raw text when the API answered with something else. */
function parse(text: string) {
	try {
		return JSON.parse(text);
	} catch {
		return text;
	}
}

const call = (user: User) => {
	const request = app(user);
	return async (method: string, path: string, body?: unknown) => {
		const result = await request(method, path, body);
		return { status: result.status, body: result.payload };
	};
};

/** A Project with an Agent Member and a project Thread it is the Agent of. */
async function projectThread(api: ReturnType<typeof call>) {
	await addAgentRow("faux", "Faux");
	const projectId = (await api("POST", "/api/projects", { name: "Paper" })).body
		.id as string;
	await api("POST", `/api/projects/${projectId}/members`, {
		kind: "agent",
		agentId: "faux",
		role: "editor",
	});
	const threadId = (
		await api("POST", `/api/projects/${projectId}/threads`, {
			visibility: "project",
			title: "Plan",
			agentId: "faux",
		})
	).body.id as string;
	return { projectId, threadId };
}

describe.skipIf(!url)(
	"Messages and Conversation extensions through the api",
	() => {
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

		it("gives a mentioned User Attention and replies to a public Thread's authors", async () => {
			await addUser(ada);
			await addUser(bob);
			const api = call(ada);
			const projectId = (await api("POST", "/api/projects", { name: "Paper" }))
				.body.id as string;
			await api("POST", `/api/projects/${projectId}/members`, {
				kind: "user",
				email: "bob@x.io",
				role: "editor",
			});
			const threadId = (
				await api("POST", `/api/projects/${projectId}/threads`, {
					visibility: "project",
					title: "Talk",
				})
			).body.id as string;

			expect(
				(
					await call(bob)("POST", "/api/messages", {
						threadId,
						text: "first",
					})
				).status,
			).toBe(200);
			expect(
				(
					await api("POST", "/api/messages", {
						threadId,
						text: "looking at it @bob",
						mentions: [{ actorKind: "user", actorId: "bob" }],
					})
				).status,
			).toBe(200);

			const inbox = await call(bob)("GET", "/api/inbox");
			const reasons = (inbox.body.items as { reason: string }[]).map(
				(item) => item.reason,
			);
			expect(reasons).toEqual(expect.arrayContaining(["mention", "reply"]));
		});

		it("adds a comment without a Run and wakes the Thread's Agent on ask", async () => {
			await addUser(ada);
			const api = call(ada);
			const { projectId, threadId } = await projectThread(api);

			const commented = await api("POST", "/api/messages", {
				threadId,
				text: "a comment",
			});
			expect(commented).toMatchObject({
				status: 200,
				body: { conversationId: threadId },
			});
			const afterComment = await api(
				"GET",
				`/api/projects/${projectId}/threads/${threadId}`,
			);
			expect(afterComment.body.messages).toMatchObject([
				{
					authorKind: "user",
					authorId: "ada",
					message: { content: "a comment" },
				},
			]);
			// a comment starts no Run
			expect(afterComment.body.status).toBe("idle");
			expect((await conversations.get("ada", threadId))?.status).not.toBe(
				"running",
			);

			// `conversationId` is the same id under its older name; asking wakes the Agent
			const asked = await api("POST", "/api/messages", {
				conversationId: threadId,
				text: "please look",
				mentions: [{ actorKind: "agent", actorId: "faux" }],
				wakeAgent: true,
			});
			expect(asked).toMatchObject({
				status: 200,
				body: { conversationId: threadId },
			});
			const afterAsk = await api(
				"GET",
				`/api/projects/${projectId}/threads/${threadId}`,
			);
			expect(afterAsk.body.messages).toMatchObject([
				expect.objectContaining({ authorId: "ada" }),
				expect.objectContaining({
					authorId: "ada",
					mentions: [{ actorKind: "agent", actorId: "faux" }],
				}),
			]);
			// naming another Agent than the Thread's is refused
			await addAgentRow("helper", "Helper");
			await api("POST", `/api/projects/${projectId}/members`, {
				kind: "agent",
				agentId: "helper",
				role: "editor",
			});
			expect(
				await api("POST", "/api/messages", {
					threadId,
					text: "wake someone else",
					mentions: [{ actorKind: "agent", actorId: "helper" }],
					wakeAgent: true,
				}),
			).toEqual({
				status: 422,
				body: { errors: { threadId: { code: "thread_has_agent" } } },
			});
		});

		it("exposes a Project Thread's shape on the Conversation routes and refuses Incognito", async () => {
			await addUser(ada);
			await addUser(bob);
			await addAgentRow("faux", "Faux");
			const api = call(ada);
			const projectId = (await api("POST", "/api/projects", { name: "Paper" }))
				.body.id as string;
			for (const email of ["bob@x.io"])
				await api("POST", `/api/projects/${projectId}/members`, {
					kind: "user",
					email,
					role: "editor",
				});
			await api("POST", `/api/projects/${projectId}/members`, {
				kind: "agent",
				agentId: "faux",
				role: "editor",
			});
			const issueId = (
				await api("POST", `/api/projects/${projectId}/issues`, {
					title: "Fix it",
				})
			).body.issue.id as string;

			const started = await api("POST", "/api/conversations", {
				agentId: "faux",
				incognito: false,
				projectId,
				issueId,
				visibility: "private",
				participantIds: ["bob"],
			});
			expect(started.status).toBe(200);
			const id = started.body.id as string;

			const seen = await call(bob)("GET", `/api/conversations/${id}`);
			expect(seen.status).toBe(200);
			expect(seen.body).toMatchObject({
				id,
				visibility: "private",
				issueId,
				issueTitle: "Fix it",
				unreadCount: 0,
				project: { id: projectId, name: "Paper", role: "editor" },
			});
			expect(
				(seen.body.participants as { actorId: string }[]).map((p) => p.actorId),
			).toEqual(expect.arrayContaining(["ada", "bob"]));
			// the list carries the same Thread shape beside personal Conversations
			const listed = await call(bob)("GET", "/api/conversations");
			expect(listed.body).toEqual(
				expect.arrayContaining([
					expect.objectContaining({
						id,
						projectId,
						projectName: "Paper",
						visibility: "private",
						issueId,
						issueTitle: "Fix it",
					}),
				]),
			);

			// a personal Conversation keeps its existing shape
			const personal = await api("POST", "/api/conversations", {
				agentId: "faux",
				incognito: false,
			});
			const personalView = await api(
				"GET",
				`/api/conversations/${personal.body.id}`,
			);
			expect(personalView.body.project).toBeNull();
			expect("visibility" in (personalView.body as object)).toBe(false);
			expect("participants" in (personalView.body as object)).toBe(false);
			expect(personalView.body.messages).toEqual([]);

			// participants belong only to a private Thread
			expect(
				await api("POST", "/api/conversations", {
					agentId: "faux",
					incognito: false,
					projectId,
					participantIds: ["bob"],
				}),
			).toEqual({
				status: 422,
				body: { errors: { participantIds: { code: "thread_not_private" } } },
			});
			// Incognito cannot start or join a Project Thread
			for (const extra of [{ projectId }, { threadId: id }])
				expect(
					await api("POST", "/api/conversations", {
						agentId: "faux",
						incognito: true,
						...extra,
					}),
				).toEqual({
					status: 422,
					body: { errors: { incognito: { code: "incognito_project" } } },
				});
		});
	},
);
