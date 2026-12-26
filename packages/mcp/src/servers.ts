// MCP Servers as Admins edit them in /console/mcp, and as they are loaded for Runs. Header values and Client secrets only go in.
import { createHash, randomUUID } from "node:crypto";
import { type Db, db, type Tx } from "@orqestra/db";
import { live } from "@orqestra/db/live";
import {
	mcpConnection,
	mcpServer,
	type PersonalMcpDiscovery,
	type PersonalMcpTool,
} from "@orqestra/db/schema";
import {
	decryptSecret,
	encryptionKey,
	sealSecret,
	secretReadable,
} from "@orqestra/db/secret";
import { mcpServerKey } from "@orqestra/integrations/governor";
import { clearRateLimit } from "@orqestra/integrations/postgres-pacer";
import { and, eq, isNull, ne } from "drizzle-orm";
import { z } from "zod";
import {
	clearConnections,
	connectedUsers,
	connectionStore,
	revokeConnections,
} from "./connections.ts";
import type { FixedAuthorization, GitHost, McpServer } from "./index.ts";
import {
	type McpTestResult,
	probeMcpServer,
	probePersonalMcpServer,
} from "./mcp.ts";
import {
	connectionStatus,
	type OrqestraReach,
	personalConnectionToken,
} from "./oauth.ts";
import { controlledFetch, personalUrlProblem } from "./transport.ts";

/** NOTIFY channel, no payload: an MCP Server changed, reload them (web -> web and worker). */
const MCP_CHANNEL = "mcp_changed";

/** An MCP Server's id, like an Agent's; never changes, since Agent Definitions and Tool names refer to it. */
export const mcpServerId = z
	.string()
	.regex(/^[a-z0-9][a-z0-9-]*$/, "lowercase letters, digits and dashes");

export const mcpServerInput = z.object({
	// checked in save, so a bad id lands on the id field
	id: z.string(),
	create: z.boolean(),
	name: z.string().trim().min(1),
	url: z.url({ protocol: /^https?$/ }),
	enabled: z.boolean(),
	// a Client pre-registered with the authorization server, making it per-User OAuth; blank: none
	oauthClientId: z.string().trim().optional(),
	// blank keeps the stored secret
	oauthClientSecret: z.string().trim().optional(),
	headers: z.array(
		z.object({
			name: z.string().trim().min(1),
			// blank keeps the stored value of the header with this name
			value: z.string().trim().optional(),
		}),
	),
	// the most calls its plan allows per minute; blank: no proactive cap
	requestsPerMinute: z.number().int().positive().nullable().optional(),
	// how many calls may start at once before settling to requestsPerMinute; blank: 1
	burst: z.number().int().positive().nullable().optional(),
	// a Git Host; none: not one. Each part ends up in a shell helper or an Exec's environment, hence their character sets
	git: z
		.object({
			host: z
				.string()
				.trim()
				.regex(/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:[0-9]{1,5})?$/),
			username: z
				.string()
				.trim()
				.regex(/^[A-Za-z0-9._-]+$/),
			// not one orrery reserves (LD_*, ORRERY_*, PATH, HOME) nor the git config Orqestra sets beside it
			tokenEnv: z
				.string()
				.trim()
				.regex(/^(?!(LD_|ORRERY_|GIT_CONFIG_)|(PATH|HOME)$)[A-Z_][A-Z0-9_]*$/),
		})
		.nullish(),
});
export const mcpServerEnabledInput = z.object({
	id: mcpServerId,
	enabled: z.boolean(),
});

/** Field errors of a save by field name; empty when it was saved. */
type SaveErrors = Record<
	string,
	| { code: "id_invalid" | "id_taken" | "not_found" | "managed" }
	| { code: "token_env_taken"; server: string }
	| {
			code:
				| "header_invalid"
				| "header_twice"
				| "header_value_missing"
				| "header_reserved";
			header: string;
	  }
>;

// RFC 7230 token
const headerName = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

/** The MCP Server's pre-registered Client, its secret decrypted (undefined when it no longer decrypts). */
export const storedClient = (
	row: Pick<
		typeof mcpServer.$inferSelect,
		"oauthClientId" | "oauthClientSecret"
	>,
	key?: Buffer,
) =>
	row.oauthClientId
		? {
				client_id: row.oauthClientId,
				client_secret:
					(row.oauthClientSecret &&
						decryptSecret(row.oauthClientSecret, key)) ||
					undefined,
			}
		: undefined;

