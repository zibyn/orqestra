// Paces every external Tool call per Provider and retries the ones that may pass, so a rate-limited Provider is not hammered.

/** A Provider's refusal, saying whether the same call may be sent again and how long to wait first. */
export class ProviderError extends Error {
	readonly retryable: boolean;
	readonly retryAfterSeconds?: number;

	constructor(
		message: string,
		options: {
			retryable?: boolean;
			retryAfterSeconds?: number;
			cause?: unknown;
		} = {},
	) {
		super(message, { cause: options.cause });
		this.name = "ProviderError";
		this.retryable = options.retryable ?? false;
		this.retryAfterSeconds = options.retryAfterSeconds;
	}
}

/** How many calls a Provider serves at once, how long a cooldown may hold a call, and how a failed call is retried. */
export type ProviderPolicy = {
	concurrency: number;
	/** The longest cooldown a call waits out; a longer one fails the call instead. */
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

type KeyState = {
	active: number;
	waiting: Array<() => void>;
	blockedUntil: number;
};

/**
 * Runs each Provider's Tool calls `concurrency` at a time, in call order, and retries an idempotent call that failed
 * retryably, after the cooldown the Provider asked for (shared by every call to that Provider) or with exponential
 * backoff and jitter. A call waits out a cooldown only up to `waitMs`, then fails with the remaining wait.
 */
export class ToolGovernor {
	private readonly states = new Map<string, KeyState>();
	private readonly policyOf: (key: string) => ProviderPolicy;
	private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
	private readonly now: () => number;
	private readonly random: () => number;

	constructor(
		options: {
			policy?: (key: string) => ProviderPolicy;
			sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
			now?: () => number;
			random?: () => number;
		} = {},
	) {
		this.policyOf = options.policy ?? toolPolicy;
		this.sleep = options.sleep ?? abortableSleep;
		this.now = options.now ?? Date.now;
		this.random = options.random ?? Math.random;
	}

	async run<T>(
		key: string,
		idempotent: boolean,
		call: () => Promise<T>,
		signal?: AbortSignal,
	): Promise<T> {
		const policy = this.policyOf(key);
		const state = this.state(key);
		signal?.throwIfAborted();
		await this.acquire(state, policy.concurrency, signal);
		try {
			for (let attempt = 1; ; attempt++) {
				await this.cool(state, policy, signal);
				try {
					return await call();
				} catch (error) {
					if (!(error instanceof ProviderError)) throw error;
					// the Provider's cooldown holds every call to it, not just this one
					if (error.retryAfterSeconds !== undefined)
						state.blockedUntil = Math.max(
							state.blockedUntil,
							this.now() + error.retryAfterSeconds * 1000,
						);
					if (
						!idempotent ||
						!error.retryable ||
						attempt >= policy.retry.attempts
					)
						throw error;
					const delay =
						error.retryAfterSeconds !== undefined
							? error.retryAfterSeconds * 1000
							: Math.min(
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
			blockedUntil: 0,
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

	/** Waits out the Provider's cooldown, or fails the call when it would wait longer than its policy allows. */
	private async cool(
		state: KeyState,
		policy: ProviderPolicy,
		signal?: AbortSignal,
	) {
		for (;;) {
			const remaining = state.blockedUntil - this.now();
			if (remaining <= 0) return;
			if (remaining > policy.waitMs)
				throw new ProviderError(
					`The Provider is cooling down for another ${Math.ceil(remaining / 1000)}s.`,
					{ retryable: true, retryAfterSeconds: Math.ceil(remaining / 1000) },
				);
			await this.sleep(remaining, signal);
		}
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
