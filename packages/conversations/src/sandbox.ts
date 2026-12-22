import { posix } from "node:path";
import { db } from "@orqestra/db";
import { conversation, workspace } from "@orqestra/db/schema";
import type { Sandbox, SandboxClient } from "@orqestra/integrations";
import { OrreryError } from "@orqestra/integrations/orrery";
import {
	readySandbox,
	runCommand,
	SANDBOX_READY_MS,
	type SandboxProvider,
} from "@orqestra/tools";
import { eq } from "drizzle-orm";
import { ConversationError } from "./errors.ts";

/**
 * Gets the Sandbox of the Conversation's tree ready, creating it the first time: a Subagent works in its top-level
 * Conversation's, so files pass between them. A Workspace Issue Conversation and its Subagents use the Workspace's
 * persistent Sandbox, kept in `workspace.sandbox_id` under that row's lock; every other top-level Conversation keeps
 * its own in `conversation.sandbox_id` under that row's lock. See `readySandbox` for `woke` and errors.
 */
export const ensureSandbox = (
	conversationId: string,
	client: SandboxClient,
	provider: SandboxProvider,
	options: { signal?: AbortSignal } = {},
) =>
	readySandbox(
		client,
		provider,
		(replacing, create) =>
			db.transaction(async (tx) => {
				const [own] = await tx
					.select({ rootId: conversation.rootId })
					.from(conversation)
					.where(eq(conversation.id, conversationId));
				if (!own) throw new Error("The Conversation is gone");
				// a top-level Conversation is its own root; the root goes only with its whole tree
				const [root] = await tx
					.select({
						sandboxId: conversation.sandboxId,
						workspaceId: conversation.workspaceId,
					})
					.from(conversation)
					.where(eq(conversation.id, own.rootId));
				if (!root) throw new Error("The Conversation is gone");
				if (root.workspaceId) {
					const [row] = await tx
						.select({ sandboxId: workspace.sandboxId })
						.from(workspace)
						.where(eq(workspace.id, root.workspaceId))
						.for("update");
					if (!row) throw new Error("The Workspace is gone");
					if (row.sandboxId && row.sandboxId !== replacing)
						return row.sandboxId;
					const id = await create();
					await tx
						.update(workspace)
						.set({ sandboxId: id })
						.where(eq(workspace.id, root.workspaceId));
					return id;
				}
				const [row] = await tx
					.select({ sandboxId: conversation.sandboxId })
					.from(conversation)
					.where(eq(conversation.id, own.rootId))
					.for("update");
				if (row?.sandboxId && row.sandboxId !== replacing) return row.sandboxId;
				const id = await create();
				await tx
					.update(conversation)
					.set({ sandboxId: id })
					.where(eq(conversation.id, own.rootId));
				return id;
			}),
		options,
	);

/** Where a Workspace's files live in its Sandbox, and the root of the read-only file browser. */
export const WORKSPACE_ROOT = "/workspace";

/** How much of a text file the read-only preview returns, in bytes. */
export const MAX_WORKSPACE_FILE_BYTES = 100_000;

export type WorkspaceFileEntry = {
	name: string;
	type: string;
	/** Absolute path under `/workspace` the client passes back to navigate or read. */
	path: string;
};

export type WorkspaceDirectoryResult =
	| { state: "not_started" }
	| { state: "ready"; path: string; entries: WorkspaceFileEntry[] };

export type WorkspaceTextFileResult =
	| { state: "not_started" }
	| {
			state: "ready";
			path: string;
			content: string;
			/** The file's full size when the Sandbox knows it, else the bytes read. */
			size: number;
			truncated: boolean;
	  };

/** A path confined under /workspace, as the API path and the relative path orrery's Files API takes. */
function workspaceFilePath(input: string, allowRoot: boolean) {
	if (input.includes("\0")) return undefined;
	if (!input)
		return allowRoot ? { full: WORKSPACE_ROOT, relative: "" } : undefined;
	const normalized = posix.normalize(
		input.startsWith("/") ? input : `${WORKSPACE_ROOT}/${input}`,
	);
	const full =
		normalized.length > 1 ? normalized.replace(/\/+$/, "") : normalized;
	if (full !== WORKSPACE_ROOT && !full.startsWith(`${WORKSPACE_ROOT}/`))
		return undefined;
	if (!allowRoot && full === WORKSPACE_ROOT) return undefined;
	return {
		full,
		relative: full.slice(WORKSPACE_ROOT.length).replace(/^\/+/, ""),
	};
}

const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;

/**
 * The real path `full` resolves to inside the Sandbox: symlinks are followed, so one leading out of /workspace is
 * refused as `invalid_path`; null when it does not exist.
 */
