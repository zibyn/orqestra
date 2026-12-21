import type { AgentTool } from "@earendil-works/pi-agent-core";
import {
	arr,
	bool,
	lit,
	obj,
	opt,
	type Schema,
	str,
	union,
} from "@earendil-works/pi-schema";
import type { Conversations } from "@orqestra/conversations";
import type { WorkspaceRole } from "@orqestra/workspaces";
import {
	addLink,
	addParticipant,
	createIssue,
	deleteIssue,
	getIssue,
	recordAssignedAttention,
	removeLink,
	removeParticipant,
	updateIssue,
} from "@orqestra/workspaces";

const text = (t: string) => [{ type: "text" as const, text: t }];
// infers `execute`'s params from `parameters`, then fits the Agent's untyped Tool list
const tool = <T extends Schema>(t: AgentTool<T>) => t as unknown as AgentTool;

/** The Issue assignment an Agent's Tools reach, as the Conversations service has it. */
export type IssueAssignments = Pick<
	Conversations,
	"setIssueAgent" | "listIssueAgentRecipients" | "sendIssueAgentMessage"
>;

/** Which Agent acts, in which Workspace, with what role, and from which execution conversation. */
export type AgentContext = {
	workspaceId: string;
	agentId: string;
	role: WorkspaceRole;
	conversationId?: string;
};

const actor = obj({
	actorKind: union([lit("user"), lit("agent")]),
	actorId: str({ description: "The User's id or the Agent's id" }),
});

const issueStatus = union(
	[lit("todo"), lit("doing"), lit("done"), lit("canceled")],
	{ description: "The Issue Status: todo, doing, done or canceled" },
);

const readOnly = (role: WorkspaceRole) => role === "viewer";

/**
 * The Issue and Link Tools of an Issue's Agent: reads for every Member, writes for an Owner or Editor.
 * Every write goes through `@orqestra/workspaces` as the Agent Member, so the domain's own permission and input
 * checks decide.
 */
