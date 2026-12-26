import type { AgentTool } from "@earendil-works/pi-agent-core";
import {
	arr,
	bool,
	int,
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
	getIssue,
	listIssues,
	listMembers,
	removeLink,
	removeParticipant,
	updateIssue,
	WorkspaceError,
} from "@orqestra/workspaces";

const text = (t: string) => [{ type: "text" as const, text: t }];
// infers `execute`'s params from `parameters`, then fits the Agent's untyped Tool list
const tool = <T extends Schema>(t: AgentTool<T>) => t as unknown as AgentTool;

/** The Issue collaboration operations an Agent's Tools reach, as the Conversations service has it. */
export type IssueCollaboration = Pick<
	Conversations,
	| "listIssueComments"
	| "readIssueAttachment"
	| "readIssueDeliverable"
	| "listIssueAgentRecipients"
	| "sendIssueAgentMessage"
	| "deleteIssueWithWork"
>;

/** Which Agent acts, in which Workspace, with what role, and from which execution conversation. */
export type AgentContext = {
	workspaceId: string;
	agentId: string;
	role: WorkspaceRole;
	conversationId: string;
};

const actor = obj({
	actorKind: union([lit("user"), lit("agent")]),
	actorId: str({ description: "The User's id or the Agent's id" }),
});

const readOnly = (role: WorkspaceRole) => role === "viewer";

/**
 * The Issue and Link Tools of an Issue's Agent: reads for every Member, writes for an Owner or Editor.
 * Every write goes through `@orqestra/workspaces` as the Agent Member, so the domain's own permission and input
 * checks decide.
 */
