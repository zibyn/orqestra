import type { ToolPolicy } from "@orqestra/agents/shared";
import { type ToolName, toolName } from "@orqestra/tools/shared";

/** A platform Skill choice: stable ID, current name and whether a Run can use it now. */
export type WorkspaceAgentSkill = {
	id: string;
	name: string;
	description: string;
	available: boolean;
};

/** The platform Skill choices available to Workspace Members, by stable ID. */
export type WorkspaceAgentSkills = {
	allowedSkillIds: string[];
	skills: WorkspaceAgentSkill[];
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
	selectedSkillIds: string[];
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
			: definition.allowedSkillIds.filter((id) =>
					draft.selectedSkillIds.includes(id),
				),
	};
}

/** One of an Agent Definition's Tool Policy groups. */
export type ToolPolicyGroup = "builtin" | "mcp" | "skills";

/** A selectable item in a Tool Policy group. */
export type ToolPolicyChoice = {
	id: string;
	name: string;
	available: boolean;
};

/** Replaces one Tool Policy group, leaving the other groups and the Personal Tools source unchanged. */
export function setToolPolicyGroup(
	policy: ToolPolicy,
	group: ToolPolicyGroup,
	value: "all" | string[],
): ToolPolicy {
	if (group === "builtin") {
		const names = new Set<string>(toolName.options);
		return {
			...policy,
			builtin:
				value === "all"
					? "all"
					: value.filter((item): item is ToolName => names.has(item)),
		};
	}
	if (group === "mcp") return { ...policy, mcp: value };
	return { ...policy, skills: value };
}

/** The list kept when a group leaves All: its previous explicit choice, else every known entry, unavailable included. */
export function explicitToolGroupSelection(
	previous: readonly string[] | undefined,
	choices: readonly ToolPolicyChoice[],
): string[] {
	return previous ? [...previous] : choices.map((choice) => choice.id);
}

/** A group's accurate scope: all, or the chosen entries with those unavailable now still listed. */
export function toolGroupSummary(
	selection: "all" | readonly string[],
	choices: readonly ToolPolicyChoice[],
): {
	all: boolean;
	count: number;
	selected: ToolPolicyChoice[];
	unavailable: ToolPolicyChoice[];
} {
	if (selection === "all")
		return {
			all: true,
			count: choices.length,
			selected: [...choices],
			unavailable: [],
		};
	const byId = new Map(choices.map((choice) => [choice.id, choice]));
	const selected = selection.map(
		(id) => byId.get(id) ?? { id, name: id, available: false },
	);
	return {
		all: false,
		count: selected.length,
		selected,
		unavailable: selected.filter((choice) => !choice.available),
	};
}
