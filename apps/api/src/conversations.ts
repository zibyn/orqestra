import { thinkingLevel } from "@orqestra/agents/shared";
import {
	ConversationError,
	type Conversations,
	spendingLimitStatus,
} from "@orqestra/conversations";
import { listProjects, ProjectError } from "@orqestra/projects";
import { Elysia } from "elysia";
import { z } from "zod";
import { signedInOnly } from "./admin.ts";
import type { SignedIn } from "./app.ts";

const idParams = z.object({ id: z.uuid() });
export const notFound = {
	errors: { conversation: { code: "not_found" } },
} as const;

/** A Project Thread as the Conversation list shows it, beside the personal Conversations. */
async function projectThreads(conversations: Conversations, userId: string) {
	const rows: Record<string, unknown>[] = [];
	for (const project of await listProjects(userId)) {
		const page = await conversations.listThreads("user", userId, project.id, {
			limit: 100,
		});
		for (const thread of page.items)
			rows.push({
				id: thread.id,
				title: thread.title,
				projectId: project.id,
				projectName: project.name,
				visibility: thread.visibility,
				agentId: thread.agentId,
				agent: thread.agent,
				participants: thread.participants,
				issueId: thread.issueId,
				issueTitle: thread.issue?.title ?? null,
				unreadCount: thread.unreadCount,
			});
	}
	return rows;
}

