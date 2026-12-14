import { listActivity, ProjectError } from "@orqestra/projects";
import { Elysia } from "elysia";
import { z } from "zod";
import { signedInOnly } from "./admin.ts";
import type { SignedIn } from "./app.ts";

const idParams = z.object({ id: z.uuid() });

/** Maps a Project error onto the api's `{ errors: { field: { code } } }` body. */
export function projectErrorStatus(error: ProjectError): number {
	if (error.code === "not_found" || error.code === "private_thread") return 404;
	if (error.code === "forbidden") return 403;
	if (
		error.code === "archived" ||
		error.code === "deleting" ||
		error.code === "status_in_use" ||
		error.code === "field_in_use" ||
		error.code === "issue_type_in_use" ||
		error.code === "sponsor_has_agents"
	)
		return 409;
	// everything else the API can answer is a refused input: a malformed value, a viewer's write or an archived Project
	return 422;
}

/** A Project's Activity: its events, newest first, for any Member. */
export const activityRoutes = (signedIn: SignedIn) =>
	new Elysia()
		.use(signedIn)
		.derive(signedInOnly)
		.onError(({ error, status }) => {
			if (!(error instanceof ProjectError)) return;
			return status(projectErrorStatus(error), {
				errors: { [error.field]: { code: error.code } },
			});
		})
		.get(
			"/projects/:id/activity",
			({ user, params, query }) =>
				listActivity("user", user.id, params.id, query),
			{
				params: idParams,
				query: z.object({
					subjectKind: z.enum(["thread", "issue", "link", "member"]).optional(),
					subjectId: z.string().min(1).optional(),
					cursor: z.string().optional(),
					limit: z.coerce.number().int().positive().max(100).optional(),
				}),
			},
		);
