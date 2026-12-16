import { afterAll, beforeEach, describe, expect, it } from "bun:test";
import type { Conversations } from "@orqestra/conversations";
import { db } from "@orqestra/db";
import { memoryStore } from "@orqestra/db/store";
import { fakeGitHub } from "@orqestra/integrations/testing";
import { sql } from "drizzle-orm";
import { createApp } from "./app.ts";
import { createCapabilities } from "./capabilities.ts";

// GitHub as one card: the Admin saves the GitHub App's credentials, and a User's one Connection to GitHub's MCP Server, which
// Orqestra keeps itself, links their GitHub account; through the api, against a migrated, throwaway Postgres: TEST_DATABASE_URL is
// wiped before every test. GitHub is a fake behind the injected fetch.
const url = process.env.TEST_DATABASE_URL;

const users: Record<string, { id: string; name: string; admin: boolean }> = {
	a1: { id: "a1", name: "Ada", admin: true },
	u1: { id: "u1", name: "Uma", admin: false },
};

let gh = fakeGitHub();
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
	fetch: (input, init) => gh.fetch(input, init),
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

describe.skipIf(!url)("GitHub's own MCP Server through the api", () => {
	const reset = async () => {
		await db.execute(
			sql`truncate integration_installation, mcp_server, "user" cascade`,
		);
		await reload();
		gh = fakeGitHub();
	};
	beforeEach(async () => {
		await reset();
		for (const { id, name } of Object.values(users))
			await db.execute(
				sql`insert into "user" (id, name, email, last_active_at) values (${id}, ${name}, ${`${id}@example.com`}, now())`,
			);
	});
	afterAll(reset);

	const fields = () => {
		const { installationId: _, ...rest } = gh.credentials;
		return rest;
	};
	const setUp = async () => {
		const saved = await call("PUT", "/github/credentials", {
			body: fields(),
		});
		expect(saved.status).toBe(200);
		expect(saved.body.errors).toEqual({});
		const setup = await call(
			"GET",
			"/github/setup?installation_id=678&setup_action=install",
		);
		expect(setup).toMatchObject({ status: 302, location: "/console/github" });
		await reload();
	};
	const installSetup = (query: string, user = "a1") =>
		call("GET", `/github/setup?${query}`, { user });
	const accounts = async () =>
		(
			await db.execute(
				sql`select external_id, user_id, name from integration_account`,
			)
		).rows;

	it("is listed for the Admin as GitHub's, a Git Host, and is not theirs to edit, disable or delete", async () => {
		await setUp();
		const listed = await call("GET", "/mcp-servers");
		expect(listed.body).toMatchObject([
			{
				id: "github",
				name: "GitHub",
				url: "https://api.githubcopilot.com/mcp/",
				auth: "oauth",
				integration: "github",
				oauthClientId: "Iv1.client",
				git: {
					host: "github.com",
					username: "x-access-token",
					tokenEnv: "GH_TOKEN",
				},
			},
		]);
		expect(listed.text).not.toContain("client-s3cret");
		const managed = { errors: { id: { code: "managed" } } };
		expect(
			await call("POST", "/mcp-servers", {
				body: {
					id: "github",
					create: false,
					name: "Mine",
					url: "https://mcp.example.com/mcp",
					enabled: true,
					headers: [],
				},
			}),
		).toMatchObject({ status: 409, body: managed });
		expect(
			await call("PUT", "/mcp-servers/enabled", {
				body: { id: "github", enabled: false },
			}),
		).toMatchObject({ status: 409, body: managed });
		expect(await call("DELETE", "/mcp-servers/github")).toMatchObject({
			status: 409,
			body: managed,
		});
		// people's authorization comes back as their Connection's, and the app's installation to its Setup URL
		const setup = (await call("GET", "/github/credentials")).body.setup;
		expect(setup).toContainEqual(
			expect.objectContaining({
				copy: [`${orqestraUrl}/api/connections/callback`],
			}),
		);
		expect(setup).toContainEqual(
			expect.objectContaining({
				copy: [`${orqestraUrl}/api/github/setup`],
			}),
		);
	});

	it("records the Installation ID GitHub's Setup URL redirects with, and refuses one the App does not own", async () => {
		const saved = await call("PUT", "/github/credentials", {
			body: fields(),
		});
		expect(saved.body.errors).toEqual({});
		// saved, but not installed until GitHub's Setup URL reports the installation
		expect(
			(await call("GET", "/github/credentials")).body.installation,
		).toEqual({ workspace: null });

		// another installation, not this App's: GitHub's API refuses it
		expect(
			await installSetup("installation_id=679&setup_action=install"),
		).toMatchObject({
			status: 302,
			location: "/console/github?error=setup_failed",
		});
		// a callback without a usable id
		expect(await installSetup("setup_action=install")).toMatchObject({
			status: 302,
			location: "/console/github?error=setup_invalid",
		});
		// an Admin installs it, not a Member or anyone signed out
		expect(
			await installSetup("installation_id=678&setup_action=install", "u1"),
		).toMatchObject({ status: 403 });
		expect((await call("GET", "/github/setup", { user: "" })).status).toBe(401);

		expect(
			await installSetup("installation_id=678&setup_action=install"),
		).toMatchObject({
			status: 302,
			location: "/console/github",
		});
		expect(
			(await call("GET", "/github/credentials")).body.installation,
		).toEqual({ workspace: "acme" });
	});

	it("links the User's GitHub account by their one Connection to it, and unlinks it when they disconnect", async () => {
		await setUp();
		const integration = (await call("GET", "/integrations", { user: "u1" }))
			.body;
		expect(integration).toContainEqual(
			expect.objectContaining({ kind: "github", mcp: "github", account: null }),
		);
		expect((await call("POST", "/github/account", { user: "u1" })).status).toBe(
			404,
		);

		const started = await call("POST", "/connections/github", { user: "u1" });
		expect(started.status).toBe(200);
		const authorize = new URL(started.body.url);
		expect(`${authorize.origin}${authorize.pathname}`).toBe(
			"https://github.com/login/oauth/authorize",
		);
		expect(authorize.searchParams.get("client_id")).toBe("Iv1.client");
		const back = await call(
			"GET",
			`/connections/callback?${gh.authorize(authorize.href)}`,
			{ user: "u1" },
		);
		expect(back.location).toBe("/connections?connected=github");
		expect(await accounts()).toEqual([
			{ external_id: "4242", user_id: "u1", name: "octocat" },
		]);
		const connections = await call("GET", "/connections", { user: "u1" });
		expect(connections.body).toMatchObject([
			{ id: "github", status: "connected" },
		]);
		const [token] = gh.userTokens;
		expect(connections.text).not.toContain(token);

		expect(
			(await call("DELETE", "/connections/github", { user: "u1" })).status,
		).toBe(200);
		expect(await accounts()).toEqual([]);
		expect(gh.revoked).toEqual([token]);
		expect(
			(await call("GET", "/connections", { user: "u1" })).body,
		).toMatchObject([{ id: "github", status: "none" }]);
	});

	it("hides it with GitHub: disabling the Integration disables it, and Users can no longer connect", async () => {
		await setUp();
		await call("PUT", "/github/enabled", { body: { enabled: false } });
		await reload();
		expect((await call("GET", "/mcp-servers")).body).toMatchObject([
			{ id: "github", enabled: false },
		]);
		expect(
			(await call("POST", "/connections/github", { user: "u1" })).status,
		).toBe(409);
	});
});
