import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exec, git } from "./git.ts";
import {
	type Change,
	type Conflict,
	type Content,
	createStore,
	InvalidMemory,
	MAX_MEMORIES,
	MAX_MEMORY_BODY,
	MAX_MEMORY_DESCRIPTION,
	MemoryNotFound,
	type Store,
	type Who,
} from "./store.ts";

let dataDir: string;
let store: Store;
const agent: Who = { userId: "u1", actor: "agent", conversationId: "c1" };
const user: Who = { userId: "u1", actor: "user" };
const repo = () => join(dataDir, "users", "u1");
const lang: Content = {
	description: "回复用中文",
	source: "stated",
	body: "用户希望所有回复用中文。\n",
};
const today = () => new Date().toISOString().slice(0, 10);

beforeEach(async () => {
	dataDir = await mkdtemp(join(tmpdir(), "memory-store-"));
	store = createStore({ dataDir });
});
afterEach(() => rm(dataDir, { recursive: true, force: true }));

const changed = (r: Change | Conflict) => {
	if ("conflict" in r) throw new Error("unexpected conflict");
	return r;
};

test("a User with no change has rev 0 and no Memories", async () => {
	expect(await store.rev("u1")).toBe("0");
	expect(await store.all("u1")).toEqual([]);
	expect(await store.read("u1", "a")).toBeUndefined();
	expect(existsSync(repo())).toBe(false);
});

test("write commits one change with its trailers; read gives it back with its time and Conversation", async () => {
	const c = changed(await store.write(agent, "preferences/language", lang));
	expect(c).toEqual({
		change: c.change,
		rev: c.change,
		path: "preferences/language",
		after: lang,
	});
	expect(await store.rev("u1")).toBe(c.change);
	expect(await git(repo(), ["log", "-1", "--format=%B"])).toBe(
		"write preferences/language\n\nConversation: c1\nActor: agent\n\n",
	);
	expect(await Bun.file(join(repo(), "preferences/language.md")).text()).toBe(
		`---\ndescription: 回复用中文\nsource: stated\nconfirmed: ${today()}\n---\n用户希望所有回复用中文。\n`,
	);
	const m = await store.read("u1", "preferences/language");
	expect(m).toEqual({
		...lang,
		path: "preferences/language",
		confirmed: today(),
		conversationId: "c1",
		updatedAt: expect.any(Date),
		rev: c.change,
	});
	expect(Math.abs(Date.now() - (m?.updatedAt.getTime() ?? 0))).toBeLessThan(
		5000,
	);
});

test("an inferred write has no confirmed date; a user's write has no Conversation", async () => {
	const c = changed(
		await store.write(user, "guess", { ...lang, source: "inferred" }),
	);
	expect(await git(repo(), ["log", "-1", "--format=%B"])).toBe(
		"write guess\n\nActor: user\n\n",
	);
	const m = await store.read("u1", "guess");
	expect(m?.confirmed).toBeUndefined();
	expect(m?.conversationId).toBeUndefined();
	expect(m?.rev).toBe(c.rev);
});

test("refuses a bad path or a Memory over the limits", async () => {
	const bad: [string, Content][] = [
		["a/../b", lang],
		["a", { ...lang, description: "x".repeat(MAX_MEMORY_DESCRIPTION + 1) }],
		["a", { ...lang, description: "two\nlines" }],
		["a", { ...lang, body: "é".repeat(MAX_MEMORY_BODY / 2 + 1) }],
		["a", { ...lang, source: "rumor" as Content["source"] }],
	];
	for (const [path, content] of bad)
		await expect(store.write(agent, path, content)).rejects.toThrow(
			InvalidMemory,
		);
	await expect(
		store.write(agent, "a", {
			...lang,
			body: "é".repeat(MAX_MEMORY_BODY / 2 + 1),
		}),
	).rejects.toThrow(
		`The body has ${MAX_MEMORY_BODY + 2} bytes; at most ${MAX_MEMORY_BODY} are allowed.`,
	);
	await expect(store.read("u1", ".git/config")).rejects.toThrow(InvalidMemory);
	await expect(store.read("../u2", "a")).rejects.toThrow("Invalid user id");
});

test(`refuses a new Memory past ${MAX_MEMORIES}, not a replace`, async () => {
	await store.write(agent, "first", lang);
	// fill the repository in one commit, as writing each would be slow
	const files = Array.from({ length: MAX_MEMORIES - 1 }, (_, i) => `m/${i}.md`);
	await Promise.all(
		files.map((f) =>
			Bun.write(
				join(repo(), f),
				"---\ndescription: d\nsource: inferred\n---\n",
			),
		),
	);
	await git(repo(), ["add", "-A"]);
	await git(repo(), ["commit", "-q", "-m", "fill"]);
	await expect(store.write(agent, "one-more", lang)).rejects.toThrow(
		`The user already has ${MAX_MEMORIES} memories, the most allowed: merge or delete some first.`,
	);
	const rev = await store.rev("u1");
	changed(await store.write(agent, "first", { ...lang, body: "new" }, rev));
	expect(await store.all("u1")).toHaveLength(MAX_MEMORIES);
});

