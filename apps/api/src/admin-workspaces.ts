import type { Conversations } from "@orqestra/conversations";
import {
	archiveWorkspaceAsAdmin,
	listWorkspacesForAdmin,
	transferOwnerAsAdmin,
	WorkspaceError,
} from "@orqestra/workspaces";
import { Elysia } from "elysia";
import { z } from "zod";
import { adminOnly } from "./admin.ts";
import type { SignedIn } from "./app.ts";

const idParams = z.object({ id: z.uuid() });

/** The Admin console's view of every Workspace: metadata only, never its Brief, Conversations, Files or usage. */
export const adminWorkspaceRoutes = (
	signedIn: SignedIn,
	conversations: Conversations,
) =>
	new Elysia({ prefix: "/admin/workspaces" })
		.use(signedIn)
		.derive(adminOnly)
		.onError(({ error, status }) => {
			if (!(error instanceof WorkspaceError)) return;
			const errors = { [error.field]: { code: error.code } };
			// no such Workspace, or no such User to hand it to
			if (error.code === "not_found") return status(404, { errors });
			// a purge is under way
			if (error.code === "deleting") return status(409, { errors });
			return status(422, { errors });
		})
		.get("/", () => listWorkspacesForAdmin())
		/** Hands the Workspace to an existing User; the target need not be a Member yet. */
		.post(
			"/:id/owner",
			async ({ params, body }) => {
				await transferOwnerAsAdmin(params.id, body.userId);
			},
			{
				params: idParams,
				body: z.object({ userId: z.string().min(1) }),
			},
		)
		/** Freezes the Workspace for every Member, then stops its Runs, exactly as the Owner's archive does. */
		.post(
			"/:id/archive",
			async ({ params }) => {
				await archiveWorkspaceAsAdmin(params.id);
				await conversations.stopWorkspace(params.id);
				return { id: params.id, state: "archived" };
			},
			{ params: idParams },
		);