/** The MCP Server's Git Host, when it is one. */
const storedGitHost = (
	row: Pick<
		typeof mcpServer.$inferSelect,
		"gitHost" | "gitUsername" | "tokenEnv"
	>,
): GitHost | null =>
	row.gitHost && row.gitUsername && row.tokenEnv
		? { host: row.gitHost, username: row.gitUsername, tokenEnv: row.tokenEnv }
		: null;

/** Every MCP Server as stored, decrypted; a header `value` is undefined when it cannot be decrypted. */
export type McpServerSettings = {
	id: string;
	name: string;
	url: string;
	enabled: boolean;
	auth: "shared" | "oauth";
	/** `client_secret` is undefined when there is none or it cannot be decrypted. */
	oauthClient?: {
		client_id: string;
		client_secret: string | undefined;
	} | null;
	headers: { name: string; value: string | undefined }[];
	git?: GitHost | null;
	authorization?: FixedAuthorization | null;
	tokenHeader?: string | null;
	/** The most calls its plan allows per minute; undefined: no proactive cap. */
	requestsPerMinute?: number;
	/** The most calls that may start at once before settling to `requestsPerMinute`; undefined: 1. */
	burst?: number;
}[];

/** Every MCP Server, decrypted with `key`. */
export const loadMcpServers = async (
	from: Db,
	key?: Buffer,
): Promise<McpServerSettings> =>
	(
		await from
			.select()
			.from(mcpServer)
			.where(isNull(mcpServer.ownerId))
			.orderBy(mcpServer.createdAt)
	).map((s) => ({
		id: s.id,
		name: s.name,
		url: s.url,
		enabled: s.enabled,
		auth: s.auth,
		oauthClient: storedClient(s, key) ?? null,
		headers: s.headers.map((h) => ({
			name: h.name,
			value: decryptSecret(h.value, key),
		})),
		git: storedGitHost(s),
		authorization: s.authorization,
		tokenHeader: s.tokenHeader,
		requestsPerMinute: s.requestsPerMinute ?? undefined,
		burst: s.burst ?? undefined,
	}));

/** The MCP Servers a Run can use: those whose headers decrypt, by id. */
export interface McpSnapshot {
	/** Enabled MCP Servers whose headers decrypt, by id; the others are unavailable. */
	mcpServers: Record<string, McpServer>;
	/** Every MCP Server whose headers decrypt, disabled ones included, by id: what deleting one cancels its Background Calls with. */
	allMcpServers: Record<string, McpServer>;
}

/** The stored MCP Servers as Runs use them. */
export function resolveMcpServers(settings: McpServerSettings): McpSnapshot {
	const mcpServers: McpSnapshot["mcpServers"] = {};
	const allMcpServers: McpSnapshot["allMcpServers"] = {};
	for (const {
		id,
		name,
		url,
		enabled,
		auth,
		oauthClient,
		headers,
		git,
		authorization,
		tokenHeader,
		requestsPerMinute,
		burst,
	} of settings) {
		const plain = headers.flatMap((h) =>
			h.value === undefined ? [] : [[h.name, h.value]],
		);
		// one unreadable header: the server would reject us, so it is unavailable
		if (plain.length !== headers.length) continue;
		allMcpServers[id] = {
			name,
			url,
			auth,
			...(oauthClient && { oauthClient }),
			headers: Object.fromEntries(plain),
			...(git && { git }),
			...(authorization && { authorization }),
			...(tokenHeader && { tokenHeader }),
			...(requestsPerMinute !== undefined && { requestsPerMinute }),
			...(burst !== undefined && { burst }),
		};
		if (enabled) mcpServers[id] = allMcpServers[id];
	}
	return { mcpServers, allMcpServers };
}

/**
 * The MCP Servers: `current()` for Runs, and what Admins edit in /console/mcp. Loaded on the first `current()`, which rejects when
 * that fails (also on a missing ORQESTRA_ENCRYPTION_KEY); every write reloads them here and in every other process once committed.
 */
export function createMcpServers(from: Db) {
	const servers = live(from, {
		channel: MCP_CHANNEL,
		load: async () =>
			resolveMcpServers(await loadMcpServers(from, encryptionKey())),
	});
	return { ...servers, ...mcpServerAdmin(servers) };
}

export type McpServersLive = ReturnType<typeof createMcpServers>;

/**
 * In `tx`, deletes the MCP Server and every Connection to it, their tokens taken before the cascade would delete them; what revoking
 * them needs, after the commit.
 */
