import {
	ConversationError,
	type Conversations,
	handoffIssueInput,
	handoffLinkInput,
	handoffParticipant,
	shareInputSchema,
} from "@orqestra/conversations";
import {
	addLink,
	addParticipant,
	createIssue,
	getIssue,
	ISSUE_STATUSES,
	listIssues,
	listLinks,
	removeLink,
	removeParticipant,
	updateIssue,
	WorkspaceError,
} from "@orqestra/workspaces";
import { Elysia } from "elysia";
import { z } from "zod";
import { conversationErrorStatus, workspaceErrorStatus } from "./activity.ts";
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
		// required with a body update; a stale value is refused atomically
		bodyVersion: z.number().int().min(0).optional(),
		// immutable; refused if supplied
		number: z.never().optional(),
	});

const linkInput = handoffLinkInput;

const shareBody = shareInputSchema;
const invitationBody = z.object({
	submissionId: z.string().trim().min(1).max(200),
	agentId: z.string().trim().min(1).max(200),
});

/**
 * The Issue detail after Conversations settles lapsed execution authority explicitly: each invalid root's Run,
 * Timer, Background Call and Subagents stop before the hidden root is left out.
 */
async function issueDetail(
	conversations: Conversations,
	userId: string,
	workspaceId: string,
	issueId: string,
) {
	await conversations.settleIssueExecutions(
		"user",
		userId,
		workspaceId,
		issueId,
	);
	return getIssue("user", userId, workspaceId, issueId);
}

/** The Issues, Comments, Participants, Shares and Links of a Workspace. */
export const issueRoutes = (signedIn: SignedIn, conversations: Conversations) =>
	new Elysia()
		.use(signedIn)
		.derive(signedInOnly)
		.onError(({ error, status }) => {
			// Issue execution and material sharing speak in Conversations' errors too
			if (error instanceof ConversationError)
				return status(conversationErrorStatus(error), {
					errors: { [error.field]: { code: error.code } },
				});
			if (!(error instanceof WorkspaceError)) return;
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
			({ user, params }) =>
				conversations.deleteIssueWithWork(
					"user",
					user.id,
					params.id,
					params.issueId,
				),
			{ params: issueParams },
		)
		.post(
			"/workspaces/:id/issues/:issueId/participants",
			async ({ user, params, body }) => {
				return addParticipant("user", user.id, params.id, params.issueId, body);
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
					commentId: z.coerce.number().int().positive().optional(),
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
			"/workspaces/:id/issues/:issueId/citations",
			async ({ user, params, body }) => {
				await conversations.citeIssueComment(
					user.id,
					params.id,
					params.issueId,
					body,
				);
				return issueDetail(conversations, user.id, params.id, params.issueId);
			},
			{
				params: issueParams,
				body: z.object({
					commentId: z.number().int().positive(),
					text: z.string().trim().min(1).max(20_000),
					bodyVersion: z.number().int().min(0),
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
			({ user, params, body }) =>
				conversations.reviewIssueDeliverable(
					user.id,
					params.id,
					params.issueId,
					params.deliverableId,
					{ bodyVersion: body?.bodyVersion },
				),
			{
				params: issueParams.extend({ deliverableId: z.uuid() }),
				body: z
					.object({ bodyVersion: z.number().int().min(0).optional() })
					.optional(),
			},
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
			"/workspaces/:id/issues/:issueId/invitations",
			({ user, params, body }) =>
				conversations.inviteIssueAgent(
					user.id,
					params.id,
					params.issueId,
					body,
				),
			{ params: issueParams, body: invitationBody },
		)
		.post(
			"/workspaces/:id/shares",
			({ user, params, body }) =>
				conversations.shareIssueMaterial(user.id, params.id, body),
			{ params: idParams, body: shareBody },
		)
		.post(
			"/workspaces/:id/issues/:issueId/shares",
			({ user, params, body }) =>
				conversations.shareIssueMaterial(user.id, params.id, {
					...body,
					issueId: params.issueId,
				}),
			{ params: issueParams, body: shareBody },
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
