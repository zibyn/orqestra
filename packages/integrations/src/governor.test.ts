import { describe, expect, it } from "vitest";
import {
	ProviderError,
	type ProviderPolicy,
	ToolGovernor,
} from "./governor.ts";

const policy = (overrides: Partial<ProviderPolicy> = {}): ProviderPolicy => ({
	concurrency: 1,
	waitMs: 60_000,
	retry: { attempts: 3, baseDelayMs: 1_000, maxDelayMs: 30_000 },
	...overrides,
});

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function deferred() {
	let resolve!: () => void;
	const promise = new Promise<void>((r) => {
		resolve = r;
	});
	return { promise, resolve };
}

describe("ToolGovernor", () => {
	it("runs at most `concurrency` calls at once, handing a freed slot to the next", async () => {
		const governor = new ToolGovernor({ policy: () => policy() });
		const release = deferred();
		const started: string[] = [];
		const first = governor.run("k", true, async () => {
			started.push("first");
			await release.promise;
			return "first";
		});
		const second = governor.run("k", true, async () => {
			started.push("second");
			return "second";
		});
		await tick();
		expect(started).toEqual(["first"]);
		release.resolve();
		await expect(first).resolves.toBe("first");
		await expect(second).resolves.toBe("second");
		expect(started).toEqual(["first", "second"]);
	});

	it("retries a retryable ProviderError up to `attempts`, backing off with jitter", async () => {
		const delays: number[] = [];
		let calls = 0;
		const governor = new ToolGovernor({
			policy: () => policy(),
			sleep: async (ms) => {
				delays.push(ms);
			},
			random: () => 0,
		});
		const result = await governor.run("k", true, async () => {
			calls++;
			if (calls < 3) throw new ProviderError("busy", { retryable: true });
			return "done";
		});
		expect(result).toBe("done");
		expect(calls).toBe(3);
		// 0.5 jitter: 1000 * 0.5, then 2000 * 0.5
		expect(delays).toEqual([500, 1_000]);
	});

	it("does not retry a call that is not idempotent", async () => {
		let calls = 0;
		const governor = new ToolGovernor({
			policy: () => policy(),
			sleep: async () => {},
		});
		await expect(
			governor.run("k", false, async () => {
				calls++;
				throw new ProviderError("busy", { retryable: true });
			}),
		).rejects.toThrow("busy");
		expect(calls).toBe(1);
	});

	it("does not retry an error that is not retryable", async () => {
		let calls = 0;
		const governor = new ToolGovernor({
			policy: () => policy(),
			sleep: async () => {},
		});
		await expect(
			governor.run("k", true, async () => {
				calls++;
				throw new ProviderError("bad key", { retryable: false });
			}),
		).rejects.toThrow("bad key");
		expect(calls).toBe(1);
	});

	it("shares a 429's cooldown with every call to that Provider", async () => {
		let now = 0;
		const sleeps: number[] = [];
		const governor = new ToolGovernor({
			policy: () => policy(),
			sleep: async (ms) => {
				sleeps.push(ms);
				now += ms;
			},
			now: () => now,
		});
		await expect(
			governor.run("k", false, async () => {
				throw new ProviderError("rate limited", {
					retryable: true,
					retryAfterSeconds: 2,
				});
			}),
		).rejects.toThrow("rate limited");
		await expect(governor.run("k", true, async () => "ok")).resolves.toBe("ok");
		expect(sleeps).toEqual([2_000]);
	});

	it("rejects a call waiting for a slot when the Run stops", async () => {
		const governor = new ToolGovernor({ policy: () => policy() });
		const release = deferred();
		const first = governor.run("k", true, () => release.promise);
		const stop = new AbortController();
		const second = governor.run("k", true, async () => "second", stop.signal);
		stop.abort(new Error("stopped"));
		await expect(second).rejects.toThrow("stopped");
		release.resolve();
		await first;
	});
});
