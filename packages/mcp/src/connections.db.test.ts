import { afterAll, beforeEach, describe, expect, it } from "vitest";

// Connections kept in a migrated, throwaway Postgres: TEST_DATABASE_URL is wiped before every test
const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;
const { db } = await import("@orqestra/db");
const { mcpServer } = await import("@orqestra/db/schema");
const { sql } = await import("drizzle-orm");
const { connectionStore, deleteConnection } = await import("./connections.ts");
const { connectionToken, finishConnection, openMcpTools, startConnection } =
	await import("./index.ts");
const { fakeAuthorizationServer, fakeMcpServer } = await import("./testing.ts");

const never = new AbortController().signal;

describe.skipIf(!url)("Connections in Postgres", () => {
	const reset = () => db.execute(sql`truncate mcp_server cascade`);
	beforeEach(reset);
	afterAll(reset);

	it("refreshes once when two Runs meet an expired token together: the second uses the first's new token", async () => {
		const as = fakeAuthorizationServer();
		const github = {
			name: "GitHub",
			url: as.resource,
			headers: {},
			auth: "oauth" as const,
		};
		await db.insert(mcpServer).values({ ...github, id: "github", headers: [] });
		const mcp = as.guard(
			fakeMcpServer({
				tools: [
					{
						name: "echo",
						inputSchema: { type: "object" },
						call: () => ({ content: [{ type: "text", text: "ok" }] }),
					},
				],
			}).fetch,
		);
		const fetch = (input: string | URL, init?: RequestInit) =>
			new URL(input).origin === new URL(as.resource).origin
				? mcp(input, init)
				: as.fetch(input, init);
		const context = {
			userId: "ada",
			serverId: "github",
			server: github,
			store: connectionStore,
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
			openMcpTools({ mcpServers: { github } }, ["mcp:github"], {
				signal: never,
				fetch,
				userId: "ada",
				connections: connectionStore,
			});
		const runs = await Promise.all([open(), open()]);
		as.accessTokens.clear();
		const results = await Promise.all(
			runs.map((r) => r.tools[0].execute("1", {}, never)),
		);
		expect(results.map((r) => r.content)).toEqual([
			[{ type: "text", text: "ok" }],
			[{ type: "text", text: "ok" }],
		]);
		expect(as.refreshed).toBe(1);
		const saved = await connectionStore.connection("ada", "github");
		expect(saved?.status).toBe("connected");
		expect(as.accessTokens.has(saved?.tokens?.access_token ?? "")).toBe(true);
		await Promise.all(runs.map((r) => r.close()));
	});

	it("refreshes once when two Runs ask for an expiring token together, as GitHub's single-use refresh token needs", async () => {
		const as = fakeAuthorizationServer();
		as.github = true;
		const github = {
			name: "GitHub",
			url: as.resource,
			headers: {},
			auth: "oauth" as const,
		};
		await db.insert(mcpServer).values({ ...github, id: "github", headers: [] });
		const context = {
			userId: "ada",
			serverId: "github",
			server: github,
			store: connectionStore,
			orqestraUrl: "http://localhost:3000",
			fetch: as.fetch,
		};
		const started = await startConnection(context);
		if (!("url" in started)) throw new Error(started.detail);
		await finishConnection(
			{ ...context, server: async () => github },
			as.authorize(started.url),
		);

		// an hour's margin over tokens that last one
		const token = () =>
			connectionToken(connectionStore, "ada", "github", {
				server: github,
				fetch: as.fetch,
				marginMs: 2 * 3600_000,
			});
		const [a, b] = await Promise.all([token(), token()]);
		expect(as.refreshed).toBe(1);
		const saved = await connectionStore.connection("ada", "github");
		expect(saved?.status).toBe("connected");
		expect([a, b]).toEqual([
			saved?.tokens?.access_token,
			saved?.tokens?.access_token,
		]);
		expect(as.accessTokens.has(a ?? "")).toBe(true);
	});

	it("revokes a deleted Connection at the revocation endpoint its server names, without discovering it", async () => {
		const as = fakeAuthorizationServer();
		const authorization = {
			issuer: "https://auth.example.com",
			authorizationEndpoint: "https://auth.example.com/authorize",
			tokenEndpoint: "https://auth.example.com/token",
			revocationEndpoint: "https://auth.example.com/revoke",
			scope: "read,write",
		};
		const linear = {
			name: "Linear",
			url: as.resource,
			headers: {},
			auth: "oauth" as const,
			oauthClient: { client_id: "orqestra" },
			authorization,
		};
		await db.insert(mcpServer).values({
			id: "linear",
			name: linear.name,
			url: linear.url,
			auth: "oauth",
			oauthClientId: "orqestra",
			authorization,
			headers: [],
		});
		const fetched: string[] = [];
		const fetch = (input: string | URL, init?: RequestInit) => {
			fetched.push(String(input));
			return as.fetch(input, init);
		};
		const context = {
			userId: "ada",
			serverId: "linear",
			server: linear,
			store: connectionStore,
			orqestraUrl: "http://localhost:3000",
			fetch,
		};
		const started = await startConnection(context);
		if (!("url" in started)) throw new Error(started.detail);
		await finishConnection(
			{ ...context, server: async () => linear },
			as.authorize(started.url),
		);
		const saved = await connectionStore.connection("ada", "linear");
		expect(saved?.issuer).toBe(authorization.issuer);

		expect(await deleteConnection("ada", "linear", { fetch })).toBe(true);
		expect(as.revoked).toEqual([
			{
				token: saved?.tokens?.refresh_token,
				hint: "refresh_token",
				clientId: "orqestra",
			},
		]);
		expect(fetched.filter((u) => u.includes("/.well-known/"))).toEqual([]);
	});
});