export function issueTools(
	context: AgentContext,
	assignments: IssueAssignments,
	runIssueId: string | undefined,
): AgentTool[] {
	const { workspaceId, agentId, role } = context;
	const as = ["agent", agentId, workspaceId] as const;
	const read = tool({
		name: "issue_read",
		label: "Read an Issue",
		description:
			"Read one Issue of this Workspace with its Status, Participants, Links and Activity.",
		parameters: obj({
			issueId: opt(
				str({
					description: "The Issue's id; this conversation's Issue otherwise",
				}),
			),
		}),
		execute: async (_id, { issueId }) => {
			const id = issueId || runIssueId;
			if (!id) throw new Error("This conversation has no Issue.");
			const view = await getIssue(...as, id);
			return {
				content: text(JSON.stringify(view, null, 2)),
				details: undefined,
			};
		},
	});
	if (readOnly(role)) return [read];

	const create = tool({
		name: "issue_create",
		label: "Create an Issue",
		description:
			"Create an Issue in this Workspace with a title, optional body and fixed Status (todo, doing, done or canceled). The creator becomes a Participant.",
		parameters: obj({
			title: str({ minLength: 1, maxLength: 200 }),
			body: opt(str({ maxLength: 20_000 })),
			status: opt(issueStatus),
			participantIds: opt(
				arr(actor, { description: "Workspace Members to add as Participants" }),
			),
		}),
		execute: async (_id, input) => {
			const created = await createIssue(...as, {
				title: input.title,
				body: input.body,
				status: input.status,
				participantIds: input.participantIds,
			});
			// as the API does: User Participants get an `assigned` Inbox row, Agent ones are woken instead
			for (const participant of input.participantIds ?? [])
				await recordAssignedAttention(
					participant,
					{ workspaceId, issueId: created.id },
					{ actorKind: "agent", actorId: agentId },
				);
			return {
				content: text(
					`Created the Issue "${created.title}" (${created.id}) with Status ${created.status}.`,
				),
				details: { issueId: created.id },
			};
		},
	});
	const update = tool({
		name: "issue_update",
		label: "Update an Issue",
		description:
			"Change an Issue's Title, Body or fixed Status (todo, doing, done or canceled).",
		parameters: obj({
			title: opt(str({ minLength: 1, maxLength: 200 })),
			body: opt(str({ maxLength: 20_000 })),
			status: opt(issueStatus),
			issueId: opt(
				str({
					description: "The Issue's id; this conversation's Issue otherwise",
				}),
			),
		}),
		execute: async (_id, input) => {
			const id = input.issueId || runIssueId;
			if (!id) throw new Error("This conversation has no Issue.");
			const saved = await updateIssue(...as, id, {
				title: input.title,
				body: input.body,
				status: input.status,
			});
			return {
				content: text(
					`Updated the Issue "${saved.title}" (${saved.id}); its Status is now ${saved.status}.`,
				),
				details: undefined,
			};
		},
	});
	const participantAdd = tool({
		name: "issue_participant_add",
		label: "Add an Issue Participant",
		description:
			"Add a Workspace Member to an Issue as a Participant; idempotent.",
		parameters: obj({
			issueId: opt(
				str({
					description: "The Issue's id; this conversation's Issue otherwise",
				}),
			),
			actorKind: union([lit("user"), lit("agent")]),
			actorId: str({ description: "The User's id or the Agent's id" }),
		}),
		execute: async (_id, input) => {
			const id = input.issueId || runIssueId;
			if (!id) throw new Error("This conversation has no Issue.");
			await addParticipant(...as, id, {
				actorKind: input.actorKind,
				actorId: input.actorId,
			});
			if (input.actorKind === "user")
				await recordAssignedAttention(
					{ actorKind: "user", actorId: input.actorId },
					{ workspaceId, issueId: id },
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
				str({
					description: "The Issue's id; this conversation's Issue otherwise",
				}),
			),
			actorKind: union([lit("user"), lit("agent")]),
			actorId: str({ description: "The User's id or the Agent's id" }),
		}),
		execute: async (_id, input) => {
			const id = input.issueId || runIssueId;
			if (!id) throw new Error("This conversation has no Issue.");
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
			"Make a Workspace Agent the Issue's Agent; `wake` posts the Issue's title as a comment and starts a Run. Only a person can enable a new Agent on an Issue or wake one this way; an Agent may not use this Tool to bypass that.",
		parameters: obj({
			issueId: opt(
				str({
					description: "The Issue's id; this conversation's Issue otherwise",
				}),
			),
			agentId: str({
				description: "A pickable Agent Member of this Workspace",
			}),
			wake: opt(bool({ description: "Start the assigned Agent's Run now" })),
		}),
		execute: async (_id, input) => {
			const id = input.issueId || runIssueId;
			if (!id) throw new Error("This conversation has no Issue.");
			const assigned = await assignments.setIssueAgent(...as, id, {
				agentId: input.agentId,
				wake: input.wake,
			});
			return {
				content: text(
					`Assigned the Issue to the Agent in its conversation ${assigned.conversationId}.`,
				),
				details: undefined,
			};
		},
	});
	const remove = tool({
		name: "issue_delete",
		label: "Delete an Issue",
		description:
			"Delete an Issue of this Workspace. Destructive and irreversible: call this only after the User has explicitly confirmed in this conversation, such as by answering an `ask_user`, and then pass `confirm: true`. Never set `confirm` on your own. Its comments cascade; Activity and Usage stay.",
		parameters: obj({
			issueId: opt(
				str({
					description: "The Issue's id; this conversation's Issue otherwise",
				}),
			),
			confirm: bool({
				description:
					"Set true only after the User explicitly confirmed in this conversation",
			}),
		}),
		execute: async (_id, input) => {
			const id = input.issueId || runIssueId;
			if (!id) throw new Error("This conversation has no Issue.");
			if (input.confirm !== true)
				throw new Error(
					"Not deleted: ask the User in this conversation whether to delete the Issue, and call again with confirm: true only after they say yes.",
				);
			await deleteIssue(...as, id);
			return { content: text("Deleted the Issue."), details: undefined };
		},
	});
	const linkAdd = tool({
		name: "link_add",
		label: "Add a Link",
		description:
			"Attach a Link to an Issue of this Workspace. Files go through the message `attach` Tool instead.",
		parameters: obj({
			subjectKind: lit("issue"),
			subjectId: str(),
			url: str({ description: "The Link's URL" }),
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
	const senderConversation = () => {
		if (!context.conversationId)
			throw new Error("This conversation has no Issue execution context.");
		return context.conversationId;
	};
	const agentList = tool({
		name: "issue_agent_list",
		label: "List Agents to ask",
		description:
			"List the other Agents working on this Issue that you may ask: only Agents a person enabled on this Issue, still executable, with the same Sponsor, excluding yourself.",
		parameters: obj({}),
		execute: async () => {
			const recipients = await assignments.listIssueAgentRecipients(
				senderConversation(),
			);
			return {
				content: text(JSON.stringify(recipients, null, 2)),
				details: { recipients },
			};
		},
	});
	const agentAsk = tool({
		name: "issue_agent_ask",
		label: "Ask another Agent",
		description:
			"Ask another Agent working on this Issue a question. Only Agents a person enabled on this Issue, still executable and sharing your Sponsor are allowed; call issue_agent_list to see them. Never pass a sender: your execution conversation is recorded as asker. The message carries you, the recipient, a request id and only the text you write; do not include credentials, full execution history or human approvals. The recipient reads it between steps if running, wakes if idle, or gets it queued if waiting for a person. You may end your reply after asking: the answer arrives as a message from that Agent and continues your work. Plain @ text does not send anything.",
		parameters: obj({
			to: str({ description: "The recipient Agent id from issue_agent_list" }),
			message: str({ minLength: 1, maxLength: 20_000 }),
		}),
		execute: async (toolCallId, { to, message }) => {
			const sent = await assignments.sendIssueAgentMessage(
				senderConversation(),
				{
					deliveryKey: toolCallId,
					kind: "ask",
					to,
					body: message,
				},
			);
			return {
				content: text(
					`Sent to ${sent.toAgentId}; the request id is ${sent.requestId}. You may end your reply; an answer will arrive as a message from that Agent.`,
				),
				details: {
					id: sent.id,
					requestId: sent.requestId,
					to: sent.toAgentId,
				},
			};
		},
	});
	const agentReply = tool({
		name: "issue_agent_reply",
		label: "Reply to an Agent",
		description:
			"Reply to an earlier ask from another Agent by its request id. The reply is bound to that request and goes only to the Agent that asked; it never answers a person's Question. Include only the text you mean to send: no credentials or full execution history.",
		parameters: obj({
			requestId: str({ description: "The request id from the Agent's ask" }),
			message: str({ minLength: 1, maxLength: 20_000 }),
		}),
		execute: async (toolCallId, { requestId, message }) => {
			const sent = await assignments.sendIssueAgentMessage(
				senderConversation(),
				{
					deliveryKey: toolCallId,
					kind: "reply",
					requestId,
					body: message,
				},
			);
			return {
				content: text(
					`Replied to ${sent.toAgentId} (request ${sent.requestId}).`,
				),
				details: {
					id: sent.id,
					requestId: sent.requestId,
					to: sent.toAgentId,
				},
			};
		},
	});
	return [
		read,
		create,
		update,
		participantAdd,
		participantRemove,
		assign,
		remove,
		linkAdd,
		linkRemove,
		agentList,
		agentAsk,
		agentReply,
	];
}
