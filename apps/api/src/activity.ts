import type { ConversationError } from "@orqestra/conversations";
import { listActivity, WorkspaceError } from "@orqestra/workspaces";
import { Elysia } from "elysia";
import { z } from "zod";
import { signedInOnly } from "./admin.ts";
import type { SignedIn } from "./app.ts";

const idParams = z.object({ id: z.uuid() });

/** Maps a Workspace error onto the api's `{ errors: { field: { code } } }` body. */
export function workspaceErrorStatus(error: WorkspaceError): number {
	if (error.code === "not_found") return 404;
	if (error.code === "forbidden") return 403;
	if (
		error.code === "archived" ||
		error.code === "deleting" ||
		error.code === "sponsor_has_agents" ||
		error.code === "active_work" ||
		error.code === "issue_closed" ||
		error.code === "body_conflict"
	)
		return 409;
	// everything else the API can answer is a refused input: a malformed value, a viewer's write or an archived Workspace
	return 422;
}

/** Maps a Conversation error onto the api's `{ errors: { field: { code } } }` body. */
export function conversationErrorStatus(error: ConversationError): number {
	if (error.code === "not_found") return 404;
	if (error.code === "forbidden") return 403;
	if (
		error.code === "archived" ||
		error.code === "active_work" ||
		error.code === "issue_closed" ||
		error.code === "body_conflict"
	)
		return 409;
	return 422;
}

/** A Workspace's Activity: its events, newest first, for any Member. */
export const activityRoutes = (signedIn: SignedIn) =>
	new Elysia()
		.use(signedIn)
		.derive(signedInOnly)
		.onError(({ error, status }) => {
			if (!(error instanceof WorkspaceError)) return;
			return status(workspaceErrorStatus(error), {
				errors: { [error.field]: { code: error.code } },
			});
		})
		.get(
			"/workspaces/:id/activity",
			({ user, params, query }) =>
				listActivity("user", user.id, params.id, query),
			{
				params: idParams,
				query: z.object({
					subjectKind: z.enum(["issue", "link", "member"]).optional(),
					subjectId: z.string().min(1).optional(),
					cursor: z.string().optional(),
					limit: z.coerce.number().int().positive().max(100).optional(),
				}),
			},
		);
