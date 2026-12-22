import {
	ConversationError,
	type Conversations,
	handoffInputSchema,
	handoffIssueInput,
	handoffLinkInput,
	handoffParticipant,
} from "@orqestra/conversations";
import {
	addLink,
	addParticipant,
	createIssue,
	deleteIssue,
	getIssue,
	ISSUE_STATUSES,
	listIssues,
	listLinks,
	removeLink,
	removeParticipant,
	requireIssueDeletion,
	updateIssue,
	WorkspaceError,
} from "@orqestra/workspaces";
import { Elysia } from "elysia";
import { z } from "zod";
import { workspaceErrorStatus } from "./activity.ts";
import { signedInOnly } from "./admin.ts";
import type { SignedIn } from "./app.ts";

const idParams = z.object({ id: z.uuid() });
const issueParams = idParams.extend({ issueId: z.uuid() });
const actor = z.enum(["user", "agent"]);
const issueStatusValues = z.enum(ISSUE_STATUSES);
/** Validated through the single list of Statuses, keeping the domain's error code for an unknown value. */
const issueStatus = z.string().transform((value) => {
	const parsed = issueStatusValues.safeParse(value);
	if (!parsed.success)
		throw new WorkspaceError(
			"The status must be open or closed",
			"status",
			"invalid_status",
		);
	return parsed.data;
});
const limit = z.coerce.number().int().positive().max(100).optional();
const participant = handoffParticipant;

const issueQuery = z.object({
	status: issueStatus.optional(),
	participantKind: actor.optional(),
	participantId: z.string().min(1).optional(),
	q: z.string().optional(),
	cursor: z.string().optional(),
	limit,
});

const issueInput = handoffIssueInput.extend({
	// allocated by the server; refused if supplied
	number: z.never().optional(),
});

const issuePatch = handoffIssueInput
	.pick({ title: true, body: true, status: true })
	.partial()
	.extend({
		// immutable; refused if supplied
		number: z.never().optional(),
	});

const linkInput = handoffLinkInput;

const handoffBody = handoffInputSchema;

/**
 * The Issue detail after Conversations settles lapsed execution authority through its own revocation path:
 * each invalid root's Run, Timer, Background Call and Subagents stop before the hidden root is left out.
 */
async function issueDetail(
	conversations: Conversations,
	userId: string,
	workspaceId: string,
	issueId: string,
) {
	await conversations.listIssueComments("user", userId, workspaceId, issueId, {
		limit: 1,
	});
	return getIssue("user", userId, workspaceId, issueId);
}

