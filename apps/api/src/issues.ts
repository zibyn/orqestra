import { ConversationError, type Conversations } from "@orqestra/conversations";
import {
	addLink,
	addParticipant,
	attachField,
	createField,
	createIssue,
	createIssueType,
	deleteField,
	deleteIssue,
	deleteIssueType,
	detachField,
	getIssue,
	type IssueStatus,
	listFields,
	listIssues,
	listIssueTypes,
	listLinks,
	listTypeFields,
	recordAssignedAttention,
	removeLink,
	removeParticipant,
	updateField,
	updateIssue,
	updateIssueType,
	WorkspaceError,
} from "@orqestra/workspaces";
import { Elysia } from "elysia";
import { z } from "zod";
import { workspaceErrorStatus } from "./activity.ts";
import { signedInOnly } from "./admin.ts";
import type { SignedIn } from "./app.ts";

const idParams = z.object({ id: z.uuid() });
const typeParams = idParams.extend({ typeId: z.uuid() });
const fieldParams = idParams.extend({ fieldId: z.uuid() });
const issueParams = idParams.extend({ issueId: z.uuid() });
const actor = z.enum(["user", "agent"]);
const issueStatus = z.string() as unknown as z.ZodType<IssueStatus>;
const fieldType = z.enum([
	"text",
	"number",
	"select",
	"multi_select",
	"date",
	"person",
	"url",
	"checkbox",
]);
const limit = z.coerce.number().int().positive().max(100).optional();
const participant = z.object({
	actorKind: actor,
	actorId: z.string().min(1),
});

const issueQuery = z.object({
	typeId: z.uuid().optional(),
	status: issueStatus.optional(),
	participantKind: actor.optional(),
	participantId: z.string().min(1).optional(),
	q: z.string().optional(),
	cursor: z.string().optional(),
	limit,
});

const issueInput = z.object({
	// allocated by the server; refused if supplied
	number: z.never().optional(),
	typeId: z.uuid().optional(),
	title: z.string().trim().min(1).max(200),
	body: z.string().max(20_000).optional(),
	status: issueStatus.optional(),
	participantIds: z.array(participant).max(100).optional(),
	fields: z.record(z.string(), z.unknown()).optional(),
});

const issuePatch = z.object({
	// immutable; refused if supplied
	number: z.never().optional(),
	typeId: z.uuid().optional(),
	title: z.string().trim().min(1).max(200).optional(),
	body: z.string().max(20_000).optional(),
	status: issueStatus.optional(),
	fields: z.record(z.string(), z.unknown()).optional(),
});

const linkInput = z.object({
	url: z.string().trim().min(1),
	title: z.string().max(200).optional(),
});

