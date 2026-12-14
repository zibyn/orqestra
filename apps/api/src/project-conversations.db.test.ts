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
	agents: [agent("faux"), agent("other")],
	models: faux.models,
	defaultAgent: agent("faux"),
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

const ada: User = {
	id: "ada",
	name: "Ada",
	email: "ada@x.io",
	admin: false,
};
const bob: User = {
	id: "bob",
	name: "Bob",
	email: "bob@x.io",
	admin: false,
};
const cara: User = {
	id: "cara",
	name: "Cara",
	email: "cara@x.io",
	admin: false,
};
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

/** The User's text, the first content part of a message a reference block may follow. */
const userText = (message: unknown) => {
	const content = (message as { content?: unknown }).content;
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return String((content[0] as { text?: unknown })?.text ?? "");
};

describe.skipIf(!url)("Private project conversations through the api", () => {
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
			'truncate project, conversation, usage, limits, agent, "user" cascade',
		);
		store.objects.clear();
		await seedGeneralAgent(db);
	});

	/** A Project owned by `owner` with `viewer` as a Viewer and the `faux` Agent Member. */
	async function project(call: ReturnType<typeof app>) {
		const projectId = (await call("POST", "/api/projects", { name: "Paper" }))
			.body.id as string;
		await call("POST", `/api/projects/${projectId}/members`, {
			kind: "user",
			email: "bob@x.io",
			role: "viewer",
		});
		await call("POST", `/api/projects/${projectId}/members`, {
			kind: "agent",
			agentId: "faux",
			role: "editor",
		});
		return projectId;
	}

	it("creates many chats per User and lists only the caller's", async () => {
		await addUser(ada);
		await addUser(bob);
		await addUser(cara);
		await addUser(admin);
		const call = app(ada);
		const projectId = await project(call);

		const first = await call(
			"POST",
			`/api/projects/${projectId}/conversations`,
			{
				agentId: "faux",
			},
		);
		expect(first.status).toBe(200);
		const second = await call(
			"POST",
			`/api/projects/${projectId}/conversations`,
			{ agentId: "faux" },
		);
		expect(second.body.id).not.toBe(first.body.id);

		const listed = await call(
			"GET",
			`/api/projects/${projectId}/conversations`,
		);
		expect(listed.body.map((c: { id: string }) => c.id)).toEqual([
			second.body.id,
			first.body.id,
		]);
		expect(listed.body[0]).toMatchObject({
			title: null,
			agentId: "faux",
			agent: { id: "faux", name: "faux" },
			unread: false,
			unreadCount: 0,
		});

		// the Viewer writes their own and sees only it
		const viewer = app(bob);
		const own = await viewer(
			"POST",
			`/api/projects/${projectId}/conversations`,
			{ agentId: "faux" },
		);
		expect(
			(
				await viewer("GET", `/api/projects/${projectId}/conversations`)
			).body.map((c: { id: string }) => c.id),
		).toEqual([own.body.id]);

		// the chat is personal: another Member, the Owner and an Admin cannot read it
		expect(
			(await viewer("GET", `/api/conversations/${first.body.id}`)).status,
		).toBe(404);
		expect(
			(await app(admin)("GET", `/api/conversations/${first.body.id}`)).status,
		).toBe(404);
		const view = await call("GET", `/api/conversations/${first.body.id}`);
		expect(view.body).toMatchObject({
			id: first.body.id,
			private: true,
			contextProjectId: projectId,
			project: {
				id: projectId,
				name: "Paper",
				role: "owner",
				state: "active",
			},
		});

		// a non-Member reads the Project as missing
		expect(
			(await app(cara)("GET", `/api/projects/${projectId}/conversations`))
				.status,
		).toBe(404);
		expect(
			(
				await app(cara)("POST", `/api/projects/${projectId}/conversations`, {
					agentId: "faux",
				})
			).status,
		).toBe(404);
		// an Agent that is not a Project Agent Member cannot be picked
		expect(
			(
				await call("POST", `/api/projects/${projectId}/conversations`, {
					agentId: "other",
				})
			).status,
		).toBe(422);
	});

	it("marks a private chat read for its owner, never backwards", async () => {
		await addUser(ada);
		await addUser(bob);
		const call = app(ada);
		const projectId = await project(call);
		const created = await call(
			"POST",
			`/api/projects/${projectId}/conversations`,
			{ agentId: "faux" },
		);
		const conversationId = created.body.id as string;
		const [first] = await db
			.insert(schema.message)
			.values({
				conversationId,
				message: { role: "user", content: "one", timestamp: Date.now() },
				model: "faux/faux-1",
				thinkingLevel: "off",
			})
			.returning({ id: schema.message.id });
		const [second] = await db
			.insert(schema.message)
			.values({
				conversationId,
				message: { role: "user", content: "two", timestamp: Date.now() },
				model: "faux/faux-1",
				thinkingLevel: "off",
			})
			.returning({ id: schema.message.id });
		const unreadCount = async () =>
			(
				(await call("GET", `/api/projects/${projectId}/conversations`))
					.body as { unreadCount: number }[]
			)[0].unreadCount;
		expect(await unreadCount()).toBe(2);

		expect(
			(
				await call("POST", `/api/conversations/${conversationId}/read`, {
					lastReadMessageId: second.id,
				})
			).status,
		).toBe(200);
		expect(await unreadCount()).toBe(0);
		// a mark never moves backwards
		await call("POST", `/api/conversations/${conversationId}/read`, {
			lastReadMessageId: first.id,
		});
		expect(await unreadCount()).toBe(0);
		// only its owner may mark it read
		expect(
			(
				await app(bob)("POST", `/api/conversations/${conversationId}/read`, {
					lastReadMessageId: second.id,
				})
			).status,
		).toBe(404);
	});

	it("sends a message with references and refuses them outside a Project conversation", async () => {
		await addUser(ada);
		const call = app(ada);
		const projectId = await project(call);
		const issue = await createIssue("user", "ada", projectId, {
			title: "Discuss the brief",
			body: "The body of the Issue",
		});
		const key = `files/${crypto.randomUUID()}`;
		store.objects.set(key, new TextEncoder().encode("file content"));
		const [file] = await db
			.insert(schema.libraryFile)
			.values({
				userId: "ada",
				projectId,
				name: "notes.md",
				size: 12,
				key,
				origin: "upload",
				scope: "library",
			})
			.returning({ id: schema.libraryFile.id });

		const created = await call(
			"POST",
			`/api/projects/${projectId}/conversations`,
			{ agentId: "faux" },
		);
		const conversationId = created.body.id as string;
		const sent = await call("POST", "/api/messages", {
			conversationId,
			text: "look at these",
			references: { issueIds: [issue.id], fileIds: [file.id] },
		});
		expect(sent.status).toBe(200);
		const view = await waitFor(
			async () =>
				(await call("GET", `/api/conversations/${conversationId}`)).body,
			(v) => v?.messages.some((m: { queued: boolean }) => !m.queued),
		);
		const message = view.messages.find(
			(m: { message: unknown }) => userText(m.message) === "look at these",
		);
		const block = (message.message as { content: { text: string }[] }).content
			.map((part) => part.text)
			.join("\n");
		expect(block).toContain("Discuss the brief");
		expect(block).toContain("The body of the Issue");
		expect(block).toContain("Todo");
		expect(block).toContain("file content");
		expect((message.message as { references?: unknown }).references).toEqual([
			{ subjectKind: "issue", subjectId: issue.id, title: "Discuss the brief" },
			{ subjectKind: "file", subjectId: file.id, title: "notes.md" },
		]);

		// a personal Conversation may not reference anything
		const personal = await call("POST", "/api/conversations", {
			agentId: "faux",
			incognito: false,
		});
		expect(
			(
				await call("POST", "/api/messages", {
					conversationId: personal.body.id,
					text: "not allowed",
					references: { issueIds: [issue.id] },
				})
			).status,
		).toBe(422);
		// another Project's Issue reads as missing
		const other = (await call("POST", "/api/projects", { name: "Other" })).body
			.id as string;
		const foreign = await createIssue("user", "ada", other, {
			title: "Elsewhere",
		});
		expect(
			(
				await call("POST", "/api/messages", {
					conversationId,
					text: "bad",
					references: { issueIds: [foreign.id] },
				})
			).status,
		).toBe(404);
	}, 15_000);
});
