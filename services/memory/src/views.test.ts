import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Content, createStore, type Store, type Who } from "./store.ts";
import { seed } from "./testing.ts";
import {
	createViews,
	dirLine,
	entryLine,
	OVERVIEW,
	tokens,
	UnknownRev,
} from "./views.ts";

let dataDir: string;
let store: Store;
let views: ReturnType<typeof createViews>;
const repo = () => join(dataDir, "users", "u1");
const agent: Who = { userId: "u1", actor: "agent", conversationId: "c1" };

beforeEach(async () => {
	dataDir = await mkdtemp(join(tmpdir(), "memory-views-"));
	store = createStore({ dataDir });
	views = createViews(store);
});
afterEach(() => rm(dataDir, { recursive: true, force: true }));

const note = (path: string, description: string) => ({
	path,
	description,
	source: "stated" as const,
	confirmed: "2026-11-01",
	body: `${description}。\n`,
});
const DIRS = ["偏好", "项目", "工作", "人物", "健康", "财务", "学习", "旅行"];
/** `n` Memories in Chinese spread over DIRS, two levels deep, `root` of them at the root, and the Overview. */
const chinese = (n: number, root: number) => [
	note(OVERVIEW, "概览"),
	...Array.from({ length: n - 1 }, (_, i) =>
		i < root
			? note(`笔记${i}`, `根目录下的第${i}条笔记，记录用户随手提到的事情`)
			: note(
					`${DIRS[i % DIRS.length]}/分类${i % 5}/条目${i}`,
					`关于${DIRS[i % DIRS.length]}的第${i}条记忆，描述用户的习惯和偏好`,
				),
	),
];

test("list gives the Memories inside a directory, any depth down, by path", async () => {
	await seed(repo(), [
		note("b/x", "x"),
		note("a/y/z", "z"),
		note("a/w", "w"),
		note("ab", "ab"),
	]);
	const { rev, entries } = await views.list("u1", "a");
	expect(rev).toBe(await store.rev("u1"));
	expect(entries).toEqual([
		{
			path: "a/w",
			description: "w",
			source: "stated",
			updatedAt: expect.any(Date),
		},
		{
			path: "a/y/z",
			description: "z",
			source: "stated",
			updatedAt: expect.any(Date),
		},
	]);
	expect((await views.list("u1")).entries.map((e) => e.path)).toEqual([
		"a/w",
		"a/y/z",
		"ab",
		"b/x",
	]);
	expect(await views.list("u2")).toEqual({ rev: "0", entries: [] });
});

test("index lists every Memory but the Overview by path when they fit, with the Overview's body apart", async () => {
	await seed(repo(), chinese(50, 3));
	const view = await views.index("u1", 2000);
	expect(view.dirs).toBeUndefined();
	expect(view.overview).toBe("概览。\n");
	const paths = view.entries?.map((e) => e.path) ?? [];
	expect(paths).toHaveLength(49);
	expect(paths).not.toContain(OVERVIEW);
	expect(paths).toEqual([...paths].sort());
});

test("index of 500 Chinese Memories folds to first-level directories within the budget, every one present", async () => {
	await seed(repo(), chinese(500, 9));
	const view = await views.index("u1", 2000);
	const dirs = view.dirs ?? [];
	const entries = view.entries ?? [];
	expect(dirs.map((d) => d.dir).sort()).toEqual([...DIRS].sort());
	expect(entries.map((e) => e.path)).toEqual(
		Array.from({ length: 9 }, (_, i) => `笔记${i}`).sort(),
	);
	expect(dirs.reduce((n, d) => n + d.count, 0) + entries.length).toBe(499);
	const used =
		dirs.reduce((n, d) => n + tokens(dirLine(d)), 0) +
		entries.reduce((n, e) => n + tokens(entryLine(e)), 0);
	expect(used).toBeLessThanOrEqual(2000);
	expect(view.overview).toBe("概览。\n");
});

test("root Memories that do not fit once folded are counted as the root's directory", async () => {
	await seed(repo(), chinese(500, 499));
	const view = await views.index("u1", 2000);
	const entries = view.entries ?? [];
	expect(entries.length).toBeGreaterThan(0);
	const root = { dir: "", count: 499 - entries.length };
	expect(view.dirs).toEqual([root]);
	const used =
		tokens(dirLine(root)) +
		entries.reduce((n, e) => n + tokens(entryLine(e)), 0);
	expect(used).toBeLessThanOrEqual(2000);
});

test("index of a User with no Memories is empty", async () => {
	expect(await views.index("u1", 2000)).toEqual({ rev: "0", entries: [] });
});

const content = (description: string, body = `${description}\n`): Content => ({
	description,
	source: "stated",
	body,
});
const write = async (path: string, c: Content, seen?: string) => {
	const r = await store.write(agent, path, c, seen);
	if ("conflict" in r) throw new Error("unexpected conflict");
	return r.rev;
};

test("changes since a rev: added, modified and deleted, with each description now", async () => {
	const r1 = await write("a", content("A"));
	await write("b", content("B"));
	const since = await write("c", content("C"));
	await write("a", content("A2"), since);
	await store.delete(agent, "b", since);
	await write("d/e", content("E"));
	const rev = await store.rev("u1");
	expect(await views.changes("u1", since)).toEqual({
		rev,
		changes: [
			{ path: "a", kind: "modified", description: "A2" },
			{ path: "b", kind: "deleted" },
			{ path: "d/e", kind: "added", description: "E" },
		],
	});
	expect((await views.changes("u1", r1)).changes.map((c) => c.path)).toEqual([
		"a",
		"c",
		"d/e",
	]);
	expect(await views.changes("u1", rev)).toEqual({ rev, changes: [] });
});

test("changes since 0 counts every Memory as added; the Overview's body comes when it changed", async () => {
	expect(await views.changes("u1", "0")).toEqual({ rev: "0", changes: [] });
	await write("a", content("A"));
	const since = await write(
		OVERVIEW,
		content("Overview", "用户是后端工程师。\n"),
	);
	expect(await views.changes("u1", "0")).toEqual({
		rev: since,
		changes: [
			{ path: "a", kind: "added", description: "A" },
			{ path: OVERVIEW, kind: "added", description: "Overview" },
		],
		overview: "用户是后端工程师。\n",
	});
	await write("b", content("B"));
	expect((await views.changes("u1", since)).overview).toBeUndefined();
	await store.edit(agent, OVERVIEW, "后端", "全栈");
	expect((await views.changes("u1", since)).overview).toBe(
		"用户是全栈工程师。\n",
	);
	// the Overview deleted has no body to give
	await store.delete(agent, OVERVIEW, await store.rev("u1"));
	const gone = await views.changes("u1", since);
	expect(gone.overview).toBeUndefined();
	expect(gone.changes).toContainEqual({ path: OVERVIEW, kind: "deleted" });
});

test("changes since a rev the User's history does not have is UnknownRev", async () => {
	await expect(views.changes("u1", "a".repeat(40))).rejects.toBeInstanceOf(
		UnknownRev,
	);
	const r1 = await write("a", content("A"));
	await expect(views.changes("u1", "a".repeat(40))).rejects.toBeInstanceOf(
		UnknownRev,
	);
	await expect(views.changes("u1", "HEAD~1")).rejects.toBeInstanceOf(
		UnknownRev,
	);
	// a rev from before the User's repository was deleted
	await store.deleteAll("u1");
	await write("b", content("B"));
	await expect(views.changes("u1", r1)).rejects.toBeInstanceOf(UnknownRev);
});
