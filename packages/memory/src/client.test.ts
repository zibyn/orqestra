import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	type ChangeResult,
	InvalidMemory,
	MemoryNotFound,
	type MemoryService,
	type RunMemory,
} from "./index.ts";
import { testMemoryService } from "./testing.ts";

let service: MemoryService;
let cleanup: () => Promise<void>;
const runs: RunMemory[] = [];
beforeEach(async () => {
	({ service, cleanup } = await testMemoryService());
});
afterEach(async () => {
	await Promise.all(runs.splice(0).map((r) => r.close()));
	await cleanup();
});

const run = (readOnly = false, userId = "u1") => {
	const memory = service.forRun({ userId, conversationId: "c1", readOnly });
	runs.push(memory);
	return memory;
};
const signal = new AbortController().signal;
const toolsOf = async (memory: RunMemory) =>
	Object.fromEntries((await memory.tools(signal)).map((t) => [t.name, t]));
const textOf = (r: { content: { type: string; text?: string }[] }) =>
	r.content.map((c) => c.text ?? "").join("");

describe("A Run's Memory", () => {
	it("has the Memory Tools by their names, and only the reading ones when read-only", async () => {
		expect(Object.keys(await toolsOf(run())).sort()).toEqual([
			"memory_delete",
			"memory_edit",
			"memory_list",
			"memory_read",
			"memory_search",
			"memory_write",
		]);
		expect(Object.keys(await toolsOf(run(true))).sort()).toEqual([
			"memory_list",
			"memory_read",
			"memory_search",
		]);
	});

	it("writes, edits and deletes with the change and the Memory before and after in `details`, and reads back", async () => {
		const tools = await toolsOf(run());
		const wrote = await tools.memory_write.execute("t1", {
			path: "prefs/tea",
			description: "Drinks",
			source: "stated",
			body: "Likes tea.\n",
		});
		const created = wrote.details as ChangeResult;
		expect(created).toMatchObject({
			path: "prefs/tea",
			after: { description: "Drinks", source: "stated", body: "Likes tea.\n" },
		});
		expect(created.change).toMatch(/^[0-9a-f]{40}$/);
		expect(created.before).toBeUndefined();
		expect(textOf(wrote)).toContain("Wrote prefs/tea");

		const edited = (
			await tools.memory_edit.execute("t2", {
				path: "prefs/tea",
				old: "tea",
				new: "coffee",
			})
		).details as ChangeResult;
		expect(edited).toMatchObject({
			before: { body: "Likes tea.\n" },
			after: { body: "Likes coffee.\n" },
			old: "tea",
			new: "coffee",
		});

		const read = await tools.memory_read.execute("t3", { path: "prefs/tea" });
		expect(textOf(read)).toContain("Likes coffee.");
		expect(textOf(read)).toContain('conversation="c1"');

		const deleted = (
			await tools.memory_delete.execute("t4", {
				path: "prefs/tea",
				seen: edited.rev,
			})
		).details as ChangeResult;
		expect(deleted).toMatchObject({ before: { body: "Likes coffee.\n" } });
		expect(deleted.after).toBeUndefined();
	});

	it("throws a refused or conflicting call's text, for the model to see", async () => {
		const tools = await toolsOf(run());
		const write = (seen?: string) =>
			tools.memory_write.execute("t", {
				path: "p",
				description: "d",
				source: "stated",
				body: "one",
				...(seen && { seen }),
			});
		await write();
		await expect(write()).rejects.toThrow(/Not written.*already exists/s);
		await expect(
			tools.memory_read.execute("t", { path: "nope" }),
		).rejects.toThrow(/There is no memory at nope/);
	});

	it("gives the Memory Index, and what changed since a rev, or undefined for a rev the service does not know", async () => {
		const memory = run();
		const { rev } = await memory.index();
		const tools = await toolsOf(memory);
		await tools.memory_write.execute("t", {
			path: "projects/a",
			description: "A",
			source: "stated",
			body: "a",
		});
		expect((await memory.index(2000)).entries).toMatchObject([
			{ path: "projects/a", description: "A" },
		]);
		expect((await memory.changes(rev))?.changes).toEqual([
			{ path: "projects/a", kind: "added", description: "A" },
		]);
		expect(await memory.changes("f".repeat(40))).toBeUndefined();
	});
});

describe("A User's Memory page", () => {
	it("lists, updates and deletes the User's own Memories", async () => {
		const mine = service.forUser("u1");
		await mine.update("prefs/tea", { description: "Drinks", body: "Tea." });
		await mine.update("a b/ü", {
			description: "Odd path",
			body: "x",
			source: "inferred",
		});
		await service
			.forUser("u2")
			.update("other", { description: "o", body: "o" });
		expect(
			(await mine.list()).map(({ path, source }) => ({ path, source })),
		).toEqual([
			{ path: "a b/ü", source: "inferred" },
			{ path: "prefs/tea", source: "stated" },
		]);
		const updated = await mine.update("prefs/tea", {
			description: "Drinks",
			body: "Coffee.",
		});
		expect(updated.before?.body).toBe("Tea.");
		expect((await mine.delete("a b/ü")).before?.description).toBe("Odd path");
		expect((await mine.list()).map((m) => m.body)).toEqual(["Coffee."]);

		await mine.deleteAll();
		expect(await mine.list()).toEqual([]);
		expect(await service.forUser("u2").list()).toHaveLength(1);
	});

	it("refuses a Memory over the limits, and one that is not there", async () => {
		const mine = service.forUser("u1");
		await expect(
			mine.update("p", { description: "d", body: "x".repeat(5000) }),
		).rejects.toThrow(InvalidMemory);
		await expect(mine.delete("nope")).rejects.toThrow(MemoryNotFound);
	});

	it("undoes an Agent's change once, and says why not otherwise", async () => {
		const tools = await toolsOf(run());
		const { change } = (
			await tools.memory_write.execute("t", {
				path: "p",
				description: "d",
				source: "stated",
				body: "one",
			})
		).details as ChangeResult;
		const mine = service.forUser("u1");
		expect(await mine.undo(change)).toBeUndefined();
		expect(await mine.list()).toEqual([]);
		expect(await mine.undo(change)).toBe("undone");
		expect(await mine.undo("0".repeat(40))).toBe("not_found");

		const { change: again } = (
			await tools.memory_write.execute("t", {
				path: "p",
				description: "d",
				source: "stated",
				body: "two",
			})
		).details as ChangeResult;
		await mine.update("p", { description: "d", body: "three" });
		expect(await mine.undo(again)).toBe("changed");
	});
});
