import type { SerializedTaskReference } from "@modelcontextprotocol/ext-tasks/client";
import { describe, expect, it, vi } from "vitest";
import {
	callPersonalMcpOperation,
	controlledFetch,
	isPublicAddress,
	type McpServices,
	openMcpTools,
	parsePersonalMcpPolicy,
	personalMcpToolName,
	personalMcpTools,
	personalOperationAccess,
	personalOperationDigest,
	personalParametersMatch,
	personalUrlProblem,
	probePersonalMcpServer,
} from "./index.ts";
import { connectMcpServer, pollMcpTask } from "./mcp.ts";
import {
	finishConnection,
	revokeConnection,
	startConnection,
} from "./oauth.ts";
import {
	type FakeTool,
	fakeAuthorizationServer,
	fakeMcpServer,
	type McpEra,
	memoryConnections,
} from "./testing.ts";

type Fake = ReturnType<typeof fakeMcpServer>;
const fakeServer = (tools: FakeTool[], era?: McpEra) =>
	fakeMcpServer({ tools, era });
/** One fetch for several fake MCP Servers, each reached at https://{id}.example.com/mcp. */
const route =
	(fakes: Record<string, Fake>) => (input: string | URL, init?: RequestInit) =>
		fakes[new URL(input).hostname.split(".")[0]].fetch(input, init);

const server = (id: string) => ({
	name: id,
	url: `https://${id}.example.com/mcp`,
	headers: {},
});
const config = (...ids: string[]) =>
	({
		tools: {},
		mcpServers: Object.fromEntries(ids.map((id) => [id, server(id)])),
	}) as McpServices;

const echo: FakeTool = {
	name: "echo",
	inputSchema: { type: "object" },
	call: ({ text }) => ({ content: [{ type: "text", text: String(text) }] }),
};
const never = new AbortController().signal;

