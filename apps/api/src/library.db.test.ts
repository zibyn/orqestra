import { beforeEach, describe, expect, it } from "bun:test";
import { fauxProvider } from "@earendil-works/pi-ai";
import type { AgentDefinition } from "@orqestra/agents";
import { createConversations, type Snapshots } from "@orqestra/conversations";
import { noMcpServerDeletes } from "@orqestra/conversations/testing";
import { db } from "@orqestra/db";
import * as schema from "@orqestra/db/schema";
import { IMAGE_EXTENSIONS } from "@orqestra/db/schema";
import { memoryStore, type ObjectStore } from "@orqestra/db/store";
import { memoryOrrery } from "@orqestra/integrations/testing";
import {
	addAgentMember,
	addUserMember,
	createIssue,
	createWorkspace,
} from "@orqestra/workspaces";
import { eq, sql } from "drizzle-orm";
import { createApp } from "./app.ts";
import { createCapabilities } from "./capabilities.ts";
import { IMAGE_TYPES } from "./library.ts";

// Needs a migrated, throwaway Postgres: TEST_DATABASE_URL (see test-env.ts), wiped before every test
const skip = !process.env.TEST_DATABASE_URL;

const faux = fauxProvider({ provider: "faux", models: [{ id: "faux-1" }] });
const agent = {
	id: "a",
	name: "a",
	description: "test Agent",
	instructions: "",
	default: false,
	pickable: true,
	tools: [],
	skills: [],
} as AgentDefinition;
const config = {
	agents: [agent],
	models: faux.models,
	defaultAgent: agent,
	skills: {},
	tools: {},
	mcpServers: {},
	sandboxProvider: { url: "http://o", token: "t", cpu: 2, memory: 2 ** 31 },
} as unknown as Snapshots;

// the store the library reads and deletes, with a delete that can be made to fail for one key
const memory = memoryStore();
let failDelete: string | undefined;
const store: ObjectStore = {
	...memory.store,
	delete: async (key, options) => {
		if (key === failDelete) throw new Error("storage is down");
		return memory.store.delete(key, options);
	},
};

let o = memoryOrrery();
const conversations = createConversations({
	store,
	capabilities: {
		...noMcpServerDeletes,
		current: async () => config,
		skillFiles: async () => [],
	},
	orrery: () => o.client,
});

/** The api as the given User, or signed out. */
function app(userId: string | null) {
	const api = createApp({
		config: createCapabilities(db, memory.store),
		session: async () => ({
			user: userId ? { id: userId, name: userId, admin: false } : null,
			cookies: [],
		}),
		auth: () => new Response(null, { status: 404 }),
		conversations,
	});
	return (request: Request) => api.handle(request);
}

const get = (path: string, user: string | null = "u1") =>
	app(user)(new Request(`http://localhost${path}`));
const remove = (path: string, user: string | null = "u1") =>
	app(user)(new Request(`http://localhost${path}`, { method: "DELETE" }));

const encoder = new TextEncoder();

/** A User who has signed in at least once, as the email lookup reads them. */
const addUser = (id: string, email: string) =>
	db
		.insert(schema.user)
		.values({ id, name: id, email, lastActiveAt: new Date() })
		.onConflictDoNothing();

const post = (path: string, body: unknown, user: string | null = "u1") =>
	app(user)(
		new Request(`http://localhost${path}`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(body),
		}),
	);

/** A Library File of `user` whose bytes are in the store, as 01 leaves them. */
async function makeFile(
	{
		name,
		body = "data",
		origin = "upload",
		scope = "library",
		user = "u1",
		workspaceId = null,
	}: {
		name: string;
		body?: string;
		origin?: "upload" | "agent";
		scope?: "pending" | "library" | "conversation";
		user?: string;
		workspaceId?: string | null;
	} = { name: "a.txt" },
) {
	const key = `files/${crypto.randomUUID()}`;
	const bytes = encoder.encode(body);
	memory.objects.set(key, bytes);
	const [file] = await db
		.insert(schema.libraryFile)
		.values({
			userId: user,
			workspaceId,
			name,
			size: bytes.length,
			key,
			origin,
			scope,
		})
		.returning({ id: schema.libraryFile.id });
	return { ...file, key };
}

