// Paces every external Tool call per Provider and retries the ones that may pass, so a Provider's plan is never burst past.

/** A Provider's refusal, saying whether the same call may be sent again. */
export class ProviderError extends Error {
	readonly retryable: boolean;

	constructor(
		message: string,
		options: { retryable?: boolean; cause?: unknown } = {},
	) {
		super(message, { cause: options.cause });
		this.name = "ProviderError";
		this.retryable = options.retryable ?? false;
	}
}

/** How many calls a Provider serves at once, how fast it may be asked, how many may start at once, how long a wait may hold a call, and how a failed call is retried. */
export type ProviderPolicy = {
	concurrency: number;
	/** The most calls to make per minute; a call that would wait longer than `waitMs` fails instead. */
	requestsPerMinute?: number;
	/** The most calls that may start at once before settling to `requestsPerMinute`; 1 by default. */
	burst?: number;
	/** The longest a call waits for its turn; a longer wait fails the call instead. */
	waitMs: number;
	retry: { attempts: number; baseDelayMs: number; maxDelayMs: number };
};

/** The policy of the Provider a Tool reaches: Search Providers are the strictest. */
export function toolPolicy(key: string): ProviderPolicy {
	return {
		concurrency: key.startsWith("provider:") ? 2 : 4,
		waitMs: 60_000,
		retry: { attempts: 3, baseDelayMs: 1_000, maxDelayMs: 30_000 },
	};
}

/** The key a Search Provider's (or the Document Parser's) calls share. */
export const providerKey = (provider: string) => `provider:${provider}`;
/** The key an MCP Server's calls share. */
export const mcpServerKey = (serverId: string) => `mcp:${serverId}`;

/** Where each Provider's calls wait for their turn, so every process can pace to the same plan. */
export interface Pacer {
	/** The milliseconds to wait before the call may start, or a retryable `ProviderError` when that would exceed `waitMs`. */
	take(
		key: string,
		requestsPerMinute: number,
		burst: number,
		waitMs: number,
	): Promise<number>;
}

type Bucket = {
	/** Tokens left in the bucket; undefined until the first call fills it. */
	tokens?: number;
	/** When the bucket last refilled, so its tokens are caught up to now. */
	updatedAt: number;
};

/** A token bucket per Provider in this process: `burst` tokens refilled at `requestsPerMinute`. */
export class MemoryPacer implements Pacer {
	private readonly buckets = new Map<string, Bucket>();

	constructor(private readonly now: () => number = Date.now) {}

	async take(
		key: string,
		requestsPerMinute: number,
		burst: number,
		waitMs: number,
	): Promise<number> {
		const rate = requestsPerMinute / 60_000;
		let bucket = this.buckets.get(key);
		if (!bucket) {
			bucket = { updatedAt: 0 };
			this.buckets.set(key, bucket);
		}
		const now = this.now();
		// first use: the bucket starts full, so a short burst goes through before the pace settles
		if (bucket.tokens === undefined) {
			bucket.tokens = burst;
			bucket.updatedAt = now;
		} else {
			bucket.tokens = Math.min(
				burst,
				bucket.tokens + (now - bucket.updatedAt) * rate,
			);
			bucket.updatedAt = now;
		}
		if (bucket.tokens < 1) {
			const wait = (1 - bucket.tokens) / rate;
			if (wait > waitMs)
				throw new ProviderError(
					`The Provider is busy; try again in ${Math.ceil(wait / 1000)}s.`,
					{ retryable: true },
				);
			bucket.tokens = 0;
			bucket.updatedAt = now + wait;
			return wait;
		}
		bucket.tokens -= 1;
		return 0;
	}
}

type KeyState = {
	active: number;
	waiting: Array<() => void>;
};

/**
 * Runs each Provider's Tool calls `concurrency` at a time, in call order, pacing them through `pacer` to `requestsPerMinute`
 * and `burst` when it is set, and retries an idempotent call that failed retryably with exponential backoff and jitter. A
 * call that would wait longer than `waitMs` fails with the remaining wait.
 */
export class ToolGovernor {
	private readonly states = new Map<string, KeyState>();
	private readonly policyOf: (key: string) => ProviderPolicy;
	private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
	private readonly pacer: Pacer;
	private readonly random: () => number;

	constructor(
		options: {
			policy?: (key: string) => ProviderPolicy;
			sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
			pacer?: Pacer;
			random?: () => number;
		} = {},
	) {
		this.policyOf = options.policy ?? toolPolicy;
		this.sleep = options.sleep ?? abortableSleep;
		this.pacer = options.pacer ?? new MemoryPacer();
		this.random = options.random ?? Math.random;
	}

	async run<T>(
		key: string,
		options: {
			idempotent: boolean;
			requestsPerMinute?: number;
			burst?: number;
		},
		call: () => Promise<T>,
		signal?: AbortSignal,
	): Promise<T> {
		const policy = this.policyOf(key);
		const state = this.state(key);
		const requestsPerMinute =
			options.requestsPerMinute ?? policy.requestsPerMinute;
		const burst = Math.max(1, options.burst ?? policy.burst ?? 1);
		signal?.throwIfAborted();
		await this.acquire(state, policy.concurrency, signal);
		try {
			for (let attempt = 1; ; attempt++) {
				if (requestsPerMinute !== undefined) {
					const wait = await this.pacer.take(
						key,
						requestsPerMinute,
						burst,
						policy.waitMs,
					);
					if (wait > 0) await this.sleep(wait, signal);
				}
				try {
					return await call();
				} catch (error) {
					if (!(error instanceof ProviderError)) throw error;
					if (
						!options.idempotent ||
						!error.retryable ||
						attempt >= policy.retry.attempts
					)
						throw error;
					const delay = Math.min(
						policy.retry.maxDelayMs,
						policy.retry.baseDelayMs * 2 ** (attempt - 1),
					);
					// jitter, so calls that failed together do not come back together
					await this.sleep(delay * (0.5 + this.random() / 2), signal);
				}
			}
		} finally {
			// hand the slot straight to the next one, so no newcomer can slip in between
			const next = state.waiting.shift();
			if (next) next();
			else state.active--;
		}
	}

	private state(key: string) {
		const state = this.states.get(key) ?? {
			active: 0,
			waiting: [],
		};
		this.states.set(key, state);
		return state;
	}

	/** Waits for a slot, bounded by `concurrency`, in call order. */
	private acquire(state: KeyState, concurrency: number, signal?: AbortSignal) {
		signal?.throwIfAborted();
		if (state.active < concurrency) {
			state.active++;
			return Promise.resolve();
		}
		return new Promise<void>((resolve, reject) => {
			const start = () => {
				signal?.removeEventListener("abort", stop);
				resolve();
			};
			const stop = () => {
				state.waiting.splice(state.waiting.indexOf(start), 1);
				reject(signal?.reason);
			};
			state.waiting.push(start);
			signal?.addEventListener("abort", stop, { once: true });
		});
	}
}

/** `setTimeout` as a Promise, rejecting as its `signal` aborts. */
function abortableSleep(ms: number, signal?: AbortSignal) {
	return new Promise<void>((resolve, reject) => {
		signal?.throwIfAborted();
		const timer = setTimeout(() => {
			signal?.removeEventListener("abort", stop);
			resolve();
		}, ms);
		const stop = () => {
			clearTimeout(timer);
			reject(signal?.reason);
		};
		signal?.addEventListener("abort", stop, { once: true });
	});
}
