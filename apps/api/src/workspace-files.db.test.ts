import { beforeEach, describe, expect, it } from "bun:test";
import { fauxProvider } from "@earendil-works/pi-ai";
import type { AgentDefinition } from "@orqestra/agents";
import { createConversations, type Snapshots } from "@orqestra/conversations";
import { noMcpServerDeletes } from "@orqestra/conversations/testing";
import { db } from "@orqestra/db";
import * as schema from "@orqestra/db/schema";
import { memoryStore } from "@orqestra/db/store";
import { memoryOrrery } from "@orqestra/integrations/testing";
import {
	addUserMember,
	archiveWorkspace,
	createWorkspace,
} from "@orqestra/workspaces";
import { eq, sql } from "drizzle-orm";
import { createApp } from "./app.ts";
import { createCapabilities } from "./capabilities.ts";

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
	toolPolicy: { builtin: [], mcp: [], skills: [], personal: false },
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

let o = memoryOrrery();
const conversations = createConversations({
	store: memoryStore().store,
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
		config: createCapabilities(db, memoryStore().store),
		session: async () => ({
			user: userId ? { id: userId, name: userId, admin: false } : null,
			cookies: [],
		}),
		auth: () => new Response(null, { status: 404 }),
		conversations,
	});
	return (request: Request) => api.handle(request);
}

const addUser = (id: string, email: string) =>
	db
		.insert(schema.user)
		.values({ id, name: id, email, lastActiveAt: new Date() })
		.onConflictDoNothing();

/** A Workspace owned by `owner` with Viewer `viewer`; `files` by path relative to /workspace. */
async function workspaceWithFiles(
	files: Record<string, string | Uint8Array<ArrayBuffer>> = {},
) {
	await addUser("owner", "owner@x.io");
	await addUser("editor", "editor@x.io");
	await addUser("viewer", "viewer@x.io");
	const workspaceId = await createWorkspace("owner", { name: "Paper" });
	await addUserMember("owner", workspaceId, {
		email: "editor@x.io",
		role: "editor",
	});
	await addUserMember("owner", workspaceId, {
		email: "viewer@x.io",
		role: "viewer",
	});
	const { id } = await o.client.createSandbox({ cpu: 1, memory: 1 });
	await o.client.getSandbox(id, { waitFor: "ready" });
	const encoder = new TextEncoder();
	for (const [path, body] of Object.entries(files))
		await o.client.writeFile(
			id,
			path,
			typeof body === "string" ? encoder.encode(body) : body,
		);
	await db
		.update(schema.workspace)
		.set({ sandboxId: id })
		.where(eq(schema.workspace.id, workspaceId));
	return { workspaceId, sandboxId: id };
}

const get = (path: string, user: string | null = "viewer") =>
	app(user)(new Request(`http://localhost${path}`));

