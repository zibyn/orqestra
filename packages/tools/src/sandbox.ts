// Using a Sandbox through the orrery client: getting one ready, and running a command to its end.
import { posix } from "node:path";
import type {
	Exec,
	ExecRequest,
	Frame,
	SandboxClient,
} from "@orqestra/integrations";
import {
	frameBytes,
	frameEnd,
	OrreryError,
} from "@orqestra/integrations/orrery";
import { tar } from "./tar.ts";

/** The configured Sandbox Provider: orrery's address and API Token, and what each Sandbox is created with. */
export interface SandboxProvider {
	url: string;
	token: string;
	/** A Template name or TemplateVersion id; undefined uses orrery's default Platform Template. */
	template?: string;
	/** A separate Template for personal Skill script runs; undefined means scripts cannot run. */
	scriptTemplate?: string;
	cpu: number;
	/** Bytes. */
	memory: number;
}

/**
 * Where a Sandbox's id is kept. Under a lock: answers the stored id, unless there is none or it is `replacing`;
 * then calls `create`, stores what it answers and answers that.
 */
export type ClaimSandbox = (
	replacing: string | null,
	create: () => Promise<string>,
) => Promise<string>;

/** How long a Sandbox may take to become ready, queueing included, before using it fails. */
export const SANDBOX_READY_MS = 5 * 60_000;

/**
 * Gets the Sandbox kept by `claim` ready: creates it the first time (a temporary Workspace, egress open),
 * starts it if Idle Stop stopped it, and creates a new one if it is gone (failed or deleted, its files lost).
 * `woke` says it was just created or started, so files written at start (the Skills) must be written again.
 * Throws an OrreryError, a network error, or an Error saying why it never became ready.
 */
