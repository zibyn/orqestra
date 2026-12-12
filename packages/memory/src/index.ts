import type { AgentTool } from "@earendil-works/pi-agent-core";
import { unsafe } from "@earendil-works/pi-schema";
import {
	type CallToolResult,
	Client,
	StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { db } from "@orqestra/db";
import { memorySetting } from "@orqestra/db/schema";
import {
	type ChangeResult,
	type ChangesView,
	type Claims,
	type IndexView,
	type Memory,
	signToken,
} from "@orqestra/memory-service/contract";
import { eq } from "drizzle-orm";

export type {
	ChangeResult,
	ChangesView,
	ConflictResult,
	Content,
	Entry,
	IndexView,
	Memory,
	Source,
} from "@orqestra/memory-service/contract";
export { MEMORY_CHANGES, type MemoryChange } from "./shared.ts";

/** Memories one User may have. */
export const MAX_MEMORIES = 500;
/** Bytes of a Memory's body. */
export const MAX_MEMORY_BODY = 4096;
/** Characters of a Memory's description. */
export const MAX_MEMORY_DESCRIPTION = 150;
/** Characters of a Memory's path. */
export const MAX_MEMORY_PATH = 100;
/** Memories one search returns. */
export const MAX_GREP_RESULTS = 50;

/** The Memory Service refused a change; the message says why. Either an InvalidMemory or a MemoryNotFound. */
export class MemoryError extends Error {
	override name = "MemoryError";
}
/** The change is refused as it stands: over a limit, a bad path, or the Memory changed meanwhile. */
export class InvalidMemory extends MemoryError {
	override name = "InvalidMemory";
}
/** There is no Memory at the path, of the User's. */
export class MemoryNotFound extends MemoryError {
	override name = "MemoryNotFound";
}

/** Why an undo did not undo: no such change, already undone, the Memory changed since, or restoring it would pass MAX_MEMORIES. */
export type Undone = "not_found" | "undone" | "changed" | "full";

/** How the client reaches the Memory Service: `globalThis.fetch`, or a stand-in such as an in-process service's `handle`. */
export type Fetch = (request: Request) => Promise<Response>;

/** A Run's Memory: the Memory Tools (only the reading ones when read-only), the Memory Index and what changed since a rev. */
export type RunMemory = {
	/** The Memory Tools, by their names, connected over MCP until `close`. */
	tools(signal: AbortSignal): Promise<AgentTool[]>;
	/** The Memory Index, folded to first-level directories past `budget` tokens (the service's default without it). */
	index(budget?: number, signal?: AbortSignal): Promise<IndexView>;
	/** What changed since rev `since`; undefined when the service no longer knows that rev. */
	changes(
		since: string,
		signal?: AbortSignal,
	): Promise<ChangesView | undefined>;
	close(): Promise<void>;
};

/** A User's Memories as their Memory page shows and changes them. */
export type UserMemory = {
	list(): Promise<Memory[]>;
	/** Replaces, or creates, the Memory at `path` as the User wrote it (`source` stated unless given). */
	update(
		path: string,
		memory: Pick<Memory, "description" | "body"> &
			Partial<Pick<Memory, "source">>,
	): Promise<ChangeResult>;
	delete(path: string): Promise<ChangeResult>;
	deleteAll(): Promise<void>;
	/** Reverses change `change` (a write Tool's `details.change`); undefined once undone, otherwise why not. */
	undo(change: string): Promise<Undone | undefined>;
};

const RUN_TOKEN_SECONDS = 2 * 60 * 60;
/** How long a Run waits on the Memory Service for its Tools, Index or changes, so one that never answers does not hold the Run up. */
const RUN_TIMEOUT_MS = 10_000;
const within = (signal?: AbortSignal) =>
	AbortSignal.any([
		...(signal ? [signal] : []),
		AbortSignal.timeout(RUN_TIMEOUT_MS),
	]);
const USER_TOKEN_SECONDS = 5 * 60;

const text = (result: CallToolResult) =>
	result.content
		.map((c) => (c.type === "text" ? c.text : ""))
		.filter(Boolean)
		.join("\n");

/** The Memory Service at `url`, its tokens signed with `secret`, the secret it shares with the platform. */
export function memoryService({
	url,
	secret,
	fetch = (request) => globalThis.fetch(request),
}: {
	url: string;
	secret: string;
	fetch?: Fetch;
}) {
	const base = url.replace(/\/+$/, "");
	const token = (claims: Omit<Claims, "exp">, seconds: number) =>
		signToken(secret, {
			...claims,
			exp: Math.floor(Date.now() / 1000) + seconds,
		});
	/** `fetch` with a token signed afresh for each request. */
	const authorized =
		(sign: () => Promise<string>) =>
		async (input: string | URL, init?: RequestInit) => {
			const request = new Request(input.toString(), init);
			request.headers.set("authorization", `Bearer ${await sign()}`);
			return fetch(request);
		};
	/** Sends a `/v1` request, with `body` as JSON. */
	const http = (sign: () => Promise<string>) => {
		const send = authorized(sign);
		return (
			method: string,
			path: string,
			body?: unknown,
			signal?: AbortSignal,
		) =>
			send(`${base}${path}`, {
				method,
				signal,
				...(body !== undefined && {
					headers: { "content-type": "application/json" },
					body: JSON.stringify(body),
				}),
			});
	};
	const failed = async (response: Response) =>
		new Error(
			`The Memory Service answered ${response.status}: ${await response.text()}`,
		);

	return {
		forRun({
			userId,
			conversationId,
			readOnly,
		}: {
			userId: string;
			conversationId: string;
			readOnly: boolean;
		}): RunMemory {
			const sign = () =>
				token(
					{
						sub: userId,
						scope: readOnly ? "read" : "write",
						conv: conversationId,
					},
					RUN_TOKEN_SECONDS,
				);
			const request = http(sign);
			const clients: Client[] = [];
			return {
				async tools(signal) {
					const client = new Client(
						{ name: "orqestra", version: "1.0.0" },
						{ versionNegotiation: { mode: "auto" } },
					);
					clients.push(client);
					await client.connect(
						new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
							fetch: authorized(sign),
						}),
						{ signal, timeout: RUN_TIMEOUT_MS },
					);
					const { tools } = await client.listTools(undefined, {
						signal,
						timeout: RUN_TIMEOUT_MS,
					});
					return tools.map(
						(t): AgentTool => ({
							name: t.name,
							label: t.title ?? t.name,
							description: t.description ?? t.name,
							// Providers require an object schema, and some reject one without `properties`
							parameters: unsafe({
								...t.inputSchema,
								type: "object",
								properties: t.inputSchema.properties ?? {},
							}),
							execute: async (_toolCallId, params, callSignal) => {
								const result = (await client.callTool(
									{
										name: t.name,
										arguments: params as Record<string, unknown>,
									},
									{ signal: callSignal },
								)) as CallToolResult;
								// thrown, the Agent gets it as the Tool's error, for the model to act on
								if (result.isError) throw new Error(text(result));
								return {
									content: [{ type: "text", text: text(result) }],
									details: result.structuredContent,
								};
							},
						}),
					);
				},
				async index(budget, signal) {
					const response = await request(
						"GET",
						`/v1/index${budget === undefined ? "" : `?budget=${Math.max(0, Math.floor(budget))}`}`,
						undefined,
						within(signal),
					);
					if (!response.ok) throw await failed(response);
					return (await response.json()) as IndexView;
				},
				async changes(since, signal) {
					const response = await request(
						"GET",
						`/v1/changes?since=${encodeURIComponent(since)}`,
						undefined,
						within(signal),
					);
					if (response.status === 410) return undefined;
					if (!response.ok) throw await failed(response);
					return (await response.json()) as ChangesView;
				},
				async close() {
					await Promise.all(
						clients.splice(0).map((c) => c.close().catch(() => {})),
					);
				},
			};
		},

		forUser(userId: string): UserMemory {
			const request = http(() =>
				token({ sub: userId, scope: "manage" }, USER_TOKEN_SECONDS),
			);
			const at = (path: string) =>
				`/v1/memories/${path.split("/").map(encodeURIComponent).join("/")}`;
			/** The ChangeResult of a change, its refusal as an InvalidMemory or a MemoryNotFound. */
			const changed = async (response: Response) => {
				if (response.ok) return (await response.json()) as ChangeResult;
				if (response.status === 422 || response.status === 404) {
					const { message } = (await response.json()) as { message: string };
					throw response.status === 404
						? new MemoryNotFound(message)
						: new InvalidMemory(message);
				}
				// the User's change is made on the Memory as it is now: only one made meanwhile refuses it
				if (response.status === 409)
					throw new InvalidMemory(
						"The memory changed meanwhile: reload it, then try again.",
					);
				throw await failed(response);
			};
			return {
				async list() {
					const response = await request("GET", "/v1/memories");
					if (!response.ok) throw await failed(response);
					return ((await response.json()) as { memories: Memory[] }).memories;
				},
				update: async (path, { description, body, source }) =>
					changed(
						await request("PUT", at(path), {
							description,
							body,
							...(source && { source }),
						}),
					),
				delete: async (path) => changed(await request("DELETE", at(path))),
				async deleteAll() {
					const response = await request("DELETE", "/v1/memories");
					if (!response.ok) throw await failed(response);
				},
				async undo(change) {
					const response = await request("POST", "/v1/undo", { change });
					if (response.status === 204) return undefined;
					if (response.status === 404) return "not_found";
					if (response.status === 409)
						return ((await response.json()) as { error: Undone }).error;
					throw await failed(response);
				},
			};
		},
	};
}

export type MemoryService = ReturnType<typeof memoryService>;

/** The User's memory master switch: off, the Memories stay but the User's next Runs neither read nor write them. */
export const memoryOn = async (userId: string) =>
	(
		await db
			.select({ enabled: memorySetting.enabled })
			.from(memorySetting)
			.where(eq(memorySetting.userId, userId))
	)[0]?.enabled ?? true;

export const setOn = (userId: string, enabled: boolean) =>
	db
		.insert(memorySetting)
		.values({ userId, enabled })
		.onConflictDoUpdate({ target: memorySetting.userId, set: { enabled } });
