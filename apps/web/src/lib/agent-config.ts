/** The Project Agent config shapes and runMode list the Project Settings Agents section reads. */

export const agentRunModes = [
	"plan_first",
	"ask_sensitive",
	"auto_until_review",
] as const;

export type ProjectAgentRunMode = (typeof agentRunModes)[number];

export type ProjectAgentConfig = {
	projectId: string;
	agentId: string;
	guidance: string;
	runMode: ProjectAgentRunMode;
	allowedSkillIds: string[] | null;
	configured: boolean;
	updatedByUserId: string | null;
	updatedAt: Date | string | null;
};