/** The Issues, Issue Types, Fields and Links of a Workspace. */
export const issueRoutes = (signedIn: SignedIn, conversations: Conversations) =>
	new Elysia()
		.use(signedIn)
		.derive(signedInOnly)
		.onError(({ error, status }) => {
			// assigning a Run (setIssueAgent) speaks in Conversations' errors too
			if (error instanceof ConversationError)
				return status(
					error.code === "not_found"
						? 404
						: error.code === "forbidden"
							? 403
							: error.code === "archived"
								? 409
								: 422,
					{ errors: { [error.field]: { code: error.code } } },
				);
			if (!(error instanceof WorkspaceError)) return;
			return status(workspaceErrorStatus(error), {
				errors: { [error.field]: { code: error.code } },
			});
		})
		.get(
			"/workspaces/:id/issue-types",
			({ user, params }) => listIssueTypes("user", user.id, params.id),
			{ params: idParams },
		)
		.post(
			"/workspaces/:id/issue-types",
			({ user, params, body }) =>
				createIssueType("user", user.id, params.id, body),
			{
				params: idParams,
				body: z.object({
					name: z.string().trim().min(1).max(50),
					icon: z.string().max(100).nullable().optional(),
					color: z.string().max(50).nullable().optional(),
					position: z.number().int().nonnegative().optional(),
					isDefault: z.boolean().optional(),
				}),
			},
		)
		.patch(
			"/workspaces/:id/issue-types/:typeId",
			({ user, params, body }) =>
				updateIssueType("user", user.id, params.id, params.typeId, body),
			{
				params: typeParams,
				body: z.object({
					name: z.string().trim().min(1).max(50).optional(),
					icon: z.string().max(100).nullable().optional(),
					color: z.string().max(50).nullable().optional(),
					position: z.number().int().nonnegative().optional(),
					isDefault: z.boolean().optional(),
				}),
			},
		)
		.delete(
			"/workspaces/:id/issue-types/:typeId",
			({ user, params }) =>
				deleteIssueType("user", user.id, params.id, params.typeId),
			{ params: typeParams },
		)
		.get(
			"/workspaces/:id/issue-types/:typeId/fields",
			({ user, params }) =>
				listTypeFields("user", user.id, params.id, params.typeId),
			{ params: typeParams },
		)
		.post(
			"/workspaces/:id/issue-types/:typeId/fields",
			({ user, params, body }) =>
				attachField("user", user.id, params.id, params.typeId, body.fieldId, {
					required: body.required,
					position: body.position,
				}),
			{
				params: typeParams,
				body: z.object({
					fieldId: z.uuid(),
					required: z.boolean().optional(),
					position: z.number().int().nonnegative().optional(),
				}),
			},
		)
		.delete(
			"/workspaces/:id/issue-types/:typeId/fields/:fieldId",
			({ user, params }) =>
				detachField("user", user.id, params.id, params.typeId, params.fieldId),
			{ params: typeParams.extend({ fieldId: z.uuid() }) },
		)
		.get(
			"/workspaces/:id/fields",
			({ user, params }) => listFields("user", user.id, params.id),
			{ params: idParams },
		)
		.post(
			"/workspaces/:id/fields",
			({ user, params, body }) => createField("user", user.id, params.id, body),
			{
				params: idParams,
				body: z.object({
					key: z.string().trim().min(1).max(40),
					name: z.string().trim().min(1).max(80),
					type: fieldType,
					options: z
						.array(
							z.object({
								id: z.string().min(1),
								label: z.string().min(1),
								color: z.string().optional(),
							}),
						)
						.optional(),
				}),
			},
		)
		.patch(
			"/workspaces/:id/fields/:fieldId",
			({ user, params, body }) =>
				updateField("user", user.id, params.id, params.fieldId, body),
			{
				params: fieldParams,
				body: z.object({
					name: z.string().trim().min(1).max(80).optional(),
					type: fieldType.optional(),
					options: z
						.array(
							z.object({
								id: z.string().min(1),
								label: z.string().min(1),
								color: z.string().optional(),
							}),
						)
						.optional(),
				}),
			},
		)
		.delete(
			"/workspaces/:id/fields/:fieldId",
			({ user, params }) =>
				deleteField("user", user.id, params.id, params.fieldId),
			{ params: fieldParams },
		)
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
				for (const participant of body.participantIds ?? [])
					if (
						!(
							participant.actorKind === "user" &&
							participant.actorId === user.id
						)
					)
						await recordAssignedAttention(
							participant,
							{ workspaceId: params.id, issueId: issue.id },
							{ actorKind: "user", actorId: user.id },
						);
				return getIssue("user", user.id, params.id, issue.id);
			},
			{ params: idParams, body: issueInput },
		)
		.get(
			"/workspaces/:id/issues/:issueId",
			({ user, params }) =>
				getIssue("user", user.id, params.id, params.issueId),
			{ params: issueParams },
		)
		.patch(
			"/workspaces/:id/issues/:issueId",
			async ({ user, params, body }) => {
				await updateIssue("user", user.id, params.id, params.issueId, body);
				return getIssue("user", user.id, params.id, params.issueId);
			},
			{ params: issueParams, body: issuePatch },
		)
		.delete(
			"/workspaces/:id/issues/:issueId",
			async ({ user, params }) => {
				// its hidden Conversation's Run would be left without its row; stop it first
				await conversations.stopIssueConversation(params.id, params.issueId);
				return deleteIssue("user", user.id, params.id, params.issueId);
			},
			{ params: issueParams },
		)
		.post(
			"/workspaces/:id/issues/:issueId/participants",
			async ({ user, params, body }) => {
				const participant = await addParticipant(
					"user",
					user.id,
					params.id,
					params.issueId,
					body,
				);
				if (body.actorKind === "user")
					await recordAssignedAttention(
						body,
						{ workspaceId: params.id, issueId: params.issueId },
						{ actorKind: "user", actorId: user.id },
					);
				return participant;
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
			"/workspaces/:id/issues/:issueId/assign",
			({ user, params, body }) =>
				conversations.setIssueAgent(
					"user",
					user.id,
					params.id,
					params.issueId,
					body,
				),
			{
				params: issueParams,
				body: z.object({
					agentId: z.string().min(1),
					wake: z.boolean().optional(),
				}),
			},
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
