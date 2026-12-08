import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { format, parse, SOURCES, type Source } from "./frontmatter.ts";
import { exec, git } from "./git.ts";
import { fileOf, MAX_MEMORY_PATH, pathError } from "./paths.ts";

export type { Source };
export { MAX_MEMORY_PATH };

/** Memories one User may have. */
export const MAX_MEMORIES = 500;
/** Bytes of a Memory's body. */
export const MAX_MEMORY_BODY = 4096;
/** Characters of a Memory's description. */
export const MAX_MEMORY_DESCRIPTION = 150;

/** What a Memory says: what a change's `before` and `after` hold. */
export type Content = { description: string; source: Source; body: string };
/** A Memory with the time and Conversation of the commit that last changed it. */
export type Memory = Content & {
	path: string;
	confirmed?: string;
	updatedAt: Date;
	conversationId?: string;
};
/** Who makes a change: written into its commit's `Actor` and `Conversation` trailers. */
export type Who = {
	userId: string;
	actor: "agent" | "user";
	conversationId?: string;
};
/** A change made: its commit, the User's rev after it (the same), and the Memory before and after. */
export type Change = {
	change: string;
	rev: string;
	path: string;
	before?: Content;
	after?: Content;
};
/** A write or delete refused because the Memory changed since the caller's `seen`: the rev and Memory as they are now. */
export type Conflict = { conflict: true; rev: string; current?: Memory };
/** Why `undo` did not undo: the Memory changed since, restoring it would pass MAX_MEMORIES, already undone, no such change. */
export type Undone = "changed" | "full" | "undone" | "not_found";

/** The change is refused as it stands: over a limit, a bad path, text to replace not found once. */
export class InvalidMemory extends Error {
	override name = "InvalidMemory";
}
/** There is no Memory at the path, of the User's. */
export class MemoryNotFound extends Error {
	override name = "MemoryNotFound";
}

/** The rev of a User with no change yet. */
const EMPTY = "0";
const USER = /^[A-Za-z0-9_-]{1,64}$/;
const SHA = /^[0-9a-f]{40}$|^[0-9a-f]{64}$/;

/** Refuses a Memory over the limits or with a bad path. */
function checkMemory(path: string, { description, source, body }: Content) {
	const bad = pathError(path);
	if (bad) throw new InvalidMemory(bad);
	if (/[\r\n]/.test(description))
		throw new InvalidMemory(
			"The path and the description must each be one line.",
		);
	if (description.length > MAX_MEMORY_DESCRIPTION)
		throw new InvalidMemory(
			`The description has ${description.length} characters; at most ${MAX_MEMORY_DESCRIPTION} are allowed.`,
		);
	const bytes = Buffer.byteLength(body);
	if (bytes > MAX_MEMORY_BODY)
		throw new InvalidMemory(
			`The body has ${bytes} bytes; at most ${MAX_MEMORY_BODY} are allowed. Shorten it, or split it into several memories.`,
		);
	if (!SOURCES.includes(source))
		throw new InvalidMemory(
			`The source must be one of ${SOURCES.join(", ")}, not ${source}.`,
		);
}

function checkPath(path: string) {
	const bad = pathError(path);
	if (bad) throw new InvalidMemory(bad);
}

const tooMany = () =>
	new InvalidMemory(
		`The user already has ${MAX_MEMORIES} memories, the most allowed: merge or delete some first.`,
	);
const missing = (path: string) =>
	new MemoryNotFound(`There is no memory at ${path}.`);

/** `body` with `old`, which must occur exactly once, replaced. */
export function replaceOnce(body: string, old: string, replacement: string) {
	const count = old ? body.split(old).length - 1 : 0;
	if (count === 0)
		throw new InvalidMemory("The text to replace was not found in the memory.");
	if (count > 1)
		throw new InvalidMemory(
			`The text to replace occurs ${count} times in the memory: include more of it, so it occurs once.`,
		);
	return body.replace(old, () => replacement);
}

const contentOf = ({ description, source, body }: Content): Content => ({
	description,
	source,
	body,
});
const today = () => new Date().toISOString().slice(0, 10);

