import { format, type Source } from "./frontmatter.ts";
import { exec, GitError } from "./git.ts";
import { fileOf } from "./paths.ts";
import { InvalidMemory, type Memory, type Store } from "./store.ts";
import { dirOf, type Entry, entryOf, inside } from "./views.ts";

/** Hits one search returns at most. */
export const MAX_HITS = 50;

export type Query = {
	query?: string;
	under?: string;
	source?: Source;
	confirmedBefore?: string;
	regex?: boolean;
};
/** A Memory found, with the first line of its body that matched and a line either side. */
export type Hit = Entry & { snippet?: string };

/** The lines, from 1, that `git grep -n` matched in each file, as of `rev`. */
async function grep(dir: string, rev: string, args: string[], under?: string) {
	const { code, stdout, stderr } = await exec(dir, [
		"grep",
		"-n",
		"-z",
		"-i",
		...args,
		rev,
		...(under ? ["--", under] : []),
	]);
	const lines = new Map<string, number[]>();
	if (code === 1) return lines;
	if (code !== 0)
		// only a bad regular expression is the caller's to fix
		throw args[0] === "-P"
			? new InvalidMemory(stderr.trim())
			: new GitError(`git grep exited ${code}: ${stderr.trim()}`);
	// each `<rev>:<file>\0<line>\0<text>`
	for (const record of stdout.toString().split("\n")) {
		const [name, line] = record.split("\0");
		if (!line) continue;
		const file = name.slice(rev.length + 1);
		lines.set(file, [...(lines.get(file) ?? []), Number(line)]);
	}
	return lines;
}

/** The lines of `m`'s file before its body: the frontmatter. */
const headOf = (m: Memory) => format(m, "").split("\n").length - 1;
/** The line of `m`'s file holding its description, as `format` writes it. */
const DESCRIPTION_LINE = 2;

/** The first line of `m`'s body among the file's matched `lines`, with a line either side. */
function snippet(m: Memory, lines: number[] = []) {
	const head = headOf(m);
	const first = lines.find((n) => n > head);
	if (first === undefined) return;
	const i = first - head - 1;
	return m.body
		.replace(/\n$/, "")
		.split("\n")
		.slice(Math.max(0, i - 1), i + 2)
		.join("\n");
}

/** Searches a User's Memories with `git grep`: their path, description and body. */
export function createSearch(store: Store) {
	return {
		/**
		 * The Memories inside `under`, of `source`, confirmed before `confirmedBefore` (YYYY-MM-DD), that match `query`:
		 * every one of its whitespace-separated words, as literal text in any case; when none matches them all, any of them,
		 * the most words first. With `regex`, the query is one Perl regular expression. By path; at most MAX_HITS.
		 */
		async search(
			userId: string,
			{ query, under, source, confirmedBefore, regex }: Query,
		): Promise<{ rev: string; hits: Hit[] }> {
			const dir = dirOf(under);
			if (
				confirmedBefore !== undefined &&
				!/^\d{4}-\d{2}-\d{2}$/.test(confirmedBefore)
			)
				throw new InvalidMemory("confirmedBefore must be a date, YYYY-MM-DD.");
			const snap = await store.snapshot(userId);
			const { rev } = snap;
			const memories = snap.memories.filter(
				(m) =>
					inside(m.path, dir) &&
					(!source || m.source === source) &&
					(!confirmedBefore ||
						(m.confirmed !== undefined && m.confirmed < confirmedBefore)),
			);
			const hit = (m: Memory, lines?: number[]): Hit => {
				const s = lines && snippet(m, lines);
				return { ...entryOf(m), ...(s !== undefined && { snippet: s }) };
			};
			const words = regex
				? [query ?? ""].filter((q) => q.trim())
				: (query ?? "").split(/\s+/).filter(Boolean);
			if (!words.length)
				return { rev, hits: memories.slice(0, MAX_HITS).map((m) => hit(m)) };
			if (rev === "0") return { rev, hits: [] };

			// for each word, the files it matched and on which lines; a path counts as matched, on no line. Of the frontmatter only
			// the description counts: every Memory's `source: stated` or `confirmed: 2026-…` would match words about anything else
			const matches = await Promise.all(
				words.map(async (word) => {
					const grepped = await grep(
						snap.dir,
						rev,
						regex ? ["-P", "-e", word] : ["-F", "-e", word],
						dir,
					);
					const lines = new Map<string, number[]>();
					for (const m of memories) {
						const head = headOf(m);
						const matched = (grepped.get(fileOf(m.path)) ?? []).filter(
							(n) => n === DESCRIPTION_LINE || n > head,
						);
						if (matched.length || pathMatches(m.path, word, regex))
							lines.set(fileOf(m.path), matched);
					}
					return lines;
				}),
			);
			const found = memories
				.map((m) => {
					const file = fileOf(m.path);
					const of = matches.filter((l) => l.has(file));
					return {
						m,
						words: of.length,
						lines: of.flatMap((l) => l.get(file) ?? []).sort((a, b) => a - b),
					};
				})
				.filter((f) => f.words);
			const all = found.filter((f) => f.words === words.length);
			const ranked = all.length ? all : found.sort((a, b) => b.words - a.words);
			return {
				rev,
				hits: ranked.slice(0, MAX_HITS).map((f) => hit(f.m, f.lines)),
			};
		},
	};
}

/** Whether a Memory's path, which is not in its file, matches `word`: literally in any case, or as a regular expression. */
function pathMatches(path: string, word: string, regex?: boolean) {
	if (!regex) return path.toLowerCase().includes(word.toLowerCase());
	try {
		return new RegExp(word, "i").test(path);
	} catch {
		// a Perl expression JavaScript cannot read: git has judged it, on the file
		return false;
	}
}
