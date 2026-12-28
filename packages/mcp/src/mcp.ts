import { createHash } from "node:crypto";
import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";
import { unsafe } from "@earendil-works/pi-schema";
import {
	type AuthProvider,
	type CallToolResult,
	Client,
	isInputRequiredResult,
	type JSONRPCMessage,
	ProtocolError,
	SdkError,
	SdkErrorCode,
	SdkHttpError,
	StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import {
	createTaskSessionFromClient,
	DispatchError,
	type JsonRpcResponse,
	JsonRpcResponseError,
	type RawClientDispatch,
	type SerializedTaskReference,
	type TaskEnabledSession,
} from "@modelcontextprotocol/ext-tasks/client";
import { cut } from "@orqestra/db/cut";
import type {
	PersonalMcpDiscovery,
	PersonalMcpTool as StoredPersonalMcpTool,
} from "@orqestra/db/schema";
import { ProviderError } from "@orqestra/integrations/governor";
import type { Fetch, McpServer } from "./index.ts";
import { discoverAuthorization, type OAuthDiscoveryStep } from "./oauth.ts";
import {
	type AddressResolver,
	boundedFetch,
	controlledFetch,
	McpOutboundError,
} from "./transport.ts";

/**
 * Who Orqestra is to an MCP Server: the request headers its Admin set, and for a per-User OAuth one the User's token, in
 * `tokenHeader` when it names one.
 */
export type McpIdentity = {
	headers: Record<string, string>;
	authProvider?: AuthProvider;
	tokenHeader?: string;
};

/** An MCP Server's Tool, saying which server it is from and whether calling it again is safe. */
export type McpTool = AgentTool & {
	mcpServerId: string;
	idempotent: boolean;
};

/** What a Personal MCP operation sends to the model and the activity record, never its credential or annotations. */
export type PersonalMcpActivity = {
	serverId: string;
	serverName: string;
	operation: string;
	target: string;
	status: "ok" | "error" | "rejected" | "unknown";
	/** A redacted, bounded summary of the result. */
	summary?: string;
	/** Stable refusal or failure reason, never a credential. */
	reason?: string;
};

/** One admitted operation of a Personal MCP Server in a Run. */
export type PersonalMcpOperation = {
	serverId: string;
	serverName: string;
	url: string;
	/** The raw operation name on the MCP Server. */
	operation: string;
	title: string;
	description: string;
	inputSchema: unknown;
};

/** The Personal MCP operations a Run may call, rechecking authorization before every call. */
export type PersonalMcpRun = {
	operations: PersonalMcpOperation[];
	call(request: {
		serverId: string;
		operation: string;
		args: Record<string, unknown>;
		/** The Model's Tool call id, binding a one-time approval to this exact call. */
		toolCallId?: string;
		signal?: AbortSignal;
	}): Promise<AgentToolResult<{ personalMcp: PersonalMcpActivity }>>;
};

/** A Personal MCP operation registered for the model; never treated as platform MCP or background-retryable. */
export type PersonalMcpAgentTool = AgentTool & {
	mcpServerId: string;
	idempotent: false;
	personalMcp: true;
};

/** A negotiated connection to one MCP Server: the client, and its Tasks extension session. */
export type McpConnection = {
	client: Client;
	session: TaskEnabledSession;
	close: () => Promise<void>;
};

const clientInfo = { name: "orqestra", version: "1.0.0" };

/** A Tool call its MCP Server put in the background, as the Toolbox hands it over: the task's reference, to poll it by. */
export type BackgroundCallStart = {
	toolCallId: string;
	/** The MCP Server's id. */
	serverId: string;
	/** The Tool's name on its MCP Server. */
	toolName: string;
	reference: SerializedTaskReference;
};
/** Starts tracking a Background Call; returns the Tool result the Agent gets for it. */
export type StartBackgroundCall = (
	call: BackgroundCallStart,
) => Promise<AgentToolResult<unknown>>;

export const INPUT_REQUIRED =
	"This service asked for more input, which Orqestra does not support.";

/** A Tool's result as the Agent gets it: its content converted and cut, MCP's `isError` as a Tool error. */
function toolResult(result: CallToolResult) {
	return {
		content: toLlmContent(result).map((c) =>
			c.type === "text" ? { ...c, text: cut(c.text) } : c,
		),
		details: undefined,
		// MCP reports a Tool's failure in its result, not as a protocol error
		isError: result.isError === true,
	};
}

/**
 * Calls a Tool declaring the Tasks extension: an immediate result comes back as the Agent gets it; a task is handed off
 * to `handoff`, its local ownership released so closing the connection does not cancel it, and what that returns comes back.
 */
async function callWithTasks(
	{ session }: McpConnection,
	name: string,
	args: Record<string, unknown>,
	{
		signal,
		timeoutMs,
		handoff,
	}: {
		signal?: AbortSignal;
		timeoutMs: number;
		handoff: (
			reference: SerializedTaskReference,
		) => Promise<AgentToolResult<unknown>>;
	},
): Promise<AgentToolResult<unknown>> {
	const execution = await session
		.callTool<CallToolResult>(name, args as never, {
			signal,
			requestTimeoutMs: timeoutMs,
		})
		.catch((error) => {
			// the session allows no input rounds (see connectMcpServer), and says so only in its message
			throw error instanceof Error &&
				/input-required rounds/.test(error.message)
				? new Error(INPUT_REQUIRED)
				: error;
		});
	if (execution.kind === "task") {
		let reference: SerializedTaskReference | undefined;
		await execution.handoff((r) => {
			reference = r;
		});
		// settled before the connection closes, which would otherwise cancel it
		await execution.result().catch(() => {});
		const ref = reference as SerializedTaskReference;
		try {
			return await handoff(ref);
		} catch (error) {
			// refused (the budget is spent): nothing tracks the task, so it must not run on
			await session
				.task(ref.taskId)
				.cancel()
				.catch((e) =>
					console.error(`could not cancel MCP task ${ref.taskId}`, e),
				);
			throw error;
		}
	}
	const outcome = await execution.result();
	if (outcome.status === "completed") return toolResult(outcome.result);
	throw outcome.status === "failed"
		? outcome.error
		: new Error("The Tool call was cancelled");
}

/** Bounds for what a personal MCP Server may make Orqestra do in one check. */
export const PERSONAL_MCP_PROBE = {
	timeoutMs: 15_000,
	maxPages: 20,
	maxTools: 200,
	maxResultBytes: 512 * 1024,
	maxResponseBytes: 2 * 1024 * 1024,
} as const;

export type PersonalMcpProbeOptions = {
	fetch?: Fetch;
	lookup?: AddressResolver;
	timeoutMs?: number;
	maxPages?: number;
	maxTools?: number;
	maxResultBytes?: number;
	maxResponseBytes?: number;
};

/**
 * Lists every Tool of a personal MCP Server, one page at a time, and returns them only when the listing is complete:
 * a repeated cursor, a page cap, a tool cap or a size cap fails instead of passing off a partial list as all of them.
 * Only `tools/list` is ever called; no Tool is executed.
 */
async function listAllPersonalTools(
	connection: McpConnection,
	{
		signal,
		timeoutMs,
		maxPages,
		maxTools,
		maxResultBytes,
	}: {
		signal: AbortSignal;
		timeoutMs: number;
		maxPages: number;
		maxTools: number;
		maxResultBytes: number;
	},
): Promise<StoredPersonalMcpTool[]> {
	if (!connection.client.getServerCapabilities()?.tools) return [];
	const tools: StoredPersonalMcpTool[] = [];
	const seen = new Set<string>();
	let cursor: string | undefined;
	let bytes = 0;
	for (let page = 0; ; page++) {
		if (page >= maxPages) throw new Error("The server listed too many pages.");
		const result = await connection.client.request(
			{
				method: "tools/list",
				params: cursor === undefined ? {} : { cursor },
			},
			{ signal, timeout: timeoutMs },
		);
		for (const tool of result.tools) {
			const entry: StoredPersonalMcpTool = {
				name: tool.name,
				...(tool.title !== undefined && { title: tool.title }),
				...(tool.description !== undefined && {
					description: tool.description,
				}),
				...(tool.inputSchema !== undefined && {
					inputSchema: tool.inputSchema,
				}),
			};
			if (tools.length + 1 > maxTools)
				throw new Error("The server listed too many Tools.");
			bytes += Buffer.byteLength(JSON.stringify(entry));
			if (bytes > maxResultBytes)
				throw new Error("The server listed too many Tools.");
			tools.push(entry);
		}
		const next = result.nextCursor;
		if (next === undefined || next === null || next === "") break;
		if (next === cursor || seen.has(next))
			throw new Error("The server repeated a cursor before finishing.");
		seen.add(next);
		cursor = next;
	}
	return tools;
}

/**
 * Checks what a personal MCP Server offers over the controlled outbound path. Without a key it first finds whether
 * the server asks for OAuth or for a personal key; with a key it sends only that key. It only discovers Tools and never
 * calls one. Never throws; a credential never appears in the result.
 */
export async function probePersonalMcpServer(
	{ url, key }: { url: string; key?: string },
	options: PersonalMcpProbeOptions = {},
): Promise<PersonalMcpDiscovery> {
	const timeoutMs = options.timeoutMs ?? PERSONAL_MCP_PROBE.timeoutMs;
	const maxPages = options.maxPages ?? PERSONAL_MCP_PROBE.maxPages;
	const maxTools = options.maxTools ?? PERSONAL_MCP_PROBE.maxTools;
	const maxResultBytes =
		options.maxResultBytes ?? PERSONAL_MCP_PROBE.maxResultBytes;
	const maxResponseBytes =
		options.maxResponseBytes ?? PERSONAL_MCP_PROBE.maxResponseBytes;
	const clean = (text: string) =>
		key ? text.split(key).join("[redacted]") : text;
	let origin: string | undefined;
	try {
		origin = new URL(url).origin;
	} catch {
		return { status: "offline", tools: [], detail: "The URL is not valid." };
	}
	const signal = AbortSignal.timeout(timeoutMs);
	const transport = boundedFetch(
		controlledFetch({
			fetch: options.fetch,
			lookup: options.lookup,
			credentialOrigin: key ? origin : undefined,
			maxResponseBytes,
		}),
		signal,
	);
	let connection: McpConnection | undefined;
	try {
		connection = await connectMcpServer(
			url,
			{ headers: key ? { Authorization: `Bearer ${key}` } : {} },
			{ signal, timeoutMs, fetch: transport },
		);
		const tools = await listAllPersonalTools(connection, {
			signal,
			timeoutMs,
			maxPages,
			maxTools,
			maxResultBytes,
		});
		return { status: "connected", tools };
	} catch (error) {
		const reason = failureReason(error);
		if (reason === "auth") {
			if (key)
				return {
					status: "auth_failed",
					tools: [],
					detail: "The server refused this key.",
				};
			let step: OAuthDiscoveryStep | undefined;
			try {
				await discoverAuthorization(
					{ url, headers: {} },
					transport,
					(s) => {
						step = s;
					},
					signal,
				);
				return {
					status: "oauth_required",
					tools: [],
					detail: "This server requires OAuth.",
				};
			} catch (discoveryError) {
				const outbound = [...causes(discoveryError)].find(
					(e): e is McpOutboundError => e instanceof McpOutboundError,
				);
				if (outbound)
					return {
						status: "offline",
						tools: [],
						detail: clean(`${outbound.reason}: ${outbound.message}`),
					};
				const discoveryReason = failureReason(discoveryError);
				if (
					signal.aborted ||
					discoveryReason === "timeout" ||
					discoveryReason === "unreachable"
				)
					return {
						status: "offline",
						tools: [],
						detail: clean(
							signal.aborted
								? "The server did not answer in time."
								: discoveryError instanceof Error
									? discoveryError.message
									: String(discoveryError),
						),
					};
				if (step && step !== "resource_metadata")
					return {
						status: "oauth_required",
						tools: [],
						detail: "This server requires OAuth.",
					};
				if (!step) {
					const why = discoveryError as Error;
					return {
						status: "offline",
						tools: [],
						detail: clean(why.message),
					};
				}
				return {
					status: "needs_key",
					tools: [],
					detail: "This server requires a personal key.",
				};
			}
		}
		const outbound = [...causes(error)].find(
			(e): e is McpOutboundError => e instanceof McpOutboundError,
		);
		const detail = outbound
			? `${outbound.reason}: ${outbound.message}`
			: error instanceof Error
				? error.message
				: String(error);
		return { status: "offline", tools: [], detail: clean(detail) };
	} finally {
		await connection?.close().catch(() => {});
	}
}

/**
 * The Tools of the MCP Servers `ids`, connected in parallel; a server that cannot be connected to or listed is skipped (logged).
 * Every connection is pushed to `connections`, for the caller to close.
 */
export async function mcpTools(
	servers: Record<string, McpServer>,
	ids: string[],
	connections: McpConnection[],
	{
		signal,
		timeoutMs,
		fetch,
		backgroundCall,
		auth = {},
	}: {
		signal: AbortSignal;
		timeoutMs: number;
		fetch?: Fetch;
		/** The Run's User's token for each per-User OAuth server among `ids`. */
		auth?: Record<string, AuthProvider>;
		/** Without it, no Tool call declares the Tasks extension. */
		backgroundCall?: StartBackgroundCall;
	},
): Promise<McpTool[]> {
	const connected = await Promise.all(
		ids.map(async (id) => {
			try {
				const server = servers[id];
				const connection = await connectMcpServer(
					server.url,
					{
						headers: server.headers,
						authProvider: auth[id],
						tokenHeader: server.tokenHeader,
					},
					{ signal, timeoutMs, fetch },
				);
				connections.push(connection);
				const { client } = connection;
				const { tools: listed } = await client.listTools(undefined, {
					signal,
					timeout: timeoutMs,
				});
				return listed.map(
					(t): McpTool => ({
						mcpServerId: id,
						// a read-only or idempotent Tool may be called again after a retryable failure
						idempotent:
							t.annotations?.readOnlyHint === true ||
							t.annotations?.idempotentHint === true,
						// Providers allow at most 64 characters of [A-Za-z0-9_-]
						name: `${id}__${t.name}`
							.replace(/[^A-Za-z0-9_-]/g, "_")
							.slice(0, 64),
						label: t.title ?? t.name,
						description: t.description ?? t.name,
						// Providers require an object schema, and some reject one without `properties`
						parameters: unsafe({
							...t.inputSchema,
							type: "object",
							properties: t.inputSchema.properties ?? {},
						}),
						execute: async (toolCallId, params, callSignal) => {
							const args = params as Record<string, unknown>;
							if (backgroundCall) {
								try {
									return await callWithTasks(connection, t.name, args, {
										signal: callSignal,
										timeoutMs,
										handoff: (reference) =>
											backgroundCall({
												toolCallId,
												serverId: id,
												toolName: t.name,
												reference,
											}),
									});
								} catch (error) {
									throw providerError(error);
								}
							}
							let result: CallToolResult;
							try {
								result = await client.callTool(
									{ name: t.name, arguments: args },
									{
										signal: callSignal,
										timeout: timeoutMs,
										allowInputRequired: true,
									},
								);
							} catch (error) {
								throw providerError(error);
							}
							if (isInputRequiredResult(result))
								throw new Error(INPUT_REQUIRED);
							return toolResult(result);
						},
					}),
				);
			} catch (error) {
				console.error(`MCP Server "${id}" is unavailable for this Run`, error);
				return [];
			}
		}),
	);
	return connected.flat();
}

/**
 * Connects to an MCP Server the same way for a Run and for the connection test: on 2026-07-28 when it speaks it,
 * otherwise on the version it does. Declares no elicitation, sampling or roots, and subscribes to nothing.
 * Aborting `signal` closes the connection, which ends a hanging connect and every request; the caller closes it otherwise.
 */
export async function connectMcpServer(
	url: string,
	identity: McpIdentity,
	{
		signal,
		timeoutMs,
		fetch,
	}: {
		signal: AbortSignal;
		/** How long one request may take. */
		timeoutMs: number;
		fetch?: Fetch;
	},
): Promise<McpConnection> {
	signal.throwIfAborted();
	// closing ends every request, the version probe included, which the SDK does not tie to its own close
	const open = new AbortController();
	const send = fetch ?? globalThis.fetch;
	const { tokenHeader, authProvider } = identity;
	// the SDK sends the token as `Authorization: Bearer`, and refreshes it on a 401; this server takes it bare in its own header
	const moved = (headers: RequestInit["headers"]) => {
		if (!tokenHeader || !authProvider) return headers;
		const moving = new Headers(headers);
		const bearer = moving.get("authorization");
		if (bearer === null) return headers;
		moving.delete("authorization");
		moving.set(tokenHeader, bearer.replace(/^Bearer /, ""));
		return moving;
	};
	const transport = () =>
		new StreamableHTTPClientTransport(new URL(url), {
			requestInit: { headers: identity.headers },
			authProvider,
			fetch: (input, init) =>
				send(input, {
					...init,
					headers: moved(init?.headers),
					signal: init?.signal
						? AbortSignal.any([init.signal, open.signal])
						: open.signal,
				}),
		});
	const client = new Client(clientInfo, {
		versionNegotiation: { mode: "auto" },
		inputRequired: { autoFulfill: false },
	});
	const raw = rawDispatcher(transport());
	let session: TaskEnabledSession | undefined;
	const close = async () => {
		open.abort(new Error("The MCP connection is closed"));
		await session?.close().catch(() => {});
		await raw.close().catch(() => {});
		await client.close().catch(() => {});
	};
	signal.addEventListener("abort", () => void close(), { once: true });
	try {
		await client.connect(transport(), { signal, timeout: timeoutMs });
		session = createTaskSessionFromClient(client, {
			endpointId: url,
			// ext-tasks then asks for no Tool declarations of its own (one `tools/list` fewer)
			tools: { currentTool: () => undefined },
			// Orqestra answers no request for input: a call asking for some fails at once
			maxInputRounds: 0,
			rawDispatch: raw.dispatch,
			v2RequestFraming: {
				protocolVersion: client.getNegotiatedProtocolVersion() ?? "",
				clientInfo,
				clientCapabilities: {},
			},
		});
		return { client, session, close };
	} catch (error) {
		await close();
		throw error;
	}
}

/** Where a Background Call's task stands: still going, with the server's hint for when to look again, or how it ended. */
export type McpTaskState =
	| { status: "working" | "input_required"; pollIntervalMs?: number }
	| ({ status: "completed" } & ReturnType<typeof toolResult>)
	| { status: "failed"; message: string }
	| { status: "cancelled" };

/** How a Background Call's task is asked about: for a per-User OAuth server, with its User's Connection. */
export type TaskRequestOptions = {
	fetch?: Fetch;
	timeoutMs: number;
	authProvider?: AuthProvider;
};

/**
 * Looks a handed-off task up once (one `tasks/get`) on its MCP Server as configured now, then releases it again.
 * A completed task's result comes as an immediate one would. A server that no longer knows the task, or refuses
 * Orqestra's identity, reports it failed; throws when the server cannot be asked, which may pass.
 */
export async function pollMcpTask(
	server: Pick<McpServer, "url" | "headers" | "tokenHeader">,
	reference: SerializedTaskReference,
	options: TaskRequestOptions,
): Promise<McpTaskState> {
	try {
		return await getTaskState(server, reference, options);
	} catch (error) {
		if (
			[...causes(error)].some(
				(e) =>
					(e instanceof JsonRpcResponseError || e instanceof ProtocolError) &&
					e.code === -32602,
			)
		)
			return {
				status: "failed",
				message: "The service no longer knows this task.",
			};
		const status = httpStatus(error);
		if (status === 401 || status === 403)
			return {
				status: "failed",
				message: `The service refused Orqestra's sign-in (HTTP ${status}).`,
			};
		throw error;
	}
}

/** Asks the task's MCP Server, as configured now, once to cancel it; throws when it cannot be asked. */
export async function cancelMcpTask(
	server: Pick<McpServer, "url" | "headers" | "tokenHeader">,
	reference: SerializedTaskReference,
	{ fetch, timeoutMs, authProvider }: TaskRequestOptions,
) {
	const signal = AbortSignal.timeout(timeoutMs * 2);
	const connection = await connectMcpServer(
		server.url,
		{ headers: server.headers, authProvider, tokenHeader: server.tokenHeader },
		{ signal, timeoutMs, fetch },
	);
	try {
		await connection.session.task(reference.taskId).cancel(signal);
	} finally {
		await connection.close();
	}
}

/** One `tasks/get` for the task, as `pollMcpTask` reports it; throws on any error. */
async function getTaskState(
	server: Pick<McpServer, "url" | "headers" | "tokenHeader">,
	reference: SerializedTaskReference,
	{ fetch, timeoutMs, authProvider }: TaskRequestOptions,
): Promise<McpTaskState> {
	const signal = AbortSignal.timeout(timeoutMs * 2);
	const connection = await connectMcpServer(
		server.url,
		{ headers: server.headers, authProvider, tokenHeader: server.tokenHeader },
		{ signal, timeoutMs, fetch },
	);
	try {
		// the session refuses a reference to another endpoint, and an Admin may have moved the server since
		const execution = await connection.session.resumeTask<CallToolResult>(
			{ ...reference, endpointId: server.url },
			{ signal, requestTimeoutMs: timeoutMs },
		);
		try {
			const first = await execution.updates()[Symbol.asyncIterator]().next();
			const task = first.value?.type === "task" ? first.value.task : undefined;
			if (task?.status === "working" || task?.status === "input_required")
				return {
					status: task.status,
					pollIntervalMs: task.suggestedPollIntervalMs,
				};
			// with 2026-07-28 the outcome came with the lookup: no second request
			const outcome = await execution.result();
			if (outcome.status === "completed")
				return { status: "completed", ...toolResult(outcome.result) };
			if (outcome.status === "failed")
				return { status: "failed", message: outcome.error.message };
			return { status: "cancelled" };
		} finally {
			await execution.detach();
			// settled before the connection closes, which would otherwise cancel it
			await execution.result().catch(() => {});
		}
	} finally {
		await connection.close();
	}
}

/**
 * The raw JSON-RPC path ext-tasks needs for 2026-07-28 task traffic, which the SDK client's codecs refuse:
 * a second transport to the same server, with the same identity.
 */
function rawDispatcher(transport: StreamableHTTPClientTransport) {
	const pending = new Map<string, (response: JsonRpcResponse) => void>();
	let next = 0;
	transport.onmessage = (message: JSONRPCMessage) => {
		if (!("id" in message) || "method" in message) return;
		const settle = pending.get(String(message.id));
		pending.delete(String(message.id));
		settle?.(
			"error" in message
				? { kind: "error", error: message.error as never }
				: { kind: "result", result: message.result as never },
		);
	};
	const started = transport.start();
	const dispatch: RawClientDispatch = async (request, options = {}) => {
		await started;
		const id = `raw-${++next}`;
		const timeoutMs = options.context?.requestTimeoutMs;
		const signal = AbortSignal.any(
			[
				options.signal,
				timeoutMs === undefined ? undefined : AbortSignal.timeout(timeoutMs),
			].filter((s) => s !== undefined),
		);
		const response = new Promise<JsonRpcResponse>((resolve, reject) => {
			pending.set(id, resolve);
			signal.addEventListener("abort", () => reject(signal.reason), {
				once: true,
			});
		});
		try {
			await transport.send(
				{ jsonrpc: "2.0", id, ...(request as object) } as JSONRPCMessage,
				{ requestSignal: signal, headers: options.context?.headers },
			);
			return await response;
		} catch (error) {
			// not retryable: ext-tasks would send it again, and a poll asks once
			throw new DispatchError("MCP request failed", false, { cause: error });
		} finally {
			pending.delete(id);
		}
	};
	return { dispatch, close: () => transport.close() };
}

export type McpTestResult =
	| { ok: true; tools: { name: string; description?: string }[] }
	/** A per-User OAuth server: its authorization server's issuer, found without connecting. */
	| { ok: true; authorizationServer: string }
	| {
			ok: false;
			reason: "auth" | "unreachable" | "timeout" | "failed";
			detail: string;
			/** For a per-User OAuth server, when one step of finding its authorization server failed. */
			step?: OAuthDiscoveryStep;
	  };

/**
 * A shared server: connects the way a Run does and lists its Tools.
 * A per-User OAuth one: only finds its authorization server, supporting PKCE S256, as no User is connected.
 * Within `timeoutMs` in all; never throws.
 */
export async function testMcpServer(
	server: Pick<McpServer, "url" | "headers" | "auth" | "authorization">,
	{ fetch, timeoutMs = 15_000 }: { fetch?: Fetch; timeoutMs?: number } = {},
): Promise<McpTestResult> {
	const signal = AbortSignal.timeout(timeoutMs);
	if (server.auth === "oauth")
		return findAuthorizationServer(server, signal, fetch ?? globalThis.fetch);
	let connection: McpConnection | undefined;
	try {
		connection = await connectMcpServer(
			server.url,
			{ headers: server.headers },
			{ signal, timeoutMs, fetch },
		);
		const { tools } = await connection.client.listTools(undefined, {
			signal,
			timeout: timeoutMs,
		});
		return {
			ok: true,
			tools: tools.map((t) => ({ name: t.name, description: t.description })),
		};
	} catch (error) {
		return { ok: false, ...explain(error, signal) };
	} finally {
		await connection?.close();
	}
}

/** How an MCP Server is signed in to, as found by testing it; omitted when it could not be told (it did not answer). */
export type McpProbe = { auth?: "shared" | "oauth"; test: McpTestResult };

/**
 * Tests a server being saved and finds how it is signed in to, as Claude does: per-User OAuth when a pre-registered Client is
 * given, or when it refuses the headers and publishes Protected Resource Metadata (RFC 9728); shared, with the headers, when it
 * lists its Tools or has no such metadata. An Authorization header is a shared credential. Within `timeoutMs` in all; never throws.
 */
export async function probeMcpServer(
	server: Pick<McpServer, "url" | "headers"> & { preRegistered: boolean },
	{ fetch, timeoutMs = 15_000 }: { fetch?: Fetch; timeoutMs?: number } = {},
): Promise<McpProbe> {
	const deadline = Date.now() + timeoutMs;
	const left = () => Math.max(1, deadline - Date.now());
	const discover = () =>
		testMcpServer({ ...server, auth: "oauth" }, { fetch, timeoutMs: left() });
	if (server.preRegistered) return { auth: "oauth", test: await discover() };
	const test = await testMcpServer(server, { fetch, timeoutMs });
	if (test.ok) return { auth: "shared", test };
	if (test.reason !== "auth") return { test };
	const bearer = Object.keys(server.headers).some(
		(h) => h.toLowerCase() === "authorization",
	);
	if (bearer) return { auth: "shared", test };
	const oauth = await discover();
	// past the first step it has metadata naming an authorization server: OAuth, set up wrong
	return oauth.ok || oauth.step !== "resource_metadata"
		? { auth: "oauth", test: oauth }
		: { auth: "shared", test };
}

// Finds the authorization server the way connecting does, saying which step failed
async function findAuthorizationServer(
	server: Pick<McpServer, "url" | "headers" | "authorization">,
	signal: AbortSignal,
	fetch: Fetch,
): Promise<McpTestResult> {
	let step: OAuthDiscoveryStep | undefined;
	try {
		const { authorizationServerMetadata } = await discoverAuthorization(
			server,
			fetch,
			(s) => {
				step = s;
			},
			signal,
		);
		return {
			ok: true,
			authorizationServer: authorizationServerMetadata?.issuer ?? "",
		};
	} catch (error) {
		return { ok: false, ...explain(error, signal), ...(step && { step }) };
	}
}

function explain(
	error: unknown,
	signal: AbortSignal,
): { reason: "auth" | "unreachable" | "timeout" | "failed"; detail: string } {
	const detail = error instanceof Error ? error.message : String(error);
	const supported = unsupportedVersions(error);
	if (supported)
		return {
			reason: "failed",
			detail: `服务器只支持 MCP ${supported.join(", ")}`,
		};
	if (signal.aborted) return { reason: "timeout", detail };
	const reason = failureReason(error);
	return {
		reason,
		detail:
			reason === "unreachable" ? (networkFailure(error) ?? detail) : detail,
	};
}

/** Why a request failed, from its error alone: it timed out, was refused the identity, or never reached the server. */
export function failureReason(
	error: unknown,
): "auth" | "unreachable" | "timeout" | "failed" {
	if (
		(error instanceof SdkError && error.code === SdkErrorCode.RequestTimeout) ||
		(error instanceof Error && error.name === "TimeoutError")
	)
		return "timeout";
	const status = httpStatus(error);
	if (status === 401 || status === 403) return "auth";
	return networkFailure(error) ? "unreachable" : "failed";
}

/** Follows an error's causes, outermost first. */
function* causes(error: unknown): Generator<unknown> {
	for (let e = error, depth = 0; e !== undefined && depth < 10; depth++) {
		yield e;
		e = e instanceof Error ? e.cause : undefined;
	}
}

function unsupportedVersions(error: unknown): string[] | undefined {
	for (const e of causes(error)) {
		const data = (e as { data?: { supported?: unknown } }).data;
		if (
			((e instanceof ProtocolError && e.code === -32022) ||
				(e instanceof SdkError && Array.isArray(data?.supported))) &&
			Array.isArray(data?.supported)
		)
			return data.supported.map(String);
	}
}

function httpStatus(error: unknown) {
	for (const e of causes(error)) if (e instanceof SdkHttpError) return e.status;
}

/** A failed Tool call as the governor needs it: whether the same call may pass. */
function providerError(error: unknown) {
	if (error instanceof ProviderError) return error;
	const status = httpStatus(error);
	const retryable =
		failureReason(error) === "timeout" ||
		status === 408 ||
		status === 429 ||
		(status !== undefined && status >= 500);
	return new ProviderError(
		error instanceof Error ? error.message : String(error),
		{ retryable, cause: error },
	);
}

// fetch hides why it failed (ECONNREFUSED, ENOTFOUND) in its cause
function networkFailure(error: unknown) {
	for (const e of causes(error))
		if (e instanceof TypeError)
			return e.cause instanceof Error
				? `${e.message}: ${e.cause.message}`
				: e.message;
}

/**
 * A Tool result as text and images for a model. Text and images pass through, embedded text resources become text,
 * embedded image resources become images, and other blocks become a short placeholder. A result without content but
 * with `structuredContent` becomes its JSON, since servers should, but do not always, mirror it as text.
 */
function toLlmContent(
	result: CallToolResult,
): (
	| { type: "text"; text: string }
	| { type: "image"; data: string; mimeType: string }
)[] {
	const content = (result.content ?? []).map((block) => {
		switch (block.type) {
			case "text":
				return { type: "text" as const, text: block.text };
			case "image":
				return {
					type: "image" as const,
					data: block.data,
					mimeType: block.mimeType,
				};
			case "audio":
				return {
					type: "text" as const,
					text: `[audio ${block.mimeType} omitted]`,
				};
			case "resource_link":
				return { type: "text" as const, text: `${block.name}: ${block.uri}` };
			case "resource": {
				const resource = block.resource;
				if ("text" in resource)
					return { type: "text" as const, text: resource.text };
				if (resource.mimeType?.startsWith("image/"))
					return {
						type: "image" as const,
						data: resource.blob,
						mimeType: resource.mimeType,
					};
				return {
					type: "text" as const,
					text: `[binary resource ${resource.uri} (${resource.mimeType ?? "unknown type"}) omitted]`,
				};
			}
			default:
				return {
					type: "text" as const,
					text: `[unsupported MCP content ${(block as { type: string }).type}]`,
				};
		}
	});
	if (content.length === 0 && result.structuredContent !== undefined)
		content.push({
			type: "text",
			text: JSON.stringify(result.structuredContent, null, 2),
		});
	return content;
}

/** Stable model-facing name for a Personal MCP operation: readable, sanitized, bounded and unique by service and raw name. */
export function personalMcpToolName(
	serverId: string,
	operation: string,
): string {
	const digest = createHash("sha256")
		.update(`${serverId}\0${operation}`)
		.digest("hex")
		.slice(0, 12);
	const server =
		serverId.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 8) || "server";
	const raw =
		operation.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 32) || "operation";
	return `pm_${server}_${raw}_${digest}`;
}

