// Users' Connections to per-User OAuth MCP Servers, kept in Postgres with their secrets encrypted: the ConnectionStore the api and
// the worker both use, who is connected, and ending Connections with their tokens revoked.
import { randomUUID } from "node:crypto";
import { db, type Tx } from "@orqestra/db";
import {
	mcpConnection,
	mcpPendingAuthorization,
	mcpRegisteredClient,
	mcpServer,
	user,
} from "@orqestra/db/schema";
import { decryptSecret, encryptSecret } from "@orqestra/db/secret";
import { and, eq, isNull, lt, or, sql } from "drizzle-orm";
import { closeOpenPersonalMcpApprovalsForServer } from "./approvals.ts";
import type { FixedAuthorization, McpServer } from "./index.ts";
import {
	type ConnectionStore,
	type ConnectionTokens,
	connectionStatus,
	type OrqestraReach,
	PENDING_TTL_MS,
	type PendingAuthorization,
	revokeConnection,
} from "./oauth.ts";
import { personalConfigKey, storedClient } from "./servers.ts";
import { controlledFetch } from "./transport.ts";

const sealed = (value: unknown) => encryptSecret(JSON.stringify(value));
const opened = <T>(stored: string): T | undefined => {
	const plain = decryptSecret(stored);
	return plain === undefined ? undefined : JSON.parse(plain);
};

const theirs = (userId: string, serverId: string) =>
	and(
		eq(mcpConnection.userId, userId),
		eq(mcpConnection.mcpServerId, serverId),
	);

const lockKey = (userId: string, serverId: string) =>
	`mcp_connection:${userId}:${serverId}`;

/** Holds the lock of the User's Connection until `tx` ends: refreshing it takes it, and so does deleting it, to revoke the latest tokens. */
const lock = (tx: Tx, userId: string, serverId: string) =>
	tx.execute(
		sql`select pg_advisory_xact_lock(hashtext(${lockKey(userId, serverId)}))`,
	);

/** How long ending Connections waits in all for Runs refreshing them, whose authorization server may hang: under the api's 30 s idle timeout. */
const END_WAIT_MS = 5_000;

/**
 * Holds the locks of these Users' Connections to the server until `tx` ends, as `lock` does. Past END_WAIT_MS it holds none and goes
 * on, logged: the User's disconnect or the Admin's save must not fail, and tokens a refresh still under way stores are not revoked.
 */
async function lockToEnd(tx: Tx, serverId: string, userIds: string[]) {
	const keys = userIds.map((userId) => lockKey(userId, serverId));
	try {
		// a savepoint, so a timeout leaves `tx` usable and releases the locks it took
		await tx.transaction(async (sp) => {
			await sp.execute(
				sql`set local statement_timeout = ${sql.raw(String(END_WAIT_MS))}`,
			);
			// one statement, so the timeout bounds all the waits together
			await sp.execute(
				sql`select pg_advisory_xact_lock(hashtext(k)) from unnest(${sql.param(keys)}::text[]) k`,
			);
			await sp.execute(sql`set local statement_timeout to default`);
		});
	} catch (error) {
		// query_canceled, as statement_timeout cancels
		if ((error as { cause?: { code?: string } }).cause?.code !== "57014")
			throw error;
		console.error(
			`Ending Connections to ${serverId} went on without waiting for a Run refreshing one; the tokens it stores are not revoked`,
		);
	}
}

