import { afterAll, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { fauxProvider } from "@earendil-works/pi-ai";
import { createConversations } from "@orqestra/conversations";
import { db } from "@orqestra/db";
import { memoryStore } from "@orqestra/db/store";
import { connectionStore, personalConnectionToken } from "@orqestra/mcp";
import { fakeAuthorizationServer, fakeMcpServer } from "@orqestra/mcp/testing";
import { sql } from "drizzle-orm";
import { createApp, type User } from "./app.ts";
import { createCapabilities } from "./capabilities.ts";

const config = createCapabilities(db, memoryStore().store);
const url = process.env.TEST_DATABASE_URL;

const users: Record<string, User> = {
	a: { id: "u-a", name: "Ada", admin: false },
	b: { id: "u-b", name: "Bob", admin: false },
	admin: { id: "u-admin", name: "Root", admin: true },
	limit: { id: "u-limit", name: "Lee", admin: false },
};

type Fake = ReturnType<typeof fakeMcpServer>;
const docsTool = {
	name: "search_docs",
	description: "Search the docs",
	inputSchema: { type: "object" as const },
};
let fake = fakeMcpServer({ tools: [docsTool] });
let extraFakes: Record<string, Fake> = {};
let customFetch:
	| ((input: string | URL, init?: RequestInit) => Promise<Response>)
	| undefined;

const lookup = async () => [{ address: "93.184.216.34", family: 4 as const }];

const dispatch = (input: string | URL, init?: RequestInit) => {
	if (customFetch) return customFetch(input, init);
	const host = new URL(input).hostname;
	const target = extraFakes[host] ?? fake;
	return target.fetch(input, init);
};

const app = (
	user: User | null,
	options: {
		lookup?: typeof lookup;
		personalMcpLimits?: { maxProbesPerMinute?: number; maxConcurrent?: number };
	} = {},
) =>
	createApp({
		config,
		session: async () => ({ user, cookies: [] }),
		auth: () => new Response(null, { status: 404 }),
		conversations: createConversations({
			store: memoryStore().store,
			capabilities: config,
			fetch: dispatch,
		}),
		fetch: dispatch,
		lookup: options.lookup ?? lookup,
		personalMcpLimits: options.personalMcpLimits,
	});

const call = async (
	who: keyof typeof users | null,
	method: string,
	path: string,
	body?: unknown,
	options: Parameters<typeof app>[1] = {},
) => {
	const response = await app(who ? users[who] : null, options).handle(
		new Request(`http://localhost/api${path}`, {
			method,
			headers: body === undefined ? {} : { "content-type": "application/json" },
			body: body === undefined ? undefined : JSON.stringify(body),
		}),
	);
	const text = await response.text();
	return {
		status: response.status,
		location: response.headers.get("location"),
		text,
		body: text ? JSON.parse(text) : undefined,
	};
};

const previewFaux = fauxProvider({
	provider: "faux",
	models: [{ id: "faux-1" }],
});

/** A tool-preview request against the test capabilities with an enabled Model. */
const previewCall = async (
	who: keyof typeof users,
	query: string,
	current: Parameters<typeof createConversations>[0]["capabilities"]["current"],
) => {
	const conversations = createConversations({
		store: memoryStore().store,
		capabilities: { ...config, current },
		fetch: dispatch,
	});
	const response = await createApp({
		config,
		session: async () => ({ user: users[who], cookies: [] }),
		auth: () => new Response(null, { status: 404 }),
		conversations,
		fetch: dispatch,
		lookup,
	}).handle(new Request(`http://localhost/api/tool-preview?${query}`));
	const text = await response.text();
	return { status: response.status, body: text ? JSON.parse(text) : undefined };
};

describe.skipIf(!url)("personal MCP Servers through the api", () => {
	const reset = async () => {
		await db.execute(
			sql`truncate mcp_server, mcp_connection, mcp_pending_authorization, mcp_registered_client, provider_rate_limit, agent cascade`,
		);
		await config.agents.save({
			id: "general",
			create: true,
			definition: {
				name: "General",
				description: "d",
				instructions: "",
				toolPolicy: {
					builtin: "all",
					mcp: "all",
					skills: [],
					personal: false,
				},
				default: true,
			},
		});
		extraFakes = {};
		customFetch = undefined;
		fake = fakeMcpServer({ tools: [docsTool] });
	};
	beforeEach(reset);
	afterAll(async () => {
		await reset();
		await config.close();
	});

	const add = async (
		who: "a" | "b" | "admin" | "limit",
		body: Record<string, unknown>,
		options?: Parameters<typeof call>[4],
	) => call(who, "POST", "/personal-mcp-servers", body, options);

	const oauthFake = () => {
		const as = fakeAuthorizationServer({
			resource: "https://oauth.example.com/mcp",
		});
		const mcp = as.guard(fakeMcpServer({ tools: [docsTool] }).fetch);
		customFetch = (input, init) =>
			new URL(input).hostname === "oauth.example.com"
				? mcp(input, init)
				: as.fetch(input, init);
		return as;
	};

	it("connects the owner through OAuth and reads the operations this account can see", async () => {
		const as = oauthFake();
		const created = await add("a", {
			name: "OAuth",
			url: "https://oauth.example.com/mcp",
		});
		const id = created.body.server.id;
		const started = await call("a", "POST", `/connections/${id}`);
		expect(started.status).toBe(200);
		const back = await call(
			"a",
			"GET",
			`/connections/callback?${as.authorize(started.body.url)}`,
		);
		expect(back.status).toBe(302);
		expect(back.location).toBe(`/connections?connected=${id}`);
		const [server] = (await call("a", "GET", "/personal-mcp-servers")).body;
		expect(server).toMatchObject({
			id,
			auth: "oauth",
			status: "connected",
			connection: { status: "connected" },
		});
		expect(server.connection.connectedAt).toBeTruthy();
		expect(server.tools.map((t: { name: string }) => t.name)).toEqual([
			"search_docs",
		]);
		expect(JSON.stringify(server)).not.toMatch(/access-|refresh-/);
		// still not a platform connection or in the global snapshot
		expect((await call("a", "GET", "/connections")).body).toEqual([]);
		expect(await call("b", "GET", "/connections")).toMatchObject({ body: [] });
		const snapshot = await config.current();
		expect(snapshot.mcpServers).toEqual({});
		expect(snapshot.allMcpServers).toEqual({});
	});

	it("refreshes an expired personal OAuth token and keeps the same account", async () => {
		const as = oauthFake();
		as.account = "ada";
		as.expiresIn = 0;
		const created = await add("a", {
			name: "OAuth",
			url: "https://oauth.example.com/mcp",
		});
		const id = created.body.server.id;
		const started = await call("a", "POST", `/connections/${id}`);
		await call(
			"a",
			"GET",
			`/connections/callback?${as.authorize(started.body.url)}`,
		);
		const before = await connectionStore.connection("u-a", id);
		expect(before?.accountKey).toBeTruthy();
		expect(before?.configKey).toBeTruthy();
		const refreshed = as.refreshed;
		as.accessTokens.clear();
		const checked = await call(
			"a",
			"POST",
			`/personal-mcp-servers/${id}/check`,
		);
		expect(checked.status).toBe(200);
		expect(as.refreshed).toBe(refreshed + 1);
		expect(checked.body.server).toMatchObject({
			connection: { status: "connected" },
			status: "connected",
		});
		expect(
			checked.body.server.tools.map((t: { name: string }) => t.name),
		).toEqual(["search_docs"]);
		const after = await connectionStore.connection("u-a", id);
		expect(after?.tokens?.access_token).not.toBe(before?.tokens?.access_token);
		expect(after?.accountKey).toBe(before?.accountKey);
		expect(after?.configKey).toBe(before?.configKey);
	});

	it("refreshes once when the access token is refused before marking the connection needing reconnect", async () => {
		const as = oauthFake();
		const created = await add("a", {
			name: "OAuth",
			url: "https://oauth.example.com/mcp",
		});
		const id = created.body.server.id;
		const started = await call("a", "POST", `/connections/${id}`);
		await call(
			"a",
			"GET",
			`/connections/callback?${as.authorize(started.body.url)}`,
		);
		as.accessTokens.clear();
		const checked = await call(
			"a",
			"POST",
			`/personal-mcp-servers/${id}/check`,
		);
		expect(checked.status).toBe(200);
		expect(as.refreshed).toBe(1);
		expect(checked.body.server).toMatchObject({
			status: "connected",
			connection: { status: "connected" },
		});
		expect(
			checked.body.server.tools.map((t: { name: string }) => t.name),
		).toEqual(["search_docs"]);
	});

	it("marks a refused personal OAuth connection needing reconnect and reconnects it", async () => {
		const as = oauthFake();
		const created = await add("a", {
			name: "OAuth",
			url: "https://oauth.example.com/mcp",
		});
		const id = created.body.server.id;
		const connect = async () => {
			const started = await call("a", "POST", `/connections/${id}`);
			expect(started.status).toBe(200);
			const back = await call(
				"a",
				"GET",
				`/connections/callback?${as.authorize(started.body.url)}`,
			);
			expect(back.location).toBe(`/connections?connected=${id}`);
		};
		await connect();
		as.accessTokens.clear();
		as.refreshTokens.clear();
		const checked = await call(
			"a",
			"POST",
			`/personal-mcp-servers/${id}/check`,
		);
		expect(checked.status).toBe(200);
		expect(checked.body.server.connection.status).toBe("needs_reconnect");
		await connect();
		const [server] = (await call("a", "GET", "/personal-mcp-servers")).body;
		expect(server).toMatchObject({
			auth: "oauth",
			status: "connected",
			connection: { status: "connected" },
		});
		expect(server.tools.map((t: { name: string }) => t.name)).toEqual([
			"search_docs",
		]);
	});

	it("refuses a personal OAuth callback after its server configuration changed", async () => {
		const as = oauthFake();
		const created = await add("a", {
			name: "OAuth",
			url: "https://oauth.example.com/mcp",
		});
		const id = created.body.server.id;
		const started = await call("a", "POST", `/connections/${id}`);
		expect(started.status).toBe(200);
		// the configuration changed after the authorization started, even without the pending row being swept
		await db.execute(
			sql`update mcp_server set url = 'https://moved.example.com/mcp' where id = ${id}`,
		);
		const back = await call(
			"a",
			"GET",
			`/connections/callback?${as.authorize(started.body.url)}`,
		);
		expect(back.status).toBe(302);
		expect(back.location).toBe("/connections?error=state_invalid");
		expect(await connectionStore.connection("u-a", id)).toBeUndefined();
	});

	it("refuses an expired or consumed personal OAuth callback", async () => {
		const as = oauthFake();
		const created = await add("a", {
			name: "OAuth",
			url: "https://oauth.example.com/mcp",
		});
		const id = created.body.server.id;
		const first = await call("a", "POST", `/connections/${id}`);
		const query = as.authorize(first.body.url);
		await db.execute(
			sql`update mcp_pending_authorization set created_at = now() - interval '1 hour'`,
		);
		const expired = await call("a", "GET", `/connections/callback?${query}`);
		expect(expired.location).toBe("/connections?error=state_invalid");
		expect(await connectionStore.connection("u-a", id)).toBeUndefined();

		const second = await call("a", "POST", `/connections/${id}`);
		const used = as.authorize(second.body.url);
		const ok = await call("a", "GET", `/connections/callback?${used}`);
		expect(ok.location).toBe(`/connections?connected=${id}`);
		const replay = await call("a", "GET", `/connections/callback?${used}`);
		expect(replay.location).toBe("/connections?error=state_invalid");
	});

	it("uses the controlled outbound path for personal OAuth discovery, token exchange, refresh and revocation", async () => {
		const as = oauthFake();
		const created = await add("a", {
			name: "OAuth",
			url: "https://oauth.example.com/mcp",
		});
		const id = created.body.server.id;
		const routed = customFetch;
		if (!routed) throw new Error("the OAuth server is not set up");
		let calls = 0;
		customFetch = (input, init) => {
			calls++;
			return routed(input, init);
		};
		const privateLookup = async () => [
			{ address: "10.0.0.7", family: 4 as const },
		];

		const blockedStart = await call(
			"a",
			"POST",
			`/connections/${id}`,
			undefined,
			{ lookup: privateLookup },
		);
		expect(blockedStart.status).toBe(502);
		expect(blockedStart.body.errors.serverId.code).toBe("oauth_unavailable");
		expect(calls).toBe(0);

		const started = await call("a", "POST", `/connections/${id}`);
		expect(started.status).toBe(200);
		calls = 0;
		const blockedBack = await call(
			"a",
			"GET",
			`/connections/callback?${as.authorize(started.body.url)}`,
			undefined,
			{ lookup: privateLookup },
		);
		expect(blockedBack.location).toBe("/connections?error=failed");
		expect(calls).toBe(0);
		expect(await connectionStore.connection("u-a", id)).toBeUndefined();

		as.expiresIn = 0;
		const second = await call("a", "POST", `/connections/${id}`);
		const back = await call(
			"a",
			"GET",
			`/connections/callback?${as.authorize(second.body.url)}`,
		);
		expect(back.location).toBe(`/connections?connected=${id}`);
		calls = 0;
		// an expired token's refresh is refused before reaching the network
		const checked = await call(
			"a",
			"POST",
			`/personal-mcp-servers/${id}/check`,
			undefined,
			{ lookup: privateLookup },
		);
		expect(checked.status).toBe(200);
		expect(calls).toBe(0);

		// revocation is refused before reaching the network too, and is not reported as success
		const revokeBlocked = await call(
			"a",
			"DELETE",
			`/connections/${id}`,
			undefined,
			{ lookup: privateLookup },
		);
		expect(revokeBlocked.status).toBe(502);
		expect(revokeBlocked.body.errors.serverId.code).toBe("revoke_failed");
		expect(calls).toBe(0);
		expect(
			(await call("a", "GET", "/personal-mcp-servers")).body[0].connection
				.status,
		).toBe("none");
	});

	it("disconnects only the owner's personal OAuth connection and reports a failed revocation", async () => {
		const as = oauthFake();
		const created = await add("a", {
			name: "OAuth",
			url: "https://oauth.example.com/mcp",
		});
		const id = created.body.server.id;
		const started = await call("a", "POST", `/connections/${id}`);
		await call(
			"a",
			"GET",
			`/connections/callback?${as.authorize(started.body.url)}`,
		);
		// another User cannot disconnect it
		expect((await call("b", "DELETE", `/connections/${id}`)).status).toBe(404);
		expect(
			(await call("a", "GET", "/personal-mcp-servers")).body[0].connection
				.status,
		).toBe("connected");

		// a failed remote revocation still deletes the local connection, but does not claim success
		as.revocation = "fails";
		const failed = await call("a", "DELETE", `/connections/${id}`);
		expect(failed.status).toBe(502);
		expect(failed.body.errors.serverId.code).toBe("revoke_failed");
		expect(await connectionStore.connection("u-a", id)).toBeUndefined();
		expect(
			(await call("a", "GET", "/personal-mcp-servers")).body[0].connection
				.status,
		).toBe("none");

		const again = await call("a", "POST", `/connections/${id}`);
		await call(
			"a",
			"GET",
			`/connections/callback?${as.authorize(again.body.url)}`,
		);
		as.revocation = "ok";
		const ok = await call("a", "DELETE", `/connections/${id}`);
		expect(ok.status).toBe(200);
		expect(as.revoked).toEqual([
			expect.objectContaining({
				token: expect.stringMatching(/^refresh-/),
				hint: "refresh_token",
			}),
		]);
	});

	it("revokes the newest tokens when the owner disconnects during a refresh", async () => {
		const as = oauthFake();
		const created = await add("a", {
			name: "OAuth",
			url: "https://oauth.example.com/mcp",
		});
		const id = created.body.server.id;
		const started = await call("a", "POST", `/connections/${id}`);
		await call(
			"a",
			"GET",
			`/connections/callback?${as.authorize(started.body.url)}`,
		);
		let answered = () => {};
		let release = () => {};
		const refreshAnswered = new Promise<void>((r) => {
			answered = r;
		});
		const releaseRefresh = new Promise<void>((r) => {
			release = r;
		});
		const routed = customFetch;
		if (!routed) throw new Error("the OAuth server is not set up");
		customFetch = async (input, init) => {
			const response = await routed(input, init);
			if (String(init?.body).includes("grant_type=refresh_token")) {
				answered();
				await releaseRefresh;
			}
			return response;
		};
		const run = personalConnectionToken(connectionStore, "u-a", id, {
			url: "https://oauth.example.com/mcp",
			marginMs: 2 * 3600_000,
			fetch: dispatch,
			lookup,
		});
		await refreshAnswered;
		const ending = call("a", "DELETE", `/connections/${id}`);
		for (let i = 0; i < 100; i++) {
			const { rows } = await db.execute(
				sql`select 1 from pg_locks where locktype = 'advisory' and not granted`,
			);
			if (rows.length) break;
			await Bun.sleep(10);
		}
		release();
		expect(await run).toMatch(/^access-/);
		expect((await ending).status).toBe(200);
		expect(await connectionStore.connection("u-a", id)).toBeUndefined();
		const latest = [...as.refreshTokens.keys()];
		expect(latest).toHaveLength(1);
		expect(as.revoked).toEqual([
			expect.objectContaining({
				token: latest[0],
				hint: "refresh_token",
			}),
		]);
	});

	it("keeps the account identity on the same account and replaces it for another account", async () => {
		const as = oauthFake();
		as.account = "ada";
		const created = await add("a", {
			name: "OAuth",
			url: "https://oauth.example.com/mcp",
		});
		const id = created.body.server.id;
		const connect = async () => {
			const started = await call("a", "POST", `/connections/${id}`);
			expect(started.status).toBe(200);
			await call(
				"a",
				"GET",
				`/connections/callback?${as.authorize(started.body.url)}`,
			);
		};
		const reconnect = async () => {
			await connectionStore.lockConnection("u-a", id, (_, change) =>
				change({ status: "needs_reconnect" }),
			);
			await connect();
			return (await connectionStore.connection("u-a", id))?.accountKey;
		};
		await connect();
		const first = (await connectionStore.connection("u-a", id))?.accountKey;
		expect(first).toBeTruthy();
		expect(await reconnect()).toBe(first);
		as.account = "bob";
		expect(await reconnect()).not.toBe(first);
	});

	it("revokes a personal OAuth connection when its server is deleted", async () => {
		const as = oauthFake();
		const created = await add("a", {
			name: "OAuth",
			url: "https://oauth.example.com/mcp",
		});
		const id = created.body.server.id;
		const started = await call("a", "POST", `/connections/${id}`);
		await call(
			"a",
			"GET",
			`/connections/callback?${as.authorize(started.body.url)}`,
		);
		expect(
			(await call("a", "DELETE", `/personal-mcp-servers/${id}`)).status,
		).toBe(200);
		expect(await connectionStore.connection("u-a", id)).toBeUndefined();
		expect(as.revoked).toEqual([
			expect.objectContaining({
				token: expect.stringMatching(/^refresh-/),
				hint: "refresh_token",
			}),
		]);
	});

	it("reports a failed revocation when deleting or moving a personal OAuth server", async () => {
		const as = oauthFake();
		const created = await add("a", {
			name: "OAuth",
			url: "https://oauth.example.com/mcp",
		});
		const id = created.body.server.id;
		const connect = async (serverId: string) => {
			const started = await call("a", "POST", `/connections/${serverId}`);
			expect(started.status).toBe(200);
			const back = await call(
				"a",
				"GET",
				`/connections/callback?${as.authorize(started.body.url)}`,
			);
			expect(back.location).toBe(`/connections?connected=${serverId}`);
		};
		await connect(id);
		as.revocation = "fails";
		const deleted = await call("a", "DELETE", `/personal-mcp-servers/${id}`);
		expect(deleted.status).toBe(502);
		expect(deleted.body.errors.server.code).toBe("revoke_failed");
		expect(await connectionStore.connection("u-a", id)).toBeUndefined();
		expect((await call("a", "GET", "/personal-mcp-servers")).body).toEqual([]);

		const movedCreated = await add("a", {
			name: "OAuth",
			url: "https://oauth.example.com/mcp",
		});
		const movedId = movedCreated.body.server.id;
		await connect(movedId);
		const other = fakeMcpServer({ tools: [docsTool] });
		extraFakes["other.example.com"] = other;
		const routed = customFetch;
		if (!routed) throw new Error("the OAuth server is not set up");
		customFetch = (input, init) => {
			if (new URL(String(input)).hostname === "other.example.com")
				return other.fetch(input, init);
			return routed(input, init);
		};
		const moved = await call("a", "PUT", `/personal-mcp-servers/${movedId}`, {
			url: "https://other.example.com/mcp",
		});
		expect(moved.status).toBe(502);
		expect(moved.body.errors.server.code).toBe("revoke_failed");
		expect(moved.body.server).toMatchObject({
			id: movedId,
			url: "https://other.example.com/mcp",
		});
		expect((await call("a", "GET", "/personal-mcp-servers")).body[0].url).toBe(
			"https://other.example.com/mcp",
		);
		expect(await connectionStore.connection("u-a", movedId)).toBeUndefined();
	});

	it("rejects an OAuth callback completed by another User", async () => {
		const as = oauthFake();
		const created = await add("a", {
			name: "OAuth",
			url: "https://oauth.example.com/mcp",
		});
		expect(created.body.server.status).toBe("oauth_required");
		const id = created.body.server.id;
		const started = await call("a", "POST", `/connections/${id}`);
		expect(started.status).toBe(200);
		const startedUrl = new URL(started.body.url);
		expect(startedUrl.origin).toBe(as.issuer);

		const back = await call(
			"b",
			"GET",
			`/connections/callback?${as.authorize(started.body.url)}`,
		);
		expect(back.status).toBe(302);
		expect(back.location).toBe("/connections?error=state_invalid");
		expect((await call("b", "GET", "/personal-mcp-servers")).body).toEqual([]);
		await expect(config.personalMcpServers.list("u-b")).resolves.toEqual([]);
	});

	it("allows only the owning User to discover a personal MCP Server", async () => {
		const key = "secret-of-ada";
		const created = await call("a", "POST", "/personal-mcp-servers", {
			name: "Docs",
			url: "https://mcp.example.com/mcp",
			key,
		});
		expect(created.status).toBe(200);
		expect(created.body.errors).toEqual({});
		const server = created.body.server;
		expect(server.name).toBe("Docs");
		expect(server.url).toBe("https://mcp.example.com/mcp");
		expect(server.enabled).toBe(true);
		expect(server.hasKey).toBe(true);
		expect(server.status).toBe("connected");
		expect(server.tools.map((t: { name: string }) => t.name)).toEqual([
			"search_docs",
		]);
		expect(server.checkedAt).toBeTruthy();
		expect(typeof server.id).toBe("string");
		expect(created.text).not.toContain(key);
		expect(fake.requests.length).toBeGreaterThan(0);
		for (const request of fake.requests) {
			expect(request.headers.get("authorization")).toBe(`Bearer ${key}`);
			expect(request.method).not.toBe("tools/call");
		}

		const listQuery = async (who: "a" | "b" | "admin") =>
			(await call(who, "GET", "/personal-mcp-servers")).body;
		const listed = await listQuery("a");
		expect(listed).toHaveLength(1);
		expect(listed[0]).toMatchObject({
			id: server.id,
			name: "Docs",
			hasKey: true,
			status: "connected",
		});
		expect(JSON.stringify(listed)).not.toContain(key);
		expect(await listQuery("b")).toEqual([]);
		expect(await listQuery("admin")).toEqual([]);

		const before = fake.requests.length;
		expect(
			(
				await call("b", "PUT", `/personal-mcp-servers/${server.id}`, {
					name: "Stolen",
				})
			).status,
		).toBe(404);
		expect(
			(await call("b", "POST", `/personal-mcp-servers/${server.id}/check`))
				.status,
		).toBe(404);
		expect(
			(
				await call("b", "PUT", `/personal-mcp-servers/${server.id}/enabled`, {
					enabled: false,
				})
			).status,
		).toBe(404);
		expect(
			(await call("b", "DELETE", `/personal-mcp-servers/${server.id}`)).status,
		).toBe(404);
		expect(fake.requests.length).toBe(before);

		// the platform catalog, admin list, connection list, snapshot and admin routes never see it
		expect((await call("admin", "GET", "/mcp-servers")).body).toEqual([]);
		expect(
			(await call("admin", "DELETE", `/mcp-servers/${server.id}`)).status,
		).toBe(404);
		expect((await call("a", "GET", "/connections")).body).toEqual([]);
		expect(
			(await call("a", "GET", "/personal-mcp-servers/platform")).body,
		).toEqual([]);
		const snapshot = await config.current();
		expect(snapshot.mcpServers).toEqual({});
		expect(snapshot.allMcpServers).toEqual({});
		expect(JSON.stringify(snapshot)).not.toContain(key);
		expect((await config.agents.list()).mcpServers).toEqual([]);
		expect(await listQuery("a")).toHaveLength(1);
	});

	it("lists every page of a personal MCP Server and refuses a repeated cursor instead of a partial list", async () => {
		const pages = [
			[{ name: "first", inputSchema: { type: "object" as const } }],
			[{ name: "second", inputSchema: { type: "object" as const } }],
			[{ name: "third", inputSchema: { type: "object" as const } }],
		];
		fake = fakeMcpServer({ pages });
		const created = await add("a", {
			name: "Paged",
			url: "https://mcp.example.com/mcp",
			key: "k",
		});
		expect(created.status).toBe(200);
		expect(created.body.server.status).toBe("connected");
		expect(
			created.body.server.tools.map((t: { name: string }) => t.name),
		).toEqual(["first", "second", "third"]);
		const pageCursors = fake.requests
			.filter((r) => r.method === "tools/list")
			.map((r) => r.params?.cursor);
		expect(pageCursors).toEqual([undefined, "page-1", "page-2"]);

		// a server that keeps repeating a cursor never looks like a complete listing
		fake = fakeMcpServer({ repeatCursor: true, tools: [docsTool] });
		const repeated = await add("a", {
			name: "Looping",
			url: "https://mcp.example.com/mcp",
		});
		expect(repeated.status).toBe(200);
		expect(repeated.body.server.status).toBe("offline");
		expect(repeated.body.server.tools).toEqual([]);
		const listCalls = fake.requests.filter((r) => r.method === "tools/list");
		expect(listCalls.length).toBeLessThan(4);
	});

	it("shows a connected server with zero Tools separately from an offline one", async () => {
		fake = fakeMcpServer({ tools: [] });
		const empty = await add("a", {
			name: "Empty",
			url: "https://mcp.example.com/mcp",
		});
		expect(empty.status).toBe(200);
		expect(empty.body.server).toMatchObject({
			status: "connected",
			tools: [],
		});
		expect(empty.body.server.checkedAt).toBeTruthy();

		fake = fakeMcpServer({ tools: [docsTool] });
		fake.down = true;
		const offline = await add("a", {
			name: "Down",
			url: "https://mcp.example.com/mcp",
			key: "secret",
		});
		expect(offline.status).toBe(200);
		expect(offline.body.server).toMatchObject({
			status: "offline",
			tools: [],
		});
		expect(offline.body.server.checkedAt).toBeTruthy();
		expect(offline.text).not.toContain("secret");
	});

	it("detects a server that needs OAuth or a personal key before saving", async () => {
		const as = fakeAuthorizationServer({
			resource: "https://mcp.example.com/mcp",
		});
		customFetch = (input, init) => as.fetch(input, init);
		const oauth = await add("a", {
			name: "OAuth",
			url: "https://mcp.example.com/mcp",
		});
		expect(oauth.status).toBe(200);
		expect(oauth.body.server).toMatchObject({
			status: "oauth_required",
			tools: [],
		});

		customFetch = undefined;
		fake = fakeMcpServer({ tools: [docsTool] });
		fake.token = "right-key";
		const checked = await call("a", "POST", "/personal-mcp-servers/check", {
			url: "https://mcp.example.com/mcp",
		});
		expect(checked.status).toBe(200);
		expect(checked.body).toMatchObject({ status: "needs_key", tools: [] });
		// checking saves nothing: only the OAuth server created above is listed
		expect(
			(await call("a", "GET", "/personal-mcp-servers")).body,
		).toMatchObject([{ name: "OAuth" }]);

		const before = fake.requests.length;
		const missing = await add("a", {
			name: "Keyed",
			url: "https://mcp.example.com/mcp",
		});
		expect(missing.status).toBe(200);
		expect(missing.body.server.status).toBe("needs_key");
		expect(missing.body.server.hasKey).toBe(false);

		const wrongKey = "wrong-secret";
		const wrong = await add("a", {
			name: "Wrong",
			url: "https://mcp.example.com/mcp",
			key: wrongKey,
		});
		expect(wrong.status).toBe(200);
		expect(wrong.body.server.status).toBe("auth_failed");
		expect(wrong.body.server.hasKey).toBe(true);
		expect(wrong.text).not.toContain(wrongKey);
		expect(wrong.text).not.toContain("right-key");

		const good = await add("a", {
			name: "Good",
			url: "https://mcp.example.com/mcp",
			key: "right-key",
		});
		expect(good.status).toBe(200);
		expect(good.body.server.status).toBe("connected");
		expect(good.body.server.tools.map((t: { name: string }) => t.name)).toEqual(
			["search_docs"],
		);
		expect(fake.requests.length).toBeGreaterThan(before);
		expect(JSON.stringify(good.body)).not.toContain("right-key");

		const rechecked = await call(
			"a",
			"POST",
			`/personal-mcp-servers/${good.body.server.id}/check`,
		);
		expect(rechecked.status).toBe(200);
		expect(rechecked.body.server.status).toBe("connected");
	});

	it("keeps an offline server saved and checks it again once it is back", async () => {
		fake = fakeMcpServer({ tools: [docsTool] });
		fake.token = "key-a";
		fake.down = true;
		const created = await add("a", {
			name: "Docs",
			url: "https://mcp.example.com/mcp",
			key: "key-a",
		});
		expect(created.status).toBe(200);
		expect(created.body.server).toMatchObject({
			status: "offline",
			tools: [],
			hasKey: true,
		});
		expect(created.body.server.checkedAt).toBeTruthy();

		fake.down = false;
		const rechecked = await call(
			"a",
			"POST",
			`/personal-mcp-servers/${created.body.server.id}/check`,
		);
		expect(rechecked.status).toBe(200);
		expect(rechecked.body.server).toMatchObject({
			status: "connected",
			hasKey: true,
		});
		expect(
			rechecked.body.server.tools.map((t: { name: string }) => t.name),
		).toEqual(["search_docs"]);
		expect(rechecked.text).not.toContain("key-a");
	});

	it("never carries an old key to a new address and replaces a key only for its own address", async () => {
		const one = fakeMcpServer({ tools: [docsTool] });
		one.token = "key-one";
		const two = fakeMcpServer({ tools: [docsTool] });
		two.token = "key-two";
		extraFakes = { "one.example.com": one, "two.example.com": two };

		const created = await add("a", {
			name: "Docs",
			url: "https://one.example.com/mcp",
			key: "key-one",
		});
		expect(created.status).toBe(200);
		expect(created.body.server.status).toBe("connected");
		const id = created.body.server.id;
		const oneBefore = one.requests.length;
		// an old Connection (an OAuth authorization) exists for this server
		await db.execute(
			sql`insert into mcp_connection (user_id, mcp_server_id, tokens, issuer, connected_at) values ('u-a', ${id}, 'sealed', 'https://as.example.com', now())`,
		);

		// moving the address drops the old key and probes without it
		const moved = await call("a", "PUT", `/personal-mcp-servers/${id}`, {
			url: "https://two.example.com/mcp",
		});
		expect(moved.status).toBe(200);
		expect(moved.body.server).toMatchObject({
			status: "needs_key",
			url: "https://two.example.com/mcp",
			hasKey: false,
		});
		expect(one.requests.length).toBe(oneBefore);
		expect(two.requests.length).toBeGreaterThan(0);
		for (const request of two.requests) {
			expect(request.headers.get("authorization")).toBeNull();
		}
		expect(JSON.stringify(moved.body)).not.toContain("key-one");
		const connections = await db.execute(
			sql`select 1 from mcp_connection where mcp_server_id = ${id}`,
		);
		expect(connections.rows).toEqual([]);

		// a new key for the same address is sent, and replaces the old one
		const keyed = await call("a", "PUT", `/personal-mcp-servers/${id}`, {
			key: "key-two",
		});
		expect(keyed.status).toBe(200);
		expect(keyed.body.server).toMatchObject({
			status: "connected",
			hasKey: true,
		});
		expect(keyed.text).not.toContain("key-two");
		const twoAfterKey = two.requests.slice(
			two.requests.findIndex(
				(r) => r.headers.get("authorization") === "Bearer key-two",
			),
		);
		expect(twoAfterKey.length).toBeGreaterThan(0);
		for (const request of twoAfterKey)
			expect(request.headers.get("authorization")).toBe("Bearer key-two");
	});

	it("stops probing a disabled server immediately and clears old discovery on an edit", async () => {
		fake = fakeMcpServer({ tools: [docsTool] });
		fake.token = "key-a";
		const created = await add("a", {
			name: "Docs",
			url: "https://mcp.example.com/mcp",
			key: "key-a",
		});
		const id = created.body.server.id;
		expect(created.body.server.status).toBe("connected");

		const disabled = await call(
			"a",
			"PUT",
			`/personal-mcp-servers/${id}/enabled`,
			{ enabled: false },
		);
		expect(disabled.status).toBe(200);
		const before = fake.requests.length;
		const checked = await call(
			"a",
			"POST",
			`/personal-mcp-servers/${id}/check`,
		);
		expect(checked.status).toBe(409);
		expect(fake.requests.length).toBe(before);

		// editing the address while disabled still clears old auth and probes nothing
		const edited = await call("a", "PUT", `/personal-mcp-servers/${id}`, {
			url: "https://other.example.com/mcp",
		});
		expect(edited.status).toBe(200);
		expect(edited.body.server).toMatchObject({
			enabled: false,
			status: "unchecked",
			hasKey: false,
			tools: [],
			checkedAt: null,
		});
		expect(fake.requests.length).toBe(before);

		const deleted = await call("a", "DELETE", `/personal-mcp-servers/${id}`);
		expect(deleted.status).toBe(200);
		expect((await call("a", "GET", "/personal-mcp-servers")).body).toEqual([]);
		// deleting an already deleted one is not found
		expect(
			(await call("a", "DELETE", `/personal-mcp-servers/${id}`)).status,
		).toBe(404);
	});

	it("rejects non-HTTPS and non-public targets before making any request", async () => {
		const invalid = [
			"http://mcp.example.com/mcp",
			"https://user:pass@mcp.example.com/mcp",
			"not a url",
		];
		const forbidden = [
			"https://127.0.0.1/mcp",
			"https://[::1]/mcp",
			"https://169.254.169.254/latest/meta-data",
			"https://10.0.0.1/mcp",
			"https://172.16.0.1/mcp",
			"https://192.168.1.1/mcp",
			"https://[fe80::1]/mcp",
			"https://[fc00::1]/mcp",
			"https://localhost/mcp",
		];
		for (const url of invalid) {
			const result = await add("a", { name: "Bad", url });
			expect(result.status).toBe(422);
			expect(result.body.errors.url.code).toBe("url_invalid");
		}
		for (const url of forbidden) {
			const result = await add("a", { name: "Bad", url, key: "secret" });
			expect(result.status).toBe(422);
			expect(result.body.errors.url.code).toBe("url_forbidden");
			expect(result.text).not.toContain("secret");
		}
		// a hostname that resolves to a private address is refused too, without reaching it
		const privateLookup = async () => [
			{ address: "10.0.0.7", family: 4 as const },
		];
		const resolved = await add(
			"a",
			{ name: "Private", url: "https://internal.example.com/mcp" },
			{ lookup: privateLookup },
		);
		expect(resolved.status).toBe(422);
		expect(resolved.body.errors.url.code).toBe("url_forbidden");
		expect(fake.requests).toEqual([]);
		expect((await call("a", "GET", "/personal-mcp-servers")).body).toEqual([]);
	});

	it("enforces the outbound policy again when a host's DNS answer changes", async () => {
		let address = "93.184.216.34";
		const changingLookup = async () => [{ address, family: 4 as const }];
		const created = await add(
			"a",
			{
				name: "Docs",
				url: "https://mcp.example.com/mcp",
				key: "secret",
			},
			{ lookup: changingLookup },
		);
		expect(created.status).toBe(200);
		expect(created.body.server.status).toBe("connected");
		address = "10.0.0.7";
		const before = fake.requests.length;
		const rechecked = await call(
			"a",
			"POST",
			`/personal-mcp-servers/${created.body.server.id}/check`,
			undefined,
			{ lookup: changingLookup },
		);
		expect(rechecked.status).toBe(200);
		expect(rechecked.body.server).toMatchObject({
			status: "offline",
			tools: [],
		});
		expect(rechecked.body.server.detail).toContain("url_forbidden");
		expect(fake.requests.length).toBe(before);
		expect(rechecked.text).not.toContain("secret");
	});

	it("reports a DNS answer to a private address as url_forbidden when checking a URL", async () => {
		const before = fake.requests.length;
		const checked = await call(
			"a",
			"POST",
			"/personal-mcp-servers/check",
			{ url: "https://internal.example.com/mcp", key: "secret" },
			{ lookup: async () => [{ address: "10.0.0.7", family: 4 as const }] },
		);
		expect(checked.status).toBe(422);
		expect(checked.body.errors.url.code).toBe("url_forbidden");
		expect(checked.text).not.toContain("secret");
		expect(fake.requests.length).toBe(before);
	});

	it("refuses to forward a key across origins on a redirect", async () => {
		const requested: string[] = [];
		customFetch = async (input, init) => {
			requested.push(String(input));
			const url = new URL(String(input));
			if (url.hostname === "mcp.example.com")
				return new Response(null, {
					status: 302,
					headers: { location: "https://other.example.com/mcp" },
				});
			return fake.fetch(input, init);
		};
		const key = "secret-redirect";
		const created = await add("a", {
			name: "Redirects",
			url: "https://mcp.example.com/mcp",
			key,
		});
		expect(created.status).toBe(200);
		expect(created.body.server).toMatchObject({ status: "offline" });
		expect(created.text).not.toContain(key);
		expect(requested.some((u) => u.includes("other.example.com"))).toBe(false);
		expect(requested.some((u) => u.includes("127.0.0.1"))).toBe(false);

		// a redirect to a private address is blocked before the second hop
		requested.length = 0;
		customFetch = async (input) => {
			requested.push(String(input));
			return new Response(null, {
				status: 302,
				headers: { location: "https://127.0.0.1/mcp" },
			});
		};
		const privateRedirect = await add("a", {
			name: "Private redirect",
			url: "https://mcp.example.com/mcp",
			key,
		});
		expect(privateRedirect.status).toBe(200);
		expect(privateRedirect.body.server.status).toBe("offline");
		expect(privateRedirect.body.server.detail).toContain("redirect_blocked");
		expect(requested.filter((u) => u.includes("127.0.0.1"))).toEqual([]);
		expect(privateRedirect.text).not.toContain(key);
	});

	it("never logs or echoes a personal key", async () => {
		const spyLog = spyOn(console, "log").mockImplementation(() => {});
		const spyError = spyOn(console, "error").mockImplementation(() => {});
		const spyWarn = spyOn(console, "warn").mockImplementation(() => {});
		try {
			const key = "super-secret-log-check";
			fake.token = "a-different-key";
			const failed = await add("a", {
				name: "Wrong",
				url: "https://mcp.example.com/mcp",
				key,
			});
			expect(failed.body.server.status).toBe("auth_failed");
			const offline = await add(
				"a",
				{
					name: "Offline",
					url: "https://down.example.com/mcp",
					key,
				},
				{
					lookup: async () => [{ address: "10.0.0.1", family: 4 as const }],
				},
			);
			expect(offline.body.errors.url.code).toBe("url_forbidden");
			const all = [
				failed.text,
				offline.text,
				JSON.stringify(spyLog.mock.calls),
				JSON.stringify(spyError.mock.calls),
				JSON.stringify(spyWarn.mock.calls),
			].join("\n");
			expect(all).not.toContain(key);
			const rows = await db.execute(sql`select credential from mcp_server`);
			expect(JSON.stringify(rows)).not.toContain(key);
		} finally {
			spyLog.mockRestore();
			spyError.mockRestore();
			spyWarn.mockRestore();
		}
	});

	it("limits how often one User may probe", async () => {
		const options = { personalMcpLimits: { maxProbesPerMinute: 2 } };
		fake.token = "key";
		const first = await add(
			"limit",
			{ name: "One", url: "https://mcp.example.com/mcp", key: "key" },
			options,
		);
		expect(first.status).toBe(200);
		const id = first.body.server.id;
		const second = await call(
			"limit",
			"POST",
			`/personal-mcp-servers/${id}/check`,
			undefined,
			options,
		);
		expect(second.status).toBe(200);
		const before = fake.requests.length;
		const third = await call(
			"limit",
			"POST",
			`/personal-mcp-servers/${id}/check`,
			undefined,
			options,
		);
		expect(third.status).toBe(429);
		expect(third.body.errors.server.code).toBe("rate_limited");
		expect(fake.requests.length).toBe(before);
	});

	it("releases a probe slot when OAuth discovery hangs past its timeout", async () => {
		const metadata =
			"https://hang.example.com/.well-known/oauth-protected-resource/mcp";
		const hangFetch = async (input: string | URL) => {
			if (String(input).startsWith(metadata))
				return new Promise<Response>(() => {});
			return new Response(null, {
				status: 401,
				headers: {
					"www-authenticate": `Bearer resource_metadata="${metadata}"`,
				},
			});
		};
		const started = Date.now();
		const first = await config.personalMcpServers.create(
			"u-hang",
			{ name: "Hang", url: "https://hang.example.com/mcp" },
			{
				fetch: hangFetch,
				lookup,
				timeoutMs: 80,
				personalMcpLimits: { maxConcurrent: 1, maxProbesPerMinute: 10 },
			},
		);
		expect(first.errors).toEqual({});
		expect(first.server?.status).toBe("offline");
		expect(Date.now() - started).toBeLessThan(1_500);
		const second = await config.personalMcpServers.create(
			"u-hang",
			{
				name: "Docs",
				url: "https://mcp.example.com/mcp",
				key: "key",
			},
			{
				fetch: dispatch,
				lookup,
				personalMcpLimits: { maxConcurrent: 1, maxProbesPerMinute: 10 },
			},
		);
		expect(second.errors).toEqual({});
		expect(second.server?.status).toBe("connected");
	});

	it("keeps two Users' same-named servers apart and blocks Admin writes to personal records", async () => {
		fake.token = "shared-token";
		const first = await add("a", {
			name: "Docs",
			url: "https://mcp.example.com/mcp",
			key: "shared-token",
		});
		const second = await add("b", {
			name: "Docs",
			url: "https://mcp.example.com/mcp",
			key: "shared-token",
		});
		expect(first.status).toBe(200);
		expect(second.status).toBe(200);
		const aId = first.body.server.id;
		const bId = second.body.server.id;
		expect(aId).not.toBe(bId);
		expect(
			(await call("a", "GET", "/personal-mcp-servers")).body,
		).toMatchObject([{ id: aId, name: "Docs" }]);
		expect(
			(await call("b", "GET", "/personal-mcp-servers")).body,
		).toMatchObject([{ id: bId, name: "Docs" }]);

		const renamed = await call("a", "PUT", `/personal-mcp-servers/${aId}`, {
			name: "Ada's Docs",
		});
		expect(renamed.status).toBe(200);
		expect(renamed.body.server.name).toBe("Ada's Docs");
		expect((await call("b", "GET", "/personal-mcp-servers")).body[0].name).toBe(
			"Docs",
		);
		// the id is server-assigned and immutable, even if a body names another one
		const overwritten = await call("a", "PUT", `/personal-mcp-servers/${aId}`, {
			id: bId,
			name: "Renamed",
		});
		expect(overwritten.status).toBe(200);
		expect(overwritten.body.server.id).toBe(aId);
		expect((await call("b", "GET", "/personal-mcp-servers")).body[0].name).toBe(
			"Docs",
		);

		// an Admin cannot create over, edit or disable a personal record
		const taken = await call("admin", "POST", "/mcp-servers", {
			id: aId,
			create: true,
			name: "Taken",
			url: "https://mcp.example.com/mcp",
			enabled: true,
			headers: [],
		});
		expect(taken.status).toBe(422);
		expect(taken.body.errors.id.code).toBe("id_taken");
		const adminEdit = await call("admin", "PUT", "/mcp-servers/enabled", {
			id: aId,
			enabled: false,
		});
		expect(adminEdit.status).toBe(404);
		const adminDelete = await call("admin", "DELETE", `/mcp-servers/${aId}`);
		expect(adminDelete.status).toBe(404);
		expect(
			(await call("a", "GET", "/personal-mcp-servers")).body,
		).toMatchObject([{ id: aId, name: "Renamed", enabled: true }]);
	});

	it("ignores prohibited platform fields on a personal record", async () => {
		const created = await add("a", {
			id: "docs",
			name: "Docs",
			url: "https://mcp.example.com/mcp",
			key: "secret",
			headers: [{ name: "Authorization", value: "Bearer bad" }],
			git: { host: "github.com", username: "x", tokenEnv: "GH_TOKEN" },
			oauthClientId: "client",
			oauthClientSecret: "client-secret",
			integrationKind: "github",
			tokenHeader: "X-Token",
			authorization: {
				issuer: "https://as.example.com",
				authorizationEndpoint: "https://as.example.com/authorize",
				tokenEndpoint: "https://as.example.com/token",
				scope: "x",
			},
		});
		expect(created.status).toBe(200);
		const id = created.body.server.id;
		expect(id).not.toBe("docs");
		const [row] = (
			await db.execute(
				sql`select id, owner_id, headers, git_host, git_username, token_env, oauth_client_id, oauth_client_secret, integration_kind, token_header, "authorization" as authorization, credential from mcp_server where id = ${id}`,
			)
		).rows as Record<string, unknown>[];
		expect(row.owner_id).toBe("u-a");
		expect(row.headers).toEqual([]);
		expect(row.git_host).toBeNull();
		expect(row.git_username).toBeNull();
		expect(row.token_env).toBeNull();
		expect(row.oauth_client_id).toBeNull();
		expect(row.oauth_client_secret).toBeNull();
		expect(row.integration_kind).toBeNull();
		expect(row.token_header).toBeNull();
		expect(row.authorization).toBeNull();
		expect(row.credential).toBeTruthy();
		expect(String(row.credential)).not.toContain("secret");
		// only the fixed personal key reached the server, never the supplied header
		for (const request of fake.requests)
			expect(request.headers.get("authorization")).toBe("Bearer secret");
	});

	it("keeps personal servers out of the platform directory while listing platform ones", async () => {
		fake.token = "platform-key";
		const platform = await call("admin", "POST", "/mcp-servers", {
			id: "platform-docs",
			create: true,
			name: "Platform Docs",
			url: "https://mcp.example.com/mcp",
			enabled: true,
			headers: [{ name: "Authorization", value: "Bearer platform-key" }],
		});
		expect(platform.status).toBe(200);
		const personal = await add("a", {
			name: "Mine",
			url: "https://mcp.example.com/mcp",
			key: "platform-key",
		});
		expect(personal.status).toBe(200);
		const platformDirectory = await call(
			"a",
			"GET",
			"/personal-mcp-servers/platform",
		);
		expect(platformDirectory.body).toEqual([
			{
				id: "platform-docs",
				name: "Platform Docs",
				enabled: true,
				auth: "shared",
			},
		]);
		expect(platformDirectory.body[0]).not.toHaveProperty("url");
		expect(platformDirectory.text).not.toContain("https://mcp.example.com/mcp");
		const adminList = await call("admin", "GET", "/mcp-servers");
		expect(adminList.body.map((s: { id: string }) => s.id)).toEqual([
			"platform-docs",
		]);
		const snapshot = await config.current();
		expect(Object.keys(snapshot.mcpServers)).toEqual(["platform-docs"]);
		expect(Object.keys(snapshot.allMcpServers)).toEqual(["platform-docs"]);
		// an Admin editing that exact id as a personal record's body still cannot reach the personal one
		const editPersonal = await call("admin", "POST", "/mcp-servers", {
			id: personal.body.server.id,
			create: false,
			name: "Hijacked",
			url: "https://mcp.example.com/mcp",
			enabled: false,
			headers: [],
		});
		expect(editPersonal.status).toBe(422);
		expect(editPersonal.body.errors.id.code).toBe("not_found");
		expect(
			(await call("a", "GET", "/personal-mcp-servers")).body,
		).toMatchObject([
			{ id: personal.body.server.id, name: "Mine", enabled: true },
		]);
	});
	it("lists operations with purpose and target, binds selections to the definition digest and pauses only changed items", async () => {
		const prior = process.env.ORQESTRA_PERSONAL_MCP_POLICY;
		process.env.ORQESTRA_PERSONAL_MCP_POLICY = JSON.stringify({
			services: [
				{
					url: "https://mcp.example.com/mcp",
					operations: {
						search_items: { mode: "automatic" },
					},
				},
			],
		});
		const queryTool = {
			name: "search_items",
			description: "Query project board items",
			inputSchema: {
				type: "object" as const,
				properties: { query: { type: "string" as const } },
				required: ["query"],
			},
		};
		const publishTool = {
			name: "publish_report",
			description: "Publish the weekly report",
			inputSchema: { type: "object" as const },
		};
		try {
			// the query is on the second listing page and still selectable
			fake = fakeMcpServer({
				pages: [[publishTool], [queryTool]],
			});
			const created = await add("a", {
				name: "Board",
				url: "https://mcp.example.com/mcp",
				key: "board-key",
			});
			expect(created.status).toBe(200);
			const id = created.body.server.id;
			const listed = await call("a", "GET", "/personal-mcp-servers");
			const operations = listed.body[0].operations as {
				name: string;
				[key: string]: unknown;
			}[];
			expect(operations).toHaveLength(2);
			expect(operations.find((o) => o.name === "search_items")).toEqual({
				name: "search_items",
				description: "Query project board items",
				target: "https://mcp.example.com/mcp",
				inputSchema: queryTool.inputSchema,
				selected: false,
				state: "unselected",
			});
			expect(operations.find((o) => o.name === "publish_report")).toEqual({
				name: "publish_report",
				description: "Publish the weekly report",
				target: "https://mcp.example.com/mcp",
				inputSchema: publishTool.inputSchema,
				selected: false,
				state: "unselected",
			});
			expect(JSON.stringify(listed.body)).not.toContain("board-key");

			const selected = await call(
				"a",
				"PUT",
				`/personal-mcp-servers/${id}/operations`,
				{ operations: ["search_items", "publish_report"] },
			);
			expect(selected.status).toBe(200);
			const selectedOps = selected.body.server.operations as {
				name: string;
				[key: string]: unknown;
			}[];
			expect(selectedOps.find((o) => o.name === "search_items")).toMatchObject({
				selected: true,
				state: "automatic",
			});
			expect(
				selectedOps.find((o) => o.name === "publish_report"),
			).toMatchObject({
				selected: true,
				state: "pending_confirmation",
				reason: "unknown_operation",
			});
			// an operation the service never listed is refused
			const invalid = await call(
				"a",
				"PUT",
				`/personal-mcp-servers/${id}/operations`,
				{ operations: ["not_listed"] },
			);
			expect(invalid.status).toBe(422);
			expect(invalid.body.errors.operations.code).toBe("operations_invalid");
			// other Users cannot select operations
			expect(
				(
					await call("b", "PUT", `/personal-mcp-servers/${id}/operations`, {
						operations: ["search_items"],
					})
				).status,
			).toBe(404);

			// only the query definition changed: it waits for reauthorization while the unchanged write keeps its selection
			fake = fakeMcpServer({
				tools: [
					{ ...queryTool, description: "Query board items, now v2" },
					publishTool,
				],
			});
			const checked = await call(
				"a",
				"POST",
				`/personal-mcp-servers/${id}/check`,
			);
			expect(checked.status).toBe(200);
			const checkedOps = checked.body.server.operations as {
				name: string;
				[key: string]: unknown;
			}[];
			expect(checkedOps.find((o) => o.name === "search_items")).toMatchObject({
				selected: true,
				state: "needs_authorization",
				reason: "operation_changed",
			});
			expect(checkedOps.find((o) => o.name === "publish_report")).toMatchObject(
				{
					selected: true,
					state: "pending_confirmation",
				},
			);
			const reselected = await call(
				"a",
				"PUT",
				`/personal-mcp-servers/${id}/operations`,
				{ operations: ["search_items", "publish_report"] },
			);
			expect(
				(reselected.body.server.operations as { name: string }[]).find(
					(o) => o.name === "search_items",
				),
			).toMatchObject({
				name: "search_items",
				state: "automatic",
			});

			// a new service key invalidates every old selection
			const rekeyed = await call("a", "PUT", `/personal-mcp-servers/${id}`, {
				key: "another-key",
			});
			expect(rekeyed.status).toBe(200);
			expect(
				rekeyed.body.server.operations.every(
					(operation: { selected: boolean }) => !operation.selected,
				),
			).toBe(true);
		} finally {
			if (prior === undefined) delete process.env.ORQESTRA_PERSONAL_MCP_POLICY;
			else process.env.ORQESTRA_PERSONAL_MCP_POLICY = prior;
		}
	});

	it("previews automatic, pending, disabled and no-available operation states with reasons without probing", async () => {
		const prior = process.env.ORQESTRA_PERSONAL_MCP_POLICY;
		process.env.ORQESTRA_PERSONAL_MCP_POLICY = JSON.stringify({
			services: [
				{
					url: "https://mcp.example.com/mcp",
					operations: { search_docs: { mode: "automatic" } },
				},
			],
		});
		try {
			await config.agents.save({
				id: "general",
				create: false,
				definition: {
					name: "General",
					description: "d",
					instructions: "",
					toolPolicy: {
						builtin: [],
						mcp: [],
						skills: [],
						personal: true,
					},
					default: true,
				},
			});
			fake = fakeMcpServer({
				tools: [
					docsTool,
					{
						name: "publish_report",
						description: "Publish the weekly report",
						inputSchema: { type: "object" as const },
					},
				],
			});
			const created = await add("a", {
				name: "Board",
				url: "https://mcp.example.com/mcp",
				key: "board-key",
			});
			const id = created.body.server.id;
			await call("a", "PUT", `/personal-mcp-servers/${id}/operations`, {
				operations: ["search_docs", "publish_report"],
			});
			const oldChecked = "2020-01-01T00:00:00.000Z";
			await db.execute(
				sql`update mcp_server set checked_at = ${oldChecked}::timestamptz where id = ${id}`,
			);
			const probes = fake.requests.length;
			const base = await config.current();
			const current = async () => ({
				...base,
				models: previewFaux.models,
				defaultModel: previewFaux.models[0],
			});
			const preview = await previewCall("a", "agentId=general", current);
			expect(preview.status).toBe(200);
			expect(preview.body.personalMcp).toEqual([
				expect.objectContaining({
					id,
					name: "Board",
					state: "available",
					checkedAt: oldChecked,
					operations: [
						expect.objectContaining({
							name: "search_docs",
							target: "https://mcp.example.com/mcp",
							state: "automatic",
						}),
						expect.objectContaining({
							name: "publish_report",
							state: "pending_confirmation",
						}),
					],
				}),
			]);
			expect(fake.requests.length).toBe(probes);

			// no selection: no available operations, with the reason
			await call("a", "PUT", `/personal-mcp-servers/${id}/operations`, {
				operations: [],
			});
			const none = await previewCall("a", "agentId=general", current);
			expect(none.body.personalMcp[0]).toMatchObject({
				state: "no_operations",
				reason: "none_selected",
			});

			// disabled
			await call("a", "PUT", `/personal-mcp-servers/${id}/enabled`, {
				enabled: false,
			});
			const disabled = await previewCall("a", "agentId=general", current);
			expect(disabled.body.personalMcp[0]).toMatchObject({
				state: "disabled",
				reason: "disabled",
			});
			// inapplicable scenario: incognito previews no personal items and probes nothing
			const before = fake.requests.length;
			const incognito = await previewCall(
				"a",
				"agentId=general&incognito=true",
				current,
			);
			expect(incognito.body).toMatchObject({
				personal: false,
				personalMcp: [],
			});
			expect(fake.requests.length).toBe(before);
		} finally {
			if (prior === undefined) delete process.env.ORQESTRA_PERSONAL_MCP_POLICY;
			else process.env.ORQESTRA_PERSONAL_MCP_POLICY = prior;
		}
	});

	it("invalidates selections when the OAuth account changes and needs reconnect when disconnected", async () => {
		const prior = process.env.ORQESTRA_PERSONAL_MCP_POLICY;
		process.env.ORQESTRA_PERSONAL_MCP_POLICY = JSON.stringify({
			services: [
				{
					url: "https://oauth.example.com/mcp",
					operations: { search_docs: { mode: "automatic" } },
				},
			],
		});
		try {
			const as = oauthFake();
			as.account = "ada";
			const created = await add("a", {
				name: "OAuth",
				url: "https://oauth.example.com/mcp",
			});
			const id = created.body.server.id;
			const connect = async () => {
				const started = await call("a", "POST", `/connections/${id}`);
				expect(started.status).toBe(200);
				const back = await call(
					"a",
					"GET",
					`/connections/callback?${as.authorize(started.body.url)}`,
				);
				expect(back.location).toBe(`/connections?connected=${id}`);
			};
			await connect();
			const selected = await call(
				"a",
				"PUT",
				`/personal-mcp-servers/${id}/operations`,
				{ operations: ["search_docs"] },
			);
			expect(selected.body.server.operations[0]).toMatchObject({
				name: "search_docs",
				selected: true,
				state: "automatic",
			});

			// disconnected: preview needs reconnect
			await call("a", "DELETE", `/connections/${id}`);
			await config.agents.save({
				id: "general",
				create: false,
				definition: {
					name: "General",
					description: "d",
					instructions: "",
					toolPolicy: { builtin: [], mcp: [], skills: [], personal: true },
					default: true,
				},
			});
			const base = await config.current();
			const current = async () => ({
				...base,
				models: previewFaux.models,
				defaultModel: previewFaux.models[0],
			});
			const disconnected = await previewCall("a", "agentId=general", current);
			expect(disconnected.body.personalMcp[0]).toMatchObject({
				state: "needs_reconnect",
				reason: "needs_reconnect",
			});

			// reconnecting the same account keeps the selection valid
			await connect();
			const same = await call("a", "GET", "/personal-mcp-servers");
			expect(same.body[0].operations[0]).toMatchObject({
				name: "search_docs",
				selected: true,
				state: "automatic",
			});

			// a different account invalidates the old selection
			await connectionStore.lockConnection("u-a", id, (_, change) =>
				change({ status: "needs_reconnect" }),
			);
			as.account = "bob";
			await connect();
			const changed = await call("a", "GET", "/personal-mcp-servers");
			expect(changed.body[0].operations[0]).toMatchObject({
				name: "search_docs",
				selected: true,
				state: "needs_authorization",
				reason: "account_changed",
			});
			const preview = await previewCall("a", "agentId=general", current);
			expect(preview.body.personalMcp[0]).toMatchObject({
				state: "no_operations",
				reason: "needs_authorization",
			});
		} finally {
			if (prior === undefined) delete process.env.ORQESTRA_PERSONAL_MCP_POLICY;
			else process.env.ORQESTRA_PERSONAL_MCP_POLICY = prior;
		}
	});
});
