// MCP Servers as Admins edit them in /console/mcp, and as they are loaded for Runs. Header values and Client secrets only go in.
import { createHash, randomUUID } from "node:crypto";
import { type Db, db, type Tx } from "@orqestra/db";
import { live } from "@orqestra/db/live";
import {
	conversation,
	mcpConnection,
	mcpServer,
	type PersonalMcpDiscovery,
	type PersonalMcpTool,
	personalMcpGrant,
} from "@orqestra/db/schema";
import {
	decryptSecret,
	encryptionKey,
	sealSecret,
	secretReadable,
} from "@orqestra/db/secret";
import { mcpServerKey } from "@orqestra/integrations/governor";
import { clearRateLimit } from "@orqestra/integrations/postgres-pacer";
import { and, eq, isNull, ne, notInArray, or } from "drizzle-orm";
import { z } from "zod";
import {
	closeOpenPersonalMcpApprovalsForServer,
	closePersonalMcpApproval,
	createPersonalMcpApproval,
	expirePersonalMcpApprovals,
	findPersonalMcpApproval,
	finishPersonalMcpApproval,
	normalizePersonalMcpApprovalArguments,
	PERSONAL_MCP_APPROVAL_POLL_MS,
	PERSONAL_MCP_APPROVAL_TTL_MS,
	type PersonalMcpApprovalRow,
	personalMcpArgumentsDigest,
	startPersonalMcpApprovalDispatch,
} from "./approvals.ts";
import {
	clearConnections,
	connectedUsers,
	connectionStore,
	revokeConnections,
} from "./connections.ts";
import type { FixedAuthorization, GitHost, McpServer } from "./index.ts";
import {
	callPersonalMcpOperation,
	type McpTestResult,
	type PersonalMcpActivity,
	type PersonalMcpOperation,
	type PersonalMcpRun,
	personalResultSummary,
	probeMcpServer,
	probePersonalMcpServer,
} from "./mcp.ts";
import {
	connectionStatus,
	type OrqestraReach,
	personalConnectionToken,
} from "./oauth.ts";
import {
	canonicalJson,
	loadPersonalMcpPolicy,
	type PersonalMcpPolicy,
	personalOperationAccess,
	personalOperationDigest,
} from "./policy.ts";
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

export type PersonalMcpOperationState =
	| "automatic"
	| "pending_confirmation"
	| "unselected"
	| "needs_authorization"
	| "forbidden";

/** One operation as the User sees it in their service detail and the conversation preview. */
export type PersonalMcpOperationView = {
	/** The raw operation name on the MCP Server. */
	name: string;
	title?: string;
	description?: string;
	/** The address every call of this operation is sent to. */
	target: string;
	inputSchema?: unknown;
	selected: boolean;
	state: PersonalMcpOperationState;
	reason?: string;
};

export type PersonalMcpServerState =
	| "available"
	| "no_operations"
	| "needs_reconnect"
	| "disabled"
	| "offline"
	| "needs_key"
	| "oauth_required"
	| "auth_failed"
	| "unchecked";

/** A personal MCP Server as the conversation preview shows it; never probes the remote service. */
export type PersonalMcpPreviewServer = {
	id: string;
	name: string;
	url: string;
	enabled: boolean;
	state: PersonalMcpServerState;
	reason?: string;
	operations: PersonalMcpOperationView[];
	/** When the Server was last actually checked by Orqestra; null when never. Never the preview's own generation time. */
	checkedAt: string | null;
};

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
	/** Every discovered operation with its selection, decision and reason. */
	operations: PersonalMcpOperationView[];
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
	| {
			code:
				| "url_invalid"
				| "url_forbidden"
				| "rate_limited"
				| "operations_invalid"
				| "not_connected"
				| "revoke_failed";
	  }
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
> & {
	/** How long one probe may take in all; defaults to PERSONAL_MCP_PROBE.timeoutMs. */
	timeoutMs?: number;
};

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

type PersonalMcpConnectionContext = {
	status: "connected" | "needs_reconnect";
	connectedAt: Date;
	accountKey: string;
	configKey: string | null;
	scope: string | null;
};

type PersonalMcpGrantRow = typeof personalMcpGrant.$inferSelect;

type EvaluatedPersonalMcp = {
	operations: PersonalMcpOperationView[];
	state: PersonalMcpServerState;
	reason?: string;
};

const resolvedPolicy = (policy?: PersonalMcpPolicy): PersonalMcpPolicy =>
	policy ?? loadPersonalMcpPolicy();

/**
 * Evaluates a personal MCP Server's operations for its owner: selection, bound account/config identity and current
 * operation digest, then the platform's trusted decision. Only local data and policy are read; no remote probe runs.
 */
