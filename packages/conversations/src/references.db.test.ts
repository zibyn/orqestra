import {
	createModels,
	fauxAssistantMessage,
	fauxProvider,
} from "@earendil-works/pi-ai";
import type { AgentDefinition } from "@orqestra/agents";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Snapshots } from "./index.ts";

// Needs a migrated, throwaway Postgres: TEST_DATABASE_URL is wiped before every test
const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;
const { db } = await import("@orqestra/db");
const schema = await import("@orqestra/db/schema");
const { eq } = await import("drizzle-orm");
const { createConversations, DEFAULT_LIMITS, MAX_QUOTED_BYTES } = await import(
	"./index.ts"
);
const { noMcpServerDeletes } = await import("./testing.ts");
const { memoryStore } = await import("@orqestra/db/store");
const { addUserMember, createIssue, createWorkspace } = await import(
	"@orqestra/workspaces"
);

const faux = fauxProvider({ provider: "faux", models: [{ id: "faux-1" }] });
const piModels = createModels();
piModels.setProvider(faux.provider);
const agent = (id: string): AgentDefinition => ({
	id,
	name: id,
	description: "test Agent",
	instructions: "",
	default: false,
	pickable: true,
	toolPolicy: { builtin: [], mcp: [], skills: [], personal: false },
});
const plain = agent("plain");
const config = {
	agents: [plain],
	models: faux.models,
	streamSimple: piModels.streamSimple.bind(piModels),
	defaultAgent: plain,
	skills: {},
	sandboxProvider: { url: "http://o", token: "t", cpu: 2, memory: 2 ** 31 },
	tools: {},
	mcpServers: {},
	limits: { ...DEFAULT_LIMITS },
} as unknown as Snapshots;

const store = memoryStore();
const conversations = createConversations({
	capabilities: {
		...noMcpServerDeletes,
		current: async () => config,
		skillFiles: async () => [],
	},
	store: store.store,
});

/** A User who has signed in at least once, as the email lookup reads them. */
const addUser = (id: string, email: string) =>
	db
		.insert(schema.user)
		.values({ id, name: id, email, lastActiveAt: new Date() });

/** A Workspace owned by `owner`, with editor `ada` and Viewer `viewer`. */
async function workspace() {
	await addUser("owner", "owner@x.io");
	await addUser("ada", "ada@x.io");
	await addUser("viewer", "viewer@x.io");
	const workspaceId = await createWorkspace("owner", { name: "Paper" });
	await addUserMember("owner", workspaceId, {
		email: "ada@x.io",
		role: "editor",
	});
	await addUserMember("owner", workspaceId, {
		email: "viewer@x.io",
		role: "viewer",
	});
	return workspaceId;
}

/** A library File in the in-memory store: a Workspace's, or a personal one with `workspaceId` null. */
async function libraryFile(
	userId: string,
	workspaceId: string | null,
	name: string,
	body: Uint8Array,
) {
	const key = `files/${crypto.randomUUID()}`;
	store.objects.set(key, Uint8Array.from(body));
	const [file] = await db
		.insert(schema.libraryFile)
		.values({
			userId,
			workspaceId,
			name,
			size: body.byteLength,
			key,
			origin: "upload",
			scope: "library",
		})
		.returning({ id: schema.libraryFile.id });
	return file;
}

