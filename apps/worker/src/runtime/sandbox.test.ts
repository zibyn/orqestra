import { describe, expect, it, spyOn } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { RunHandle, Turn } from "@orqestra/conversations";
import { memoryRun } from "@orqestra/conversations/testing";
import type { SandboxClient } from "@orqestra/integrations";
import { memoryOrrery } from "@orqestra/integrations/testing";
import {
	finishConnection,
	type McpServer,
	startConnection,
} from "@orqestra/mcp";
import {
	fakeAuthorizationServer,
	memoryConnections,
} from "@orqestra/mcp/testing";
import { sandboxTools, workdir } from "./sandbox.ts";

describe("workdir", () => {
	const issue = { number: 7 } as RunHandle["issue"];
	it("gives each Issue execution root its own directory and its Subagents a folder under it", () => {
		expect(
			workdir({
				isSubagent: false,
				conversationId: "c1",
				rootConversationId: "c1",
				issue,
			}),
		).toBe("/workspace/issues/7/agents/c1");
		expect(
			workdir({
				isSubagent: false,
				conversationId: "c9",
				rootConversationId: "c9",
				issue,
			}),
		).toBe("/workspace/issues/7/agents/c9");
		expect(
			workdir({
				isSubagent: true,
				conversationId: "c2",
				rootConversationId: "c1",
				issue,
			}),
		).toBe("/workspace/issues/7/agents/c1/subagents/c2");
	});
	it("keeps non-Issue Conversations at the Workspace root", () => {
		expect(
			workdir({
				isSubagent: false,
				conversationId: "c1",
				rootConversationId: "c1",
			}),
		).toBe("/workspace");
		expect(
			workdir({
				isSubagent: true,
				conversationId: "c2",
				rootConversationId: "c1",
			}),
		).toBe("/workspace/subagents/c2");
	});
});

describe("bash in a Workspace Issue", () => {
	it("starts in the Issue's directory, and a Subagent under it", async () => {
		const o = memoryOrrery();
		const run = (isSubagent: boolean) => {
			const m = memoryRun({
				transcript: { messages: [] },
				turn: {} as Turn,
				orrery: o.client,
				isSubagent,
			});
			Object.assign(m.run, {
				issue: { number: 3 } as RunHandle["issue"],
			});
			return m.run;
		};
		const bashOf = (runHandle: RunHandle) =>
			sandboxTools(runHandle, [], { mcpServers: {} }).find(
				(t) => t.name === "bash",
			) as AgentTool;

		await bashOf(run(false)).execute("1", { command: "pwd" });
		await bashOf(run(true)).execute("2", { command: "pwd" });

		expect(o.execs.at(-2)?.argv.at(-1)).toBe(
			"mkdir -p '/workspace/issues/3/agents/memory' && cd '/workspace/issues/3/agents/memory' || exit 1; pwd",
		);
		expect(o.execs.at(-1)?.argv.at(-1)).toBe(
			"mkdir -p '/workspace/issues/3/agents/memory-root/subagents/memory' && cd '/workspace/issues/3/agents/memory-root/subagents/memory' || exit 1; pwd",
		);
	});
});