export async function deleteMcpServer(tx: Tx, id: string) {
	// platform records only: a personal record with this id is never deleted by an Admin's route
	const [stored] = await tx
		.select()
		.from(mcpServer)
		.where(and(eq(mcpServer.id, id), isNull(mcpServer.ownerId)))
		.for("update");
	if (!stored) return [];
	const cleared = await clearConnections(
		tx,
		id,
		stored.authorization,
		storedClient(stored),
	);
	await tx
		.delete(mcpServer)
		.where(and(eq(mcpServer.id, id), isNull(mcpServer.ownerId)));
	await clearRateLimit(tx, mcpServerKey(id));
	return cleared;
}

/** What Admins edit of MCP Servers; `write` runs a transaction, then tells every process to reload. Callers check the User is an Admin. */
export const mcpServerAdmin = ({
	write,
}: {
	write: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>;
}) => ({
	async list() {
		const [rows, connected] = await Promise.all([
			db
				.select()
				.from(mcpServer)
				.where(isNull(mcpServer.ownerId))
				.orderBy(mcpServer.createdAt),
			connectedUsers(),
		]);
		return rows.map((r) => ({
			id: r.id,
			name: r.name,
			url: r.url,
			enabled: r.enabled,
			auth: r.auth,
			oauthClientId: r.oauthClientId,
			oauthClientSecret: r.oauthClientSecret
				? { readable: secretReadable(r.oauthClientSecret) }
				: null,
			headers: r.headers.map((h) => ({
				name: h.name,
				readable: secretReadable(h.value),
			})),
			git: storedGitHost(r),
			requestsPerMinute: r.requestsPerMinute,
			burst: r.burst,
			// kept by this Integration, which the Admin sets up on its own console page: not theirs to edit, disable or delete here
			integration: r.integrationKind,
			// the Admin sees who relies on it, but cannot disconnect them
			...(r.auth === "oauth" && { connections: connected[r.id] ?? [] }),
		}));
	},

	/**
	 * Tests it first, which finds how it is signed in to (see probeMcpServer); once saved, also the test's result. `fetch` makes the
	 * test's requests and revocations. A new auth mode, URL, pre-registered Client or Git Host ends every Connection to it, revoked in
	 * the background once committed. One an Integration keeps is refused as `managed`.
	 */
	async save(
		input: z.infer<typeof mcpServerInput>,
		{ fetch }: Pick<OrqestraReach, "fetch"> = {},
	): Promise<{ errors: SaveErrors; test?: McpTestResult }> {
		if (!mcpServerId.safeParse(input.id).success)
			return { errors: { id: { code: "id_invalid" } } };
		const any = await db.query.mcpServer.findFirst({
			where: eq(mcpServer.id, input.id),
		});
		if (input.create && any) return { errors: { id: { code: "id_taken" } } };
		// an Admin only ever edits platform records; a personal one (or one owned by anyone) is not theirs
		const stored = any?.ownerId ? undefined : any;
		if (stored?.integrationKind) return { errors: { id: { code: "managed" } } };
		if (!input.create && !stored)
			return { errors: { id: { code: "not_found" } } };
		const headers = [];
		const plain: Record<string, string> = {};
		const seen = new Set<string>();
		for (const h of input.headers) {
			const header = h.name;
			if (!headerName.test(header))
				return { errors: { headers: { code: "header_invalid", header } } };
			if (seen.has(header.toLowerCase()))
				return { errors: { headers: { code: "header_twice", header } } };
			// each User's Connection authorizes a server with a pre-registered Client
			if (input.oauthClientId && header.toLowerCase() === "authorization")
				return { errors: { headers: { code: "header_reserved", header } } };
			seen.add(header.toLowerCase());
			const kept = h.value
				? undefined
				: stored?.headers.find((s) => s.name === header)?.value;
			const value = h.value || (kept && decryptSecret(kept));
			if (!value)
				return {
					errors: { headers: { code: "header_value_missing", header } },
				};
			headers.push({
				name: header,
				value: sealSecret(h.value, kept) as string,
			});
			plain[header] = value;
		}
		if (input.git) {
			// shortcut: two Admins saving at once can both pass; a unique index on token_env would close that
			const [taken] = await db
				.select({ name: mcpServer.name })
				.from(mcpServer)
				.where(
					and(
						eq(mcpServer.tokenEnv, input.git.tokenEnv),
						ne(mcpServer.id, input.id),
					),
				);
			// an Exec's variable holds one token: the other Git Host's helper would send this one's
			if (taken)
				return {
					errors: { git: { code: "token_env_taken", server: taken.name } },
				};
		}
		const oauthClientId = input.oauthClientId || null;
		const { auth: found, test } = await probeMcpServer(
			{ url: input.url, headers: plain, preRegistered: !!oauthClientId },
			{ fetch },
		);
		// one that did not answer keeps how it was signed in to, and its Connections
		const auth = found ?? stored?.auth ?? "shared";
		const values = {
			name: input.name,
			url: input.url,
			enabled: input.enabled,
			auth,
			oauthClientId,
			// a secret belongs to its Client: none without one
			oauthClientSecret:
				(oauthClientId &&
					sealSecret(
						input.oauthClientSecret,
						stored?.oauthClientSecret ?? undefined,
					)) ||
				null,
			headers,
			gitHost: input.git?.host ?? null,
			gitUsername: input.git?.username ?? null,
			tokenEnv: input.git?.tokenEnv ?? null,
			requestsPerMinute: input.requestsPerMinute ?? null,
			burst: input.burst ?? null,
		};
		const oldClient = stored && storedClient(stored);
		// Connections made for another setup must never reach the new one
		const reset =
			stored &&
			(stored.auth !== auth ||
				stored.url !== input.url ||
				stored.oauthClientId !== oauthClientId ||
				(!!oauthClientId &&
					!!input.oauthClientSecret &&
					input.oauthClientSecret !== oldClient?.client_secret) ||
				// where Users' tokens go, added or changed; removed, they go to fewer places
				(values.gitHost !== null &&
					(stored.gitHost !== values.gitHost ||
						stored.gitUsername !== values.gitUsername ||
						stored.tokenEnv !== values.tokenEnv)));
		const cleared = await write(async (tx) => {
			await tx
				.insert(mcpServer)
				.values({ id: input.id, ...values })
				.onConflictDoUpdate({ target: mcpServer.id, set: values });
			return reset
				? clearConnections(
						tx,
						input.id,
						stored?.authorization,
						oldClient,
						storedClient(values),
					)
				: [];
		});
		// shortcut: in the background so the save does not wait on authorization servers; lost if the process exits first
		if (cleared.length) void revokeConnections(cleared, { fetch });
		// saved either way, so the Admin can fix the URL or headers later
		return { errors: {}, test };
	},

	/** Whether an Integration keeps it: then an Admin's save is refused, and the api refuses disabling and deleting it. */
	async managed(id: string) {
		const row = await db.query.mcpServer.findFirst({
			where: and(eq(mcpServer.id, id), isNull(mcpServer.ownerId)),
			columns: { integrationKind: true },
		});
		return !!row?.integrationKind;
	},

	/** Whether a platform MCP Server with this id exists; personal records are never platform ones. */
	async existsPlatform(id: string) {
		const row = await db.query.mcpServer.findFirst({
			where: and(eq(mcpServer.id, id), isNull(mcpServer.ownerId)),
			columns: { id: true },
		});
		return !!row;
	},

	async setEnabled(id: string, enabled: boolean) {
		const updated = await write((tx) =>
			tx
				.update(mcpServer)
				.set({ enabled })
				.where(and(eq(mcpServer.id, id), isNull(mcpServer.ownerId)))
				.returning({ id: mcpServer.id }),
		);
		if (!updated.length) throw new Error("MCP Server not found");
	},
});