describe("openMcpTools with MCP Servers", () => {
	describe("a per-User OAuth MCP Server", () => {
		const connected = (
			store: ReturnType<typeof memoryConnections>,
			user: string,
		) =>
			store.saveConnection(user, "github", {
				tokens: { access_token: `token-of-${user}`, token_type: "Bearer" },
				issuer: "https://as.example.com",
			});
		const open = (
			fakes: Record<string, Fake>,
			connections: ReturnType<typeof memoryConnections>,
			userId?: string,
		) => {
			const services = config("wiki", "github");
			services.mcpServers.github.auth = "oauth";
			return openMcpTools(services, ["mcp:wiki", "mcp:github"], {
				signal: never,
				fetch: route(fakes),
				userId,
				connections,
			});
		};

		it("offers its Tools when the Run's User is connected, sending their own token, and leaves shared ones as they were", async () => {
			const fakes = { wiki: fakeServer([echo]), github: fakeServer([echo]) };
			const connections = memoryConnections();
			await connected(connections, "ada");
			await connected(connections, "bob");
			const { tools, close } = await open(fakes, connections, "ada");
			expect(tools.map((t) => t.name).sort()).toEqual([
				"github__echo",
				"wiki__echo",
			]);
			await tools.find((t) => t.name === "github__echo")?.execute("1", {});
			expect(
				new Set(
					fakes.github.requests.map((r) => r.headers.get("authorization")),
				),
			).toEqual(new Set(["Bearer token-of-ada"]));
			expect(fakes.wiki.requests[0].headers.get("authorization")).toBeNull();
			await close();
		});

		it("leaves it out, without connecting or an error, when the User has no usable Connection", async () => {
			const errors = vi.spyOn(console, "error").mockImplementation(() => {});
			const connections = memoryConnections();
			const stored = {
				tokens: { access_token: "t", token_type: "Bearer" },
				issuer: "https://as.example.com",
				scope: null,
				connectedAt: new Date(),
			};
			connections.connections.set("needs github", {
				...stored,
				status: "needs_reconnect",
			});
			// tokens sealed with another key
			connections.connections.set("other-key github", {
				...stored,
				tokens: undefined,
				status: "connected",
			});
			for (const userId of [undefined, "nobody", "needs", "other-key"]) {
				const fakes = { wiki: fakeServer([echo]), github: fakeServer([echo]) };
				const { tools, close } = await open(fakes, connections, userId);
				expect(tools.map((t) => t.name)).toEqual(["wiki__echo"]);
				expect(fakes.github.requests).toEqual([]);
				await close();
			}
			expect(errors).not.toHaveBeenCalled();
			errors.mockRestore();
		});
	});

	it("offers the Tools of allowed, available MCP Servers, prefixed with the server id and cleaned up", async () => {
		const fakes = {
			github: fakeServer([
				{
					name: "search.issues",
					title: "Search issues",
					description: "Find issues",
					inputSchema: {
						type: "object",
						properties: { q: { type: "string" } },
					},
				},
				{ name: `long${"x".repeat(80)}`, inputSchema: { type: "object" } },
			]),
			wiki: fakeServer([echo]),
			other: fakeServer([echo]),
		};
		const { tools, close } = await openMcpTools(
			config("github", "wiki", "other"),
			["search", "mcp:github", "mcp:wiki", "mcp:gone"],
			{
				signal: never,
				fetch: route(fakes),
			},
		);
		expect(
			tools.map(({ name, label, description, parameters }) => ({
				name,
				label,
				description,
				parameters,
			})),
		).toEqual([
			{
				name: "github__search_issues",
				label: "Search issues",
				description: "Find issues",
				parameters: {
					type: "object",
					properties: { q: { type: "string" } },
				} as never,
			},
			{
				name: `github__long${"x".repeat(52)}`,
				label: `long${"x".repeat(80)}`,
				description: `long${"x".repeat(80)}`,
				parameters: { type: "object", properties: {} } as never,
			},
			{
				name: "wiki__echo",
				label: "echo",
				description: "echo",
				parameters: { type: "object", properties: {} } as never,
			},
		]);
		await close();
	});

	it("offers only the first of Tools whose names end up the same, so the Run still works", async () => {
		const fake = fakeServer([
			{ ...echo, name: "a.b" },
			{ ...echo, name: "a_b", call: () => ({ content: [] }) },
		]);
		const { tools, close } = await openMcpTools(config("s"), ["mcp:s"], {
			signal: never,
			fetch: fake.fetch,
		});
		expect(tools.map((t) => [t.name, t.label])).toEqual([["s__a_b", "a.b"]]);
		await close();
	});

	it("returns text and images, cutting long text with a notice", async () => {
		const fake = fakeServer([
			{
				name: "shot",
				inputSchema: { type: "object" },
				call: () => ({
					content: [
						{ type: "text", text: "a".repeat(60_000) },
						{ type: "image", data: "aGk=", mimeType: "image/png" },
					],
				}),
			},
		]);
		const { tools, close } = await openMcpTools(config("s"), ["mcp:s"], {
			signal: never,
			fetch: fake.fetch,
		});
		const result = await tools[0].execute("1", {}, never);
		expect(result.isError).toBe(false);
		expect(result.content).toEqual([
			{
				type: "text",
				text: `${"a".repeat(50_000)}\n\n[The result was cut off here.]`,
			},
			{ type: "image", data: "aGk=", mimeType: "image/png" },
		]);
		await close();
	});

	it("reports an MCP Tool's own error as a Tool error", async () => {
		const fake = fakeServer([
			{
				name: "fail",
				inputSchema: { type: "object" },
				call: () => ({
					content: [{ type: "text", text: "no such repo" }],
					isError: true,
				}),
			},
		]);
		const { tools, close } = await openMcpTools(config("s"), ["mcp:s"], {
			signal: never,
			fetch: fake.fetch,
		});
		const result = await tools[0].execute("1", {}, never);
		expect(result).toMatchObject({
			isError: true,
			content: [{ type: "text", text: "no such repo" }],
		});
		await close();
	});

	it("reports a rate-limited call as a retryable ProviderError, and marks read-only Tools idempotent", async () => {
		const fake = fakeServer([{ ...echo, annotations: { readOnlyHint: true } }]);
		const { tools, close } = await openMcpTools(config("s"), ["mcp:s"], {
			signal: never,
			fetch: fake.fetch,
		});
		expect(tools[0].idempotent).toBe(true);
		fake.status = 429;
		await expect(tools[0].execute("1", {}, never)).rejects.toMatchObject({
			name: "ProviderError",
			retryable: true,
		});
		await close();
	});

	it("leaves a Tool that says nothing about retrying not idempotent", async () => {
		const fake = fakeServer([echo]);
		const { tools, close } = await openMcpTools(config("s"), ["mcp:s"], {
			signal: never,
			fetch: fake.fetch,
		});
		expect(tools[0].idempotent).toBe(false);
		await close();
	});

	it("skips an MCP Server it cannot reach, and the others still work", async () => {
		const up = fakeServer([echo]);
		const down = fakeServer([echo]);
		down.down = true;
		const { tools, close } = await openMcpTools(
			config("down", "up"),
			["mcp:down", "mcp:up"],
			{ signal: never, fetch: route({ down, up }), timeoutMs: 50 },
		);
		expect(tools.map((t) => t.name)).toEqual(["up__echo"]);
		const result = await tools[0].execute("1", { text: "hi" }, never);
		expect(result.content).toEqual([{ type: "text", text: "hi" }]);
		await close();
	});

	it.each<McpEra>(["legacy", "dual", "modern"])(
		"calls the Tools of a %s server",
		async (era) => {
			const fake = fakeServer([echo], era);
			const { tools, close } = await openMcpTools(config("s"), ["mcp:s"], {
				signal: never,
				fetch: fake.fetch,
			});
			const result = await tools[0].execute("1", { text: "hi" }, never);
			expect(result).toMatchObject({
				isError: false,
				content: [{ type: "text", text: "hi" }],
			});
			await close();
		},
	);

	it("fails a call whose service asks for more input, saying Orqestra does not support that", async () => {
		const fake = fakeServer(
			[
				{
					name: "ask",
					inputSchema: { type: "object" },
					call: () => ({ inputRequired: true }),
				},
			],
			"modern",
		);
		const { tools, close } = await openMcpTools(config("s"), ["mcp:s"], {
			signal: never,
			fetch: fake.fetch,
		});
		await expect(tools[0].execute("1", {}, never)).rejects.toThrow(
			"This service asked for more input, which Orqestra does not support.",
		);
		await close();
	});

	it("stops connecting when the Run stops", async () => {
		const fake = fakeServer([echo]);
		fake.delayMs = 10_000; // listening, but never answers
		const stop = new AbortController();
		const connecting = openMcpTools(config("s"), ["mcp:s"], {
			signal: stop.signal,
			fetch: fake.fetch,
		});
		setTimeout(() => stop.abort(new Error("stopped")), 10);
		const { tools, close } = await connecting;
		expect(tools).toEqual([]);
		await close();
	}, 1000);

	it("ends a call when the Run stops", async () => {
		const fake = fakeServer([
			{
				name: "hang",
				inputSchema: { type: "object" },
				call: () => new Promise(() => {}),
			},
		]);
		const { tools, close } = await openMcpTools(config("s"), ["mcp:s"], {
			signal: never,
			fetch: fake.fetch,
		});
		const stop = new AbortController();
		const call = tools[0].execute("1", {}, stop.signal);
		stop.abort(new Error("stopped"));
		await expect(call).rejects.toThrow();
		await close();
	});

	it("ends a call that takes too long", async () => {
		const fake = fakeServer([
			{
				name: "hang",
				inputSchema: { type: "object" },
				call: () => new Promise(() => {}),
			},
		]);
		const { tools, close } = await openMcpTools(config("s"), ["mcp:s"], {
			signal: never,
			fetch: fake.fetch,
			timeoutMs: 50,
		});
		await expect(tools[0].execute("1", {}, never)).rejects.toThrow(/time/i);
		await close();
	});

	it("closes every connection when done, ending calls still under way", async () => {
		const hang: FakeTool = {
			name: "hang",
			inputSchema: { type: "object" },
			call: () => new Promise(() => {}),
		};
		const { tools, close } = await openMcpTools(
			config("a", "b"),
			["mcp:a", "mcp:b"],
			{
				signal: never,
				fetch: route({ a: fakeServer([hang]), b: fakeServer([hang]) }),
			},
		);
		const calls = tools.map((t) => t.execute("1", {}, never));
		await close();
		for (const call of calls) await expect(call).rejects.toThrow();
	});
});

