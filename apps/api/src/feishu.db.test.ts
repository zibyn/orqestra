import { afterAll, beforeEach, describe, expect, it } from "bun:test";
import type { Conversations } from "@orqestra/conversations";
import { db } from "@orqestra/db";
import { memoryStore } from "@orqestra/db/store";
import { fakeFeishu } from "@orqestra/integrations/testing";
import { connectionStore, connectionToken } from "@orqestra/mcp";
import { sql } from "drizzle-orm";
import { createApp } from "./app.ts";
import { createCapabilities } from "./capabilities.ts";

// Feishu as one card: the Admin saves the self-built app's id and secret, and a User's one Connection to Feishu's MCP Server, signed
// in to through that app with PKCE, links their Feishu account by its open_id; through the api and the MCP SDK's token requests,
// against a migrated, throwaway Postgres: TEST_DATABASE_URL is wiped before every test. Feishu is a fake behind the injected fetch.
const url = process.env.TEST_DATABASE_URL;

const users: Record<string, { id: string; name: string; admin: boolean }> = {
	a1: { id: "a1", name: "Ada", admin: true },
	u1: { id: "u1", name: "Uma", admin: false },
};

let fs = fakeFeishu();
/** Feishu answering user_info with a 5xx. */
let userInfoFails = false;
const orqestraUrl = "https://orqestra.example.com";
const config = createCapabilities(db, memoryStore().store);
/** Reloads the MCP Servers here at once, as every process does on the NOTIFY of a change: truncating sends none. */
const reload = () => config.mcpServers.write(async () => {});
const api = createApp({
	config,
	session: async (request) => ({
		user: users[request.headers.get("x-user") ?? ""] ?? null,
		cookies: [],
	}),
	auth: () => new Response(null, { status: 404 }),
	conversations: {} as Conversations,
	orqestraUrl,
	// looked up per request, so each test's fake is used
	fetch: (input, init) =>
		userInfoFails && String(input).includes("/authen/v1/user_info")
			? Promise.resolve(new Response("unavailable", { status: 503 }))
			: fs.fetch(input, init),
});

async function call(
	method: string,
	path: string,
	{ body, user = "a1" }: { body?: unknown; user?: string } = {},
) {
	const response = await api.handle(
		new Request(`http://localhost/api${path}`, {
			method,
			headers: {
				"x-user": user,
				...(body === undefined ? {} : { "content-type": "application/json" }),
			},
			body: body === undefined ? undefined : JSON.stringify(body),
		}),
	);
	const text = await response.text();
	return {
		status: response.status,
		location: response.headers.get("location"),
		text,
		body: text ? JSON.parse(text) : null,
	};
}

describe.skipIf(!url)("Feishu's own MCP Server through the api", () => {
	const reset = async () => {
		await db.execute(
			sql`truncate integration_installation, mcp_server, "user" cascade`,
		);
		await reload();
		fs = fakeFeishu();
		userInfoFails = false;
	};
	beforeEach(async () => {
		await reset();
		for (const { id, name } of Object.values(users))
			await db.execute(
				sql`insert into "user" (id, name, email, last_active_at) values (${id}, ${name}, ${`${id}@example.com`}, now())`,
			);
	});
	afterAll(reset);

	it("links the User's Feishu account by their one Connection through the self-built app, and keeps it refreshed as Feishu rotates its refresh token", async () => {
		const saved = await call("PUT", "/feishu/credentials", {
			body: { appId: fs.appId, appSecret: fs.appSecret },
		});
		expect(saved.status).toBe(200);
		await reload();
		// the redirect URL the Admin registers under 安全设置
		expect(
			(await call("GET", "/feishu/credentials")).body.setup,
		).toContainEqual(
			expect.objectContaining({
				copy: [`${orqestraUrl}/api/connections/callback`],
			}),
		);
		expect(
			(await call("GET", "/integrations", { user: "u1" })).body,
		).toContainEqual(
			expect.objectContaining({ kind: "feishu", mcp: "feishu", account: null }),
		);

		const started = await call("POST", "/connections/feishu", { user: "u1" });
		expect(started.status).toBe(200);
		const authorize = new URL(started.body.url);
		expect(authorize.searchParams.get("scope")?.split(" ")).toContain(
			"offline_access",
		);
		const back = await call(
			"GET",
			`/connections/callback?${fs.authorize(authorize.href)}`,
			{ user: "u1" },
		);
		expect(back.location).toBe("/connections?connected=feishu");
		// the SDK's form, with the PKCE verifier and the redirect URL, the client's secret in it
		expect(fs.tokenRequests).toEqual([
			expect.objectContaining({
				grant_type: "authorization_code",
				client_id: fs.appId,
				client_secret: fs.appSecret,
				redirect_uri: `${orqestraUrl}/api/connections/callback`,
				code_verifier: expect.any(String),
			}),
		]);
		expect(
			(
				await db.execute(
					sql`select external_id, user_id, name from integration_account`,
				)
			).rows,
		).toEqual([{ external_id: "ou_uma", user_id: "u1", name: "Uma" }]);
		const connections = await call("GET", "/connections", { user: "u1" });
		expect(connections.body).toMatchObject([
			{ id: "feishu", status: "connected" },
		]);
		expect(connections.text).not.toContain("u-");

		// a refresh token is used once: the new one Feishu answers is the one stored
		const before = (await connectionStore.connection("u1", "feishu"))?.tokens;
		const server = (await config.mcpServers.current()).allMcpServers.feishu;
		if (!server) throw new Error("no Feishu MCP Server");
		const token = await connectionToken(connectionStore, "u1", "feishu", {
			server,
			fetch: fs.fetch,
			// an hour's margin over tokens that last two: refreshed now
			marginMs: 3 * 3600_000,
		});
		const after = (await connectionStore.connection("u1", "feishu"))?.tokens;
		expect(fs.tokenRequests.at(-1)).toMatchObject({
			grant_type: "refresh_token",
			refresh_token: before?.refresh_token,
		});
		expect(token).toBe(after?.access_token);
		expect(after?.access_token).not.toBe(before?.access_token);
		expect(after?.refresh_token).not.toBe(before?.refresh_token);
		expect(fs.refreshTokens.has(after?.refresh_token ?? "")).toBe(true);
		expect(fs.refreshTokens.has(before?.refresh_token ?? "")).toBe(false);
	});

	it("ends the Connection and says it failed when Feishu does not say whose account it is, so the User connects again", async () => {
		await call("PUT", "/feishu/credentials", {
			body: { appId: fs.appId, appSecret: fs.appSecret },
		});
		await reload();
		userInfoFails = true;
		const started = await call("POST", "/connections/feishu", { user: "u1" });
		const back = await call(
			"GET",
			`/connections/callback?${fs.authorize(started.body.url)}`,
			{ user: "u1" },
		);
		expect(back.location).toBe("/connections?error=failed");
		expect(await connectionStore.connection("u1", "feishu")).toBeUndefined();
		expect(
			(await db.execute(sql`select user_id from integration_account`)).rows,
		).toEqual([]);

		// connecting again, Feishu answering, links the account
		userInfoFails = false;
		const again = await call("POST", "/connections/feishu", { user: "u1" });
		expect(again.status).toBe(200);
		expect(
			(
				await call(
					"GET",
					`/connections/callback?${fs.authorize(again.body.url)}`,
					{ user: "u1" },
				)
			).location,
		).toBe("/connections?connected=feishu");
		expect(
			(await db.execute(sql`select user_id from integration_account`)).rows,
		).toEqual([{ user_id: "u1" }]);
	});
});
