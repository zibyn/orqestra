import type { AgentTool } from "@earendil-works/pi-agent-core";
import { arr, obj, opt, type Schema, str } from "@earendil-works/pi-schema";
import type { Ended, RunHandle } from "@orqestra/conversations";
import {
	DELIVERY_LIMITS,
	parseDeliveryLink,
	parseDeliveryText,
} from "@orqestra/conversations/shared";
import {
	recordAgentAttention,
	recordEvent,
	type WorkspaceAgentRunMode,
} from "@orqestra/workspaces";

const text = (t: string) => [{ type: "text" as const, text: t }];
// infers `execute`'s params from `parameters`, then fits the Agent's untyped Tool list
const tool = <T extends Schema>(t: AgentTool<T>) => t as unknown as AgentTool;

/** `s` unable to close the Workspace block, or a tag inside it, early. */
const inside = (s: string) => s.replace(/<\/workspace/gi, "<\\/workspace");

const runModePrompt: Record<WorkspaceAgentRunMode, string> = {
	plan_first:
		"Run mode: plan_first. Before changing files, Issues or external systems, present a short plan and wait for the User's confirmation using the ask_user Question tool. Only proceed after they approve.",
	ask_sensitive:
		"Run mode: ask_sensitive. Proceed with ordinary work, but before any sensitive action — deleting or overwriting data, publishing or sharing, spending, or external side effects — ask the User with the ask_user Question tool and wait for their answer.",
	auto_until_review:
		"Run mode: auto_until_review. Carry out the task autonomously without routine confirmation; use the ask_user Question tool only when truly blocked or an action is clearly risky, and present the result for the User's review when done.",
};

/**
 * The Workspace block of a Workspace Run's system prompt: the Workspace's name, the Brief as the Run started, then the
 * Agent Member's guidance and runMode instruction (guidance only, using the existing Question tool).
 * An empty Brief names the Workspace alone; nothing is invented to fill it.
 */
export const workspacePrompt = (
	name: string,
	brief: string,
	agent?: {
		guidance?: string;
		runMode?: WorkspaceAgentRunMode;
		/** The Run's working directory, such as its Issue's folder or a Subagent's own folder under it. */
		workdir?: string;
		/** Whether the Run is a Subagent, whose working directory is under its parent Issue's. */
		subagent?: boolean;
	},
) => {
	const guidance = agent?.guidance ?? "";
	const runMode = agent?.runMode;
	const workdir = agent?.workdir;
	return `\n\n<workspace name="${inside(name)}">\nThis Run belongs to the shared Workspace "${inside(name)}".\n\n/workspace is the Workspace's shared persistent Sandbox, shared with other Members and Runs: files, clones and experiment outputs there persist between Runs and Conversations.${
		workdir
			? ` Your own${agent?.subagent ? "" : " Issue"} working directory is ${workdir}; shared repositories and data at /workspace stay reachable.`
			: ""
	} Commit and push important outputs, or attach them to your reply.${
		brief ? `\n\n<workspace_brief>\n${inside(brief)}\n</workspace_brief>` : ""
	}${
		guidance
			? `\n\n<workspace_guidance>\n${inside(guidance)}\n</workspace_guidance>`
			: ""
	}${
		runMode
			? `\n\n<workspace_run_mode mode="${runMode}">\n${runModePrompt[runMode]}\n</workspace_run_mode>`
			: ""
	}\n</workspace>`;
};

/** The top-level Workspace Agent's `workspace_brief`: read the current Brief, or replace the whole text. */
export function workspaceBriefTool(
	workspace: NonNullable<RunHandle["workspace"]>,
): AgentTool {
	return tool({
		name: "workspace_brief",
		label: "Workspace Brief",
		description:
			"Read or replace the Workspace's Brief: the shared Markdown description of what this Workspace is, its scope and conventions, and where it stands. Omit `brief` to read the current text. Passing `brief` REPLACES THE WHOLE BRIEF: it is not appended or edited, so include everything the Brief should keep. The Workspace's Collaborators see the result, and it applies from the next Run.",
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
				const current = await workspace.readBrief();
				return {
					content: text(current || "The Workspace Brief is empty."),
					details: undefined,
				};
			}
			const saved = await workspace.updateBrief(brief);
			return {
				content: text(saved || "The Workspace Brief is now empty."),
				details: undefined,
			};
		},
	});
}