describe("a Connection's tokens as a Run uses them", () => {
	const github = {
		...server("github"),
		auth: "oauth" as const,
	};
	/** Ada connected to github through its authorization server; `answer` may answer an MCP request before the server does. */
	async function connected(
		answer: (init?: RequestInit) => Response | undefined = () => undefined,
	) {
		const as = fakeAuthorizationServer({ resource: github.url });
		const mcp = as.guard(fakeServer([echo]).fetch);
		const fetch = async (input: string | URL, init?: RequestInit) =>
			new URL(input).hostname === "github.example.com"
				? (answer(init) ?? mcp(input, init))
				: as.fetch(input, init);
		const connections = memoryConnections();
		const context = {
			userId: "ada",
			serverId: "github",
			server: github,
			store: connections,
			orqestraUrl: "http://localhost:3000",
			fetch,
		};
		const started = await startConnection(context);
		if (!("url" in started)) throw new Error(started.detail);
		await finishConnection(
			{ ...context, server: async () => github },
			as.authorize(started.url),
		);
		const open = () =>
			openMcpTools(
				{ tools: {}, mcpServers: { github } } as McpServices,
				["mcp:github"],
				{ signal: never, fetch, userId: "ada", connections },
			);
		const status = async () =>
			(await connections.connection("ada", "github"))?.status;
		return { as, connections, open, status };
	}

	it("refreshes an expired token after the 401 and keeps the new one; the call goes through", async () => {
		const { as, connections, open } = await connected();
		const { tools, close } = await open();
		as.accessTokens.clear();
		const result = await tools[0].execute("1", { text: "hi" }, never);
		expect(result.content).toEqual([{ type: "text", text: "hi" }]);
		expect(as.refreshed).toBe(1);
		const saved = await connections.connection("ada", "github");
		expect(saved?.status).toBe("connected");
		expect(as.accessTokens.has(saved?.tokens?.access_token ?? "")).toBe(true);
		await close();
	});

	it("fails the call when the refresh token is refused, and the Connection needs reconnecting: the next Run goes without it", async () => {
		const { as, open, status } = await connected();
		const { tools, close } = await open();
		as.accessTokens.clear();
		as.refreshTokens.clear();
		await expect(
			tools[0].execute("1", { text: "hi" }, never),
		).rejects.toThrow();
		expect(await status()).toBe("needs_reconnect");
		await close();
		const next = await open();
		expect(next.tools).toEqual([]);
		await next.close();
	});

	it("leaves the Connection needing reconnecting when GitHub refuses the refresh token with HTTP 200", async () => {
		const { as, open, status } = await connected();
		const { tools, close } = await open();
		as.github = true;
		as.accessTokens.clear();
		as.refreshTokens.clear();
		await expect(
			tools[0].execute("1", { text: "hi" }, never),
		).rejects.toThrow();
		expect(await status()).toBe("needs_reconnect");
		await close();
	});

	it("drops the Client it registered when the authorization server no longer knows it", async () => {
		const { as, connections, open, status } = await connected();
		expect(await connections.registeredClient("github")).toBeDefined();
		const { tools, close } = await open();
		as.accessTokens.clear();
		as.rejectClients = true;
		await expect(
			tools[0].execute("1", { text: "hi" }, never),
		).rejects.toThrow();
		expect(await status()).toBe("needs_reconnect");
		expect(await connections.registeredClient("github")).toBeUndefined();
		await close();
	});

	it("fails only the call when the server wants a wider scope, the Connection stays connected", async () => {
		let stepUp = false;
		const { as, open, status } = await connected((init) =>
			stepUp && String(init?.body).includes('"tools/call"')
				? new Response(null, {
						status: 403,
						headers: {
							"www-authenticate":
								'Bearer error="insufficient_scope", scope="repo admin"',
						},
					})
				: undefined,
		);
		const { tools, close } = await open();
		stepUp = true;
		await expect(
			tools[0].execute("1", { text: "hi" }, never),
		).rejects.toThrow();
		expect(await status()).toBe("connected");
		expect(as.refreshed).toBe(0);
		await close();
	});
});