// bash in a Sandbox kept in memory, signed in to a Git Host whose authorization server answers as GitHub's does for a GitHub App
let servers = 0;
async function gitHost() {
	// its own id per test: the Secrets this process wrote are remembered across Runs
	const serverId = `github-${++servers}`;
	const as = fakeAuthorizationServer({
		resource: "https://api.githubcopilot.example/mcp/",
		issuer: "https://github.example",
	});
	Object.assign(as, { github: true, registration: false, expiresIn: 28800 });
	const server: McpServer = {
		name: "GitHub",
		url: as.resource,
		auth: "oauth",
		oauthClient: { client_id: "Iv1.app", client_secret: "app-secret" },
		headers: {},
		git: {
			host: "github.com",
			username: "x-access-token",
			tokenEnv: "GH_TOKEN",
		},
	};
	const connections = memoryConnections();
	// printenv as the Sandbox runs it, with the Exec's env and Secrets; git for real with that env, in a home of its own
	const o = memoryOrrery({
		exec: (command, _files, env) => {
			if (command.startsWith("printenv "))
				return { stdout: env[command.slice(9)] ?? "" };
			if (!command.startsWith("git ")) return {};
			const home = mkdtempSync(join(tmpdir(), "git-home-"));
			const r = spawnSync("bash", ["-c", command], {
				cwd: home,
				env: {
					PATH: process.env.PATH,
					HOME: home,
					GIT_CONFIG_NOSYSTEM: "1",
					...env,
				},
				encoding: "utf8",
			});
			rmSync(home, { recursive: true });
			return { stdout: r.stdout, stderr: r.stderr, exit_code: r.status ?? 1 };
		},
	});
	const newRun = () =>
		memoryRun({
			transcript: { messages: [] },
			turn: {} as Turn,
			orrery: o.client,
			connections,
		});
	const m = newRun();
	const userId = m.run.userId;
	const bashOf = (run: typeof m.run, fetch = as.fetch) =>
		sandboxTools(run, [], {
			mcpServers: { [serverId]: server },
			fetch,
		}).find((t) => t.name === "bash") as AgentTool;
	const output = async (bash: AgentTool, command: string) => {
		const result = await bash.execute("1", { command });
		return result.content
			.map((c) => (c.type === "text" ? c.text : ""))
			.join("");
	};
	const stdout = async (bash: AgentTool, command: string) =>
		/<stdout>\n(.*)\n<\/stdout>/s.exec(await output(bash, command))?.[1];
	const stored = async () => connections.connection(userId, serverId);
	/** The access token now expires within `ms`. */
	const expireIn = async (ms: number) => {
		const c = await stored();
		if (c?.tokens) c.tokens.expires_at = Date.now() + ms;
	};
	// the User connects on /connections
	const context = {
		userId,
		serverId,
		server,
		store: connections,
		orqestraUrl: "http://localhost:3000",
		fetch: as.fetch,
	};
	const started = await startConnection(context);
	if (!("url" in started)) throw new Error(started.detail);
	await finishConnection(
		{ ...context, server: async () => server },
		as.authorize(started.url),
	);
	const puts = () => o.calls.filter((c) => c.startsWith("putSecret"));
	return {
		as,
		o,
		m,
		newRun,
		bashOf,
		output,
		stdout,
		stored,
		expireIn,
		puts,
		serverId,
		server,
		connections,
	};
}