function evaluatePersonalMcp(
	row: typeof mcpServer.$inferSelect,
	policy: PersonalMcpPolicy,
	grants: readonly PersonalMcpGrantRow[],
	connection: PersonalMcpConnectionContext | undefined,
): EvaluatedPersonalMcp {
	const configKey = personalConfigKey(row);
	const accountKey = row.auth === "oauth" ? (connection?.accountKey ?? "") : "";
	const grantByOperation = new Map(
		grants.map((grant) => [grant.operation, grant]),
	);
	const discovery = row.discovery;
	const tools = discovery?.tools ?? [];
	const operations: PersonalMcpOperationView[] = tools.map((tool) => {
		const grant = grantByOperation.get(tool.name);
		const base = {
			name: tool.name,
			...(tool.title !== undefined && { title: tool.title }),
			...(tool.description !== undefined && {
				description: tool.description,
			}),
			target: row.url,
			...(tool.inputSchema !== undefined && { inputSchema: tool.inputSchema }),
			selected: !!grant,
		};
		if (!grant) return { ...base, state: "unselected" as const };
		if (grant.configKey !== configKey)
			return {
				...base,
				state: "needs_authorization" as const,
				reason: "config_changed",
			};
		if (grant.accountKey !== accountKey)
			return {
				...base,
				state: "needs_authorization" as const,
				reason: "account_changed",
			};
		if (grant.definitionDigest !== personalOperationDigest(tool))
			return {
				...base,
				state: "needs_authorization" as const,
				reason: "operation_changed",
			};
		const access = personalOperationAccess({
			url: row.url,
			policy,
			tool,
			grantedScope: connection?.scope ?? null,
		});
		if (access.decision === "automatic")
			return { ...base, state: "automatic" as const };
		if (access.decision === "forbidden")
			return { ...base, state: "forbidden" as const, reason: access.reason };
		return {
			...base,
			state: "pending_confirmation" as const,
			reason: access.reason,
		};
	});

	if (!row.enabled)
		return { operations, state: "disabled", reason: "disabled" };
	if (row.auth === "oauth") {
		if (
			!connection ||
			connection.status !== "connected" ||
			connection.configKey !== configKey
		)
			return {
				operations,
				state: "needs_reconnect",
				reason: "needs_reconnect",
			};
	}
	const status = discovery?.status ?? "unchecked";
	if (!discovery?.configKey) {
		return { operations, state: "unchecked", reason: "needs_recheck" };
	}
	if (discovery.configKey !== configKey)
		return {
			operations,
			state: row.auth === "oauth" ? "needs_reconnect" : "unchecked",
			reason: "needs_recheck",
		};
	if (row.auth === "oauth" && discovery.accountKey !== connection?.accountKey)
		return { operations, state: "needs_reconnect", reason: "account_changed" };
	if (status !== "connected") {
		const state: PersonalMcpServerState =
			status === "offline" ||
			status === "auth_failed" ||
			status === "needs_key" ||
			status === "oauth_required"
				? status
				: "unchecked";
		return { operations, state, reason: state };
	}
	const usable = operations.filter(
		(operation) =>
			operation.state === "automatic" ||
			operation.state === "pending_confirmation",
	);
	if (usable.length) return { operations, state: "available" };
	if (!tools.length)
		return { operations, state: "no_operations", reason: "no_tools" };
	if (operations.some((operation) => operation.state === "needs_authorization"))
		return {
			operations,
			state: "no_operations",
			reason: "needs_authorization",
		};
	if (operations.some((operation) => operation.state === "forbidden"))
		return { operations, state: "no_operations", reason: "forbidden" };
	return { operations, state: "no_operations", reason: "none_selected" };
}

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
	connection: PersonalMcpConnectionContext | undefined,
	operations: PersonalMcpOperationView[],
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
		operations,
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
	const budgets = new Map<
		string,
		{ times: number[]; active: number; lastUsed: number }
	>();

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
		// forget idle owners once their recent probes are older than the window
		for (const [id, bucket] of budgets)
			if (
				bucket.active === 0 &&
				now - bucket.lastUsed >= 60_000 &&
				bucket.times.every((t) => now - t >= 60_000)
			)
				budgets.delete(id);
		const bucket = budgets.get(ownerId) ?? {
			times: [],
			active: 0,
			lastUsed: now,
		};
		bucket.lastUsed = now;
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
				timeoutMs: reach.timeoutMs,
			});
			return { discovery };
		} finally {
			bucket.active = Math.max(0, bucket.active - 1);
			bucket.lastUsed = Date.now();
			if (bucket.active === 0 && bucket.times.length === 0)
				budgets.delete(ownerId);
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

	/** Every Connection the owner has, by server id, read once for list, preview and run. */
	async function connectionsFor(
		ownerId: string,
	): Promise<Map<string, PersonalMcpConnectionContext>> {
		const rows = await from
			.select()
			.from(mcpConnection)
			.where(eq(mcpConnection.userId, ownerId));
		return new Map(
			rows.map((connection) => [
				connection.mcpServerId,
				{
					status: connectionStatus({
						status: connection.status,
						tokens: decryptSecret(connection.tokens),
					}),
					connectedAt: connection.connectedAt,
					accountKey: connection.accountKey,
					configKey: connection.configKey,
					scope: connection.scope,
				},
			]),
		);
	}

	function connectionForRow(
		row: typeof mcpServer.$inferSelect,
		connections: Map<string, PersonalMcpConnectionContext>,
	): PersonalMcpConnectionContext | undefined {
		if (row.auth !== "oauth") return undefined;
		const connection = connections.get(row.id);
		if (!connection || connection.configKey !== personalConfigKey(row))
			return undefined;
		return connection;
	}

	async function connectionFor(
		ownerId: string,
		row: typeof mcpServer.$inferSelect,
	): Promise<PersonalMcpConnectionContext | undefined> {
		if (row.auth !== "oauth") return undefined;
		return connectionForRow(row, await connectionsFor(ownerId));
	}

	async function revokeCleared(
		cleared: Awaited<ReturnType<typeof clearConnections>>,
		reach: Pick<OrqestraReach, "fetch" | "lookup">,
	): Promise<boolean> {
		if (!cleared.length) return true;
		return revokeConnections(cleared, {
			fetch: controlledFetch({
				fetch: reach.fetch,
				lookup: reach.lookup,
			}),
		});
	}

	async function grantsFor(ownerId: string, serverId?: string) {
		return from
			.select()
			.from(personalMcpGrant)
			.where(
				serverId
					? and(
							eq(personalMcpGrant.userId, ownerId),
							eq(personalMcpGrant.mcpServerId, serverId),
						)
					: eq(personalMcpGrant.userId, ownerId),
			);
	}

	async function viewFor(
		ownerId: string,
		row: typeof mcpServer.$inferSelect,
		policy: PersonalMcpPolicy = resolvedPolicy(),
		preloaded?: {
			connection?: PersonalMcpConnectionContext;
			grants?: readonly PersonalMcpGrantRow[];
		},
	) {
		const connection =
			"connection" in (preloaded ?? {})
				? preloaded?.connection
				: await connectionFor(ownerId, row);
		const grants = preloaded?.grants ?? (await grantsFor(ownerId, row.id));
		const evaluated = evaluatePersonalMcp(row, policy, grants, connection);
		return personalView(row, connection, evaluated.operations);
	}

	type ApprovalSnapshot = Pick<
		PersonalMcpApprovalRow,
		| "target"
		| "configKey"
		| "accountKey"
		| "definitionDigest"
		| "argumentsDigest"
	>;
	type AssessedCall = {
		ok: true;
		row: typeof mcpServer.$inferSelect;
		tool: PersonalMcpTool;
		configKey: string;
		accountKey: string;
		grantedScope: string | null;
		access: ReturnType<typeof personalOperationAccess>;
	};
	type AssessedFailure = { ok: false; reason: string; message: string };
	type Assessed = AssessedCall | AssessedFailure;

	const expectedOf = (row: PersonalMcpApprovalRow): ApprovalSnapshot => ({
		target: row.target,
		configKey: row.configKey,
		accountKey: row.accountKey,
		definitionDigest: row.definitionDigest,
		argumentsDigest: row.argumentsDigest,
	});

	/** Rechecks the owner, service, discovery, account, selection, grant, definition, arguments and policy for one call. */
	async function assessCall(
		ownerId: string,
		serverId: string,
		operation: string,
		args: Record<string, unknown>,
		policy: PersonalMcpPolicy,
		expected?: ApprovalSnapshot,
	): Promise<Assessed> {
		const [row] = await from
			.select()
			.from(mcpServer)
			.where(and(eq(mcpServer.id, serverId), eq(mcpServer.ownerId, ownerId)))
			.limit(1);
		if (!row)
			return {
				ok: false,
				reason: "not_found",
				message: "This service is no longer available.",
			};
		if (!row.enabled)
			return {
				ok: false,
				reason: "disabled",
				message: "This service is disabled.",
			};
		const configKey = personalConfigKey(row);
		const discovery = row.discovery;
		if (
			!discovery ||
			discovery.status !== "connected" ||
			discovery.configKey !== configKey
		)
			return {
				ok: false,
				reason: "not_available",
				message: "This service's operations need to be checked again.",
			};
		if (
			expected &&
			(row.url !== expected.target || configKey !== expected.configKey)
		)
			return {
				ok: false,
				reason: "config_changed",
				message: "This service configuration changed; confirm the call again.",
			};
		const tool = discovery.tools.find((t) => t.name === operation);
		if (!tool)
			return {
				ok: false,
				reason: "operation_unavailable",
				message: "This operation is no longer offered by the service.",
			};
		const digest = personalOperationDigest(tool);
		if (expected && digest !== expected.definitionDigest)
			return {
				ok: false,
				reason: "operation_changed",
				message: "This operation changed; confirm the call again.",
			};
		let accountKey = "";
		let grantedScope: string | null = null;
		if (row.auth === "oauth") {
			const connection = await from.query.mcpConnection.findFirst({
				where: and(
					eq(mcpConnection.userId, ownerId),
					eq(mcpConnection.mcpServerId, serverId),
				),
			});
			if (!connection)
				return {
					ok: false,
					reason: "needs_reconnect",
					message: "Reconnect your account to this service.",
				};
			const status = connectionStatus({
				status: connection.status,
				tokens: decryptSecret(connection.tokens),
			});
			if (status !== "connected" || connection.configKey !== configKey)
				return {
					ok: false,
					reason: "needs_reconnect",
					message: "Reconnect your account to this service.",
				};
			if ((discovery.accountKey ?? "") !== connection.accountKey)
				return {
					ok: false,
					reason: "account_changed",
					message: "This service was discovered for another account.",
				};
			accountKey = connection.accountKey;
			grantedScope = connection.scope;
		} else if (discovery.accountKey && discovery.accountKey !== "") {
			return {
				ok: false,
				reason: "account_changed",
				message: "This service was discovered for another account.",
			};
		}
		if (expected && accountKey !== expected.accountKey)
			return {
				ok: false,
				reason: "account_changed",
				message: "This service's account changed; confirm the call again.",
			};
		const [grant] = await from
			.select()
			.from(personalMcpGrant)
			.where(
				and(
					eq(personalMcpGrant.userId, ownerId),
					eq(personalMcpGrant.mcpServerId, serverId),
					eq(personalMcpGrant.operation, operation),
				),
			)
			.limit(1);
		if (!grant)
			return {
				ok: false,
				reason: "not_selected",
				message: "This operation was not selected.",
			};
		if (grant.configKey !== configKey)
			return {
				ok: false,
				reason: "config_changed",
				message:
					"This service configuration changed; select its operations again.",
			};
		if (grant.accountKey !== accountKey)
			return {
				ok: false,
				reason: "account_changed",
				message: "This service's account changed; select its operations again.",
			};
		if (grant.definitionDigest !== digest)
			return {
				ok: false,
				reason: "operation_changed",
				message: "This operation changed; select it again.",
			};
		if (
			expected &&
			personalMcpArgumentsDigest(args) !== expected.argumentsDigest
		)
			return {
				ok: false,
				reason: "parameters_changed",
				message: "The call's parameters changed; confirm the call again.",
			};
		const access = personalOperationAccess({
			url: row.url,
			policy,
			tool,
			grantedScope,
			args,
			checkArgs: true,
		});
		if (expected && access.decision === "forbidden")
			return {
				ok: false,
				reason: access.reason,
				message: "This operation is not permitted by policy.",
			};
		return {
			ok: true,
			row,
			tool,
			configKey,
			accountKey,
			grantedScope,
			access,
		};
	}

	/** Whether the Run that requested an approval is still the active Run of its owner's personal Conversation. */
	async function personalRunActive(
		conversationId: string,
		ownerId: string,
		runId: string,
	): Promise<boolean> {
		if (!runId) return false;
		const [row] = await from
			.select({ id: conversation.id })
			.from(conversation)
			.where(
				and(
					eq(conversation.id, conversationId),
					eq(conversation.userId, ownerId),
					isNull(conversation.parentId),
					isNull(conversation.workspaceId),
					eq(conversation.purpose, "conversation"),
					eq(conversation.status, "running"),
					eq(conversation.jobId, runId),
					or(
						isNull(conversation.stoppedJobId),
						ne(conversation.stoppedJobId, runId),
					),
				),
			)
			.limit(1);
		return !!row;
	}

	/**
	 * After the Resource Server refuses an OAuth token, refreshes it once for the next call (never replaying the call
	 * that was sent) and leaves the Connection needing reconnecting when the refresh is refused or fails.
	 */
	async function refreshAfterRefusedToken(
		row: Pick<typeof mcpServer.$inferSelect, "id" | "url" | "auth">,
		ownerId: string,
		serverId: string,
		refused: string,
		reach: Pick<OrqestraReach, "fetch" | "lookup">,
	): Promise<void> {
		if (row.auth !== "oauth") return;
		let refreshed: string | undefined;
		try {
			refreshed = await personalConnectionToken(
				connectionStore,
				ownerId,
				serverId,
				{
					url: row.url,
					marginMs: 0,
					fetch: reach.fetch,
					lookup: reach.lookup,
					forceRefreshToken: refused,
				},
			);
		} catch (error) {
			console.error(
				`Refreshing the personal Connection of ${ownerId} to MCP Server "${serverId}" failed`,
				error,
			);
		}
		if (refreshed && refreshed !== refused) return;
		// only the connection still holding the refused token: never overwrite a concurrent new authorization
		await connectionStore
			.lockConnection(ownerId, serverId, async (current, change) => {
				if (
					current?.status === "connected" &&
					current.tokens?.access_token === refused
				)
					await change({ status: "needs_reconnect" });
			})
			.catch((error) =>
				console.error(
					`Marking the personal Connection of ${ownerId} to MCP Server "${serverId}" as needing reconnect failed`,
					error,
				),
			);
	}

	async function credentialFor(
		row: typeof mcpServer.$inferSelect,
		ownerId: string,
		serverId: string,
		reach: Pick<OrqestraReach, "fetch" | "lookup">,
	): Promise<string | undefined> {
		if (row.auth === "oauth") {
			try {
				return await personalConnectionToken(
					connectionStore,
					ownerId,
					serverId,
					{
						url: row.url,
						marginMs: 0,
						fetch: reach.fetch,
						lookup: reach.lookup,
					},
				);
			} catch (error) {
				console.error(
					`Refreshing the personal Connection of ${ownerId} to MCP Server "${serverId}" failed`,
					error,
				);
				return undefined;
			}
		}
		return row.credential ? decryptSecret(row.credential) : undefined;
	}

	/** Closes open approvals of a server once its configuration, account or discovered definition no longer matches. */
	async function invalidateStaleApprovals(
		ownerId: string,
		row: typeof mcpServer.$inferSelect,
		connectionAccountKey: string,
	): Promise<void> {
		const configKey = personalConfigKey(row);
		const discovery = row.discovery;
		const connected =
			discovery?.status === "connected" &&
			discovery.configKey === configKey &&
			(row.auth !== "oauth" ||
				(discovery.accountKey ?? "") === connectionAccountKey);
		const tools = new Map(
			(discovery?.status === "connected" ? discovery.tools : []).map((tool) => [
				tool.name,
				tool,
			]),
		);
		await closeOpenPersonalMcpApprovalsForServer(from, {
			ownerId,
			serverId: row.id,
			reason: row.enabled ? "not_available" : "disabled",
			reasonFor: (approval) => {
				if (!row.enabled) return "disabled";
				if (approval.target !== row.url || approval.configKey !== configKey)
					return "config_changed";
				if (approval.accountKey !== connectionAccountKey)
					return "account_changed";
				const tool = tools.get(approval.operation);
				if (
					!tool ||
					personalOperationDigest(tool) !== approval.definitionDigest
				)
					return "operation_changed";
				return "not_available";
			},
			keep: (approval) => {
				if (!row.enabled || !connected) return false;
				if (approval.target !== row.url || approval.configKey !== configKey)
					return false;
				if (approval.accountKey !== connectionAccountKey) return false;
				const tool = tools.get(approval.operation);
				return (
					!!tool && personalOperationDigest(tool) === approval.definitionDigest
				);
			},
		});
	}

	async function validateApprovalState(
		ownerId: string,
		conversationId: string,
		approvalId: string,
		policy?: PersonalMcpPolicy,
	): Promise<{ ok: true } | { ok: false; reason: string; message: string }> {
		await expirePersonalMcpApprovals(from, { conversationId });
		const row = await findPersonalMcpApproval(from, {
			id: approvalId,
			userId: ownerId,
			conversationId,
		});
		if (!row)
			return {
				ok: false,
				reason: "not_found",
				message: "This request no longer exists.",
			};
		if (row.status !== "pending")
			return {
				ok: false,
				reason: row.status === "expired" ? "expired" : "not_pending",
				message: "This request is no longer waiting for a decision.",
			};
		if (!row.approvable)
			return {
				ok: false,
				reason: "not_approvable",
				message:
					"These parameters cannot be shown fully, so this call cannot be approved.",
			};
		const normalized = normalizePersonalMcpApprovalArguments(row.arguments);
		if (
			personalMcpArgumentsDigest(normalized.arguments) !==
				row.argumentsDigest ||
			normalized.digest !== row.argumentsDigest
		)
			return {
				ok: false,
				reason: "parameters_changed",
				message: "The call's parameters changed; confirm the call again.",
			};
		if (!(await personalRunActive(row.conversationId, ownerId, row.runId)))
			return {
				ok: false,
				reason: "run_invalid",
				message: "This Run is no longer active.",
			};
		const assessed = await assessCall(
			ownerId,
			row.mcpServerId,
			row.operation,
			normalized.arguments,
			resolvedPolicy(policy),
			expectedOf(row),
		);
		if (!assessed.ok)
			return { ok: false, reason: assessed.reason, message: assessed.message };
		return { ok: true };
	}

	/** Drops selections for operations no longer in a complete connected listing. */
	async function pruneGrants(
		ownerId: string,
		serverId: string,
		discovery: PersonalMcpDiscovery,
	) {
		if (discovery.status !== "connected") return;
		const names = discovery.tools.map((tool) => tool.name);
		await from
			.delete(personalMcpGrant)
			.where(
				names.length
					? and(
							eq(personalMcpGrant.userId, ownerId),
							eq(personalMcpGrant.mcpServerId, serverId),
							notInArray(personalMcpGrant.operation, names),
						)
					: and(
							eq(personalMcpGrant.userId, ownerId),
							eq(personalMcpGrant.mcpServerId, serverId),
						),
			);
	}

	const discoveryWithIdentity = (
		discovery: PersonalMcpDiscovery,
		row: Pick<typeof mcpServer.$inferSelect, "url" | "auth" | "credential">,
		accountKey: string,
	): PersonalMcpDiscovery => ({
		...discovery,
		configKey: personalConfigKey(row),
		accountKey,
	});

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
		async list(
			ownerId: string,
			policy?: PersonalMcpPolicy,
		): Promise<PersonalMcpServerView[]> {
			const resolved = resolvedPolicy(policy);
			const [rows, grants, connections] = await Promise.all([
				from
					.select()
					.from(mcpServer)
					.where(eq(mcpServer.ownerId, ownerId))
					.orderBy(mcpServer.createdAt),
				grantsFor(ownerId),
				connectionsFor(ownerId),
			]);
			const byServer = new Map<string, PersonalMcpGrantRow[]>();
			for (const grant of grants) {
				const list = byServer.get(grant.mcpServerId) ?? [];
				list.push(grant);
				byServer.set(grant.mcpServerId, list);
			}
			return Promise.all(
				rows.map((row) =>
					viewFor(ownerId, row, resolved, {
						grants: byServer.get(row.id) ?? [],
						connection: connectionForRow(row, connections),
					}),
				),
			);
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
			const connection = await connectionFor(ownerId, stored);
			const discovery = discoveryWithIdentity(
				result.discovery,
				stored,
				connection?.accountKey ?? "",
			);
			const [updated] = await from
				.update(mcpServer)
				.set({ discovery, checkedAt: new Date() })
				.where(and(owned(ownerId, id), eq(mcpServer.auth, "oauth")))
				.returning();
			await pruneGrants(ownerId, id, discovery);
			if (updated)
				await invalidateStaleApprovals(
					ownerId,
					updated,
					connection?.accountKey ?? "",
				);
		},

		/** The platform MCP directory as ordinary Users see it; always platform-owned, never its internal URL. */
		async platform() {
			return from
				.select({
					id: mcpServer.id,
					name: mcpServer.name,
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
			const blocked = blockedProblem(probed.discovery);
			if (blocked) return { errors: { url: { code: blocked } } };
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
			const discovery = discoveryWithIdentity(
				probed.discovery,
				{ url: input.url, auth, credential },
				"",
			);
			await from.insert(mcpServer).values({
				id,
				ownerId,
				name,
				url: input.url,
				credential,
				headers: [],
				auth,
				enabled: true,
				discovery,
				checkedAt,
			});
			const current = await from.query.mcpServer.findFirst({
				where: owned(ownerId, id),
			});
			return current
				? { errors: {}, server: await viewFor(ownerId, current) }
				: { errors: { id: { code: "not_found" } } };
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
			const nextDiscovery = discovery
				? discoveryWithIdentity(
						discovery,
						{ url: nextUrl, auth, credential: nextCredential },
						"",
					)
				: null;
			// clear every old authorization and operation selection before the new configuration takes effect
			const cleared = await from.transaction(async (tx) => {
				const cleared = await clearConnections(tx, id, null);
				await clearRateLimit(tx, mcpServerKey(id));
				await tx
					.delete(personalMcpGrant)
					.where(
						and(
							eq(personalMcpGrant.userId, ownerId),
							eq(personalMcpGrant.mcpServerId, id),
						),
					);
				await tx
					.update(mcpServer)
					.set({
						name,
						url: nextUrl,
						credential: nextCredential,
						auth,
						discovery: nextDiscovery,
						checkedAt,
					})
					.where(owned(ownerId, id));
				await closeOpenPersonalMcpApprovalsForServer(tx, {
					ownerId,
					serverId: id,
					reason: "config_changed",
				});
				return cleared;
			});
			const revoked = await revokeCleared(cleared, reach);
			const current = await from.query.mcpServer.findFirst({
				where: owned(ownerId, id),
			});
			if (!current) return { errors: { id: { code: "not_found" } } };
			return {
				errors: revoked ? {} : { server: { code: "revoke_failed" } },
				server: await viewFor(ownerId, current),
			};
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
						const connection = await connectionFor(ownerId, stored);
						const discovery = discoveryWithIdentity(
							result.discovery,
							stored,
							connection?.accountKey ?? "",
						);
						const [updated] = await from
							.update(mcpServer)
							.set({ discovery, checkedAt })
							.where(and(owned(ownerId, id), eq(mcpServer.auth, "oauth")))
							.returning();
						if (updated) {
							await pruneGrants(ownerId, id, discovery);
							await invalidateStaleApprovals(
								ownerId,
								updated,
								connection?.accountKey ?? "",
							);
							return { errors: {}, server: await viewFor(ownerId, updated) };
						}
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
				const discovery = discoveryWithIdentity(
					probedOAuth.discovery,
					{ ...stored, auth: nextAuth },
					"",
				);
				const cleared = await from.transaction(async (tx) => {
					const cleared =
						nextAuth !== stored.auth
							? await clearConnections(tx, id, null)
							: [];
					await tx
						.update(mcpServer)
						.set({
							discovery,
							checkedAt,
							auth: nextAuth,
						})
						.where(owned(ownerId, id));
					return cleared;
				});
				const revoked = await revokeCleared(cleared, reach);
				const current = await from.query.mcpServer.findFirst({
					where: owned(ownerId, id),
				});
				if (current) {
					const nowConnected =
						current.auth === "oauth"
							? await connectionFor(ownerId, current)
							: undefined;
					await invalidateStaleApprovals(
						ownerId,
						current,
						nowConnected?.accountKey ?? "",
					);
				}
				if (!current) return { errors: { id: { code: "not_found" } } };
				return {
					errors: revoked ? {} : { server: { code: "revoke_failed" } },
					server: await viewFor(ownerId, current),
				};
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
			const nextAuth: "shared" | "oauth" =
				probed.discovery.status === "oauth_required" ? "oauth" : "shared";
			const discovery = discoveryWithIdentity(
				probed.discovery,
				{ ...stored, auth: nextAuth },
				"",
			);
			const [updated] = await from
				.update(mcpServer)
				.set({
					discovery,
					checkedAt,
					auth: nextAuth,
				})
				.where(and(owned(ownerId, id), eq(mcpServer.enabled, true)))
				.returning();
			if (updated) {
				await pruneGrants(ownerId, id, discovery);
				const nowConnected =
					updated.auth === "oauth"
						? await connectionFor(ownerId, updated)
						: undefined;
				await invalidateStaleApprovals(
					ownerId,
					updated,
					nowConnected?.accountKey ?? "",
				);
				return { errors: {}, server: await viewFor(ownerId, updated) };
			}
			const current = await from.query.mcpServer.findFirst({
				where: owned(ownerId, id),
			});
			return current
				? { errors: {}, server: await viewFor(ownerId, current) }
				: { errors: { id: { code: "not_found" } } };
		},

		/** The owner's personal MCP Servers as the conversation preview shows them; reads local state only. */
		async preview(
			ownerId: string,
			policy?: PersonalMcpPolicy,
		): Promise<PersonalMcpPreviewServer[]> {
			const resolved = resolvedPolicy(policy);
			const [rows, grants, connections] = await Promise.all([
				from
					.select()
					.from(mcpServer)
					.where(eq(mcpServer.ownerId, ownerId))
					.orderBy(mcpServer.createdAt),
				grantsFor(ownerId),
				connectionsFor(ownerId),
			]);
			const byServer = new Map<string, PersonalMcpGrantRow[]>();
			for (const grant of grants) {
				const list = byServer.get(grant.mcpServerId) ?? [];
				list.push(grant);
				byServer.set(grant.mcpServerId, list);
			}
			return rows.map((row) => {
				const connection = connectionForRow(row, connections);
				const evaluated = evaluatePersonalMcp(
					row,
					resolved,
					byServer.get(row.id) ?? [],
					connection,
				);
				return {
					id: row.id,
					name: row.name,
					url: row.url,
					enabled: row.enabled,
					state: evaluated.state,
					...(evaluated.reason !== undefined && {
						reason: evaluated.reason,
					}),
					operations: evaluated.operations,
					checkedAt: row.checkedAt?.toISOString() ?? null,
				};
			});
		},

		/**
		 * Replaces the owner's selected operation names for a server. New and changed definitions are recorded with
		 * their current digest, account and configuration identity; unselected ones are removed.
		 */
		async selectOperations(
			ownerId: string,
			id: string,
			operations: readonly string[],
			policy?: PersonalMcpPolicy,
		): Promise<{
			errors: PersonalMcpSaveErrors;
			server?: PersonalMcpServerView;
		}> {
			const resolved = resolvedPolicy(policy);
			const stored = await from.query.mcpServer.findFirst({
				where: owned(ownerId, id),
			});
			if (!stored) return { errors: { id: { code: "not_found" } } };
			if (!stored.enabled)
				return { errors: { id: { code: "server_disabled" } } };
			const connection = await connectionFor(ownerId, stored);
			if (
				stored.auth === "oauth" &&
				(!connection || connection.status !== "connected")
			)
				return { errors: { operations: { code: "not_connected" } } };
			const configKey = personalConfigKey(stored);
			const accountKey =
				stored.auth === "oauth" ? (connection?.accountKey ?? "") : "";
			const discovery = stored.discovery;
			if (
				!discovery ||
				discovery.status !== "connected" ||
				discovery.configKey !== configKey ||
				(stored.auth === "oauth" && discovery.accountKey !== accountKey)
			)
				return {
					errors: {
						operations: {
							code:
								stored.auth === "oauth"
									? "not_connected"
									: "operations_invalid",
						},
					},
				};
			const requested = [...new Set(operations)];
			const byName = new Map(discovery.tools.map((tool) => [tool.name, tool]));
			for (const name of requested)
				if (!byName.has(name))
					return { errors: { operations: { code: "operations_invalid" } } };
			const existing = await grantsFor(ownerId, id);
			const existingByName = new Map(
				existing.map((grant) => [grant.operation, grant]),
			);
			await from.transaction(async (tx) => {
				const where = and(
					eq(personalMcpGrant.userId, ownerId),
					eq(personalMcpGrant.mcpServerId, id),
				);
				if (requested.length)
					await tx
						.delete(personalMcpGrant)
						.where(
							and(where, notInArray(personalMcpGrant.operation, requested)),
						);
				else await tx.delete(personalMcpGrant).where(where);
				const now = new Date();
				for (const name of requested) {
					const tool = byName.get(name);
					if (!tool) continue;
					const digest = personalOperationDigest(tool);
					const previous = existingByName.get(name);
					if (
						previous &&
						previous.definitionDigest === digest &&
						previous.configKey === configKey &&
						previous.accountKey === accountKey
					)
						continue;
					await tx
						.insert(personalMcpGrant)
						.values({
							userId: ownerId,
							mcpServerId: id,
							operation: name,
							definitionDigest: digest,
							configKey,
							accountKey,
							selectedAt: now,
							updatedAt: now,
						})
						.onConflictDoUpdate({
							target: [
								personalMcpGrant.userId,
								personalMcpGrant.mcpServerId,
								personalMcpGrant.operation,
							],
							set: {
								definitionDigest: digest,
								configKey,
								accountKey,
								selectedAt: now,
								updatedAt: now,
							},
						});
				}
				const requestedSet = new Set(requested);
				await closeOpenPersonalMcpApprovalsForServer(tx, {
					ownerId,
					serverId: id,
					reason: "not_selected",
					reasonFor: (approval) => {
						if (!requestedSet.has(approval.operation)) return "not_selected";
						if (approval.configKey !== configKey) return "config_changed";
						if (approval.accountKey !== accountKey) return "account_changed";
						return "operation_changed";
					},
					keep: (approval) => {
						if (!requestedSet.has(approval.operation)) return false;
						if (
							approval.configKey !== configKey ||
							approval.accountKey !== accountKey
						)
							return false;
						const tool = byName.get(approval.operation);
						return (
							!!tool &&
							personalOperationDigest(tool) === approval.definitionDigest
						);
					},
				});
			});
			const current = await from.query.mcpServer.findFirst({
				where: owned(ownerId, id),
			});
			return current
				? {
						errors: {},
						server: await viewFor(ownerId, current, resolved),
					}
				: { errors: { id: { code: "not_found" } } };
		},

		/** Rechecks a pending one-time approval against the current owner, policy, service version, account and Run. */
		async validateApproval(
			ownerId: string,
			conversationId: string,
			approvalId: string,
			policy?: PersonalMcpPolicy,
		) {
			return validateApprovalState(ownerId, conversationId, approvalId, policy);
		},

		/**
		 * The admitted Personal MCP operations of an allowed personal Run and the rechecking caller they bind to:
		 * operations the trusted policy permits automatically run directly, while every other selected operation waits for
		 * one explicit confirmation of that exact call. Every call rechecks the owner, server state, discovery, selection,
		 * identity, policy and arguments before reading a credential or sending.
		 */
		async run(
			ownerId: string,
			reach: Pick<OrqestraReach, "fetch" | "lookup"> & {
				timeoutMs?: number;
				approvalTimeoutMs?: number;
				approvalPollMs?: number;
			},
			policy?: PersonalMcpPolicy,
			scope?: {
				conversationId: string;
				runId: string;
				announce?: () => Promise<unknown>;
			},
		): Promise<PersonalMcpRun | undefined> {
			const resolved = resolvedPolicy(policy);
			const [rows, grants, connections] = await Promise.all([
				from.select().from(mcpServer).where(eq(mcpServer.ownerId, ownerId)),
				grantsFor(ownerId),
				connectionsFor(ownerId),
			]);
			const byServer = new Map<string, PersonalMcpGrantRow[]>();
			for (const grant of grants) {
				const list = byServer.get(grant.mcpServerId) ?? [];
				list.push(grant);
				byServer.set(grant.mcpServerId, list);
			}
			const descriptors: PersonalMcpOperation[] = [];
			const known = new Map<string, { serverName: string; url: string }>();
			for (const row of rows) {
				const connection = connectionForRow(row, connections);
				const evaluated = evaluatePersonalMcp(
					row,
					resolved,
					byServer.get(row.id) ?? [],
					connection,
				);
				if (evaluated.state !== "available") continue;
				const toolsByName = new Map(
					(row.discovery?.tools ?? []).map((tool) => [tool.name, tool]),
				);
				for (const view of evaluated.operations) {
					if (
						view.state !== "automatic" &&
						view.state !== "pending_confirmation"
					)
						continue;
					const tool = toolsByName.get(view.name);
					if (!tool) continue;
					descriptors.push({
						serverId: row.id,
						serverName: row.name,
						url: row.url,
						operation: tool.name,
						title: tool.title ?? tool.name,
						description: tool.description ?? "",
						inputSchema: tool.inputSchema ?? { type: "object" },
					});
					known.set(`${row.id}\0${tool.name}`, {
						serverName: row.name,
						url: row.url,
					});
				}
			}
			if (!descriptors.length) return undefined;
			// calls whose result was unknown are never resent in this Run, even with identical arguments
			const unknownCalls = new Set<string>();
			const activity = (
				serverId: string,
				serverName: string,
				target: string,
				operation: string,
				status: PersonalMcpActivity["status"],
				extra?: { summary?: string; reason?: string },
			) => ({
				serverId,
				serverName,
				operation,
				target,
				status,
				...(extra?.summary !== undefined && { summary: extra.summary }),
				...(extra?.reason !== undefined && { reason: extra.reason }),
			});
			const refuse = (
				serverId: string,
				operation: string,
				status: PersonalMcpActivity["status"],
				reason: string,
				message: string,
			) => {
				const meta = known.get(`${serverId}\0${operation}`);
				return {
					content: [{ type: "text" as const, text: message }],
					details: {
						personalMcp: activity(
							serverId,
							meta?.serverName ?? serverId,
							meta?.url ?? "",
							operation,
							status,
							{ reason },
						),
					},
					isError: true,
				};
			};
			const announce = async () => {
				try {
					await scope?.announce?.();
				} catch {
					// announcing is a refresh hint; the saved row still stands
				}
			};
			return {
				operations: descriptors,
				async call({ serverId, operation, args, toolCallId, signal }) {
					const meta = known.get(`${serverId}\0${operation}`);
					if (!meta)
						return refuse(
							serverId,
							operation,
							"rejected",
							"not_admitted",
							"This operation is not available in this Run.",
						);
					const callKey = `${serverId}\0${operation}\0${canonicalJson(args ?? {})}`;
					if (unknownCalls.has(callKey))
						return refuse(
							serverId,
							operation,
							"rejected",
							"result_unknown",
							"The earlier call's result is unknown; it is not sent again. Check the service's state first.",
						);
					const assessed = await assessCall(
						ownerId,
						serverId,
						operation,
						args ?? {},
						resolved,
					);
					if (!assessed.ok)
						return refuse(
							serverId,
							operation,
							"rejected",
							assessed.reason,
							assessed.message,
						);
					if (assessed.access.decision === "forbidden")
						return refuse(
							serverId,
							operation,
							"rejected",
							assessed.access.reason,
							"This operation is not permitted by policy.",
						);
					if (assessed.access.decision === "automatic") {
						const credential = await credentialFor(
							assessed.row,
							ownerId,
							serverId,
							reach,
						);
						if (!credential)
							return refuse(
								serverId,
								operation,
								"rejected",
								"credential_unavailable",
								"This service has no usable credential.",
							);
						const outcome = await callPersonalMcpOperation({
							url: assessed.row.url,
							credential,
							operation,
							args: args ?? {},
							signal,
							timeoutMs: reach.timeoutMs,
							fetch: reach.fetch,
							lookup: reach.lookup,
						});
						if (outcome.status === "error" && outcome.auth)
							await refreshAfterRefusedToken(
								assessed.row,
								ownerId,
								serverId,
								credential,
								reach,
							);
						if (outcome.status === "ok") {
							const isError = outcome.result.isError === true;
							return {
								content: outcome.result.content,
								details: {
									personalMcp: activity(
										serverId,
										assessed.row.name,
										assessed.row.url,
										operation,
										isError ? "error" : "ok",
										{ summary: personalResultSummary(outcome.result.content) },
									),
								},
								isError,
							};
						}
						if (outcome.status === "unknown") {
							unknownCalls.add(callKey);
							return refuse(
								serverId,
								operation,
								"unknown",
								"result_unknown",
								outcome.message,
							);
						}
						return refuse(
							serverId,
							operation,
							"error",
							outcome.reason ?? "failed",
							outcome.message,
						);
					}
					// Everything else the trusted policy does not allow automatically waits for one explicit confirmation.
					if (!scope?.conversationId || !scope.runId || !toolCallId)
						return refuse(
							serverId,
							operation,
							"rejected",
							"not_admitted",
							"This operation needs confirmation before it can run.",
						);
					if (
						!(await personalRunActive(
							scope.conversationId,
							ownerId,
							scope.runId,
						))
					)
						return refuse(
							serverId,
							operation,
							"rejected",
							"run_invalid",
							"This Run is no longer active.",
						);
					const expiresAt = new Date(
						Date.now() +
							(reach.approvalTimeoutMs ?? PERSONAL_MCP_APPROVAL_TTL_MS),
					);
					const created = await createPersonalMcpApproval(from, {
						userId: ownerId,
						conversationId: scope.conversationId,
						runId: scope.runId,
						toolCallId,
						mcpServerId: serverId,
						serverName: assessed.row.name,
						target: assessed.row.url,
						operation,
						operationTitle: assessed.tool.title ?? operation,
						definitionDigest: personalOperationDigest(assessed.tool),
						configKey: assessed.configKey,
						accountKey: assessed.accountKey,
						arguments: args ?? {},
						expiresAt,
					});
					if ("conflict" in created)
						return refuse(
							serverId,
							operation,
							"rejected",
							"parameters_changed",
							"The same call already requested different parameters; confirm the call again.",
						);
					if (created.created) await announce();
					const approvalId = created.row.id;
					const pollMs = reach.approvalPollMs ?? PERSONAL_MCP_APPROVAL_POLL_MS;
					let approved: PersonalMcpApprovalRow | undefined;
					for (;;) {
						if (signal?.aborted) {
							const closed = await closePersonalMcpApproval(from, {
								id: approvalId,
								reason: "stopped",
							});
							if (closed) await announce();
							return refuse(
								serverId,
								operation,
								"rejected",
								"stopped",
								"The request was stopped and was not sent.",
							);
						}
						const current = await findPersonalMcpApproval(from, {
							id: approvalId,
						});
						if (!current)
							return refuse(
								serverId,
								operation,
								"rejected",
								"not_found",
								"This request is no longer available.",
							);
						if (current.status === "pending") {
							if (current.expiresAt.getTime() <= Date.now()) {
								const closed = await closePersonalMcpApproval(from, {
									id: approvalId,
									reason: "expired",
									status: "expired",
								});
								if (closed) {
									await announce();
									return refuse(
										serverId,
										operation,
										"rejected",
										"expired",
										"The confirmation request expired before it was answered.",
									);
								}
								continue;
							}
							await new Promise((resolve) => setTimeout(resolve, pollMs));
							continue;
						}
						if (current.status === "approved") {
							approved = current;
							break;
						}
						if (current.status === "denied") {
							await announce();
							return refuse(
								serverId,
								operation,
								"rejected",
								"denied",
								"The user denied this operation.",
							);
						}
						if (current.status === "expired") {
							await announce();
							return refuse(
								serverId,
								operation,
								"rejected",
								"expired",
								"The confirmation request expired before it was answered.",
							);
						}
						if (current.status === "unknown") {
							await announce();
							return refuse(
								serverId,
								operation,
								"unknown",
								current.closeReason ?? "result_unknown",
								current.resultSummary ??
									"The result of this call is unknown; check the service's state before trying again.",
							);
						}
						if (current.status === "dispatching")
							return refuse(
								serverId,
								operation,
								"rejected",
								"not_pending",
								"This request is already being handled.",
							);
						const reason =
							current.closeReason ??
							(current.status === "done" ? "not_pending" : current.status);
						await announce();
						return refuse(
							serverId,
							operation,
							"rejected",
							reason,
							`This operation was not sent (${reason}).`,
						);
					}
					const approvedArgs = normalizePersonalMcpApprovalArguments(
						approved.arguments,
					);
					if (
						approvedArgs.digest !== approved.argumentsDigest ||
						personalMcpArgumentsDigest(approvedArgs.arguments) !==
							approved.argumentsDigest
					) {
						const closed = await closePersonalMcpApproval(from, {
							id: approvalId,
							reason: "parameters_changed",
						});
						if (closed) await announce();
						return refuse(
							serverId,
							operation,
							"rejected",
							"parameters_changed",
							"The call's parameters changed; confirm the call again.",
						);
					}
					if (signal?.aborted) {
						const closed = await closePersonalMcpApproval(from, {
							id: approvalId,
							reason: "stopped",
						});
						if (closed) await announce();
						return refuse(
							serverId,
							operation,
							"rejected",
							"stopped",
							"The request was stopped and was not sent.",
						);
					}
					if (
						!(await personalRunActive(
							scope.conversationId,
							ownerId,
							scope.runId,
						))
					) {
						const closed = await closePersonalMcpApproval(from, {
							id: approvalId,
							reason: "run_invalid",
						});
						if (closed) await announce();
						return refuse(
							serverId,
							operation,
							"rejected",
							"run_invalid",
							"This Run is no longer active.",
						);
					}
					const recheck = await assessCall(
						ownerId,
						serverId,
						operation,
						approvedArgs.arguments,
						resolvedPolicy(policy),
						expectedOf(approved),
					);
					if (!recheck.ok) {
						const closed = await closePersonalMcpApproval(from, {
							id: approvalId,
							reason: recheck.reason,
						});
						if (closed) await announce();
						return refuse(
							serverId,
							operation,
							"rejected",
							recheck.reason,
							recheck.message,
						);
					}
					const dispatching = await startPersonalMcpApprovalDispatch(
						from,
						approvalId,
					);
					if (!dispatching) {
						const current = await findPersonalMcpApproval(from, {
							id: approvalId,
						});
						const reason = current?.closeReason ?? "not_pending";
						return refuse(
							serverId,
							operation,
							"rejected",
							reason,
							"This request was already used or closed.",
						);
					}
					if (
						signal?.aborted ||
						!(await personalRunActive(
							scope.conversationId,
							ownerId,
							scope.runId,
						))
					) {
						const stopped = signal?.aborted === true;
						await finishPersonalMcpApproval(from, {
							id: approvalId,
							status: "cancelled",
							closeReason: stopped ? "stopped" : "run_invalid",
						});
						await announce();
						return refuse(
							serverId,
							operation,
							"rejected",
							stopped ? "stopped" : "run_invalid",
							stopped
								? "The request was stopped and was not sent."
								: "This Run is no longer active.",
						);
					}
					const credential = await credentialFor(
						recheck.row,
						ownerId,
						serverId,
						reach,
					);
					if (!credential) {
						await finishPersonalMcpApproval(from, {
							id: approvalId,
							status: "failed",
							resultOk: false,
							closeReason: "credential_unavailable",
						});
						await announce();
						return refuse(
							serverId,
							operation,
							"rejected",
							"credential_unavailable",
							"This service has no usable credential.",
						);
					}
					if (signal?.aborted) {
						await finishPersonalMcpApproval(from, {
							id: approvalId,
							status: "cancelled",
							closeReason: "stopped",
						});
						await announce();
						return refuse(
							serverId,
							operation,
							"rejected",
							"stopped",
							"The request was stopped and was not sent.",
						);
					}
					const outcome = await callPersonalMcpOperation({
						url: recheck.row.url,
						credential,
						operation,
						args: approvedArgs.arguments,
						signal,
						timeoutMs: reach.timeoutMs,
						fetch: reach.fetch,
						lookup: reach.lookup,
					});
					if (outcome.status === "error" && outcome.auth)
						await refreshAfterRefusedToken(
							recheck.row,
							ownerId,
							serverId,
							credential,
							reach,
						);
					if (outcome.status === "ok") {
						const isError = outcome.result.isError === true;
						const summary = personalResultSummary(outcome.result.content);
						await finishPersonalMcpApproval(from, {
							id: approvalId,
							status: "done",
							resultOk: !isError,
							resultSummary: summary,
						});
						await announce();
						return {
							content: outcome.result.content,
							details: {
								personalMcp: activity(
									serverId,
									recheck.row.name,
									recheck.row.url,
									operation,
									isError ? "error" : "ok",
									{ summary },
								),
							},
							isError,
						};
					}
					if (outcome.status === "unknown") {
						unknownCalls.add(callKey);
						await finishPersonalMcpApproval(from, {
							id: approvalId,
							status: "unknown",
							resultSummary: outcome.message,
							closeReason: "result_unknown",
						});
						await announce();
						return refuse(
							serverId,
							operation,
							"unknown",
							"result_unknown",
							outcome.message,
						);
					}
					if (outcome.reason === "stopped") {
						unknownCalls.add(callKey);
						const message =
							"The operation was stopped after it may have been sent; its result is unknown. Check the service's state first.";
						await finishPersonalMcpApproval(from, {
							id: approvalId,
							status: "unknown",
							resultSummary: message,
							closeReason: "result_unknown",
						});
						await announce();
						return refuse(
							serverId,
							operation,
							"unknown",
							"result_unknown",
							message,
						);
					}
					await finishPersonalMcpApproval(from, {
						id: approvalId,
						status: "failed",
						resultOk: false,
						resultSummary: outcome.message,
						closeReason: outcome.reason ?? "failed",
					});
					await announce();
					return refuse(
						serverId,
						operation,
						"error",
						outcome.reason ?? "failed",
						outcome.message,
					);
				},
			};
		},

		/** `false` when no such server belongs to this owner. */
		async setEnabled(ownerId: string, id: string, enabled: boolean) {
			return from.transaction(async (tx) => {
				const updated = await tx
					.update(mcpServer)
					.set({ enabled })
					.where(owned(ownerId, id))
					.returning({ id: mcpServer.id });
				if (updated.length && !enabled)
					await closeOpenPersonalMcpApprovalsForServer(tx, {
						ownerId,
						serverId: id,
						reason: "disabled",
					});
				return updated.length > 0;
			});
		},

		/** `removed` false when no such server belongs to this owner; `revoked` false when the authorization server refused. */
		async remove(ownerId: string, id: string, reach: PersonalMcpReach = {}) {
			const cleared = await from.transaction(async (tx) => {
				const server = await tx.query.mcpServer.findFirst({
					where: owned(ownerId, id),
				});
				if (!server) return undefined;
				await closeOpenPersonalMcpApprovalsForServer(tx, {
					ownerId,
					serverId: id,
					reason: "not_found",
				});
				const cleared = await clearConnections(tx, id, null);
				await tx.delete(mcpServer).where(owned(ownerId, id));
				await clearRateLimit(tx, mcpServerKey(id));
				return cleared;
			});
			if (!cleared) return { removed: false, revoked: true };
			const revoked = await revokeCleared(cleared, reach);
			return { removed: true, revoked };
		},
	};
}

export type PersonalMcpServers = ReturnType<typeof createPersonalMcpServers>;