const names = async (path: string, user: string | null = "u1") =>
	(
		(await (await get(path, user)).json()) as {
			files: { name: string }[];
		}
	).files.map((file) => file.name);

describe.skipIf(skip)("the Library's api", () => {
	beforeEach(async () => {
		o = memoryOrrery();
		failDelete = undefined;
		memory.objects.clear();
		await db.execute(
			sql`truncate workspace, conversation, library_file, "user" cascade`,
		);
	});

	it("lists only the signed-in User's library Files", async () => {
		const mine = await makeFile({ name: "mine.txt" });
		await makeFile({ name: "other.txt", user: "u2" });
		await makeFile({ name: "incognito.txt", scope: "conversation" });

		const response = await get("/api/files");
		expect(response.status).toBe(200);
		const body = (await response.json()) as {
			files: Record<string, unknown>[];
			next?: string;
		};
		expect(body.files.map((file) => file.name)).toEqual(["mine.txt"]);
		expect(body.files[0]).toMatchObject({
			id: mine.id,
			name: "mine.txt",
			size: 4,
			kind: "text",
			origin: "upload",
			conversation: null,
		});
		expect(body.next).toBeUndefined();
	});

	it("is 404 for another User's, a conversation-scope or a deleted File, and 401 signed out", async () => {
		const other = await makeFile({ name: "other.txt", user: "u2" });
		const hidden = await makeFile({
			name: "hidden.txt",
			scope: "conversation",
		});
		const gone = await makeFile({ name: "gone.txt" });
		await db
			.delete(schema.libraryFile)
			.where(eq(schema.libraryFile.id, gone.id));

		for (const id of [other.id, hidden.id, gone.id, crypto.randomUUID()]) {
			expect((await get(`/api/files/${id}`)).status).toBe(404);
			expect((await get(`/api/files/${id}/preview`)).status).toBe(404);
			expect((await remove(`/api/files/${id}`)).status).toBe(404);
		}
		expect((await get("/api/files", null)).status).toBe(401);
		expect((await get(`/api/files/${other.id}`, null)).status).toBe(401);
	});

	it("matches % and _ in q as ordinary characters", async () => {
		await makeFile({ name: "100%.txt" });
		await makeFile({ name: "a_b.txt" });
		await makeFile({ name: "axb.txt" });

		expect(await names(`/api/files?q=${encodeURIComponent("%")}`)).toEqual([
			"100%.txt",
		]);
		expect(await names(`/api/files?q=${encodeURIComponent("_")}`)).toEqual([
			"a_b.txt",
		]);
	});

	it("treats an invalid cursor as the first page, not a 500", async () => {
		await makeFile({ name: "a.txt" });
		const bad = [
			"not-a-cursor",
			// the old shape, an array, with an id that is not a uuid
			Buffer.from(
				JSON.stringify(["2026-01-01 00:00:00", "not-a-uuid"]),
			).toString("base64url"),
			// an impossible date
			Buffer.from(
				JSON.stringify({
					at: "2026-02-30 00:00:00",
					id: crypto.randomUUID(),
				}),
			).toString("base64url"),
		];
		for (const cursor of bad) {
			const response = await get(
				`/api/files?cursor=${encodeURIComponent(cursor)}`,
			);
			expect(response.status).toBe(200);
			expect(
				((await response.json()) as { files: { name: string }[] }).files.map(
					(file) => file.name,
				),
			).toEqual(["a.txt"]);
		}
	});

	it("refuses an unknown origin or kind with 422", async () => {
		for (const path of ["/api/files?origin=bot", "/api/files?kind=video"]) {
			const response = await get(path);
			expect(response.status).toBe(422);
			expect(await response.json()).toHaveProperty("errors");
		}
	});

	it("downloads as an attachment without caching", async () => {
		const file = await makeFile({ name: "a.txt", body: "hello" });
		const response = await get(`/api/files/${file.id}`);
		expect(response.status).toBe(200);
		expect(await response.text()).toBe("hello");
		expect(response.headers.get("content-type")).toBe(
			"application/octet-stream",
		);
		expect(response.headers.get("content-disposition")).toBe(
			"attachment; filename*=UTF-8''a.txt",
		);
		expect(response.headers.get("cache-control")).toBe("private, no-store");
		expect(response.headers.get("x-content-type-options")).toBe("nosniff");
	});

	it("previews only whitelisted types, with fixed MIME types and safety headers", async () => {
		const png = await makeFile({ name: "photo.png", body: "pixels" });
		const pdf = await makeFile({ name: "doc.pdf", body: "pdf" });
		const text = await makeFile({ name: "notes.txt", body: "hello" });
		const svg = await makeFile({ name: "logo.svg", body: "<svg/>" });
		const other = await makeFile({ name: "blob.bin", body: "?" });

		const image = await get(`/api/files/${png.id}/preview`);
		expect(image.status).toBe(200);
		expect(image.headers.get("content-type")).toBe("image/png");
		expect(image.headers.get("x-content-type-options")).toBe("nosniff");
		expect(image.headers.get("content-disposition")).toBe(
			"inline; filename*=UTF-8''photo.png",
		);
		expect(image.headers.get("cache-control")).toBe("private, max-age=300");
		expect(await image.text()).toBe("pixels");

		const document = await get(`/api/files/${pdf.id}/preview`);
		expect(document.status).toBe(200);
		expect(document.headers.get("content-type")).toBe("application/pdf");

		const plain = await get(`/api/files/${text.id}/preview`);
		expect(plain.status).toBe(200);
		expect(plain.headers.get("content-type")).toBe("text/plain; charset=utf-8");
		expect(plain.headers.get("content-security-policy")).toBe("sandbox");
		expect(plain.headers.get("x-content-type-options")).toBe("nosniff");
		expect(plain.headers.get("content-disposition")).toBe(
			"inline; filename*=UTF-8''notes.txt",
		);
		expect(await plain.text()).toBe("hello");

		// SVG is other, not a bitmap, and is never served inline
		expect((await get(`/api/files/${svg.id}/preview`)).status).toBe(415);
		expect((await get(`/api/files/${other.id}/preview`)).status).toBe(415);
	});

	it("previews every bitmap extension the schema calls an image", async () => {
		expect(Object.keys(IMAGE_TYPES).sort()).toEqual(
			[...IMAGE_EXTENSIONS].sort(),
		);
		for (const extension of IMAGE_EXTENSIONS) {
			const file = await makeFile({
				name: `photo.${extension}`,
				body: "pixels",
			});
			const response = await get(`/api/files/${file.id}/preview`);
			expect(response.status).toBe(200);
			expect(response.headers.get("content-type")).toBe(IMAGE_TYPES[extension]);
		}
	});

	it("cuts a text preview at 256 KB", async () => {
		const file = await makeFile({
			name: "big.txt",
			body: "a".repeat(300 * 1024),
		});
		const response = await get(`/api/files/${file.id}/preview`);
		expect(response.status).toBe(200);
		expect(response.headers.get("content-length")).toBe(String(256 * 1024));
		expect((await response.text()).length).toBe(256 * 1024);
	});

	it("deletes the object and then the File, so it is 404 after", async () => {
		const file = await makeFile({ name: "a.txt" });
		expect((await remove(`/api/files/${file.id}`)).status).toBe(200);
		expect(memory.objects.has(file.key)).toBe(false);
		expect(
			await db.query.libraryFile.findFirst({
				where: eq(schema.libraryFile.id, file.id),
			}),
		).toBeUndefined();
		expect((await get(`/api/files/${file.id}`)).status).toBe(404);
	});

	it("lists a Workspace's Library to its Collaborators only, apart from the personal one", async () => {
		await addUser("viewer", "viewer@x.io");
		const workspaceId = await createWorkspace("u1", { name: "Paper" });
		await addUserMember("u1", workspaceId, {
			email: "viewer@x.io",
			role: "viewer",
		});
		const otherWorkspace = await createWorkspace("u1", { name: "Other" });
		await makeFile({ name: "mine.txt" });
		await makeFile({ name: "shared.txt", workspaceId });
		await makeFile({ name: "other.txt", workspaceId: otherWorkspace });

		expect(
			await names(`/api/files?workspaceId=${workspaceId}`, "viewer"),
		).toEqual(["shared.txt"]);
		expect(await names(`/api/files?workspaceId=${workspaceId}`)).toEqual([
			"shared.txt",
		]);
		expect(
			(await get(`/api/files?workspaceId=${workspaceId}`, "other")).status,
		).toBe(404);
		// the personal Library still holds only the User's own Files
		expect(await names("/api/files")).toEqual(["mine.txt"]);
	});

	it("serves a Workspace File to a Collaborator and 404s a non-member", async () => {
		await addUser("viewer", "viewer@x.io");
		const workspaceId = await createWorkspace("u1", { name: "Paper" });
		await addUserMember("u1", workspaceId, {
			email: "viewer@x.io",
			role: "viewer",
		});
		const file = await makeFile({
			name: "shared.txt",
			body: "shared",
			workspaceId,
		});

		const download = await get(`/api/files/${file.id}`, "viewer");
		expect(download.status).toBe(200);
		expect(await download.text()).toBe("shared");
		expect((await get(`/api/files/${file.id}/preview`, "viewer")).status).toBe(
			200,
		);
		expect((await get(`/api/files/${file.id}`, "other")).status).toBe(404);
		expect((await get(`/api/files/${file.id}/preview`, "other")).status).toBe(
			404,
		);
		expect((await get(`/api/files/${file.id}`, null)).status).toBe(401);
	});

	it("lets an Editor delete a Workspace File, while a Viewer gets 403, a non-member 404 and an archived Workspace 409", async () => {
		await addUser("editor", "editor@x.io");
		await addUser("viewer", "viewer@x.io");
		const workspaceId = await createWorkspace("u1", { name: "Paper" });
		await addUserMember("u1", workspaceId, {
			email: "editor@x.io",
			role: "editor",
		});
		await addUserMember("u1", workspaceId, {
			email: "viewer@x.io",
			role: "viewer",
		});
		const file = await makeFile({ name: "shared.txt", workspaceId });

		const refused = await remove(`/api/files/${file.id}`, "viewer");
		expect(refused.status).toBe(403);
		expect(await refused.json()).toEqual({
			errors: { file: { code: "forbidden" } },
		});
		expect((await remove(`/api/files/${file.id}`, "other")).status).toBe(404);
		expect((await get(`/api/files/${file.id}`, "u1")).status).toBe(200);

		expect((await remove(`/api/files/${file.id}`, "editor")).status).toBe(200);
		expect(memory.objects.has(file.key)).toBe(false);
		expect((await get(`/api/files/${file.id}`, "u1")).status).toBe(404);

		const archived = await makeFile({ name: "archived.txt", workspaceId });
		await db
			.update(schema.workspace)
			.set({ state: "archived" })
			.where(eq(schema.workspace.id, workspaceId));
		const blocked = await remove(`/api/files/${archived.id}`);
		expect(blocked.status).toBe(409);
		expect(await blocked.json()).toEqual({
			errors: { file: { code: "archived" } },
		});
	});

	it("refuses a message whose Attachment crosses the Workspace boundary with 422", async () => {
		const workspaceId = await createWorkspace("u1", { name: "Paper" });
		await addAgentMember("u1", workspaceId, { agentId: "a", role: "editor" });
		const issue = await createIssue("user", "u1", workspaceId, {
			title: "Files",
		});
		const [root] = await db
			.insert(schema.conversation)
			.values({
				userId: "u1",
				actorId: "u1",
				workspaceId,
				issueId: issue.id,
				agentId: "a",
				purpose: "issue_execution",
			})
			.returning({ id: schema.conversation.id });
		const conversationId = root.id;
		const personal = await makeFile({ name: "personal.txt" });
		await db.insert(schema.attachment).values({
			conversationId,
			fileId: personal.id,
			name: "personal.txt",
		});

		const response = await post("/api/messages", {
			conversationId,
			text: "hi",
			attachments: ["personal.txt"],
		});
		expect(response.status).toBe(422);
		expect(await response.json()).toEqual({
			errors: { attachments: { code: "workspace_mismatch" } },
		});
	});

	it("keeps the File and answers 502 when storage fails to delete the object", async () => {
		const file = await makeFile({ name: "a.txt" });
		failDelete = file.key;
		const response = await remove(`/api/files/${file.id}`);
		expect(response.status).toBe(502);
		expect(await response.json()).toEqual({
			errors: { file: { code: "storage_failed" } },
		});
		expect((await get(`/api/files/${file.id}`)).status).toBe(200);
		expect(
			await db.query.libraryFile.findFirst({
				where: eq(schema.libraryFile.id, file.id),
			}),
		).toBeDefined();
	});
});
