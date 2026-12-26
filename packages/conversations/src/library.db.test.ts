import {
	fauxAssistantMessage,
	fauxProvider,
	fauxToolCall,
	type ToolCall,
} from "@earendil-works/pi-ai";
import type { AgentDefinition } from "@orqestra/agents";
import { FILE_KINDS, type FileKind } from "@orqestra/db/schema";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { RunHandler, Snapshots } from "./index.ts";
import { MAX_UPLOAD_BYTES } from "./shared.ts";

// Needs a migrated, throwaway Postgres: TEST_DATABASE_URL is wiped before every test
const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;
const { db } = await import("@orqestra/db");
const schema = await import("@orqestra/db/schema");
const { eq, sql } = await import("drizzle-orm");
const { createConversations, DEFAULT_LIMITS } = await import("./index.ts");
const { noMcpServerDeletes } = await import("./testing.ts");
const { memoryStore } = await import("@orqestra/db/store");
const { memoryOrrery } = await import("@orqestra/integrations/testing");
const { addAgentMember, addUserMember, createIssue, createWorkspace } =
	await import("@orqestra/workspaces");
const { storeAttachment } = await import("./uploads.ts");

const faux = fauxProvider({ provider: "faux", models: [{ id: "faux-1" }] });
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
	defaultAgent: plain,
	skills: {},
	sandboxProvider: { url: "http://o", token: "t", cpu: 2, memory: 2 ** 31 },
	tools: {},
	mcpServers: {},
	limits: { ...DEFAULT_LIMITS },
} as unknown as Snapshots;

let o = memoryOrrery();
const s = memoryStore();
const conversations = createConversations({
	capabilities: {
		...noMcpServerDeletes,
		current: async () => config,
		skillFiles: async () => [],
	},
	orrery: () => o.client,
	store: s.store,
});
const userId = "u1";

/** A Workspace-scoped Issue comment Conversation. */
async function workspaceConversationWith(workspaceId: string) {
	const issue = await createIssue("user", userId, workspaceId, {
		title: crypto.randomUUID(),
	});
	return conversations.ensureIssueConversation(userId, workspaceId, issue.id);
}

/** A Library listing that must exist; undefined is a non-Collaborator's, which the API answers 404. */
const library = async (
	user: string,
	query?: Parameters<typeof conversations.listFiles>[1],
) => {
	const page = await conversations.listFiles(user, query);
	if (!page) throw new Error(`${user} has no Library`);
	return page;
};

const stream = (...chunks: (string | Uint8Array)[]) =>
	new ReadableStream<Uint8Array>({
		start(c) {
			for (const chunk of chunks)
				c.enqueue(
					typeof chunk === "string" ? new TextEncoder().encode(chunk) : chunk,
				);
			c.close();
		},
	});
const text = (bytes: Uint8Array | undefined) =>
	bytes && new TextDecoder().decode(bytes);
const stored = () => [...s.objects.values()].map(text).sort();
const newConversation = async ({
	agentId = "plain",
	owner = userId,
	incognito = false,
	title = null,
}: {
	agentId?: string;
	owner?: string;
	incognito?: boolean;
	title?: string | null;
} = {}) =>
	(
		await db
			.insert(schema.conversation)
			.values({ userId: owner, agentId, incognito, title })
			.returning()
	)[0].id;
const upload = (
	id: string,
	name: string,
	body = stream("data"),
	user = userId,
) => conversations.upload(user, id, name, body);

/** A User who has signed in at least once, as the email lookup reads them. */
const addUser = (id: string, email: string) =>
	db
		.insert(schema.user)
		.values({ id, name: id, email, lastActiveAt: new Date() });

