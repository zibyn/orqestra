import { afterAll, beforeEach, describe, expect, it } from "vitest";

// Linking an Integration Account by the User's MCP Connection token, in a migrated, throwaway Postgres: TEST_DATABASE_URL is wiped
// before every test. GitHub is a fake in memory.
const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;
const { db } = await import("@orqestra/db");
const { integrationInstallation, mcpConnection } = await import(
	"@orqestra/db/schema"
);
const { decryptSecret, encryptSecret } = await import("@orqestra/db/secret");
const { sql } = await import("drizzle-orm");
const {
	linkByConnection,
	saveCredentials,
	setEnabled,
	startAccount,
	startInstallation,
} = await import("./index.ts");
const { github } = await import("./github/index.ts");
const { linear } = await import("./linear/index.ts");
const { fakeGitHub } = await import("./github/testing.ts");
const { feishu } = await import("./feishu/index.ts");
const { fakeFeishu } = await import("./feishu/testing.ts");

const reset = () =>
	db.execute(
		sql`truncate integration_installation, mcp_server, "user" cascade`,
	);

describe.skipIf(!url)("linking an account by a Connection", () => {
	beforeEach(async () => {
		await reset();
		await db.execute(
			sql`insert into "user" (id, name, email, last_active_at) values ('u1', 'u1', 'u1@example.com', now())`,
		);
	});
	afterAll(reset);

	const accounts = async () =>
		(
			await db.execute(
				sql`select external_id, user_id, name from integration_account`,
			)
		).rows;

	it("links the person a token of the app's own client names, and no one by another client's", async () => {
		const gh = fakeGitHub();
		await db.insert(integrationInstallation).values({
			kind: "github",
			credentials: encryptSecret(JSON.stringify(gh.credentials)),
		});
		gh.userTokens.add("user-token");

		const other = { clientId: "Iv1.other", accessToken: "user-token" };
		expect(await linkByConnection(github, "u1", other, gh.fetch)).toBe(false);
		expect(await accounts()).toEqual([]);

		const own = {
			clientId: gh.credentials.clientId,
			accessToken: "user-token",
		};
		expect(await linkByConnection(github, "u1", own, gh.fetch)).toBe(true);
		expect(await accounts()).toEqual([
			{ external_id: "4242", user_id: "u1", name: "octocat" },
		]);
		// the Connection keeps its token: linking revokes nothing
		expect(gh.userTokens.has("user-token")).toBe(true);
	});
});

