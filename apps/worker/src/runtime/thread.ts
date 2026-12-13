import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { Message } from "@earendil-works/pi-ai";
import {
	arr,
	int,
	lit,
	obj,
	opt,
	type Schema,
	str,
	union,
} from "@earendil-works/pi-schema";
import type { Conversations, RunHandle } from "@orqestra/conversations";
import { messageText } from "@orqestra/conversations/shared";
import { getIssue, listActivity, listMembers } from "@orqestra/projects";

/** The Thread operations an Agent's Tools reach, as the Conversations service has them. */
export type ThreadsAccess = Pick<
	Conversations,
	"createThread" | "listThreads" | "getThread" | "assignAgent"
>;

const text = (t: string) => [{ type: "text" as const, text: t }];
// infers `execute`'s params from `parameters`, then fits the Agent's untyped Tool list
const tool = <T extends Schema>(t: AgentTool<T>) => t as unknown as AgentTool;

/** `s` unable to close a block of the Thread prompt early. */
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

/** The Agent a Run acts as, if it is a top-level Agent on a Thread with that Agent; none for anyone else. */
export const agentContext = (
	run: RunHandle,
	threads: ThreadsAccess | undefined,
):
	| {
			projectId: string;
			threadId: string;
			agentId: string;
			agentName: string;
			role: NonNullable<RunHandle["agentMember"]>["role"];
	  }
	| undefined => {
	if (
		!threads ||
		!run.project ||
		!run.thread ||
		!run.agentMember ||
		run.isSubagent
	)
		return undefined;
	if (run.thread.agentId !== run.agentMember.id) return undefined;
	return {
		projectId: run.project.id,
		threadId: run.thread.id,
		agentId: run.agentMember.id,
		agentName: run.agentMember.name,
		role: run.agentMember.role,
	};
};

const renderThread = (
	view: Awaited<ReturnType<ThreadsAccess["getThread"]>>,
) => {
	const messages = view.messages
		.slice(-20)
		.map(
			(m) =>
				`- ${m.authorKind ?? "unknown"}:${m.authorId ?? ""}: ${inside(
					messageText(m.message),
				).replaceAll("\n", " ")}`,
		)
		.join("\n");
	return [
		`Thread "${view.title ?? "untitled"}" (${view.visibility})`,
		`Id: ${view.id}`,
		`Agent: ${view.agent ? `${view.agent.name} (${view.agent.id})` : "none"}`,
		`Linked Issue: ${
			view.issue
				? `"${view.issue.title}" (${view.issue.status.name}) ${view.issue.id}`
				: "none"
		}`,
		`Participants: ${
			view.participants.length
				? view.participants.map((p) => `${p.actorKind}:${p.actorId}`).join(", ")
				: "every Project Member"
		}`,
		messages ? `Recent messages:\n${messages}` : "No messages yet.",
	].join("\n");
};

/**
 * The Thread Tools of a Project Thread's Agent: read, list and, for an Owner or Editor, create Threads in the
 * same Project. Listing and reading go through `@orqestra/conversations`, so a private Thread the Agent cannot
 * read stays missing.
 */
export function threadTools(
	context: {
		projectId: string;
		threadId: string;
		agentId: string;
		role: NonNullable<RunHandle["agentMember"]>["role"];
	},
	threads: ThreadsAccess,
): AgentTool[] {
	const { projectId, threadId, agentId } = context;
	const as = ["agent", agentId, projectId] as const;
	const read = tool({
		name: "thread_read",
		label: "Read a Thread",
		description:
			"Read one Thread of this Project, with its Participants, linked Issue and recent messages; this Thread by default.",
		parameters: obj({
			threadId: opt(str({ description: "This Thread otherwise" })),
		}),
		execute: async (_id, input) => {
			const view = await threads.getThread(...as, input.threadId || threadId);
			return { content: text(renderThread(view)), details: undefined };
		},
	});
	const list = tool({
		name: "thread_list",
		label: "List Threads",
		description:
			"The Threads of this Project you may read, newest first: project Threads, and private ones you take part in.",
		parameters: obj({
			visibility: opt(union([lit("project"), lit("private")])),
			q: opt(str({ description: "Match the Thread's title" })),
			limit: opt(int({ minimum: 1, maximum: 100 })),
		}),
		execute: async (_id, query) => {
			const page = await threads.listThreads(...as, {
				visibility: query.visibility,
				q: query.q,
				limit: query.limit ?? 50,
			});
			return {
				content: text(
					page.items.length
						? page.items
								.map(
									(item) =>
										`- ${item.title ?? "untitled"} (${item.visibility}) ${item.id}${
											item.issue ? ` linked Issue ${item.issue.title}` : ""
										}`,
								)
								.join("\n")
						: "No Threads.",
				),
				details: undefined,
			};
		},
	});
	if (context.role === "viewer") return [read, list];
	const create = tool({
		name: "thread_create",
		label: "Create a Thread",
		description:
			"Create a Thread in this Project. A private Thread takes a participant list of Project User ids; the Agent and its creator are Participants too. An Issue may be linked when the Thread starts.",
		parameters: obj({
			title: opt(str({ minLength: 1, maxLength: 200 })),
			visibility: opt(union([lit("project"), lit("private")])),
			agentId: opt(
				str({
					description: "An Agent Member of this Project to run the Thread",
				}),
			),
			participantIds: opt(
				arr(str(), {
					description: "User ids, for a private Thread's access list",
				}),
			),
			issueId: opt(str({ description: "An Issue of this Project to link" })),
		}),
		execute: async (_id, input) => {
			const created = await threads.createThread(...as, {
				title: input.title,
				visibility: input.visibility ?? "project",
				agentId: input.agentId,
				participantIds: input.participantIds,
				issueId: input.issueId,
			});
			return {
				content: text(
					`Created the Thread "${created.title ?? "untitled"}" (${created.visibility}): ${created.id}`,
				),
				details: { threadId: created.id },
			};
		},
	});
	return [read, list, create];
}