async function realWorkspacePath(
	client: SandboxClient,
	sandboxId: string,
	full: string,
	allowRoot: boolean,
	options: { signal?: AbortSignal },
) {
	const result = await runCommand(
		client,
		sandboxId,
		`realpath -e -- ${quote(full)}`,
		{ signal: options.signal },
	);
	if (result.exit !== 0) return null;
	// an in-memory client may not run commands; the lexical path is already confined
	const resolved = result.stdout.trim()
		? posix.normalize(result.stdout.trim())
		: full;
	if (
		!posix.isAbsolute(resolved) ||
		(resolved !== WORKSPACE_ROOT &&
			!resolved.startsWith(`${WORKSPACE_ROOT}/`)) ||
		(!allowRoot && resolved === WORKSPACE_ROOT)
	)
		throw new ConversationError(
			allowRoot
				? "The path must stay under /workspace"
				: "The path must be a file under /workspace",
			"path",
			"invalid_path",
		);
	return {
		full: resolved,
		relative: resolved.slice(WORKSPACE_ROOT.length).replace(/^\/+/, ""),
	};
}

const SANDBOX_WAITING = new Set<Sandbox["state"]>([
	"pending",
	"provisioning",
	"stopping",
	"stopped",
]);

/**
 * Gets the Workspace's existing Sandbox ready for a read, without creating one: null when the Workspace has no
 * Sandbox, the Sandbox is gone (failed or deleted), or none can be reached. A stopped Sandbox is started.
 */
async function readyWorkspaceForRead(
	workspaceId: string,
	client: SandboxClient,
	options: { signal?: AbortSignal } = {},
): Promise<string | null> {
	const [row] = await db
		.select({ sandboxId: workspace.sandboxId })
		.from(workspace)
		.where(eq(workspace.id, workspaceId));
	if (!row?.sandboxId) return null;
	const id = row.sandboxId;
	const deadline = Date.now() + SANDBOX_READY_MS;
	const get = async (waitFor?: Sandbox["state"]) => {
		try {
			return await client.getSandbox(id, {
				signal: options.signal,
				...(waitFor ? { waitFor } : {}),
			});
		} catch (error) {
			if (error instanceof OrreryError && error.code === "not_found")
				return null;
			throw error;
		}
	};
	let sandbox = await get();
	while (sandbox && SANDBOX_WAITING.has(sandbox.state)) {
		if (Date.now() > deadline)
			throw new Error(
				`The Sandbox is still ${sandbox.state} after ${SANDBOX_READY_MS / 1000} s`,
			);
		if (sandbox.state === "stopped") {
			try {
				await client.startSandbox(id, { signal: options.signal });
			} catch (error) {
				if (error instanceof OrreryError && error.code === "not_found")
					return null;
				throw error;
			}
		}
		sandbox = await get(sandbox.state === "stopping" ? "stopped" : "ready");
	}
	return sandbox?.state === "ready" ? id : null;
}

/**
 * Lists a directory under /workspace in the Workspace's Sandbox, read-only. With no Sandbox Provider configured or no
 * Sandbox started (or one gone) answers `not_started` and creates nothing. The caller checks Member access.
 */
export async function listWorkspaceFiles(
	workspaceId: string,
	client: SandboxClient | undefined,
	path = WORKSPACE_ROOT,
	options: { signal?: AbortSignal } = {},
): Promise<WorkspaceDirectoryResult> {
	const resolved = workspaceFilePath(path, true);
	if (!resolved)
		throw new ConversationError(
			"The path must stay under /workspace",
			"path",
			"invalid_path",
		);
	if (!client) return { state: "not_started" };
	const sandboxId = await readyWorkspaceForRead(workspaceId, client, options);
	if (!sandboxId) return { state: "not_started" };
	const real = await realWorkspacePath(
		client,
		sandboxId,
		resolved.full,
		true,
		options,
	);
	if (!real)
		throw new ConversationError("Directory not found", "path", "not_found");
	let items: { name: string; type: string }[];
	try {
		items = await client.listFiles(sandboxId, real.relative, {
			signal: options.signal,
		});
	} catch (error) {
		if (error instanceof OrreryError && error.code === "not_found") {
			// the Workspace root always exists; an empty one has no entries
			if (real.full === WORKSPACE_ROOT) items = [];
			else
				throw new ConversationError("Directory not found", "path", "not_found");
		} else throw error;
	}
	return {
		state: "ready",
		path: real.full,
		entries: items.map((item) => ({
			name: item.name,
			type: item.type,
			path: `${real.full}/${item.name}`,
		})),
	};
}