/** A File row as the Library reads it, for list tests that do not need a Conversation. */
const makeFile = async (
	name: string,
	{
		origin = "upload",
		scope = "library",
		body = "data",
		sourceConversationId = null,
		user = userId,
		workspaceId = null,
	}: {
		origin?: "upload" | "agent";
		scope?: "pending" | "library" | "conversation";
		body?: string;
		sourceConversationId?: string | null;
		user?: string;
		workspaceId?: string | null;
	} = {},
) => {
	const key = `files/${crypto.randomUUID()}`;
	s.objects.set(key, new TextEncoder().encode(body));
	const [file] = await db
		.insert(schema.libraryFile)
		.values({
			userId: user,
			workspaceId,
			name,
			size: Buffer.byteLength(body),
			key,
			origin,
			scope,
			sourceConversationId,
		})
		.returning({ id: schema.libraryFile.id });
	return { ...file, key };
};

describe.skipIf(!url)("Library (Postgres, memoryStore, memoryOrrery)", () => {
	// sending queues a Run: a worker that does nothing takes it (and sets up BullMQ's schema)
	let stopWorker: () => Promise<void>;
	let handler: RunHandler = async () => {};
	beforeAll(async () => {
		stopWorker = await conversations.serveRuns((...args) => handler(...args));
	});
	afterAll(() => stopWorker?.());
	beforeEach(async () => {
		handler = async () => {};
		o = memoryOrrery();
		s.objects.clear();
		await db.execute(
			sql`truncate workspace, conversation, library_file, "user" cascade`,
		);
	});

	/** Sends `names` and waits for the do-nothing Run to fail, so the message stays put rather than moving from the Inbox. */
	const sendWith = async (id: string, names: string[] = []) => {
		await conversations.send(userId, {
			conversationId: id,
			text: "read these",
			attachments: names,
		});
		let view = await conversations.get(userId, id);
		for (let i = 0; view?.status !== "failed" && i < 100; i++) {
			await new Promise((r) => setTimeout(r, 50));
			view = await conversations.get(userId, id);
		}
		return view;
	};

	/** Waits until the Conversation's Run is no longer running. */
	const settle = async (id: string) => {
		let view = await conversations.get(userId, id);
		for (let i = 0; view?.status === "running" && i < 100; i++) {
			await new Promise((r) => setTimeout(r, 50));
			view = await conversations.get(userId, id);
		}
		return view;
	};

	it("records the Conversation's Workspace on a User's upload and an Agent's attach, and none personally", async () => {
		const workspaceId = await createWorkspace(userId, { name: "Paper" });
		await addAgentMember(userId, workspaceId, {
			agentId: "plain",
			role: "editor",
		});
		const id = await workspaceConversationWith(workspaceId);
		await upload(id, "by-user.txt", stream("user"));
		await storeAttachment(
			s.store,
			{ id, rootId: id, userId, workspaceId },
			"by-agent.txt",
			stream("agent"),
			{ origin: "agent" },
		);
		const personal = await newConversation();
		await upload(personal, "personal.txt", stream("personal"));

		const rows = await db
			.select({
				name: schema.libraryFile.name,
				workspaceId: schema.libraryFile.workspaceId,
			})
			.from(schema.libraryFile);
		expect(
			Object.fromEntries(rows.map((row) => [row.name, row.workspaceId])),
		).toEqual({
			"by-user.txt": workspaceId,
			"by-agent.txt": workspaceId,
			"personal.txt": null,
		});
	});

	it("refuses an Attachment that belongs to the other Library scope", async () => {
		const workspaceId = await createWorkspace(userId, { name: "Paper" });
		await addAgentMember(userId, workspaceId, {
			agentId: "plain",
			role: "editor",
		});
		const issue = await createIssue("user", userId, workspaceId, {
			title: crypto.randomUUID(),
		});
		const workspaceConversation = await conversations.ensureIssueConversation(
			userId,
			workspaceId,
			issue.id,
		);
		const personalConversation = await newConversation();

		// a personal File put in a Workspace Conversation
		const personal = await makeFile("personal.txt");
		await db.insert(schema.attachment).values({
			conversationId: workspaceConversation,
			fileId: personal.id,
			name: "personal.txt",
		});
		await expect(
			conversations.sendIssueComment("user", userId, workspaceId, issue.id, {
				text: "hi",
				attachments: ["personal.txt"],
			}),
		).rejects.toMatchObject({ code: "workspace_mismatch" });

		// a Workspace File put in a personal Conversation
		const shared = await makeFile("shared.txt", { workspaceId });
		await db.insert(schema.attachment).values({
			conversationId: personalConversation,
			fileId: shared.id,
			name: "shared.txt",
		});
		await expect(
			conversations.send(userId, {
				conversationId: personalConversation,
				text: "hi",
				attachments: ["shared.txt"],
			}),
		).rejects.toMatchObject({ code: "workspace_mismatch" });
	});

	it("lists a sent upload, not one still pending, and sweeps the pending one a day later", async () => {
		const id = await newConversation();
		await upload(id, "sent.txt", stream("sent"));
		await upload(id, "draft.txt", stream("draft"));
		expect((await library(userId)).files).toEqual([]);

		await sendWith(id, ["sent.txt"]);
		const { files } = await library(userId);
		expect(files).toEqual([
			expect.objectContaining({
				name: "sent.txt",
				size: 4,
				kind: "text",
				origin: "upload",
				conversation: { id, title: null },
			}),
		]);
		const opened = await conversations.openLibraryFile(userId, files[0].id);
		if (!opened) throw new Error("the File is not in the Library");
		expect(opened.name).toBe("sent.txt");
		expect(await new Response(opened.body).text()).toBe("sent");

		await conversations.sweepPendingFiles(new Date(Date.now() + 25 * 3600_000));
		expect(stored()).toEqual(["sent"]);
		expect((await library(userId)).files).toHaveLength(1);
		expect(
			await db.query.libraryFile.findFirst({
				where: sql`${schema.libraryFile.name} = 'draft.txt'`,
			}),
		).toBeUndefined();
	});

	it("keeps the uploaded name on the File while the Attachment alone is renamed", async () => {
		const id = await newConversation();
		await upload(id, "report.pdf", stream("one"));
		await upload(id, "report.pdf", stream("two"));
		await sendWith(id, ["report.pdf", "report (1).pdf"]);
		const { files } = await library(userId, { q: "report" });
		expect(files.map((file) => file.name)).toEqual([
			"report.pdf",
			"report.pdf",
		]);
		const attachments = await db
			.select({ name: schema.attachment.name })
			.from(schema.attachment);
		expect(attachments.map((a) => a.name).sort()).toEqual([
			"report (1).pdf",
			"report.pdf",
		]);
	});

	it("lists a Workspace's Library to its Collaborators, apart from personal and other Workspaces", async () => {
		await addUser("viewer", "viewer@x.io");
		const workspaceId = await createWorkspace(userId, { name: "Paper" });
		await addUserMember(userId, workspaceId, {
			email: "viewer@x.io",
			role: "viewer",
		});
		const otherWorkspace = await createWorkspace(userId, { name: "Other" });
		await makeFile("mine.txt");
		await makeFile("theirs.txt", { user: "u2" });
		await makeFile("workspace.txt", { workspaceId });
		await makeFile("other.txt", { workspaceId: otherWorkspace });
		await makeFile("pending.txt", { workspaceId, scope: "pending" });

		const listed = async (user: string, workspace?: string) =>
			(await conversations.listFiles(user, { workspaceId: workspace }))?.files
				.map((file) => file.name)
				.sort();

		// personal: the User's own Files only, never a Workspace's
		expect(await listed(userId)).toEqual(["mine.txt"]);
		// a Collaborator, Viewer included, sees exactly that Workspace's Library Files
		expect(await listed(userId, workspaceId)).toEqual(["workspace.txt"]);
		expect(await listed("viewer", workspaceId)).toEqual(["workspace.txt"]);
		// another Workspace's Files stay out of it
		expect(await listed(userId, otherWorkspace)).toEqual(["other.txt"]);
		// a non-Collaborator cannot list it
		expect(
			await conversations.listFiles("other", { workspaceId }),
		).toBeUndefined();
	});

	it("opens a Workspace File for every Collaborator and for no one else", async () => {
		await addUser("viewer", "viewer@x.io");
		const workspaceId = await createWorkspace(userId, { name: "Paper" });
		await addUserMember(userId, workspaceId, {
			email: "viewer@x.io",
			role: "viewer",
		});
		const shared = await makeFile("shared.txt", {
			workspaceId,
			body: "shared bytes",
		});
		const personal = await makeFile("private.txt", { user: "u2" });

		for (const user of [userId, "viewer"]) {
			const opened = await conversations.openLibraryFile(user, shared.id);
			if (!opened) throw new Error(`${user} cannot open the Workspace File`);
			expect(await new Response(opened.body).text()).toBe("shared bytes");
		}
		expect(
			await conversations.openLibraryFile("other", shared.id),
		).toBeUndefined();
		// personal Files still belong to their own User alone
		expect(
			await conversations.openLibraryFile(userId, personal.id),
		).toBeUndefined();
	});

	it("deletes a Workspace File for an Owner or Editor, refusing a Viewer and a non-Collaborator", async () => {
		await addUser("editor", "editor@x.io");
		await addUser("viewer", "viewer@x.io");
		const workspaceId = await createWorkspace(userId, { name: "Paper" });
		await addUserMember(userId, workspaceId, {
			email: "editor@x.io",
			role: "editor",
		});
		await addUserMember(userId, workspaceId, {
			email: "viewer@x.io",
			role: "viewer",
		});
		const file = await makeFile("shared.txt", { workspaceId, body: "shared" });
		await addAgentMember(userId, workspaceId, {
			agentId: "plain",
			role: "editor",
		});
		const conversation = await workspaceConversationWith(workspaceId);
		await db.insert(schema.attachment).values({
			conversationId: conversation,
			fileId: file.id,
			name: "shared.txt",
		});

		expect(await conversations.deleteLibraryFile("viewer", file.id)).toBe(
			"forbidden",
		);
		expect(await conversations.deleteLibraryFile("other", file.id)).toBe(
			"not_found",
		);
		expect(s.objects.has(file.key)).toBe(true);
		expect(
			await db.query.libraryFile.findFirst({
				where: eq(schema.libraryFile.id, file.id),
			}),
		).toBeDefined();

		// the creator is not the point: the Editor's role is
		expect(await conversations.deleteLibraryFile("editor", file.id)).toBe(
			"deleted",
		);
		expect(s.objects.has(file.key)).toBe(false);
		expect(
			await db.query.libraryFile.findFirst({
				where: eq(schema.libraryFile.id, file.id),
			}),
		).toBeUndefined();
		expect(await db.select().from(schema.attachment)).toHaveLength(0);
	});

	it("refuses deleting a Workspace File in an archived Workspace", async () => {
		const workspaceId = await createWorkspace(userId, { name: "Paper" });
		const file = await makeFile("shared.txt", { workspaceId });
		await db
			.update(schema.workspace)
			.set({ state: "archived" })
			.where(eq(schema.workspace.id, workspaceId));

		expect(await conversations.deleteLibraryFile(userId, file.id)).toBe(
			"archived",
		);
		expect(s.objects.has(file.key)).toBe(true);
	});

	it("sweeps a conversation File whose source Conversation is gone", async () => {
		const orphan = await makeFile("orphan.txt", {
			origin: "agent",
			scope: "conversation",
		});
		await conversations.sweepPendingFiles();
		expect(
			await db.query.libraryFile.findFirst({
				where: sql`${schema.libraryFile.id} = ${orphan.id}`,
			}),
		).toBeUndefined();
		expect(stored()).toEqual([]);
	});

	it("reads kind from the name and points a Subagent's source at the top-level Conversation", async () => {
		const top = await newConversation({ title: "Top" });
		const [sub] = await db
			.insert(schema.conversation)
			.values({ userId, agentId: "plain", parentId: top })
			.returning();
		const samples: Record<FileKind, string> = {
			image: "photo.PNG",
			pdf: "report.pdf",
			office: "deck.pptx",
			archive: "bundle.zip",
			text: "notes.md",
			other: "program.exe",
		};
		expect(Object.keys(samples).sort()).toEqual([...FILE_KINDS].sort());
		for (const name of Object.values(samples)) await makeFile(name);
		const fromSub = await makeFile("agent.pdf", {
			origin: "agent",
			sourceConversationId: sub.id,
		});

		const { files } = await library(userId, { limit: 20 });
		expect(files).toHaveLength(7);
		for (const [kind, name] of Object.entries(samples))
			expect(files.find((file) => file.name === name)?.kind).toBe(kind);
		expect(files.find((f) => f.id === fromSub.id)?.conversation).toEqual({
			id: top,
			title: "Top",
		});

		// search, filter and page
		expect((await library(userId, { q: "re%ort" })).files).toEqual([]);
		expect(
			(await library(userId, { q: "port" })).files.map((f) => f.name),
		).toEqual(["report.pdf"]);
		expect(
			(
				await library(userId, {
					origin: "agent",
					kind: "pdf",
				})
			).files.map((f) => f.name),
		).toEqual(["agent.pdf"]);
		// paging with a cursor reaches every File exactly once and stops at the last page
		const all = await library(userId, { limit: 20 });
		const seen: string[] = [];
		let cursor: string | undefined;
		for (let page = 0; page < all.files.length + 1; page++) {
			const result = await library(userId, {
				limit: 2,
				cursor,
			});
			seen.push(...result.files.map((f) => f.id));
			cursor = result.next;
			if (!cursor) break;
		}
		expect(cursor).toBeUndefined();
		expect(seen).toHaveLength(all.files.length);
		expect(new Set(seen)).toEqual(new Set(all.files.map((f) => f.id)));
	});

	it("pages by microseconds, so Files in one millisecond all appear once", async () => {
		// raw SQL: the insert API would round these to the same millisecond
		const times = [
			"2026-01-01 00:00:00.000001",
			"2026-01-01 00:00:00.000002",
			"2026-01-01 00:00:00.000003",
			"2026-01-01 00:00:00.000004",
			"2026-01-01 00:00:00.000005",
		];
		const ids: string[] = [];
		for (const at of times) {
			const id = crypto.randomUUID();
			await db.execute(
				sql`insert into library_file (id, user_id, name, size, key, origin, scope, created_at)
					values (${id}, ${userId}, ${`at-${at.slice(-6)}.txt`}, 1, ${`files/${id}`}, 'upload', 'library', ${at}::timestamp)`,
			);
			ids.push(id);
		}

		const seen: string[] = [];
		let cursor: string | undefined;
		for (let page = 0; page < ids.length + 1; page++) {
			const result = await library(userId, {
				limit: 2,
				cursor,
			});
			seen.push(...result.files.map((f) => f.id));
			cursor = result.next;
			if (!cursor) break;
		}
		expect(cursor).toBeUndefined();
		expect(seen).toEqual([...ids].reverse());
	});

	it("downloads a sent File and lets the Run find it by name for Parse", async () => {
		const id = await newConversation();
		await upload(id, "a.pdf", stream("pdf bytes"));
		let found: Promise<string | undefined> | undefined;
		handler = async (run) => {
			found ??= run.attachment("a.pdf").then(async (a) => {
				const object = a && (await s.store.get(a.key));
				return object && new Response(object.body).text();
			});
		};
		await sendWith(id, ["a.pdf"]);
		expect(await found).toBe("pdf bytes");
		const got = await conversations.openFile(userId, id, "a.pdf");
		if (!("file" in got)) throw new Error(got.error);
		expect(await new Response(got.file.body).text()).toBe("pdf bytes");
	});

	it("keeps a sent File when its Conversation is deleted, clearing its source; an unsent one goes", async () => {
		const id = await newConversation();
		await upload(id, "kept.txt", stream("kept"));
		await upload(id, "pending.txt", stream("pending"));
		await sendWith(id, ["kept.txt"]);

		expect(await conversations.delete(userId, id)).toBe(true);
		const { files } = await library(userId);
		expect(files.map((f) => f.name)).toEqual(["kept.txt"]);
		expect(files[0].conversation).toBeNull();
		const row = await db.query.libraryFile.findFirst({
			where: sql`${schema.libraryFile.id} = ${files[0].id}`,
		});
		expect(row?.sourceConversationId).toBeNull();
		expect(stored()).toEqual(["kept"]);
	});

	it("keeps a backfilled Library File whose old key sits under the Conversation's prefix", async () => {
		// old keys were <rootId>/<conversationId>/<uuid>: a prefix delete on the Conversation would take their bytes
		const id = await newConversation();
		const key = `${id}/${id}/${crypto.randomUUID()}`;
		s.objects.set(key, new TextEncoder().encode("old"));
		const [file] = await db
			.insert(schema.libraryFile)
			.values({
				userId,
				name: "old.txt",
				size: 3,
				key,
				origin: "upload",
				scope: "library",
				sourceConversationId: id,
			})
			.returning({ id: schema.libraryFile.id });
		await db
			.insert(schema.attachment)
			.values({ conversationId: id, fileId: file.id, name: "old.txt" });

		expect(await conversations.delete(userId, id)).toBe(true);
		expect(
			await db.query.libraryFile.findFirst({
				where: eq(schema.libraryFile.id, file.id),
			}),
		).toBeDefined();
		expect(s.objects.has(key)).toBe(true);
	});

	it("never lists an Incognito Conversation's Files, its Subagent's too, and deletes them with it", async () => {
		const top = await newConversation({ incognito: true });
		await upload(top, "secret.txt", stream("secret"));
		await sendWith(top, ["secret.txt"]);
		// a Subagent's own `incognito` is false: it goes by its root's
		const [sub] = await db
			.insert(schema.conversation)
			.values({ userId, agentId: null, parentId: top })
			.returning();
		const attached = await storeAttachment(
			s.store,
			{ id: sub.id, rootId: top, userId, workspaceId: null },
			"sub.txt",
			stream("sub"),
			{ origin: "agent" },
		);
		expect(attached.name).toBe("sub.txt");
		expect(
			await db.query.libraryFile.findFirst({
				where: sql`${schema.libraryFile.name} = 'sub.txt'`,
			}),
		).toMatchObject({ scope: "conversation", sourceConversationId: sub.id });
		expect((await library(userId)).files).toEqual([]);

		expect(await conversations.delete(userId, top)).toBe(true);
		expect(stored()).toEqual([]);
		expect(await db.select().from(schema.libraryFile)).toHaveLength(0);
	});

	it("shows the same File in two Conversations, and deleting one leaves the other's download", async () => {
		const a = await newConversation();
		const b = await newConversation();
		await upload(a, "shared.txt", stream("shared"));
		await sendWith(a, ["shared.txt"]);
		const [file] = await library(userId).then((r) => r.files);
		// the second Appearance, as the next phase's `fileIds` will make one
		await db.insert(schema.attachment).values({
			conversationId: b,
			fileId: file.id,
			name: "shared.txt",
		});

		for (const id of [a, b]) {
			const got = await conversations.openFile(userId, id, "shared.txt");
			if (!("file" in got)) throw new Error(got.error);
			expect(await new Response(got.file.body).text()).toBe("shared");
		}
		expect(await conversations.delete(userId, a)).toBe(true);
		const still = await conversations.openFile(userId, b, "shared.txt");
		if (!("file" in still)) throw new Error(still.error);
		expect(await new Response(still.file.body).text()).toBe("shared");
		expect((await library(userId)).files).toHaveLength(1);
	});

	it("deletes a Library File from every Conversation and its object, and only for its owner", async () => {
		const a = await newConversation();
		const b = await newConversation();
		await upload(a, "gone.txt", stream("gone"));
		await sendWith(a, ["gone.txt"]);
		const [file] = await library(userId).then((r) => r.files);
		await db.insert(schema.attachment).values({
			conversationId: b,
			fileId: file.id,
			name: "gone.txt",
		});

		expect(await conversations.deleteLibraryFile("u2", file.id)).toBe(
			"not_found",
		);
		expect(await conversations.deleteLibraryFile(userId, file.id)).toBe(
			"deleted",
		);
		for (const id of [a, b])
			expect(await conversations.openFile(userId, id, "gone.txt")).toEqual({
				error: "not_found",
			});
		expect(stored()).toEqual([]);
		expect(await library(userId)).toEqual({ files: [] });
		expect(
			await db.query.libraryFile.findFirst({
				where: sql`${schema.libraryFile.id} = ${file.id}`,
			}),
		).toBeUndefined();
	});

	it("keeps the File when storage cannot delete it, so a retry can", async () => {
		const [file] = await (async () => {
			const id = await newConversation();
			await upload(id, "stuck.txt", stream("stuck"));
			await sendWith(id, ["stuck.txt"]);
			return library(userId).then((r) => r.files);
		})();
		const { delete: del } = s.store;
		s.store.delete = async () => {
			throw new Error("storage down");
		};
		try {
			expect(await conversations.deleteLibraryFile(userId, file.id)).toBe(
				"storage_failed",
			);
		} finally {
			s.store.delete = del;
		}
		expect((await library(userId)).files).toHaveLength(1);
		expect(await conversations.deleteLibraryFile(userId, file.id)).toBe(
			"deleted",
		);
		expect(stored()).toEqual([]);
	});

	it("keeps the Library File a retry withdraws, and deletes the conversation Files of the Subagent tree it withdraws", async () => {
		// a normal Conversation: the Agent's File is the Library's, so Retry keeps it
		const id = await newConversation();
		handler = async (run) => {
			const { name, size } = await run.attach("out.txt", stream("out"));
			const asked = fauxAssistantMessage([
				fauxToolCall("attach", { path: "out.txt" }),
			]);
			await run.save(asked);
			await run.save({
				role: "toolResult",
				toolCallId: (asked.content[0] as ToolCall).id,
				toolName: "attach",
				content: [{ type: "text", text: "Attached." }],
				details: { attachment: { path: "/workspace/out.txt", name, size } },
				isError: false,
				timestamp: Date.now(),
			});
			throw new Error("boom");
		};
		await sendWith(id);
		expect(stored()).toEqual(["out"]);
		handler = async () => {};
		expect(await conversations.retry(userId, id)).toBe(true);
		await settle(id);
		expect(stored()).toEqual(["out"]);
		expect((await library(userId)).files.map((f) => f.name)).toEqual([
			"out.txt",
		]);

		// an Incognito tree: the Subagent's File is the Conversation's, so Retry takes its row and object
		const secret = await newConversation({ incognito: true });
		let subId: string | undefined;
		handler = async (run) => {
			const [sub] = await db
				.insert(schema.conversation)
				.values({ userId, agentId: null, parentId: run.conversationId })
				.returning();
			subId = sub.id;
			await storeAttachment(
				s.store,
				{
					id: sub.id,
					rootId: run.rootConversationId,
					userId,
					workspaceId: null,
				},
				"sub.txt",
				stream("sub"),
				{ origin: "agent" },
			);
			throw new Error("boom");
		};
		await sendWith(secret);
		handler = async () => {};
		await expect(conversations.retry(userId, secret)).resolves.toBe(true);
		await settle(secret);
		expect(stored()).not.toContain("sub");
		expect(
			await db.query.libraryFile.findFirst({
				where: sql`${schema.libraryFile.name} = 'sub.txt'`,
			}),
		).toBeUndefined();
		expect(
			await db.query.conversation.findFirst({
				where: sql`${schema.conversation.id} = ${subId}`,
			}),
		).toBeUndefined();
	});

	it("does not lose an attachment when a day-old pending File is sent while the sweep runs", async () => {
		const id = await newConversation();
		await upload(id, "old.txt", stream("old"));
		await db
			.update(schema.libraryFile)
			.set({ createdAt: new Date(Date.now() - 25 * 3600_000) })
			.where(sql`${schema.libraryFile.name} = 'old.txt'`);
		const { get } = s.store;
		// the sweep runs after the send has committed the File's promotion, before its copy
		s.store.get = async (key) => {
			await conversations.sweepPendingFiles();
			return get(key);
		};
		try {
			await sendWith(id, ["old.txt"]);
		} finally {
			s.store.get = get;
		}
		expect(text(o.files("sb1").get("uploads/old.txt"))).toBe("old");
		expect(stored()).toEqual(["old"]);
		expect((await library(userId)).files).toHaveLength(1);
	});

	it("makes the sweep wait on a sender's lock, then skip the File it promoted", async () => {
		const { id, key } = await makeFile("racing.txt", { scope: "pending" });
		await db
			.update(schema.libraryFile)
			.set({ createdAt: new Date(Date.now() - 25 * 3600_000) })
			.where(eq(schema.libraryFile.id, id));
		// a second connection stands in for a send holding the File's row across its promotion
		let locked!: () => void;
		const hasLock = new Promise<void>((resolve) => {
			locked = resolve;
		});
		let release!: () => void;
		const released = new Promise<void>((resolve) => {
			release = resolve;
		});
		const sender = db.transaction(async (tx) => {
			await tx
				.select({ id: schema.libraryFile.id })
				.from(schema.libraryFile)
				.where(eq(schema.libraryFile.id, id))
				.for("update");
			await tx
				.update(schema.libraryFile)
				.set({ scope: "library" })
				.where(eq(schema.libraryFile.id, id));
			locked();
			await released;
		});
		await hasLock;
		let swept = false;
		const sweep = conversations.sweepPendingFiles().then(() => {
			swept = true;
		});
		// the DELETE has reached the locked row and waits
		await new Promise((resolve) => setTimeout(resolve, 200));
		expect(swept).toBe(false);
		release();
		await sender;
		await sweep;
		expect(swept).toBe(true);
		expect(
			await db.query.libraryFile.findFirst({
				where: eq(schema.libraryFile.id, id),
			}),
		).toMatchObject({ scope: "library" });
		expect(s.objects.has(key)).toBe(true);
	});

	it("rolls both rows back and deletes the object when the Attachment cannot be inserted", async () => {
		const id = await newConversation();
		await db.execute(
			sql`CREATE FUNCTION fail_attachment() RETURNS trigger LANGUAGE plpgsql AS $$
				BEGIN RAISE EXCEPTION 'attachment insert failed'; END $$`,
		);
		await db.execute(
			sql`CREATE TRIGGER fail_attachment BEFORE INSERT ON attachment FOR EACH ROW EXECUTE FUNCTION fail_attachment()`,
		);
		try {
			await expect(upload(id, "boom.txt", stream("boom"))).rejects.toThrow();
		} finally {
			await db.execute(sql`DROP TRIGGER fail_attachment ON attachment`);
			await db.execute(sql`DROP FUNCTION fail_attachment()`);
		}
		expect(await db.select().from(schema.libraryFile)).toHaveLength(0);
		expect(stored()).toEqual([]);
	});

	it("refuses a File over 50 MiB while it streams, keeping nothing", async () => {
		const id = await newConversation();
		const mb = new Uint8Array(1024 * 1024);
		await expect(
			upload(id, "big.bin", stream(...Array.from({ length: 51 }, () => mb))),
		).rejects.toThrow("over 50 MiB");
		expect(s.objects.size).toBe(0);
		expect(MAX_UPLOAD_BYTES).toBe(50 * 1024 * 1024);
	});
});
