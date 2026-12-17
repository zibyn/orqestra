/** The Workspace Agent config shapes, runMode list and save payload the Workspace Settings Agents section reads. */

export const agentRunModes = [
	"plan_first",
	"ask_sensitive",
	"auto_until_review",
] as const;

export type WorkspaceAgentRunMode = (typeof agentRunModes)[number];

/** The read-only Agent Definition preview served to Workspace Members with the config. */
export type WorkspaceAgentDefinitionPreview = {
	instructions: string;
	allowedSkills: string[];
	skills: { name: string; description: string }[];
	tools: string[];
	mcpServers: string[];
};

export type WorkspaceAgentConfig = {
	workspaceId: string;
	agentId: string;
	guidance: string;
	runMode: WorkspaceAgentRunMode;
	allowedSkillIds: string[] | null;
	configured: boolean;
	updatedByUserId: string | null;
	updatedAt: Date | string | null;
	definition: WorkspaceAgentDefinitionPreview | null;
};

/** What the Agent config form edits. */
export type AgentConfigDraft = {
	guidance: string;
	runMode: WorkspaceAgentRunMode;
	inherit: boolean;
	selectedSkills: string[];
};

/** The PUT body: `allowedSkillIds` is left out while the Definition preview is unavailable so the stored value stays. */
export function workspaceAgentConfigInput(
	draft: AgentConfigDraft,
	definition: WorkspaceAgentDefinitionPreview | null | undefined,
) {
	const base = { guidance: draft.guidance, runMode: draft.runMode };
	if (!definition) return base;
	return {
		...base,
		allowedSkillIds: draft.inherit
			? null
			: definition.allowedSkills.filter((name) =>
					draft.selectedSkills.includes(name),
				),
	};
}
