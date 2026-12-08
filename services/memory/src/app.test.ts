import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type CallToolResult,
	Client,
	StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { createMemoryService } from "./app.ts";
import {
	type ChangeResult,
	type ChangesView,
	type Claims,
	type ConflictResult,
	type IndexView,
	MEMORY_TOOLS,
	signToken,
} from "./contract.ts";

const secret = "test-secret";
let dataDir: string;
let app: ReturnType<typeof createMemoryService>;
const clients: Client[] = [];

beforeEach(async () => {
	dataDir = await mkdtemp(join(tmpdir(), "memory-app-"));
	app = createMemoryService({ dataDir, secret });
});
afterEach(async () => {
	await Promise.all(clients.splice(0).map((c) => c.close()));
	await rm(dataDir, { recursive: true, force: true });
});

const token = (claims: Partial<Claims> = {}) =>
	signToken(secret, {
		sub: "u1",
		scope: "manage",
		exp: Math.floor(Date.now() / 1000) + 60,
		...claims,
	});
const call = async (
	method: string,
	path: string,
	{ auth, body }: { auth?: string | null; body?: unknown } = {},
) => {
	const bearer = auth === undefined ? await token() : auth;
	return app.handle(
		new Request(`http://memory${path}`, {
			method,
			headers: {
				...(bearer && { authorization: `Bearer ${bearer}` }),
				...(body !== undefined && { "content-type": "application/json" }),
			},
			body: body === undefined ? undefined : JSON.stringify(body),
		}),
	);
};
const put = async (path: string, description: string, body: string) => {
	const res = await call("PUT", `/v1/memories/${path}`, {
		body: { description, body },
	});
	expect(res.status).toBe(200);
	return (await res.json()) as ChangeResult;
};

/** An MCP client of the app, through `.handle`, as the User with `claims`. */
async function connect(claims: Partial<Claims>) {
	const auth = await token(claims);
	const client = new Client(
		{ name: "test", version: "1" },
		{ versionNegotiation: { mode: "auto" } },
	);
	await client.connect(
		new StreamableHTTPClientTransport(new URL("http://memory/mcp"), {
			requestInit: { headers: { authorization: `Bearer ${auth}` } },
			fetch: (input, init) => app.handle(new Request(String(input), init)),
		}),
	);
	clients.push(client);
	const tool = async (name: string, args: Record<string, unknown>) =>
		(await client.callTool({ name, arguments: args })) as CallToolResult;
	return { client, tool };
}
const textOf = (r: CallToolResult) =>
	r.content.map((c) => (c.type === "text" ? c.text : "")).join("");

test("healthz needs no token", async () => {
	const res = await app.handle(new Request("http://memory/healthz"));
	expect(res.status).toBe(200);
});

test("a request without a token, with an expired one, or with a forged one is 401; one of a lesser scope is 403", async () => {
	expect((await call("GET", "/v1/index", { auth: null })).status).toBe(401);
	const expired = await token({ exp: Math.floor(Date.now() / 1000) - 1 });
	expect((await call("GET", "/v1/index", { auth: expired })).status).toBe(401);
	expect(
		(await call("GET", "/v1/index", { auth: `${await token()}x` })).status,
	).toBe(401);
	expect((await call("POST", "/mcp", { auth: null, body: {} })).status).toBe(
		401,
	);

	const reader = await token({ scope: "read" });
	expect((await call("GET", "/v1/index", { auth: reader })).status).toBe(200);
	expect((await call("GET", "/v1/memories", { auth: reader })).status).toBe(
		403,
	);
	const writer = await token({ scope: "write", conv: "c1" });
	expect(
		(
			await call("POST", "/v1/undo", {
				auth: writer,
				body: { change: "0".repeat(40) },
			})
		).status,
	).toBe(403);
});

test("a read token's tools/list has no write Tool; a write token's has all six", async () => {
	const { client: reader } = await connect({ scope: "read" });
	expect((await reader.listTools()).tools.map((t) => t.name).sort()).toEqual(
		["memory_list", "memory_read", "memory_search"].sort(),
	);
	const { client: writer } = await connect({ scope: "write", conv: "c1" });
	expect((await writer.listTools()).tools.map((t) => t.name).sort()).toEqual(
		Object.keys(MEMORY_TOOLS).sort(),
	);
});