describe("an MCP Server that names its authorization server and token header", () => {
	// mcp.linear.app's metadata names its own authorization server (as.example.com); the token comes from the vendor's (auth.example.com)
	const authorization = {
		issuer: "https://auth.example.com",
		authorizationEndpoint: "https://auth.example.com/authorize",
		tokenEndpoint: "https://auth.example.com/token",
		revocationEndpoint: "https://auth.example.com/revoke",
		scope: "read,write",
	};
	const linear = {
		...server("linear"),
		auth: "oauth" as const,
		oauthClient: { client_id: "orqestra", client_secret: "s3cret" },
		authorization,
	};
	/** Ada starting to connect to linear; `fetched` lists every URL requested. */
	async function connecting() {
		const as = fakeAuthorizationServer({ resource: linear.url });
		const mcp = as.guard(fakeServer([echo]).fetch);
		const fetched: string[] = [];
		const fetch = async (input: string | URL, init?: RequestInit) => {
			fetched.push(String(input));
			return new URL(input).hostname === "linear.example.com"
				? mcp(input, init)
				: as.fetch(input, init);
		};
		const connections = memoryConnections();
		const context = {
			userId: "ada",
			serverId: "linear",
			server: linear,
			store: connections,
			orqestraUrl: "http://localhost:3000",
			fetch,
		};
		const started = await startConnection(context);
		if (!("url" in started)) throw new Error(started.detail);
		const finish = (query: URLSearchParams) =>
			finishConnection({ ...context, server: async () => linear }, query);
		return { as, fetch, fetched, connections, url: started.url, finish };
	}

	it("connects through it, refreshes an expired token at its token endpoint and revokes at its revocation endpoint, never discovering", async () => {
		const { as, fetch, fetched, connections, url, finish } = await connecting();
		const asked = new URL(url);
		expect(asked.origin + asked.pathname).toBe(
			authorization.authorizationEndpoint,
		);
		expect(asked.searchParams.get("scope")).toBe("read,write");
		expect(asked.searchParams.get("client_id")).toBe("orqestra");
		expect(asked.searchParams.has("resource")).toBe(false);
		expect(await finish(as.authorize(url))).toEqual({ serverId: "linear" });
		const connected = await connections.connection("ada", "linear");
		expect(connected).toMatchObject({
			issuer: authorization.issuer,
			status: "connected",
		});

		const { tools, close } = await openMcpTools(
			{ mcpServers: { linear } },
			["mcp:linear"],
			{ signal: never, fetch, userId: "ada", connections },
		);
		as.accessTokens.clear();
		const result = await tools[0].execute("1", { text: "hi" }, never);
		expect(result.content).toEqual([{ type: "text", text: "hi" }]);
		expect(as.refreshed).toBe(1);
		await close();

		const refreshed = await connections.connection("ada", "linear");
		await revokeConnection(
			{
				tokens: refreshed?.tokens ?? { access_token: "", token_type: "" },
				issuer: authorization.issuer,
			},
			{ oauthClients: [linear.oauthClient], authorization },
			fetch,
		);
		expect(as.revoked).toEqual([
			{
				token: refreshed?.tokens?.refresh_token,
				hint: "refresh_token",
				clientId: "orqestra",
			},
		]);
		expect(fetched.filter((u) => u.includes("/.well-known/"))).toEqual([]);
		expect(
			fetched.filter((u) => u.startsWith("https://as.example.com")),
		).toEqual([]);
	});

	it("refuses a token from another issuer: at the callback, and on refresh", async () => {
		const { as, fetch, connections, url, finish } = await connecting();
		const query = as.authorize(url);
		query.set("iss", "https://as.example.com");
		expect(await finish(query)).toEqual({
			serverId: "linear",
			error: "issuer_mismatch",
		});
		expect(await connections.connection("ada", "linear")).toBeUndefined();

		// made before the server named its authorization server
		await connections.saveConnection("ada", "linear", {
			tokens: {
				access_token: "old",
				token_type: "Bearer",
				refresh_token: "old-refresh",
				client_id: "orqestra",
			},
			issuer: "https://as.example.com",
		});
		const { tools, close } = await openMcpTools(
			{ mcpServers: { linear } },
			["mcp:linear"],
			{ signal: never, fetch, userId: "ada", connections },
		);
		expect(tools).toEqual([]);
		await close();
		expect(as.refreshed).toBe(0);
		expect((await connections.connection("ada", "linear"))?.status).toBe(
			"needs_reconnect",
		);
	});

	it("sends the token bare in the header it names, and no Authorization header", async () => {
		const feishu = {
			...server("feishu"),
			auth: "oauth" as const,
			tokenHeader: "X-Lark-MCP-UAT",
		};
		const fake = fakeServer([echo]);
		const connections = memoryConnections();
		await connections.saveConnection("ada", "feishu", {
			tokens: { access_token: "u-ada", token_type: "Bearer" },
			issuer: "https://accounts.feishu.cn",
		});
		const { tools, close } = await openMcpTools(
			{ mcpServers: { feishu } },
			["mcp:feishu"],
			{ signal: never, fetch: fake.fetch, userId: "ada", connections },
		);
		await tools[0].execute("1", { text: "hi" }, never);
		expect(fake.requests.length).toBeGreaterThan(0);
		for (const r of fake.requests) {
			expect(r.headers.get("x-lark-mcp-uat")).toBe("u-ada");
			expect(r.headers.get("authorization")).toBeNull();
		}
		await close();
	});
});

describe("connectMcpServer and the Tasks extension", () => {
	it("hands a task off, then looks it up once per resume, with the server's headers", async () => {
		const fake = fakeMcpServer({
			era: "modern",
			tools: [
				{
					name: "slow",
					inputSchema: { type: "object" },
					call: () => ({ task: { status: "working", pollIntervalMs: 10 } }),
				},
			],
		});
		const connect = () =>
			connectMcpServer(
				"https://s.example.com/mcp",
				{ headers: { Authorization: "Bearer s3cret" } },
				{ signal: never, timeoutMs: 1000, fetch: fake.fetch },
			);
		const gets = () => fake.requests.filter((r) => r.method === "tasks/get");

		const run = await connect();
		const started = await run.session.callTool("slow", {});
		if (started.kind !== "task") throw new Error("expected a task");
		let reference: SerializedTaskReference | undefined;
		await started.handoff((r) => {
			reference = r;
		});
		await started.result(); // settles once handed off, so closing does not cancel it
		await run.close();
		const handedOff = reference;
		if (!handedOff) throw new Error("expected a reference");

		const poll = async () => {
			const job = await connect();
			const resumed = await job.session.resumeTask(handedOff);
			const first = await resumed.updates()[Symbol.asyncIterator]().next();
			const outcome =
				first.value?.type === "task" && first.value.task.status !== "working"
					? await resumed.result()
					: undefined;
			await resumed.detach();
			await resumed.result();
			await job.close();
			return { first: first.value, outcome };
		};
		expect((await poll()).first).toMatchObject({
			type: "task",
			task: { status: "working", suggestedPollIntervalMs: 10 },
		});
		await new Promise((r) => setTimeout(r, 50)); // several poll intervals
		expect(gets()).toHaveLength(1);

		Object.assign(fake.tasks.get("task-1") ?? {}, {
			status: "completed",
			result: { content: [{ type: "text", text: "done" }] },
		});
		expect((await poll()).outcome).toMatchObject({
			status: "completed",
			result: { content: [{ type: "text", text: "done" }] },
		});
		expect(gets()).toHaveLength(2);
		expect(fake.requests.map((r) => r.method)).not.toContain("tasks/cancel");
		for (const r of fake.requests)
			expect(r.headers.get("authorization")).toBe("Bearer s3cret");
	});
});