describe("bash signed in to a Git Host", () => {
	it("gives the command the User's token through an orrery Secret only, with a credential helper reading it", async () => {
		const { o, m, bashOf, stdout, stored } = await gitHost();
		const bash = bashOf(m.run);
		const token = (await stored())?.tokens?.access_token ?? "";
		expect(token).toStartWith("ghu_");

		expect(await stdout(bash, "printenv GH_TOKEN")).toBe(token);
		expect([...o.secrets.values()]).toEqual([token]);
		const [request] = o.execs;
		// nothing orrery stores of the Exec, its argv, env or stdin, holds the token
		expect(JSON.stringify(o.execs)).not.toContain("ghu_");
		const [secret] = o.secrets.keys();
		expect(secret).toMatch(/^orq-git-[0-9a-f]{16}$/);
		expect(request.secrets).toEqual({ GH_TOKEN: secret });
		expect(request.env).toEqual({
			GIT_CONFIG_COUNT: "1",
			GIT_CONFIG_KEY_0: "credential.https://github.com.helper",
			GIT_CONFIG_VALUE_0: `!f(){ printf '%s\\n' username=x-access-token "password=$GH_TOKEN"; }; f`,
		});
		expect(request.stdin).toBeUndefined();
		expect(bash.description).toContain("/connections");
	});

	it("signs git in with the token as it is, read from the Secret's variable by the credential helper git runs", async () => {
		const { o, m, bashOf, stdout, stored } = await gitHost();
		const c = await stored();
		// a token the helper's shell would split and glob were its variable unquoted, and echo would read the backslashes of
		if (c?.tokens) c.tokens.access_token = "ghu_a  b *\\nc";

		expect(
			await stdout(
				bashOf(m.run),
				"git credential fill <<< $'protocol=https\\nhost=github.com\\n'",
			),
		).toBe(
			"protocol=https\nhost=github.com\nusername=x-access-token\npassword=ghu_a  b *\\nc\n",
		);
		// the Exec's argv and env hold no token: the command reads it from GH_TOKEN, which orrery fills from the Secret
		expect(JSON.stringify(o.execs)).not.toContain("ghu_a");
		expect(o.execs[0].secrets).toEqual({ GH_TOKEN: [...o.secrets.keys()][0] });
	});

	it("writes the Secret once while the token stays the same", async () => {
		const { m, bashOf, output, puts } = await gitHost();
		const bash = bashOf(m.run);
		await output(bash, "true");
		await output(bash, "true");
		expect(puts()).toHaveLength(1);
	});

	it("refreshes a token that would expire during the command first, then writes the new one", async () => {
		const { as, o, m, bashOf, stdout, stored, expireIn, puts } =
			await gitHost();
		const bash = bashOf(m.run);
		await stdout(bash, "true");
		const old = (await stored())?.tokens?.access_token;
		await expireIn(5 * 60_000);

		const sent = await stdout(bash, "printenv GH_TOKEN");
		expect(as.refreshed).toBe(1);
		const fresh = (await stored())?.tokens?.access_token;
		expect(fresh).not.toBe(old);
		expect(sent).toBe(fresh);
		expect(as.accessTokens.has(sent ?? "")).toBe(true);
		expect(puts()).toHaveLength(2);
		expect(JSON.stringify(o.execs)).not.toContain("ghu_");
	});

	it("refreshes once when two Runs need it at once: GitHub's refresh token works once", async () => {
		const { as, m, newRun, bashOf, stdout, stored, expireIn } = await gitHost();
		await expireIn(-1);
		const [a, b] = await Promise.all([
			stdout(bashOf(m.run), "printenv GH_TOKEN"),
			stdout(bashOf(newRun().run), "printenv GH_TOKEN"),
		]);
		expect(as.refreshed).toBe(1);
		const saved = await stored();
		expect(saved?.status).toBe("connected");
		expect([a, b]).toEqual([
			saved?.tokens?.access_token,
			saved?.tokens?.access_token,
		]);
	});

	it("runs the command signed in to nothing once GitHub refuses the refresh token, even before the token it has expires, and the Connection needs reconnecting", async () => {
		const { as, o, m, bashOf, output, stored, expireIn, puts } =
			await gitHost();
		await expireIn(5 * 60_000);
		// used or expired: GitHub answers bad_refresh_token, with HTTP 200
		as.refreshTokens.clear();
		expect(await output(bashOf(m.run), "true")).toContain("Exit code: 0");
		expect((await stored())?.status).toBe("needs_reconnect");
		// signed in to nothing: no env and no Secret, only the time limit
		expect(o.execs.at(-1)).toEqual({
			argv: ["bash", "-lc", "true"],
			timeout: 600,
		});
		expect(puts()).toHaveLength(0);
	});

	for (const [failure, fail] of [
		["unreachable", () => Promise.reject(new TypeError("fetch failed"))],
		["answering 502", async () => new Response("Bad Gateway", { status: 502 })],
	] as const)
		it(`runs the command on the token it has while its authorization server is ${failure}, until that token expires`, async () => {
			const { as, o, m, bashOf, stdout, stored, expireIn } = await gitHost();
			const bash = bashOf(m.run, (input, init) =>
				new URL(input).pathname === "/token" ? fail() : as.fetch(input, init),
			);
			const { access_token, refresh_token } = (await stored())?.tokens ?? {};
			await expireIn(5 * 60_000);
			const errors = spyOn(console, "error").mockImplementation(() => {});
			try {
				expect(await stdout(bash, "printenv GH_TOKEN")).toBe(access_token);
				expect(errors).toHaveBeenCalled();
				const logged = Bun.inspect(errors.mock.calls);
				for (const t of [access_token, refresh_token])
					expect(logged).not.toContain(t ?? "");

				await expireIn(-1);
				await stdout(bash, "true");
				// signed in to nothing: no env and no Secret, only the time limit
				expect(o.execs.at(-1)).toEqual({
					argv: ["bash", "-lc", "true"],
					timeout: 600,
				});
			} finally {
				errors.mockRestore();
			}
			expect(as.refreshed).toBe(0);
			// refreshing again may work: nothing refused it
			expect((await stored())?.status).toBe("connected");
		});

	it("writes the Secret again when orrery no longer has it, and the command runs", async () => {
		const { o, m, bashOf, stdout, stored, puts } = await gitHost();
		const bash = bashOf(m.run);
		await stdout(bash, "true");
		// another Sandbox Provider, or the Secret was deleted
		o.secrets.clear();
		expect(await stdout(bash, "printenv GH_TOKEN")).toBe(
			(await stored())?.tokens?.access_token,
		);
		expect(puts()).toHaveLength(2);
	});
});