/** Reads at most `max` bytes of a stream, then cancels the rest; `truncated` says more remained. */
async function readCapped(
	body: ReadableStream<Uint8Array>,
	max: number,
): Promise<{ chunks: Uint8Array[]; size: number; truncated: boolean }> {
	const reader = body.getReader();
	const chunks: Uint8Array[] = [];
	let size = 0;
	let truncated = false;
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			const room = max - size;
			if (value.byteLength > room) {
				if (room > 0) chunks.push(value.subarray(0, room));
				size += room;
				truncated = true;
				break;
			}
			chunks.push(value);
			size += value.byteLength;
		}
	} finally {
		await reader.cancel().catch(() => {});
	}
	return { chunks, size, truncated };
}

/**
 * Reads a UTF-8 text file under /workspace in the Workspace's Sandbox, read-only, capped at
 * `MAX_WORKSPACE_FILE_BYTES`. With no Sandbox Provider configured or no Sandbox started (or one gone) answers
 * `not_started` and creates nothing; binary or non-UTF-8 content is refused as `binary`. The caller checks Member access.
 */
export async function readWorkspaceFile(
	workspaceId: string,
	client: SandboxClient | undefined,
	path: string,
	options: { signal?: AbortSignal } = {},
): Promise<WorkspaceTextFileResult> {
	const resolved = workspaceFilePath(path, false);
	if (!resolved)
		throw new ConversationError(
			"The path must be a file under /workspace",
			"path",
			"invalid_path",
		);
	if (!client) return { state: "not_started" };
	const sandboxId = await readyWorkspaceForRead(workspaceId, client, options);
	if (!sandboxId) return { state: "not_started" };
	const real = await realWorkspacePath(
		client,
		sandboxId,
		resolved.full,
		false,
		options,
	);
	if (!real) throw new ConversationError("File not found", "path", "not_found");
	let file: Awaited<ReturnType<SandboxClient["openFile"]>>;
	try {
		file = await client.openFile(sandboxId, real.relative, {
			signal: options.signal,
		});
	} catch (error) {
		if (error instanceof OrreryError && error.code === "not_found")
			throw new ConversationError("File not found", "path", "not_found");
		throw error;
	}
	const { chunks, size, truncated } = await readCapped(
		file.body,
		MAX_WORKSPACE_FILE_BYTES,
	);
	if (chunks.some((chunk) => chunk.includes(0)))
		throw new ConversationError(
			"Only UTF-8 text files can be previewed",
			"path",
			"binary",
		);
	const decoder = new TextDecoder("utf-8", { fatal: true });
	let content = "";
	try {
		for (const chunk of chunks)
			content += decoder.decode(chunk, { stream: true });
		if (!truncated) content += decoder.decode();
	} catch {
		throw new ConversationError(
			"Only UTF-8 text files can be previewed",
			"path",
			"binary",
		);
	}
	return {
		state: "ready",
		path: real.full,
		content,
		size: file.size ?? size,
		truncated,
	};
}

/**
 * Checks that each selected file path is an existing file under /workspace in the Workspace's own Sandbox, following
 * symlinks, and returns the canonical /workspace path. Refuses out-of-bounds paths as `invalid_path` and missing files
 * or a Sandbox that is not started as `not_found`. The caller checks Member access.
 */
export async function resolveWorkspaceFilePaths(
	workspaceId: string,
	client: SandboxClient | undefined,
	paths: string[],
	options: { signal?: AbortSignal } = {},
): Promise<string[]> {
	const resolved: string[] = [];
	const sandboxId = client
		? await readyWorkspaceForRead(workspaceId, client, options)
		: null;
	for (const path of paths) {
		const checked = workspaceFilePath(path, false);
		if (!checked)
			throw new ConversationError(
				"The path must be a file under /workspace",
				"sandboxPaths",
				"invalid_path",
			);
		if (!sandboxId)
			throw new ConversationError(
				"File not found",
				"sandboxPaths",
				"not_found",
			);
		const real = await realWorkspacePath(
			client as SandboxClient,
			sandboxId,
			checked.full,
			false,
			options,
		);
		if (!real)
			throw new ConversationError(
				"File not found",
				"sandboxPaths",
				"not_found",
			);
		let opened: Awaited<ReturnType<SandboxClient["openFile"]>>;
		try {
			opened = await (client as SandboxClient).openFile(
				sandboxId,
				real.relative,
				options,
			);
		} catch (error) {
			if (error instanceof OrreryError && error.code === "not_found")
				throw new ConversationError(
					"File not found",
					"sandboxPaths",
					"not_found",
				);
			throw error;
		}
		await opened.body.cancel().catch(() => {});
		resolved.push(real.full);
	}
	return resolved;
}
