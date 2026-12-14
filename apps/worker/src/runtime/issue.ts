import type { AgentTool } from "@earendil-works/pi-agent-core";
import {
	arr,
	bool,
	lit,
	map,
	nullable,
	obj,
	opt,
	type Schema,
	str,
	union,
	unknown,
} from "@earendil-works/pi-schema";
import type { RunHandle } from "@orqestra/conversations";
import type { ProjectMemberKind, ProjectRole } from "@orqestra/projects";
import {
	addLink,
	addParticipant,
	createIssue,
	createIssueFromConversation,
	deleteIssue,
	getIssue,
	listIssueTypes,
	listStatuses,
	listTypeFields,
	recordAssignedAttention,
	removeLink,
	removeParticipant,
	updateIssue,
} from "@orqestra/projects";
import type { ThreadsAccess } from "./thread.ts";

const text = (t: string) => [{ type: "text" as const, text: t }];
// infers `execute`'s params from `parameters`, then fits the Agent's untyped Tool list
const tool = <T extends Schema>(t: AgentTool<T>) => t as unknown as AgentTool;

/** Which Agent acts, in which Project and Thread, with what role. */
export type AgentContext = {
	projectId: string;
	threadId: string;
	agentId: string;
	role: ProjectRole;
};

const actor = obj({
	actorKind: union([lit("user"), lit("agent")]),
	actorId: str({ description: "The User's id or the Agent's id" }),
});

const priority = union([lit("low"), lit("normal"), lit("high"), lit("urgent")]);

/** The Issue's own fields, as the form accepts them. */
const issueFields = () => ({
	typeId: opt(
		str({ description: "The Issue Type's id; the default Type otherwise" }),
	),
	title: opt(str({ minLength: 1, maxLength: 200 })),
	body: opt(str({ maxLength: 20_000 })),
	statusId: opt(
		str({ description: "The Status's id; any Status of this Project" }),
	),
	priority: opt(priority),
	dueAt: opt(
		nullable(str({ description: "An ISO date and time, or null to clear it" })),
	),
	fields: opt(
		map(unknown(), {
			description: "Custom Field values keyed by Field key; null clears one",
		}),
	),
});

const due = (dueAt: string | null | undefined): Date | null | undefined => {
	if (dueAt === undefined || dueAt === null) return dueAt;
	const date = new Date(dueAt);
	// the domain raises the same refusal for an unreadable Date
	return Number.isNaN(date.getTime()) ? new Date(Number.NaN) : date;
};

const readOnly = (role: ProjectRole) => role === "viewer";

/** The Project's Issue Types, their Fields and its Statuses, read as the given Actor: what the form accepts. */
function issueSchemaTool(
	actorKind: ProjectMemberKind,
	actorId: string,
	projectId: string,
): AgentTool {
	return tool({
		name: "issue_schema",
		label: "Issue schema",
		description:
			"The Project's Issue Types with the custom Fields each shows, whether they are required and their options, and its Statuses: what the form for creating or updating an Issue accepts.",
		parameters: obj({}),
		execute: async () => {
			const types = await listIssueTypes(actorKind, actorId, projectId);
			const fields = await Promise.all(
				types.map((type) =>
					listTypeFields(actorKind, actorId, projectId, type.id),
				),
			);
			const statuses = await listStatuses(actorKind, actorId, projectId);
			return {
				content: text(
					JSON.stringify(
						{
							types: types.map((type, i) => ({
								id: type.id,
								name: type.name,
								icon: type.icon,
								color: type.color,
								isDefault: type.isDefault,
								fields: fields[i].map((field) => ({
									key: field.key,
									name: field.name,
									type: field.type,
									required: field.required,
									options: field.options,
								})),
							})),
							statuses: statuses.map((status) => ({
								id: status.id,
								name: status.name,
								type: status.type,
							})),
						},
						null,
						2,
					),
				),
				details: undefined,
			};
		},
	});
}

/**
 * The Issue Tools of the Agent in a private Project Conversation: the form's schema and creating an Issue from the
 * Chat. Both act as the Conversation's User, so a Viewer is refused and another User's Chat reads as missing. There
 * is no Thread Tool and no linked Issue: the Chat and the Issue stay independent.
 */
