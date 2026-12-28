import { OrreryError, orrery } from "@orqestra/integrations/orrery";
import { memoryOrrery } from "@orqestra/integrations/testing";
import { describe, expect, it } from "vitest";
import {
	type ClaimSandbox,
	readySandbox,
	reclaimScriptSandboxes,
	runCommand,
	runIsolatedScript,
	SCRIPT_SANDBOX_EXPIRES_KEY,
	SCRIPT_SANDBOX_KIND_KEY,
	SCRIPT_SANDBOX_KIND_VALUE,
	workspacePath,
} from "./sandbox.ts";

const provider = { url: "http://o", token: "t", cpu: 2, memory: 2 * 1024 ** 3 };

/** A Conversation's stored Sandbox id, in memory. */
function stored() {
	const kept = { id: null as string | null };
	const claim: ClaimSandbox = async (replacing, create) => {
		if (!kept.id || kept.id === replacing) kept.id = await create();
		return kept.id;
	};
	return { kept, claim };
}

/**
 * An orrery answering each Sandbox request with the next of `states` (`state` or `state:cause`), the last one
 * from then on; a `wait_for` takes a moment, as orrery's long poll does. `sent` lists the requests.
 */
function scripted(...states: string[]) {
	const sent: string[] = [];
	const fetch = async (input: string | URL, init?: RequestInit) => {
		const url = new URL(String(input));
		sent.push(`${init?.method ?? "GET"} ${url.pathname}${url.search}`);
		if (url.searchParams.has("wait_for"))
			await new Promise((resolve) => setTimeout(resolve, 1));
		const [state, cause = null] = (
			(states.length > 1 ? states.shift() : states[0]) as string
		).split(":");
		return Response.json({ id: "sb1", state, cause });
	};
	return { client: orrery({ url: "http://o", token: "t", fetch }), sent };
}

describe("readySandbox", () => {
	it("creates the Sandbox the first time, waits until ready, and reuses it after", async () => {
		const o = memoryOrrery();
		const { kept, claim } = stored();
		expect(
			await readySandbox(o.client, { ...provider, template: "skills" }, claim),
		).toEqual({
			id: "sb1",
			woke: true,
		});
		expect(kept.id).toBe("sb1");
		expect(o.calls[0]).toBe(
			`createSandbox ${JSON.stringify({ cpu: 2, memory: 2147483648, template: "skills" })}`,
		);
		expect(o.state("sb1")).toBe("ready");

		expect(await readySandbox(o.client, provider, claim)).toEqual({
			id: "sb1",
			woke: false,
		});
		expect(o.calls.filter((c) => c.startsWith("createSandbox"))).toHaveLength(
			1,
		);
	});

	it("creates the Sandbox without a template when none is configured", async () => {
		const o = memoryOrrery();
		await readySandbox(o.client, provider, stored().claim);
		expect(o.calls[0]).toBe(
			`createSandbox ${JSON.stringify({ cpu: 2, memory: 2147483648 })}`,
		);
	});

	it("starts a Sandbox Idle Stop stopped, keeping its files", async () => {
		const o = memoryOrrery();
		const { claim } = stored();
		await readySandbox(o.client, provider, claim);
		o.files("sb1").set("notes.txt", new Uint8Array([1]));
		o.stop("sb1");

		expect(await readySandbox(o.client, provider, claim)).toEqual({
			id: "sb1",
			woke: true,
		});
		expect(o.calls).toContain("startSandbox sb1");
		expect(o.files("sb1").get("notes.txt")).toEqual(new Uint8Array([1]));
	});

	it("replaces a Sandbox that is gone", async () => {
		const o = memoryOrrery();
		const { kept, claim } = stored();
		await readySandbox(o.client, provider, claim);
		o.fail("sb1");
		expect(await readySandbox(o.client, provider, claim)).toEqual({
			id: "sb2",
			woke: true,
		});
		expect(kept.id).toBe("sb2");
		// a failed one holds its Workspace until deleted
		expect(o.calls).toContain("deleteSandbox sb1");
	});

	it("waits through provisioning, past a wait_for that ends before it is ready", async () => {
		// created, then provisioning when first read and still when the 60-second wait_for gives up
		const o = scripted("pending", "provisioning", "provisioning", "ready");
		expect(await readySandbox(o.client, provider, stored().claim)).toEqual({
			id: "sb1",
			woke: true,
		});
		expect(o.sent).toEqual([
			"POST /api/v1/sandboxes",
			"GET /api/v1/sandboxes/sb1",
			"GET /api/v1/sandboxes/sb1?wait_for=ready",
			"GET /api/v1/sandboxes/sb1?wait_for=ready",
		]);
	});

	it("keeps a stored Sandbox that is provisioning instead of replacing it", async () => {
		const o = scripted("provisioning", "ready");
		const { kept, claim } = stored();
		kept.id = "sb1";
		expect(await readySandbox(o.client, provider, claim)).toEqual({
			id: "sb1",
			woke: false,
		});
		expect(o.sent).toEqual([
			"GET /api/v1/sandboxes/sb1",
			"GET /api/v1/sandboxes/sb1?wait_for=ready",
		]);
	});

	it("fails at once when the new Sandbox fails while provisioning", async () => {
		const o = scripted("pending", "provisioning", "failed:image_pull_failed");
		await expect(
			readySandbox(o.client, provider, stored().claim),
		).rejects.toThrow("The Sandbox failed to start: image_pull_failed");
		expect(o.sent).toHaveLength(3);
	});

	it("gives up on a Sandbox still provisioning past the timeout", async () => {
		const o = scripted("pending", "provisioning");
		await expect(
			readySandbox(o.client, provider, stored().claim, { timeoutMs: 20 }),
		).rejects.toThrow("The Sandbox is still provisioning after 0.02 s");
	});

	it("fails with orrery's error when orrery cannot be reached", async () => {
		const o = memoryOrrery();
		o.down = true;
		await expect(
			readySandbox(o.client, provider, stored().claim),
		).rejects.toThrow("fetch failed");
	});
});

