import type { AgentTool } from "@earendil-works/pi-agent-core";
import { obj, opt, type Schema, str } from "@earendil-works/pi-schema";
import type { RunHandle } from "@orqestra/conversations";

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