async function waitFor<T>(read: () => Promise<T>, ok: (value: T) => boolean) {
	for (let i = 0; i < 100; i++) {
		const value = await read();
		if (ok(value)) return value;
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
	throw new Error("timed out");
}

/** The User's text, the first content part of a message a reference block may follow. */
const userText = (message: unknown) => {
	const content = (message as { content?: unknown }).content;
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return String((content[0] as { text?: unknown })?.text ?? "");
};

const idle = (count: number) => (view: { messages: unknown[] } | undefined) =>
	view?.messages.length === count;

describe.skipIf(!url)("Conversation references (Postgres)", () => {
	let stopWorker: (() => Promise<void>) | undefined;

	beforeEach(async () => {
		await db.execute(
			`truncate workspace, conversation, usage, limits, "user" cascade`,
		);
		store.objects.clear();
	});
	afterEach(async () => {
		await stopWorker?.();
		stopWorker = undefined;
	});

	async function serve() {
		stopWorker = await conversations.serveRuns(async (run) => {
			await run.save(fauxAssistantMessage("ok"));
			await run.finish();
		});
	}

	it("brings personal Files and Workspace Issues and Files into a personal Conversation", async () => {
		await serve();
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Discuss the brief",
			body: "The body of the Issue",
		});
		const notes = await libraryFile(
			"owner",
			workspaceId,
			"notes.txt",
			new TextEncoder().encode("file content"),
		);
		const binary = await libraryFile(
			"owner",
			workspaceId,
			"data.bin",
			new Uint8Array([0, 1, 2]),
		);
		const personal = await libraryFile(
			"ada",
			null,
			"mine.txt",
			new TextEncoder().encode("personal content"),
		);

		const id = await conversations.send("ada", {
			agentId: "plain",
			text: "look at these",
			references: {
				issueIds: [issue.id],
				fileIds: [notes.id, binary.id, personal.id],
			},
		});
		const view = await waitFor(() => conversations.get("ada", id), idle(2));
		const message = view?.messages.find(
			(m) => (m.message as { role: string }).role === "user",
		);
		if (!message) throw new Error("no user message");
		const parts = (
			message.message as { content: { type: string; text: string }[] }
		).content;
		const block = parts.map((p) => p.text).join("\n");
		expect(block).toContain("<references>");
		expect(block).toContain("Discuss the brief");
		expect(block).toContain("The body of the Issue");
		expect(block).toContain("open");
		expect(block).toContain("file content");
		expect(block).toContain("data.bin");
		expect(block).toContain("personal content");
		expect((message.message as { references?: unknown }).references).toEqual([
			{ subjectKind: "issue", subjectId: issue.id, title: "Discuss the brief" },
			{ subjectKind: "file", subjectId: notes.id, title: "notes.txt" },
			{ subjectKind: "file", subjectId: binary.id, title: "data.bin" },
			{ subjectKind: "file", subjectId: personal.id, title: "mine.txt" },
		]);

		const rows = await db
			.select()
			.from(schema.messageReference)
			.where(eq(schema.messageReference.messageId, message.id));
		expect(rows.map((r) => [r.subjectKind, r.subjectId])).toEqual([
			["issue", issue.id],
			["file", notes.id],
			["file", binary.id],
			["file", personal.id],
		]);
	});

	it("quotes a text File up to MAX_QUOTED_BYTES", async () => {
		await serve();
		await addUser("ada", "ada@x.io");
		const big = await libraryFile(
			"ada",
			null,
			"huge.md",
			new TextEncoder().encode("x".repeat(MAX_QUOTED_BYTES + 100)),
		);
		const id = await conversations.send("ada", {
			agentId: "plain",
			text: "quote it",
			references: { fileIds: [big.id] },
		});
		const view = await waitFor(() => conversations.get("ada", id), idle(2));
		const message = view?.messages.find(
			(m) => (m.message as { role: string }).role === "user",
		) as { message: { content: { type: string; text: string }[] } };
		const joined = message.message.content.map((p) => p.text).join("\n");
		expect(joined.match(/x+/)?.[0].length).toBe(MAX_QUOTED_BYTES);
	});

	it("validates references against what the User may read", async () => {
		await addUser("ada", "ada@x.io");
		await addUser("bob", "bob@x.io");
		const workspaceId = await createWorkspace("owner", { name: "Other" });
		const foreignIssue = await createIssue("user", "owner", workspaceId, {
			title: "Elsewhere",
		});
		const foreignFile = await libraryFile(
			"owner",
			workspaceId,
			"other.txt",
			new TextEncoder().encode("other"),
		);
		const bobFile = await libraryFile(
			"bob",
			null,
			"bob.txt",
			new TextEncoder().encode("bob"),
		);
		await expect(
			conversations.send("ada", {
				agentId: "plain",
				text: "bad issue",
				references: { issueIds: [foreignIssue.id] },
			}),
		).rejects.toMatchObject({ code: "not_found", field: "references" });
		await expect(
			conversations.send("ada", {
				agentId: "plain",
				text: "bad file",
				references: { fileIds: [foreignFile.id] },
			}),
		).rejects.toMatchObject({ code: "not_found", field: "references" });
		await expect(
			conversations.send("ada", {
				agentId: "plain",
				text: "someone else's",
				references: { fileIds: [bobFile.id] },
			}),
		).rejects.toMatchObject({ code: "not_found", field: "references" });
	});

	it("stages references while a Run is going and writes them when the inbox drains", async () => {
		await addUser("ada", "ada@x.io");
		await addUser("owner", "owner@x.io");
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addUserMember("owner", workspaceId, {
			email: "ada@x.io",
			role: "editor",
		});
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "While running",
		});
		let release: () => void = () => {};
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		let started: () => void = () => {};
		const begun = new Promise<void>((resolve) => {
			started = resolve;
		});
		stopWorker = await conversations.serveRuns(async (run) => {
			started();
			await gate;
			await run.deliver();
			await run.save(fauxAssistantMessage("done"));
			await run.finish();
		});
		const id = await conversations.start("ada", "plain");
		await conversations.send("ada", {
			conversationId: id,
			text: "go",
		});
		await begun;
		await conversations.send("ada", {
			conversationId: id,
			text: "meanwhile",
			references: { issueIds: [issue.id] },
		});
		release();
		const view = await waitFor(
			() => conversations.get("ada", id),
			(v) =>
				!!v?.messages.some(
					(m) => !m.queued && userText(m.message) === "meanwhile",
				),
		);
		const message = view?.messages.find(
			(m) => !m.queued && userText(m.message) === "meanwhile",
		);
		expect(message?.id).toBeDefined();
		const rows = await db
			.select()
			.from(schema.messageReference)
			.where(eq(schema.messageReference.messageId, message?.id as number));
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({
			subjectKind: "issue",
			subjectId: issue.id,
		});
	}, 15_000);

	it("lists personal Files and readable Workspaces' Issues and Files as reference options", async () => {
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Discuss the brief",
		});
		const workspaceNotes = await libraryFile(
			"owner",
			workspaceId,
			"notes.txt",
			new TextEncoder().encode("notes"),
		);
		const adaFile = await libraryFile(
			"ada",
			null,
			"mine.txt",
			new TextEncoder().encode("mine"),
		);
		const bobFile = await libraryFile(
			"bob",
			null,
			"bob.txt",
			new TextEncoder().encode("bob"),
		);

		const options = await conversations.referenceOptions("ada");
		expect(options.personalFiles).toEqual([
			{ id: adaFile.id, name: "mine.txt" },
		]);
		expect(options.personalFiles).not.toContainEqual({
			id: bobFile.id,
			name: "bob.txt",
		});
		expect(options.workspaces).toEqual([
			{
				id: workspaceId,
				name: "Paper",
				issues: [{ id: issue.id, title: "Discuss the brief" }],
				files: [{ id: workspaceNotes.id, name: "notes.txt" }],
			},
		]);

		// a non-Member sees none of the Workspace's resources
		const outsider = await conversations.referenceOptions("stranger");
		expect(outsider).toEqual({ personalFiles: [], workspaces: [] });
	});
});
