import type { Conversations } from "@orqestra/conversations";
import {
	archiveProjectAsAdmin,
	listProjectsForAdmin,
	ProjectError,
	transferOwnerAsAdmin,
} from "@orqestra/projects";
import { Elysia } from "elysia";
import { z } from "zod";
import { adminOnly } from "./admin.ts";
import type { SignedIn } from "./app.ts";

const idParams = z.object({ id: z.uuid() });

/** The Admin console's view of every Project: metadata only, never its Brief, Conversations, Files or usage. */
export const adminProjectRoutes = (
	signedIn: SignedIn,
	conversations: Conversations,
) =>
	new Elysia({ prefix: "/admin/projects" })
		.use(signedIn)
		.derive(adminOnly)
		.onError(({ error, status }) => {
			if (!(error instanceof ProjectError)) return;
			const errors = { [error.field]: { code: error.code } };
			// no such Project, or no such User to hand it to
			if (error.code === "not_found") return status(404, { errors });
			// a purge is under way
			if (error.code === "deleting") return status(409, { errors });
			return status(422, { errors });
		})
		.get("/", () => listProjectsForAdmin())
		/** Hands the Project to an existing User; the target need not be a Collaborator yet. */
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
		/** Freezes the Project for every Collaborator, then stops its Runs, exactly as the Owner's archive does. */
		.post(
			"/:id/archive",
			async ({ params }) => {
				await archiveProjectAsAdmin(params.id);
				await conversations.stopProject(params.id);
				return { id: params.id, state: "archived" };
			},
			{ params: idParams },
		);