/** The Issues, Comments, Participants, Handoffs and Links of a Workspace. */
export const issueRoutes = (signedIn: SignedIn, conversations: Conversations) =>
	new Elysia()
		.use(signedIn)
		.derive(signedInOnly)
		.onError(({ error, status }) => {
			// Issue execution and handoff speak in Conversations' errors too
			if (error instanceof ConversationError)
				return status(
					error.code === "not_found"
						? 404
						: error.code === "forbidden"
							? 403
							: error.code === "archived" ||
									error.code === "active_work" ||
									error.code === "issue_closed"
								? 409
								: 422,
					{ errors: { [error.field]: { code: error.code } } },
				);
			if (!(error instanceof WorkspaceError)) return;
			if (error.code === "active_work" || error.code === "issue_closed")
				return status(409, {
					errors: { [error.field]: { code: error.code } },
				});
			return status(workspaceErrorStatus(error), {
				errors: { [error.field]: { code: error.code } },
			});
		})
		.get(
			"/workspaces/:id/issues",
			({ user, params, query }) =>
				listIssues("user", user.id, params.id, query),
			{ params: idParams, query: issueQuery },
		)
		.post(
			"/workspaces/:id/issues",
			async ({ user, params, body }) => {
				const issue = await createIssue("user", user.id, params.id, body);
				return getIssue("user", user.id, params.id, issue.id);
			},
			{ params: idParams, body: issueInput },
		)
		.get(
			"/workspaces/:id/issues/:issueId",
			({ user, params }) =>
				issueDetail(conversations, user.id, params.id, params.issueId),
			{ params: issueParams },
		)
		.patch(
			"/workspaces/:id/issues/:issueId",
			async ({ user, params, body }) => {
				await updateIssue("user", user.id, params.id, params.issueId, body);
				return issueDetail(conversations, user.id, params.id, params.issueId);
			},
			{ params: issueParams, body: issuePatch },
		)
		.delete(
			"/workspaces/:id/issues/:issueId",
			async ({ user, params }) => {
				// check permission before stopping work, so a refused delete changes nothing; then let
				// Conversations stop its Runs, Timers, Background Calls and Subagents before the rows go
				await requireIssueDeletion("user", user.id, params.id, params.issueId);
				await conversations.stopIssueWork(params.id, params.issueId);
				return deleteIssue("user", user.id, params.id, params.issueId);
			},
			{ params: issueParams },
		)
		.post(
			"/workspaces/:id/issues/:issueId/participants",
			async ({ user, params, body }) => {
				return addParticipant(
					"user",
					user.id,
					params.id,
					params.issueId,
					body,
				);
			},
			{ params: issueParams, body: participant },
		)
		.delete(
			"/workspaces/:id/issues/:issueId/participants/:actorKind/:actorId",
			({ user, params }) =>
				removeParticipant("user", user.id, params.id, params.issueId, {
					actorKind: params.actorKind,
					actorId: params.actorId,
				}),
			{
				params: issueParams.extend({
					actorKind: actor,
					actorId: z.string().min(1),
				}),
			},
		)
		.get(
			"/workspaces/:id/issues/:issueId/comments",
			({ user, params, query }) =>
				conversations.listIssueComments(
					"user",
					user.id,
					params.id,
					params.issueId,
					query,
				),
			{
				params: issueParams,
				query: z.object({
					cursor: z.string().optional(),
					limit: z.coerce.number().int().positive().max(100).optional(),
				}),
			},
		)
		.post(
			"/workspaces/:id/issues/:issueId/comments",
			({ user, params, body }) =>
				conversations.sendIssueComment(
					"user",
					user.id,
					params.id,
					params.issueId,
					body,
				),
			{
				params: issueParams,
				body: z.object({
					text: z.string().trim().min(1).max(20_000),
					replyToId: z.number().int().positive().optional(),
					mentions: z.array(participant).max(100).optional(),
					attachments: z.array(z.string()).max(20).optional(),
				}),
			},
		)
		.post(
			"/workspaces/:id/issues/:issueId/questions/:questionId/answer",
			({ user, params, body }) =>
				conversations.answerIssueQuestion(
					user.id,
					params.id,
					params.issueId,
					params.questionId,
					body,
				),
			{
				params: issueParams.extend({ questionId: z.uuid() }),
				body: z.object({
					text: z.string().trim().min(1).max(20_000),
					attachments: z.array(z.string()).max(20).optional(),
					agentId: z.string().min(1).optional(),
					conversationId: z.uuid().optional(),
				}),
			},
		)
		.post(
			"/workspaces/:id/issues/:issueId/deliverables/:deliverableId/review",
			({ user, params }) =>
				conversations.reviewIssueDeliverable(
					user.id,
					params.id,
					params.issueId,
					params.deliverableId,
				),
			{ params: issueParams.extend({ deliverableId: z.uuid() }) },
		)
		.post(
			"/workspaces/:id/issues/:issueId/stop",
			async ({ user, params }) => ({
				stopped: await conversations.stopIssueExecutions(
					user.id,
					params.id,
					params.issueId,
				),
			}),
			{ params: issueParams },
		)
		.post(
			"/workspaces/:id/issues/:issueId/executions/:conversationId/stop",
			async ({ user, params }) => ({
				stopped: await conversations.stopIssueExecution(
					user.id,
					params.id,
					params.issueId,
					params.conversationId,
				),
			}),
			{ params: issueParams.extend({ conversationId: z.uuid() }) },
		)
		.post(
			"/workspaces/:id/handoffs",
			({ user, params, body }) =>
				conversations.handoff("user", user.id, params.id, body),
			{ params: idParams, body: handoffBody },
		)
		.post(
			"/workspaces/:id/issues/:issueId/handoffs",
			({ user, params, body }) =>
				conversations.handoff("user", user.id, params.id, {
					...body,
					issueId: params.issueId,
				}),
			{ params: issueParams, body: handoffBody },
		)
		.get(
			"/workspaces/:id/links",
			({ user, params, query }) => listLinks("user", user.id, params.id, query),
			{
				params: idParams,
				query: z.object({
					subjectKind: z.enum(["issue"]),
					subjectId: z.string().min(1),
				}),
			},
		)
		.post(
			"/workspaces/:id/links",
			({ user, params, query, body }) =>
				addLink("user", user.id, params.id, {
					subjectKind: query.subjectKind,
					subjectId: query.subjectId,
					...body,
				}),
			{
				params: idParams,
				query: z.object({
					subjectKind: z.enum(["issue"]),
					subjectId: z.string().min(1),
				}),
				body: linkInput,
			},
		)
		.delete(
			"/workspaces/:id/links/:linkId",
			({ user, params }) =>
				removeLink("user", user.id, params.id, params.linkId),
			{ params: idParams.extend({ linkId: z.uuid() }) },
		)
		.post(
			"/workspaces/:id/issues/:issueId/links",
			({ user, params, body }) =>
				addLink("user", user.id, params.id, {
					subjectKind: "issue",
					subjectId: params.issueId,
					...body,
				}),
			{ params: issueParams, body: linkInput },
		);
