import type { Conversations } from "@orqestra/conversations";
import {
	addCollaborator,
	createProject,
	getProject,
	listCollaborators,
	listProjects,
	ProjectError,
	removeCollaborator,
	transferOwner,
	updateCollaboratorRole,
	updateProject,
} from "@orqestra/projects";
import { Elysia } from "elysia";
import { z } from "zod";
import { signedInOnly } from "./admin.ts";
import type { SignedIn } from "./app.ts";

const idParams = z.object({ id: z.uuid() });
const collaboratorParams = idParams.extend({ userId: z.string().min(1) });
const role = z.enum(["editor", "viewer"]);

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
			const errors = { [error.field]: { code: error.code } };
			// not a Collaborator, no such Project, or no User with that email
			if (error.code === "not_found" || error.code === "email_not_found")
				return status(404, { errors });
			// an Editor or Viewer changing membership
			if (error.code === "forbidden") return status(403, { errors });
			if (error.code === "archived") return status(409, { errors });
			return status(422, { errors });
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
		/** Changes the name, description or Brief; the Brief replaces the stored one whole. */
		.patch(
			"/projects/:id",
			async ({ user, params, body }) => updateProject(user.id, params.id, body),
			{
				params: idParams,
				body: z.object({
					name: z.string().optional(),
					description: z.string().optional(),
					brief: z.string().optional(),
				}),
			},
		)
		/** Every Collaborator may see who else is in the Project, and with what role. */
		.get(
			"/projects/:id/collaborators",
			async ({ user, params }) => {
				if (!(await getProject(user.id, params.id)))
					throw new ProjectError("Project not found", "project", "not_found");
				return listCollaborators(params.id);
			},
			{ params: idParams },
		)
		.post(
			"/projects/:id/collaborators",
			async ({ user, params, body }) => {
				await addCollaborator(user.id, params.id, body.email, body.role);
			},
			{
				params: idParams,
				body: z.object({ email: z.email(), role }),
			},
		)
		.patch(
			"/projects/:id/collaborators/:userId",
			async ({ user, params, body }) => {
				await updateCollaboratorRole(
					user.id,
					params.id,
					params.userId,
					body.role,
				);
			},
			{
				params: collaboratorParams,
				body: z.object({ role }),
			},
		)
		.delete(
			"/projects/:id/collaborators/:userId",
			async ({ user, params }) => {
				await removeCollaborator(user.id, params.id, params.userId);
			},
			{ params: collaboratorParams },
		)
		.post(
			"/projects/:id/owner",
			async ({ user, params, body }) => {
				await transferOwner(user.id, params.id, body.userId);
			},
			{
				params: idParams,
				body: z.object({ userId: z.string().min(1) }),
			},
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