describe("bash in a shared Integration Session", () => {
	const git = {
		host: "github.com",
		username: "x-access-token",
		tokenEnv: "GH_TOKEN",
	};

	it("signs in as the GitHub App with the session's scoped token through an Orrery Secret, reading no User Connection", async () => {
		const { o, as, stdout, serverId, server, connections } = await gitHost();
		const reads: string[] = [];
		const read = connections.connection.bind(connections);
		connections.connection = async (userId, serverId) => {
			reads.push(`${userId} ${serverId}`);
			return read(userId, serverId);
		};
		const token = "ghs_session_scoped";
		const seen: unknown[] = [];
		const sessionGit = async (integration: {
			kind: string;
			sessionId: string;
			shared: boolean;
		}) => {
			seen.push(integration);
			return { git, token, expiresAt: Date.now() + 3_600_000 };
		};
		const integration = {
			kind: "github" as const,
			sessionId: "acme/web#7",
			shared: true,
		};
		const run = memoryRun({
			transcript: { messages: [] },
			turn: {} as Turn,
			orrery: o.client,
			connections,
			integration,
		}).run;
		const bash = sandboxTools(run, [], {
			mcpServers: { [serverId]: server },
			fetch: as.fetch,
			sessionGit,
		}).find((t) => t.name === "bash") as AgentTool;

		expect(await stdout(bash, "printenv GH_TOKEN")).toBe(token);
		expect(seen).toEqual([integration]);
		expect(reads).toEqual([]);
		expect([...o.secrets.values()]).toEqual([token]);
		const [request] = o.execs;
		expect(JSON.stringify(o.execs)).not.toContain(token);
		expect(JSON.stringify(o.execs)).not.toContain("ghu_");
		const [secret] = o.secrets.keys();
		expect(secret).toMatch(/^orq-git-github-[0-9a-f]{16}$/);
		expect(request.secrets).toEqual({ GH_TOKEN: secret });
		expect(request.env).toEqual({
			GIT_CONFIG_COUNT: "1",
			GIT_CONFIG_KEY_0: "credential.https://github.com.helper",
			GIT_CONFIG_VALUE_0: `!f(){ printf '%s\\n' username=x-access-token "password=$GH_TOKEN"; }; f`,
		});
		expect(bash.description).toContain("as the GitHub App for acme/web");
		expect(bash.description).not.toContain("/connections");
	});

	it("registers a cleanup on the first shared Secret write that deletes only that Secret, writing once for two commands", async () => {
		const { o, as, stdout, serverId, server, connections, puts } =
			await gitHost();
		const token = "ghs_cleanup";
		const run = memoryRun({
			transcript: { messages: [] },
			turn: {} as Turn,
			orrery: o.client,
			connections,
			integration: {
				kind: "github",
				sessionId: "acme/web#11",
				shared: true,
			},
		}).run;
		const cleanups: (() => Promise<void>)[] = [];
		const bash = sandboxTools(run, [], {
			mcpServers: { [serverId]: server },
			fetch: as.fetch,
			sessionGit: async () => ({
				git,
				token,
				expiresAt: Date.now() + 3_600_000,
			}),
			onCleanup: (cleanup) => cleanups.push(cleanup),
		}).find((t) => t.name === "bash") as AgentTool;

		expect(await stdout(bash, "printenv GH_TOKEN")).toBe(token);
		expect(await stdout(bash, "printenv GH_TOKEN")).toBe(token);
		expect(puts()).toHaveLength(1);
		expect(cleanups).toHaveLength(1);
		const [secret] = o.secrets.keys();
		expect(secret).toMatch(/^orq-git-github-[0-9a-f]{16}$/);
		expect(o.secrets.get(secret as string)).toBe(token);

		for (const cleanup of cleanups) await cleanup();
		expect(o.secrets.size).toBe(0);
		expect(o.calls).toContain(`deleteSecret ${secret}`);
	});

	it("cleans the shared Secret even after the Run's signal is aborted, with a signal of its own that ends the cleanup", async () => {
		const { o, as, stdout, serverId, server, connections } = await gitHost();
		let deletedWith: AbortSignal | undefined;
		let abortedAtCall: boolean | undefined;
		const client: SandboxClient = {
			...o.client,
			deleteSecret: (_name, opts) => {
				const signal = opts?.signal;
				deletedWith = signal;
				abortedAtCall = signal?.aborted;
				if (!signal)
					return Promise.reject(new Error("deleteSecret got no signal"));
				// does not settle until its own signal gives up: never on its own
				return new Promise<void>((_resolve, reject) => {
					const abort = () => reject(signal.reason ?? new Error("aborted"));
					if (signal.aborted) abort();
					else signal.addEventListener("abort", abort, { once: true });
				});
			},
		};
		const m = memoryRun({
			transcript: { messages: [] },
			turn: {} as Turn,
			orrery: client,
			connections,
			integration: {
				kind: "github",
				sessionId: "acme/web#12",
				shared: true,
			},
		});
		const cleanups: (() => Promise<void>)[] = [];
		const bash = sandboxTools(m.run, [], {
			mcpServers: { [serverId]: server },
			fetch: as.fetch,
			sessionGit: async () => ({
				git,
				token: "ghs_after_abort",
				expiresAt: Date.now() + 3_600_000,
			}),
			onCleanup: (cleanup) => cleanups.push(cleanup),
		}).find((t) => t.name === "bash") as AgentTool;
		await stdout(bash, "true");
		m.stop();
		expect(m.run.signal.aborted).toBe(true);

		const errors = spyOn(console, "error").mockImplementation(() => {});
		const started = Date.now();
		try {
			for (const cleanup of cleanups) await cleanup();
		} finally {
			errors.mockRestore();
		}
		expect(Date.now() - started).toBeLessThan(8_000);
		expect(deletedWith).toBeInstanceOf(AbortSignal);
		expect(deletedWith).not.toBe(m.run.signal);
		expect(abortedAtCall).toBe(false);
		expect(deletedWith?.aborted).toBe(true);
	}, 15_000);

	it("logs and swallows a failed shared Secret cleanup", async () => {
		const { o, as, stdout, serverId, server, connections } = await gitHost();
		const cleanups: (() => Promise<void>)[] = [];
		const run = memoryRun({
			transcript: { messages: [] },
			turn: {} as Turn,
			orrery: o.client,
			connections,
			integration: {
				kind: "github",
				sessionId: "acme/web#13",
				shared: true,
			},
		}).run;
		const bash = sandboxTools(run, [], {
			mcpServers: { [serverId]: server },
			fetch: as.fetch,
			sessionGit: async () => ({
				git,
				token: "ghs_fail_cleanup",
				expiresAt: Date.now() + 3_600_000,
			}),
			onCleanup: (cleanup) => cleanups.push(cleanup),
		}).find((t) => t.name === "bash") as AgentTool;
		await stdout(bash, "true");
		o.down = true;
		const errors = spyOn(console, "error").mockImplementation(() => {});
		try {
			for (const cleanup of cleanups)
				await expect(cleanup()).resolves.toBeUndefined();
			expect(errors).toHaveBeenCalled();
		} finally {
			errors.mockRestore();
		}
	});

	it("registers the shared Secret cleanup before the PUT, so a failed PUT is still cleaned up", async () => {
		const { o, as, serverId, server, connections } = await gitHost();
		const client: SandboxClient = {
			...o.client,
			putSecret: async () => {
				const error = new Error("The operation was aborted.");
				error.name = "AbortError";
				throw error;
			},
		};
		const run = memoryRun({
			transcript: { messages: [] },
			turn: {} as Turn,
			orrery: client,
			connections,
			integration: {
				kind: "github",
				sessionId: "acme/web#16",
				shared: true,
			},
		}).run;
		const cleanups: (() => Promise<void>)[] = [];
		const bash = sandboxTools(run, [], {
			mcpServers: { [serverId]: server },
			fetch: as.fetch,
			sessionGit: async () => ({
				git,
				token: "ghs_put_failed",
				expiresAt: Date.now() + 3_600_000,
			}),
			onCleanup: (cleanup) => cleanups.push(cleanup),
		}).find((t) => t.name === "bash") as AgentTool;
		await expect(bash.execute("1", { command: "true" })).rejects.toThrow();
		expect(cleanups).toHaveLength(1);
		const errors = spyOn(console, "error").mockImplementation(() => {});
		try {
			for (const cleanup of cleanups)
				await expect(cleanup()).resolves.toBeUndefined();
			// Orrery never got the PUT, so the delete answers 404, which is success
			expect(errors).not.toHaveBeenCalled();
		} finally {
			errors.mockRestore();
		}
		expect(o.calls.some((c) => c.startsWith("deleteSecret "))).toBe(true);
	});

	it("treats a shared Secret that is already gone at cleanup as cleaned", async () => {
		const { o, as, stdout, serverId, server, connections } = await gitHost();
		const cleanups: (() => Promise<void>)[] = [];
		const run = memoryRun({
			transcript: { messages: [] },
			turn: {} as Turn,
			orrery: o.client,
			connections,
			integration: {
				kind: "github",
				sessionId: "acme/web#15",
				shared: true,
			},
		}).run;
		const bash = sandboxTools(run, [], {
			mcpServers: { [serverId]: server },
			fetch: as.fetch,
			sessionGit: async () => ({
				git,
				token: "ghs_already_gone",
				expiresAt: Date.now() + 3_600_000,
			}),
			onCleanup: (cleanup) => cleanups.push(cleanup),
		}).find((t) => t.name === "bash") as AgentTool;
		await stdout(bash, "true");
		o.secrets.clear();
		const errors = spyOn(console, "error").mockImplementation(() => {});
		try {
			for (const cleanup of cleanups)
				await expect(cleanup()).resolves.toBeUndefined();
			expect(errors).not.toHaveBeenCalled();
		} finally {
			errors.mockRestore();
		}
	});

	it("rewrites a deleted shared Secret on a missingSecret retry without registering another cleanup", async () => {
		const { o, as, stdout, serverId, server, connections, puts } =
			await gitHost();
		const token = "ghs_retry";
		const cleanups: (() => Promise<void>)[] = [];
		const run = memoryRun({
			transcript: { messages: [] },
			turn: {} as Turn,
			orrery: o.client,
			connections,
			integration: {
				kind: "github",
				sessionId: "acme/web#14",
				shared: true,
			},
		}).run;
		const bash = sandboxTools(run, [], {
			mcpServers: { [serverId]: server },
			fetch: as.fetch,
			sessionGit: async () => ({
				git,
				token,
				expiresAt: Date.now() + 3_600_000,
			}),
			onCleanup: (cleanup) => cleanups.push(cleanup),
		}).find((t) => t.name === "bash") as AgentTool;

		expect(await stdout(bash, "printenv GH_TOKEN")).toBe(token);
		o.secrets.clear();
		expect(await stdout(bash, "printenv GH_TOKEN")).toBe(token);
		expect(puts()).toHaveLength(2);
		expect(cleanups).toHaveLength(1);
		for (const cleanup of cleanups) await cleanup();
		expect(o.secrets.size).toBe(0);
	});

	it("injects no git credential for a non-GitHub shared session and reads no User Connection", async () => {
		const { o, as, serverId, server, connections, stdout } = await gitHost();
		const reads: string[] = [];
		const read = connections.connection.bind(connections);
		connections.connection = async (userId, serverId) => {
			reads.push(`${userId} ${serverId}`);
			return read(userId, serverId);
		};
		const seen: unknown[] = [];
		const run = memoryRun({
			transcript: { messages: [] },
			turn: {} as Turn,
			orrery: o.client,
			connections,
			integration: { kind: "linear", sessionId: "issue-1", shared: true },
		}).run;
		const bash = sandboxTools(run, [], {
			mcpServers: { [serverId]: server },
			fetch: as.fetch,
			sessionGit: async (integration) => {
				seen.push(integration);
				return undefined;
			},
		}).find((t) => t.name === "bash") as AgentTool;

		expect(await stdout(bash, "printenv GH_TOKEN")).toBe("");
		expect(seen).toEqual([
			{ kind: "linear", sessionId: "issue-1", shared: true },
		]);
		expect(reads).toEqual([]);
		expect(o.secrets.size).toBe(0);
		expect(o.execs.at(-1)).toEqual({
			argv: ["bash", "-lc", "printenv GH_TOKEN"],
			timeout: 600,
		});
		expect(bash.description).not.toContain("/connections");
	});

	it("keeps the User Connection token for a private Integration Session and never calls the shared resolver", async () => {
		const { o, as, stdout, stored, serverId, server, connections } =
			await gitHost();
		const run = memoryRun({
			transcript: { messages: [] },
			turn: {} as Turn,
			orrery: o.client,
			connections,
			integration: {
				kind: "github",
				sessionId: "acme/web#7",
				shared: false,
			},
		}).run;
		let resolved = 0;
		const cleanups: (() => Promise<void>)[] = [];
		const bash = sandboxTools(run, [], {
			mcpServers: { [serverId]: server },
			fetch: as.fetch,
			sessionGit: async () => {
				resolved++;
				return {
					git,
					token: "ghs_should_not_be_used",
					expiresAt: Date.now() + 3_600_000,
				};
			},
			onCleanup: (cleanup) => cleanups.push(cleanup),
		}).find((t) => t.name === "bash") as AgentTool;

		const token = (await stored())?.tokens?.access_token ?? "";
		expect(token).toStartWith("ghu_");
		expect(await stdout(bash, "printenv GH_TOKEN")).toBe(token);
		expect(resolved).toBe(0);
		expect(cleanups).toHaveLength(0);
		expect([...o.secrets.values()]).toEqual([token]);
		expect(JSON.stringify(o.execs)).not.toContain("ghs_should_not_be_used");
		expect(JSON.stringify(o.execs)).not.toContain(token);
		expect(bash.description).toContain("/connections");
	});

	it("caches the App token for these Sandbox tools until shortly before it expires", async () => {
		const { o, as, stdout, serverId, server, connections, puts } =
			await gitHost();
		const start = 1_800_000_000_000;
		const clock = spyOn(Date, "now").mockReturnValue(start);
		try {
			let calls = 0;
			const tokens = ["ghs_first", "ghs_second"];
			const sessionGit = async () => {
				const i = calls++;
				return {
					git,
					token: tokens[i] as string,
					expiresAt: start + (i === 0 ? 30 : 90) * 60_000,
				};
			};
			const run = memoryRun({
				transcript: { messages: [] },
				turn: {} as Turn,
				orrery: o.client,
				connections,
				integration: {
					kind: "github",
					sessionId: "acme/web#8",
					shared: true,
				},
			}).run;
			const bash = sandboxTools(run, [], {
				mcpServers: { [serverId]: server },
				fetch: as.fetch,
				sessionGit,
			}).find((t) => t.name === "bash") as AgentTool;

			// half an hour left is still cached, though it is inside the User Connection's hour margin
			expect(await stdout(bash, "printenv GH_TOKEN")).toBe("ghs_first");
			expect(await stdout(bash, "printenv GH_TOKEN")).toBe("ghs_first");
			expect(calls).toBe(1);
			expect(puts()).toHaveLength(1);

			clock.mockReturnValue(start + 30 * 60_000 - 5 * 60_000 + 1);
			expect(await stdout(bash, "printenv GH_TOKEN")).toBe("ghs_second");
			expect(calls).toBe(2);
			expect(puts()).toHaveLength(2);
		} finally {
			clock.mockRestore();
		}
	});

	it("runs the command unauthenticated and logs when GitHub refuses the narrowed token", async () => {
		const { o, as, stdout, serverId, server, connections } = await gitHost();
		const errors = spyOn(console, "error").mockImplementation(() => {});
		try {
			let calls = 0;
			const run = memoryRun({
				transcript: { messages: [] },
				turn: {} as Turn,
				orrery: o.client,
				connections,
				integration: {
					kind: "github",
					sessionId: "acme/web#10",
					shared: true,
				},
			}).run;
			const bash = sandboxTools(run, [], {
				mcpServers: { [serverId]: server },
				fetch: as.fetch,
				sessionGit: async () => {
					calls++;
					throw new Error(
						"GitHub's POST /app/installations/678/access_tokens answered 422: permissions not granted",
					);
				},
			}).find((t) => t.name === "bash") as AgentTool;

			expect(await stdout(bash, "printenv GH_TOKEN")).toBe("");
			expect(calls).toBe(1);
			expect(errors).toHaveBeenCalled();
			expect(o.secrets.size).toBe(0);
			expect(o.execs.at(-1)).toEqual({
				argv: ["bash", "-lc", "printenv GH_TOKEN"],
				timeout: 600,
			});
			// the next command tries to mint one again
			await stdout(bash, "true");
			expect(calls).toBe(2);
		} finally {
			errors.mockRestore();
		}
	});
});