test("of two writes at once to a new path, one is made and the other conflicts with it", async () => {
	const [a, b] = await Promise.all([
		store.write(agent, "deploy", { ...lang, body: "a" }),
		store.write(agent, "deploy", { ...lang, body: "b" }),
	]);
	const made = changed(a);
	expect(b).toEqual({
		conflict: true,
		rev: made.rev,
		current: expect.objectContaining({ path: "deploy", body: "a" }),
	});
});

test("a git index.lock left by a process killed mid-write does not refuse the next write", async () => {
	const first = changed(await store.write(agent, "a", lang));
	await writeFile(join(repo(), ".git", "index.lock"), "");
	const next = changed(await store.write(agent, "b", lang, first.rev));
	expect(await store.rev("u1")).toBe(next.rev);
	expect((await store.all("u1")).map((m) => m.path)).toEqual(["a", "b"]);
});

test("a failed first commit leaves nothing staged for the next one", async () => {
	// a hook refusing every ref update fails the commit after `add`; --no-verify does not skip it
	await mkdir(repo(), { recursive: true });
	await git(repo(), ["init", "-q", "-b", "main"]);
	const hook = join(repo(), ".git", "hooks", "reference-transaction");
	await writeFile(hook, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
	await expect(store.write(agent, "a", lang)).rejects.toThrow();
	await rm(hook);
	changed(await store.write(agent, "b", lang));
	expect(await git(repo(), ["ls-tree", "-r", "--name-only", "HEAD"])).toBe(
		"b.md\n",
	);
	expect(existsSync(join(repo(), "a.md"))).toBe(false);
});

test("write: a Memory changed since seen, or a seen this User has not, conflicts with the current Memory", async () => {
	const first = changed(await store.write(agent, "deploy", lang));
	// a change elsewhere leaves seen current for deploy
	const other = changed(await store.write(agent, "other", lang, first.rev));
	const second = changed(
		await store.write(agent, "deploy", { ...lang, body: "Friday" }, first.rev),
	);
	expect(second.before).toEqual(lang);
	expect(other.rev).not.toBe(second.rev);
	// stale
	const stale = await store.write(agent, "deploy", lang, other.rev);
	expect(stale).toEqual({
		conflict: true,
		rev: second.rev,
		current: expect.objectContaining({ body: "Friday", path: "deploy" }),
	});
	// unknown: malformed, a sha of no commit, a sha of another User's repository, and 0 once the path has history
	const theirs = changed(
		await store.write({ ...agent, userId: "u2" }, "x", lang),
	).rev;
	for (const seen of ["nope", "f".repeat(40), theirs, "0"])
		expect(await store.write(agent, "deploy", lang, seen)).toMatchObject({
			conflict: true,
			rev: second.rev,
		});
	// seen left out while the path exists
	expect(await store.write(agent, "deploy", lang)).toMatchObject({
		conflict: true,
	});
	// seen 0 for a path that never existed is current
	changed(await store.write(agent, "fresh", lang, "0"));
});

test("delete: removes the Memory, or conflicts as write does", async () => {
	const w = changed(await store.write(agent, "a/b", lang));
	const later = changed(
		await store.write(agent, "a/b", { ...lang, body: "x" }, w.rev),
	);
	expect(await store.delete(agent, "a/b", w.rev)).toMatchObject({
		conflict: true,
		rev: later.rev,
		current: { body: "x" },
	});
	expect(await store.delete(agent, "a/b", "f".repeat(40))).toMatchObject({
		conflict: true,
	});
	const d = changed(await store.delete(agent, "a/b", later.rev));
	expect(d).toEqual({
		change: d.change,
		rev: d.change,
		path: "a/b",
		before: { ...lang, body: "x" },
	});
	expect(await store.read("u1", "a/b")).toBeUndefined();
	expect(existsSync(join(repo(), "a"))).toBe(false);
	await expect(store.delete(agent, "a/b", d.rev)).rejects.toThrow(
		MemoryNotFound,
	);
	// deleted since seen: a conflict without a current Memory
	expect(await store.delete(agent, "a/b", later.rev)).toEqual({
		conflict: true,
		rev: d.rev,
	});
	await expect(
		createStore({ dataDir }).delete(agent, "none", "0"),
	).rejects.toThrow("There is no memory at none.");
});

test("edit replaces text that occurs once, keeping the frontmatter", async () => {
	await store.write(agent, "deploy", {
		...lang,
		body: "ship Friday, not Monday",
	});
	const e = await store.edit(
		{ ...agent, conversationId: "c2" },
		"deploy",
		"Friday",
		"Thursday",
	);
	expect(e.before?.body).toBe("ship Friday, not Monday");
	expect(e.after).toEqual({ ...lang, body: "ship Thursday, not Monday" });
	expect(await store.read("u1", "deploy")).toMatchObject({
		body: "ship Thursday, not Monday",
		confirmed: today(),
		conversationId: "c2",
	});
	await expect(store.edit(agent, "deploy", "Sunday", "x")).rejects.toThrow(
		"The text to replace was not found in the memory.",
	);
	await expect(store.edit(agent, "deploy", "day", "x")).rejects.toThrow(
		"The text to replace occurs 2 times in the memory: include more of it, so it occurs once.",
	);
	await expect(
		store.edit(agent, "deploy", "ship", "x".repeat(MAX_MEMORY_BODY)),
	).rejects.toThrow(InvalidMemory);
	await expect(store.edit(agent, "missing", "a", "b")).rejects.toThrow(
		MemoryNotFound,
	);
});

test("undo writes back what was before a change, once, unless the Memory changed since", async () => {
	const w1 = changed(await store.write(agent, "deploy", lang));
	const w2 = changed(
		await store.write(
			{ ...agent, conversationId: "c2" },
			"deploy",
			{ ...lang, body: "Friday" },
			w1.rev,
		),
	);
	expect(await store.undo("u1", w2.change)).toBeUndefined();
	expect(await store.read("u1", "deploy")).toMatchObject({
		body: lang.body,
		conversationId: "c1",
	});
	expect(await git(repo(), ["log", "-1", "--format=%B"])).toBe(
		`undo deploy\n\nConversation: c1\nActor: user\nUndoes: ${w2.change}\n\n`,
	);
	expect(await store.undo("u1", w2.change)).toBe("undone");
	// w1's Memory was replaced by w2 and its undo... and is back: w1 still undoable, to nothing
	expect(await store.undo("u1", w1.change)).toBeUndefined();
	expect(await store.read("u1", "deploy")).toBeUndefined();

	const w3 = changed(await store.write(agent, "deploy", lang));
	changed(
		await store.write(agent, "deploy", { ...lang, body: "later" }, w3.rev),
	);
	expect(await store.undo("u1", w3.change)).toBe("changed");

	for (const id of [
		"nope",
		"f".repeat(40),
		(await git(repo(), ["rev-parse", "HEAD^{tree}"])).trim(),
	])
		expect(await store.undo("u1", id)).toBe("not_found");
	expect(await store.undo("u2", w3.change)).toBe("not_found");
});

test("undoing a delete writes the Memory back, unless that would pass the limit", async () => {
	const w = changed(await store.write(agent, "keep", lang));
	const d = changed(await store.delete(agent, "keep", w.rev));
	const files = Array.from({ length: MAX_MEMORIES }, (_, i) => `m/${i}.md`);
	await Promise.all(
		files.map((f) =>
			Bun.write(
				join(repo(), f),
				"---\ndescription: d\nsource: inferred\n---\n",
			),
		),
	);
	await git(repo(), ["add", "-A"]);
	await git(repo(), ["commit", "-q", "-m", "fill"]);
	expect(await store.undo("u1", d.change)).toBe("full");
	await git(repo(), ["rm", "-q", "-r", "m"]);
	await git(repo(), ["commit", "-q", "-m", "empty"]);
	expect(await store.undo("u1", d.change)).toBeUndefined();
	expect(await store.read("u1", "keep")).toMatchObject({
		...lang,
		confirmed: today(),
	});
});

test("all lists every Memory by path with its last change", async () => {
	await store.write(agent, "z", lang);
	await store.write({ ...agent, conversationId: "c2" }, 'a b/x\t"y', {
		...lang,
		source: "inferred",
	});
	await store.edit({ ...agent, conversationId: "c3" }, "z", "中文", "English");
	expect(await store.all("u1")).toEqual([
		{
			path: 'a b/x\t"y',
			...lang,
			source: "inferred",
			conversationId: "c2",
			updatedAt: expect.any(Date),
		},
		{
			path: "z",
			...lang,
			body: "用户希望所有回复用English。\n",
			confirmed: today(),
			conversationId: "c3",
			updatedAt: expect.any(Date),
		},
	]);
});

test("deleteAll removes the User's repository, and only theirs", async () => {
	await store.write(agent, "a", lang);
	await store.write({ ...agent, userId: "u2" }, "a", lang);
	await store.deleteAll("u1");
	expect(existsSync(repo())).toBe(false);
	expect(await store.rev("u1")).toBe("0");
	expect(await store.all("u1")).toEqual([]);
	expect(await store.read("u2", "a")).toBeDefined();
	changed(await store.write(agent, "a", lang));
	expect(
		(await exec(repo(), ["rev-list", "--count", "HEAD"])).stdout
			.toString()
			.trim(),
	).toBe("1");
});