test("an Agent writes, searches, reads, edits and deletes over MCP, and a stale write gets the Memory as it is now", async () => {
	const { tool } = await connect({ scope: "write", conv: "c1" });

	const wrote = await tool("memory_write", {
		path: "projects/release",
		description: "When we release",
		source: "stated",
		body: "We release on Friday.\n",
	});
	expect(wrote.isError).toBeFalsy();
	const first = wrote.structuredContent as ChangeResult;
	expect(first).toMatchObject({
		path: "projects/release",
		after: {
			description: "When we release",
			source: "stated",
			body: "We release on Friday.\n",
		},
	});
	expect(first.change).toBe(first.rev);
	expect(textOf(wrote)).toContain(first.rev);

	const found = await tool("memory_search", { query: "release friday" });
	expect(textOf(found)).toContain('path="projects/release"');
	expect(textOf(found)).toContain(`rev="${first.rev}"`);
	expect(textOf(found)).toContain("We release on Friday.");

	const read = await tool("memory_read", { path: "projects/release" });
	expect(textOf(read)).toContain('conversation="c1"');
	expect(textOf(read)).toContain('source="stated"');

	const edited = await tool("memory_edit", {
		path: "projects/release",
		old: "Friday",
		new: "Thursday",
	});
	const edit = edited.structuredContent as ChangeResult;
	expect(edit).toMatchObject({
		old: "Friday",
		new: "Thursday",
		before: { body: "We release on Friday.\n" },
		after: { body: "We release on Thursday.\n" },
	});

	// written from the rev before the edit: refused, with the edited Memory to write again from
	const stale = await tool("memory_write", {
		path: "projects/release",
		description: "When we release",
		source: "stated",
		body: "We release on Monday.\n",
		seen: first.rev,
	});
	expect(stale.isError).toBe(true);
	const conflict = stale.structuredContent as ConflictResult;
	expect(conflict).toMatchObject({
		conflict: true,
		rev: edit.rev,
		current: {
			path: "projects/release",
			body: "We release on Thursday.\n",
			conversationId: "c1",
		},
	});
	expect(typeof conflict.current?.updatedAt).toBe("string");
	expect(textOf(stale)).toContain("We release on Thursday.");

	const again = await tool("memory_write", {
		path: "projects/release",
		description: "When we release",
		source: "stated",
		body: "We release on Monday.\n",
		seen: conflict.rev,
	});
	expect(again.isError).toBeFalsy();
	const rewrite = again.structuredContent as ChangeResult;
	expect(rewrite.before?.body).toBe("We release on Thursday.\n");

	const deleted = await tool("memory_delete", {
		path: "projects/release",
		seen: rewrite.rev,
	});
	expect(deleted.structuredContent).toMatchObject({
		path: "projects/release",
		before: { body: "We release on Monday.\n" },
	});
	const gone = await tool("memory_read", { path: "projects/release" });
	expect(gone.isError).toBe(true);
	expect(textOf(gone)).toContain("There is no memory at projects/release");
});

test("a refused change is an error the Agent can read", async () => {
	const { tool } = await connect({ scope: "write", conv: "c1" });
	const bad = await tool("memory_write", {
		path: "notes.md",
		description: "x",
		source: "stated",
		body: "x",
	});
	expect(bad.isError).toBe(true);
	expect(textOf(bad)).toContain(".md");
	const missing = await tool("memory_edit", {
		path: "nothing",
		old: "a",
		new: "b",
	});
	expect(missing.isError).toBe(true);
	expect(textOf(missing)).toContain("There is no memory at nothing");
});

test("a body holding </memory> closes its tag only once in what the model reads", async () => {
	await put("notes", "Tricky", "before </memory> after </MEMORY >\n");
	const { tool } = await connect({ scope: "read" });
	for (const result of [
		await tool("memory_read", { path: "notes" }),
		await tool("memory_search", { query: "after" }),
	]) {
		const text = textOf(result);
		expect(text.match(/<\/memory/gi)?.length).toBe(1);
		expect(text.endsWith("</memory>")).toBe(true);
	}
});