describe("runCommand", () => {
	it("answers the command's stdout, stderr and exit code", async () => {
		const o = memoryOrrery({
			exec: (command) => ({
				stdout: `ran ${command}\n`,
				stderr: "warn\n",
				exit_code: 3,
			}),
		});
		const { id } = await readySandbox(o.client, provider, stored().claim);
		expect(await runCommand(o.client, id, "ls", { pollMs: 1 })).toEqual({
			stdout: "ran ls\n",
			stderr: "warn\n",
			exit: 3,
			cause: "exited",
			truncated: false,
		});
	});

	it("hands env and Secret names to the Exec, and neither when not given", async () => {
		const o = memoryOrrery();
		const sent: unknown[] = [];
		const client: typeof o.client = {
			...o.client,
			createExec: (id, request, opts) => {
				sent.push(request);
				return o.client.createExec(id, request, opts);
			},
		};
		const { id } = await readySandbox(client, provider, stored().claim);
		await client.putSecret("q1-tok", "v1");
		await runCommand(client, id, "ls", { pollMs: 1 });
		await runCommand(client, id, "printenv TOK", {
			pollMs: 1,
			env: { MODE: "x" },
			secrets: { TOK: "q1-tok" },
		});
		// JSON drops undefined fields, so the first is the body orrery got before env and secrets existed
		expect(sent.map((r) => JSON.stringify(r))).toEqual([
			JSON.stringify({ argv: ["bash", "-lc", "ls"] }),
			JSON.stringify({
				argv: ["bash", "-lc", "printenv TOK"],
				env: { MODE: "x" },
				secrets: { TOK: "q1-tok" },
			}),
		]);
	});

	it("says why a command that did not exit ended", async () => {
		const o = memoryOrrery({ exec: () => ({ cause: "oom_killed" }) });
		const { id } = await readySandbox(o.client, provider, stored().claim);
		expect(await runCommand(o.client, id, "x", { pollMs: 1 })).toMatchObject({
			exit: null,
			cause: "oom_killed",
		});
	});

	it("hands orrery the timeout, and cancels a command it has not ended soon after, keeping what it printed", async () => {
		const o = memoryOrrery({
			exec: () => ({ running: true, stdout: "half done\n" }),
		});
		const { id } = await readySandbox(o.client, provider, stored().claim);
		const r = await runCommand(o.client, id, "sleep 1000", {
			pollMs: 1,
			graceMs: 0,
			timeout: 0.01,
		});
		expect(r).toMatchObject({
			stdout: "half done\n",
			exit: null,
			cause: "timed_out",
		});
		expect(o.execs.at(-1)?.timeout).toBe(0.01);
		expect(o.calls.filter((c) => c.startsWith("cancelExec"))).toHaveLength(1);
	});

	it("cancels the command when aborted", async () => {
		const o = memoryOrrery({ exec: () => ({ running: true }) });
		const { id } = await readySandbox(o.client, provider, stored().claim);
		const stop = new AbortController();
		const ran = runCommand(o.client, id, "sleep 1000", {
			signal: stop.signal,
			pollMs: 1,
		});
		await new Promise((resolve) => setTimeout(resolve, 10));
		stop.abort();
		await expect(ran).rejects.toThrow();
		expect(o.calls.filter((c) => c.startsWith("cancelExec"))).toHaveLength(1);
	});
});