export function projectConversationIssueTools(run: RunHandle): AgentTool[] {
	const projectId = run.project?.id;
	if (!projectId) return [];
	const schema = issueSchemaTool("user", run.userId, projectId);
	const create = tool({
		name: "issue_create",
		label: "Create an Issue",
		description:
			"Create an Issue in this Project from this conversation, but only when the User explicitly asks for it in this conversation. Read `issue_schema` first for the Types, Fields and Statuses the form accepts. Only the title and body you pass are copied; no Thread is linked and no comments are copied.",
		parameters: obj({
			...issueFields(),
			title: str({ minLength: 1, maxLength: 200 }),
			participantIds: opt(
				arr(actor, { description: "Project Members to add as Participants" }),
			),
		}),
		execute: async (_id, input) => {
			const created = await createIssueFromConversation(
				"user",
				run.userId,
				projectId,
				run.conversationId,
				{
					typeId: input.typeId,
					title: input.title,
					body: input.body,
					statusId: input.statusId,
					participantIds: input.participantIds,
					priority: input.priority,
					dueAt: due(input.dueAt),
					fields: input.fields,
				},
			);
			// as the API does: User Participants get an `assigned` Inbox row, Agent ones are woken instead
			for (const participant of input.participantIds ?? [])
				if (
					!(
						participant.actorKind === "user" &&
						participant.actorId === run.userId
					)
				)
					await recordAssignedAttention(
						participant,
						{ projectId, issueId: created.id },
						{ actorKind: "user", actorId: run.userId },
					);
			return {
				content: text(
					`Created the Issue "${created.title}" (${created.id}) with Type ${created.typeId} and Status ${created.statusId}.`,
				),
				details: { issueId: created.id },
			};
		},
	});
	return [schema, create];
}

/**
 * The Issue and Link Tools of a Project Thread's Agent: reads for every Member, writes for an Owner or Editor.
 * Every write goes through `@orqestra/projects` as the Agent Member, so the domain's own permission and field
 * checks decide, and custom Issue Types and Fields validate as a User's form would.
 */
