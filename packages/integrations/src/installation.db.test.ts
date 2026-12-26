import {
	afterAll,
	afterEach,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";

// The app's tokens kept in a migrated, throwaway Postgres: TEST_DATABASE_URL is wiped before every test
const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;
const { db } = await import("@orqestra/db");
const { integrationInstallation, mcpConnection, mcpServer } = await import(
	"@orqestra/db/schema"
);
const { decryptSecret, encryptSecret } = await import("@orqestra/db/secret");
const { sql } = await import("drizzle-orm");
const { createPostgresBackend, Queue } = await import("bullmq");
const {
	GrantRefused,
	accessToken,
	auth,
	installationStatus,
	installedIn,
	keepMcpServers,
	registerInstallation,
	saveCredentials,
	serveTokenRefresh,
} = await import("./installation.ts");
const { linear: source } = await import("./linear/index.ts");
const { github } = await import("./github/index.ts");
const { fakeGitHub, fakeLinear } = await import("./testing.ts");

async function waitFor<T>(read: () => T | Promise<T>, ok: (v: T) => boolean) {
	for (let i = 0; i < 200; i++) {
		const v = await read();
		if (ok(v)) return v;
		await new Promise((r) => setTimeout(r, 50));
	}
	throw new Error("timed out");
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const needsReinstall = async () =>
	(await installationStatus(source))?.needsReinstall;

describe.skipIf(!url)("the Linear app's access token", () => {
	const reset = () => db.execute(sql`truncate integration_installation`);
	beforeEach(reset);
	afterAll(reset);

	const install = (expiresAt: number) =>
		db.insert(integrationInstallation).values({
			kind: "linear",
			clientId: "lin-client",
			clientSecret: encryptSecret("client-s3cret"),
			webhookSecret: encryptSecret("hook-s3cret"),
			tokens: encryptSecret(
				JSON.stringify({
					accessToken: "access-0",
					refreshToken: "refresh-0",
					expiresAt,
				}),
			),
			workspace: "Acme",
		});

	it("is the stored one while it is not about to expire", async () => {
		const linear = fakeLinear();
		await install(Date.now() + 3_600_000);
		expect(await accessToken(source, { fetch: linear.fetch })).toBe("access-0");
		expect(linear.tokenRequests).toEqual([]);
	});

	it("refreshes once when two processes find it expired together, and refreshes with the rotated refresh token next time", async () => {
		const linear = fakeLinear();
		linear.refreshTokens.add("refresh-0");
		await install(Date.now() - 1);
		// slow enough that the second has read the tokens before the first has stored new ones, but for the lock
		const slow: typeof linear.fetch = async (input, init) => {
			await new Promise((r) => setTimeout(r, 200));
			return linear.fetch(input, init);
		};
		const both = await Promise.all([
			accessToken(source, { fetch: slow }),
			accessToken(source, { fetch: slow }),
		]);
		expect(both).toEqual(["access-1", "access-1"]);
		expect(linear.tokenRequests).toEqual([
			{
				grant_type: "refresh_token",
				refresh_token: "refresh-0",
				client_id: "lin-client",
				client_secret: "client-s3cret",
			},
		]);

		// a day on, access-1 has expired; refresh-0 is spent, so only the stored refresh-1 refreshes
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(Date.now() + 25 * 3_600_000);
		try {
			expect(await accessToken(source, { fetch: linear.fetch })).toBe(
				"access-2",
			);
		} finally {
			vi.useRealTimers();
		}
	});

	it("is undefined until the app is installed, and throws when Linear refuses the refresh, marking the installation for a reinstall", async () => {
		const linear = fakeLinear();
		expect(await accessToken(source, { fetch: linear.fetch })).toBeUndefined();
		await install(Date.now() - 1);
		expect(await needsReinstall()).toBe(false);
		// refresh-0 is one Linear never issued, or has revoked
		await expect(accessToken(source, { fetch: linear.fetch })).rejects.toThrow(
			GrantRefused,
		);
		expect(await needsReinstall()).toBe(true);
	});

	it("is not marked for a reinstall when Linear is only unreachable or failing, and is unmarked by the next refresh that succeeds", async () => {
		const linear = fakeLinear();
		linear.refreshTokens.add("refresh-0");
		await install(Date.now() - 1);
		const down = async () => new Response("unavailable", { status: 503 });
		const error = await accessToken(source, { fetch: down }).catch((e) => e);
		expect(error).toBeInstanceOf(Error);
		expect(error).not.toBeInstanceOf(GrantRefused);
		expect(await needsReinstall()).toBe(false);

		// the client secret Orqestra holds is not the app's, until the Admin saves the right one
		linear.clientSecret = "rotated";
		await expect(accessToken(source, { fetch: linear.fetch })).rejects.toThrow(
			GrantRefused,
		);
		expect(await needsReinstall()).toBe(true);
		linear.clientSecret = "client-s3cret";
		expect(await accessToken(source, { fetch: linear.fetch })).toBe("access-1");
		expect(await needsReinstall()).toBe(false);
	});
});

describe.skipIf(!url)(
	"the worker's schedule for the Linear app's tokens",
	() => {
		const reset = () => db.execute(sql`truncate integration_installation`);
		let worker: Awaited<ReturnType<typeof serveTokenRefresh>> | undefined;
		beforeEach(reset);
		afterEach(async () => {
			await worker?.close();
			worker = undefined;
			// the next test's schedule starts as a first deploy's does, checking at once
			const queue = new Queue(
				"linear-tokens",
				{ connection: { connectionString: url as string } },
				createPostgresBackend,
			);
			await queue.obliterate({ force: true });
			await queue.close();
		});
		afterAll(reset);

		const install = (expiresAt: number) =>
			db.insert(integrationInstallation).values({
				kind: "linear",
				clientId: "lin-client",
				clientSecret: encryptSecret("client-s3cret"),
				webhookSecret: encryptSecret("hook-s3cret"),
				tokens: encryptSecret(
					JSON.stringify({
						accessToken: "access-0",
						refreshToken: "refresh-0",
						expiresAt,
					}),
				),
				workspace: "Acme",
			});
		/** The stored access token's expiry moved to the past, as a day after its refresh. */
		const expire = async () => {
			const [row] = await db.select().from(integrationInstallation);
			const tokens = JSON.parse(decryptSecret(row.tokens ?? "") ?? "");
			await db.update(integrationInstallation).set({
				tokens: encryptSecret(
					JSON.stringify({ ...tokens, expiresAt: Date.now() - 1 }),
				),
			});
		};
		/** Every row of BullMQ's tables, as text. */
		const queueText = async () => {
			const tables = await db.execute<{ name: string }>(
				sql`select table_name as name from information_schema.tables where table_schema = 'bullmq'`,
			);
			let text = "";
			for (const { name } of tables.rows) {
				const rows = await db.execute(
					sql`select t::text as row from ${sql.identifier("bullmq")}.${sql.identifier(name)} t`,
				);
				text += rows.rows.map((r) => r.row).join("\n");
			}
			return text;
		};
		const refreshes = (linear: ReturnType<typeof fakeLinear>) =>
			linear.tokenRequests.map((r) => r.refresh_token);

		it("refreshes the tokens on its own when they are due, with no Agent Session asking, and not before", async () => {
			const linear = fakeLinear();
			linear.refreshTokens.add("refresh-0");
			await install(Date.now() - 1);
			worker = await serveTokenRefresh(source, {
				every: 200,
				fetch: linear.fetch,
			});
			await waitFor(
				() => refreshes(linear),
				(r) => r.length === 1,
			);
			// several checks on, the new access token is not yet due
			await sleep(1000);
			expect(refreshes(linear)).toEqual(["refresh-0"]);

			await expire();
			await waitFor(
				() => refreshes(linear),
				(r) => r.length === 2,
			);
			expect(refreshes(linear)).toEqual(["refresh-0", "refresh-1"]);
			expect(await accessToken(source, { fetch: linear.fetch })).toBe(
				"access-2",
			);
			expect(linear.tokenRequests).toHaveLength(2);
			expect(await needsReinstall()).toBe(false);
			// the jobs left no token in the queue's tables
			const queued = await queueText();
			expect(queued).toContain("linear-tokens");
			for (const token of ["access-1", "access-2", "refresh-1", "refresh-2"])
				expect(queued).not.toContain(token);
		});

		it("refreshes once when an Agent Session's event needs the token while the scheduled check is refreshing it", async () => {
			const linear = fakeLinear();
			linear.refreshTokens.add("refresh-0");
			await install(Date.now() - 1);
			let refreshing!: () => void;
			const inFlight = new Promise<void>((r) => {
				refreshing = r;
			});
			const scheduled: typeof linear.fetch = async (input, init) => {
				if (String(input).endsWith("/oauth/token")) {
					refreshing();
					await sleep(300);
				}
				return linear.fetch(input, init);
			};
			const serving = await serveTokenRefresh(source, {
				every: 60_000,
				fetch: scheduled,
			});
			worker = serving;
			await inFlight;
			const checked = new Promise((r) => {
				serving.once("completed", r);
				serving.once("failed", r);
			});
			expect(await accessToken(source, { fetch: linear.fetch })).toBe(
				"access-1",
			);
			await checked;
			expect(refreshes(linear)).toEqual(["refresh-0"]);
			expect(await needsReinstall()).toBe(false);
		});

		it("marks the installation for a reinstall when Linear refuses the scheduled refresh", async () => {
			const linear = fakeLinear();
			// refresh-0 lapsed: Linear no longer knows it
			await install(Date.now() - 1);
			worker = await serveTokenRefresh(source, {
				every: 60_000,
				fetch: linear.fetch,
			});
			await waitFor(needsReinstall, Boolean);
			expect(refreshes(linear)).toEqual(["refresh-0"]);
			expect((await installationStatus(source))?.workspace).toBe("Acme");
		});
	},
);

describe.skipIf(!url)("registering a GitHub App's installation", () => {
	const reset = () =>
		db.execute(sql`truncate integration_installation, mcp_server cascade`);
	beforeEach(reset);
	afterAll(reset);

	const query = (params: Record<string, string>) => new URLSearchParams(params);

	it("saves the app's fields before the installation, records the one GitHub's Setup URL reports, and forgets it when the App ID changes", async () => {
		const gh = fakeGitHub();
		const { installationId: _, ...fields } = gh.credentials;
		expect(await saveCredentials(github, fields, { fetch: gh.fetch })).toEqual({
			errors: {},
		});
		// not installed until GitHub sends the installation back
		expect(await installedIn(github)).toBeNull();
		expect(await auth(github, { fetch: gh.fetch })).toBeUndefined();
		expect(
			await registerInstallation(github, query({ setup_action: "install" }), {
				fetch: gh.fetch,
			}),
		).toBe("invalid");
		expect(
			await registerInstallation(
				github,
				query({ setup_action: "install", installation_id: "678" }),
				{ fetch: gh.fetch },
			),
		).toBeUndefined();
		expect(await installedIn(github)).toBe("acme");
		expect((await auth(github, { fetch: gh.fetch }))?.token).toMatch(/^ghs_/);

		// saving another field keeps the installation
		expect(
			await saveCredentials(
				github,
				{ ...fields, label: "Other" },
				{ fetch: gh.fetch },
			),
		).toEqual({ errors: {} });
		expect(await installedIn(github)).toBe("acme");

		// a different App's id forgets it, until that App's installation is registered
		expect(
			await saveCredentials(
				github,
				{ ...fields, appId: "54321" },
				{ fetch: gh.fetch },
			),
		).toEqual({ errors: {} });
		expect(await installedIn(github)).toBeNull();
		expect(await auth(github, { fetch: gh.fetch })).toBeUndefined();
	});
});

describe.skipIf(!url)(
	"keeping the Integrations' MCP Servers at the api's start",
	() => {
		const reset = () =>
			db.execute(sql`truncate integration_installation, mcp_server cascade`);
		beforeEach(reset);
		afterAll(reset);

		it("gives an installation saved before its source kept one its MCP Server back, and ends no Connection when run again", async () => {
			// as before migration 0045: installed, with no mcp_server row of its kind
			await db.insert(integrationInstallation).values({
				kind: "linear",
				clientId: "lin-client",
				clientSecret: encryptSecret("client-s3cret"),
				workspace: "Acme",
			});
			const fetch = vi.fn<typeof globalThis.fetch>();
			await keepMcpServers([source], { fetch });
			const server = async () =>
				(
					await db.execute(
						sql`select id, auth, oauth_client_id, integration_kind, enabled from mcp_server`,
					)
				).rows;
			expect(await server()).toEqual([
				{
					id: "linear",
					auth: "oauth",
					oauth_client_id: "lin-client",
					integration_kind: "linear",
					enabled: true,
				},
			]);

			await db.insert(mcpConnection).values({
				userId: "u1",
				mcpServerId: "linear",
				tokens: encryptSecret(JSON.stringify({ access_token: "lin-u1" })),
				issuer: "https://linear.app",
				connectedAt: new Date(),
			});
			await keepMcpServers([source], { fetch });
			await keepMcpServers([source], { fetch });
			expect(
				(await db.execute(sql`select user_id from mcp_connection`)).rows,
			).toEqual([{ user_id: "u1" }]);
			expect(await server()).toHaveLength(1);
			expect(fetch).not.toHaveBeenCalled();
		});

		it("never takes over or rewrites a personal MCP Server that has its Integration's id", async () => {
			await db.insert(integrationInstallation).values({
				kind: "linear",
				clientId: "lin-client",
				clientSecret: encryptSecret("client-s3cret"),
				workspace: "Acme",
			});
			await db.insert(mcpServer).values({
				id: "linear",
				ownerId: "u-a",
				name: "Personal",
				url: "https://mcp.example.com/mcp",
				headers: [],
				enabled: false,
			});
			const fetch = vi.fn<typeof globalThis.fetch>();
			await keepMcpServers([source], { fetch });
			const rows = await db.execute(
				sql`select id, owner_id, name, integration_kind, enabled from mcp_server`,
			);
			expect(rows.rows).toEqual([
				{
					id: "linear",
					owner_id: "u-a",
					name: "Personal",
					integration_kind: null,
					enabled: false,
				},
			]);
		});
	},
);