/** Each User's Memories: one git repository of Markdown files per User, at `<dataDir>/users/<userId>/`. */
export function createStore({ dataDir }: { dataDir: string }) {
	const dirOf = (userId: string) => {
		if (!USER.test(userId)) throw new Error(`Invalid user id: ${userId}`);
		return join(dataDir, "users", userId);
	};

	// shortcut: single replica, so an in-process lock serializes each User's writes; with several replicas, shard Users across them
	// by hash, or move to storage that can be locked. Holding it, a git index.lock is stale, left by a process killed mid-write, and
	// would refuse every later write: it goes first.
	const queues = new Map<string, Promise<unknown>>();
	const locked = <T>(userId: string, fn: () => Promise<T>): Promise<T> => {
		const run = (queues.get(userId) ?? Promise.resolve()).then(async () => {
			await rm(join(dirOf(userId), ".git", "index.lock"), { force: true });
			return fn();
		});
		const tail = run.catch(() => {});
		queues.set(userId, tail);
		tail.then(() => {
			if (queues.get(userId) === tail) queues.delete(userId);
		});
		return run;
	};

	/** The repository's HEAD sha, EMPTY before its first commit. */
	const head = async (dir: string) => {
		if (!existsSync(join(dir, ".git"))) return EMPTY;
		const { code, stdout } = await exec(dir, [
			"rev-parse",
			"-q",
			"--verify",
			"HEAD",
		]);
		return code === 0 ? stdout.toString().trim() : EMPTY;
	};
	/** The object `spec` (`<rev>:<file>`) names, undefined when there is none. */
	const oid = async (dir: string, spec: string) => {
		const { code, stdout } = await exec(dir, [
			"rev-parse",
			"-q",
			"--verify",
			spec,
		]);
		return code === 0 ? stdout.toString().trim() : undefined;
	};
	const blob = async (dir: string, rev: string, file: string) => {
		const { code, stdout } = await exec(dir, [
			"cat-file",
			"blob",
			`${rev}:${file}`,
		]);
		return code === 0 ? stdout.toString() : undefined;
	};
	const files = async (dir: string, rev: string) =>
		(await git(dir, ["ls-tree", "-r", "-z", "--name-only", rev]))
			.split("\0")
			.filter(Boolean);
	/** The time and Conversation of a commit, from `%ct%x1f<Conversation trailer>`. */
	const stamp = (line: string) => {
		const [time, conversationId] = line.split("\x1f");
		return {
			updatedAt: new Date(Number(time) * 1000),
			...(conversationId?.trim() && { conversationId: conversationId.trim() }),
		};
	};
	const STAMP = "%ct%x1f%(trailers:key=Conversation,valueonly,separator=%x2C)";
	/** When, and from which Conversation, `file` was last changed as of `rev`. */
	const touched = async (dir: string, rev: string, file: string) =>
		stamp(await git(dir, ["log", "-1", `--format=${STAMP}`, rev, "--", file]));
	const memoryAt = async (
		dir: string,
		rev: string,
		path: string,
	): Promise<Memory | undefined> => {
		if (rev === EMPTY) return;
		const text = await blob(dir, rev, fileOf(path));
		if (text === undefined) return;
		return { path, ...parse(text), ...(await touched(dir, rev, fileOf(path))) };
	};

	/** Whether the Memory at `path` changed in (`seen`, `rev`], counting a `seen` this repository does not know as changed. */
	const changedSince = async (
		dir: string,
		rev: string,
		seen: string,
		path: string,
	) => {
		if (seen === rev) return false;
		if (rev === EMPTY) return true;
		let range = rev;
		if (seen !== EMPTY) {
			if (!SHA.test(seen)) return true;
			const ancestor = await exec(dir, [
				"merge-base",
				"--is-ancestor",
				seen,
				rev,
			]);
			if (ancestor.code !== 0) return true;
			range = `${seen}..${rev}`;
		}
		return !!(
			await git(dir, ["log", "-1", "--format=%H", range, "--", fileOf(path)])
		).trim();
	};

	const save = async (dir: string, path: string, text: string) => {
		if (!existsSync(join(dir, ".git"))) {
			await mkdir(dir, { recursive: true });
			await git(dir, ["init", "-q", "-b", "main"]);
		}
		const file = join(dir, fileOf(path));
		await mkdir(dirname(file), { recursive: true });
		await writeFile(file, text);
		await git(dir, ["add", "--", fileOf(path)]);
	};
	const remove = (dir: string, path: string) =>
		git(dir, ["rm", "-q", "--", fileOf(path)]);
	/** Commits what is staged as one change, `<op> <path>` with its trailers; its sha. */
	const commit = async (
		dir: string,
		op: "write" | "edit" | "delete" | "undo",
		path: string,
		trailers: Record<string, string | undefined>,
	) => {
		const lines = Object.entries(trailers)
			.filter(([, v]) => v)
			.map(([k, v]) => `${k}: ${v}`);
		const message = `${op} ${path}\n\n${lines.join("\n")}\n`;
		try {
			await git(
				dir,
				["commit", "-q", "--allow-empty", "--no-verify", "-F", "-"],
				message,
			);
		} catch (error) {
			// leave no half-made change behind for the next commit to pick up; before the first commit, nothing to reset to
			if ((await head(dir)) !== EMPTY)
				await exec(dir, ["reset", "-q", "--hard"]);
			else
				await exec(dir, [
					"rm",
					"-r",
					"-q",
					"--cached",
					"--ignore-unmatch",
					".",
				]);
			await exec(dir, ["clean", "-q", "-fd"]);
			throw error;
		}
		return (await git(dir, ["rev-parse", "HEAD"])).trim();
	};
	const by = (who: Who) => ({
		Conversation: who.conversationId,
		Actor: who.actor,
	});

	const snapshot = async (
		userId: string,
	): Promise<{ dir: string; rev: string; memories: Memory[] }> => {
		const dir = dirOf(userId);
		const rev = await head(dir);
		if (rev === EMPTY) return { dir, rev, memories: [] };
		const names = await files(dir, rev);
		if (!names.length) return { dir, rev, memories: [] };
		// each file's last commit: the first commit, newest first, that names it
		const stamps = new Map<string, ReturnType<typeof stamp>>();
		const log = await git(dir, [
			"log",
			"-z",
			"--name-only",
			`--format=%x1e${STAMP}`,
			rev,
		]);
		for (const record of log.split("\x1e").slice(1)) {
			const end = record.indexOf("\0");
			const at = stamp(end < 0 ? record : record.slice(0, end));
			if (end < 0) continue;
			for (const name of record
				.slice(end + 1)
				.replace(/^\n/, "")
				.split("\0"))
				if (name && !stamps.has(name)) stamps.set(name, at);
		}
		// every file's text, in one `cat-file --batch`: `<oid> blob <size>\n<bytes>\n` each
		const out = (
			await exec(
				dir,
				["cat-file", "--batch"],
				names.map((n) => `${rev}:${n}\n`).join(""),
			)
		).stdout;
		const memories: Memory[] = [];
		let i = 0;
		for (const name of names) {
			const eol = out.indexOf(10, i);
			const size = Number(out.toString("utf8", i, eol).split(" ")[2]);
			const text = out.toString("utf8", eol + 1, eol + 1 + size);
			i = eol + 1 + size + 1;
			const stamped = stamps.get(name);
			if (!stamped) throw new Error(`No commit names ${name}.`);
			memories.push({
				path: name.slice(0, -".md".length),
				...parse(text),
				...stamped,
			});
		}
		memories.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
		return { dir, rev, memories };
	};

	return {
		/** The Memory at `path`, with the User's rev it was read at. */
		async read(
			userId: string,
			path: string,
		): Promise<(Memory & { rev: string }) | undefined> {
			checkPath(path);
			const dir = dirOf(userId);
			const rev = await head(dir);
			const memory = await memoryAt(dir, rev, path);
			return memory && { ...memory, rev };
		},

		/**
		 * Creates or replaces the Memory at `path`. A Conflict when it changed since rev `seen`,
		 * when `seen` is not a rev of this User's, or when `seen` is left out and the Memory exists.
		 */
		async write(
			who: Who,
			path: string,
			content: Content,
			seen?: string,
		): Promise<Change | Conflict> {
			checkMemory(path, content);
			const dir = dirOf(who.userId);
			return locked(who.userId, async () => {
				const rev = await head(dir);
				const current = await memoryAt(dir, rev, path);
				if (
					seen === undefined
						? current
						: await changedSince(dir, rev, seen, path)
				)
					return { conflict: true, rev, current };
				if (
					!current &&
					rev !== EMPTY &&
					(await files(dir, rev)).length >= MAX_MEMORIES
				)
					throw tooMany();
				const confirmed = content.source === "inferred" ? undefined : today();
				await save(dir, path, format({ ...content, confirmed }, content.body));
				const change = await commit(dir, "write", path, by(who));
				return {
					change,
					rev: change,
					path,
					...(current && { before: contentOf(current) }),
					after: contentOf(content),
				};
			});
		},

		/** Replaces `old`, which must occur once in the body, with `replacement`; keeps the description, source and confirmed date. */
		async edit(
			who: Who,
			path: string,
			old: string,
			replacement: string,
		): Promise<Change> {
			checkPath(path);
			const dir = dirOf(who.userId);
			return locked(who.userId, async () => {
				const current = await memoryAt(dir, await head(dir), path);
				if (!current) throw missing(path);
				const after = {
					...contentOf(current),
					body: replaceOnce(current.body, old, replacement),
				};
				checkMemory(path, after);
				await save(
					dir,
					path,
					format({ ...after, confirmed: current.confirmed }, after.body),
				);
				const change = await commit(dir, "edit", path, by(who));
				return {
					change,
					rev: change,
					path,
					before: contentOf(current),
					after,
				};
			});
		},

		/** Deletes the Memory at `path`; a Conflict, as `write`, when it changed since rev `seen`. */
		async delete(
			who: Who,
			path: string,
			seen: string,
		): Promise<Change | Conflict> {
			checkPath(path);
			const dir = dirOf(who.userId);
			return locked(who.userId, async () => {
				const rev = await head(dir);
				const current = await memoryAt(dir, rev, path);
				if (await changedSince(dir, rev, seen, path))
					return { conflict: true, rev, current };
				if (!current) throw missing(path);
				await remove(dir, path);
				const change = await commit(dir, "delete", path, by(who));
				return { change, rev: change, path, before: contentOf(current) };
			});
		},

		/**
		 * Writes back the Memory as it was before change `change`, as a new `undo` commit, when it is still as that change left it;
		 * undefined once undone. Safe to retry: a change already undone is "undone".
		 */
		async undo(userId: string, change: string): Promise<Undone | undefined> {
			const dir = dirOf(userId);
			return locked(userId, async () => {
				const rev = await head(dir);
				if (rev === EMPTY || !SHA.test(change)) return "not_found";
				if (
					(await exec(dir, ["merge-base", "--is-ancestor", change, rev]))
						.code !== 0
				)
					return "not_found";
				const subject = await git(dir, ["show", "-s", "--format=%s", change]);
				const path = /^(?:write|edit|delete|undo) (.+)$/.exec(
					subject.trim(),
				)?.[1];
				if (!path) return "not_found";
				const undone = await git(dir, [
					"log",
					"-1",
					"--format=%H",
					"--fixed-strings",
					`--grep=Undoes: ${change}`,
					rev,
				]);
				if (undone.trim()) return "undone";
				const file = fileOf(path);
				const now = await oid(dir, `${rev}:${file}`);
				if (now !== (await oid(dir, `${change}:${file}`))) return "changed";
				const parent = await oid(dir, `${change}^`);
				const before = parent && (await blob(dir, parent, file));
				if (before === undefined) await remove(dir, path);
				else {
					if (!now && (await files(dir, rev)).length >= MAX_MEMORIES)
						return "full";
					await save(dir, path, before);
				}
				await commit(dir, "undo", path, {
					// the Memory written back is again the one its Conversation wrote
					Conversation:
						parent && before !== undefined
							? (await touched(dir, parent, file)).conversationId
							: undefined,
					Actor: "user",
					Undoes: change,
				});
				return undefined;
			});
		},

		/** All the User's Memories, by path. */
		all: async (userId: string): Promise<Memory[]> =>
			(await snapshot(userId)).memories,

		/** The User's rev, their repository's directory, and all their Memories as of that rev, by path: for reads that must agree with one rev. */
		snapshot,

		/** The User's rev: their repository's HEAD sha, "0" before their first change. */
		rev: (userId: string) => head(dirOf(userId)),
		/** Deletes the User's repository, history and all. */
		async deleteAll(userId: string): Promise<void> {
			const dir = dirOf(userId);
			return locked(userId, () => rm(dir, { recursive: true, force: true }));
		},
	};
}

export type Store = ReturnType<typeof createStore>;
