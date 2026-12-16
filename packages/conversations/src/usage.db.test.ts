import { afterAll, beforeEach, describe, expect, it } from "vitest";

// Needs a migrated, throwaway Postgres: TEST_DATABASE_URL is wiped before every test
const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;
const { db } = await import("@orqestra/db");
const schema = await import("@orqestra/db/schema");
const { sql } = await import("drizzle-orm");
const { summarizeUsage } = await import("./index.ts");

const p1 = "11111111-1111-4111-8111-111111111111";
const p2 = "22222222-2222-4222-8222-222222222222";
const january = {
	from: new Date("2026-01-01T00:00:00Z"),
	to: new Date("2026-02-01T00:00:00Z"),
};

/** A Usage row: one request, ten input and twenty output tokens, at a cost. */
const used = (
	userId: string,
	workspace: string | null,
	cost: number,
	at = "2026-01-05T00:00:00Z",
) =>
	db.insert(schema.usage).values({
		userId,
		workspaceId: workspace,
		agentId: null,
		agentName: null,
		provider: "faux",
		modelId: "faux-1",
		conversationId: "33333333-3333-4333-8333-333333333333",
		purpose: "step",
		inputTokens: 10,
		outputTokens: 20,
		cacheReadTokens: 1,
		cacheWriteTokens: 2,
		cost,
		createdAt: new Date(at),
	});

const rows = (workspace?: string, user?: string) =>
	summarizeUsage({ ...january, group: "user", workspace, user });

describe.skipIf(!url)("summarizeUsage", () => {
	beforeEach(async () => {
		await db.execute(sql`truncate usage cascade`);
		await used("ada", null, 1);
		await used("ada", p1, 2);
		await used("ada", p2, 16);
		await used("bob", null, 1);
		await used("bob", p1, 4);
		await used("bob", p2, 8);
		// outside the range, and in the same Workspace
		await used("ada", p1, 99, "2026-02-01T00:00:00Z");
	});
	afterAll(() => db.execute(sql`truncate usage cascade`));

	it("returns only the Workspace's Usage, attributed to the User who ran it", async () => {
		expect(await rows(p1)).toEqual([
			{
				key: "bob",
				name: "bob",
				requests: 1,
				inputTokens: 10,
				outputTokens: 20,
				cacheReadTokens: 1,
				cacheWriteTokens: 2,
				cost: 4,
			},
			{
				key: "ada",
				name: "ada",
				requests: 1,
				inputTokens: 10,
				outputTokens: 20,
				cacheReadTokens: 1,
				cacheWriteTokens: 2,
				cost: 2,
			},
		]);
		expect(await rows(p2)).toMatchObject([
			{ key: "ada", cost: 16 },
			{ key: "bob", cost: 8 },
		]);
	});

	it("leaves the personal and Admin queries as they were", async () => {
		expect(await rows()).toMatchObject([
			{ key: "ada", requests: 3, cost: 19 },
			{ key: "bob", requests: 3, cost: 13 },
		]);
		expect(await rows(undefined, "ada")).toMatchObject([
			{ key: "ada", requests: 3, cost: 19 },
		]);
		// a Workspace filter and a User filter combine
		expect(await rows(p1, "ada")).toMatchObject([{ key: "ada", cost: 2 }]);
	});
});