/** A bounded, redacted summary of a Tool result for the activity record. */
export function personalResultSummary(
	content: Extract<AgentToolResult<unknown>["content"], readonly unknown[]>,
): string {
	const text = content
		.map((part: unknown) => {
			const p = part as { type?: string; text?: string };
			if (p.type === "text" && typeof p.text === "string") return p.text;
			if (p.type === "image") return "[image]";
			return "[content]";
		})
		.join(" ")
		.replace(/\s+/g, " ")
		.replace(/\b(?:Bearer\s+)?[A-Za-z0-9._~-]{24,}\b/g, "[redacted]")
		.trim();
	return text.length > 160 ? `${text.slice(0, 160)}…` : text;
}

/**
 * The Tools the model gets for a Run's admitted Personal MCP operations. Each is a standalone operation bound to its
 * service id and raw operation name; names never collide across services, sanitization or truncation. Calls are never
 * retried automatically (even if the server advertises read-only or idempotent annotations), never run as Background
 * Tasks and never carry Git Host credentials.
 */
export function personalMcpTools(run: PersonalMcpRun): PersonalMcpAgentTool[] {
	const seen = new Set<string>();
	return run.operations.flatMap((op) => {
		let name = personalMcpToolName(op.serverId, op.operation);
		// a hash collision is practically impossible; keep the registry valid if it ever happens
		for (let n = 2; seen.has(name); n++) name = `${name.slice(0, 60)}_${n}`;
		seen.add(name);
		const schema =
			op.inputSchema &&
			typeof op.inputSchema === "object" &&
			!Array.isArray(op.inputSchema)
				? (op.inputSchema as Record<string, unknown>)
				: {};
		const properties =
			schema.properties &&
			typeof schema.properties === "object" &&
			!Array.isArray(schema.properties)
				? (schema.properties as Record<string, unknown>)
				: {};
		const tool: PersonalMcpAgentTool = {
			mcpServerId: op.serverId,
			idempotent: false,
			personalMcp: true,
			name,
			label: `${op.serverName} · ${op.title || op.operation}`,
			description: `${op.description || op.title || op.operation}\nSends this approved operation (${op.operation}) to ${op.url}.`,
			parameters: unsafe({
				...schema,
				type: "object",
				properties,
			}),
			execute: async (toolCallId, params, signal) =>
				run.call({
					serverId: op.serverId,
					operation: op.operation,
					args: (params ?? {}) as Record<string, unknown>,
					toolCallId,
					signal,
				}),
		};
		return [tool];
	});
}