export const connectionStore: ConnectionStore = {
	async connection(userId, serverId) {
		const row = await db.query.mcpConnection.findFirst({
			where: theirs(userId, serverId),
		});
		return row && { ...row, tokens: opened(row.tokens) };
	},

	lockConnection: (userId, serverId, fn) =>
		db.transaction(async (tx) => {
			await lock(tx, userId, serverId);
			// read committed: this sees what the lock's last holder wrote
			const row = await tx.query.mcpConnection.findFirst({
				where: theirs(userId, serverId),
			});
			return fn(
				row && { ...row, tokens: opened(row.tokens) },
				async (change) => {
					await tx
						.update(mcpConnection)
						.set(
							"tokens" in change
								? { tokens: sealed(change.tokens), scope: change.scope ?? null }
								: change,
						)
						.where(theirs(userId, serverId));
				},
			);
		}),

	async saveConnection(
		userId,
		serverId,
		{ tokens, issuer, scope, accountKey, configKey },
	) {
		const values = {
			tokens: sealed(tokens),
			issuer,
			accountKey: accountKey ?? randomUUID(),
			configKey: configKey ?? null,
			scope: scope ?? null,
			status: "connected" as const,
			connectedAt: new Date(),
		};
		const save = (tx: Pick<Tx, "insert">) =>
			tx
				.insert(mcpConnection)
				.values({ userId, mcpServerId: serverId, ...values })
				.onConflictDoUpdate({
					target: [mcpConnection.userId, mcpConnection.mcpServerId],
					set: values,
				});
		if (configKey === undefined) {
			await save(db);
			return;
		}
		// a personal Server whose configuration changed while the callback was exchanging its code must not be connected
		await db.transaction(async (tx) => {
			const [server] = await tx
				.select()
				.from(mcpServer)
				.where(eq(mcpServer.id, serverId))
				.for("update");
			if (
				!server ||
				server.ownerId !== userId ||
				personalConfigKey(server) !== configKey
			)
				throw new Error(
					"The MCP Server configuration changed during authorization",
				);
			await save(tx);
		});
	},

	async addPending({
		state,
		userId,
		serverId,
		issuer,
		configKey,
		createdAt,
		...secret
	}) {
		await db.transaction(async (tx) => {
			// shortcut: expired ones are swept here, by whoever connects next, rather than by a periodic job; enough for their size
			await tx
				.delete(mcpPendingAuthorization)
				.where(
					or(
						and(
							eq(mcpPendingAuthorization.userId, userId),
							eq(mcpPendingAuthorization.mcpServerId, serverId),
						),
						lt(
							mcpPendingAuthorization.createdAt,
							new Date(Date.now() - PENDING_TTL_MS),
						),
					),
				);
			await tx.insert(mcpPendingAuthorization).values({
				state,
				userId,
				mcpServerId: serverId,
				issuer,
				configKey: configKey ?? null,
				secret: sealed(secret),
				createdAt,
			});
		});
	},

	async takePending(state) {
		const [row] = await db
			.delete(mcpPendingAuthorization)
			.where(eq(mcpPendingAuthorization.state, state))
			.returning();
		const secret =
			row &&
			opened<
				Pick<PendingAuthorization, "codeVerifier" | "client" | "discovery">
			>(row.secret);
		return (
			secret && {
				state: row.state,
				userId: row.userId,
				serverId: row.mcpServerId,
				issuer: row.issuer,
				...(row.configKey !== null && { configKey: row.configKey }),
				createdAt: row.createdAt,
				...secret,
			}
		);
	},

	async registeredClient(serverId) {
		const row = await db.query.mcpRegisteredClient.findFirst({
			where: eq(mcpRegisteredClient.mcpServerId, serverId),
		});
		return row && opened(row.client);
	},

	async saveRegisteredClient(serverId, client) {
		const values = { issuer: client.issuer, client: sealed(client) };
		await db
			.insert(mcpRegisteredClient)
			.values({ mcpServerId: serverId, ...values })
			.onConflictDoUpdate({
				target: mcpRegisteredClient.mcpServerId,
				set: values,
			});
	},

	async deleteRegisteredClient(serverId) {
		await db
			.delete(mcpRegisteredClient)
			.where(eq(mcpRegisteredClient.mcpServerId, serverId));
	},
};

/** Who is connected to each per-User OAuth MCP Server, for the Admin: the User's name, when, status. Never a token. */
export async function connectedUsers() {
	const rows = await db
		.select({
			serverId: mcpConnection.mcpServerId,
			userId: mcpConnection.userId,
			name: user.name,
			tokens: mcpConnection.tokens,
			status: mcpConnection.status,
			connectedAt: mcpConnection.connectedAt,
		})
		.from(mcpConnection)
		.innerJoin(mcpServer, eq(mcpConnection.mcpServerId, mcpServer.id))
		.leftJoin(user, eq(user.id, mcpConnection.userId))
		.where(isNull(mcpServer.ownerId))
		.orderBy(mcpConnection.connectedAt);
	const byServer: Record<
		string,
		{
			name: string;
			connectedAt: Date;
			status: "connected" | "needs_reconnect";
		}[]
	> = {};
	for (const { serverId, userId, name, tokens, status, connectedAt } of rows) {
		byServer[serverId] ??= [];
		byServer[serverId].push({
			// shortcut: a User with no local record yet shows by their `sub`; every signed-in User gets one
			name: name ?? userId,
			connectedAt,
			status: connectionStatus({ status, tokens: decryptSecret(tokens) }),
		});
	}
	return byServer;
}

/** What revoking a deleted Connection needs once its delete is committed. */
export interface DeletedConnection {
	tokens: ConnectionTokens;
	issuer: string;
	/** The server's pre-registered Client as the Connection was made with it, then as an Admin changed it. */
	oauthClients: McpServer["oauthClient"][];
	registered?: Awaited<ReturnType<ConnectionStore["registeredClient"]>>;
	/** The authorization server the server names, if it names one. */
	authorization?: FixedAuthorization | null;
}

const deleted = (
	rows: { tokens: string; issuer: string }[],
	extra: Omit<DeletedConnection, "tokens" | "issuer">,
): DeletedConnection[] =>
	rows.flatMap(({ tokens, issuer }) => {
		const plain = opened<ConnectionTokens>(tokens);
		// tokens that no longer decrypt cannot be revoked
		return plain ? [{ tokens: plain, issuer, ...extra }] : [];
	});