describe.skipIf(!url)("an Integration's own MCP Server", () => {
	beforeEach(reset);
	afterAll(reset);

	const server = async (id: string) => {
		const row = await db.query.mcpServer.findFirst({
			where: (s, { eq }) => eq(s.id, id),
		});
		return (
			row && {
				...row,
				oauthClientSecret:
					row.oauthClientSecret && decryptSecret(row.oauthClientSecret),
			}
		);
	};
	const connect = (userId: string, accessToken: string) =>
		db.insert(mcpConnection).values({
			userId,
			mcpServerId: "github",
			tokens: encryptSecret(JSON.stringify({ access_token: accessToken })),
			issuer: "https://github.com/login/oauth",
			connectedAt: new Date(),
		});
	const connections = async () =>
		(await db.execute(sql`select user_id from mcp_connection order by user_id`))
			.rows;

	it("is GitHub's, a Git Host signed in to through the GitHub App's client, once its credentials are saved, and is disabled with it", async () => {
		const gh = fakeGitHub();
		expect(await server("github")).toBeUndefined();
		expect(
			await saveCredentials(github, gh.credentials, { fetch: gh.fetch }),
		).toEqual({ errors: {} });
		expect(await server("github")).toMatchObject({
			name: "GitHub",
			url: "https://api.githubcopilot.com/mcp/",
			auth: "oauth",
			integrationKind: "github",
			enabled: true,
			oauthClientId: "Iv1.client",
			oauthClientSecret: "client-s3cret",
			gitHost: "github.com",
			gitUsername: "x-access-token",
			tokenEnv: "GH_TOKEN",
			tokenHeader: null,
			authorization: {
				issuer: "https://github.com/login/oauth",
				authorizationEndpoint: "https://github.com/login/oauth/authorize",
				tokenEndpoint: "https://github.com/login/oauth/access_token",
				scope: "",
			},
		});

		await setEnabled(github, false);
		expect((await server("github"))?.enabled).toBe(false);
		await setEnabled(github, true);
		expect((await server("github"))?.enabled).toBe(true);
		// the account is linked by connecting it, not on its own
		expect(
			await startAccount(github, "u1", "https://orqestra.example.com"),
		).toBeUndefined();
	});

	it("ends its Connections when the app's client changes, revoked as the old client, and keeps them when it does not", async () => {
		const gh = fakeGitHub();
		await saveCredentials(github, gh.credentials, { fetch: gh.fetch });
		gh.userTokens.add("ghu_kept");
		await connect("u1", "ghu_kept");
		// the same client saved again, and disabling, end nothing
		await saveCredentials(
			github,
			{ ...gh.credentials, label: "Other" },
			{ fetch: gh.fetch },
		);
		await setEnabled(github, false);
		await setEnabled(github, true);
		expect(await connections()).toEqual([{ user_id: "u1" }]);

		await saveCredentials(
			github,
			{ ...gh.credentials, clientId: "Iv1.new" },
			{ fetch: gh.fetch },
		);
		expect(await connections()).toEqual([]);
		expect((await server("github"))?.oauthClientId).toBe("Iv1.new");
		// in the background, once committed
		await expect.poll(() => gh.revoked).toEqual(["ghu_kept"]);
	});

	it("is Linear's, through the Linear app's own client, with its scope and revocation endpoint, once the app's credentials are saved", async () => {
		await startInstallation(
			linear,
			{
				clientId: "lin-client",
				clientSecret: "client-s3cret",
				webhookSecret: "hook-s3cret",
			},
			"https://orqestra.example.com",
		);
		expect(await server("linear")).toMatchObject({
			url: "https://mcp.linear.app/mcp",
			auth: "oauth",
			integrationKind: "linear",
			oauthClientId: "lin-client",
			oauthClientSecret: "client-s3cret",
			gitHost: null,
			authorization: {
				issuer: "https://linear.app/oauth",
				authorizationEndpoint: "https://linear.app/oauth/authorize",
				tokenEndpoint: "https://api.linear.app/oauth/token",
				revocationEndpoint: "https://api.linear.app/oauth/revoke",
				scope: "read,write",
			},
		});
	});

	it("is Feishu's, through the self-built app's id and secret as its client, its token in Feishu's own header and its doc Tools allowed", async () => {
		const fs = fakeFeishu();
		expect(
			await saveCredentials(
				feishu,
				{ appId: fs.appId, appSecret: fs.appSecret },
				{ fetch: fs.fetch },
			),
		).toEqual({ errors: {} });
		const row = await server("feishu");
		expect(row).toMatchObject({
			name: "Feishu",
			url: "https://mcp.feishu.cn/mcp",
			auth: "oauth",
			integrationKind: "feishu",
			enabled: true,
			oauthClientId: "cli_app",
			oauthClientSecret: "app-s3cret",
			tokenHeader: "X-Lark-MCP-UAT",
			gitHost: null,
			authorization: {
				issuer: "https://accounts.feishu.cn/open-apis/authen/v1",
				authorizationEndpoint:
					"https://accounts.feishu.cn/open-apis/authen/v1/authorize",
				tokenEndpoint: "https://open.feishu.cn/open-apis/authen/v2/oauth/token",
			},
		});
		expect(row?.authorization?.revocationEndpoint).toBeUndefined();
		expect(row?.authorization?.scope.split(" ")).toEqual(
			expect.arrayContaining([
				"offline_access",
				"docx:document:readonly",
				"task:task:read",
				"im:chat:read",
			]),
		);
		const [allowed] = row?.headers ?? [];
		expect(allowed?.name).toBe("X-Lark-MCP-Allowed-Tools");
		expect(decryptSecret(allowed?.value ?? "")?.split(",")).toEqual(
			expect.arrayContaining(["fetch-doc", "create-doc", "get-user"]),
		);
		// a token of the app's client links the person its user_info names
		fs.userTokens.set("u-person", "ou_uma");
		await db.execute(
			sql`insert into "user" (id, name, email, last_active_at) values ('u1', 'Uma', 'u1@example.com', now())`,
		);
		expect(
			await linkByConnection(
				feishu,
				"u1",
				{ clientId: "cli_app", accessToken: "u-person" },
				fs.fetch,
			),
		).toBe(true);
		expect(
			(
				await db.execute(
					sql`select external_id, user_id from integration_account`,
				)
			).rows,
		).toEqual([{ external_id: "ou_uma", user_id: "u1" }]);
	});
});
