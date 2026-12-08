import { afterAll, beforeEach, describe, expect, it } from "vitest";

// Needs a migrated, throwaway Postgres: TEST_DATABASE_URL is wiped before every test
const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;
const { db } = await import("@orqestra/db");
const { sql } = await import("drizzle-orm");
const { memoryOn, setOn } = await import("./index.ts");

afterAll(() => db.$client.end());

describe.skipIf(!url)("The memory master switch (Postgres)", () => {
	beforeEach(() => db.execute(sql`truncate memory_setting`));

	it("keeps memory on until the User turns it off, per User", async () => {
		expect(await memoryOn("u1")).toBe(true);
		await setOn("u1", false);
		expect(await memoryOn("u1")).toBe(false);
		expect(await memoryOn("u2")).toBe(true);
		await setOn("u1", true);
		expect(await memoryOn("u1")).toBe(true);
	});
});
