import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMemoryService } from "@orqestra/memory-service/app";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";

// Needs a migrated Postgres at TEST_DATABASE_URL; touches only its own Users' rows, since other tests may share it
const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;
const { db } = await import("@orqestra/db");
const { conversation, memory } = await import("@orqestra/db/schema");
const { inArray } = await import("drizzle-orm");
const { memoryService } = await import("./index.ts");
const { importMemories } = await import("./import.ts");

const users = ["import-test-u1", "import-test-u2"];
const secret = "import-test-secret";
let dir: string;
let options: Parameters<typeof importMemories>[0];
let service: ReturnType<typeof memoryService>;

const clean = async () => {
	await db.delete(memory).where(inArray(memory.userId, users));
	await db.delete(conversation).where(inArray(conversation.userId, users));
};

beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), "memory-import-"));
	const app = createMemoryService({ dataDir: dir, secret });
	options = {
		url: "http://memory.test",
		secret,
		fetch: (request) => app.handle(request),
	};
	service = memoryService(options);
	if (url) await clean();
});
afterEach(() => rm(dir, { recursive: true, force: true }));
afterAll(async () => {
	if (url) await clean();
	await db.$client.end();
});

const rev = (userId: string) =>
	service
		.forRun({ userId, conversationId: "rev", readOnly: true })
		.index()
		.then((view) => view.rev);
const mine = (results: Awaited<ReturnType<typeof importMemories>>) =>
	results.filter((r) => users.includes(r.userId));

describe.skipIf(!url)("Importing the old memory table (Postgres)", () => {
	it("copies each User's Memories with their Conversation, and a second run changes nothing", async () => {
		const [c] = await db
			.insert(conversation)
			.values({ userId: users[0] })
			.returning({ id: conversation.id });
		await db.insert(memory).values([
			{
				userId: users[0],
				path: "prefs/language",
				description: "Reply language",
				body: "Chinese",
				conversationId: c.id,
				updatedAt: new Date("2026-01-02"),
			},
			{
				userId: users[0],
				path: "release",
				description: "Release day",
				body: "We release on Fridays.\n",
				updatedAt: new Date("2026-01-01"),
			},
			{
				userId: users[1],
				path: "team/lead",
				description: "Team lead",
				body: "Ana",
			},
		]);

		expect(mine(await importMemories(options))).toEqual([
			{ userId: users[0], imported: 2, skipped: 0, differing: [], refused: [] },
			{ userId: users[1], imported: 1, skipped: 0, differing: [], refused: [] },
		]);
		const first = await service.forUser(users[0]).list();
		expect(
			first.map(({ path, description, body, source, conversationId }) => ({
				path,
				description,
				body,
				source,
				conversationId,
			})),
		).toEqual([
			{
				path: "prefs/language",
				description: "Reply language",
				body: "Chinese",
				source: "stated",
				conversationId: c.id,
			},
			{
				path: "release",
				description: "Release day",
				body: "We release on Fridays.\n",
				source: "stated",
				conversationId: undefined,
			},
		]);
		expect(
			(await service.forUser(users[1]).list()).map((m) => [
				m.path,
				m.description,
				m.body,
			]),
		).toEqual([["team/lead", "Team lead", "Ana"]]);

		const revs = await Promise.all(users.map(rev));
		expect(mine(await importMemories(options))).toEqual([
			{ userId: users[0], imported: 0, skipped: 2, differing: [], refused: [] },
			{ userId: users[1], imported: 0, skipped: 1, differing: [], refused: [] },
		]);
		expect(await Promise.all(users.map(rev))).toEqual(revs);
	});

	it("keeps a Memory the service has with other content, the newer, and lists it; reports one it refuses", async () => {
		await db.insert(memory).values([
			{ userId: users[0], path: "a", description: "A", body: "old" },
			{ userId: users[0], path: "b", description: "B", body: "b" },
			{ userId: users[0], path: "bad.md", description: "B", body: "b" },
		]);
		await service
			.forUser(users[0])
			.update("a", { description: "A", body: "newer" });

		const [result] = mine(await importMemories(options));
		expect(result).toMatchObject({ imported: 1, skipped: 0, differing: ["a"] });
		expect(result.refused.map((r) => r.path)).toEqual(["bad.md"]);
		expect(
			(await service.forUser(users[0]).list()).map((m) => [m.path, m.body]),
		).toEqual([
			["a", "newer"],
			["b", "b"],
		]);
	});
});