describe("bash's time limit", () => {
	const bashIn = (o: ReturnType<typeof memoryOrrery>) =>
		sandboxTools(
			memoryRun({
				transcript: { messages: [] },
				turn: {} as Turn,
				orrery: o.client,
			}).run,
			[],
			{ mcpServers: {} },
		).find((t) => t.name === "bash") as AgentTool;
	const text = (r: Awaited<ReturnType<AgentTool["execute"]>>) =>
		r.content.map((c) => (c.type === "text" ? c.text : "")).join("");

	it("stops a command after 10 minutes unless the Agent names a longer timeout, up to an hour", async () => {
		const o = memoryOrrery();
		const bash = bashIn(o);
		await bash.execute("1", { command: "ls" });
		await bash.execute("2", { command: "make", timeout: 3600 });
		expect(o.execs.map((e) => e.timeout)).toEqual([600, 3600]);
		expect(
			(bash.parameters as { properties: { timeout: { maximum: number } } })
				.properties.timeout.maximum,
		).toBe(3600);
	});

	it("tells the Agent a command ran out of time, with what it printed until then", async () => {
		const o = memoryOrrery({
			exec: () => ({ cause: "timed_out", stdout: "loaded 40000 rows\n" }),
		});
		const out = text(await bashIn(o).execute("1", { command: "load" }));
		expect(out).toContain("stopped after 600 seconds");
		expect(out).toContain("loaded 40000 rows");
	});
});
