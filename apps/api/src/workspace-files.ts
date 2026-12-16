import { ConversationError, type Conversations } from "@orqestra/conversations";
import { requireMember, WorkspaceError } from "@orqestra/workspaces";
import { Elysia } from "elysia";
import { z } from "zod";
import { workspaceErrorStatus } from "./activity.ts";
import { signedInOnly } from "./admin.ts";
import type { SignedIn } from "./app.ts";

const idParams = z.object({ id: z.uuid() });
const fileQuery = z.object({ path: z.string().optional() });

/**
 * Read-only browsing of a Workspace's persistent Sandbox files, for any Member including a Viewer; a non-Member reads
 * as not found. No Sandbox is created by a read, and no write endpoint exists here.
 */
export const workspaceFileRoutes = (
	signedIn: SignedIn,
	conversations: Conversations,
) =>
	new Elysia()
		.use(signedIn)
		.derive(signedInOnly)
		.onError(({ error, status }) => {
			if (error instanceof ConversationError)
				return status(
					error.code === "not_found"
						? 404
						: error.code === "forbidden"
							? 403
							: error.code === "archived"
								? 409
								: 422,
					{ errors: { [error.field]: { code: error.code } } },
				);
			if (!(error instanceof WorkspaceError)) return;
			return status(workspaceErrorStatus(error), {
				errors: { [error.field]: { code: error.code } },
			});
		})
		.get(
			"/workspaces/:id/workspace/files",
			async ({ user, params, query, set }) => {
				await requireMember("user", user.id, params.id);
				set.headers["cache-control"] = "private, no-store";
				return conversations.listWorkspaceFiles(params.id, query.path);
			},
			{ params: idParams, query: fileQuery },
		)
		.get(
			"/workspaces/:id/workspace/file",
			async ({ user, params, query, set }) => {
				await requireMember("user", user.id, params.id);
				set.headers["cache-control"] = "private, no-store";
				return conversations.readWorkspaceFile(params.id, query.path ?? "");
			},
			{ params: idParams, query: fileQuery },
		);
