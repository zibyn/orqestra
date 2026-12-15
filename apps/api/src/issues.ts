import { ConversationError, type Conversations } from "@orqestra/conversations";
import {
	addIssueRelation,
	addLink,
	addParticipant,
	attachField,
	createField,
	createIssue,
	createIssueTemplate,
	createIssueType,
	createStatus,
	deleteField,
	deleteIssue,
	deleteIssueTemplate,
	deleteIssueType,
	deleteStatus,
	detachField,
	getIssue,
	listFields,
	listIssues,
	listIssueTemplates,
	listIssueTypes,
	listLinks,
	listStatuses,
	listTypeFields,
	ProjectError,
	recordAssignedAttention,
	removeIssueRelation,
	removeLink,
	removeParticipant,
	updateField,
	updateIssue,
	updateIssueTemplate,
	updateIssueType,
	updateStatus,
} from "@orqestra/projects";
import { Elysia } from "elysia";
import { z } from "zod";
import { projectErrorStatus } from "./activity.ts";
import { signedInOnly } from "./admin.ts";
import type { SignedIn } from "./app.ts";

const idParams = z.object({ id: z.uuid() });
const typeParams = idParams.extend({ typeId: z.uuid() });
const fieldParams = idParams.extend({ fieldId: z.uuid() });
const statusParams = idParams.extend({ statusId: z.uuid() });
const issueParams = idParams.extend({ issueId: z.uuid() });
const templateParams = idParams.extend({ templateId: z.uuid() });
const relationParams = issueParams.extend({ relationId: z.uuid() });
const relationKind = z.enum(["blocks", "blocked_by", "related"]);
const actor = z.enum(["user", "agent"]);
const priority = z.enum(["low", "normal", "high", "urgent"]);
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
const linkKind = z.enum(["url", "pull_request", "document"]);
const limit = z.coerce.number().int().positive().max(100).optional();
const participant = z.object({
	actorKind: actor,
	actorId: z.string().min(1),
});

const issueQuery = z.object({
	typeId: z.uuid().optional(),
	statusId: z.uuid().optional(),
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
	parentId: z.uuid().optional(),
	title: z.string().trim().min(1).max(200),
	body: z.string().max(20_000).optional(),
	statusId: z.uuid().optional(),
	participantIds: z.array(participant).max(100).optional(),
	leadUserId: z.string().min(1).nullable().optional(),
	priority: priority.optional(),
	dueAt: z.iso
		.datetime({ offset: true })
		.transform((s) => new Date(s))
		.nullable()
		.optional(),
	fields: z.record(z.string(), z.unknown()).optional(),
});

const issuePatch = z.object({
	// immutable; refused if supplied
	number: z.never().optional(),
	typeId: z.uuid().optional(),
	parentId: z.uuid().nullable().optional(),
	title: z.string().trim().min(1).max(200).optional(),
	body: z.string().max(20_000).optional(),
	statusId: z.uuid().optional(),
	leadUserId: z.string().min(1).nullable().optional(),
	priority: priority.optional(),
	dueAt: z.iso
		.datetime({ offset: true })
		.transform((s) => new Date(s))
		.nullable()
		.optional(),
	fields: z.record(z.string(), z.unknown()).optional(),
});

const linkInput = z.object({
	kind: linkKind.optional(),
	url: z.string().trim().min(1),
	title: z.string().max(200).optional(),
});

const templateInput = z.object({
	name: z.string().trim().min(1).max(60),
	typeId: z.uuid().nullable().optional(),
	statusId: z.uuid().nullable().optional(),
	priority: priority.nullable().optional(),
	fieldValues: z.record(z.string(), z.unknown()).optional(),
	body: z.string().max(20_000).optional(),
	position: z.number().int().nonnegative().optional(),
});

const templatePatch = z.object({
	name: z.string().trim().min(1).max(60).optional(),
	typeId: z.uuid().nullable().optional(),
	statusId: z.uuid().nullable().optional(),
	priority: priority.nullable().optional(),
	fieldValues: z.record(z.string(), z.unknown()).optional(),
	body: z.string().max(20_000).optional(),
	position: z.number().int().nonnegative().optional(),
});

