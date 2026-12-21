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
import { createIssue } from "@orqestra/workspaces";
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

async function libraryFile(
	userId: string,
	workspaceId: string | null,
	name: string,
	content: string,
) {
	const key = `files/${crypto.randomUUID()}`;
	store.objects.set(key, new TextEncoder().encode(content));
	const [file] = await db
		.insert(schema.libraryFile)
		.values({
			userId,
			workspaceId,
			name,
			size: content.length,
			key,
			origin: "upload",
			scope: "library",
		})
		.returning({ id: schema.libraryFile.id });
	return file;
}

describe.skipIf(!url)("Conversation references through the api", () => {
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

	/** A Workspace owned by `owner` with `bob` as a Viewer and the `faux` Agent Member. */
	async function workspace(call: ReturnType<typeof app>) {
		const workspaceId = (
			await call("POST", "/api/workspaces", { name: "Paper" })
		).body.id as string;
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
		return workspaceId;
	}

	it("lists personal Files and readable Workspaces' Issues and Files as reference options", async () => {
		await addUser(ada);
		await addUser(bob);
		await addUser(cara);
		const call = app(ada);
		const workspaceId = await workspace(call);
		const issue = await createIssue("user", "ada", workspaceId, {
			title: "Discuss the brief",
		});
		const notes = await libraryFile("ada", workspaceId, "notes.md", "notes");
		const mine = await libraryFile("ada", null, "mine.md", "mine");
		const bobFile = await libraryFile("bob", null, "bob.md", "bob");

		const options = await call("GET", "/api/reference-options");
		expect(options.status).toBe(200);
		expect(options.body).toEqual({
			personalFiles: [{ id: mine.id, name: "mine.md" }],
			workspaces: [
				{
					id: workspaceId,
					name: "Paper",
					issues: [{ id: issue.id, title: "Discuss the brief" }],
					files: [{ id: notes.id, name: "notes.md" }],
				},
			],
		});
		expect(
			(options.body as { personalFiles: { id: string }[] }).personalFiles,
		).not.toContainEqual({ id: bobFile.id, name: "bob.md" });

		// a Viewer sees the Workspace's resources; a non-Member sees none of them
		const viewerOptions = await app(bob)("GET", "/api/reference-options");
		expect(viewerOptions.body).toMatchObject({
			workspaces: [
				expect.objectContaining({
					id: workspaceId,
					issues: [{ id: issue.id, title: "Discuss the brief" }],
				}),
			],
		});
		expect((await app(cara)("GET", "/api/reference-options")).body).toEqual({
			personalFiles: [],
			workspaces: [],
		});
	});

	it("sends references from a personal Conversation and records them", async () => {
		await addUser(ada);
		await addUser(bob);
		const call = app(ada);
		const workspaceId = await workspace(call);
		const issue = await createIssue("user", "ada", workspaceId, {
			title: "Discuss the brief",
			body: "The body of the Issue",
		});
		const notes = await libraryFile(
			"ada",
			workspaceId,
			"notes.md",
			"file content",
		);
		const personal = await libraryFile(
			"ada",
			null,
			"mine.md",
			"personal content",
		);

		const sent = await call("POST", "/api/messages", {
			agentId: "faux",
			text: "look at these",
			references: {
				issueIds: [issue.id],
				fileIds: [notes.id, personal.id],
			},
		});
		expect(sent.status).toBe(200);
		const conversationId = sent.body.conversationId as string;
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
		expect(block).toContain("todo");
		expect(block).toContain("file content");
		expect(block).toContain("personal content");
		expect((message.message as { references?: unknown }).references).toEqual([
			{ subjectKind: "issue", subjectId: issue.id, title: "Discuss the brief" },
			{ subjectKind: "file", subjectId: notes.id, title: "notes.md" },
			{ subjectKind: "file", subjectId: personal.id, title: "mine.md" },
		]);
		const rows = await db
			.select()
			.from(schema.messageReference)
			.where(eq(schema.messageReference.messageId, message.id));
		expect(rows.map((r) => [r.subjectKind, r.subjectId])).toEqual([
			["issue", issue.id],
			["file", notes.id],
			["file", personal.id],
		]);
	}, 15_000);

	it("refuses references the User cannot read and Issue comment references", async () => {
		await addUser(ada);
		await addUser(bob);
		const call = app(ada);
		const workspaceId = await workspace(call);
		const other = (await app(bob)("POST", "/api/workspaces", { name: "Other" }))
			.body.id as string;
		const foreignIssue = await createIssue("user", "bob", other, {
			title: "Elsewhere",
		});
		const foreignFile = await libraryFile("bob", other, "other.md", "other");
		const bobFile = await libraryFile("bob", null, "bob.md", "bob");
		const issue = await createIssue("user", "ada", workspaceId, {
			title: "Comment target",
		});

		const personal = await call("POST", "/api/conversations", {
			agentId: "faux",
			incognito: false,
		});
		const conversationId = personal.body.id as string;
		for (const references of [
			{ issueIds: [foreignIssue.id] },
			{ fileIds: [foreignFile.id] },
			{ fileIds: [bobFile.id] },
		])
			expect(
				(
					await call("POST", "/api/messages", {
						conversationId,
						text: "bad",
						references,
					})
				).status,
			).toBe(404);

		// an Issue's comment conversation does not take references
		const handed = await call(
			"POST",
			`/api/workspaces/${workspaceId}/handoffs`,
			{
				submissionId: "references-handoff",
				issueId: issue.id,
				instruction: "work",
				agentIds: ["faux"],
			},
		);
		expect(handed.status).toBe(200);
		const comments = await call(
			"GET",
			`/api/workspaces/${workspaceId}/issues/${issue.id}/comments`,
		);
		expect(
			(
				await call("POST", "/api/messages", {
					conversationId: comments.body.conversationId,
					text: "bad",
					references: { issueIds: [issue.id] },
				})
			).status,
		).toBe(422);
		// the old Workspace conversation routes are gone
		expect(
			(await call("GET", `/api/workspaces/${workspaceId}/conversations`))
				.status,
		).toBe(404);
	});
});
