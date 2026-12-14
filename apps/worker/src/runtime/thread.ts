import type { Message } from "@earendil-works/pi-ai";
import type { RunHandle } from "@orqestra/conversations";
import { messageText } from "@orqestra/conversations/shared";
import { getIssue, listActivity, listMembers } from "@orqestra/projects";

/** `s` unable to close a block of the Issue prompt early. */
const inside = (s: string) =>
	s
		.replace(/<\/thread/gi, "<\\/thread")
		.replace(/<\/issue/gi, "<\\/issue")
		.replace(/<\/agent/gi, "<\\/agent");

const attribute = (s: string) => inside(s).replaceAll('"', "&quot;");

/** The name of a Project actor, as the Members list shows it. */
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
 * The Thread block of a top-level Project Agent's system prompt: the Thread it works in, its Participants and
 * linked Issue, the Issue's own context when linked, the recent messages and Activity, and the Agent's own place
 * in the Project. Empty for a Subagent. The Brief arrives separately, as the Run started.
 */
export async function projectThreadPrompt(run: RunHandle): Promise<string> {
	const { project, thread, agentMember } = run;
	// only the Thread's own top-level Agent: a Subagent's transcript is its own, not the Thread's
	if (!project || !thread || !agentMember || run.isSubagent) return "";
	const projectId = project.id;
	const members = await listMembers(projectId);
	// a link removed while the Run started leaves the Issue out, as a deleted one does
	const issue = run.issue
		? await getIssue("agent", agentMember.id, projectId, run.issue.id).catch(
				() => undefined,
			)
		: undefined;
	const activity = await listActivity("agent", agentMember.id, projectId, {
		subjectKind: "thread",
		subjectId: thread.id,
		limit: 20,
	}).catch(() => ({ events: [] }));
	const participants = thread.participants.length
		? thread.participants
				.map(
					(p) => `${nameOf(members, p.actorKind, p.actorId)} (${p.actorKind})`,
				)
				.join(", ")
		: "every Project Member";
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
					? issue.links.map((link) => `${link.url} (${link.kind})`).join(", ")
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
		: "\n\nThis Thread is not linked to an Issue.";
	const sponsorName =
		nameOf(members, "user", agentMember.sponsorUserId) ??
		agentMember.sponsorUserId;
	return `\n\n<thread title="${attribute(thread.title ?? "")}" visibility="${thread.visibility}">
You are working in the Project Thread "${inside(thread.title ?? "untitled")}". Its visibility is ${thread.visibility}${
		thread.visibility === "private"
			? ", so only its Participants can read it"
			: ", so every Project Member can read it"
	}.
Participants: ${participants}.${issueBlock}${
		messages.length ? `\n\nRecent messages:\n${messages.join("\n")}` : ""
	}${
		activity.events.length
			? `\n\nRecent activity:\n${activity.events
					.slice(-20)
					.map(
						(event) => `- ${event.kind} by ${event.actorKind}:${event.actorId}`,
					)
					.join("\n")}`
			: ""
	}
</thread>

<agent name="${attribute(agentMember.name)}" role="${agentMember.role}" sponsor="${attribute(sponsorName)}">
You are a Project Member of "${inside(project.name)}", not a delegate of any User. Your role in this Project is ${agentMember.role}: it decides what you may do. Your Sponsor is ${inside(sponsorName)}, whose Connections and Spending Limit this Run uses. Do not use your Sponsor's personal Memory.
</agent>`;
}