// Personal MCP Servers: a signed-in User's own HTTPS servers, always queried within their owner. They never enter the
// platform snapshot, Admin routes, connection lists or Integration installs.

export type PersonalMcpStatus = PersonalMcpDiscovery["status"] | "unchecked";

/** What a User sees of their own personal MCP Server; never its key. */
export type PersonalMcpServerView = {
	id: string;
	name: string;
	url: string;
	enabled: boolean;
	auth: "shared" | "oauth";
	hasKey: boolean;
	status: PersonalMcpStatus;
	tools: PersonalMcpTool[];
	detail?: string;
	checkedAt: string | null;
	/** The signed-in User's own OAuth Connection to it, apart from the operations it offers. */
	connection: {
		status: "connected" | "needs_reconnect" | "none";
		connectedAt: string | null;
	};
};

export type PersonalMcpSaveErrors = Record<
	string,
	| { code: "url_invalid" | "url_forbidden" | "rate_limited" }
	| { code: "id_invalid" | "not_found" | "server_disabled" }
>;

export const personalMcpServerInput = z.object({
	// omitted: the URL's hostname
	name: z.string().trim().min(1).optional(),
	url: z.string().trim().min(1),
	// write-only: never echoed back
	key: z.string().trim().optional(),
});

export const personalMcpServerEditInput = z.object({
	name: z.string().trim().min(1).optional(),
	url: z.string().trim().min(1).optional(),
	// omitted or blank keeps the stored key, unless the address changed: a key never moves to a new address
	key: z.string().trim().optional(),
});

export const personalMcpServerCheckInput = z.object({
	url: z.string().trim().min(1),
	key: z.string().trim().optional(),
});