/**
 * Deletes the User's own Connection to the server once no Run is refreshing it, then revokes it as far as its authorization server
 * lets it, as the server's pre-registered or registered Client; false when there was none.
 */
export async function deleteConnection(
	userId: string,
	serverId: string,
	reach: Pick<OrqestraReach, "fetch"> = {},
) {
	const [server, registered, rows] = await Promise.all([
		db.query.mcpServer.findFirst({ where: eq(mcpServer.id, serverId) }),
		connectionStore.registeredClient(serverId),
		db.transaction(async (tx) => {
			await lockToEnd(tx, serverId, [userId]);
			return tx
				.delete(mcpConnection)
				.where(theirs(userId, serverId))
				.returning();
		}),
	]);
	if (!rows.length) return false;
	const oauthClients = [server && storedClient(server)];
	await revokeConnections(
		deleted(rows, {
			oauthClients,
			registered,
			authorization: server?.authorization,
		}),
		reach,
	);
	return true;
}

/**
 * Ends only this User's personal Connection to the server: deletes it locally at once, with their pending authorizations, then
 * revokes it through the controlled outbound path. `revoked` is false when the authorization server did not confirm revocation.
 */
export async function deletePersonalConnection(
	userId: string,
	serverId: string,
	{ fetch, lookup }: Pick<OrqestraReach, "fetch" | "lookup"> = {},
): Promise<{ deleted: boolean; revoked: boolean }> {
	const [server, registered, rows] = await Promise.all([
		db.query.mcpServer.findFirst({
			where: and(eq(mcpServer.id, serverId), eq(mcpServer.ownerId, userId)),
		}),
		connectionStore.registeredClient(serverId),
		db.transaction(async (tx) => {
			await lockToEnd(tx, serverId, [userId]);
			const rows = await tx
				.delete(mcpConnection)
				.where(theirs(userId, serverId))
				.returning();
			await tx
				.delete(mcpPendingAuthorization)
				.where(
					and(
						eq(mcpPendingAuthorization.userId, userId),
						eq(mcpPendingAuthorization.mcpServerId, serverId),
					),
				);
			await closeOpenPersonalMcpApprovalsForServer(tx, {
				ownerId: userId,
				serverId,
				reason: "needs_reconnect",
			});
			return rows;
		}),
	]);
	if (!rows.length) return { deleted: false, revoked: true };
	const policy = controlledFetch({ fetch, lookup });
	let revoked = true;
	await Promise.all(
		deleted(rows, {
			oauthClients: [server && storedClient(server)],
			registered,
			authorization: server?.authorization,
		}).map(({ tokens, issuer, ...client }) =>
			revokeConnection({ tokens, issuer }, client, policy).catch((error) => {
				revoked = false;
				console.error(
					`Revoking a personal Connection at ${issuer} failed`,
					error,
				);
			}),
		),
	);
	return { deleted: true, revoked };
}

/**
 * In `tx`, deletes every Connection to the server once no Run is refreshing it, its pending authorizations and its registered
 * Client; `authorization` is the authorization server it names, `oauthClients` its pre-registered Client as they were made with
 * it, then as an Admin changed it. What revoking them needs, after the commit.
 */
export async function clearConnections(
	tx: Tx,
	serverId: string,
	authorization: FixedAuthorization | null | undefined,
	...oauthClients: McpServer["oauthClient"][]
) {
	const users = await tx
		.select({ userId: mcpConnection.userId })
		.from(mcpConnection)
		.where(eq(mcpConnection.mcpServerId, serverId));
	await lockToEnd(
		tx,
		serverId,
		users.map(({ userId }) => userId),
	);
	const rows = await tx
		.delete(mcpConnection)
		.where(eq(mcpConnection.mcpServerId, serverId))
		.returning();
	await tx
		.delete(mcpPendingAuthorization)
		.where(eq(mcpPendingAuthorization.mcpServerId, serverId));
	const [client] = await tx
		.delete(mcpRegisteredClient)
		.where(eq(mcpRegisteredClient.mcpServerId, serverId))
		.returning();
	return deleted(rows, {
		oauthClients,
		registered: client && opened(client.client),
		authorization,
	});
}

/** Revokes deleted Connections as far as their authorization servers let it; logs failures and answers whether all confirmed. */
export async function revokeConnections(
	connections: DeletedConnection[],
	{ fetch }: Pick<OrqestraReach, "fetch"> = {},
): Promise<boolean> {
	let revoked = true;
	await Promise.all(
		connections.map(({ tokens, issuer, ...client }) =>
			revokeConnection({ tokens, issuer }, client, fetch).catch((error) => {
				revoked = false;
				console.error(`Revoking a Connection at ${issuer} failed`, error);
			}),
		),
	);
	return revoked;
}
