import type { Conversations } from "@orqestra/conversations";
import {
	createProject,
	getProject,
	listProjects,
	ProjectError,
} from "@orqestra/projects";
import { Elysia } from "elysia";
import { z } from "zod";
import { signedInOnly } from "./admin.ts";
import type { SignedIn } from "./app.ts";

const idParams = z.object({ id: z.uuid() });
export const projectNotFound = {
	errors: { project: { code: "not_found" } },
} as const;

/** What a User does with their Projects; one they do not take part in reads as not found. */
export const projectRoutes = (
	signedIn: SignedIn,
	conversations: Conversations,
) =>
	new Elysia()
		.use(signedIn)
		.derive(signedInOnly)
		.onError(({ error, status }) => {
			if (!(error instanceof ProjectError)) return;
			// not a Collaborator, or no such Project: never say which, so its existence does not leak
			if (error.code === "not_found") return status(404, projectNotFound);
			return status(422, {
				errors: { [error.field]: { code: error.code } },
			});
		})
		.get("/projects", ({ user }) => listProjects(user.id))
		.post(
			"/projects",
			async ({ user, body }) => ({
				id: await createProject(user.id, body),
			}),
			{
				body: z.object({
					name: z.string().trim().min(1).max(100),
					description: z.string().max(500).optional(),
				}),
			},
		)
		.get(
			"/projects/:id",
			async ({ user, params }) => {
				const project = await getProject(user.id, params.id);
				if (!project)
					throw new ProjectError("Project not found", "project", "not_found");
				return project;
			},
			{ params: idParams },
		)
		.get(
			"/projects/:id/conversations",
			async ({ user, params }) => {
				const project = await conversations.listProject(user.id, params.id);
				if (!project)
					throw new ProjectError("Project not found", "project", "not_found");
				return project;
			},
			{ params: idParams },
		);