export const personalMcpServerEnabledInput = z.object({
	enabled: z.boolean(),
});

type PersonalMcpReach = Pick<
	OrqestraReach,
	"fetch" | "lookup" | "personalMcpLimits"
>;

const blockedProblem = (discovery: PersonalMcpDiscovery) =>
	discovery.status === "offline" &&
	discovery.detail?.startsWith("url_forbidden:")
		? ("url_forbidden" as const)
		: discovery.status === "offline" &&
				discovery.detail?.startsWith("url_invalid:")
			? ("url_invalid" as const)
			: undefined;

const PERSONAL_PROBE_DEFAULTS = { maxProbesPerMinute: 120, maxConcurrent: 2 };

/** A personal MCP Server's authorization configuration identity: it changes with its address, auth mode or key. */
export const personalConfigKey = (
	row: Pick<typeof mcpServer.$inferSelect, "url" | "auth" | "credential">,
) =>
	createHash("sha256")
		.update(JSON.stringify([row.url, row.auth, row.credential ?? null]))
		.digest("hex");

const personalView = (
	row: Pick<
		typeof mcpServer.$inferSelect,
		| "id"
		| "name"
		| "url"
		| "enabled"
		| "auth"
		| "credential"
		| "discovery"
		| "checkedAt"
	>,
	connection?: { status: "connected" | "needs_reconnect"; connectedAt: Date },
): PersonalMcpServerView => {
	const discovery = row.discovery;
	return {
		id: row.id,
		name: row.name,
		url: row.url,
		enabled: row.enabled,
		auth: row.auth,
		hasKey: !!row.credential && secretReadable(row.credential),
		status: discovery?.status ?? "unchecked",
		tools: discovery?.tools ?? [],
		...(discovery?.detail !== undefined && { detail: discovery.detail }),
		checkedAt: row.checkedAt?.toISOString() ?? null,
		connection: connection
			? {
					status: connection.status,
					connectedAt: connection.connectedAt.toISOString(),
				}
			: { status: "none", connectedAt: null },
	};
};

/**
 * The owner-scoped repository and catalog of personal MCP Servers: create, list, edit, enable, delete and check, with
 * every network probe going through the controlled outbound path. One per process; probe budgets stay in memory.
 */