/** What one personal MCP call came to, from the wire alone; the caller adds its activity metadata. */
export type PersonalMcpCallOutcome =
	| { status: "ok"; result: AgentToolResult<unknown> }
	| {
			status: "error";
			message: string;
			beforeSend?: boolean;
			auth?: boolean;
			reason?: string;
	  }
	| { status: "unknown"; message: string };

/**
 * Calls one operation of a personal MCP Server over the controlled outbound path, without Background Tasks and without
 * retrying anything: a call whose result is unknown leaves that fact to the caller so it is never resent automatically.
 */
export async function callPersonalMcpOperation({
	url,
	credential,
	operation,
	args,
	signal,
	timeoutMs = PERSONAL_MCP_PROBE.timeoutMs,
	fetch,
	lookup,
}: {
	url: string;
	credential: string;
	operation: string;
	args: Record<string, unknown>;
	signal?: AbortSignal;
	timeoutMs?: number;
	fetch?: Fetch;
	lookup?: AddressResolver;
}): Promise<PersonalMcpCallOutcome> {
	const clean = (text: string) =>
		credential ? text.split(credential).join("[redacted]") : text;
	const deadline = AbortSignal.timeout(timeoutMs);
	const combined = signal ? AbortSignal.any([signal, deadline]) : deadline;
	const transport = controlledFetch({
		fetch,
		lookup,
		credentialOrigin: new URL(url).origin,
		maxResponseBytes: PERSONAL_MCP_PROBE.maxResponseBytes,
	});
	let connection: McpConnection | undefined;
	try {
		connection = await connectMcpServer(
			url,
			{ headers: { Authorization: `Bearer ${credential}` } },
			{ signal: combined, timeoutMs, fetch: transport },
		);
	} catch (error) {
		const reason = failureReason(error);
		if (reason === "timeout" || deadline.aborted)
			return {
				status: "error",
				beforeSend: true,
				reason: "timeout",
				message: "The service timed out before the operation was sent.",
			};
		return {
			status: "error",
			beforeSend: true,
			auth: reason === "auth",
			reason,
			message: clean(error instanceof Error ? error.message : String(error)),
		};
	}
	try {
		const result = await connection.client.callTool(
			{ name: operation, arguments: args },
			{ signal: combined, timeout: timeoutMs, allowInputRequired: true },
		);
		if (isInputRequiredResult(result))
			return {
				status: "error",
				reason: "input_required",
				message: INPUT_REQUIRED,
			};
		return { status: "ok", result: toolResult(result) };
	} catch (error) {
		const reason = failureReason(error);
		const abortedByUser = signal?.aborted === true && !deadline.aborted;
		if (abortedByUser)
			return {
				status: "error",
				reason: "stopped",
				message: "The operation was stopped.",
			};
		if (reason === "timeout" || reason === "unreachable")
			return {
				status: "unknown",
				message:
					"The service did not confirm the result; it may have received this operation. Do not send it again before checking the service's state.",
			};
		if (reason === "auth")
			return {
				status: "error",
				auth: true,
				reason: "auth",
				message: "The service refused this connection.",
			};
		return {
			status: "error",
			reason,
			message: clean(error instanceof Error ? error.message : String(error)),
		};
	} finally {
		await connection.close().catch(() => {});
	}
}
