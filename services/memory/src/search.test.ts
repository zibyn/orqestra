import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { git } from "./git.ts";
import { createSearch, MAX_HITS } from "./search.ts";
import { createStore, InvalidMemory } from "./store.ts";
import { type Seed, seed } from "./testing.ts";

let dataDir: string;
let search: ReturnType<typeof createSearch>["search"];
const repo = () => join(dataDir, "users", "u1");

beforeEach(async () => {
	dataDir = await mkdtemp(join(tmpdir(), "memory-search-"));
	search = createSearch(createStore({ dataDir })).search;
});
afterEach(() => rm(dataDir, { recursive: true, force: true }));

const stated = (path: string, description: string, body: string): Seed => ({
	path,
	description,
	source: "stated",
	confirmed: "2026-11-01",
	body,
});

// what an Agent keeps of a User after some months, and what it searches for
const FIXTURE: Seed[] = [
	stated(
		"projects/orqestra/deploy",
		"How Orqestra ships to production",
		"Deploys go out on Friday afternoons, after the weekly review.\nThe release checklist lives in docs/release.md.\nNever deploy during the on-call handover.\n",
	),
	stated(
		"projects/orqestra/stack",
		"Orqestra's stack",
		"Bun, Elysia, Postgres and Drizzle. The web app is React with TanStack Router.\n",
	),
	stated(
		"preferences/languages/cpp",
		"Prefers modern C++ (C++20) with RAII",
		"Avoid raw new and delete.\nUse std::span and ranges where the compiler allows.\n",
	),
	stated(
		"notes/regex",
		"Regex pitfalls the user hit",
		"In Postgres a \\b in a regex is a backspace, not a word boundary.\nUse \\y there instead.\n",
	),
	stated(
		"preferences/language",
		"回复用中文",
		"用户希望所有回复都用中文，代码和注释用英文。\n",
	),
	stated(
		"work/team",
		"团队用 Linear 跟踪 issue",
		"每周一过一遍 Linear 的 backlog。\n紧急的 issue 打 P0 标签。\n",
	),
	stated(
		"work/weekly-report",
		"周报的格式",
		"周报分三段：完成、进行中、风险。\n每段不超过五条。\n",
	),
	stated(
		"finance/budget",
		"Cloud budget alerts",
		"Alert when spend passes 80% of the monthly budget.\nThe budget is reviewed each quarter.\n",
	),
	stated(
		"preferences/editor",
		"Editor setup",
		"Uses Neovim with a dark theme everywhere.\nTabs, not spaces.\n",
	),
	{
		path: "people/alice",
		description: "Alice is the user's manager",
		source: "inferred",
		body: "Alice approves deploys to production when the user is out.\n",
	},
	stated(
		"projects/billing/plan",
		"Billing project plan",
		"Migrate invoices to the new schema by March.\nStripe webhooks are retried for 3 days.\n",
	),
	stated(
		"health/schedule",
		"Gym on Tuesday and Thursday",
		"Prefers no meetings before 10am on gym days.\n",
	),
];

const QUERIES: [query: string, path: string][] = [
	["deploy friday", "projects/orqestra/deploy"],
	["friday deploy", "projects/orqestra/deploy"],
	["C++", "preferences/languages/cpp"],
	["\\b", "notes/regex"],
	["Linear 团队", "work/team"],
	["周报 格式", "work/weekly-report"],
	["%", "finance/budget"],
	// no Memory has all three: the one with the most of them comes first
	["friday release calendar", "projects/orqestra/deploy"],
	// only in the path
	["cpp", "preferences/languages/cpp"],
	["DARK theme", "preferences/editor"],
];

test("the 10 agent-style queries find the intended Memory first", async () => {
	await seed(repo(), FIXTURE);
	const missed: string[] = [];
	for (const [query, path] of QUERIES) {
		const { hits } = await search("u1", { query });
		if (hits[0]?.path !== path)
			missed.push(`${query} -> ${hits.map((h) => h.path).join(", ")}`);
	}
	// the bar is 8 of 10, which the old Postgres regex search met 4 of; all 10 do today
	expect(missed).toEqual([]);
});

test("words must all match one Memory, in any order and case; else any of them, the most first, then by path", async () => {
	await seed(repo(), FIXTURE);
	const all = await search("u1", { query: "PRODUCTION deploys" });
	expect(all.hits.map((h) => h.path)).toEqual([
		"people/alice",
		"projects/orqestra/deploy",
	]);
	const any = await search("u1", { query: "friday production gym" });
	expect(any.hits.map((h) => h.path)).toEqual([
		"projects/orqestra/deploy",
		"health/schedule",
		"people/alice",
	]);
});

