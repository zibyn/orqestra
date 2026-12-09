import { describe, expect, it } from "vitest";
import {
	MemoryPacer,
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
		const first = governor.run("k", { idempotent: true }, async () => {
			started.push("first");
			await release.promise;
			return "first";
		});
		const second = governor.run("k", { idempotent: true }, async () => {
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

	it("spaces calls to `requestsPerMinute`", async () => {
		let now = 0;
		const sleeps: number[] = [];
		const governor = new ToolGovernor({
			policy: () => policy(),
			pacer: new MemoryPacer(() => now),
			sleep: async (ms) => {
				sleeps.push(ms);
				now += ms;
			},
		});
		await governor.run(
			"k",
			{ idempotent: true, requestsPerMinute: 60 },
			async () => "first",
		);
		await governor.run(
			"k",
			{ idempotent: true, requestsPerMinute: 60 },
			async () => "second",
		);
		// 60 per minute: the second call waits out the first's interval
		expect(sleeps).toEqual([1_000]);
	});

	it("lets a burst through at once, then settles to `requestsPerMinute`", async () => {
		let now = 0;
		const sleeps: number[] = [];
		const governor = new ToolGovernor({
			policy: () => policy(),
			pacer: new MemoryPacer(() => now),
			sleep: async (ms) => {
				sleeps.push(ms);
				now += ms;
			},
		});
		const call = () =>
			governor.run(
				"k",
				{ idempotent: true, requestsPerMinute: 60, burst: 3 },
				async () => "ok",
			);
		await call();
		await call();
		await call();
		// the burst is spent: the fourth call waits out one interval
		expect(sleeps).toEqual([]);
		await call();
		expect(sleeps).toEqual([1_000]);
	});

	it("fails a call whose turn would wait past `waitMs`, as retryable", async () => {
		let now = 0;
		const governor = new ToolGovernor({
			policy: () => policy({ waitMs: 1_000 }),
			pacer: new MemoryPacer(() => now),
			sleep: async (ms) => {
				now += ms;
			},
		});
		await governor.run(
			"k",
			{ idempotent: true, requestsPerMinute: 1 },
			async () => "first",
		);
		await expect(
			governor.run(
				"k",
				{ idempotent: true, requestsPerMinute: 1 },
				async () => "second",
			),
		).rejects.toMatchObject({
			name: "ProviderError",
			message: expect.stringMatching(/busy/),
			retryable: true,
		});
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
		const result = await governor.run("k", { idempotent: true }, async () => {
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
			governor.run("k", { idempotent: false }, async () => {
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
			governor.run("k", { idempotent: true }, async () => {
				calls++;
				throw new ProviderError("bad key", { retryable: false });
			}),
		).rejects.toThrow("bad key");
		expect(calls).toBe(1);
	});

	it("rejects a call waiting for a slot when the Run stops", async () => {
		const governor = new ToolGovernor({ policy: () => policy() });
		const release = deferred();
		const first = governor.run(
			"k",
			{ idempotent: true },
			() => release.promise,
		);
		const stop = new AbortController();
		const second = governor.run(
			"k",
			{ idempotent: true },
			async () => "second",
			stop.signal,
		);
		stop.abort(new Error("stopped"));
		await expect(second).rejects.toThrow("stopped");
		release.resolve();
		await first;
	});
});