/** The Issues, Issue Types, Fields, Statuses and Links of a Project. */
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
			if (!(error instanceof ProjectError)) return;
			return status(projectErrorStatus(error), {
				errors: { [error.field]: { code: error.code } },
			});
		})
		.get(
			"/projects/:id/statuses",
			({ user, params }) => listStatuses("user", user.id, params.id),
			{ params: idParams },
		)
		.post(
			"/projects/:id/statuses",
			({ user, params, body }) =>
				createStatus("user", user.id, params.id, body),
			{
				params: idParams,
				body: z.object({
					name: z.string().trim().min(1).max(50),
					type: z.enum(["todo", "active", "done", "canceled"]),
					position: z.number().int().nonnegative().optional(),
				}),
			},
		)
		.patch(
			"/projects/:id/statuses/:statusId",
			({ user, params, body }) =>
				updateStatus("user", user.id, params.id, params.statusId, body),
			{
				params: statusParams,
				body: z.object({
					name: z.string().trim().min(1).max(50).optional(),
					type: z.enum(["todo", "active", "done", "canceled"]).optional(),
					position: z.number().int().nonnegative().optional(),
				}),
			},
		)
		.delete(
			"/projects/:id/statuses/:statusId",
			({ user, params }) =>
				deleteStatus("user", user.id, params.id, params.statusId),
			{ params: statusParams },
		)
		.get(
			"/projects/:id/issue-types",
			({ user, params }) => listIssueTypes("user", user.id, params.id),
			{ params: idParams },
		)
		.post(
			"/projects/:id/issue-types",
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
			"/projects/:id/issue-types/:typeId",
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
			"/projects/:id/issue-types/:typeId",
			({ user, params }) =>
				deleteIssueType("user", user.id, params.id, params.typeId),
			{ params: typeParams },
		)
		.get(
			"/projects/:id/issue-types/:typeId/fields",
			({ user, params }) =>
				listTypeFields("user", user.id, params.id, params.typeId),
			{ params: typeParams },
		)
		.post(
			"/projects/:id/issue-types/:typeId/fields",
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
			"/projects/:id/issue-types/:typeId/fields/:fieldId",
			({ user, params }) =>
				detachField("user", user.id, params.id, params.typeId, params.fieldId),
			{ params: typeParams.extend({ fieldId: z.uuid() }) },
		)
		.get(
			"/projects/:id/fields",
			({ user, params }) => listFields("user", user.id, params.id),
			{ params: idParams },
		)
		.post(
			"/projects/:id/fields",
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
			"/projects/:id/fields/:fieldId",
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
			"/projects/:id/fields/:fieldId",
			({ user, params }) =>
				deleteField("user", user.id, params.id, params.fieldId),
			{ params: fieldParams },
		)
		.get(
			"/projects/:id/issue-templates",
			({ user, params }) => listIssueTemplates("user", user.id, params.id),
			{ params: idParams },
		)
		.post(
			"/projects/:id/issue-templates",
			({ user, params, body }) =>
				createIssueTemplate("user", user.id, params.id, body),
			{ params: idParams, body: templateInput },
		)
		.patch(
			"/projects/:id/issue-templates/:templateId",
			({ user, params, body }) =>
				updateIssueTemplate(
					"user",
					user.id,
					params.id,
					params.templateId,
					body,
				),
			{ params: templateParams, body: templatePatch },
		)
		.delete(
			"/projects/:id/issue-templates/:templateId",
			({ user, params }) =>
				deleteIssueTemplate("user", user.id, params.id, params.templateId),
			{ params: templateParams },
		)
		.get(
			"/projects/:id/issues",
			({ user, params, query }) =>
				listIssues("user", user.id, params.id, query),
			{ params: idParams, query: issueQuery },
		)
		.post(
			"/projects/:id/issues",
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
							{ projectId: params.id, issueId: issue.id },
							{ actorKind: "user", actorId: user.id },
						);
				return getIssue("user", user.id, params.id, issue.id);
			},
			{ params: idParams, body: issueInput },
		)
		.get(
			"/projects/:id/issues/:issueId",
			({ user, params }) =>
				getIssue("user", user.id, params.id, params.issueId),
			{ params: issueParams },
		)
		.patch(
			"/projects/:id/issues/:issueId",
			async ({ user, params, body }) => {
				await updateIssue("user", user.id, params.id, params.issueId, body);
				return getIssue("user", user.id, params.id, params.issueId);
			},
			{ params: issueParams, body: issuePatch },
		)
		.delete(
			"/projects/:id/issues/:issueId",
			async ({ user, params }) => {
				// its hidden Conversation's Run would be left without its row; stop it first
				await conversations.stopIssueConversation(params.id, params.issueId);
				return deleteIssue("user", user.id, params.id, params.issueId);
			},
			{ params: issueParams },
		)
		.post(
			"/projects/:id/issues/:issueId/participants",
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
						{ projectId: params.id, issueId: params.issueId },
						{ actorKind: "user", actorId: user.id },
					);
				return participant;
			},
			{ params: issueParams, body: participant },
		)
		.delete(
			"/projects/:id/issues/:issueId/participants/:actorKind/:actorId",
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
		.post(
			"/projects/:id/issues/:issueId/relations",
			({ user, params, body }) =>
				addIssueRelation("user", user.id, params.id, params.issueId, body),
			{
				params: issueParams,
				body: z.object({
					relatedIssueId: z.uuid(),
					kind: relationKind,
				}),
			},
		)
		.delete(
			"/projects/:id/issues/:issueId/relations/:relationId",
			({ user, params }) =>
				removeIssueRelation(
					"user",
					user.id,
					params.id,
					params.issueId,
					params.relationId,
				),
			{ params: relationParams },
		)
		.get(
			"/projects/:id/issues/:issueId/comments",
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
			"/projects/:id/issues/:issueId/comments",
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
			"/projects/:id/issues/:issueId/assign",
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
			"/projects/:id/links",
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
			"/projects/:id/links",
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
			"/projects/:id/links/:linkId",
			({ user, params }) =>
				removeLink("user", user.id, params.id, params.linkId),
			{ params: idParams.extend({ linkId: z.uuid() }) },
		)
		.post(
			"/projects/:id/issues/:issueId/links",
			({ user, params, body }) =>
				addLink("user", user.id, params.id, {
					subjectKind: "issue",
					subjectId: params.issueId,
					...body,
				}),
			{ params: issueParams, body: linkInput },
		);
