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

const valueText = (value: unknown): string => {
	if (value === null || value === undefined) return "";
	if (Array.isArray(value)) return value.map(String).join(", ");
	if (typeof value === "object") {
		const person = value as { actorKind?: unknown; actorId?: unknown };
		if (typeof person.actorId === "string")
			return `${String(person.actorKind)}:${person.actorId}`;
		return JSON.stringify(value);
	}
	return String(value);
};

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
			return `- ${speaker}: ${inside(text).replaceAll("\n", " ")}`;
		});
	const fields = issue
		? issue.fields
				.map((field) => {
					const value = valueText(field.value);
					return value
						? `- ${field.name}${field.required ? " (required)" : ""}: ${inside(value)}`
						: undefined;
				})
				.filter((line): line is string => !!line)
		: [];
	const issueBlock = issue
		? `\n\n<issue title="${attribute(issue.issue.title)}" id="${issue.issue.id}">
Type: ${inside(issue.type.name)}
Status: ${inside(issue.status.name)}
Priority: ${issue.issue.priority}${
				issue.issue.dueAt ? `\nDue: ${issue.issue.dueAt.toISOString()}` : ""
			}
Participants: ${
				issue.participants
					.map((p) => nameOf(members, p.actorKind, p.actorId))
					.join(", ") || "none"
			}
${issue.issue.body ? `\n<body>\n${inside(issue.issue.body)}\n</body>` : ""}${
	fields.length ? `\nFields:\n${fields.join("\n")}` : ""
}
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
You are working in the Issue's comment conversation. Every Workspace Member can read it, and each message records its User or Agent author.${issueBlock}${
		messages.length ? `\n\nRecent messages:\n${messages.join("\n")}` : ""
	}
</conversation>

<agent name="${attribute(agentMember.name)}" role="${agentMember.role}" sponsor="${attribute(sponsorName)}">
You are a Workspace Member of "${inside(workspace.name)}", not a delegate of any User. Your role in this Workspace is ${agentMember.role}: it decides what you may do. Your Sponsor is ${inside(sponsorName)}, whose Connections and Spending Limit this Run uses. Do not use your Sponsor's personal Memory.
</agent>`;
}
