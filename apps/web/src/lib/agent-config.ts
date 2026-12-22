/** The Workspace Agent config shapes and save payload the Workspace Settings Agents section reads. */

/** The skill choices available to Workspace Members. */
export type WorkspaceAgentSkills = {
	allowedSkills: string[];
	skills: { name: string; description: string }[];
};

export type WorkspaceAgentConfig = {
	workspaceId: string;
	agentId: string;
	guidance: string;
	allowedSkillIds: string[] | null;
	configured: boolean;
	updatedByUserId: string | null;
	updatedAt: Date | string | null;
	definition: WorkspaceAgentSkills | null;
};

/** What the Agent config form edits. */
export type AgentConfigDraft = {
	guidance: string;
	inherit: boolean;
	selectedSkills: string[];
};

/** The PUT body: `allowedSkillIds` is left out while skill choices are unavailable so the stored value stays. */
export function workspaceAgentConfigInput(
	draft: AgentConfigDraft,
	definition: WorkspaceAgentSkills | null | undefined,
) {
	const base = { guidance: draft.guidance };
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