/** The top-level Issue Agent's Tool for submitting one explicit human-facing delivery; publication happens when saved. */
export function issueDeliverTool(run: RunHandle): AgentTool {
	const issueId = run.issue?.id;
	return tool({
		name: "issue_deliver",
		label: "Deliver the result to the people on the Issue",
		description:
			"Submit one explicit human-facing delivery on this Issue: the finished text, links and any files you attached with the attach Tool earlier in this turn. Only this Tool creates a reviewable deliverable; an ordinary final reply is only a comment. It never opens or closes the Issue and publishes nothing outside Orqestra. Submit once when the result is ready to review; refreshing, retrying or replaying the same call creates nothing twice. Before delivering, attach files with attach and, if a person must decide something, ask them with ask_user instead.",
		parameters: obj({
			text: str({ minLength: 1, maxLength: DELIVERY_LIMITS.text }),
			links: opt(
				arr(
					obj({
						url: str({ minLength: 1 }),
						title: opt(str({ maxLength: DELIVERY_LIMITS.linkTitle })),
					}),
					{ maxItems: DELIVERY_LIMITS.links },
				),
			),
		}),
		execute: async (_toolCallId, { text: body, links = [] }) => {
			if (!issueId)
				throw new Error("This conversation has no Issue to deliver to.");
			if (!run.agentMember || run.agentMember.role === "viewer")
				throw new Error("Your Workspace role cannot deliver on this Issue.");
			if (!body.trim())
				throw new Error("Write the delivered text or a short summary.");
			if (parseDeliveryText(body) === undefined)
				throw new Error(
					`The delivered text is at most ${DELIVERY_LIMITS.text} characters.`,
				);
			if (links.length > DELIVERY_LIMITS.links)
				throw new Error(
					`A delivery has at most ${DELIVERY_LIMITS.links} links.`,
				);
			for (const item of links) {
				const parsed = parseDeliveryLink(item, { normalizeUrl: false });
				if (!parsed.ok) {
					if (parsed.error === "protocol")
						throw new Error("Delivery links must be http or https URLs.");
					if (parsed.error === "title")
						throw new Error(
							`A link title is at most ${DELIVERY_LIMITS.linkTitle} characters.`,
						);
					throw new Error(`The link "${item.url}" is not a valid URL.`);
				}
			}
			return {
				content: text(
					`Delivered to the Issue (${links.length} link${links.length === 1 ? "" : "s"}).`,
				),
				details: { delivered: true },
			};
		},
	});
}

/** The Issue and Conversation a Run's Activity belongs to, when it is a top-level Agent's on an Issue comment. */
const runContext = (run: RunHandle) => {
	const { workspace, thread, issue, agentMember } = run;
	if (!workspace || !thread || !issue || !agentMember || run.isSubagent)
		return undefined;
	if (thread.agentId !== agentMember.id) return undefined;
	return { workspaceId: workspace.id, thread, issue, agentMember };
};

/**
 * Appends `run_started` to the Workspace Activity of the Issue the Conversation comments on. The Agent is the actor;
 * nothing of the Conversation's title or messages goes into the payload, only ids.
 */
export async function recordRunStarted(run: RunHandle): Promise<void> {
	const context = runContext(run);
	if (!context) return;
	await recordEvent(context.workspaceId, {
		actorKind: "agent",
		actorId: context.agentMember.id,
		kind: "run_started",
		subjectKind: "issue",
		subjectId: context.issue.id,
		payload: { agentId: context.agentMember.id },
	});
}

/**
 * Appends `run_ended` with its `outcome` to the Workspace Activity of the Issue the Conversation comments on. It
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
	await recordEvent(context.workspaceId, {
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
		const pending = question ? run.pendingQuestion : undefined;
		await recordAgentAttention({
			workspaceId: context.workspaceId,
			reason,
			subjectKind: pending ? "message" : "issue",
			subjectId: pending ? String(pending.publicMessageId) : context.issue.id,
			...(pending ? { issueId: context.issue.id } : {}),
			conversationId: context.thread.id,
			...(pending ? { messageId: pending.publicMessageId } : {}),
			agentId: context.agentMember.id,
		});
	} catch (error) {
		// Attention is a projection: a failure to write it does not fail the Run
		console.error("could not record the Run's Attention", error);
	}
}