export function issueTools(
	context: AgentContext,
	issueOps: IssueCollaboration,
	runIssueId: string | undefined,
): AgentTool[] {
	const { workspaceId, agentId, role } = context;
	const as = ["agent", agentId, workspaceId] as const;
	const read = tool({
		name: "issue_read",
		label: "Read an Issue",
		description:
			"Read one Issue of this Workspace: its body and bodyVersion, open or closed Status, Participants, executions, and bounded pages of Links, Activity (newest first), Questions and Deliverables. Long lists return a `linksNext`, `activityNext`, `questionsNext` or `deliverablesNext` offset; pass it back as `linksOffset`, `activityOffset`, `questionsOffset` or `deliverablesOffset` for the next page. Deliverable summaries omit their full text and Attachments: open one with issue_deliverable and its Attachments with issue_attachment.",
		parameters: obj({
			issueId: opt(
				str({
					description: "The Issue's id; this conversation's Issue otherwise",
				}),
			),
			linksOffset: opt(
				int({ minimum: 0, description: "Offset from the newest Link" }),
			),
			activityOffset: opt(
				int({ minimum: 0, description: "Offset from the newest Activity" }),
			),
			questionsOffset: opt(
				int({ minimum: 0, description: "Offset from the newest Question" }),
			),
			deliverablesOffset: opt(
				int({ minimum: 0, description: "Offset from the newest Deliverable" }),
			),
		}),
		execute: async (
			_id,
			{
				issueId,
				linksOffset,
				activityOffset,
				questionsOffset,
				deliverablesOffset,
			},
		) => {
			const id = issueId || runIssueId;
			if (!id) throw new Error("This conversation has no Issue.");
			const view = await getIssue(...as, id);
			const limit = 20;
			const page = <T>(items: T[], offset: number | undefined) => {
				const from = Math.max(0, offset ?? 0);
				return {
					items: items.slice(from, from + limit),
					total: items.length,
					next: from + limit < items.length ? String(from + limit) : undefined,
				};
			};
			const links = page(view.links, linksOffset);
			const activity = page([...view.activity].reverse(), activityOffset);
			const questions = page(view.questions, questionsOffset);
			const deliverables = page(view.deliverables, deliverablesOffset);
			return {
				content: text(
					JSON.stringify(
						{
							issue: view.issue,
							participants: view.participants,
							executions: view.executions,
							links: links.items,
							linksTotal: links.total,
							...(links.next ? { linksNext: links.next } : {}),
							activity: activity.items,
							activityTotal: activity.total,
							...(activity.next ? { activityNext: activity.next } : {}),
							questions: questions.items,
							questionsTotal: questions.total,
							...(questions.next ? { questionsNext: questions.next } : {}),
							deliverables: deliverables.items,
							deliverablesTotal: deliverables.total,
							...(deliverables.next
								? { deliverablesNext: deliverables.next }
								: {}),
						},
						null,
						2,
					),
				),
				details: {
					issueId: view.issue.id,
					bodyVersion: view.issue.bodyVersion,
				},
			};
		},
	});
	const list = tool({
		name: "issue_list",
		label: "Find related Issues",
		description:
			"Find Issues in this Workspace by an exact #number or a title or body phrase, bounded to one page. Results are summaries (id, number, title, status, updatedAt) with a `next` cursor when more match; pass it back with the same `q` for the next page. Only this Workspace is searched with your Agent Member permissions; open an Issue with issue_read to read its body and records. Listing starts no work.",
		parameters: obj({
			q: opt(
				str({
					description: "An Issue number such as #24, or a title/body phrase",
				}),
			),
			cursor: opt(
				str({ description: "The `next` cursor from the previous page" }),
			),
			limit: opt(
				int({
					minimum: 1,
					maximum: 100,
					description: "Issues per page, 20 by default",
				}),
			),
		}),
		execute: async (_id, { q, cursor, limit }) => {
			const page = await listIssues("agent", agentId, workspaceId, {
				q,
				cursor,
				limit: limit ?? 20,
			});
			return {
				content: text(
					JSON.stringify(
						{
							issues: page.issues.map((item) => ({
								id: item.id,
								number: item.number,
								title: item.title,
								status: item.status,
								updatedAt: item.updatedAt,
							})),
							next: page.next,
						},
						null,
						2,
					),
				),
				details: undefined,
			};
		},
	});
	const comments = tool({
		name: "issue_comments",
		label: "Read Issue comments",
		description:
			"Read the Issue's public comments one page at a time, newest first, with each author, reply relation, execution source, Attachments and Deliverable. Pass `commentId` to read one exact public comment (such as a trigger or its reply target); never mix it with `cursor`. Pass the `next` cursor from a page to read older comments. Never returns execution internals, pending uploads or attachments of other Conversations.",
		parameters: obj({
			issueId: opt(
				str({
					description: "The Issue's id; this conversation's Issue otherwise",
				}),
			),
			commentId: opt(
				int({
					minimum: 1,
					description:
						"Read one exact public comment by its id; unavailable when deleted, on another Issue or otherwise unreadable",
				}),
			),
			cursor: opt(
				str({
					description:
						"The `next` cursor from the previous page; omit for the latest comments",
				}),
			),
			limit: opt(
				int({
					minimum: 1,
					maximum: 100,
					description: "Comments per page, 20 by default",
				}),
			),
		}),
		execute: async (_id, { issueId, commentId, cursor, limit }) => {
			const id = issueId || runIssueId;
			if (!id) throw new Error("This conversation has no Issue.");
			const page = await issueOps.listIssueComments(
				"agent",
				agentId,
				workspaceId,
				id,
				{ commentId, cursor, limit: limit ?? 20, boundedDeliverables: true },
			);
			const commentIds = new Set(page.comments.map((comment) => comment.id));
			const deliverables = page.deliverables
				.filter(
					(deliverable) =>
						deliverable.publicMessageId !== null &&
						commentIds.has(deliverable.publicMessageId),
				)
				.map(
					({ text: _text, attachments: _attachments, ...summary }) => summary,
				);
			const members = await listMembers(workspaceId);
			const authorName = (
				actorKind: "user" | "agent" | null,
				actorId: string | null,
			) =>
				members.find(
					(member) =>
						member.actorKind === actorKind && member.actorId === actorId,
				)?.name ??
				actorId ??
				"";
			return {
				content: text(
					JSON.stringify(
						{
							conversationId: page.conversationId,
							comments: page.comments.map((comment) => ({
								...comment,
								authorName: authorName(comment.authorKind, comment.authorId),
							})),
							deliverables,
							deliverablesTotal: page.deliverables.length,
							next: page.next,
						},
						null,
						2,
					),
				),
				details: undefined,
			};
		},
	});
	const attachment = tool({
		name: "issue_attachment",
		label: "Open a public Issue Attachment",
		description:
			"Open a public Attachment of this Issue's comments by its name, as listed on a comment or in `issue_comments`. Returns its UTF-8 text (up to 100,000 bytes); binary files report their name and size only. Only Attachments referenced by public comments of this Issue are readable; execution-private files, pending uploads and other Conversations' files are not.",
		parameters: obj({
			issueId: opt(
				str({
					description: "The Issue's id; this conversation's Issue otherwise",
				}),
			),
			name: str({
				description: "The Attachment's name from a public comment",
			}),
		}),
		execute: async (_id, { issueId, name }) => {
			const id = issueId || runIssueId;
			if (!id) throw new Error("This conversation has no Issue.");
			const file = await issueOps.readIssueAttachment(
				"agent",
				agentId,
				workspaceId,
				id,
				name,
			);
			if (!file)
				throw new Error(`No public Attachment named ${name} on this Issue.`);
			const body =
				file.text === undefined
					? `The Attachment "${file.name}" (${file.size} bytes) is binary or not UTF-8 text and cannot be previewed.`
					: `${file.text}${file.truncated ? "\n\n[truncated after 100,000 bytes]" : ""}`;
			return { content: text(body), details: undefined };
		},
	});
	const deliverable = tool({
		name: "issue_deliverable",
		label: "Open a public Deliverable",
		description:
			"Open one public Deliverable of this Issue by its id (from `issue_read` or `issue_comments`): its delivered text, links, Attachments, `basisBodyVersion` (the Issue body version actually read or written before delivery, or null when unknown, including old data), `reviewedBodyVersion` (the version a reviewer saw, or null when unknown) and review state. Compare against the current bodyVersion from `issue_read`; do not treat a review of an old body version as verification of the current one. Only Deliverables of this Issue in this Workspace are readable.",
		parameters: obj({
			issueId: opt(
				str({
					description: "The Issue's id; this conversation's Issue otherwise",
				}),
			),
			deliverableId: str({ description: "The Deliverable's id" }),
		}),
		execute: async (_id, { issueId, deliverableId }) => {
			const id = issueId || runIssueId;
			if (!id) throw new Error("This conversation has no Issue.");
			const found = await issueOps.readIssueDeliverable(
				"agent",
				agentId,
				workspaceId,
				id,
				deliverableId,
			);
			return {
				content: text(JSON.stringify(found, null, 2)),
				details: undefined,
			};
		},
	});
	if (readOnly(role)) return [read, list, comments, attachment, deliverable];

	const create = tool({
		name: "issue_create",
		label: "Create an Issue",
		description:
			"Create an Issue in this Workspace with a title and optional body. It starts open; only a person can close it. The creator becomes a Participant.",
		parameters: obj({
			title: str({ minLength: 1, maxLength: 200 }),
			body: opt(str({ maxLength: 20_000 })),
			participantIds: opt(
				arr(actor, { description: "Workspace Members to add as Participants" }),
			),
		}),
		execute: async (_id, input) => {
			const created = await createIssue(...as, {
				title: input.title,
				body: input.body,
				participantIds: input.participantIds,
			});
			return {
				content: text(
					`Created the Issue "${created.title}" (${created.id}); it is ${created.status}.`,
				),
				details: { issueId: created.id },
			};
		},
	});
	const update = tool({
		name: "issue_update",
		label: "Update an Issue",
		description:
			"Change an Issue's Title or Body. Use the body to organize confirmed decisions with their sources (public comment ids, Attachments, commits or pinned versions), what was actually attempted or changed, and what was verified to which point; keep suggestions, open trade-offs and unverified claims labelled as such. Do not replace a sourced decision with an unsourced summary. When there is disagreement, a wider permission, or a change to already agreed scope, raise it in a comment or ask the people instead of silently rewriting the body. When changing the body, pass the bodyVersion from the latest issue_read. If the body changed since that read, the update is refused; call issue_read to read the latest body and its bodyVersion, or suggest the change in a comment instead of blindly retrying. Only a person can open or close an Issue; this Tool never changes whether it is open or closed.",
		parameters: obj({
			title: opt(str({ minLength: 1, maxLength: 200 })),
			body: opt(str({ maxLength: 20_000 })),
			bodyVersion: opt(
				int({
					minimum: 0,
					description:
						"The Issue's bodyVersion from the latest issue_read; required when changing the body",
				}),
			),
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
				bodyVersion: input.bodyVersion,
			}).catch((error: unknown) => {
				if (error instanceof WorkspaceError && error.code === "body_conflict")
					throw new Error(
						"This Issue's body changed since you read it, so the update was refused and the newer body is intact. Call issue_read to read the latest body and its bodyVersion, or suggest the change in a comment; do not blindly retry the old draft.",
					);
				throw error;
			});
			return {
				content: text(
					`Updated the Issue "${saved.title}" (${saved.id}); it is ${saved.status}, bodyVersion ${saved.bodyVersion}.`,
				),
				details: {
					issueId: saved.id,
					bodyVersion: saved.bodyVersion,
				},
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
			return { content: text("Added the Participant."), details: undefined };
		},
	});
	const participantRemove = tool({
		name: "issue_participant_remove",
		label: "Remove an Issue Participant",
		description:
			"Remove a Participant from an Issue; idempotent, and it does not change whether the Issue is open or closed.",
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
			await issueOps.deleteIssueWithWork("agent", agentId, workspaceId, id);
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
	const senderConversation = () => context.conversationId;
	const agentList = tool({
		name: "issue_agent_list",
		label: "List Agents to ask",
		description:
			"List the other Agents working on this Issue that you may ask: only Agents a person enabled on this Issue, still executable, with the same Sponsor, excluding yourself.",
		parameters: obj({}),
		execute: async () => {
			const recipients = await issueOps.listIssueAgentRecipients(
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
			const sent = await issueOps.sendIssueAgentMessage(senderConversation(), {
				deliveryKey: toolCallId,
				kind: "ask",
				to,
				body: message,
			});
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
			const sent = await issueOps.sendIssueAgentMessage(senderConversation(), {
				deliveryKey: toolCallId,
				kind: "reply",
				requestId,
				body: message,
			});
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
		list,
		comments,
		attachment,
		deliverable,
		create,
		update,
		participantAdd,
		participantRemove,
		remove,
		linkAdd,
		linkRemove,
		agentList,
		agentAsk,
		agentReply,
	];
}