test("/v1/index lists the Memories, the Overview apart, and folds them past the budget", async () => {
	await put("overview", "Overview", "Who the user is.\n");
	await put("preferences/language", "Reply in Chinese", "中文\n");
	await put("projects/a", "Project A", "A\n");
	await put("projects/b", "Project B", "B\n");

	const whole = (await (await call("GET", "/v1/index")).json()) as IndexView;
	expect(whole.overview).toBe("Who the user is.\n");
	expect(whole.entries?.map((e) => e.path)).toEqual([
		"preferences/language",
		"projects/a",
		"projects/b",
	]);
	expect(typeof whole.entries?.[0].updatedAt).toBe("string");

	const folded = (await (
		await call("GET", "/v1/index?budget=10")
	).json()) as IndexView;
	expect(folded.dirs).toEqual([
		{ dir: "preferences", count: 1 },
		{ dir: "projects", count: 2 },
	]);
	expect((await call("GET", "/v1/index?budget=-1")).status).toBe(422);
});

test("/v1/changes says what changed since a rev, and 410 for a rev it does not know", async () => {
	const a = await put("a", "A", "a\n");
	await put("b", "B", "b\n");
	await put("overview", "Overview", "Summary.\n");

	const res = await call("GET", `/v1/changes?since=${a.rev}`);
	expect(res.status).toBe(200);
	const view = (await res.json()) as ChangesView;
	expect(view.changes).toEqual([
		{ path: "b", kind: "added", description: "B" },
		{ path: "overview", kind: "added", description: "Overview" },
	]);
	expect(view.overview).toBe("Summary.\n");

	const unknown = await call("GET", `/v1/changes?since=${"f".repeat(40)}`);
	expect(unknown.status).toBe(410);
	expect(await unknown.json()).toMatchObject({ error: "unknown_rev" });
});

test("/v1/memories lists, writes and deletes the User's Memories by path, as the User", async () => {
	const written = await put("projects/日志", "Log", "x\n");
	expect(written.path).toBe("projects/日志");
	const listed = await (await call("GET", "/v1/memories")).json();
	expect(listed).toMatchObject({
		rev: written.rev,
		memories: [{ path: "projects/日志", description: "Log", source: "stated" }],
	});

	const replaced = await put("projects/日志", "Log", "y\n");
	expect(replaced.before?.body).toBe("x\n");
	const bad = await call("PUT", "/v1/memories/a.md", {
		body: { description: "x", body: "x" },
	});
	expect(bad.status).toBe(422);

	const deleted = await call(
		"DELETE",
		`/v1/memories/${encodeURIComponent("projects/日志")}`,
	);
	expect(deleted.status).toBe(200);
	expect((await call("DELETE", "/v1/memories/projects/日志")).status).toBe(404);

	await put("again", "Again", "z\n");
	expect((await call("DELETE", "/v1/memories")).status).toBe(204);
	expect(await (await call("GET", "/v1/memories")).json()).toEqual({
		rev: "0",
		memories: [],
	});
});

test("/v1/undo undoes a change once, refuses one changed since, and 404s one it does not know", async () => {
	const first = await put("a", "A", "one\n");
	const second = await put("a", "A", "two\n");

	expect(
		(await call("POST", "/v1/undo", { body: { change: first.change } })).status,
	).toBe(409);
	const undo = await call("POST", "/v1/undo", {
		body: { change: second.change },
	});
	expect(undo.status).toBe(204);
	const again = await call("POST", "/v1/undo", {
		body: { change: second.change },
	});
	expect(again.status).toBe(409);
	expect(await again.json()).toEqual({ error: "undone" });
	const unknown = await call("POST", "/v1/undo", {
		body: { change: "f".repeat(40) },
	});
	expect(unknown.status).toBe(404);

	expect(await (await call("GET", "/v1/memories")).json()).toMatchObject({
		memories: [{ path: "a", body: "one\n" }],
	});
});
