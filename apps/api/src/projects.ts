import {
	type Conversations,
	enqueueProjectPurge,
	summarizeUsage,
} from "@orqestra/conversations";
import {
	addAgentMember,
	addUserMember,
	archiveProject,
	createProject,
	createProjectUpdate,
	createProjectView,
	deleteProjectUpdate,
	deleteProjectView,
	getProject,
	getProjectIssueStats,
	listMembers,
	listProjects,
	listProjectUpdates,
	listProjectViews,
	markDeleting,
	ProjectError,
	removeMember,
	transferOwner,
	unarchiveProject,
	updateMemberRole,
	updateProject,
	updateProjectAgentConfig,
	updateProjectUpdate,
	updateProjectView,
} from "@orqestra/projects";
import { Elysia } from "elysia";
import { z } from "zod";
import { signedInOnly } from "./admin.ts";
import type { SignedIn } from "./app.ts";
import { instant } from "./usage.ts";

const idParams = z.object({ id: z.uuid() });
const viewParams = idParams.extend({ viewId: z.uuid() });
const viewInput = z.object({
	name: z.string(),
	scope: z.enum(["shared", "personal"]),
	config: z.unknown(),
	isDefault: z.boolean().optional(),
});
const viewPatch = z.object({
	name: z.string().optional(),
	config: z.unknown().optional(),
	position: z.number().int().min(0).optional(),
	isDefault: z.boolean().optional(),
});
const memberParams = idParams.extend({
	kind: z.enum(["user", "agent"]),
	actorId: z.string().min(1),
});
const agentConfigParams = idParams.extend({ agentId: z.string().min(1) });
const agentConfigInput = z.object({
	guidance: z.string().max(20_000).optional(),
	runMode: z
		.enum(["plan_first", "ask_sensitive", "auto_until_review"])
		.optional(),
	allowedSkillIds: z.array(z.string()).nullable().optional(),
});
const role = z.enum(["editor", "viewer"]);

const updateQuery = z.object({
	limit: z.coerce.number().int().positive().max(100).optional(),
	cursor: z.string().optional(),
});

const updateParams = idParams.extend({ updateId: z.uuid() });

const updateInput = z.object({
	health: z.enum(["on_track", "at_risk", "off_track"]),
	body: z
		.string()
		.min(1)
		.max(20_000)
		.refine((value) => value.trim().length > 0),
});

const updatePatch = z.object({
	health: z.enum(["on_track", "at_risk", "off_track"]).optional(),
	body: z
		.string()
		.min(1)
		.max(20_000)
		.refine((value) => value.trim().length > 0)
		.optional(),
});

