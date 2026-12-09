import { beforeEach, describe, expect, it } from "vitest";
import { ProviderError } from "./governor.ts";

// A shared token bucket in a migrated, throwaway Postgres: TEST_DATABASE_URL is wiped before every test
const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;
const { db } = await import("@orqestra/db");
const { sql } = await import("drizzle-orm");
const { PostgresPacer } = await import("./postgres-pacer.ts");

const reset = () => db.execute(sql`truncate provider_rate_limit`);

describe.skipIf(!url)("PostgresPacer", () => {
	beforeEach(reset);

	it("shares one Provider's bucket between processes", async () => {
		const workerA = new PostgresPacer(db);
		const workerB = new PostgresPacer(db);

		expect(await workerA.take("provider:tavily", 60, 1, 60_000)).toBe(0);
		// the other worker sees the token gone: one interval at 60 a minute
		const wait = await workerB.take("provider:tavily", 60, 1, 60_000);
		expect(wait).toBeGreaterThan(800);
		expect(wait).toBeLessThanOrEqual(1_000);

		// the token the waiting call reserved is spent at its start, so the next call waits one more interval
		await new Promise((resolve) => setTimeout(resolve, wait));
		const next = await workerA.take("provider:tavily", 60, 1, 60_000);
		expect(next).toBeGreaterThan(800);
		expect(next).toBeLessThanOrEqual(1_000);
	});

	it("lets a burst through, then settles to `requestsPerMinute`", async () => {
		const workerA = new PostgresPacer(db);
		const workerB = new PostgresPacer(db);
		const take = () => workerA.take("provider:tavily", 60, 3, 60_000);

		expect(await take()).toBe(0);
		expect(await workerB.take("provider:tavily", 60, 3, 60_000)).toBe(0);
		expect(await take()).toBe(0);
		// the burst is spent: the fourth call waits out one interval
		const wait = await workerB.take("provider:tavily", 60, 3, 60_000);
		expect(wait).toBeGreaterThan(800);
		expect(wait).toBeLessThanOrEqual(1_000);
	});

	it("fails a call whose turn would wait past `waitMs`, as retryable", async () => {
		const pacer = new PostgresPacer(db);
		await pacer.take("provider:tavily", 1, 1, 60_000);

		await expect(
			pacer.take("provider:tavily", 1, 1, 1_000),
		).rejects.toMatchObject({
			name: "ProviderError",
			message: expect.stringMatching(/busy/),
			retryable: true,
		});
		await expect(
			pacer.take("provider:tavily", 1, 1, 1_000),
		).rejects.toBeInstanceOf(ProviderError);
	});
});
