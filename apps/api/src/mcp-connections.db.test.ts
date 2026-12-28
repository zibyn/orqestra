import { afterAll, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { createConversations } from "@orqestra/conversations";
import { db } from "@orqestra/db";
import { user as userRecord } from "@orqestra/db/schema";
import { memoryStore } from "@orqestra/db/store";
import { connectionStore, connectionToken } from "@orqestra/mcp";
import { fakeAuthorizationServer } from "@orqestra/mcp/testing";
import { sql } from "drizzle-orm";
import { createApp } from "./app.ts";
import { createCapabilities } from "./capabilities.ts";

const config = createCapabilities(db, memoryStore().store);

// A User's Connections through the api, against a migrated, throwaway Postgres: TEST_DATABASE_URL is wiped before every test.
// The MCP Server and its authorization server are fakes behind the injected fetch.
const url = process.env.TEST_DATABASE_URL;

const users: Record<string, { id: string; name: string; admin: boolean }> = {
	a1: { id: "a1", name: "Ada", admin: true },
	u1: { id: "u1", name: "Uma", admin: false },
	u2: { id: "u2", name: "Ugo", admin: false },
	u3: { id: "u3", name: "Ida", admin: false },
};

let as = fakeAuthorizationServer();
const apps = {
	https: "https://orqestra.example.com",
	http: "http://orqestra.internal",
};
const app = (orqestraUrl: string) =>
	createApp({
		config: config,
		session: async (request) => ({
			user: users[request.headers.get("x-user") ?? ""] ?? null,
			cookies: [],
		}),
		auth: () => new Response(null, { status: 404 }),
		conversations: createConversations({
			store: memoryStore().store,
			capabilities: config,
			fetch: (input, init) => as.fetch(input, init),
			connections: connectionStore,
		}),
		orqestraUrl,
		// looked up per request, so each test's fake is used
		fetch: (input, init) => as.fetch(input, init),
	});
const api = { https: app(apps.https), http: app(apps.http) };

async function call(
	user: string,
	method: string,
	path: string,
	{ body, on = "https" }: { body?: unknown; on?: keyof typeof api } = {},
) {
	const response = await api[on].handle(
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
		body: text ? JSON.parse(text) : null,
	};
}

const github = {
	id: "github",
	create: true,
	name: "GitHub",
	url: "https://mcp.example.com/mcp",
	enabled: true,
	headers: [] as { name: string; value: string }[],
};
const save = async (
	server: Partial<typeof github> & Record<string, unknown>,
) => {
	const { body } = await call("a1", "POST", "/mcp-servers", {
		body: { ...github, ...server },
	});
	expect(body.errors).toEqual({});
};

/** Starts connecting as `user`: the authorization URL. */
const start = async (user: string, on: keyof typeof api = "https") => {
	const { status, body } = await call(user, "POST", "/connections/github", {
		on,
	});
	expect(status).toBe(200);
	return new URL(body.url);
};
const callback = (
	user: string,
	query: URLSearchParams,
	on: keyof typeof api = "https",
) => call(user, "GET", `/connections/callback?${query}`, { on });
const listed = async (user: string) =>
	(await call(user, "GET", "/connections")).body;

describe.skipIf(!url)("a User's Connections through the api", () => {
	const reset = async () => {
		await db.execute(sql`truncate mcp_server, agent cascade`);
		// the config needs a default Agent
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
		as = fakeAuthorizationServer();
		// the names the Admin sees, from the local User records
		await db
			.insert(userRecord)
			.values(
				Object.values(users).map(({ id, name }) => ({
					id,
					name,
					lastActiveAt: new Date(),
				})),
			)
			.onConflictDoNothing();
	};
	beforeEach(reset);
	afterAll(reset);

	it("connects in the authorization server's own page, then lists the server connected", async () => {
		await save({});
		await config.agents.save({
			id: "coder",
			create: true,
			definition: {
				name: "Coder",
				description: "d",
				instructions: "",
				toolPolicy: {
					builtin: [],
					mcp: ["github"],
					skills: [],
					personal: false,
				},
			},
		});
		expect(await listed("u1")).toEqual([
			{
				id: "github",
				name: "GitHub",
				disabled: false,
				agents: ["General", "Coder"],
				status: "none",
				connectedAt: null,
			},
		]);
		// narrowed to the Agents that list it: the default Agent no longer inherits every Tool
		await config.agents.save({
			id: "general",
			create: false,
			definition: {
				name: "General",
				description: "d",
				instructions: "",
				default: true,
				toolPolicy: {
					builtin: [],
					mcp: ["github"],
					skills: [],
					personal: false,
				},
			},
		});
		expect(await listed("u1")).toEqual([
			{
				id: "github",
				name: "GitHub",
				disabled: false,
				agents: ["General", "Coder"],
				status: "none",
				connectedAt: null,
			},
		]);

		// one Agent inherits every Tool while another narrows away from this Server: not every Agent uses it
		await config.agents.save({
			id: "general",
			create: false,
			definition: {
				name: "General",
				description: "d",
				instructions: "",
				default: true,
				toolPolicy: {
					builtin: "all",
					mcp: "all",
					skills: [],
					personal: false,
				},
			},
		});
		await config.agents.save({
			id: "coder",
			create: false,
			definition: {
				name: "Coder",
				description: "d",
				instructions: "",
				toolPolicy: {
					builtin: ["search"],
					mcp: [],
					skills: [],
					personal: false,
				},
			},
		});
		expect(await listed("u1")).toEqual([
			{
				id: "github",
				name: "GitHub",
				disabled: false,
				agents: ["General"],
				status: "none",
				connectedAt: null,
			},
		]);

		const authorization = await start("u1");
		expect(authorization.origin).toBe("https://as.example.com");
		const q = authorization.searchParams;
		expect(q.get("state")).toBeTruthy();
		expect(q.get("code_challenge_method")).toBe("S256");
		expect(q.get("resource")).toBe(github.url);
		expect(q.get("redirect_uri")).toBe(
			`${apps.https}/api/connections/callback`,
		);

		const back = await callback("u1", as.authorize(authorization.href));
		expect(back.status).toBe(302);
		expect(back.location).toBe("/connections?connected=github");
		const [row] = await listed("u1");
		expect(row.status).toBe("connected");
		expect(new Date(row.connectedAt).getTime()).toBeGreaterThan(
			Date.now() - 60_000,
		);
		expect(JSON.stringify(row)).not.toContain("access-");
	});

	it("never connects on a wrong, used, expired or another User's state, or an iss that is not the authorization server's", async () => {
		await save({});
		const failed = async (
			user: string,
			query: URLSearchParams,
			error: string,
		) => {
			const back = await callback(user, query);
			expect(back.status).toBe(302);
			expect(back.location).toBe(`/connections?error=${error}`);
		};

		const theirs = as.authorize((await start("u2")).href);
		await failed("u1", theirs, "state_invalid");
		const wrong = as.authorize((await start("u1")).href);
		wrong.set("state", "guessed");
		await failed("u1", wrong, "state_invalid");

		const forged = as.authorize((await start("u1")).href);
		forged.set("iss", "https://evil.example.com");
		forged.set("error", "access_denied");
		await failed("u1", forged, "issuer_mismatch");

		const late = as.authorize((await start("u1")).href);
		await db.execute(
			sql`update mcp_pending_authorization set created_at = now() - interval '1 hour'`,
		);
		await failed("u1", late, "state_invalid");

		const used = as.authorize((await start("u1")).href);
		expect((await callback("u1", used)).location).toBe(
			"/connections?connected=github",
		);
		await failed("u1", used, "state_invalid");
		expect((await listed("u2"))[0].status).toBe("none");
	});

	it("voids an earlier authorization when the User starts again", async () => {
		await save({});
		const first = as.authorize((await start("u1")).href);
		await start("u1");
		expect((await callback("u1", first)).location).toBe(
			"/connections?error=state_invalid",
		);
	});

	it("says when the User declined at the authorization server", async () => {
		await save({});
		const q = as.authorize((await start("u1")).href);
		q.delete("code");
		q.set("error", "access_denied");
		expect((await callback("u1", q)).location).toBe(
			"/connections?error=denied",
		);
		expect((await listed("u1"))[0].status).toBe("none");
	});

	it("uses the pre-registered Client when the Admin filled one in", async () => {
		as.cimd = true;
		await save({ oauthClientId: "orq-app", oauthClientSecret: "s3cret" });
		const authorization = await start("u1");
		expect(authorization.searchParams.get("client_id")).toBe("orq-app");
		await callback("u1", as.authorize(authorization.href));
		expect((await listed("u1"))[0].status).toBe("connected");
		expect(as.registered).toEqual([]);
	});

	it("is its Client ID Metadata Document when the authorization server supports one and Orqestra is on https", async () => {
		as.cimd = true;
		await save({});
		const authorization = await start("u1");
		const cimd = `${apps.https}/api/connections/client-metadata.json`;
		expect(authorization.searchParams.get("client_id")).toBe(cimd);
		expect(as.registered).toEqual([]);
		await callback("u1", as.authorize(authorization.href));
		expect((await listed("u1"))[0].status).toBe("connected");

		// on plain http the authorization server could not fetch it
		const plain = await start("u2", "http");
		expect(plain.searchParams.get("client_id")).toBe(as.registered[0]);
	});

	it("serves a Client ID Metadata Document naming itself and the callback, signed out", async () => {
		const { status, body } = await call(
			"",
			"GET",
			"/connections/client-metadata.json",
		);
		expect(status).toBe(200);
		expect(body).toMatchObject({
			client_id: `${apps.https}/api/connections/client-metadata.json`,
			client_name: "Orqestra",
			redirect_uris: [`${apps.https}/api/connections/callback`],
			grant_types: ["authorization_code", "refresh_token"],
			token_endpoint_auth_method: "none",
		});
	});

	it("registers once for every User, and again when the authorization server changes", async () => {
		await save({});
		const first = await start("u1");
		await callback("u1", as.authorize(first.href));
		const second = await start("u2");
		expect(as.registered).toHaveLength(1);
		expect(second.searchParams.get("client_id")).toBe(as.registered[0]);
		await callback("u2", as.authorize(second.href));
		expect((await listed("u2"))[0].status).toBe("connected");

		as.issuer = "https://as2.example.com";
		const moved = await start("u3");
		expect(moved.origin).toBe("https://as2.example.com");
		expect(as.registered).toHaveLength(2);
		expect(moved.searchParams.get("client_id")).toBe(as.registered[1]);
		await start("u3");
		expect(as.registered).toHaveLength(2);
	});

	it("asks for a pre-registered Client when the authorization server takes no other", async () => {
		as.registration = false;
		await save({});
		const { status, body } = await call("u1", "POST", "/connections/github");
		expect(status).toBe(422);
		expect(body).toMatchObject({
			errors: { serverId: { code: "oauth_client_required" } },
		});
	});

	it("connects only to an enabled per-User OAuth server, and not twice", async () => {
		await save({});
		await save({ id: "shared", url: "https://s.example.com" });
		await save({ id: "off", enabled: false });
		const code = async (id: string) => {
			const { status, body } = await call("u1", "POST", `/connections/${id}`);
			return [status, body.errors?.serverId?.code];
		};
		expect(await code("nope")).toEqual([404, "not_found"]);
		expect(await code("shared")).toEqual([404, "not_found"]);
		expect(await code("off")).toEqual([409, "server_disabled"]);
		await callback("u1", as.authorize((await start("u1")).href));
		expect(await code("github")).toEqual([409, "connection_exists"]);
		expect((await listed("u1")).map((r: { id: string }) => r.id)).toEqual([
			"github",
			"off",
		]);
		expect((await listed("u1"))[1].disabled).toBe(true);
	});

	it("reconnects a Connection that needs it, replacing its tokens", async () => {
		await save({});
		await callback("u1", as.authorize((await start("u1")).href));
		const before = await connectionStore.connection("u1", "github");
		await connectionStore.lockConnection("u1", "github", (_, change) =>
			change({ status: "needs_reconnect" }),
		);
		expect((await listed("u1"))[0].status).toBe("needs_reconnect");

		const back = await callback("u1", as.authorize((await start("u1")).href));
		expect(back.location).toBe("/connections?connected=github");
		expect((await listed("u1"))[0].status).toBe("connected");
		const after = await connectionStore.connection("u1", "github");
		expect(after?.tokens?.access_token).not.toBe(before?.tokens?.access_token);
	});

	it("shows each User only their own Connections, and none signed out", async () => {
		await save({});
		await callback("u1", as.authorize((await start("u1")).href));
		expect((await listed("u1"))[0].status).toBe("connected");
		expect((await listed("u2"))[0].status).toBe("none");
		expect((await call("", "GET", "/connections")).status).toBe(401);
		expect((await call("", "POST", "/connections/github")).status).toBe(401);
	});

	const connect = async (user: string) =>
		expect(
			(await callback(user, as.authorize((await start(user)).href))).location,
		).toBe("/connections?connected=github");
	const disconnect = (user: string) =>
		call(user, "DELETE", "/connections/github");
	/** Revocations after an Admin's change run in the background. */
	const revocations = async (count: number) => {
		for (let i = 0; i < 100 && as.revoked.length < count; i++)
			await Bun.sleep(10);
		return as.revoked;
	};

	it("disconnects the User's own Connection and revokes its refresh token", async () => {
		await save({});
		await connect("u1");
		await connect("u2");
		expect((await disconnect("u1")).status).toBe(200);
		expect((await listed("u1"))[0].status).toBe("none");
		expect((await listed("u2"))[0].status).toBe("connected");
		expect(as.revoked).toEqual([
			{
				token: expect.stringMatching(/^refresh-/),
				hint: "refresh_token",
				clientId: as.registered[0],
			},
		]);
		expect((await disconnect("u1")).status).toBe(404);
		// an Admin cannot disconnect anyone else
		expect((await disconnect("a1")).status).toBe(404);
		expect((await listed("u2"))[0].status).toBe("connected");
	});

	it("disconnects all the same when revoking fails or the authorization server cannot revoke", async () => {
		await save({});
		await connect("u1");
		await connect("u2");
		as.revocation = "fails";
		expect((await disconnect("u1")).status).toBe(200);
		expect((await listed("u1"))[0].status).toBe("none");
		as.revocation = false;
		expect((await disconnect("u2")).status).toBe(200);
		expect((await listed("u2"))[0].status).toBe("none");
		expect(as.revoked).toEqual([]);
	});

	it("revokes as the pre-registered Client", async () => {
		await save({ oauthClientId: "orq-app", oauthClientSecret: "s3cret" });
		await connect("u1");
		await disconnect("u1");
		expect(as.revoked.map((r) => r.clientId)).toEqual(["orq-app"]);
	});

	it("revokes as the Client the Connection was made as, though another has been registered since", async () => {
		await save({});
		await connect("u1");
		// its authorization server moved: the next User connecting registers Orqestra there
		as.issuer = "https://as2.example.com";
		await start("u2");
		expect(as.registered).toHaveLength(2);
		await disconnect("u1");
		expect(as.revoked.map((r) => r.clientId)).toEqual([as.registered[0]]);
	});

	describe("at GitHub, whose authorization server lists no revocation endpoint", () => {
		const app = { oauthClientId: "orq-app", oauthClientSecret: "s3cret" };
		beforeEach(() => {
			as = fakeAuthorizationServer({
				issuer: "https://github.com/login/oauth",
			});
			as.github = true;
		});

		it("disconnects and deletes the User's grant of the App as it, which ends the access and refresh tokens", async () => {
			await save(app);
			await connect("u1");
			const [live] = as.accessTokens;
			const sent: (string | null)[] = [];
			const { fetch } = as;
			as.fetch = (input, init) => {
				if (init?.method === "DELETE")
					sent.push(new Headers(init.headers).get("authorization"));
				return fetch(input, init);
			};
			const response = await disconnect("u1");
			expect(response.status).toBe(200);
			expect(JSON.stringify(response.body)).not.toMatch(/gh[ur]_/);
			expect((await listed("u1"))[0].status).toBe("none");
			expect(as.revoked).toEqual([
				{ token: live, hint: null, clientId: "orq-app" },
			]);
			expect(sent).toEqual([`Basic ${btoa("orq-app:s3cret")}`]);
			expect(as.accessTokens.size).toBe(0);
			expect(as.refreshTokens.size).toBe(0);
		});

		it("refreshes an expired access token first, since GitHub deletes a grant only by a live one", async () => {
			await save(app);
			as.expiresIn = 0;
			await connect("u1");
			as.accessTokens.clear();
			expect((await disconnect("u1")).status).toBe(200);
			expect(as.refreshed).toBe(1);
			expect(as.revoked).toHaveLength(1);
			expect(as.accessTokens.size).toBe(0);
			expect(as.refreshTokens.size).toBe(0);
		});

		/**
		 * Ends u1's Connection by `end` while a Run refreshes its token: GitHub has issued the new tokens, the Run has not stored them
		 * yet. GitHub's tokens of u1 are all ended after.
		 */
		const endDuringRefresh = async (end: () => Promise<unknown>) => {
			await save(app);
			await connect("u1");
			let answered = () => {};
			let store = () => {};
			const refreshed = new Promise<void>((r) => {
				answered = r;
			});
			const stored = new Promise<void>((r) => {
				store = r;
			});
			const { fetch } = as;
			const held: typeof fetch = async (input, init) => {
				const response = await fetch(input, init);
				if (String(init?.body).includes("grant_type=refresh_token")) {
					answered();
					await stored;
				}
				return response;
			};
			// an hour's margin over tokens that last one
			const run = connectionToken(connectionStore, "u1", "github", {
				server: {
					url: as.resource,
					headers: {},
					oauthClient: { client_id: "orq-app", client_secret: "s3cret" },
				},
				fetch: held,
				marginMs: 2 * 3600_000,
			});
			await refreshed;
			const ending = end();
			// on until `end` waits for the Run's lock; an end that takes none is over by then
			const waiting = async () => {
				for (let i = 0; i < 100; i++) {
					const { rows } = await db.execute(
						sql`select 1 from pg_locks where locktype = 'advisory' and not granted`,
					);
					if (rows.length) return;
					await Bun.sleep(10);
				}
			};
			await Promise.race([ending, waiting()]);
			store();
			expect(await run).toMatch(/^ghu_/);
			await ending;
			expect((await listed("u1"))[0].status).toBe("none");
			expect(await revocations(1)).toHaveLength(1);
			expect(as.accessTokens.size).toBe(0);
			expect(as.refreshTokens.size).toBe(0);
		};

		it("revokes the tokens a Run was refreshing to when the User disconnects meanwhile", () =>
			endDuringRefresh(() => disconnect("u1")));

		it("revokes the tokens a Run was refreshing to when the Admin changes the server meanwhile", () =>
			endDuringRefresh(() =>
				save({ create: false, ...app, url: "https://mcp.example.com/mcp/v2" }),
			));

		/**
		 * Ends u1's Connection by `end` while a Run's refresh hangs at GitHub. The end goes on without it within seconds, deletes and
		 * revokes the Connection as stored, and logs that it did not wait.
		 */
		const endDuringHungRefresh = async (end: () => Promise<unknown>) => {
			await save(app);
			await connect("u1");
			let hanging = () => {};
			let release = () => {};
			const hangs = new Promise<void>((r) => {
				hanging = r;
			});
			const released = new Promise<void>((r) => {
				release = r;
			});
			const { fetch } = as;
			const hung: typeof fetch = async (input, init) => {
				if (String(init?.body).includes("grant_type=refresh_token")) {
					hanging();
					await released;
				}
				return fetch(input, init);
			};
			const run = connectionToken(connectionStore, "u1", "github", {
				server: {
					url: as.resource,
					headers: {},
					oauthClient: { client_id: "orq-app", client_secret: "s3cret" },
				},
				fetch: hung,
				marginMs: 2 * 3600_000,
			});
			await hangs;
			const logged = spyOn(console, "error");
			try {
				const ended = await Promise.race([
					end().then(() => true),
					Bun.sleep(10_000).then(() => false),
				]);
				expect(ended).toBe(true);
				expect((await listed("u1"))[0].status).toBe("none");
				expect(await revocations(1)).toHaveLength(1);
				expect(Bun.inspect(logged.mock.calls)).toMatch(/without waiting/);
				expect(Bun.inspect(logged.mock.calls)).not.toMatch(/gh[ur]_/);
			} finally {
				logged.mockRestore();
				release();
				await run.catch(() => {});
			}
		};

		it(
			"disconnects within seconds while a Run's refresh hangs at GitHub",
			() => endDuringHungRefresh(() => disconnect("u1")),
			20_000,
		);

		it(
			"saves the Admin's change within seconds while a Run's refresh hangs at GitHub",
			() =>
				endDuringHungRefresh(() =>
					save({
						create: false,
						...app,
						url: "https://mcp.example.com/mcp/v2",
					}),
				),
			20_000,
		);

		it("revokes with the Client's new secret when the Admin changed it and GitHub refuses the old one", async () => {
			await save(app);
			await connect("u1");
			// changed at GitHub first, then here
			as.clientSecret = "n3w";
			await save({ create: false, ...app, oauthClientSecret: "n3w" });
			expect((await listed("u1"))[0].status).toBe("none");
			expect(await revocations(1)).toHaveLength(1);
			expect(as.accessTokens.size).toBe(0);
			expect(as.refreshTokens.size).toBe(0);
		});

		it("logs both refusals when GitHub refuses the old secret and the new one", async () => {
			await save(app);
			await connect("u1");
			as.clientSecret = "n3w";
			const logged = spyOn(console, "error");
			try {
				await save({ create: false, ...app, oauthClientSecret: "other" });
				for (let i = 0; i < 100 && !logged.mock.calls.length; i++)
					await Bun.sleep(10);
				const [[, error]] = logged.mock.calls as [string, AggregateError][];
				expect(error.errors.map((e: Error) => e.message)).toEqual([
					"GitHub answered 401",
					"GitHub answered 401",
				]);
				expect(Bun.inspect(logged.mock.calls)).not.toMatch(/gh[ur]_/);
			} finally {
				logged.mockRestore();
			}
			expect((await listed("u1"))[0].status).toBe("none");
		});

		it("disconnects all the same when GitHub refuses, and logs no token", async () => {
			await save(app);
			await connect("u1");
			as.revocation = "fails";
			const logged = spyOn(console, "error");
			try {
				const response = await disconnect("u1");
				expect(response.status).toBe(200);
				expect(JSON.stringify(response.body)).not.toMatch(/gh[ur]_/);
				expect((await listed("u1"))[0].status).toBe("none");
				expect(logged).toHaveBeenCalled();
				expect(Bun.inspect(logged.mock.calls)).not.toMatch(/gh[ur]_/);
			} finally {
				logged.mockRestore();
			}
			expect(as.refreshTokens.size).toBe(1);
		});
	});

	it("ends every Connection and pending authorization when the Admin changes the URL, makes it shared with an Authorization header, or changes the pre-registered Client or the Git Host, and revokes them", async () => {
		const client = { oauthClientId: "orq-app", oauthClientSecret: "s3cret" };
		const git = {
			host: "github.com",
			username: "x-access-token",
			tokenEnv: "GH_TOKEN",
		};
		// the server as it was, and what the Admin changes
		const changes: [Record<string, unknown>, Record<string, unknown>][] = [
			[{}, { url: "https://mcp.example.com/mcp/v2" }],
			[
				{},
				{
					oauthClientId: "",
					headers: [{ name: "Authorization", value: "Bearer k" }],
				},
			],
			[{}, { oauthClientId: "orq-app-2" }],
			[{}, { oauthClientSecret: "other" }],
			// Users' tokens would go to a host they never connected to
			[{}, { git }],
			[{ git }, { git: { ...git, host: "git.example.net" } }],
			[{ git }, { git: { ...git, username: "oauth2" } }],
			[{ git }, { git: { ...git, tokenEnv: "GITHUB_TOKEN" } }],
		];
		for (const [before, change] of changes) {
			await reset();
			await save({ ...client, ...before });
			await connect("u1");
			await connect("u2");
			const pending = as.authorize((await start("u3")).href);
			await save({ create: false, ...client, ...before, ...change });
			if (change.headers) await save({ create: false, ...client });
			expect((await listed("u1"))[0].status).toBe("none");
			expect((await listed("u2"))[0].status).toBe("none");
			expect(await revocations(2)).toHaveLength(2);
			expect((await callback("u3", pending)).location).toBe(
				"/connections?error=state_invalid",
			);
		}
	});

	it("keeps Connections when the Admin renames, disables, removes the Git Host or saves the same Client and Git Host again", async () => {
		const client = {
			oauthClientId: "orq-app",
			oauthClientSecret: "s3cret",
			git: {
				host: "github.com",
				username: "x-access-token",
				tokenEnv: "GH_TOKEN",
			},
		};
		await save(client);
		await connect("u1");
		await save({ create: false, ...client, name: "GitHub!" });
		await save({ create: false, ...client, oauthClientSecret: "" });
		// Users' tokens go to fewer places
		await save({ create: false, ...client, git: undefined });
		await call("a1", "PUT", "/mcp-servers/enabled", {
			body: { id: "github", enabled: false },
		});
		expect((await listed("u1"))[0]).toMatchObject({
			status: "connected",
			disabled: true,
		});
		expect(as.revoked).toEqual([]);
	});

	it("ends every Connection when the Admin deletes the MCP Server, and revokes them", async () => {
		await save({});
		await connect("u1");
		expect((await call("a1", "DELETE", "/mcp-servers/github")).status).toBe(
			200,
		);
		expect(await listed("u1")).toEqual([]);
		expect(await revocations(1)).toHaveLength(1);
		await save({});
		expect((await listed("u1"))[0].status).toBe("none");
	});

	it("lists a per-User OAuth server's connected Users for the Admin: name, when, status, never a token", async () => {
		await save({});
		await save({ id: "shared", url: "https://s.example.com" });
		await connect("u1");
		await connect("u2");
		await db.execute(
			sql`update mcp_connection set status = 'needs_reconnect' where user_id = 'u2'`,
		);
		const { body } = await call("a1", "GET", "/mcp-servers");
		const oauth = body.find((s: { id: string }) => s.id === "github");
		expect(
			oauth.connections.map((c: { name: string; status: string }) => [
				c.name,
				c.status,
			]),
		).toEqual([
			["Uma", "connected"],
			["Ugo", "needs_reconnect"],
		]);
		expect(
			new Date(oauth.connections[0].connectedAt).getTime(),
		).toBeGreaterThan(Date.now() - 60_000);
		expect(JSON.stringify(body)).not.toMatch(/access-|refresh-/);
		expect(
			body.find((s: { id: string }) => s.id === "shared").connections,
		).toBeUndefined();
	});
});