describe("openMcpTools with Background Calls", () => {
	type Started = Parameters<
		NonNullable<Parameters<typeof openMcpTools>[2]["backgroundCall"]>
	>[0];
	const started: Started[] = [];
	const backgroundCall = async (call: Started) => {
		started.push(call);
		return {
			content: [{ type: "text" as const, text: "in the background" }],
			details: { backgroundCall: "bc-1" },
		};
	};
	const declaresTasks = (r: Fake["requests"][number]) =>
		JSON.stringify(r.params?._meta ?? {}).includes(
			"io.modelcontextprotocol/tasks",
		);

	it.each(["legacy", "dual", "modern"] as const)(
		"answers an immediate result as before on a %s server",
		async (era) => {
			const fake = fakeServer([echo], era);
			const { tools, close } = await openMcpTools(config("s"), ["mcp:s"], {
				signal: never,
				fetch: fake.fetch,
				backgroundCall,
			});
			const result = await tools[0].execute("1", { text: "hi" }, never);
			expect(result).toMatchObject({
				content: [{ type: "text", text: "hi" }],
				isError: false,
			});
			await close();
		},
	);

	it("declares the Tasks extension on every Tool call, and not without a way to start a Background Call", async () => {
		const fake = fakeServer([echo], "modern");
		for (const withCallback of [true, false]) {
			const { tools, close } = await openMcpTools(config("s"), ["mcp:s"], {
				signal: never,
				fetch: fake.fetch,
				backgroundCall: withCallback ? backgroundCall : undefined,
			});
			await tools[0].execute("1", { text: "hi" }, never);
			await close();
		}
		const calls = fake.requests.filter((r) => r.method === "tools/call");
		expect(calls.map(declaresTasks)).toEqual([true, false]);
	});

	it("hands a call the server puts in the background to the Background Call, and leaves the task running when it closes", async () => {
		started.length = 0;
		const fake = fakeServer(
			[
				{
					name: "slow",
					inputSchema: { type: "object" },
					call: () => ({ task: { status: "working" } }),
				},
			],
			"modern",
		);
		const { tools, close } = await openMcpTools(config("s"), ["mcp:s"], {
			signal: never,
			fetch: fake.fetch,
			backgroundCall,
		});
		const result = await tools[0].execute("call-7", {}, never);
		await close();
		expect(result).toMatchObject({
			content: [{ type: "text", text: "in the background" }],
			details: { backgroundCall: "bc-1" },
		});
		expect(started).toEqual([
			{
				toolCallId: "call-7",
				serverId: "s",
				toolName: "slow",
				reference: expect.objectContaining({ taskId: "task-1" }),
			},
		]);
		const methods = fake.requests.map((r) => r.method);
		expect(methods).not.toContain("tasks/cancel");
		expect(methods).not.toContain("tasks/get");
	});

	it("polls a handed-off task once per look, and gets its result as an immediate one would be, even after its server moved", async () => {
		started.length = 0;
		const fake = fakeServer(
			[
				{
					name: "slow",
					inputSchema: { type: "object" },
					call: () => ({ task: { status: "working", pollIntervalMs: 5000 } }),
				},
			],
			"modern",
		);
		const { tools, close } = await openMcpTools(config("s"), ["mcp:s"], {
			signal: never,
			fetch: fake.fetch,
			backgroundCall,
		});
		await tools[0].execute("1", {}, never);
		await close();
		const moved = { ...server("s"), url: "https://s.example.com/v2/mcp" };
		const poll = () =>
			pollMcpTask(moved, started[0].reference, {
				fetch: fake.fetch,
				timeoutMs: 1000,
			});

		expect(await poll()).toEqual({ status: "working", pollIntervalMs: 5000 });
		Object.assign(fake.tasks.get("task-1") ?? {}, {
			status: "completed",
			result: {
				content: [{ type: "text", text: "x".repeat(100_000) }],
				isError: true,
			},
		});
		const done = await poll();
		expect(done).toMatchObject({ status: "completed", isError: true });
		const text = done.status === "completed" ? done.content[0] : undefined;
		expect(text?.type === "text" && text.text.length).toBeLessThan(100_000);
		expect(fake.requests.filter((r) => r.method === "tasks/get")).toHaveLength(
			2,
		);
		expect(fake.requests.map((r) => r.method)).not.toContain("tasks/cancel");
	});

	it("fails a call whose service asks for more input, as without Background Calls", async () => {
		const fake = fakeServer(
			[
				{
					name: "ask",
					inputSchema: { type: "object" },
					call: () => ({ inputRequired: true }),
				},
			],
			"modern",
		);
		const { tools, close } = await openMcpTools(config("s"), ["mcp:s"], {
			signal: never,
			fetch: fake.fetch,
			backgroundCall,
		});
		await expect(tools[0].execute("1", {}, never)).rejects.toThrow(
			"This service asked for more input, which Orqestra does not support.",
		);
		await close();
	});
});

