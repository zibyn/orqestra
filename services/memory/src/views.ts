import { exec, git } from "./git.ts";
import { pathError } from "./paths.ts";
import { InvalidMemory, type Memory, type Store } from "./store.ts";

/** The path of the Memory Overview: left out of the Memory Index, whose caller shows its body whole. */
export const OVERVIEW = "overview";

/** A Memory as a list shows it. */
export type Entry = Pick<
	Memory,
	"path" | "description" | "source" | "updatedAt"
>;
export const entryOf = ({
	path,
	description,
	source,
	updatedAt,
}: Memory): Entry => ({ path, description, source, updatedAt });

/** `since` is not a rev of this User's: the caller should start again from a snapshot. */
export class UnknownRev extends Error {
	override name = "UnknownRev";
}

/** The directory `under` names, without trailing slashes; undefined for the root. */
export function dirOf(under?: string) {
	const dir = under?.replace(/\/+$/, "");
	if (!dir) return;
	const bad = pathError(dir);
	if (bad) throw new InvalidMemory(bad);
	return dir;
}
/** Whether the Memory at `path` is inside directory `dir`, any depth down; every Memory is inside the root. */
export const inside = (path: string, dir?: string) =>
	!dir || path.startsWith(`${dir}/`);

// shortcut: a CJK character is about a token, anything else about a quarter; count with the Model's tokenizer if the cut is too rough
export const tokens = (s: string) => {
	const cjk =
		s.match(
			/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu,
		)?.length ?? 0;
	return cjk + (s.length - cjk) / 4;
};
/** The line of the Memory Index each Memory, or folded directory, is estimated at. */
export const entryLine = (m: Pick<Memory, "path" | "description">) =>
	`- ${m.path}: ${m.description}`;
export const dirLine = ({ dir, count }: { dir: string; count: number }) =>
	`- ${dir}/ (${count})`;

const KIND = {
	A: "added",
	M: "modified",
	T: "modified",
	D: "deleted",
} as const;
type Kind = (typeof KIND)[keyof typeof KIND];

/** The views of a User's Memories: a directory's list, the Memory Index, and what changed since a rev. */
export function createViews(store: Store) {
	return {
		/** Every Memory inside `under` (all of them without it), by path. */
		async list(userId: string, under?: string) {
			const dir = dirOf(under);
			const { rev, memories } = await store.snapshot(userId);
			return {
				rev,
				entries: memories.filter((m) => inside(m.path, dir)).map(entryOf),
			};
		},

		/**
		 * The Memory Index: every Memory but the Overview, by path, as `entries` when their lines fit `budget` tokens;
		 * otherwise folded to each first-level directory's count (`dirs`) and the root's Memories as `entries`,
		 * those that no longer fit counted as `dir: ""`. The Overview's body comes apart, as `overview`.
		 */
		async index(
			userId: string,
			budget: number,
		): Promise<{
			rev: string;
			overview?: string;
			entries?: Entry[];
			dirs?: { dir: string; count: number }[];
		}> {
			const { rev, memories } = await store.snapshot(userId);
			const overview = memories.find((m) => m.path === OVERVIEW)?.body;
			const listed = memories.filter((m) => m.path !== OVERVIEW);
			const base = { rev, ...(overview !== undefined && { overview }) };
			const whole = listed.reduce((n, m) => n + tokens(entryLine(m)), 0);
			if (whole <= budget) return { ...base, entries: listed.map(entryOf) };

			const counts = new Map<string, number>();
			const root: Memory[] = [];
			for (const m of listed) {
				const slash = m.path.indexOf("/");
				if (slash < 0) root.push(m);
				else {
					const dir = m.path.slice(0, slash);
					counts.set(dir, (counts.get(dir) ?? 0) + 1);
				}
			}
			const dirs = [...counts].map(([dir, count]) => ({ dir, count }));
			let used = dirs.reduce((n, d) => n + tokens(dirLine(d)), 0);
			const entries: Entry[] = [];
			for (const m of root) {
				if (used + tokens(entryLine(m)) > budget) break;
				used += tokens(entryLine(m));
				entries.push(entryOf(m));
			}
			// the root's line, when some of its Memories are left out, must fit too
			const rest = () => ({ dir: "", count: root.length - entries.length });
			while (
				entries.length &&
				entries.length < root.length &&
				used + tokens(dirLine(rest())) > budget
			)
				used -= tokens(entryLine(entries.pop() as Entry));
			if (entries.length < root.length) dirs.unshift(rest());
			return { ...base, entries, dirs };
		},

		/**
		 * What changed in (`since`, rev]: each Memory added, modified or deleted, with its description now,
		 * and the Overview's body when it changed and still exists. `since` "0" counts every Memory as added.
		 */
		async changes(
			userId: string,
			since: string,
		): Promise<{
			rev: string;
			changes: { path: string; kind: Kind; description?: string }[];
			overview?: string;
		}> {
			const { dir, rev, memories } = await store.snapshot(userId);
			if (since === rev) return { rev, changes: [] };
			const now = new Map(memories.map((m) => [m.path, m]));
			let changed: { path: string; kind: Kind }[];
			if (since === "0")
				changed = memories.map(({ path }) => ({ path, kind: "added" }));
			else {
				if (
					rev === "0" ||
					!/^[0-9a-f]{40}$|^[0-9a-f]{64}$/.test(since) ||
					(await exec(dir, ["merge-base", "--is-ancestor", since, rev]))
						.code !== 0
				)
					throw new UnknownRev(`${since} is not a rev of this user's.`);
				const fields = (
					await git(dir, [
						"diff",
						"--name-status",
						"--no-renames",
						"-z",
						since,
						rev,
					])
				)
					.split("\0")
					.filter(Boolean);
				changed = [];
				for (let i = 0; i < fields.length; i += 2) {
					const kind = KIND[fields[i] as keyof typeof KIND];
					if (!kind) throw new Error(`Unexpected change ${fields[i]}.`);
					changed.push({ path: fields[i + 1].slice(0, -".md".length), kind });
				}
			}
			const changes = changed.map(({ path, kind }) => {
				const description = now.get(path)?.description;
				return {
					path,
					kind,
					...(description !== undefined && { description }),
				};
			});
			const overview = changed.some((c) => c.path === OVERVIEW)
				? now.get(OVERVIEW)?.body
				: undefined;
			return { rev, changes, ...(overview !== undefined && { overview }) };
		},
	};
}
