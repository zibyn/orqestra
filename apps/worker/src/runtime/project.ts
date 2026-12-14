import type { AgentTool } from "@earendil-works/pi-agent-core";
import { obj, opt, type Schema, str } from "@earendil-works/pi-schema";
import type { Ended, RunHandle } from "@orqestra/conversations";
import {
	type ProjectAgentRunMode,
	recordAgentAttention,
	recordEvent,
} from "@orqestra/projects";

const text = (t: string) => [{ type: "text" as const, text: t }];
// infers `execute`'s params from `parameters`, then fits the Agent's untyped Tool list
const tool = <T extends Schema>(t: AgentTool<T>) => t as unknown as AgentTool;

/** `s` unable to close the Project block, or a tag inside it, early. */
const inside = (s: string) => s.replace(/<\/project/gi, "<\\/project");

const runModePrompt: Record<ProjectAgentRunMode, string> = {
	plan_first:
		"Run mode: plan_first. Before changing files, Issues or external systems, present a short plan and wait for the User's confirmation using the ask_user Question tool. Only proceed after they approve.",
	ask_sensitive:
		"Run mode: ask_sensitive. Proceed with ordinary work, but before any sensitive action — deleting or overwriting data, publishing or sharing, spending, or external side effects — ask the User with the ask_user Question tool and wait for their answer.",
	auto_until_review:
		"Run mode: auto_until_review. Carry out the task autonomously without routine confirmation; use the ask_user Question tool only when truly blocked or an action is clearly risky, and present the result for the User's review when done.",
};

/**
 * The Project block of a Project Run's system prompt: the Project's name, the Brief as the Run started, then the
 * Agent Member's guidance and runMode instruction (guidance only, using the existing Question tool).
 * An empty Brief names the Project alone; nothing is invented to fill it.
 */
export const projectPrompt = (
	name: string,
	brief: string,
	agent?: { guidance?: string; runMode?: ProjectAgentRunMode },
) => {
	const guidance = agent?.guidance ?? "";
	const runMode = agent?.runMode;
	return `\n\n<project name="${inside(name)}">\nThis Run belongs to the shared Project "${inside(name)}".${
		brief ? `\n\n<project_brief>\n${inside(brief)}\n</project_brief>` : ""
	}${
		guidance
			? `\n\n<project_guidance>\n${inside(guidance)}\n</project_guidance>`
			: ""
	}${
		runMode
			? `\n\n<project_run_mode mode="${runMode}">\n${runModePrompt[runMode]}\n</project_run_mode>`
			: ""
	}\n</project>`;
};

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

/** The Issue and Conversation a Run's Activity belongs to, when it is a top-level Agent's on an Issue comment. */
const runContext = (run: RunHandle) => {
	const { project, thread, issue, agentMember } = run;
	if (!project || !thread || !issue || !agentMember || run.isSubagent)
		return undefined;
	if (thread.agentId !== agentMember.id) return undefined;
	return { projectId: project.id, thread, issue, agentMember };
};

/**
 * Appends `run_started` to the Project Activity of the Issue the Conversation comments on. The Agent is the actor;
 * nothing of the Conversation's title or messages goes into the payload, only ids.
 */
export async function recordRunStarted(run: RunHandle): Promise<void> {
	const context = runContext(run);
	if (!context) return;
	await recordEvent(context.projectId, {
		actorKind: "agent",
		actorId: context.agentMember.id,
		kind: "run_started",
		subjectKind: "issue",
		subjectId: context.issue.id,
		payload: { agentId: context.agentMember.id },
	});
}

/**
 * Appends `run_ended` with its `outcome` to the Project Activity of the Issue the Conversation comments on. It
 * changes no Status: a Run ending, a failure included, never moves one. A Question or a Run that did not complete
 * also notifies the Sponsor, the starter and the Issue's Participants in their Inbox.
 */
export async function recordRunEnded(
	run: RunHandle,
	outcome: Ended["outcome"],
	{ question = false }: { question?: boolean } = {},
): Promise<void> {
	const context = runContext(run);
	if (!context) return;
	await recordEvent(context.projectId, {
		actorKind: "agent",
		actorId: context.agentMember.id,
		kind: "run_ended",
		subjectKind: "issue",
		subjectId: context.issue.id,
		payload: { agentId: context.agentMember.id, outcome },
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
			subjectKind: "issue",
			subjectId: context.issue.id,
			conversationId: context.thread.id,
			agentId: context.agentMember.id,
		});
	} catch (error) {
		// Attention is a projection: a failure to write it does not fail the Run
		console.error("could not record the Run's Attention", error);
	}
}