export async function readySandbox(
	client: SandboxClient,
	provider: SandboxProvider,
	claim: ClaimSandbox,
	{
		signal,
		timeoutMs = SANDBOX_READY_MS,
	}: { signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<{ id: string; woke: boolean }> {
	const deadline = Date.now() + timeoutMs;
	let fresh = "";
	const create = async () => {
		const { id } = await client.createSandbox(
			{
				cpu: provider.cpu,
				memory: provider.memory,
				...(provider.template && { template: provider.template }),
			},
			{ signal },
		);
		fresh = id;
		return id;
	};
	let id = await claim(null, create);
	let woke = id === fresh;
	for (;;) {
		const sandbox = await client.getSandbox(id, { signal }).catch((error) => {
			if (error instanceof OrreryError && error.code === "not_found")
				return null;
			throw error;
		});
		let state = sandbox?.state;
		while (
			state === "pending" ||
			state === "provisioning" ||
			state === "stopping" ||
			state === "stopped"
		) {
			if (Date.now() > deadline)
				throw new Error(
					`The Sandbox is still ${state} after ${timeoutMs / 1000} s`,
				);
			if (state === "stopped") {
				await client.startSandbox(id, { signal });
				woke = true;
			}
			const s = await client.getSandbox(id, {
				waitFor: state === "stopping" ? "stopped" : "ready",
				signal,
			});
			state = s.state;
			if (s.state === "failed" && id === fresh)
				throw new Error(`The Sandbox failed to start: ${s.cause}`);
		}
		if (state === "ready") return { id, woke };
		// failed, deleting, deleted or not found: it is gone
		if (id === fresh)
			throw new Error(
				`The new Sandbox is ${state ?? "gone"}: ${sandbox?.cause ?? ""}`,
			);
		const gone = id;
		id = await claim(id, create);
		woke = true;
		// a failed one holds its Workspace until deleted; if this fails, it is left for good
		if (state === "failed")
			await client.deleteSandbox(gone, { signal }).catch(() => {});
	}
}

const WORKSPACE = "/workspace/";

/**
 * A path given absolute or relative to /workspace, as the orrery Files API takes it (relative to /workspace);
 * undefined when it is /workspace itself or reaches outside it.
 */
export function workspacePath(path: string) {
	if (!path || path.includes("\0")) return undefined;
	const full = posix.normalize(
		posix.isAbsolute(path) ? path : WORKSPACE + path,
	);
	return full.startsWith(WORKSPACE) && full.length > WORKSPACE.length
		? full.slice(WORKSPACE.length)
		: undefined;
}

/** A finished command: `exit` is its code, null when it did not exit (`cause` says why: timed_out, oom_killed, canceled…). */
export interface CommandResult {
	stdout: string;
	stderr: string;
	exit: number | null;
	cause: string;
	/** orrery or this client dropped output past their limits. */
	truncated: boolean;
}

/** Output kept per stream; the rest is dropped (and `truncated` set), so a chatty command cannot fill memory. */
const MAX_STREAM_BYTES = 1024 * 1024;

/**
 * Runs `command` with bash in the ready Sandbox and waits for it to finish, polling its output as orrery's SDKs do.
 * Aborting `signal` cancels it. Past `timeout` seconds orrery ends it as `timed_out`; one orrery has not ended `graceMs`
 * later, such as in a Sandbox that hangs, is cancelled here and ends so too, with the output it gave.
 */
export async function runCommand(
	client: SandboxClient,
	sandbox: string,
	command: string,
	{
		signal,
		pollMs = 100,
		graceMs = 30_000,
		env,
		secrets,
		timeout,
	}: { signal?: AbortSignal; pollMs?: number; graceMs?: number } & Pick<
		ExecRequest,
		"env" | "secrets" | "timeout"
	> = {},
): Promise<CommandResult> {
	const exec = await client.createExec(
		sandbox,
		{ argv: ["bash", "-lc", command], env, secrets, timeout },
		{ signal },
	);
	const deadline =
		timeout === undefined ? Infinity : Date.now() + timeout * 1000 + graceMs;
	const out = { stdout: [] as Buffer[], stderr: [] as Buffer[] };
	const size = { stdout: 0, stderr: 0 };
	let truncated = false;
	let after = 0;
	const keep = (frame: Frame) => {
		if (frame.stream === "truncated") {
			truncated = true;
			return;
		}
		const bytes = frameBytes(frame);
		const room = MAX_STREAM_BYTES - size[frame.stream];
		if (bytes.length > room) truncated = true;
		out[frame.stream].push(bytes.subarray(0, Math.max(room, 0)));
		size[frame.stream] += bytes.length;
	};
	try {
		for (;;) {
			const state = await client.getExec(exec.id, { signal });
			// read up to now; once finished, that is all of it
			for (;;) {
				const page = await client.execOutput(exec.id, after, { signal });
				if (!page.length) break;
				page.forEach(keep);
				after = frameEnd(page[page.length - 1]);
			}
			const ended = (exit: number | null, cause: string) => ({
				stdout: Buffer.concat(out.stdout).toString("utf8"),
				stderr: Buffer.concat(out.stderr).toString("utf8"),
				exit,
				cause,
				truncated: truncated || state.log_truncated,
			});
			if (state.state === "finished")
				return ended(
					state.result?.exit_code ?? null,
					state.result?.cause ?? "",
				);
			if (Date.now() >= deadline) {
				await client.cancelExec(exec.id).catch(() => {});
				return ended(null, "timed_out");
			}
			await new Promise((resolve) => setTimeout(resolve, pollMs));
		}
	} catch (error) {
		if (signal?.aborted) await client.cancelExec(exec.id).catch(() => {});
		throw error;
	}
}

/** Label on every temporary personal Skill script Sandbox, so one left by an interrupted Run can be found and deleted. */
export const SCRIPT_SANDBOX_KIND_KEY = "orqestra.kind";
export const SCRIPT_SANDBOX_KIND_VALUE = "personal-skill-script";
export const SCRIPT_SANDBOX_EXPIRES_KEY = "orqestra.expires";

/** How long a personal Skill script may run by default. */
export const SCRIPT_TIMEOUT_SECONDS = 30;
/** How long deleting a temporary script Sandbox may take; it never depends on the Run's signal. */
export const SCRIPT_CLEANUP_TIMEOUT_MS = 10_000;
/** The most output an Agent sees from a script's stdout or stderr. */
export const MAX_SCRIPT_OUTPUT_CHARS = 20_000;
/** Output kept from each stream while polling, before clipping to characters. */
const MAX_SCRIPT_OUTPUT_BYTES = 64 * 1024;
/** How long a temporary script Sandbox may exist before its label marks it reclaimable. */
const SCRIPT_SANDBOX_TTL_MS = 10 * 60_000;
/** How long a fresh script Sandbox may take to become ready. */
const SCRIPT_READY_TIMEOUT_MS = SANDBOX_READY_MS;

export type IsolatedScriptStatus =
	| "ok"
	| "failed"
	| "timed_out"
	| "stopped"
	| "start_failed"
	| "cleanup_failed";

export interface IsolatedScriptResult {
	status: IsolatedScriptStatus;
	exitCode: number | null;
	cause: string;
	stdout: string;
	stderr: string;
	truncated: boolean;
	/** Stable reason code for a start/run failure, never Provider details or credentials. */
	reason?: string;
	cleanup: { sandboxId?: string; deleted: boolean };
}

export interface IsolatedScriptRequest {
	/** The Skill version's package files, relative to its root. */
	files: { path: string; content: Uint8Array }[];
	/** The script's package-relative path; must be under scripts/. */
	script: string;
	/** Text passed to the script on stdin, when the caller chose any. */
	input?: string;
	signal?: AbortSignal;
}

const scriptInterpreter = (script: string) => {
	if (script.endsWith(".py")) return "python3";
	if (script.endsWith(".sh")) return "bash";
	if (/\.(?:mjs|cjs|js)$/.test(script)) return "node";
	return undefined;
};

const safeArchivePath = (path: string) =>
	!!path &&
	!path.includes("\\") &&
	!path.includes("\0") &&
	!path.startsWith("/") &&
	path.split("/").every((part) => part !== "" && part !== "." && part !== "..");

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const aborted = (signal?: AbortSignal) =>
	signal?.aborted
		? Object.assign(new Error("Aborted"), { name: "AbortError" })
		: undefined;

/**
 * Runs one personal Skill script in a fresh temporary Sandbox of its own: the package files and the chosen input
 * only, egress none, no Secrets, env or conversation files. The Sandbox is always deleted with a signal of its own.
 */
export async function runIsolatedScript(
	client: SandboxClient,
	provider: Pick<SandboxProvider, "cpu" | "memory" | "scriptTemplate"> & {
		scriptTemplate: string;
	},
	request: IsolatedScriptRequest,
	options: {
		timeoutSeconds?: number;
		pollMs?: number;
		graceMs?: number;
		cleanupTimeoutMs?: number;
		maxOutputChars?: number;
		maxOutputBytes?: number;
		readyTimeoutMs?: number;
		now?: number;
	} = {},
): Promise<IsolatedScriptResult> {
	const timeoutSeconds = options.timeoutSeconds ?? SCRIPT_TIMEOUT_SECONDS;
	const pollMs = options.pollMs ?? 100;
	const graceMs = options.graceMs ?? 5_000;
	const cleanupTimeoutMs =
		options.cleanupTimeoutMs ?? SCRIPT_CLEANUP_TIMEOUT_MS;
	const maxOutputChars = options.maxOutputChars ?? MAX_SCRIPT_OUTPUT_CHARS;
	const maxOutputBytes = options.maxOutputBytes ?? MAX_SCRIPT_OUTPUT_BYTES;
	const readyTimeoutMs = options.readyTimeoutMs ?? SCRIPT_READY_TIMEOUT_MS;
	const now = options.now ?? Date.now();
	const signal = request.signal;
	let sandboxId: string | undefined;
	let status: IsolatedScriptStatus = "start_failed";
	let exitCode: number | null = null;
	let cause = "start_failed";
	let stdout = "";
	let stderr = "";
	let truncated = false;
	let reason: string | undefined;
	let deleted = true;

	const sandboxCleanup = async () => {
		if (!sandboxId) return true;
		try {
			await client.deleteSandbox(sandboxId, {
				signal: AbortSignal.timeout(cleanupTimeoutMs),
			});
			return true;
		} catch (error) {
			// already gone is cleaned up
			if (error instanceof OrreryError && error.status === 404) return true;
			console.error(`Deleting script Sandbox ${sandboxId} failed`, error);
			return false;
		}
	};

	const cancel = async (id: string) => {
		await client
			.cancelExec(id, { signal: AbortSignal.timeout(cleanupTimeoutMs) })
			.catch(() => {});
	};

	try {
		const interpreter = scriptInterpreter(request.script);
		if (!interpreter) {
			reason = "unsupported_script_type";
			throw new Error(reason);
		}
		if (
			!request.script.startsWith("scripts/") ||
			!safeArchivePath(request.script) ||
			request.files.some((f) => !safeArchivePath(f.path))
		) {
			reason = "invalid_script_path";
			throw new Error(reason);
		}
		const early = aborted(signal);
		if (early) {
			reason = "stopped";
			throw early;
		}
		const created = await client.createSandbox(
			{
				template: provider.scriptTemplate,
				cpu: provider.cpu,
				memory: provider.memory,
				egress: { mode: "none" },
				labels: {
					[SCRIPT_SANDBOX_KIND_KEY]: SCRIPT_SANDBOX_KIND_VALUE,
					[SCRIPT_SANDBOX_EXPIRES_KEY]: String(now + SCRIPT_SANDBOX_TTL_MS),
				},
			},
			{ signal },
		);
		sandboxId = created.id;
		let sandbox = created;
		const readyDeadline = Date.now() + readyTimeoutMs;
		while (
			sandbox.state === "pending" ||
			sandbox.state === "provisioning" ||
			sandbox.state === "stopping" ||
			sandbox.state === "stopped"
		) {
			const stop = aborted(signal);
			if (stop) throw stop;
			if (Date.now() > readyDeadline) {
				reason = "sandbox_not_ready";
				throw new Error(reason);
			}
			if (sandbox.state === "stopped")
				await client.startSandbox(sandboxId, { signal });
			sandbox = await client.getSandbox(sandboxId, {
				waitFor: sandbox.state === "stopping" ? "stopped" : "ready",
				signal,
			});
		}
		if (sandbox.state !== "ready") {
			reason = "sandbox_not_ready";
			throw new Error(reason);
		}
		if (sandbox.egress?.mode !== "none") {
			reason = "egress_not_enforced";
			throw new Error(reason);
		}
		await client.uploadArchive(
			sandboxId,
			"skill",
			tar(request.files.map((f) => ({ path: f.path, content: f.content }))),
			{ signal },
		);
		const exec = await client.createExec(
			sandboxId,
			{
				argv: [interpreter, request.script],
				cwd: "skill",
				...(request.input !== undefined && { stdin: request.input }),
				timeout: timeoutSeconds,
			},
			{ signal },
		);
		const out = { stdout: [] as Buffer[], stderr: [] as Buffer[] };
		const size = { stdout: 0, stderr: 0 };
		const keep = (frame: Frame) => {
			if (frame.stream === "truncated") {
				truncated = true;
				return;
			}
			const bytes = frameBytes(frame);
			const room = maxOutputBytes - size[frame.stream];
			if (bytes.length > room) truncated = true;
			out[frame.stream].push(bytes.subarray(0, Math.max(room, 0)));
			size[frame.stream] += bytes.length;
		};
		const deadline = Date.now() + timeoutSeconds * 1000 + graceMs;
		let after = 0;
		const readOutput = async (readSignal?: AbortSignal) => {
			for (;;) {
				const page = await client.execOutput(exec.id, after, {
					signal: readSignal,
				});
				if (!page.length) break;
				page.forEach(keep);
				after = frameEnd(page[page.length - 1]);
			}
		};
		const finish = (state: Exec) => {
			const result = state.result;
			cause = result?.cause ?? "";
			exitCode = result?.exit_code ?? null;
			if (state.log_truncated) truncated = true;
			if (cause === "timed_out") status = "timed_out";
			else if (cause === "canceled") status = "stopped";
			else if (cause === "start_failed") {
				status = "start_failed";
				reason = "exec_start_failed";
			} else if (result?.exit_code === 0) status = "ok";
			else status = "failed";
		};
		try {
			for (;;) {
				const stop = aborted(signal);
				if (stop) {
					await cancel(exec.id);
					status = "stopped";
					cause = "canceled";
					await readOutput(AbortSignal.timeout(cleanupTimeoutMs)).catch(
						() => {},
					);
					break;
				}
				let state: Exec;
				try {
					state = await client.getExec(exec.id, { signal });
					await readOutput(signal);
				} catch (error) {
					if (signal?.aborted) {
						await cancel(exec.id);
						status = "stopped";
						cause = "canceled";
						await readOutput(AbortSignal.timeout(cleanupTimeoutMs)).catch(
							() => {},
						);
						break;
					}
					throw error;
				}
				if (state.state === "finished") {
					finish(state);
					break;
				}
				if (Date.now() >= deadline) {
					await cancel(exec.id);
					status = "timed_out";
					cause = "timed_out";
					exitCode = null;
					break;
				}
				await sleep(pollMs);
			}
		} catch (error) {
			if (signal?.aborted) {
				await cancel(exec.id);
				status = "stopped";
				cause = "canceled";
			} else {
				status = "failed";
				reason = "exec_failed";
				cause = "failed";
				console.error("Running an isolated script failed", error);
			}
		}
		stdout = Buffer.concat(out.stdout).toString("utf8");
		stderr = Buffer.concat(out.stderr).toString("utf8");
	} catch (error) {
		if (aborted(signal)) {
			status = "stopped";
			cause = "canceled";
			reason = "stopped";
		} else {
			status = "start_failed";
			cause = "start_failed";
			reason ??= "start_failed";
			console.error("Starting an isolated script failed", error);
		}
	} finally {
		deleted = await sandboxCleanup();
		if (sandboxId && !deleted) {
			status = "cleanup_failed";
			reason = "cleanup_failed";
		}
		if (stdout.length > maxOutputChars) {
			truncated = true;
			stdout = stdout.slice(stdout.length - maxOutputChars);
		}
		if (stderr.length > maxOutputChars) {
			truncated = true;
			stderr = stderr.slice(stderr.length - maxOutputChars);
		}
	}
	return {
		status,
		exitCode,
		cause,
		stdout,
		stderr,
		truncated,
		...(reason ? { reason } : {}),
		cleanup: { ...(sandboxId ? { sandboxId } : {}), deleted },
	};
}

/**
 * Deletes personal Skill script Sandboxes left behind by an interrupted Run: labelled ones whose expiry passed.
 * Returns the ids deleted.
 */
export async function reclaimScriptSandboxes(
	client: SandboxClient,
	options: { now?: number; cleanupTimeoutMs?: number } = {},
): Promise<string[]> {
	const now = options.now ?? Date.now();
	const cleanupTimeoutMs =
		options.cleanupTimeoutMs ?? SCRIPT_CLEANUP_TIMEOUT_MS;
	const deleted: string[] = [];
	let cursor: string | undefined;
	for (;;) {
		const page = await client.listSandboxes({
			label: `${SCRIPT_SANDBOX_KIND_KEY}=${SCRIPT_SANDBOX_KIND_VALUE}`,
			...(cursor ? { cursor } : {}),
		});
		for (const sandbox of page.items) {
			const expires = Number(sandbox.labels?.[SCRIPT_SANDBOX_EXPIRES_KEY]);
			if (Number.isFinite(expires) && expires > now) continue;
			try {
				await client.deleteSandbox(sandbox.id, {
					signal: AbortSignal.timeout(cleanupTimeoutMs),
				});
				deleted.push(sandbox.id);
			} catch (error) {
				if (error instanceof OrreryError && error.status === 404) continue;
				console.error(`Reclaiming script Sandbox ${sandbox.id} failed`, error);
			}
		}
		if (!page.nextCursor) break;
		cursor = page.nextCursor;
	}
	return deleted;
}