describe("personal MCP outbound transport", () => {
	const lookup = async () => [{ address: "93.184.216.34", family: 4 as const }];

	it("allows only public unicast addresses, including IPv4-mapped IPv6", () => {
		for (const address of [
			"93.184.216.34",
			"2606:2800:220:1:248:1893:25c8:1946",
		])
			expect(isPublicAddress(address)).toBe(true);
		for (const address of [
			"127.0.0.1",
			"10.1.2.3",
			"172.16.0.1",
			"192.168.1.1",
			"100.64.0.1",
			"169.254.169.254",
			"0.0.0.0",
			"224.0.0.1",
			"::1",
			"::",
			"fc00::1",
			"fe80::1",
			"ff02::1",
			"::ffff:127.0.0.1",
		])
			expect(isPublicAddress(address)).toBe(false);
	});

	it("rejects non-HTTPS URLs, credentials in URLs and reserved names without resolving or fetching", async () => {
		for (const url of [
			"http://mcp.example.com/mcp",
			"https://user:pass@mcp.example.com/mcp",
			"ftp://mcp.example.com/mcp",
		])
			expect(personalUrlProblem(url)).toBe("url_invalid");
		for (const url of [
			"https://127.0.0.1/mcp",
			"https://[::1]/mcp",
			"https://169.254.169.254/mcp",
			"https://localhost/mcp",
			"https://metadata.google.internal/latest",
		])
			expect(personalUrlProblem(url)).toBe("url_forbidden");

		let calls = 0;
		const fetch = async () => {
			calls++;
			return new Response("ok");
		};
		await expect(
			controlledFetch({ fetch, lookup })("http://mcp.example.com/mcp"),
		).rejects.toMatchObject({ reason: "url_invalid" });
		await expect(
			controlledFetch({ fetch, lookup })("https://127.0.0.1/mcp"),
		).rejects.toMatchObject({ reason: "url_forbidden" });
		expect(calls).toBe(0);
	});

	it("refuses a hostname when any resolved address is private, and re-checks on every request", async () => {
		let calls = 0;
		const fetch = async () => {
			calls++;
			return new Response("ok");
		};
		const mixed = async () => [
			{ address: "93.184.216.34", family: 4 as const },
			{ address: "10.0.0.5", family: 4 as const },
		];
		await expect(
			controlledFetch({ fetch, lookup: mixed })("https://mcp.example.com/mcp"),
		).rejects.toMatchObject({ reason: "url_forbidden" });
		expect(calls).toBe(0);

		let address = "93.184.216.34";
		const changing = async () => [{ address, family: 4 as const }];
		const transport = controlledFetch({ fetch, lookup: changing });
		await expect(
			transport("https://mcp.example.com/mcp"),
		).resolves.toBeInstanceOf(Response);
		address = "10.0.0.5";
		await expect(
			transport("https://mcp.example.com/mcp"),
		).rejects.toMatchObject({
			reason: "url_forbidden",
		});
		expect(calls).toBe(1);
	});

	it("re-validates redirects and never forwards credentials across origins", async () => {
		const calls: string[] = [];
		const fetch = async (input: string | URL) => {
			calls.push(String(input));
			if (String(input).endsWith("/start"))
				return new Response(null, {
					status: 302,
					headers: { location: "/next" },
				});
			return new Response("ok");
		};
		const transport = controlledFetch({
			fetch,
			lookup,
			credentialOrigin: "https://mcp.example.com",
		});
		const response = await transport("https://mcp.example.com/start", {
			headers: { Authorization: "Bearer secret" },
		});
		expect(await response.text()).toBe("ok");
		expect(calls).toEqual([
			"https://mcp.example.com/start",
			"https://mcp.example.com/next",
		]);

		calls.length = 0;
		const crossOrigin = async (input: string | URL) => {
			calls.push(String(input));
			return new Response(null, {
				status: 302,
				headers: { location: "https://other.example.com/mcp" },
			});
		};
		await expect(
			controlledFetch({
				fetch: crossOrigin,
				lookup,
				credentialOrigin: "https://mcp.example.com",
			})("https://mcp.example.com/mcp", {
				headers: { Authorization: "Bearer secret" },
			}),
		).rejects.toMatchObject({ reason: "redirect_blocked" });
		expect(calls).toEqual(["https://mcp.example.com/mcp"]);

		// a cross-origin redirect never forwards a request body, even without an Authorization header (OAuth token/revocation)
		calls.length = 0;
		for (const status of [307, 308] as const) {
			await expect(
				controlledFetch({
					fetch: async (input: string | URL) => {
						calls.push(String(input));
						return new Response(null, {
							status,
							headers: { location: "https://other.example.com/token" },
						});
					},
					lookup,
				})("https://as.example.com/token", {
					method: "POST",
					headers: { "content-type": "application/x-www-form-urlencoded" },
					body: new URLSearchParams({
						grant_type: "refresh_token",
						refresh_token: "secret-refresh",
					}),
				}),
			).rejects.toMatchObject({ reason: "redirect_blocked" });
		}
		expect(calls).toEqual([
			"https://as.example.com/token",
			"https://as.example.com/token",
		]);

		// an unauthenticated metadata/discovery request may follow to another public origin
		calls.length = 0;
		await controlledFetch({
			fetch: async (input: string | URL) => {
				calls.push(String(input));
				return calls.length === 1
					? new Response(null, {
							status: 302,
							headers: { location: "https://as.example.com/meta" },
						})
					: new Response("ok");
			},
			lookup,
		})("https://mcp.example.com/mcp");
		expect(calls).toEqual([
			"https://mcp.example.com/mcp",
			"https://as.example.com/meta",
		]);
	});

	it("blocks a redirect to a private address before requesting it", async () => {
		const calls: string[] = [];
		const fetch = async (input: string | URL) => {
			calls.push(String(input));
			return new Response(null, {
				status: 307,
				headers: { location: "https://127.0.0.1/mcp" },
			});
		};
		await expect(
			controlledFetch({ fetch, lookup })("https://mcp.example.com/mcp"),
		).rejects.toMatchObject({ reason: "url_forbidden" });
		expect(calls).toEqual(["https://mcp.example.com/mcp"]);
	});

	it("bounds the response size", async () => {
		const transport = controlledFetch({
			fetch: async () => new Response("0123456789ABCDEF"),
			lookup,
			maxResponseBytes: 10,
		});
		const response = await transport("https://mcp.example.com/mcp");
		await expect(response.text()).rejects.toThrow();
	});
});

