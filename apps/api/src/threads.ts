import type { Conversations } from "@orqestra/conversations";
import { listActivity, ProjectError } from "@orqestra/projects";
import { Elysia } from "elysia";
import { z } from "zod";
import { signedInOnly } from "./admin.ts";
import type { SignedIn } from "./app.ts";

const idParams = z.object({ id: z.uuid() });
const threadParams = idParams.extend({ threadId: z.uuid() });
const actor = z.enum(["user", "agent"]);

/** `?unread=true` before the query parser turns it into a boolean. */
const unread = z.enum(["true", "false"]).transform((value) => value === "true");

const threadListQuery = z.object({
	visibility: z.enum(["project", "private"]).optional(),
	agentId: z.string().min(1).optional(),
	issueId: z.uuid().optional(),
	participantKind: actor.optional(),
	participantId: z.string().min(1).optional(),
	/** Only the Threads the caller takes part in; computed from the signed-in User, never named by the client. */
	involving: unread.optional(),
	unread: unread.optional(),
	q: z.string().optional(),
	cursor: z.string().optional(),
	limit: z.coerce.number().int().positive().max(100).optional(),
});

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

/** The Thread routes of a Project: create, list, open, change, delete, participants, read state and links. */
export const threadRoutes = (
	signedIn: SignedIn,
	conversations: Conversations,
) =>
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
			"/projects/:id/threads",
			({ user, params, query }) => {
				const { involving, ...filters } = query;
				return conversations.listThreads("user", user.id, params.id, {
					...filters,
					...(involving ? { involvingKind: "user", involvingId: user.id } : {}),
				});
			},
			{ params: idParams, query: threadListQuery },
		)
		.post(
			"/projects/:id/threads",
			({ user, params, body }) =>
				conversations.createThread("user", user.id, params.id, body),
			{
				params: idParams,
				body: z.object({
					title: z.string().max(200).optional(),
					visibility: z.enum(["project", "private"]),
					agentId: z.string().min(1).optional(),
					participantIds: z.array(z.string().min(1)).max(100).optional(),
					issueId: z.uuid().optional(),
				}),
			},
		)
		.get(
			"/projects/:id/threads/:threadId",
			({ user, params }) =>
				conversations.getThread("user", user.id, params.id, params.threadId),
			{ params: threadParams },
		)
		.post(
			"/projects/:id/threads/:threadId/participants",
			({ user, params, body }) =>
				conversations.addThreadParticipant(
					"user",
					user.id,
					params.id,
					params.threadId,
					body,
				),
			{
				params: threadParams,
				body: z.object({
					actorKind: actor,
					actorId: z.string().min(1),
				}),
			},
		)
		.delete(
			"/projects/:id/threads/:threadId/participants/:actorKind/:actorId",
			({ user, params }) =>
				conversations.removeThreadParticipant(
					"user",
					user.id,
					params.id,
					params.threadId,
					{ actorKind: params.actorKind, actorId: params.actorId },
				),
			{
				params: threadParams.extend({
					actorKind: actor,
					actorId: z.string().min(1),
				}),
			},
		)
		.patch(
			"/projects/:id/threads/:threadId",
			({ user, params, body }) =>
				conversations.updateThread(
					"user",
					user.id,
					params.id,
					params.threadId,
					body,
				),
			{
				params: threadParams,
				body: z.object({
					title: z.string().max(200).optional(),
					visibility: z.enum(["project", "private"]).optional(),
				}),
			},
		)
		.delete(
			"/projects/:id/threads/:threadId",
			({ user, params }) =>
				conversations.deleteThread("user", user.id, params.id, params.threadId),
			{ params: threadParams },
		)
		.post(
			"/projects/:id/threads/:threadId/read",
			({ user, params, body }) =>
				conversations.markThreadRead(
					user.id,
					params.threadId,
					body.lastReadMessageId,
				),
			{
				params: threadParams,
				body: z.object({
					lastReadMessageId: z.number().int().nonnegative(),
				}),
			},
		)
		.post(
			"/projects/:id/threads/:threadId/link",
			({ user, params, body }) =>
				conversations.linkThread("user", user.id, params.id, params.threadId, {
					issueId: body.issueId,
				}),
			{
				params: threadParams,
				body: z.object({ issueId: z.uuid() }),
			},
		)
		.post(
			"/projects/:id/threads/:threadId/unlink",
			({ user, params }) =>
				conversations.unlinkThread("user", user.id, params.id, params.threadId),
			{ params: threadParams },
		)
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
