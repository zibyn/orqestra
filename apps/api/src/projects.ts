import {
	type Conversations,
	enqueueProjectPurge,
	summarizeUsage,
} from "@orqestra/conversations";
import {
	addCollaborator,
	archiveProject,
	createProject,
	getProject,
	listCollaborators,
	listProjects,
	markDeleting,
	ProjectError,
	removeCollaborator,
	transferOwner,
	unarchiveProject,
	updateCollaboratorRole,
	updateProject,
} from "@orqestra/projects";
import { Elysia } from "elysia";
import { z } from "zod";
import { signedInOnly } from "./admin.ts";
import type { SignedIn } from "./app.ts";
import { instant } from "./usage.ts";

const idParams = z.object({ id: z.uuid() });
const collaboratorParams = idParams.extend({ userId: z.string().min(1) });
const role = z.enum(["editor", "viewer"]);

/** A Project's Usage over a range: by the Collaborator who ran each request, or by Model. */
const projectUsageQuery = z.object({
	from: instant,
	to: instant,
	group: z.enum(["user", "model"]).default("user"),
});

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
			// archived, or only an archived Project may be deleted, or a purge is under way
			if (
				error.code === "archived" ||
				error.code === "not_archived" ||
				error.code === "deleting"
			)
				return status(409, { errors });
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
					name: z.string().max(100).optional(),
					description: z.string().max(500).optional(),
					brief: z.string().max(20_000).optional(),
				}),
			},
		)
		/**
		 * Freezes the Project for every Collaborator, then stops its Runs: the state first, so a write arriving while the
		 * stops go out is already refused, and the Conversations stay readable.
		 */
		.post(
			"/projects/:id/archive",
			async ({ user, params }) => {
				await archiveProject(user.id, params.id);
				await conversations.stopProject(params.id);
				return { id: params.id, state: "archived" };
			},
			{ params: idParams },
		)
		/** Returns an archived Project to active; it starts nothing by itself. */
		.post(
			"/projects/:id/unarchive",
			async ({ user, params }) => {
				await unarchiveProject(user.id, params.id);
				return { id: params.id, state: "active" };
			},
			{ params: idParams },
		)
		/**
		 * Permanently deletes only an archived Project: marks it deleting, so it leaves every list at once and refuses
		 * all reads and writes, then queues the idempotent purge. Answers 202 while the purge runs in the background.
		 */
		.delete(
			"/projects/:id",
			async ({ user, params, status }) => {
				await markDeleting(user.id, params.id);
				await enqueueProjectPurge(params.id);
				return status(202, { id: params.id, state: "deleting" });
			},
			{ params: idParams },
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
		)
		/** Every Collaborator, a Viewer too, reads the Project's Usage over a range. */
		.get(
			"/projects/:id/usage",
			async ({ user, params, query }) => {
				if (!(await getProject(user.id, params.id)))
					throw new ProjectError("Project not found", "project", "not_found");
				const rows = await summarizeUsage({ ...query, project: params.id });
				const totals = {
					requests: 0,
					inputTokens: 0,
					outputTokens: 0,
					cacheReadTokens: 0,
					cacheWriteTokens: 0,
					cost: 0,
				};
				for (const row of rows) {
					totals.requests += row.requests;
					totals.inputTokens += row.inputTokens;
					totals.outputTokens += row.outputTokens;
					totals.cacheReadTokens += row.cacheReadTokens;
					totals.cacheWriteTokens += row.cacheWriteTokens;
					totals.cost += row.cost;
				}
				return { rows, totals };
			},
			{ params: idParams, query: projectUsageQuery },
		);
