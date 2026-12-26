// An Integration Installation: Orqestra's app installed by an Admin into one workspace of a WorkSource, acting as
// itself, by OAuth (actor=app), its tokens kept fresh, or by the credentials the Integration gave the Admin, traded for a token when the
// source needs one; the queue its events wait in for the worker, and the connection the worker holds for a source that pushes them down
// one. One per kind.
import { randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { db, type Tx } from "@orqestra/db";
import {
	integrationInstallation as installation,
	integrationAccount,
	mcpConnection,
	mcpPendingAuthorization,
	mcpRegisteredClient,
	mcpServer,
} from "@orqestra/db/schema";
import {
	decryptSecret,
	encryptSecret,
	secretReadable,
} from "@orqestra/db/secret";
import { createPostgresBackend, Queue, Worker } from "bullmq";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import type {
	Activity,
	Auth,
	Credentials,
	Fetch,
	OAuthClient,
	SessionEvent,
	WorkSource,
} from "./ports.ts";

/** How long the Admin has at the authorization page. */
const PENDING_TTL_MS = 10 * 60_000;

/** An access token is refreshed, or traded again, once it expires within this. */
const REFRESH_MARGIN_MS = 60_000;

/**
 * How often the worker checks the app's tokens. Linear's access token lasts 24 hours and comes with its refresh token, so a daily check
 * refreshes each refresh token within 2 days of its issue, far inside the 30 days after which it lapses however much it was used.
 */
const TOKEN_CHECK_EVERY_MS = 24 * 3_600_000;

/**
 * How often a held connection looks for the Admin saving other credentials or disabling the app, the app being installed, or its lock
 * coming free.
 */
const STREAM_CHECK_EVERY_MS = 15_000;

/**
 * After a held connection throws (its credentials refused, or the bot taken over by another connection), it connects again after a
 * minute, then twice as long each time it throws again, up to STREAM_BACKOFF_MAX_MS.
 */
const STREAM_BACKOFF_MS = 60_000;
const STREAM_BACKOFF_MAX_MS = 15 * 60_000;

/** How long a message to a person alone waits for the worker holding its source's one connection to send it. */
const TELL_WAIT_MS = 30_000;

export const installationInput = z.object({
	clientId: z.string().trim().min(1),
	// blank keeps the stored one
	clientSecret: z.string().trim().optional(),
	webhookSecret: z.string().trim().optional(),
});

/** A credentials install's fields by name, as the Admin entered them; a secret left blank keeps the stored one. */
export const credentialsInput = z.record(z.string(), z.string().trim());

/** Where the WorkSource sends the Admin back to, the OAuth app's callback URL. */
export const callbackUrl = (source: WorkSource, orqestraUrl: string) =>
	new URL(`/api/${source.kind}/callback`, orqestraUrl).href;

const ofKind = (source: WorkSource) => eq(installation.kind, source.kind);

/** The source's OAuth install: a credentials install has no authorization to start, nor tokens to grant or refresh. */
const oauthOf = (source: WorkSource) => {
	if (source.install.mode !== "oauth")
		throw new Error(`${source.name} installs by credentials, not OAuth`);
	return source.install;
};

const credentialsOf = (source: WorkSource) => {
	if (source.install.mode !== "credentials")
		throw new Error(`${source.name} installs by OAuth, not credentials`);
	return source.install;
};

type Tokens = {
	accessToken: string;
	refreshToken: string;
	/** Ms since the epoch. */
	expiresAt: number;
};

/** A token a credentials install traded for its credentials, cached until it expires. */
type TradedToken = { accessToken: string; expiresAt: number };

const sealed = (value: Tokens | TradedToken | Credentials) =>
	encryptSecret(JSON.stringify(value));
/** A stored JSON secret, decrypted; undefined when there is none, or it no longer decrypts. */
const opened = <T>(stored: string | null | undefined): T | undefined => {
	const plain = stored ? decryptSecret(stored) : undefined;
	return plain === undefined ? undefined : JSON.parse(plain);
};
const readable = (stored: string | null) => !!stored && secretReadable(stored);
const plainSecret = (stored: string | null) =>
	(stored ? decryptSecret(stored) : undefined) ?? "";

/** The OAuth client people authorize as themselves through: the installation's own, or the credentials fields `source` names. */
export function oauthClientOf(
	row:
		| Pick<
				typeof installation.$inferSelect,
				"clientId" | "clientSecret" | "credentials"
		  >
		| undefined,
	source?: WorkSource,
): OAuthClient | undefined {
	if (row?.clientId)
		return { id: row.clientId, secret: plainSecret(row.clientSecret) };
	const credentials = opened<Credentials>(row?.credentials) ?? {};
	const { id = "clientId", secret = "clientSecret" } =
		(source?.install.mode === "credentials" && source.install.oauthClient) ||
		{};
	const clientId = credentials[id];
	return clientId
		? { id: clientId, secret: credentials[secret] ?? "" }
		: undefined;
}

/** @orqestra/mcp's NOTIFY channel: every process reloads its MCP Servers once the transaction that sends it commits. */
const MCP_CHANGED = "mcp_changed";

/** What a Connection is made with: one made otherwise must never reach the server. */
const signIn = (s: {
	url: string;
	auth: string;
	oauthClientId: string | null;
	secret: string | undefined;
	authorization: (typeof mcpServer.$inferSelect)["authorization"];
	tokenHeader: string | null;
	gitHost: string | null;
	gitUsername: string | null;
	tokenEnv: string | null;
}) =>
	JSON.stringify([
		s.url,
		s.auth,
		s.oauthClientId,
		s.secret,
		// jsonb keeps no key order
		...(
			[
				"issuer",
				"authorizationEndpoint",
				"tokenEndpoint",
				"revocationEndpoint",
				"scope",
			] as const
		).map((k) => s.authorization?.[k] ?? null),
		s.tokenHeader,
		s.gitHost,
		s.gitUsername,
		s.tokenEnv,
	]);

/** Connections ended in a transaction, to revoke once it commits: their access tokens, and the client they were made through. */
type Ended = { accessTokens: string[]; client: OAuthClient | undefined };

/**
 * In `tx`, keeps the source's MCP Server in step with its installation, as the row of id = kind: signed in to through the app's OAuth
 * client and `proof`'s endpoints, its Git Host the source's, enabled while the Integration is. Without a client, the row it keeps is
 * deleted. Another client, authorization server, address or Git Host ends every Connection to it, as an Admin changing a Server's
 * sign-in does. An Admin's row of that id is taken over, its Connections ended likewise.
 */
async function keepMcpServer(tx: Tx, source: WorkSource): Promise<Ended> {
	const { mcp, proof } = source;
	const none: Ended = { accessTokens: [], client: undefined };
	if (!mcp || proof.mode !== "oauth") return none;
	const [row] = await tx.select().from(installation).where(ofKind(source));
	const client = oauthClientOf(row, source);
	const [stored] = await tx
		.select()
		.from(mcpServer)
		.where(and(eq(mcpServer.id, source.kind), isNull(mcpServer.ownerId)))
		.for("update");
	if (!client && stored?.integrationKind !== source.kind) return none;
	const values = client && {
		name: source.name,
		url: mcp.url,
		auth: "oauth" as const,
		oauthClientId: client.id,
		oauthClientSecret: client.secret ? encryptSecret(client.secret) : null,
		headers: Object.entries(mcp.headers ?? {}).map(([name, value]) => ({
			name,
			value: encryptSecret(value),
		})),
		gitHost: mcp.git?.host ?? null,
		gitUsername: mcp.git?.username ?? null,
		tokenEnv: mcp.git?.tokenEnv ?? null,
		authorization: {
			// where its authorization page is: GitHub's `https://github.com/login/oauth`
			issuer: new URL(".", proof.authorizeUrl).href.replace(/\/$/, ""),
			authorizationEndpoint: proof.authorizeUrl,
			tokenEndpoint: proof.tokenUrl,
			...(proof.revocationUrl && { revocationEndpoint: proof.revocationUrl }),
			scope: proof.scope,
		},
		tokenHeader: mcp.tokenHeader ?? null,
		integrationKind: source.kind,
		enabled: row?.enabled ?? true,
	};
	const oldClient =
		stored &&
		oauthClientOf({
			clientId: stored.oauthClientId,
			clientSecret: stored.oauthClientSecret,
			credentials: null,
		});
	const ended =
		stored &&
		(!values ||
			signIn({ ...stored, secret: oldClient?.secret }) !==
				signIn({ ...values, secret: client?.secret }))
			? await endConnections(tx, source.kind)
			: [];
	if (values)
		await tx
			.insert(mcpServer)
			.values({ id: source.kind, ownerId: null, ...values })
			.onConflictDoUpdate({
				target: mcpServer.id,
				set: values,
				// never take over or rewrite a personal record that happens to share the id
				setWhere: isNull(mcpServer.ownerId),
			});
	else
		await tx
			.delete(mcpServer)
			.where(and(eq(mcpServer.id, source.kind), isNull(mcpServer.ownerId)));
	await tx.execute(sql`select pg_notify(${MCP_CHANGED}, '')`);
	return { accessTokens: ended, client: oldClient };
}

/**
 * In `tx`, deletes every Connection to the server, its pending authorizations and its registered client: their access tokens. A
 * shortcut beside @orqestra/mcp's own, which integrations may not use: it waits for no Run refreshing one, whose new tokens go unrevoked.
 */
async function endConnections(tx: Tx, serverId: string) {
	const rows = await tx
		.delete(mcpConnection)
		.where(eq(mcpConnection.mcpServerId, serverId))
		.returning({ tokens: mcpConnection.tokens });
	await tx
		.delete(mcpPendingAuthorization)
		.where(eq(mcpPendingAuthorization.mcpServerId, serverId));
	await tx
		.delete(mcpRegisteredClient)
		.where(eq(mcpRegisteredClient.mcpServerId, serverId));
	return rows.flatMap(
		({ tokens }) =>
			opened<{ access_token: string }>(tokens)?.access_token ?? [],
	);
}

/** Revokes the ended Connections' tokens at the Integration, in the background; failures are only logged, never a token. */
function revokeEnded(source: WorkSource, ended: Ended, fetch: Fetch) {
	const { proof } = source;
	if (proof.mode !== "oauth" || !ended.client) return;
	for (const token of ended.accessTokens)
		void proof
			.revoke(token, ended.client, fetch)
			.catch((error) =>
				console.error(`Revoking a ${source.name} Connection failed`, error),
			);
}

/**
 * Keeps each source's own MCP Server in step with its installation (keepMcpServer), one transaction each: run at the api's start, it
 * gives an installation saved before the source had one its row. A sign-in already in step ends no Connection.
 */
export async function keepMcpServers(
	sources: WorkSource[],
	{ fetch = globalThis.fetch }: { fetch?: Fetch } = {},
) {
	for (const source of sources)
		revokeEnded(
			source,
			await db.transaction((tx) => keepMcpServer(tx, source)),
			fetch,
		);
}

/** The installation as the console shows it, or null; secrets and tokens only go in. `workspace` is null until it is installed. */
export async function installationStatus(source: WorkSource) {
	const row = await db.query.integrationInstallation.findFirst({
		where: ofKind(source),
	});
	return row
		? {
				clientId: row.clientId,
				clientSecretReadable: readable(row.clientSecret),
				webhookSecretReadable: readable(row.webhookSecret),
				// tokens that no longer decrypt need installing again
				workspace: readable(row.tokens) ? row.workspace : null,
				needsReinstall: row.needsReinstall,
			}
		: null;
}

/**
 * A credentials install as the console shows it: each field the Admin enters, a secret one only as whether one is stored that still
 * decrypts; and once it is saved, its workspace (null when its credentials no longer decrypt).
 */
export async function credentialsStatus(source: WorkSource) {
	const { fields } = credentialsOf(source);
	const row = await db.query.integrationInstallation.findFirst({
		where: ofKind(source),
	});
	const stored = opened<Credentials>(row?.credentials);
	return {
		fields: fields.map(
			({ name, label, hint, secret, optional = false, multiline }) => ({
				name,
				label,
				hint,
				secret,
				optional,
				...(multiline && { multiline }),
				value: (!secret && stored?.[name]) || "",
				readable: !!stored?.[name],
			}),
		),
		installation: row ? { workspace: stored ? row.workspace : null } : null,
	};
}

/**
 * The name of the workspace the app is installed in; null until it is, once what it stored no longer decrypts, and while the Admin has
 * it disabled.
 */
export async function installedIn(source: WorkSource) {
	const row = await db.query.integrationInstallation.findFirst({
		where: ofKind(source),
		columns: {
			tokens: true,
			credentials: true,
			workspace: true,
			enabled: true,
		},
	});
	const kept = source.install.mode === "oauth" ? row?.tokens : row?.credentials;
	return row?.enabled && readable(kept ?? null) ? row.workspace : null;
}

/** Whether the Admin has the Integration enabled: one never set up is. */
export async function enabledIn(source: WorkSource) {
	const row = await db.query.integrationInstallation.findFirst({
		where: ofKind(source),
		columns: { enabled: true },
	});
	return row?.enabled ?? true;
}

/**
 * Enables or disables the Integration, whether or not it is set up yet. Disabled, it keeps its credentials and every account, but Users
 * do not see it, its events are dropped, its held connection is let go and its own MCP Server is disabled, until it is enabled again.
 */
export async function setEnabled(source: WorkSource, enabled: boolean) {
	await db.transaction(async (tx) => {
		await tx
			.insert(installation)
			.values({ kind: source.kind, enabled })
			.onConflictDoUpdate({ target: installation.kind, set: { enabled } });
		// the same client: no Connection ends
		await keepMcpServer(tx, source);
	});
}

/** How many Users have linked an account in the Integration, for the console. */
export const linkedAccounts = (source: WorkSource) =>
	db.$count(integrationAccount, eq(integrationAccount.kind, source.kind));

export type CredentialsError =
	| { code: "secret_required" | "required" }
	| { code: "credentials_refused"; detail: string };

/**
 * Saves a credentials install's fields once the Integration accepts them, a secret left blank keeping the stored one: the token they
 * trade for, cached, and the name of the workspace they are for; and the source's own MCP Server, kept in step (keepMcpServer). An
 * installation the Integration registered (GitHub's Setup URL) stays unless the App changed; without one the fields are saved but the
 * app is not installed, and its token and workspace stay empty. Errors by field, or on "" when the Integration refused them.
 */
export async function saveCredentials(
	source: WorkSource,
	input: Credentials,
	{ fetch = globalThis.fetch }: { fetch?: Fetch } = {},
): Promise<{ errors: Record<string, CredentialsError> }> {
	const install = credentialsOf(source);
	const row = await db.query.integrationInstallation.findFirst({
		where: ofKind(source),
		columns: { credentials: true },
	});
	const stored = opened<Credentials>(row?.credentials) ?? {};
	const credentials: Credentials = {};
	const errors: Record<string, CredentialsError> = {};
	for (const { name, secret, optional } of install.fields) {
		const value = input[name] || (secret ? stored[name] : undefined);
		if (value) credentials[name] = value;
		else if (!optional)
			errors[name] = { code: secret ? "secret_required" : "required" };
	}
	const { installationField } = install;
	const appChanged =
		!!install.appFields &&
		install.appFields.some((name) => credentials[name] !== stored[name]);
	if (
		installationField &&
		!appChanged &&
		stored[installationField] &&
		!(installationField in credentials)
	)
		credentials[installationField] = stored[installationField];
	if (Object.keys(errors).length) return { errors };
	// a field the Integration's setup callback fills (GitHub's installationId) leaves the fields saved before it installs
	const installed = !installationField || !!credentials[installationField];
	let token: TradedToken | undefined;
	let workspace: string | null = null;
	if (installed) {
		try {
			token = await install.token?.(credentials, fetch);
			workspace = await install.workspace(
				{ token: token?.accessToken ?? "", credentials },
				fetch,
			);
		} catch (error) {
			return {
				errors: {
					"": {
						code: "credentials_refused",
						detail: error instanceof Error ? error.message : String(error),
					},
				},
			};
		}
	}
	const values = {
		credentials: sealed(credentials),
		tokens: token ? sealed(token) : null,
		workspace,
		needsReinstall: false,
		// where a connection got to means nothing for another mailbox or app; both are built in the fields' order
		...(JSON.stringify(credentials) !== JSON.stringify(stored) && {
			streamState: null,
		}),
	};
	const ended = await db.transaction(async (tx) => {
		await tx
			.insert(installation)
			.values({ kind: source.kind, ...values })
			.onConflictDoUpdate({ target: installation.kind, set: values });
		return keepMcpServer(tx, source);
	});
	revokeEnded(source, ended, fetch);
	return { errors: {} };
}

export type RegisterInstallationError =
	| "invalid"
	| "credentials_missing"
	| "failed";

/**
 * Records the installation an Integration's setup callback reports (GitHub's Setup URL: `installation_id`) under the field its install
 * names, then trades for its token and names its workspace as saving credentials does. "invalid" for a callback the source does not
 * take, "credentials_missing" until the Admin has saved the fields it registers beside, "failed" when the Integration refuses them.
 */
export async function registerInstallation(
	source: WorkSource,
	query: Pick<URLSearchParams, "get">,
	{ fetch = globalThis.fetch }: { fetch?: Fetch } = {},
): Promise<RegisterInstallationError | undefined> {
	if (source.install.mode !== "credentials") return "invalid";
	const install = source.install;
	const { installationField, registration } = install;
	if (!installationField || !registration) return "invalid";
	const value = registration(query);
	if (!value) return "invalid";
	const row = await db.query.integrationInstallation.findFirst({
		where: ofKind(source),
		columns: { credentials: true },
	});
	const stored = opened<Credentials>(row?.credentials);
	if (!stored) return "credentials_missing";
	const credentials = { ...stored, [installationField]: value };
	let token: TradedToken | undefined;
	let workspace: string;
	try {
		token = await install.token?.(credentials, fetch);
		workspace = await install.workspace(
			{ token: token?.accessToken ?? "", credentials },
			fetch,
		);
	} catch (error) {
		console.error(
			`Registering the ${source.name} app's installation failed`,
			error,
		);
		return "failed";
	}
	const values = {
		credentials: sealed(credentials),
		tokens: token ? sealed(token) : null,
		workspace,
		needsReinstall: false,
		...(stored[installationField] !== value && { streamState: null }),
	};
	const ended = await db.transaction(async (tx) => {
		await tx
			.insert(installation)
			.values({ kind: source.kind, ...values })
			.onConflictDoUpdate({ target: installation.kind, set: values });
		return keepMcpServer(tx, source);
	});
	revokeEnded(source, ended, fetch);
	return undefined;
}

/**
 * Saves the app's credentials and starts installing it: the URL to send the Admin to, valid for PENDING_TTL_MS and voiding any earlier
 * one. Another client_id forgets the installation of the app it replaces. Keeps the source's own MCP Server in step (keepMcpServer).
 */
export async function startInstallation(
	source: WorkSource,
	input: z.infer<typeof installationInput>,
	orqestraUrl: string,
	fetch: Fetch = globalThis.fetch,
): Promise<{
	errors: Partial<
		Record<"clientSecret" | "webhookSecret", { code: "secret_required" }>
	>;
	url?: string;
}> {
	const install = oauthOf(source);
	const stored = await db.query.integrationInstallation.findFirst({
		where: ofKind(source),
	});
	const keep = (secret: string | null | undefined) =>
		secret && secretReadable(secret) ? secret : undefined;
	const clientSecret = input.clientSecret
		? encryptSecret(input.clientSecret)
		: keep(stored?.clientSecret);
	const webhookSecret = input.webhookSecret
		? encryptSecret(input.webhookSecret)
		: keep(stored?.webhookSecret);
	if (!clientSecret || !webhookSecret)
		return {
			errors: {
				...(!clientSecret && { clientSecret: { code: "secret_required" } }),
				...(!webhookSecret && { webhookSecret: { code: "secret_required" } }),
			},
		};
	const state = randomBytes(32).toString("base64url");
	const values = {
		clientId: input.clientId,
		clientSecret,
		webhookSecret,
		pendingState: state,
		pendingAt: new Date(),
		...(stored?.clientId !== input.clientId && {
			tokens: null,
			workspace: null,
			needsReinstall: false,
		}),
	};
	const ended = await db.transaction(async (tx) => {
		await tx
			.insert(installation)
			.values({ kind: source.kind, ...values })
			.onConflictDoUpdate({ target: installation.kind, set: values });
		return keepMcpServer(tx, source);
	});
	revokeEnded(source, ended, fetch);
	const url = new URL(install.authorize.url);
	url.search = new URLSearchParams({
		client_id: input.clientId,
		redirect_uri: callbackUrl(source, orqestraUrl),
		response_type: "code",
		scope: install.authorize.scope,
		state,
		...install.authorize.params,
	}).toString();
	return { errors: {}, url: url.href };
}

export type FinishInstallationError = "state_invalid" | "denied" | "failed";

/**
 * The redirect back (`code` and `state`, or `error`): installs the app when it answers the authorization last started, within
 * PENDING_TTL_MS and once, storing its tokens and the workspace's name.
 */
export async function finishInstallation(
	source: WorkSource,
	query: Pick<URLSearchParams, "get">,
	{
		orqestraUrl,
		fetch = globalThis.fetch,
	}: { orqestraUrl: string; fetch?: Fetch },
): Promise<FinishInstallationError | undefined> {
	const state = query.get("state");
	if (!state || source.install.mode !== "oauth") return "state_invalid";
	const install = source.install;
	// taken in the statement that reads it, so two callbacks with one state install once
	const [taken] = await db
		.update(installation)
		.set({ pendingState: null, pendingAt: null })
		.where(
			and(
				ofKind(source),
				eq(installation.pendingState, state),
				gt(installation.pendingAt, new Date(Date.now() - PENDING_TTL_MS)),
			),
		)
		.returning();
	if (!taken) return "state_invalid";
	const code = query.get("code");
	if (!code) return "denied";
	const clientId = taken.clientId ?? "";
	try {
		const tokens = await tokenRequest(source, fetch, {
			grant_type: "authorization_code",
			code,
			redirect_uri: callbackUrl(source, orqestraUrl),
			client_id: clientId,
			client_secret: plainSecret(taken.clientSecret),
		});
		const workspace = await install.workspace(tokens.accessToken, fetch);
		await db
			.update(installation)
			.set({ tokens: sealed(tokens), workspace, needsReinstall: false })
			// not over the app of an installation started since
			.where(and(ofKind(source), eq(installation.clientId, clientId)));
		return undefined;
	} catch (error) {
		console.error(`Installing the ${source.name} app failed`, error);
		return "failed";
	}
}

/** A token endpoint refused a grant (RFC 6749 5.2: 400 such as invalid_grant, or 401 invalid_client): sending it again will not help. */
export class GrantRefused extends Error {
	override name = "GrantRefused";
}

/**
 * An OAuth install's access token, refreshed first when it is about to expire; undefined when the app is not installed or its tokens
 * no longer decrypt. Holds the installation's row lock, so processes refresh one at a time. Throws GrantRefused when the refresh is
 * refused, having marked the installation as needing a reinstall; a refresh that succeeds clears that.
 */
export async function accessToken(
	source: WorkSource,
	{ fetch = globalThis.fetch }: { fetch?: Fetch } = {},
) {
	oauthOf(source);
	const token = await db.transaction(async (tx) => {
		const [row] = await tx
			.select()
			.from(installation)
			.where(ofKind(source))
			.for("update");
		const tokens = opened<Tokens>(row?.tokens);
		if (!row || !tokens) return undefined;
		if (tokens.expiresAt - REFRESH_MARGIN_MS > Date.now())
			return tokens.accessToken;
		try {
			const refreshed = await tokenRequest(source, fetch, {
				grant_type: "refresh_token",
				refresh_token: tokens.refreshToken,
				client_id: row.clientId ?? "",
				client_secret: plainSecret(row.clientSecret),
			});
			await tx
				.update(installation)
				.set({ tokens: sealed(refreshed), needsReinstall: false })
				.where(ofKind(source));
			return refreshed.accessToken;
		} catch (error) {
			if (!(error instanceof GrantRefused)) throw error;
			// returned, not thrown, so the mark commits
			await tx
				.update(installation)
				.set({ needsReinstall: true })
				.where(ofKind(source));
			return error;
		}
	});
	if (token instanceof GrantRefused) throw token;
	return token;
}

/**
 * What the app acts as, for either kind of install: an OAuth install's access token as `accessToken` gives it; a credentials install's
 * credentials, with the token they trade for, cached and traded again once it is about to expire, under the installation's row lock so
 * processes trade one at a time. Undefined when the app is not installed, or what it stored no longer decrypts.
 */
export async function auth(
	source: WorkSource,
	{ fetch = globalThis.fetch }: { fetch?: Fetch } = {},
): Promise<Auth | undefined> {
	const { install } = source;
	if (install.mode === "oauth") {
		const token = await accessToken(source, { fetch });
		return token === undefined ? undefined : { token, credentials: {} };
	}
	return db.transaction(async (tx) => {
		const [row] = await tx
			.select()
			.from(installation)
			.where(ofKind(source))
			.for("update");
		const credentials = opened<Credentials>(row?.credentials);
		if (!credentials) return undefined;
		if (install.installationField && !credentials[install.installationField])
			return undefined;
		if (!install.token) return { token: "", credentials };
		const cached = opened<TradedToken>(row.tokens);
		if (cached && cached.expiresAt - REFRESH_MARGIN_MS > Date.now())
			return { token: cached.accessToken, credentials };
		const traded = await install.token(credentials, fetch);
		await tx
			.update(installation)
			.set({ tokens: sealed(traded) })
			.where(ofKind(source));
		return { token: traded.accessToken, credentials };
	});
}

const tokenResponse = z.object({
	access_token: z.string(),
	refresh_token: z.string(),
	expires_in: z.number(),
});

/** A grant at an OAuth install's token endpoint: the installation's tokens. */
async function tokenRequest(
	source: WorkSource,
	fetch: Fetch,
	params: Record<string, string>,
): Promise<Tokens> {
	const body = tokenResponse.parse(
		await tokenGrant(source, oauthOf(source).tokenUrl, fetch, params),
	);
	return {
		accessToken: body.access_token,
		refreshToken: body.refresh_token,
		expiresAt: Date.now() + body.expires_in * 1000,
	};
}

/** A grant at a token endpoint, which takes only a form: its JSON answer. Throws GrantRefused when the grant is refused. */
export async function tokenGrant(
	source: WorkSource,
	tokenUrl: string,
	fetch: Fetch,
	params: Record<string, string>,
): Promise<unknown> {
	const response = await fetch(tokenUrl, {
		method: "POST",
		headers: {
			"content-type": "application/x-www-form-urlencoded",
			// GitHub answers a form unless asked for JSON
			accept: "application/json",
		},
		body: new URLSearchParams(params),
		signal: AbortSignal.timeout(30_000),
	});
	if (!response.ok) {
		const message = `${source.name}'s token endpoint answered ${response.status}: ${await response.text()}`;
		throw response.status === 400 || response.status === 401
			? new GrantRefused(message)
			: new Error(message);
	}
	return response.json();
}

/** What the app sends a person alone, or into a session; for a source that answers only down its one connection, queued for its holder. */
type Outgoing =
	| { post: { sessionId: string; activity: Activity } }
	| { tell: { person: { id: string; name: string }; body: string } };

/** The Integration takes the app's messages only down the one connection a worker holds (WeCom). */
const heldOnly = (source: WorkSource) =>
	source.ingress.mode === "stream" && source.ingress.exclusive;

/** Sends one outgoing message as the app, with what it acts as now. */
async function send(source: WorkSource, out: Outgoing, fetch: Fetch) {
	const as = await auth(source, { fetch });
	if (!as) throw new Error(`The ${source.name} app is not installed`);
	if ("post" in out)
		return source.post(as, out.post.sessionId, out.post.activity, fetch);
	if (source.proof.mode !== "private-link")
		throw new Error(`${source.name} sends no one a message alone`);
	await source.proof.tell(as, out.tell.person, out.tell.body, fetch);
}

/** Posts an activity into a session as the app: for a source that answers only down its held connection, once its holder takes it. */
export async function postActivity(
	source: WorkSource,
	sessionId: string,
	activity: Activity,
	{ fetch = globalThis.fetch }: { fetch?: Fetch } = {},
) {
	const out: Outgoing = { post: { sessionId, activity } };
	if (!heldOnly(source)) return send(source, out, fetch);
	// a session's posts go out in order, but for one retried
	await queueOf(`${source.kind}-posts`).add("post", out, {
		removeOnComplete: true,
		removeOnFail: 1000,
		attempts: 5,
		backoff: { type: "exponential", delay: 2000 },
	});
}

/**
 * Sends `body` to a person alone as the app, for a source whose people prove themselves by a private link; for one that sends only
 * down its held connection, through its holder, waiting up to TELL_WAIT_MS for it. Throws when it was not sent.
 */
export async function tellPerson(
	source: WorkSource,
	person: { id: string; name: string },
	body: string,
	{ fetch = globalThis.fetch }: { fetch?: Fetch } = {},
) {
	const out: Outgoing = { tell: { person, body } };
	if (!heldOnly(source)) return send(source, out, fetch);
	const queue = queueOf(`${source.kind}-posts`);
	// kept a while once done, so its state can be read
	const job = await queue.add("tell", out, {
		removeOnComplete: { age: 3600 },
		removeOnFail: { age: 3600 },
	});
	for (const until = Date.now() + TELL_WAIT_MS; Date.now() < until; ) {
		const state = await job.getState();
		if (state === "completed") return;
		if (state === "failed")
			throw new Error(
				`${source.name} could not send it: ${(await queue.getJob(job.id ?? ""))?.failedReason}`,
			);
		await sleep(200);
	}
	// sent later, it would come after the session was told it was not
	await job.remove().catch(() => {});
	throw new Error(`No worker holds ${source.name}'s connection to send it`);
}

/**
 * A webhook request's event, when the installation's webhook secret (its own, or its credentials' `webhookSecret`) signed it and it is
 * fresh at `now`: undefined otherwise, and for a source that takes no webhook. Null for a genuine one Orqestra does not act on.
 */
export async function webhookEvent(
	source: WorkSource,
	rawBody: string,
	headers: Headers,
	now = Date.now(),
): Promise<SessionEvent | null | undefined> {
	if (source.ingress.mode !== "webhook") return undefined;
	const row = await db.query.integrationInstallation.findFirst({
		where: ofKind(source),
		columns: { webhookSecret: true, credentials: true },
	});
	const credentials = opened<Credentials>(row?.credentials) ?? {};
	const secret =
		plainSecret(row?.webhookSecret ?? null) || credentials.webhookSecret;
	if (!secret) return undefined;
	return source.ingress.event(rawBody, headers, secret, now, credentials);
}

const connection = () => ({
	connectionString: process.env.DATABASE_URL as string,
	// the api may queue an event before any worker has set up BullMQ's schema
	migrate: true,
});

const newQueue = (name: string) =>
	new Queue(name, { connection: connection() }, createPostgresBackend);
const queues = new Map<string, ReturnType<typeof newQueue>>();
const queueOf = (name: string) => {
	const queue = queues.get(name) ?? newQueue(name);
	queues.set(name, queue);
	return queue;
};
/**
 * Queues an event for the worker; one already queued in the last day, or that failed, is not queued again, and none while the Admin has
 * the Integration disabled.
 */
export async function queueEvent(source: WorkSource, event: SessionEvent) {
	if (!(await enabledIn(source))) return;
	await queueOf(`${source.kind}-events`).add("event", event, {
		// BullMQ refuses a job id that holds a colon (a Message-ID's) or is an integer; Linear's ids are left as they are, and no
		// encoded id holds a "#"
		jobId: /^\d+$/.test(event.id)
			? `#${event.id}`
			: encodeURIComponent(event.id),
		// Linear retries a delivery it thinks failed for up to about 7 hours
		removeOnComplete: { age: 86_400 },
		removeOnFail: 1000,
		attempts: 3,
		backoff: { type: "exponential", delay: 2000 },
	});
}

/** Works on queued events one at a time, in the order they were queued (a retried one goes later), until the returned worker is closed. */
export async function serveEvents(
	source: WorkSource,
	handle: (event: SessionEvent) => Promise<void>,
) {
	const worker = new Worker(
		`${source.kind}-events`,
		// shortcut: an event the api queued before 0038 names its session agentSessionId; drop once none can be waiting
		(job) =>
			handle({
				...job.data,
				sessionId: job.data.sessionId ?? job.data.agentSessionId,
			}),
		{ connection: connection() },
		createPostgresBackend,
	);
	worker.on("failed", (job, err) =>
		console.error(`${source.name} event ${job?.id} failed`, err),
	);
	worker.on("error", (err) => console.error("worker error", err));
	await worker.waitUntilReady();
	return worker;
}

/**
 * Refreshes an OAuth install's tokens when due, checking every `every` ms, so a workspace with no session for 30 days keeps its
 * installation; a refusal marks it as needing a reinstall. One schedule however many workers run it, kept in the queue: the first check
 * is when it is first made, and a worker starting again keeps its cadence. Until the returned worker is closed.
 */
export async function serveTokenRefresh(
	source: WorkSource,
	{
		every = TOKEN_CHECK_EVERY_MS,
		fetch,
	}: {
		every?: number;
		fetch?: Fetch;
	} = {},
) {
	oauthOf(source);
	const name = `${source.kind}-tokens`;
	const queue = new Queue(
		name,
		{ connection: connection() },
		createPostgresBackend,
	);
	await queue.upsertJobScheduler(
		name,
		{ every },
		{ name: "refresh", opts: { removeOnComplete: true, removeOnFail: 100 } },
	);
	await queue.close();
	const worker = new Worker(
		name,
		// returns nothing: BullMQ would store a returned token
		async () => {
			await accessToken(source, { fetch });
		},
		{ connection: connection() },
		createPostgresBackend,
	);
	worker.on("failed", (_job, err) =>
		console.error(`Refreshing the ${source.name} app's tokens failed`, err),
	);
	worker.on("error", (err) => console.error("worker error", err));
	await worker.waitUntilReady();
	return worker;
}

/**
 * Holds the app's connection for a source that pushes its events down one, handing each to `onEvent`: connects once the app is
 * installed and enabled, again with the new credentials as soon as the Admin saves them (looking every `every` ms), letting go of it
 * and its lock while the Admin has it disabled, and again after the connection throws, waiting out a backoff from `backoff` ms that
 * new credentials cut short. An exclusive source connects only while this worker holds its lock, a Postgres session's, which a worker
 * that dies or loses its database gives up, the others trying for it every `every` ms; while connected it also sends what the app posts
 * or tells there. Until the returned function is called, which resolves once it is closed.
 */
export function serveStream(
	source: WorkSource,
	onEvent: (event: SessionEvent) => Promise<void>,
	{
		every = STREAM_CHECK_EVERY_MS,
		backoff: firstBackoff = STREAM_BACKOFF_MS,
		fetch = globalThis.fetch,
	}: { every?: number; backoff?: number; fetch?: Fetch } = {},
) {
	const { ingress } = source;
	if (ingress.mode !== "stream")
		throw new Error(`${source.name} takes its events by webhook`);
	const closed = new AbortController();
	const wait = (ms: number) =>
		sleep(ms, undefined, { signal: closed.signal }).catch(() => {});
	// the credentials as stored, none while disabled: each save encrypts them afresh, so this changes with every save, and only with one
	const stored = (): Promise<string | null> =>
		db.query.integrationInstallation
			.findFirst({
				where: ofKind(source),
				columns: { credentials: true, enabled: true },
			})
			.then((row) => (row?.enabled && row.credentials) || null);
	// a database that cannot be read changes nothing
	const changed = async (from: string) =>
		(await stored().catch(() => from)) !== from;
	const as = async () => {
		const found = await auth(source, { fetch });
		if (!found) throw new Error(`The ${source.name} app is not installed`);
		return found;
	};
	const state = {
		load: async () =>
			(
				await db.query.integrationInstallation.findFirst({
					where: ofKind(source),
					columns: { streamState: true },
				})
			)?.streamState ?? null,
		async save(value: string) {
			await db
				.update(installation)
				.set({ streamState: value })
				.where(ofKind(source));
		},
	};
	/** The installation's lock, on a connection of its own: undefined while another worker holds it. */
	const lock = async () => {
		const client = await db.$client.connect();
		const { rows } = await client
			.query<{ held: boolean }>(
				"select pg_try_advisory_lock(hashtext($1)) as held",
				[`integration-stream:${source.kind}`],
			)
			.catch(() => ({ rows: [] }));
		if (rows[0]?.held) return client;
		client.release();
		return undefined;
	};
	/** What the app posts and tells, sent down this worker's connection, in the order it was queued. */
	const sending = async () => {
		const worker = new Worker(
			`${source.kind}-posts`,
			// returns nothing: BullMQ would store it
			async (job) => {
				await send(source, job.data as Outgoing, fetch);
			},
			{ connection: connection(), concurrency: 1 },
			createPostgresBackend,
		);
		worker.on("failed", (job, err) =>
			console.error(`Sending ${source.name} message ${job?.id} failed`, err),
		);
		worker.on("error", (err) => console.error("worker error", err));
		await worker.waitUntilReady();
		return worker;
	};
	const held = (async () => {
		let lease: Awaited<ReturnType<typeof lock>>;
		// a lost session has let the lock go
		let lost = false;
		let connection: AbortController | undefined;
		const letGo = () => {
			lease?.release(true);
			lease = undefined;
			lost = false;
		};
		let backoff = 0;
		let threwWith: string | null = null;
		while (!closed.signal.aborted) {
			const credentials = await stored().catch((error) => {
				console.error(
					`Reading the ${source.name} app's credentials failed`,
					error,
				);
				return null;
			});
			if (lost) letGo();
			if (!credentials || opened(credentials) === undefined) {
				letGo();
				await wait(every);
				continue;
			}
			if (credentials !== threwWith) backoff = 0;
			if (ingress.exclusive && !lease) {
				lease = await lock().catch(() => undefined);
				if (!lease) {
					await wait(every);
					continue;
				}
				lease.on("error", () => {
					lost = true;
					connection?.abort();
				});
			}
			const current = new AbortController();
			connection = current;
			const close = () => current.abort();
			closed.signal.addEventListener("abort", close);
			const leased = lease;
			const watch = setInterval(async () => {
				if (await changed(credentials)) current.abort();
				else
					await leased?.query("select 1").catch(() => {
						lost = true;
						current.abort();
					});
			}, every);
			const sender = leased && (await sending().catch(() => undefined));
			try {
				await ingress.connect(as, onEvent, current.signal, state);
			} catch (error) {
				if (!current.signal.aborted) {
					backoff = Math.min(
						backoff * 2 || firstBackoff,
						STREAM_BACKOFF_MAX_MS,
					);
					console.error(
						`The ${source.name} app's connection failed (another one may have taken its place); connecting again in ${backoff / 1000}s`,
						error,
					);
				}
			} finally {
				clearInterval(watch);
				closed.signal.removeEventListener("abort", close);
				await sender?.close();
			}
			// it ends only when told to: one that threw, or ended by itself, connects again after the backoff, keeping the lock
			threwWith = current.signal.aborted ? null : credentials;
			if (!threwWith) continue;
			backoff ||= firstBackoff;
			const until = Date.now() + backoff;
			while (!closed.signal.aborted && !lost && Date.now() < until) {
				await wait(Math.min(every, until - Date.now()));
				if (await changed(credentials)) break;
			}
		}
		letGo();
	})();
	return async () => {
		closed.abort();
		await held;
	};
}
