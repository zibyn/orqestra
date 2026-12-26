import type { Message } from "@earendil-works/pi-ai";
import type { RunHandle } from "@orqestra/conversations";
import { messageText } from "@orqestra/conversations/shared";
import { getIssue, listMembers } from "@orqestra/workspaces";

/** `s` unable to close a block of the Issue prompt early. */
const inside = (s: string) =>
	s
		.replace(/<\/conversation/gi, "<\\/conversation")
		.replace(/<\/issue/gi, "<\\/issue")
		.replace(/<\/agent/gi, "<\\/agent");

const attribute = (s: string) => inside(s).replaceAll('"', "&quot;");

/** The name of a Workspace actor, as the Members list shows it. */
const nameOf = (
	members: Awaited<ReturnType<typeof listMembers>>,
	actorKind: string,
	actorId: string,
) =>
	members.find(
		(member) => member.actorKind === actorKind && member.actorId === actorId,
	)?.name ?? actorId;

/**
 * The Issue comment block of a top-level Workspace Agent's system prompt: the Issue its comment conversation belongs
 * to, the recent messages and Activity, and the Agent's own place in the Workspace. Empty for a Subagent. The Brief
 * arrives separately, as the Run started.
 */
export async function workspaceThreadPrompt(run: RunHandle): Promise<string> {
	const { workspace, thread, agentMember } = run;
	// only the comment conversation's own top-level Agent: a Subagent's transcript is its own, not the Issue's
	if (!workspace || !thread || !agentMember || run.isSubagent) return "";
	const workspaceId = workspace.id;
	const members = await listMembers(workspaceId);
	// a link removed while the Run started leaves the Issue out, as a deleted one does
	const issue = run.issue
		? await getIssue("agent", agentMember.id, workspaceId, run.issue.id).catch(
				() => undefined,
			)
		: undefined;
	// the last few things said here, oldest first; the input this Run replies to is the last of them
	const messages = run.transcript.messages
		.filter(
			(row) => row.message.role === "user" || row.message.role === "assistant",
		)
		.slice(-12)
		.map((row) => {
			const speaker =
				row.message.role === "assistant" ? agentMember.name : "User";
			const text = messageText(row.message as Message);
			const origin = row.issueCommentOrigin;
			const source = origin
				? ` (public comment #${origin.publicMessageId}${
						origin.publicReplyToId !== null
							? `, reply to #${origin.publicReplyToId}`
							: ""
					}${origin.questionId ? `, answers question ${origin.questionId}` : ""}, by ${nameOf(
						members,
						origin.authorKind,
						origin.authorId,
					)})`
				: "";
			return `- ${speaker}${source}: ${inside(text).replaceAll("\n", " ")}`;
		});
	// the Issue's public discussion, with each comment's author, time and execution source
	const publicComments = (run.issue?.comments ?? []).map((comment) => {
		const author = nameOf(members, comment.authorKind, comment.authorId);
		const source = comment.sourceConversationId
			? ` (execution ${comment.sourceConversationId})`
			: "";
		const time =
			comment.createdAt instanceof Date
				? comment.createdAt.toISOString()
				: String(comment.createdAt);
		const body = inside(comment.text).replaceAll("\n", " ");
		const files = comment.attachments?.length
			? ` [attachments: ${comment.attachments.map((file) => inside(file.name)).join(", ")}]`
			: "";
		if (comment.agentMessage) {
			const { kind, toAgentId, requestId, status } = comment.agentMessage;
			const to = nameOf(members, "agent", toAgentId);
			const action = kind === "ask" ? `asked ${to}` : `replied to ${to}`;
			const blocked = status === "blocked" ? ", blocked" : "";
			return `- [${time}] ${inside(author)} ${action} (request ${requestId}${blocked}): ${body}${files}`;
		}
		return `- [${time}] ${inside(author)}${source}: ${body}${files}`;
	});
	const issueBlock = issue
		? `\n\n<issue title="${attribute(issue.issue.title)}" id="${issue.issue.id}">
Status: ${inside(issue.issue.status)}
Body version: ${issue.issue.bodyVersion}
Participants: ${
				issue.participants
					.map((p) => nameOf(members, p.actorKind, p.actorId))
					.join(", ") || "none"
			}
${issue.issue.body ? `\n<body>\n${inside(issue.issue.body)}\n</body>` : ""}
Links: ${
				issue.links.length
					? issue.links.map((link) => link.url).join(", ")
					: "none"
			}
Recent activity:
${
	issue.activity.length
		? issue.activity
				.slice(-20)
				.map(
					(event) => `- ${event.kind} by ${event.actorKind}:${event.actorId}`,
				)
				.join("\n")
		: "- none"
}
</issue>`
		: "\n\nThis comment conversation is not linked to an Issue.";
	const sponsorName =
		nameOf(members, "user", agentMember.sponsorUserId) ??
		agentMember.sponsorUserId;
	return `\n\n<conversation>
You are working in your own execution conversation for this Issue. Your replies and Questions are published once into the Issue's shared discussion; tool results and intermediate steps stay here. Use issue_deliver for a finished human-facing result you want reviewed (text, links and files added with attach); an ordinary final reply is only a comment. Every Workspace Member can read the shared discussion, and each message records its User or Agent author.${issueBlock}${
		publicComments.length
			? `\n\n<public-comments>\n${publicComments.join("\n")}\n</public-comments>`
			: ""
	}${
		issue
			? "\n\nThe latest public comments are shown above, not all history or files. Use issue_comments with `commentId` to read one exact public comment (such as a trigger or its reply target) and with `next`/`cursor` to page older public comments; use issue_read for the current body, version and Deliverables, issue_deliverable to open a Deliverable by id, and issue_attachment to open an Attachment named on a public comment. Before changing the body, read issue_read for its latest bodyVersion; a stale bodyVersion is refused so the newer body is never overwritten."
			: ""
	}${messages.length ? `\n\nRecent messages:\n${messages.join("\n")}` : ""}
</conversation>

<agent name="${attribute(agentMember.name)}" role="${agentMember.role}" sponsor="${attribute(sponsorName)}">
You are a Workspace Member of "${inside(workspace.name)}", not a delegate of any User. Your role in this Workspace is ${agentMember.role}: it decides what you may do. Your Sponsor is ${inside(sponsorName)}, whose Connections and Spending Limit this Run uses. Do not use your Sponsor's personal Memory.
</agent>`;
}