export function createPersonalMcpServers(from: Db) {
	const budgets = new Map<string, { times: number[]; active: number }>();

	async function probe(
		ownerId: string,
		input: { url: string; key?: string },
		reach: PersonalMcpReach,
	): Promise<
		{ discovery: PersonalMcpDiscovery } | { errors: PersonalMcpSaveErrors }
	> {
		const configured = {
			...PERSONAL_PROBE_DEFAULTS,
			...reach.personalMcpLimits,
		};
		const now = Date.now();
		const bucket = budgets.get(ownerId) ?? { times: [], active: 0 };
		bucket.times = bucket.times.filter((t) => now - t < 60_000);
		if (
			bucket.times.length >= configured.maxProbesPerMinute ||
			bucket.active >= configured.maxConcurrent
		)
			return { errors: { server: { code: "rate_limited" } } };
		bucket.times.push(now);
		bucket.active += 1;
		budgets.set(ownerId, bucket);
		try {
			const discovery = await probePersonalMcpServer(input, {
				fetch: reach.fetch,
				lookup: reach.lookup,
			});
			return { discovery };
		} finally {
			bucket.active = Math.max(0, bucket.active - 1);
		}
	}

	async function freshId() {
		for (let attempt = 0; attempt < 5; attempt++) {
			const id = `pm-${randomUUID()}`;
			const [taken] = await from
				.select({ id: mcpServer.id })
				.from(mcpServer)
				.where(eq(mcpServer.id, id));
			// never a platform or Integration id either: its existence is checked here
			if (!taken) return id;
		}
		throw new Error("Could not allocate a personal MCP Server id");
	}

	const owned = (ownerId: string, id: string) =>
		and(eq(mcpServer.id, id), eq(mcpServer.ownerId, ownerId));

	async function connectionFor(
		ownerId: string,
		row: typeof mcpServer.$inferSelect,
	) {
		if (row.auth !== "oauth") return undefined;
		const connection = await from.query.mcpConnection.findFirst({
			where: and(
				eq(mcpConnection.userId, ownerId),
				eq(mcpConnection.mcpServerId, row.id),
			),
		});
		if (!connection || connection.configKey !== personalConfigKey(row))
			return undefined;
		return {
			status: connectionStatus({
				status: connection.status,
				tokens: decryptSecret(connection.tokens),
			}),
			connectedAt: connection.connectedAt,
		};
	}

	async function viewFor(ownerId: string, row: typeof mcpServer.$inferSelect) {
		return personalView(row, await connectionFor(ownerId, row));
	}

	/** Lists an OAuth personal server's operations with the User's Connection token; undefined when no usable token. */
	async function oauthDiscovery(
		ownerId: string,
		stored: Pick<typeof mcpServer.$inferSelect, "id" | "url">,
		reach: PersonalMcpReach,
	): Promise<
		| { discovery: PersonalMcpDiscovery }
		| { errors: PersonalMcpSaveErrors }
		| undefined
	> {
		let token: string | undefined;
		try {
			token = await personalConnectionToken(
				connectionStore,
				ownerId,
				stored.id,
				{
					url: stored.url,
					marginMs: 0,
					fetch: reach.fetch,
					lookup: reach.lookup,
				},
			);
		} catch (error) {
			console.error(
				`Refreshing the personal Connection of ${ownerId} to MCP Server "${stored.id}" failed`,
				error,
			);
			return undefined;
		}
		if (!token) return undefined;
		let probed = await probe(ownerId, { url: stored.url, key: token }, reach);
		if ("errors" in probed) return probed;
		if (probed.discovery.status === "auth_failed") {
			// like a 401 to an MCP request: refresh once before declaring the Connection refused
			let refreshed: string | undefined;
			try {
				refreshed = await personalConnectionToken(
					connectionStore,
					ownerId,
					stored.id,
					{
						url: stored.url,
						marginMs: 0,
						fetch: reach.fetch,
						lookup: reach.lookup,
						forceRefreshToken: token,
					},
				);
			} catch (error) {
				console.error(
					`Refreshing the personal Connection of ${ownerId} to MCP Server "${stored.id}" failed`,
					error,
				);
			}
			if (refreshed && refreshed !== token) {
				token = refreshed;
				probed = await probe(ownerId, { url: stored.url, key: token }, reach);
				if ("errors" in probed) return probed;
			}
		}
		if (probed.discovery.status === "auth_failed") {
			await connectionStore.lockConnection(
				ownerId,
				stored.id,
				async (current, change) => {
					if (
						current?.status === "connected" &&
						current.tokens?.access_token === token
					)
						await change({ status: "needs_reconnect" });
				},
			);
			return {
				discovery: {
					status: "auth_failed",
					tools: [],
					detail: "The service refused this connection.",
				},
			};
		}
		return { discovery: probed.discovery };
	}

	return {
		/** Every personal MCP Server of this owner, newest last; never a key. */
		async list(ownerId: string): Promise<PersonalMcpServerView[]> {
			const rows = await from
				.select()
				.from(mcpServer)
				.where(eq(mcpServer.ownerId, ownerId))
				.orderBy(mcpServer.createdAt);
			return Promise.all(rows.map((row) => viewFor(ownerId, row)));
		},

		/** Looks up a personal MCP Server owned by this User for OAuth, by its immutable id. */
		async oauthServer(ownerId: string, id: string) {
			const row = await from.query.mcpServer.findFirst({
				where: owned(ownerId, id),
			});
			return (
				row && {
					id: row.id,
					name: row.name,
					url: row.url,
					auth: row.auth,
					enabled: row.enabled,
					configKey: personalConfigKey(row),
				}
			);
		},

		/** Reads the Tools this User's Connection actually sees and records them on the personal server. */
		async syncOAuth(ownerId: string, id: string, reach: PersonalMcpReach) {
			const stored = await from.query.mcpServer.findFirst({
				where: owned(ownerId, id),
			});
			if (!stored || stored.auth !== "oauth") return;
			const result = await oauthDiscovery(ownerId, stored, reach);
			if (!result || "errors" in result) return;
			await from
				.update(mcpServer)
				.set({ discovery: result.discovery, checkedAt: new Date() })
				.where(and(owned(ownerId, id), eq(mcpServer.auth, "oauth")));
		},

		/** The platform MCP directory as ordinary Users see it; always platform-owned. */
		async platform() {
			return from
				.select({
					id: mcpServer.id,
					name: mcpServer.name,
					url: mcpServer.url,
					enabled: mcpServer.enabled,
					auth: mcpServer.auth,
				})
				.from(mcpServer)
				.where(isNull(mcpServer.ownerId))
				.orderBy(mcpServer.createdAt);
		},

		/** Checks a URL and optional key before saving anything. */
		async checkUrl(
			ownerId: string,
			input: z.infer<typeof personalMcpServerCheckInput>,
			reach: PersonalMcpReach,
		): Promise<
			| { errors: PersonalMcpSaveErrors }
			| (PersonalMcpDiscovery & { checkedAt: string })
		> {
			const problem = personalUrlProblem(input.url);
			if (problem) return { errors: { url: { code: problem } } };
			const probed = await probe(
				ownerId,
				{ url: input.url, key: input.key || undefined },
				reach,
			);
			if ("errors" in probed) return probed;
			return {
				...probed.discovery,
				checkedAt: new Date().toISOString(),
			};
		},

		/** Adds a personal MCP Server, with a server-assigned immutable id and owner from the signed-in User. */
		async create(
			ownerId: string,
			input: z.infer<typeof personalMcpServerInput>,
			reach: PersonalMcpReach,
		): Promise<{
			errors: PersonalMcpSaveErrors;
			server?: PersonalMcpServerView;
		}> {
			const problem = personalUrlProblem(input.url);
			if (problem) return { errors: { url: { code: problem } } };
			const hostname = new URL(input.url).hostname;
			const name = input.name?.trim() || hostname;
			const key = input.key || undefined;
			const probed = await probe(ownerId, { url: input.url, key }, reach);
			if ("errors" in probed) return probed;
			const blocked = blockedProblem(probed.discovery);
			if (blocked) return { errors: { url: { code: blocked } } };
			const id = await freshId();
			const checkedAt = new Date();
			const credential = key ? (sealSecret(key) ?? null) : null;
			const auth: "shared" | "oauth" =
				probed.discovery.status === "oauth_required" ? "oauth" : "shared";
			await from.insert(mcpServer).values({
				id,
				ownerId,
				name,
				url: input.url,
				credential,
				headers: [],
				auth,
				enabled: true,
				discovery: probed.discovery,
				checkedAt,
			});
			return {
				errors: {},
				server: personalView({
					id,
					name,
					url: input.url,
					enabled: true,
					auth,
					credential,
					discovery: probed.discovery,
					checkedAt,
				}),
			};
		},

		/**
		 * Edits the owner's server. Changing the address or key clears every old authorization and discovery before
		 * anything is probed, and a key is never sent to a new address. Editing a disabled server probes nothing.
		 */
		async update(
			ownerId: string,
			id: string,
			input: z.infer<typeof personalMcpServerEditInput>,
			reach: PersonalMcpReach,
		): Promise<{
			errors: PersonalMcpSaveErrors;
			server?: PersonalMcpServerView;
		}> {
			const stored = await from.query.mcpServer.findFirst({
				where: owned(ownerId, id),
			});
			if (!stored) return { errors: { id: { code: "not_found" } } };
			const url = input.url?.trim();
			if (url !== undefined) {
				const problem = personalUrlProblem(url);
				if (problem) return { errors: { url: { code: problem } } };
			}
			const name = input.name?.trim() || stored.name;
			const keyGiven = input.key?.trim() || undefined;
			const urlChanged = url !== undefined && url !== stored.url;
			const credentialChanged = keyGiven !== undefined;
			if (!urlChanged && !credentialChanged) {
				if (name !== stored.name)
					await from.update(mcpServer).set({ name }).where(owned(ownerId, id));
				return {
					errors: {},
					server: await viewFor(ownerId, { ...stored, name }),
				};
			}
			const nextUrl = url ?? stored.url;
			// a new address never receives the old key; a new key replaces the old one
			const nextKey = credentialChanged ? keyGiven : undefined;
			const nextCredential = credentialChanged
				? (sealSecret(keyGiven) ?? null)
				: null;
			// probe with only the new configuration first: an old key has no part in checking a new address
			let discovery: PersonalMcpDiscovery | null = null;
			if (stored.enabled) {
				const probed = await probe(
					ownerId,
					{ url: nextUrl, key: nextKey },
					reach,
				);
				if ("errors" in probed) return probed;
				const blocked = blockedProblem(probed.discovery);
				if (blocked) return { errors: { url: { code: blocked } } };
				discovery = probed.discovery;
			}
			const checkedAt = discovery ? new Date() : null;
			const auth: "shared" | "oauth" =
				discovery?.status === "oauth_required" ? "oauth" : "shared";
			// clear every old authorization before the new configuration takes effect
			const cleared = await from.transaction(async (tx) => {
				const cleared = await clearConnections(tx, id, null);
				await clearRateLimit(tx, mcpServerKey(id));
				await tx
					.update(mcpServer)
					.set({
						name,
						url: nextUrl,
						credential: nextCredential,
						auth,
						discovery,
						checkedAt,
					})
					.where(owned(ownerId, id));
				return cleared;
			});
			if (cleared.length)
				await revokeConnections(cleared, {
					fetch: controlledFetch({
						fetch: reach.fetch,
						lookup: reach.lookup,
					}),
				});
			const current = await from.query.mcpServer.findFirst({
				where: owned(ownerId, id),
			});
			return current
				? { errors: {}, server: await viewFor(ownerId, current) }
				: { errors: { id: { code: "not_found" } } };
		},

		/** Checks the owner's saved server again; a disabled one is never probed. */
		async check(
			ownerId: string,
			id: string,
			reach: PersonalMcpReach,
		): Promise<{
			errors: PersonalMcpSaveErrors;
			server?: PersonalMcpServerView;
		}> {
			const stored = await from.query.mcpServer.findFirst({
				where: owned(ownerId, id),
			});
			if (!stored) return { errors: { id: { code: "not_found" } } };
			if (!stored.enabled)
				return { errors: { id: { code: "server_disabled" } } };
			if (stored.auth === "oauth") {
				const connected = await connectionFor(ownerId, stored);
				if (connected?.status === "connected") {
					const result = await oauthDiscovery(ownerId, stored, reach);
					if (result && "errors" in result) return result;
					if (result) {
						const checkedAt = new Date();
						const [updated] = await from
							.update(mcpServer)
							.set({ discovery: result.discovery, checkedAt })
							.where(and(owned(ownerId, id), eq(mcpServer.auth, "oauth")))
							.returning();
						if (updated)
							return { errors: {}, server: await viewFor(ownerId, updated) };
					}
				}
				const probedOAuth = await probe(ownerId, { url: stored.url }, reach);
				if ("errors" in probedOAuth) return probedOAuth;
				const nextAuth =
					probedOAuth.discovery.status === "oauth_required" ||
					probedOAuth.discovery.status === "offline"
						? "oauth"
						: "shared";
				const checkedAt = new Date();
				if (nextAuth !== stored.auth) {
					const cleared = await from.transaction(async (tx) => {
						const cleared = await clearConnections(tx, id, null);
						await tx
							.update(mcpServer)
							.set({
								discovery: probedOAuth.discovery,
								checkedAt,
								auth: nextAuth,
							})
							.where(owned(ownerId, id));
						return cleared;
					});
					if (cleared.length)
						await revokeConnections(cleared, {
							fetch: controlledFetch({
								fetch: reach.fetch,
								lookup: reach.lookup,
							}),
						});
				}
				const current = await from.query.mcpServer.findFirst({
					where: owned(ownerId, id),
				});
				return current
					? { errors: {}, server: await viewFor(ownerId, current) }
					: { errors: { id: { code: "not_found" } } };
			}
			const key = stored.credential
				? decryptSecret(stored.credential)
				: undefined;
			const probed = await probe(
				ownerId,
				{ url: stored.url, key: key || undefined },
				reach,
			);
			if ("errors" in probed) return { errors: probed.errors };
			const checkedAt = new Date();
			const [updated] = await from
				.update(mcpServer)
				.set({
					discovery: probed.discovery,
					checkedAt,
					auth:
						probed.discovery.status === "oauth_required" ? "oauth" : "shared",
				})
				.where(and(owned(ownerId, id), eq(mcpServer.enabled, true)))
				.returning();
			if (updated)
				return { errors: {}, server: await viewFor(ownerId, updated) };
			const current = await from.query.mcpServer.findFirst({
				where: owned(ownerId, id),
			});
			return current
				? { errors: {}, server: await viewFor(ownerId, current) }
				: { errors: { id: { code: "not_found" } } };
		},

		/** `false` when no such server belongs to this owner. */
		async setEnabled(ownerId: string, id: string, enabled: boolean) {
			const updated = await from
				.update(mcpServer)
				.set({ enabled })
				.where(owned(ownerId, id))
				.returning({ id: mcpServer.id });
			return updated.length > 0;
		},

		/** `false` when no such server belongs to this owner. */
		async remove(ownerId: string, id: string, reach: PersonalMcpReach = {}) {
			const cleared = await from.transaction(async (tx) => {
				const server = await tx.query.mcpServer.findFirst({
					where: owned(ownerId, id),
				});
				if (!server) return undefined;
				const cleared = await clearConnections(tx, id, null);
				await tx.delete(mcpServer).where(owned(ownerId, id));
				await clearRateLimit(tx, mcpServerKey(id));
				return cleared;
			});
			if (!cleared) return false;
			if (cleared.length)
				await revokeConnections(cleared, {
					fetch: controlledFetch({
						fetch: reach.fetch,
						lookup: reach.lookup,
					}),
				});
			return true;
		},
	};
}

export type PersonalMcpServers = ReturnType<typeof createPersonalMcpServers>;