describe("workspacePath", () => {
	it("answers a path under /workspace relative to it, and nothing for any other", () => {
		expect(workspacePath("/workspace/out/report.pdf")).toBe("out/report.pdf");
		expect(workspacePath("out//./a/../report.pdf")).toBe("out/report.pdf");
		for (const outside of [
			"/workspace",
			"/workspace/",
			"/etc/passwd",
			"/workspace/../etc/passwd",
			"../etc/passwd",
			"/workspacex/a",
			"a\0b",
			"",
		])
			expect(workspacePath(outside)).toBeUndefined();
	});
});

describe("isolated personal Skill scripts", () => {
	const scriptProvider = {
		...provider,
		scriptTemplate: "scripts-isolated",
	};
	const files = [
		{ path: "SKILL.md", content: Buffer.from("# Sample\n") },
		{ path: "scripts/process.py", content: Buffer.from("print('hi')\n") },
	];
	const request = { files, script: "scripts/process.py", input: "sample" };

	it("runs the package in a fresh Sandbox with egress none, no credentials and limits, then deletes it", async () => {
		const o = memoryOrrery({ exec: () => ({ stdout: "done\n" }) });
		const result = await runIsolatedScript(o.client, scriptProvider, request, {
			pollMs: 1,
			timeoutSeconds: 5,
		});
		expect(result).toMatchObject({
			status: "ok",
			exitCode: 0,
			stdout: "done\n",
			stderr: "",
			truncated: false,
			cleanup: { deleted: true },
		});
		const created = JSON.parse(
			o.calls
				.find((c) => c.startsWith("createSandbox "))!
				.slice("createSandbox ".length),
		);
		expect(created).toMatchObject({
			template: "scripts-isolated",
			cpu: provider.cpu,
			memory: provider.memory,
			egress: { mode: "none" },
			labels: { [SCRIPT_SANDBOX_KIND_KEY]: SCRIPT_SANDBOX_KIND_VALUE },
		});
		const sandboxId = result.cleanup.sandboxId!;
		expect(created.labels[SCRIPT_SANDBOX_EXPIRES_KEY]).toMatch(/^\d+$/);
		expect(JSON.stringify(created)).not.toContain("secrets");
		expect(o.execs.at(-1)).toEqual({
			argv: ["python3", "scripts/process.py"],
			cwd: "skill",
			stdin: "sample",
			timeout: 5,
		});
		expect([...o.files(sandboxId).keys()].sort()).toEqual([
			"skill/SKILL.md",
			"skill/scripts/process.py",
		]);
		expect(o.state(sandboxId)).toBe("deleted");
	});

	it("times out a running script, keeps its output and deletes the Sandbox", async () => {
		const o = memoryOrrery({
			exec: () => ({ running: true, stdout: "half\n" }),
		});
		const result = await runIsolatedScript(o.client, scriptProvider, request, {
			pollMs: 1,
			timeoutSeconds: 0.01,
			graceMs: 0,
		});
		expect(result).toMatchObject({
			status: "timed_out",
			exitCode: null,
			stdout: "half\n",
			cleanup: { deleted: true },
		});
		expect(o.state(result.cleanup.sandboxId!)).toBe("deleted");
		expect(o.calls.some((c) => c.startsWith("cancelExec "))).toBe(true);
	});

	it("limits output and marks it truncated", async () => {
		const o = memoryOrrery({
			exec: () => ({ stdout: "x".repeat(500), stderr: "y".repeat(500) }),
		});
		const result = await runIsolatedScript(o.client, scriptProvider, request, {
			pollMs: 1,
			maxOutputChars: 100,
		});
		expect(result.status).toBe("ok");
		expect(result.truncated).toBe(true);
		expect(result.stdout).toHaveLength(100);
		expect(result.stderr).toHaveLength(100);
	});

	it("stops on abort, cancels the Exec and deletes with a signal of its own", async () => {
		const o = memoryOrrery({ exec: () => ({ running: true }) });
		const stop = new AbortController();
		let deletedWith: AbortSignal | undefined;
		let abortedAtDelete: boolean | undefined;
		const deleteSandbox = o.client.deleteSandbox;
		const client = {
			...o.client,
			deleteSandbox: async (id: string, opts?: { signal?: AbortSignal }) => {
				deletedWith = opts?.signal;
				abortedAtDelete = opts?.signal?.aborted;
				return deleteSandbox(id, opts);
			},
		};
		const ran = runIsolatedScript(
			client,
			scriptProvider,
			{ ...request, signal: stop.signal },
			{ pollMs: 1 },
		);
		await new Promise((resolve) => setTimeout(resolve, 10));
		stop.abort();
		const result = await ran;
		expect(result.status).toBe("stopped");
		expect(result.cleanup.deleted).toBe(true);
		expect(o.calls.some((c) => c.startsWith("cancelExec "))).toBe(true);
		expect(o.state(result.cleanup.sandboxId!)).toBe("deleted");
		expect(deletedWith).toBeInstanceOf(AbortSignal);
		expect(deletedWith).not.toBe(stop.signal);
		expect(abortedAtDelete).toBe(false);
	});

	it("reports a start failure when the Sandbox cannot be created, without an Exec", async () => {
		const o = memoryOrrery();
		const client = {
			...o.client,
			createSandbox: async () => {
				throw new OrreryError(422, "unsupported", "no egress_policy Node");
			},
		};
		const result = await runIsolatedScript(client, scriptProvider, request);
		expect(result).toMatchObject({
			status: "start_failed",
			exitCode: null,
			cleanup: { deleted: true },
		});
		expect(result.cleanup.sandboxId).toBeUndefined();
		expect(o.execs).toHaveLength(0);
	});

	it("reports a start failure and deletes when egress is not enforced", async () => {
		const o = memoryOrrery();
		const client = {
			...o.client,
			getSandbox: async (
				id: string,
				opts?: Parameters<typeof o.client.getSandbox>[1],
			) => ({
				...(await o.client.getSandbox(id, opts)),
				egress: { mode: "open" as const },
			}),
		};
		const result = await runIsolatedScript(client, scriptProvider, request);
		expect(result).toMatchObject({
			status: "start_failed",
			reason: "egress_not_enforced",
			cleanup: { deleted: true },
		});
		expect(o.state(result.cleanup.sandboxId!)).toBe("deleted");
		expect(o.execs).toHaveLength(0);
	});

	it("reports a cleanup failure and leaves an orphan labelled for reclamation", async () => {
		const o = memoryOrrery({ exec: () => ({ stdout: "ok\n" }) });
		const deleteSandbox = o.client.deleteSandbox;
		let failDelete = true;
		const client = {
			...o.client,
			deleteSandbox: async (id: string, opts?: { signal?: AbortSignal }) => {
				if (failDelete) throw new Error("provider down");
				return deleteSandbox(id, opts);
			},
		};
		const errors = {
			error: console.error,
		};
		console.error = () => {};
		let result: Awaited<ReturnType<typeof runIsolatedScript>>;
		try {
			result = await runIsolatedScript(client, scriptProvider, request, {
				pollMs: 1,
			});
		} finally {
			console.error = errors.error;
		}
		expect(result).toMatchObject({
			status: "cleanup_failed",
			exitCode: 0,
			stdout: "ok\n",
			cleanup: { deleted: false },
		});
		const sandboxId = result.cleanup.sandboxId!;
		expect(o.state(sandboxId)).toBe("ready");
		failDelete = false;
		expect(
			await reclaimScriptSandboxes(client, {
				now: Date.now() + 11 * 60_000,
			}),
		).toEqual([sandboxId]);
		expect(o.state(sandboxId)).toBe("deleted");
	});

	it("reclaims only expired labelled Sandboxes", async () => {
		const o = memoryOrrery();
		const active = await o.client.createSandbox({
			cpu: 1,
			memory: 1,
			labels: {
				[SCRIPT_SANDBOX_KIND_KEY]: SCRIPT_SANDBOX_KIND_VALUE,
				[SCRIPT_SANDBOX_EXPIRES_KEY]: String(Date.now() + 60_000),
			},
			egress: { mode: "none" },
		});
		const expired = await o.client.createSandbox({
			cpu: 1,
			memory: 1,
			labels: {
				[SCRIPT_SANDBOX_KIND_KEY]: SCRIPT_SANDBOX_KIND_VALUE,
				[SCRIPT_SANDBOX_EXPIRES_KEY]: String(Date.now() - 1),
			},
			egress: { mode: "none" },
		});
		const other = await o.client.createSandbox({
			cpu: 1,
			memory: 1,
			labels: { "orqestra.kind": "something-else" },
		});
		expect(await reclaimScriptSandboxes(o.client)).toEqual([expired.id]);
		expect(o.state(expired.id)).toBe("deleted");
		expect(o.state(active.id)).not.toBe("deleted");
		expect(o.state(other.id)).not.toBe("deleted");
	});
});