describe("personal MCP discovery", () => {
	const lookup = async () => [{ address: "93.184.216.34", family: 4 as const }];
	const tools = [1, 2, 3].map((n) => ({
		name: `tool_${n}`,
		description: `Tool ${n}`,
		inputSchema: { type: "object" as const },
	}));

	it("lists all pages and stores each Tool's schema without calling any Tool", async () => {
		let called = false;
		const fake = fakeMcpServer({
			pages: [
				[tools[0]],
				[
					{
						...tools[1],
						call: () => {
							called = true;
							return { content: [] };
						},
					},
					tools[2],
				],
			],
		});
		const result = await probePersonalMcpServer(
			{ url: "https://mcp.example.com/mcp", key: "k" },
			{ fetch: fake.fetch, lookup },
		);
		expect(result.status).toBe("connected");
		expect(result.tools.map((t) => t.name)).toEqual([
			"tool_1",
			"tool_2",
			"tool_3",
		]);
		expect(result.tools[0].inputSchema).toEqual({ type: "object" });
		expect(called).toBe(false);
		expect(fake.requests.map((r) => r.method)).not.toContain("tools/call");
		for (const request of fake.requests)
			expect(request.headers.get("authorization")).toBe("Bearer k");
	});

	it("fails instead of returning a partial list on page, Tool or size caps, repeated cursors or timeouts", async () => {
		const pagesFake = fakeMcpServer({ pages: [[tools[0]], [tools[1]]] });
		expect(
			await probePersonalMcpServer(
				{ url: "https://mcp.example.com/mcp" },
				{ fetch: pagesFake.fetch, lookup, maxPages: 1 },
			),
		).toMatchObject({ status: "offline", tools: [] });

		const toolsFake = fakeMcpServer({ tools });
		expect(
			await probePersonalMcpServer(
				{ url: "https://mcp.example.com/mcp" },
				{ fetch: toolsFake.fetch, lookup, maxTools: 2 },
			),
		).toMatchObject({ status: "offline", tools: [] });

		expect(
			await probePersonalMcpServer(
				{ url: "https://mcp.example.com/mcp" },
				{ fetch: toolsFake.fetch, lookup, maxResultBytes: 20 },
			),
		).toMatchObject({ status: "offline", tools: [] });

		const loopFake = fakeMcpServer({ repeatCursor: true, tools: [tools[0]] });
		expect(
			await probePersonalMcpServer(
				{ url: "https://mcp.example.com/mcp" },
				{ fetch: loopFake.fetch, lookup },
			),
		).toMatchObject({ status: "offline", tools: [] });

		const slowFake = fakeMcpServer({ tools });
		slowFake.delayMs = 1_000;
		expect(
			await probePersonalMcpServer(
				{ url: "https://mcp.example.com/mcp" },
				{ fetch: slowFake.fetch, lookup, timeoutMs: 30 },
			),
		).toMatchObject({ status: "offline", tools: [] });
	});

	it("gives up on hanging OAuth discovery metadata within its total timeout", async () => {
		const metadata =
			"https://mcp.example.com/.well-known/oauth-protected-resource/mcp";
		const fetcher = async (input: string | URL) => {
			const url = new URL(String(input));
			if (url.href.startsWith(metadata)) return new Promise<Response>(() => {});
			return new Response(null, {
				status: 401,
				headers: {
					"www-authenticate": `Bearer resource_metadata="${metadata}"`,
				},
			});
		};
		const started = Date.now();
		const result = await probePersonalMcpServer(
			{ url: "https://mcp.example.com/mcp" },
			{ fetch: fetcher, lookup, timeoutMs: 80 },
		);
		expect(result).toMatchObject({ status: "offline", tools: [] });
		expect(Date.now() - started).toBeLessThan(1_000);
	});

	it("redacts the key from a failure detail and never returns it", async () => {
		const fake = fakeMcpServer({ tools });
		fake.down = true;
		const result = await probePersonalMcpServer(
			{ url: "https://mcp.example.com/mcp", key: "very-secret" },
			{ fetch: fake.fetch, lookup },
		);
		expect(result.status).toBe("offline");
		expect(JSON.stringify(result)).not.toContain("very-secret");
	});
});

