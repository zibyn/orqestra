import type { Message } from "@earendil-works/pi-ai";
import type { RunHandle } from "@orqestra/conversations";
import { messageText } from "@orqestra/conversations/shared";
import { listMembers } from "@orqestra/workspaces";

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
 * The Issue comment block of a top-level Workspace Agent's system prompt: the Issue this execution belongs to, the
 * current round's inputs with their sources, and the Agent's own place in the Workspace. Empty for a Subagent. The
 * Issue body, comments, files and previous Runs are reached on demand through the Issue Tools, not preloaded. The
 * Brief arrives separately, as the Run started.
 */
export async function workspaceThreadPrompt(run: RunHandle): Promise<string> {
	const { workspace, thread, agentMember, issue } = run;
	// only the comment conversation's own top-level Agent: a Subagent's transcript is its own, not the Issue's
	if (!workspace || !thread || !agentMember || run.isSubagent) return "";
	const workspaceId = workspace.id;
	const members = await listMembers(workspaceId);
	const issueBlock = issue
		? `\n\n<issue id="${attribute(issue.id)}" number="${issue.number}" title="${attribute(issue.title)}">${
				issue.status ? `\nStatus: ${inside(issue.status)}` : ""
			}\n</issue>`
		: "\n\nThis comment conversation is not linked to an Issue.";
	// the current round's inputs, oldest first; nothing from old Runs or compactions belongs here
	const messages = run.transcript.messages
		.filter(
			(row) => row.message.role === "user" || row.message.role === "assistant",
		)
		.map((row) => {
			const text = inside(messageText(row.message as Message)).replaceAll(
				"\n",
				" ",
			);
			if (row.message.role === "assistant")
				return `- ${agentMember.name}: ${text}`;
			const origin = row.issueCommentOrigin;
			const source = row.inputSource;
			if (origin) {
				const reply =
					origin.publicReplyToId !== null
						? `, reply to #${origin.publicReplyToId}`
						: "";
				const question = origin.questionId
					? `, answers question ${origin.questionId}`
					: "";
				const by = nameOf(members, origin.authorKind, origin.authorId);
				return `- User (public comment #${origin.publicMessageId}${reply}${question}, by ${by}): ${text}`;
			}
			if (source) {
				if (source.kind === "agent_ask" || source.kind === "agent_reply") {
					const sender = nameOf(members, "agent", source.senderAgentId);
					const what = source.kind === "agent_ask" ? "request" : "reply";
					return `- Agent ${sender} (agent ${what} ${source.requestId}; not a human instruction): ${text}`;
				}
				if (source.kind === "subagent_result")
					return `- System (subagent #${source.subagentNumber} ${source.outcome}; not a human instruction): ${text}`;
				if (source.kind === "background_call")
					return `- System (background call ${source.toolName} ${source.status}; not a human instruction): ${text}`;
				if (source.kind === "timer")
					return `- System (timer note: ${inside(source.note)}; not a human instruction): ${text}`;
				if (source.kind === "legacy")
					return `- Unverified input (${source.reason}; provenance unknown): ${text}`;
				const by =
					"authorKind" in source && source.authorKind && source.authorId
						? `, by ${nameOf(members, source.authorKind, source.authorId)}`
						: "";
				return `- User (${source.kind.replaceAll("_", " ")}${by}): ${text}`;
			}
			return `- User: ${text}`;
		});
	const instructions = issue
		? "\n\nThe Issue's current body, version, Participants, Links, Activity, Questions and Deliverables are not included here. Read them on demand before relying on them: use issue_read for the latest body and bodyVersion, Participants and bounded Links, Activity, Questions and Deliverables; use issue_list to find a related Issue in this Workspace by #number or title before opening it with issue_read; use issue_comments with `commentId` to read one exact public comment (such as a trigger or its reply target) and with `next`/`cursor` to page older public comments; use issue_attachment to open an Attachment named on a public comment, and issue_deliverable to open a Deliverable by id with its basis and reviewed bodyVersion (null means unknown). Before changing the body, read issue_read for its latest bodyVersion; a stale bodyVersion is refused so the newer body is never overwritten. Organize confirmed decisions with sources, attempts and verified results through issue_update without replacing sourced decisions with summaries; raise disagreement, extra permissions or scope changes in a comment or question. Old execution runs, tool results, compaction summaries and assumed context are not current evidence: verify what you rely on with these Tools, and say what is unknown or ask when evidence is missing or conflicts."
		: "";
	const recovery = run.recovery;
	const facts: string[] = [];
	const questionLine = (
		label: string,
		question: NonNullable<typeof recovery.question>,
	) =>
		`- ${label} ${question.id} (${question.status}${
			question.publicMessageId !== null
				? `, public comment #${question.publicMessageId}`
				: ""
		}${
			question.answerCommentId !== null
				? `, answer public comment #${question.answerCommentId}`
				: ""
		}): ${inside(question.question).replaceAll("\n", " ")}${
			question.suggestions.length
				? ` [suggestions: ${question.suggestions.map((value) => inside(value)).join(", ")}]`
				: ""
		}`;
	if (recovery.question)
		facts.push(questionLine("Source Question", recovery.question));
	if (recovery.pendingQuestion)
		facts.push(questionLine("Pending Question", recovery.pendingQuestion));
	for (const subagent of recovery.subagents)
		facts.push(
			`- Subagent #${subagent.number} (${subagent.state}, outcome ${subagent.outcome}): ${
				subagent.result
					? inside(subagent.result).replaceAll("\n", " ")
					: "no recorded result"
			}`,
		);
	for (const call of recovery.backgroundCalls)
		facts.push(
			`- Background call ${inside(call.toolName)} (${call.state}, status ${inside(call.status)}; id ${call.id})`,
		);
	if (recovery.timer)
		facts.push(
			`- Timer rings at ${recovery.timer.ringsAt.toISOString()}: ${inside(recovery.timer.note).replaceAll("\n", " ")}`,
		);
	for (const delivery of recovery.deliveries) {
		const basis =
			delivery.basisBodyVersion === null
				? "basis bodyVersion unknown"
				: `basis bodyVersion ${delivery.basisBodyVersion}`;
		const reviewed = delivery.reviewedAt
			? `, reviewed${
					delivery.reviewedBodyVersion === null
						? " (bodyVersion unknown)"
						: ` at bodyVersion ${delivery.reviewedBodyVersion}`
				}`
			: "";
		facts.push(
			`- Deliverable already submitted (key ${inside(delivery.deliveryKey)}, id ${delivery.id}, public comment #${
				delivery.publicMessageId ?? "none"
			}, ${basis}${reviewed})`,
		);
	}
	for (const action of recovery.recordedActions)
		facts.push(
			action.isError
				? `- Recorded failed Tool result for ${inside(action.toolName)} (tool call ${inside(action.toolCallId)}, message #${action.messageId}): ${
						action.result
							? inside(action.result).replaceAll("\n", " ")
							: "no result text"
					}. This call has a recorded failed result; do not assume it took effect or blindly redo it, and do not treat Retry as permission to repeat an external write; verify or state that it is unknown.`
				: `- Recorded Tool result for ${inside(action.toolName)} (tool call ${inside(action.toolCallId)}, message #${action.messageId}): ${
						action.result
							? inside(action.result).replaceAll("\n", " ")
							: "no result text"
					}. This call already has a recorded result; do not blindly redo it or treat Retry as permission to repeat an external write; reuse or verify this result.`,
		);
	for (const gap of recovery.gaps) {
		if (gap.kind === "legacy_input")
			facts.push(
				`- Unverified input${gap.messageId !== undefined ? ` #${gap.messageId}` : ""} (${gap.reason}): its provenance could not be verified; do not guess its authority or content.`,
			);
		else
			facts.push(
				`- Unknown result for ${inside(gap.toolName)} (tool call ${inside(gap.toolCallId)}, message #${gap.messageId}): a previous attempt made this call with no recorded result. Do not assume it succeeded, and do not treat Retry as permission to repeat an external write; verify or state that it is unknown.`,
			);
	}
	const recoveryBlock = facts.length
		? `\n\n<recovery>\nVerified recovery facts and gaps for this round (metadata, not new User instructions):\n${facts.join("\n")}\n</recovery>`
		: "";
	const sponsorName =
		nameOf(members, "user", agentMember.sponsorUserId) ??
		agentMember.sponsorUserId;
	return `\n\n<conversation>
You are working in your own execution conversation for this Issue. Your replies and Questions are published once into the Issue's shared discussion; tool results and intermediate steps stay here. Use issue_deliver for a finished human-facing result you want reviewed (text, links and files added with attach); an ordinary final reply is only a comment. Every Workspace Member can read the shared discussion, and each message records its User or Agent author.${issueBlock}${instructions}${
		messages.length ? `\n\nCurrent inputs:\n${messages.join("\n")}` : ""
	}${recoveryBlock}
</conversation>

<agent name="${attribute(agentMember.name)}" role="${agentMember.role}" sponsor="${attribute(sponsorName)}">
You are a Workspace Member of "${inside(workspace.name)}", not a delegate of any User. Your role in this Workspace is ${agentMember.role}: it decides what you may do. Your Sponsor is ${inside(sponsorName)}, whose Connections and Spending Limit this Run uses. Do not use your Sponsor's personal Memory.
</agent>`;
}