/** Everything a User does with their Conversations; another User's reads as not found. */
export const conversationRoutes = (
	signedIn: SignedIn,
	conversations: Conversations,
) =>
	new Elysia()
		.use(signedIn)
		.derive(signedInOnly)
		.onError(({ error, status }) => {
			if (!(error instanceof ConversationError)) return;
			// sent to a Conversation that is not the User's, or one in a Project they are not in
			if (error.code === "not_found") return status(404, notFound);
			// a Viewer, or an archived Project
			if (error.code === "forbidden" || error.code === "archived")
				return status(error.code === "forbidden" ? 403 : 409, {
					errors: { [error.field]: { code: error.code } },
				});
			return status(422, {
				errors: { [error.field]: { code: error.code } },
			});
		})
		.get("/agent-options", () => conversations.agentOptions())
		.get("/model-options", () => conversations.modelOptions())
		.get("/conversations", async ({ user }) => [
			...(await conversations.list(user.id)),
			...(await projectThreads(conversations, user.id)),
		])
		/** An empty Conversation to upload attachments into before its first message. */
		.post(
			"/conversations",
			async ({ user, body }) => {
				if (body.incognito && (body.projectId || body.threadId))
					throw new ConversationError(
						"A Project Conversation cannot be Incognito",
						"incognito",
						"incognito_project",
					);
				if (body.threadId)
					return {
						id: await conversations.start(user.id, body.agentId, {
							threadId: body.threadId,
						}),
					};
				// a Thread created with its visibility, Issue or access list is made whole or not at all
				if (
					body.projectId &&
					(body.visibility !== undefined ||
						body.issueId !== undefined ||
						body.participantIds?.length)
				) {
					if (body.participantIds?.length && body.visibility !== "private")
						throw new ConversationError(
							"A project Thread has no participant list",
							"participantIds",
							"thread_not_private",
						);
					return {
						id: (
							await conversations.createThread(
								"user",
								user.id,
								body.projectId,
								{
									visibility: body.visibility ?? "project",
									agentId: body.agentId,
									participantIds: body.participantIds,
									issueId: body.issueId,
								},
							)
						).id,
					};
				}
				return {
					id: await conversations.start(user.id, body.agentId, {
						incognito: body.incognito,
						projectId: body.projectId,
					}),
				};
			},
			{
				body: z.object({
					agentId: z.string(),
					incognito: z.boolean(),
					projectId: z.uuid().optional(),
					threadId: z.uuid().optional(),
					issueId: z.uuid().optional(),
					visibility: z.enum(["project", "private"]).optional(),
					participantIds: z.array(z.string().min(1)).max(100).optional(),
				}),
			},
		)
		.get(
			"/conversations/:id",
			async ({ user, params, status }) => {
				const view = await conversations.get(user.id, params.id);
				if (!view) return status(404, notFound);
				if (!view.project) return view;
				// a Project row exposes its Thread shape; a Subagent's Conversation has none
				try {
					const thread = await conversations.getThread(
						"user",
						user.id,
						view.project.id,
						params.id,
					);
					return {
						...view,
						visibility: thread.visibility,
						participants: thread.participants,
						issueId: thread.issueId,
						issueTitle: thread.issue?.title ?? null,
						unreadCount: thread.unreadCount,
					};
				} catch (error) {
					if (error instanceof ProjectError && error.code === "not_found")
						return view;
					throw error;
				}
			},
			{ params: idParams },
		)
		.patch(
			"/conversations/:id",
			async ({ user, params, body, status }) => {
				if (!(await conversations.rename(user.id, params.id, body.title)))
					return status(404, notFound);
			},
			{
				params: idParams,
				body: z.object({ title: z.string().trim().min(1).max(100) }),
			},
		)
		.delete(
			"/conversations/:id",
			async ({ user, params, status }) => {
				if (!(await conversations.delete(user.id, params.id)))
					return status(404, notFound);
			},
			{ params: idParams },
		)
		/** This month's Spending Limit of the User, for the banner that disables sending once it is used up; null without one. */
		.get("/spending-limit", async ({ user }) => ({
			status: await spendingLimitStatus(user.id),
		}))
		/**
		 * Puts a message in the Conversation's Inbox, starting one when there is no conversationId; returns its id.
		 * Refused once the User's Spending Limit is used up, whatever the composer shows.
		 */
		.post(
			"/messages",
			async ({ user, body }) => ({
				conversationId: await conversations.send(user.id, body),
			}),
			{
				body: z.object({
					conversationId: z.uuid().optional(),
					/** The Thread, as the newer name for `conversationId`. */
					threadId: z.uuid().optional(),
					agentId: z.string().optional(),
					text: z.string().trim().min(1),
					model: z.string().optional(),
					thinking: thinkingLevel.optional(),
					// names the uploads route answered
					attachments: z.array(z.string()).max(20).optional(),
					incognito: z.boolean().optional(),
					// starts the Conversation in a Project
					projectId: z.uuid().optional(),
					/** Who the message names; a User gets Attention, an Agent is woken. */
					mentions: z
						.array(
							z.object({
								actorKind: z.enum(["user", "agent"]),
								actorId: z.string().min(1),
							}),
						)
						.max(100)
						.optional(),
					/** Ask an Agent in the Thread to reply; the default is a comment that wakes nobody. */
					wakeAgent: z.boolean().optional(),
					/** The Issues and Project Files a private Project Conversation's message references. */
					references: z
						.object({
							issueIds: z.array(z.uuid()).max(100).optional(),
							fileIds: z.array(z.uuid()).max(100).optional(),
						})
						.optional(),
				}),
			},
		)
		.post(
			"/conversations/:id/stop",
			async ({ user, params, status }) => {
				if (!(await conversations.stop(user.id, params.id)))
					return status(404, notFound);
			},
			{ params: idParams },
		)
		.post(
			"/conversations/:id/retry",
			async ({ user, params, status }) => {
				if (!(await conversations.retry(user.id, params.id)))
					return status(404, notFound);
			},
			{ params: idParams },
		)
		/** Cancels the Timer the Agent set. */
		.delete(
			"/conversations/:id/timer",
			async ({ user, params, status }) => {
				if (!(await conversations.cancelTimer(user.id, params.id)))
					return status(404, notFound);
			},
			{ params: idParams },
		)
		/** Cancels the Background Call of one of the Agent's Tool calls in the Conversation, a Subagent's included. */
		.delete(
			"/conversations/:id/background-calls/:toolCallId",
			async ({ user, params, status }) => {
				if (
					!(await conversations.cancelBackgroundCall(
						user.id,
						params.id,
						params.toolCallId,
					))
				)
					return status(404, notFound);
			},
			{ params: idParams.extend({ toolCallId: z.string().min(1) }) },
		)
		/** The User opened the Conversation: it is no longer Unread. */
		.post(
			"/conversations/:id/seen",
			async ({ user, params, status }) => {
				if (!(await conversations.seen(user.id, params.id)))
					return status(404, notFound);
			},
			{ params: idParams },
		)
		/** Reverses the Memory change of one of the Agent's Tool calls in the Conversation. */
		.post(
			"/conversations/:id/memory-undo",
			async ({ user, params, body, status }) => {
				const { error } = await conversations.undoMemory(
					user.id,
					params.id,
					body.toolCallId,
				);
				if (error === "not_found") return status(404, notFound);
				if (error)
					return status(422, { errors: { toolCallId: { code: error } } });
			},
			{ params: idParams, body: z.object({ toolCallId: z.string().min(1) }) },
		)
		/** A Subagent's transcript, by its Conversation's id. */
		.get(
			"/subagents/:id",
			async ({ user, params, status }) =>
				(await conversations.subagentTranscript(user.id, params.id)) ??
				status(404, notFound),
			{ params: idParams },
		)
		.post(
			"/subagents/:id/stop",
			async ({ user, params, status }) => {
				if (!(await conversations.stopSubagent(user.id, params.id)))
					return status(404, notFound);
			},
			{ params: idParams },
		);