export function issueTools(
	context: AgentContext,
	threads: ThreadsAccess,
	runIssueId: string | undefined,
): AgentTool[] {
	const { projectId, agentId, role } = context;
	const as = ["agent", agentId, projectId] as const;
	const read = tool({
		name: "issue_read",
		label: "Read an Issue",
		description:
			"Read one Issue of this Project with its Type, Status, Participants, custom Field values, Links, linked Threads and Activity.",
		parameters: obj({
			issueId: opt(
				str({
					description: "The Issue's id; this Thread's linked Issue otherwise",
				}),
			),
		}),
		execute: async (_id, { issueId }) => {
			const id = issueId || runIssueId;
			if (!id) throw new Error("This Thread has no linked Issue.");
			const view = await getIssue(...as, id);
			return {
				content: text(JSON.stringify(view, null, 2)),
				details: undefined,
			};
		},
	});
	const schema = issueSchemaTool("agent", agentId, projectId);
	if (readOnly(role)) return [read, schema];

	const create = tool({
		name: "issue_create",
		label: "Create an Issue",
		description:
			"Create an Issue in this Project; it is not assigned to any Thread unless `threadId` says so. Read `issue_schema` first for the Types, Fields and Statuses the form accepts. The creator becomes a Participant.",
		parameters: obj({
			...issueFields(),
			title: str({ minLength: 1, maxLength: 200 }),
			participantIds: opt(
				arr(actor, { description: "Project Members to add as Participants" }),
			),
			threadId: opt(
				str({ description: "A Thread of this Project to link the Issue to" }),
			),
		}),
		execute: async (_id, input) => {
			const created = await createIssue(...as, {
				typeId: input.typeId,
				title: input.title,
				body: input.body,
				statusId: input.statusId,
				participantIds: input.participantIds,
				priority: input.priority,
				dueAt: due(input.dueAt),
				fields: input.fields,
				threadId: input.threadId,
			});
			// as the API does: User Participants get an `assigned` Inbox row, Agent ones are woken instead
			for (const participant of input.participantIds ?? [])
				await recordAssignedAttention(
					participant,
					{ projectId, issueId: created.id },
					{ actorKind: "agent", actorId: agentId },
				);
			return {
				content: text(
					`Created the Issue "${created.title}" (${created.id}) with Type ${created.typeId} and Status ${created.statusId}.`,
				),
				details: { issueId: created.id },
			};
		},
	});
	const update = tool({
		name: "issue_update",
		label: "Update an Issue",
		description:
			"Change an Issue's Title, Body, Type, Status, priority, due date or custom Fields. `fields` merges: only the keys you pass change, and null clears an optional one. Any Status of this Project is allowed, Review included: there is no transition matrix.",
		parameters: obj({
			...issueFields(),
			issueId: opt(
				str({ description: "This Thread's linked Issue otherwise" }),
			),
		}),
		execute: async (_id, input) => {
			const id = input.issueId || runIssueId;
			if (!id) throw new Error("This Thread has no linked Issue.");
			const saved = await updateIssue(...as, id, {
				typeId: input.typeId,
				title: input.title,
				body: input.body,
				statusId: input.statusId,
				priority: input.priority,
				dueAt: due(input.dueAt),
				fields: input.fields,
			});
			return {
				content: text(
					`Updated the Issue "${saved.title}" (${saved.id}); its Status is now ${saved.statusId}.`,
				),
				details: undefined,
			};
		},
	});
	const participantAdd = tool({
		name: "issue_participant_add",
		label: "Add an Issue Participant",
		description:
			"Add a Project Member to an Issue as a Participant; idempotent.",
		parameters: obj({
			issueId: opt(
				str({ description: "This Thread's linked Issue otherwise" }),
			),
			actorKind: union([lit("user"), lit("agent")]),
			actorId: str({ description: "The User's id or the Agent's id" }),
		}),
		execute: async (_id, input) => {
			const id = input.issueId || runIssueId;
			if (!id) throw new Error("This Thread has no linked Issue.");
			await addParticipant(...as, id, {
				actorKind: input.actorKind,
				actorId: input.actorId,
			});
			if (input.actorKind === "user")
				await recordAssignedAttention(
					{ actorKind: "user", actorId: input.actorId },
					{ projectId, issueId: id },
					{ actorKind: "agent", actorId: agentId },
				);
			return { content: text("Added the Participant."), details: undefined };
		},
	});
	const participantRemove = tool({
		name: "issue_participant_remove",
		label: "Remove an Issue Participant",
		description:
			"Remove a Participant from an Issue; idempotent, and it changes no Status.",
		parameters: obj({
			issueId: opt(
				str({ description: "This Thread's linked Issue otherwise" }),
			),
			actorKind: union([lit("user"), lit("agent")]),
			actorId: str({ description: "The User's id or the Agent's id" }),
		}),
		execute: async (_id, input) => {
			const id = input.issueId || runIssueId;
			if (!id) throw new Error("This Thread has no linked Issue.");
			await removeParticipant(...as, id, {
				actorKind: input.actorKind,
				actorId: input.actorId,
			});
			return { content: text("Removed the Participant."), details: undefined };
		},
	});
	const assign = tool({
		name: "issue_assign_agent",
		label: "Assign an Issue to an Agent",
		description:
			"Make a Project Agent a Participant of this Issue and ensure its Thread on the Issue; `wake` posts the Issue's title there and starts a Run.",
		parameters: obj({
			issueId: opt(
				str({ description: "This Thread's linked Issue otherwise" }),
			),
			agentId: str({ description: "A pickable Agent Member of this Project" }),
			wake: opt(bool({ description: "Start the assigned Agent's Run now" })),
		}),
		execute: async (_id, input) => {
			const id = input.issueId || runIssueId;
			if (!id) throw new Error("This Thread has no linked Issue.");
			const assigned = await threads.assignAgent(...as, id, {
				agentId: input.agentId,
				wake: input.wake,
			});
			return {
				content: text(
					`Assigned the Issue to the Agent in its Thread ${assigned.threadId}.`,
				),
				details: undefined,
			};
		},
	});
	const remove = tool({
		name: "issue_delete",
		label: "Delete an Issue",
		description:
			"Delete an Issue of this Project. Destructive and irreversible: call this only after the User has explicitly confirmed in this Thread, such as by answering an `ask_user`, and then pass `confirm: true`. Never set `confirm` on your own. Linked Threads stay, unlinked; Activity and Usage stay.",
		parameters: obj({
			issueId: opt(
				str({ description: "This Thread's linked Issue otherwise" }),
			),
			confirm: bool({
				description:
					"Set true only after the User explicitly confirmed in this Thread",
			}),
		}),
		execute: async (_id, input) => {
			const id = input.issueId || runIssueId;
			if (!id) throw new Error("This Thread has no linked Issue.");
			if (input.confirm !== true)
				throw new Error(
					"Not deleted: ask the User in this Thread whether to delete the Issue, and call again with confirm: true only after they say yes.",
				);
			await deleteIssue(...as, id);
			return { content: text("Deleted the Issue."), details: undefined };
		},
	});
	const linkAdd = tool({
		name: "link_add",
		label: "Add a Link",
		description:
			"Attach a Link to an Issue or Thread of this Project. Files go through the message `attach` Tool instead.",
		parameters: obj({
			subjectKind: union([lit("thread"), lit("issue")]),
			subjectId: str(),
			url: str({ description: "The Link's URL" }),
			kind: opt(
				union([lit("url"), lit("pull_request"), lit("document")], {
					description: "url by default",
				}),
			),
			title: opt(str()),
		}),
		execute: async (_id, input) => {
			const link = await addLink(...as, input);
			return {
				content: text(`Added the Link ${link.id} to the ${input.subjectKind}.`),
				details: undefined,
			};
		},
	});
	const linkRemove = tool({
		name: "link_remove",
		label: "Remove a Link",
		description: "Remove one Link by its id.",
		parameters: obj({ linkId: str() }),
		execute: async (_id, { linkId }) => {
			await removeLink(...as, linkId);
			return { content: text("Removed the Link."), details: undefined };
		},
	});
	return [
		read,
		schema,
		create,
		update,
		participantAdd,
		participantRemove,
		assign,
		remove,
		linkAdd,
		linkRemove,
	];
}