/** A Project's Usage over a range: by the Member who ran each request, or by Model. */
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
			// not a Member, no such Project, or no User with that email
			if (error.code === "not_found" || error.code === "email_not_found")
				return status(404, { errors });
			// an Editor or Viewer changing membership
			if (error.code === "forbidden") return status(403, { errors });
			// archived, only an archived Project may be deleted, a purge is under way, or a Sponsor still has Agents
			if (
				error.code === "archived" ||
				error.code === "not_archived" ||
				error.code === "deleting" ||
				error.code === "sponsor_has_agents"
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
					locale: z.enum(["zh", "en"]).optional(),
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
		 * Freezes the Project for every Member, then stops its Runs: the state first, so a write arriving while the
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
		/** A Project's status updates, newest first, page by page; every Member may read them. */
		.get(
			"/projects/:id/updates",
			({ user, params, query }) =>
				listProjectUpdates(user.id, params.id, query),
			{ params: idParams, query: updateQuery },
		)
		/** Posts a health + Markdown update as the signed-in User; an Owner or Editor of an active Project only. */
		.post(
			"/projects/:id/updates",
			({ user, params, body }) => createProjectUpdate(user.id, params.id, body),
			{ params: idParams, body: updateInput },
		)
		/** Edits a Project Update's health or body; only its creator, while they may write to an active Project. */
		.patch(
			"/projects/:id/updates/:updateId",
			({ user, params, body }) =>
				updateProjectUpdate(user.id, params.id, params.updateId, body),
			{ params: updateParams, body: updatePatch },
		)
		/** Deletes a Project Update; only its creator, while they may write to an active Project. */
		.delete(
			"/projects/:id/updates/:updateId",
			({ user, params }) =>
				deleteProjectUpdate(user.id, params.id, params.updateId),
			{ params: updateParams },
		)
		/** The Project's shared views and the caller's personal ones; any Member may read them. */
		.get(
			"/projects/:id/views",
			({ user, params }) => listProjectViews(user.id, params.id),
			{ params: idParams },
		)
		/** Saves a shared view (Owner or Editor) or a personal one (any Member). */
		.post(
			"/projects/:id/views",
			({ user, params, body }) => createProjectView(user.id, params.id, body),
			{ params: idParams, body: viewInput },
		)
		.patch(
			"/projects/:id/views/:viewId",
			({ user, params, body }) =>
				updateProjectView(user.id, params.id, params.viewId, body),
			{ params: viewParams, body: viewPatch },
		)
		.delete(
			"/projects/:id/views/:viewId",
			({ user, params }) =>
				deleteProjectView(user.id, params.id, params.viewId),
			{ params: viewParams },
		)
		/** Exact Issue counts by Status type for the Overview; any Member may read them. */
		.get(
			"/projects/:id/stats",
			async ({ user, params }) => ({
				issues: await getProjectIssueStats(user.id, params.id),
			}),
			{ params: idParams },
		)
		/** Every Member may see who else is in the Project, with their role and, for an Agent, its Sponsor. */
		.get(
			"/projects/:id/members",
			async ({ user, params }) => {
				if (!(await getProject(user.id, params.id)))
					throw new ProjectError("Project not found", "project", "not_found");
				return listMembers(params.id);
			},
			{ params: idParams },
		)
		/**
		 * The Owner adds a User by email or an Agent Definition by id. An Agent must be pickable, and its Sponsor an
		 * Owner or Editor Member; the Sponsor defaults to the caller.
		 */
		.post(
			"/projects/:id/members",
			async ({ user, params, body }) => {
				// the Owner check comes first, so a non-Owner learns nothing about an Agent it names
				const project = await getProject(user.id, params.id);
				if (!project)
					throw new ProjectError("Project not found", "project", "not_found");
				if (project.myRole !== "owner")
					throw new ProjectError(
						"Only the Owner may change Members",
						"project",
						"forbidden",
					);
				if (body.kind === "user") {
					await addUserMember(user.id, params.id, {
						email: body.email,
						role: body.role,
					});
					return;
				}
				const agents = await conversations.agentOptions();
				const agent = agents.find((option) => option.id === body.agentId);
				if (!agent)
					throw new ProjectError("Agent not found", "agentId", "not_found");
				if (!agent.pickable)
					throw new ProjectError(
						"This Agent cannot be added to a Project",
						"agentId",
						"agent_not_pickable",
					);
				await addAgentMember(user.id, params.id, {
					agentId: body.agentId,
					role: body.role,
					sponsorUserId: body.sponsorUserId,
				});
			},
			{
				params: idParams,
				body: z.discriminatedUnion("kind", [
					z.object({
						kind: z.literal("user"),
						email: z.email(),
						role,
					}),
					z.object({
						kind: z.literal("agent"),
						agentId: z.string().min(1),
						role,
						sponsorUserId: z.string().min(1).optional(),
					}),
				]),
			},
		)
		/** The Agent Member's Project config; any Member may read it, Owner/Editor saves it. */
		.get(
			"/projects/:id/agents/:agentId/config",
			({ user, params }) =>
				conversations.projectAgentConfig(user.id, params.id, params.agentId),
			{ params: agentConfigParams },
		)
		.put(
			"/projects/:id/agents/:agentId/config",
			({ user, params, body }) =>
				updateProjectAgentConfig(user.id, params.id, params.agentId, body),
			{ params: agentConfigParams, body: agentConfigInput },
		)
		.patch(
			"/projects/:id/members/:kind/:actorId",
			async ({ user, params, body }) => {
				await updateMemberRole(user.id, params.id, {
					actorKind: params.kind,
					actorId: params.actorId,
					role: body.role,
				});
			},
			{
				params: memberParams,
				body: z.object({ role }),
			},
		)
		.delete(
			"/projects/:id/members/:kind/:actorId",
			async ({ user, params }) => {
				await removeMember(user.id, params.id, {
					actorKind: params.kind,
					actorId: params.actorId,
				});
				// an Agent's comment conversations stop; none is not an error
				if (params.kind === "agent")
					await conversations.detachAgent(params.id, params.actorId);
			},
			{ params: memberParams },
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
			({ user, params }) =>
				conversations.listProjectConversations(user.id, params.id),
			{ params: idParams },
		)
		/** A private Conversation about the Project, with one of its Agent Members; the caller may have many. */
		.post(
			"/projects/:id/conversations",
			({ user, params, body }) =>
				conversations.createProjectConversation(user.id, params.id, body),
			{
				params: idParams,
				body: z.object({ agentId: z.string().min(1) }),
			},
		)
		/** Every Member, a Viewer too, reads the Project's Usage over a range. */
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
