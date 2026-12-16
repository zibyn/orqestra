import { db } from "@orqestra/db";
import { conversation, workspace } from "@orqestra/db/schema";
import type { Sandbox, SandboxClient } from "@orqestra/integrations";
import { readySandbox, type SandboxProvider } from "@orqestra/tools";
import { eq } from "drizzle-orm";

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

/**
 * Reads the Workspace's existing Sandbox without creating or starting one: null when it has never started (or the
 * Workspace is gone), and the Sandbox Provider's view of it otherwise.
 */
export async function workspaceSandbox(
	workspaceId: string,
	client: SandboxClient,
	options: { signal?: AbortSignal } = {},
): Promise<Sandbox | null> {
	const [row] = await db
		.select({ sandboxId: workspace.sandboxId })
		.from(workspace)
		.where(eq(workspace.id, workspaceId));
	if (!row?.sandboxId) return null;
	return client.getSandbox(row.sandboxId, options);
}
