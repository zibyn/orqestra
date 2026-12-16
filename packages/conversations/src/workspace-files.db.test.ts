import { beforeEach, describe, expect, it } from "vitest";

// Needs a migrated, throwaway Postgres: TEST_DATABASE_URL is wiped before every test
const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;
const { db } = await import("@orqestra/db");
const schema = await import("@orqestra/db/schema");
const { eq, sql } = await import("drizzle-orm");
const { createWorkspace } = await import("@orqestra/workspaces");
const { memoryOrrery } = await import("@orqestra/integrations/testing");
const { listWorkspaceFiles, readWorkspaceFile } = await import("./index.ts");

const encoder = new TextEncoder();

/** A Workspace whose Sandbox is ready and holds the files, by path relative to /workspace. */
async function sandboxed(
	files: Record<string, string | Uint8Array<ArrayBuffer>> = {},
	exec?: NonNullable<Parameters<typeof memoryOrrery>[0]>["exec"],
) {
	const workspaceId = await createWorkspace("owner", { name: "Paper" });
	const o = memoryOrrery(exec ? { exec } : {});
	const { id } = await o.client.createSandbox({ cpu: 1, memory: 1 });
	await o.client.getSandbox(id, { waitFor: "ready" });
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
	return { workspaceId, o, sandboxId: id };
}

const created = (o: ReturnType<typeof memoryOrrery>) =>
	o.calls.filter((call) => call.startsWith("createSandbox")).length;

describe.skipIf(!url)("Workspace files (Postgres, Orrery fake)", () => {
	beforeEach(async () => {
		await db.execute(sql`truncate workspace, conversation cascade`);
	});

	it("is not started and creates no Sandbox when the Workspace has no sandbox_id", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		const o = memoryOrrery();

		expect(await listWorkspaceFiles(workspaceId, o.client)).toEqual({
			state: "not_started",
		});
		expect(
			await readWorkspaceFile(workspaceId, o.client, "/workspace/a.txt"),
		).toEqual({ state: "not_started" });
		expect(o.calls).toEqual([]);
	});

	it("lists directories and reads text files through the Workspace Sandbox", async () => {
		const { workspaceId, o, sandboxId } = await sandboxed({
			"issues/1/demo.txt": "hello",
		});
		const before = created(o);

		const root = await listWorkspaceFiles(workspaceId, o.client);
		expect(root).toEqual({
			state: "ready",
			path: "/workspace",
			entries: [{ name: "issues", type: "dir", path: "/workspace/issues" }],
		});
		expect(
			await listWorkspaceFiles(workspaceId, o.client, "/workspace/issues/1"),
		).toEqual({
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
		expect(
			await readWorkspaceFile(
				workspaceId,
				o.client,
				"/workspace/issues/1/demo.txt",
			),
		).toEqual({
			state: "ready",
			path: "/workspace/issues/1/demo.txt",
			content: "hello",
			size: 5,
			truncated: false,
		});
		expect(created(o)).toBe(before);
		expect(o.calls).toContain(`listFiles ${sandboxId} issues/1`);
		expect(o.calls).toContain(`openFile ${sandboxId} issues/1/demo.txt`);
	});

	it("starts a stopped Sandbox when a Member opens its files", async () => {
		const { workspaceId, o, sandboxId } = await sandboxed({
			"issues/1/demo.txt": "still here",
		});
		o.stop(sandboxId);

		expect(
			await readWorkspaceFile(
				workspaceId,
				o.client,
				"/workspace/issues/1/demo.txt",
			),
		).toMatchObject({ state: "ready", content: "still here" });
		expect(o.calls).toContain(`startSandbox ${sandboxId}`);
	});

	it("treats a failed or missing Sandbox as not started without creating one", async () => {
		const { workspaceId, o, sandboxId } = await sandboxed();
		const before = created(o);

		o.fail(sandboxId);
		expect(await listWorkspaceFiles(workspaceId, o.client)).toEqual({
			state: "not_started",
		});

		await db
			.update(schema.workspace)
			.set({ sandboxId: "gone" })
			.where(eq(schema.workspace.id, workspaceId));
		expect(
			await readWorkspaceFile(workspaceId, o.client, "/workspace/a.txt"),
		).toEqual({ state: "not_started" });
		expect(created(o)).toBe(before);
	});

	it("refuses paths outside /workspace", async () => {
		const { workspaceId, o } = await sandboxed({ "a.txt": "ok" });
		for (const outside of [
			"/workspace",
			"/workspace/",
			"/etc/passwd",
			"/workspace/../etc/passwd",
			"../etc/passwd",
			"/workspacex/a",
			"a\0b",
			"",
		])
			await expect(
				readWorkspaceFile(workspaceId, o.client, outside),
			).rejects.toMatchObject({
				name: "ConversationError",
				code: "invalid_path",
			});
		for (const outside of [
			"/etc/passwd",
			"/workspace/../etc/passwd",
			"../etc/passwd",
			"/workspacex",
			"a\0b",
		])
			await expect(
				listWorkspaceFiles(workspaceId, o.client, outside),
			).rejects.toMatchObject({
				name: "ConversationError",
				code: "invalid_path",
			});
	});

	it("refuses symlinks leading out of /workspace before listing or opening", async () => {
		const links: Record<string, string> = {
			"/workspace/leak": "/etc/passwd",
			"/workspace/d": "/etc",
		};
		const { workspaceId, o } = await sandboxed(
			{ leak: "secret", "d/secret.txt": "secret" },
			(command) => {
				const resolved =
					links[command.match(/realpath -e -- '([^']*)'/)?.[1] ?? ""];
				return resolved ? { stdout: resolved } : { exit_code: 1 };
			},
		);

		await expect(
			readWorkspaceFile(workspaceId, o.client, "/workspace/leak"),
		).rejects.toMatchObject({
			name: "ConversationError",
			code: "invalid_path",
		});
		await expect(
			listWorkspaceFiles(workspaceId, o.client, "/workspace/d"),
		).rejects.toMatchObject({
			name: "ConversationError",
			code: "invalid_path",
		});
		expect(
			o.calls.filter(
				(call) => call.startsWith("openFile") || call.startsWith("listFiles"),
			),
		).toEqual([]);
	});

	it("caps previews at 100,000 bytes and marks them truncated", async () => {
		const { workspaceId, o } = await sandboxed({
			"big.txt": "a".repeat(120_000),
			"exact.txt": "b".repeat(100_000),
		});

		const big = await readWorkspaceFile(
			workspaceId,
			o.client,
			"/workspace/big.txt",
		);
		expect(big).toMatchObject({
			state: "ready",
			path: "/workspace/big.txt",
			truncated: true,
			size: 120_000,
		});
		if (big.state !== "ready") throw new Error("expected text");
		expect(big.content).toHaveLength(100_000);

		const exact = await readWorkspaceFile(
			workspaceId,
			o.client,
			"/workspace/exact.txt",
		);
		expect(exact).toMatchObject({ truncated: false, size: 100_000 });
	});

	it("refuses binary and non-UTF-8 content clearly", async () => {
		const { workspaceId, o } = await sandboxed({
			"nul.bin": encoder.encode("a\0b"),
			"bad.bin": new Uint8Array([0xff, 0xfe, 0xfd]),
		});

		for (const path of ["/workspace/nul.bin", "/workspace/bad.bin"])
			await expect(
				readWorkspaceFile(workspaceId, o.client, path),
			).rejects.toMatchObject({ name: "ConversationError", code: "binary" });
	});
});