test("matches the path, description and body, not the rest of the frontmatter", async () => {
	await seed(repo(), [
		...FIXTURE,
		stated("notes/tea", "What the user stated about tea", "Green, no sugar.\n"),
		stated("notes/plans", "Plans", "Ship the rewrite in 2026.\n"),
	]);
	const paths = async (query: string) =>
		(await search("u1", { query })).hits.map((h) => h.path);
	expect(await paths("stated")).toEqual(["notes/tea"]);
	expect(await paths("2026")).toEqual(["notes/plans"]);
	expect(await paths("source")).toEqual([]);
	expect(await paths("confirmed")).toEqual([]);
	expect(await paths("plans")).toEqual(["notes/plans"]);
});

test("a hit carries its entry and the first matched body line with a line either side", async () => {
	await seed(repo(), FIXTURE);
	const { rev, hits } = await search("u1", { query: "checklist" });
	expect(rev).toBe((await git(repo(), ["rev-parse", "HEAD"])).trim());
	expect(hits).toEqual([
		{
			path: "projects/orqestra/deploy",
			description: "How Orqestra ships to production",
			source: "stated",
			updatedAt: expect.any(Date),
			snippet:
				"Deploys go out on Friday afternoons, after the weekly review.\nThe release checklist lives in docs/release.md.\nNever deploy during the on-call handover.",
		},
	]);
	// the first body line has no line before it, the last none after it
	expect(
		(await search("u1", { query: "Deploys" })).hits.map((h) => h.snippet),
	).toEqual([
		"Alice approves deploys to production when the user is out.",
		"Deploys go out on Friday afternoons, after the weekly review.\nThe release checklist lives in docs/release.md.",
	]);
	// a match only in the description or path has no snippet
	expect(
		(await search("u1", { query: "RAII" })).hits[0].snippet,
	).toBeUndefined();
	expect(
		(await search("u1", { query: "cpp" })).hits[0].snippet,
	).toBeUndefined();
});

test("regex: the query is one Perl expression; a bad one is InvalidMemory with git's message", async () => {
	await seed(repo(), FIXTURE);
	const { hits } = await search("u1", {
		query: "deploys? .*friday",
		regex: true,
	});
	expect(hits.map((h) => h.path)).toEqual(["projects/orqestra/deploy"]);
	expect(
		(await search("u1", { query: "\\bP\\d\\b", regex: true })).hits[0].path,
	).toBe("work/team");
	const bad = search("u1", { query: "deploy(", regex: true });
	await expect(bad).rejects.toBeInstanceOf(InvalidMemory);
	await expect(bad).rejects.toThrow(/missing closing parenthesis/);
});

test("under, source and confirmedBefore filter; without a query they list what passes", async () => {
	await seed(repo(), [
		...FIXTURE,
		{
			...stated("projects/orqestra/old", "Old note", "deploy x\n"),
			confirmed: "2025-01-01",
		},
	]);
	const under = await search("u1", { query: "deploy", under: "projects/" });
	expect(under.hits.map((h) => h.path)).toEqual([
		"projects/orqestra/deploy",
		"projects/orqestra/old",
	]);
	expect(
		(await search("u1", { under: "projects/orqestra" })).hits.map(
			(h) => h.path,
		),
	).toEqual([
		"projects/orqestra/deploy",
		"projects/orqestra/old",
		"projects/orqestra/stack",
	]);
	// a directory's name is not a prefix of another's
	expect((await search("u1", { under: "project" })).hits).toEqual([]);
	expect(
		(await search("u1", { source: "inferred" })).hits.map((h) => h.path),
	).toEqual(["people/alice"]);
	expect(
		(await search("u1", { query: "deploy", source: "inferred" })).hits.map(
			(h) => h.path,
		),
	).toEqual(["people/alice"]);
	expect(
		(await search("u1", { confirmedBefore: "2026-01-01" })).hits.map(
			(h) => h.path,
		),
	).toEqual(["projects/orqestra/old"]);
	await expect(
		search("u1", { confirmedBefore: "last week" }),
	).rejects.toBeInstanceOf(InvalidMemory);
	await expect(search("u1", { under: "../x" })).rejects.toBeInstanceOf(
		InvalidMemory,
	);
});

test("at most MAX_HITS hits; a User with no Memories has none", async () => {
	expect(await search("u1", { query: "x" })).toEqual({ rev: "0", hits: [] });
	await seed(
		repo(),
		Array.from({ length: 60 }, (_, i) =>
			stated(`n/${String(i).padStart(2, "0")}`, "note", "same text\n"),
		),
	);
	const { hits } = await search("u1", { query: "same" });
	expect(hits).toHaveLength(MAX_HITS);
	expect(hits[0].path).toBe("n/00");
	expect((await search("u1", {})).hits).toHaveLength(MAX_HITS);
});
