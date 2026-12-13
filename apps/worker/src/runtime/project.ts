import type { AgentTool } from "@earendil-works/pi-agent-core";
import { obj, opt, type Schema, str } from "@earendil-works/pi-schema";
import type { Ended, RunHandle } from "@orqestra/conversations";
import { recordAgentAttention, recordEvent } from "@orqestra/projects";

const text = (t: string) => [{ type: "text" as const, text: t }];
// infers `execute`'s params from `parameters`, then fits the Agent's untyped Tool list
const tool = <T extends Schema>(t: AgentTool<T>) => t as unknown as AgentTool;

/** `s` unable to close the Project block, or a tag inside it, early. */
const inside = (s: string) => s.replace(/<\/project/gi, "<\\/project");

/**
 * The Project block of a Project Run's system prompt: the Project's name and the Brief as the Run started.
 * An empty Brief names the Project alone; nothing is invented to fill it.
 */
export const projectPrompt = (name: string, brief: string) =>
	`\n\n<project name="${inside(name)}">\nThis Run belongs to the shared Project "${inside(name)}".${
		brief ? `\n\n<project_brief>\n${inside(brief)}\n</project_brief>` : ""
	}\n</project>`;

/** The top-level Project Agent's `project_brief`: read the current Brief, or replace the whole text. */
export function projectBriefTool(
	project: NonNullable<RunHandle["project"]>,
): AgentTool {
	return tool({
		name: "project_brief",
		label: "Project Brief",
		description:
			"Read or replace the Project's Brief: the shared Markdown description of what this Project is, its scope and conventions, and where it stands. Omit `brief` to read the current text. Passing `brief` REPLACES THE WHOLE BRIEF: it is not appended or edited, so include everything the Brief should keep. The Project's Collaborators see the result, and it applies from the next Run.",
		parameters: obj({
			brief: opt(
				str({
					description:
						"The Brief's complete new text. It replaces the current Brief whole; omit to read.",
				}),
			),
		}),
		execute: async (_toolCallId, { brief }) => {
			if (brief === undefined) {
				const current = await project.readBrief();
				return {
					content: text(current || "The Project Brief is empty."),
					details: undefined,
				};
			}
			const saved = await project.updateBrief(brief);
			return {
				content: text(saved || "The Project Brief is now empty."),
				details: undefined,
			};
		},
	});
}

/** The Thread a Run's Activity belongs to, when it is a top-level Agent's on that Thread. */
const runThread = (run: RunHandle) => {
	const { project, thread, agentMember } = run;
	if (!project || !thread || !agentMember || run.isSubagent) return undefined;
	if (thread.agentId !== agentMember.id) return undefined;
	return { projectId: project.id, thread, agentMember };
};

/**
 * Appends `run_started` to the Project Activity of the Thread and its linked Issue. The Agent is the actor;
 * nothing of the Thread's title or messages goes into the payload, only ids and the Thread's visibility.
 */
export async function recordRunStarted(run: RunHandle): Promise<void> {
	const context = runThread(run);
	if (!context) return;
	const actor = {
		actorKind: "agent" as const,
		actorId: context.agentMember.id,
	};
	const payload = { agentId: context.agentMember.id };
	// a private Thread's Issue-subject row would show its existence to non-participants; the Thread-subject one stays hidden instead
	if (run.issue && context.thread.visibility !== "private")
		await recordEvent(context.projectId, {
			...actor,
			kind: "run_started",
			subjectKind: "issue",
			subjectId: run.issue.id,
			payload,
		});
	await recordEvent(context.projectId, {
		...actor,
		kind: "run_started",
		subjectKind: "thread",
		subjectId: context.thread.id,
		payload: { ...payload, visibility: context.thread.visibility },
	});
}

/**
 * Appends `run_ended` with its `outcome` to the Project Activity of the Thread and its linked Issue. It changes
 * no Status: a Run ending, a failure included, never moves one. A Question or a Run that did not complete also
 * notifies the Sponsor, the starter and the Issue's Participants in their Inbox.
 */
export async function recordRunEnded(
	run: RunHandle,
	outcome: Ended["outcome"],
	{ question = false }: { question?: boolean } = {},
): Promise<void> {
	const context = runThread(run);
	if (!context) return;
	const actor = {
		actorKind: "agent" as const,
		actorId: context.agentMember.id,
	};
	const payload = { agentId: context.agentMember.id, outcome };
	if (run.issue && context.thread.visibility !== "private")
		await recordEvent(context.projectId, {
			...actor,
			kind: "run_ended",
			subjectKind: "issue",
			subjectId: run.issue.id,
			payload,
		});
	await recordEvent(context.projectId, {
		...actor,
		kind: "run_ended",
		subjectKind: "thread",
		subjectId: context.thread.id,
		payload: { ...payload, visibility: context.thread.visibility },
	});
	const reason = question
		? "question"
		: outcome === "completed"
			? undefined
			: "run_failed";
	if (!reason) return;
	try {
		await recordAgentAttention({
			projectId: context.projectId,
			reason,
			subjectKind: run.issue ? "issue" : "thread",
			subjectId: run.issue ? run.issue.id : context.thread.id,
			conversationId: context.thread.id,
			agentId: context.agentMember.id,
		});
	} catch (error) {
		// Attention is a projection: a failure to write it does not fail the Run
		console.error("could not record the Run's Attention", error);
	}
}