describe.skipIf(skip)("Workspace file api", () => {
	beforeEach(async () => {
		o = memoryOrrery();
		await db.execute(sql`truncate workspace, conversation cascade`);
	});

	it("lets a Viewer list a directory and read a text file", async () => {
		const { workspaceId } = await workspaceWithFiles({
			"issues/1/demo.txt": "hello",
		});

		const list = await get(
			`/api/workspaces/${workspaceId}/workspace/files?path=/workspace/issues/1`,
		);
		expect(list.status).toBe(200);
		expect(await list.json()).toEqual({
			state: "ready",
			path: "/workspace/issues/1",
			entries: [
				{
					name: "demo.txt",
					type: "file",
					path: "/workspace/issues/1/demo.txt",
				},
			],
		});

		const file = await get(
			`/api/workspaces/${workspaceId}/workspace/file?path=${encodeURIComponent("/workspace/issues/1/demo.txt")}`,
		);
		expect(file.status).toBe(200);
		expect(await file.json()).toEqual({
			state: "ready",
			path: "/workspace/issues/1/demo.txt",
			content: "hello",
			size: 5,
			truncated: false,
		});
	});

	it("lists the Workspace root by default and lets Owner and Editor read too", async () => {
		const { workspaceId } = await workspaceWithFiles({
			"issues/1/demo.txt": "hello",
		});
		for (const user of ["owner", "editor", "viewer"]) {
			const list = await get(
				`/api/workspaces/${workspaceId}/workspace/files`,
				user,
			);
			expect(list.status).toBe(200);
			expect(await list.json()).toEqual({
				state: "ready",
				path: "/workspace",
				entries: [{ name: "issues", type: "dir", path: "/workspace/issues" }],
			});
		}
	});

	it("keeps an archived Workspace's files readable", async () => {
		const { workspaceId } = await workspaceWithFiles({
			"issues/1/demo.txt": "hello",
		});
		await archiveWorkspace("owner", workspaceId);
		const file = await get(
			`/api/workspaces/${workspaceId}/workspace/file?path=${encodeURIComponent("/workspace/issues/1/demo.txt")}`,
			"viewer",
		);
		expect(file.status).toBe(200);
		expect(await file.json()).toMatchObject({
			state: "ready",
			content: "hello",
		});
	});

	it("answers not_started without creating a Sandbox when there is none or no Sandbox Provider", async () => {
		await addUser("owner", "owner@x.io");
		await addUser("viewer", "viewer@x.io");
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addUserMember("owner", workspaceId, {
			email: "viewer@x.io",
			role: "viewer",
		});
		for (const [path, expected] of [
			[
				`/api/workspaces/${workspaceId}/workspace/files`,
				{ state: "not_started" },
			],
			[
				`/api/workspaces/${workspaceId}/workspace/file?path=/workspace/a.txt`,
				{ state: "not_started" },
			],
		] as const) {
			const response = await get(path);
			expect(response.status).toBe(200);
			expect(await response.json()).toEqual(expected);
		}
		expect(o.calls.filter((call) => call.startsWith("createSandbox"))).toEqual(
			[],
		);

		const { workspaceId: started } = await workspaceWithFiles();
		const snapshot = config as unknown as { sandboxProvider?: unknown };
		const provider = snapshot.sandboxProvider;
		snapshot.sandboxProvider = undefined;
		try {
			const response = await get(`/api/workspaces/${started}/workspace/files`);
			expect(response.status).toBe(200);
			expect(await response.json()).toEqual({ state: "not_started" });
		} finally {
			snapshot.sandboxProvider = provider;
		}
		expect(
			o.calls.filter((call) => call.startsWith("createSandbox")),
		).toHaveLength(1);
	});

	it("refuses paths outside /workspace, binary content, and caps previews", async () => {
		const { workspaceId } = await workspaceWithFiles({
			"nul.bin": "a\0b",
			"big.txt": "a".repeat(120_000),
		});
		for (const [path, code] of [
			["/workspace/files?path=/etc/passwd", "invalid_path"],
			["/workspace/files?path=/workspace/../etc/passwd", "invalid_path"],
			[
				`/workspace/file?path=${encodeURIComponent("../etc/passwd")}`,
				"invalid_path",
			],
			[
				`/workspace/file?path=${encodeURIComponent("/workspace/nul.bin")}`,
				"binary",
			],
		] as const) {
			const response = await get(`/api/workspaces/${workspaceId}${path}`);
			expect(response.status).toBe(422);
			expect(await response.json()).toEqual({
				errors: { path: { code } },
			});
		}
		const big = await get(
			`/api/workspaces/${workspaceId}/workspace/file?path=${encodeURIComponent("/workspace/big.txt")}`,
		);
		expect(big.status).toBe(200);
		expect(await big.json()).toMatchObject({
			state: "ready",
			truncated: true,
			size: 120_000,
		});
	});

	it("has no write endpoints", async () => {
		const { workspaceId } = await workspaceWithFiles({ "a.txt": "hello" });
		for (const endpoint of ["file", "files"]) {
			for (const method of ["POST", "PUT", "DELETE"]) {
				const response = await app("owner")(
					new Request(
						`http://localhost/api/workspaces/${workspaceId}/workspace/${endpoint}?path=/workspace/a.txt`,
						{ method },
					),
				);
				expect(response.status).toBe(404);
			}
		}
	});

	it("is 404 for a non-member and 401 signed out", async () => {
		const { workspaceId } = await workspaceWithFiles();
		for (const path of [
			`/api/workspaces/${workspaceId}/workspace/files`,
			`/api/workspaces/${workspaceId}/workspace/file?path=/workspace/a.txt`,
		]) {
			const response = await get(path, "stranger");
			expect(response.status).toBe(404);
			expect(await response.json()).toEqual({
				errors: { workspace: { code: "not_found" } },
			});
			expect((await get(path, null)).status).toBe(401);
		}
	});
});
