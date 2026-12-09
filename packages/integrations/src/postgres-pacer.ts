import type { Db, Tx } from "@orqestra/db";
import { providerRateLimit } from "@orqestra/db/schema";
import { eq, sql } from "drizzle-orm";
import { type Pacer, ProviderError } from "./governor.ts";

/**
 * A Provider's token bucket in Postgres, shared by every worker process so they pace to the same plan. A `take` is one
 * short transaction: the row is locked, refilled from the time since its last take, and moved on.
 */
export class PostgresPacer implements Pacer {
	/** Whether the database has already failed this process; logged once, not per call. */
	private reported = false;

	constructor(private readonly db: Db) {}

	async take(
		key: string,
		requestsPerMinute: number,
		burst: number,
		waitMs: number,
	): Promise<number> {
		const rate = requestsPerMinute / 60_000;
		try {
			return await this.db.transaction(async (tx) => {
				await tx.execute(
					sql`insert into provider_rate_limit (provider, tokens, updated_at) values (${key}, ${burst}, now()) on conflict (provider) do nothing`,
				);
				const { rows } = await tx.execute<{
					tokens: number;
					elapsed: string;
				}>(
					sql`select tokens, extract(epoch from (now() - updated_at)) as elapsed from provider_rate_limit where provider = ${key} for update`,
				);
				const [row] = rows;
				// `elapsed` is numeric, which node-postgres reads as a string
				const refilled = Math.min(
					burst,
					Number(row.tokens) + Number(row.elapsed) * rate,
				);
				if (refilled >= 1) {
					await tx.execute(
						sql`update provider_rate_limit set tokens = ${refilled - 1}, updated_at = now() where provider = ${key}`,
					);
					return 0;
				}
				const wait = (1 - refilled) / rate;
				// rolls the transaction back, leaving the row as it was
				if (wait > waitMs)
					throw new ProviderError(
						`The Provider is busy; try again in ${Math.ceil(wait / 1000)}s.`,
						{ retryable: true },
					);
				await tx.execute(
					sql`update provider_rate_limit set tokens = 0, updated_at = now() + (${wait} || ' milliseconds')::interval where provider = ${key}`,
				);
				return wait;
			});
		} catch (error) {
			if (error instanceof ProviderError) throw error;
			// fail open: a rate limiter that takes every Tool down is worse than an unpaced call, whose 429 still retries
			if (!this.reported) {
				this.reported = true;
				console.error(
					`provider rate limit unavailable for ${key}; calls run unpaced`,
					error,
				);
			}
			return 0;
		}
	}
}

/** Deletes a Provider's bucket once the Provider no longer exists, in the transaction that deletes it. */
export const clearRateLimit = (tx: Tx, provider: string) =>
	tx.delete(providerRateLimit).where(eq(providerRateLimit.provider, provider));