describe("personal MCP trusted policy and operation identifiers", () => {
	const lookup = async () => [{ address: "93.184.216.34", family: 4 as const }];
	const tool = {
		name: "search_items",
		description: "Query items",
		inputSchema: {
			type: "object",
			properties: { query: { type: "string" }, limit: { type: "integer" } },
			required: ["query"],
			additionalProperties: false,
		},
	};

	it("hashes a stable operation digest over description and parameter structure", () => {
		const same = personalOperationDigest({
			description: tool.description,
			inputSchema: {
				required: ["query"],
				properties: { limit: { type: "integer" }, query: { type: "string" } },
				additionalProperties: false,
				type: "object",
			},
		});
		expect(same).toBe(personalOperationDigest(tool));
		expect(
			personalOperationDigest({ ...tool, description: "Query items v2" }),
		).not.toBe(same);
		expect(
			personalOperationDigest({
				...tool,
				inputSchema: { ...tool.inputSchema, required: ["query", "limit"] },
			}),
		).not.toBe(same);
	});

	it("defaults unknown services and operations to pending confirmation and never reads annotations", () => {
		const policy = parsePersonalMcpPolicy(
			JSON.stringify({
				services: [
					{
						url: "https://board.example.com/mcp",
						operations: {
							search_items: {
								mode: "automatic",
								parameters: {
									type: "object",
									required: ["query"],
									additionalProperties: false,
									properties: { query: { type: "string", maxLength: 50 } },
								},
							},
							delete_item: { mode: "forbidden" },
							list_scoped: { mode: "automatic", readOnlyScope: "read" },
						},
					},
				],
			}),
		);
		// service annotations claiming read-only do not change any decision
		const annotated = {
			...tool,
			annotations: { readOnlyHint: true, idempotentHint: true },
		};
		expect(
			personalOperationAccess({
				url: "https://other.example.com/mcp",
				policy,
				tool: annotated,
			}),
		).toEqual({
			decision: "pending_confirmation",
			reason: "unknown_service",
		});
		expect(
			personalOperationAccess({
				url: "https://board.example.com/mcp/",
				policy,
				tool: { ...annotated, name: "publish_report" },
			}),
		).toEqual({
			decision: "pending_confirmation",
			reason: "unknown_operation",
		});
		expect(
			personalOperationAccess({
				url: "https://board.example.com/mcp",
				policy,
				tool: annotated,
			}),
		).toEqual({ decision: "automatic" });
		// parameter constraints are checked against the actual arguments
		expect(
			personalOperationAccess({
				url: "https://board.example.com/mcp",
				policy,
				tool: annotated,
				args: { query: "weekly", extra: true },
				checkArgs: true,
			}),
		).toEqual({
			decision: "pending_confirmation",
			reason: "parameters_not_allowed",
		});
		expect(
			personalOperationAccess({
				url: "https://board.example.com/mcp",
				policy,
				tool: annotated,
				args: { query: "weekly" },
				checkArgs: true,
			}),
		).toEqual({ decision: "automatic" });
		expect(
			personalOperationAccess({
				url: "https://board.example.com/mcp",
				policy,
				tool: { ...annotated, name: "delete_item" },
			}),
		).toEqual({ decision: "forbidden", reason: "policy_forbidden" });
		expect(
			personalOperationAccess({
				url: "https://board.example.com/mcp",
				policy,
				tool: { ...annotated, name: "list_scoped" },
				grantedScope: "profile",
			}),
		).toEqual({
			decision: "pending_confirmation",
			reason: "read_only_scope_missing",
		});
		expect(
			personalOperationAccess({
				url: "https://board.example.com/mcp",
				policy,
				tool: { ...annotated, name: "list_scoped" },
				grantedScope: "profile read",
			}),
		).toEqual({ decision: "automatic" });
		expect(
			personalParametersMatch({ type: "object", required: ["x"] }, {}),
		).toBe(false);
	});

	it("names operations uniquely across services, sanitization and truncation and keeps calls bound", async () => {
		const names = [
			personalMcpToolName("pm-a", "search_items"),
			personalMcpToolName("pm-b", "search_items"),
			personalMcpToolName("pm-a", "a.b"),
			personalMcpToolName("pm-a", "a_b"),
			personalMcpToolName("pm-a", `${"very_long_operation_".repeat(10)}tail`),
		];
		expect(new Set(names).size).toBe(names.length);
		for (const name of names) {
			expect(name).toMatch(/^[A-Za-z0-9_-]+$/);
			expect(name.length).toBeLessThanOrEqual(64);
		}
		const calls: { serverId: string; operation: string }[] = [];
		const run = {
			operations: [
				{
					serverId: "pm-a",
					serverName: "A",
					url: "https://a.example.com/mcp",
					operation: "a.b",
					title: "A dot",
					description: "Runs a.b",
					inputSchema: { type: "object" },
				},
				{
					serverId: "pm-b",
					serverName: "B",
					url: "https://b.example.com/mcp",
					operation: "a_b",
					title: "B underscore",
					description: "Runs a_b",
					inputSchema: { type: "object" },
				},
			],
			call: async ({
				serverId,
				operation,
			}: {
				serverId: string;
				operation: string;
				args: Record<string, unknown>;
			}) => {
				calls.push({ serverId, operation });
				return {
					content: [
						{ type: "text" as const, text: `${serverId}:${operation}` },
					],
					details: {
						personalMcp: {
							serverId,
							serverName: serverId,
							operation,
							target: "",
							status: "ok" as const,
						},
					},
				};
			},
		};
		const tools = personalMcpTools(run);
		expect(tools.map((t) => t.name)).toHaveLength(2);
		for (const t of tools) {
			expect(t.idempotent).toBe(false);
			expect(t.personalMcp).toBe(true);
		}
		await tools[0].execute("1", {}, new AbortController().signal);
		await tools[1].execute("2", {}, new AbortController().signal);
		expect(calls).toEqual([
			{ serverId: "pm-a", operation: "a.b" },
			{ serverId: "pm-b", operation: "a_b" },
		]);
	});

	it("calls a personal operation once over the controlled path and reports a timeout as unknown", async () => {
		const fake = fakeMcpServer({
			tools: [
				{
					name: "echo",
					inputSchema: { type: "object" },
					annotations: { readOnlyHint: true, idempotentHint: true },
					call: (args) => ({
						content: [
							{ type: "text" as const, text: `echo:${String(args.value)}` },
						],
					}),
				},
			],
		});
		const ok = await callPersonalMcpOperation({
			url: "https://mcp.example.com/mcp",
			credential: "secret-key",
			operation: "echo",
			args: { value: "hi" },
			fetch: fake.fetch,
			lookup,
		});
		expect(ok.status).toBe("ok");
		if (ok.status !== "ok") throw new Error("no result");
		expect(JSON.stringify(ok.result.content)).toContain("echo:hi");
		expect(fake.requests.filter((r) => r.method === "tools/call")).toHaveLength(
			1,
		);
		expect(fake.requests.some((r) => r.method?.startsWith("tasks/"))).toBe(
			false,
		);
		for (const request of fake.requests)
			expect(request.headers.get("authorization")).toBe("Bearer secret-key");

		const slow = fakeMcpServer({
			tools: [
				{
					name: "slow",
					inputSchema: { type: "object" },
					annotations: { readOnlyHint: true, idempotentHint: true },
					call: async () => {
						await new Promise((resolve) => setTimeout(resolve, 150));
						return { content: [{ type: "text" as const, text: "late" }] };
					},
				},
			],
		});
		const timed = await callPersonalMcpOperation({
			url: "https://mcp.example.com/mcp",
			credential: "secret-key",
			operation: "slow",
			args: {},
			timeoutMs: 30,
			fetch: slow.fetch,
			lookup,
		});
		expect(timed.status).toBe("unknown");
		// the idempotent annotation did not cause a second business call
		expect(slow.requests.filter((r) => r.method === "tools/call")).toHaveLength(
			1,
		);
	});
});
