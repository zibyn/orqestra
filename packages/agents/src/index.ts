// No database at import: what resolves Agent Definitions and Turns, for any process (createAgents is in ./live)

import type { McpServices, McpSnapshot } from "@orqestra/mcp";
import {
	defaultModelOf,
	type Models,
	modelRef,
	resolveThinking,
	type ThinkingLevel,
} from "@orqestra/models";
import type { SkillInfo } from "@orqestra/skills";
import { availableBuiltinTools, type ToolServices } from "@orqestra/tools";
import {
	mcpToolRef,
	searchToolNames,
	splitToolRefs,
	type ToolName,
	type ToolRef,
} from "@orqestra/tools/shared";
import type { z } from "zod";
import {
	agentDefinition,
	type DecodedToolPolicy,
	decodeToolPolicy,
	definitionIssues,
	projectToolPolicy,
	type ToolPolicy,
	type ToolPolicyCatalog,
} from "./shared.ts";

export interface AgentDefinition {
	id: string;
	name: string;
	description: string;
	/** System prompt: the Markdown body. */
	instructions: string;
	/** As written; omitted means every Tool available to the Run, written means only those. */
	tools?: ToolRef[];
	/** Allowed Skills by name, as written; a Run gets the available ones from `turnSkills`. */
	skills: string[];
	/** Unified Tool selection; every resolved Definition has one. Hand-built legacy fixtures may omit it. */
	toolPolicy?: ToolPolicy;
	/** Old Skill names with no platform Skill now; kept missing, so a later same-named Skill never takes over. */
	missingSkills?: string[];
	/** The Model, `<provider>/<id>`, and thinking level it runs on as a Subagent; omitted, its parent's. */
	model?: string;
	thinking?: ThinkingLevel;
	/** Users can start Conversations with it; any Agent can be a Subagent template. */
	pickable: boolean;
	default: boolean;
}

/** The Agents a process offers: every resolved Agent Definition, and the default one. */
export interface AgentsSnapshot {
	agents: AgentDefinition[];
	defaultAgent: AgentDefinition;
}

export class InvalidAgents extends Error {
	override name = "InvalidAgents";
}

/** Resolves the stored Agent Definitions; throws InvalidAgents naming each bad Agent and field. */
export function resolveAgents(
	rows: { id: string; definition: unknown }[],
	catalog: ToolPolicyCatalog = {},
): AgentsSnapshot {
	const errors: string[] = [];
	const agents: AgentDefinition[] = [];
	for (const row of rows) {
		const fail = (field: string, message: string) =>
			errors.push(`Agent "${row.id}": ${field ? `${field}: ` : ""}${message}`);
		const parsed = agentDefinition.safeParse(row.definition);
		if (!parsed.success) {
			for (const issue of parsed.error.issues)
				fail(issueField(issue), issue.message);
			continue;
		}
		const def = parsed.data;
		for (const issue of definitionIssues(def)) fail(issue.field, issue.message);
		const decoded: DecodedToolPolicy = decodeToolPolicy(def, catalog);
		const base: AgentDefinition = {
			...def,
			id: row.id,
			toolPolicy: decoded.policy,
			...(decoded.missingSkills.length
				? { missingSkills: decoded.missingSkills }
				: {}),
		} as AgentDefinition;
		if (def.toolPolicy === undefined) {
			agents.push({ ...base, skills: def.skills ?? [] });
		} else {
			const projected = projectToolPolicy(def.toolPolicy, catalog);
			agents.push({
				...base,
				skills: projected.skills,
				...(projected.tools === undefined ? {} : { tools: projected.tools }),
			});
		}
	}

	const defaults = agents.filter((a) => a.default);
	if (defaults.length !== 1)
		errors.push(
			`exactly one Agent must be the default (found ${
				defaults.map((a) => a.id).join(", ") || "none"
			})`,
		);
	if (errors.length)
		throw new InvalidAgents(`Invalid configuration:\n  ${errors.join("\n  ")}`);
	return { agents, defaultAgent: defaults[0] };
}

const issueField = (issue: z.core.$ZodIssue) =>
	[
		...issue.path,
		...(issue.code === "unrecognized_keys" ? [issue.keys.join(", ")] : []),
	].join(".");

/**
 * A Subagent's system prompt: its template's instructions, none for the general worker, then whom it works for, which its
 * template, written for talking to Users, does not say. What reaches that agent is the platform's to hand over, not the prompt's.
 */
export const subagentInstructions = (instructions: string) =>
	[
		instructions,
		"You are working as a subagent: another agent gave you one task, and your replies go to that agent.",
	]
		.filter(Boolean)
		.join("\n\n");

/** The built-in Agent a Subagent without a template runs as: Search and Scrape (not Parse), no MCP Server, no Skill. */
const generalWorker: AgentDefinition = {
	id: "",
	name: "General worker",
	description: "",
	instructions: "",
	tools: [...searchToolNames],
	skills: [],
	toolPolicy: {
		builtin: [...searchToolNames],
		mcp: [],
		skills: [],
		personal: false,
	},
	pickable: false,
	default: false,
};

/**
 * The Agent, Model and thinking level for the next message of a Conversation.
 * A pick no longer enabled falls back to the default Model, the one an Admin marked or else the first enabled.
 * Returns undefined when the Agent was removed or no Model is enabled: the Conversation is then read-only.
 */
export function resolveTurn(
	config: Pick<Models, "models" | "defaultModel"> & {
		agents: AgentDefinition[];
		tools: ToolServices["tools"];
		mcpServers: McpSnapshot["mcpServers"];
	},
	/** null: the general worker, a Subagent started without a template. */
	agentId: string | null,
	picked: { model?: string; thinking?: ThinkingLevel } = {},
) {
	const agent =
		agentId === null
			? generalWorker
			: config.agents.find((a) => a.id === agentId);
	/** Whatever was picked: it titles the Conversation. */
	const defaultModel = defaultModelOf(config);
	if (!agent || !defaultModel) return undefined;
	const model =
		config.models.find((m) => modelRef(m) === picked.model) ?? defaultModel;
	const levels = resolveThinking(model);
	const thinking =
		picked.thinking && levels.allowed.includes(picked.thinking)
			? picked.thinking
			: levels.default;
	const available = availableTools(config);
	return {
		agent: { ...agent, tools: effectiveTools(agent, available) },
		model,
		defaultModel,
		thinking,
	};
}

/** The Tool entries that can be offered in a Run now: the available built-in Tools, then every MCP Server's Tools. */
export const availableTools = (
	services: ToolServices & McpServices,
): ToolRef[] => [
	...availableBuiltinTools(services),
	...Object.keys(services.mcpServers).map(mcpToolRef),
];

/** The Tools an Agent has in a Run: its Tool Policy's selected built-in Tools and MCP Servers, or the legacy fields. */
export const effectiveTools = (
	agent: Pick<AgentDefinition, "tools" | "toolPolicy">,
	available: readonly ToolRef[],
): ToolRef[] => {
	if (!agent.toolPolicy) return agent.tools ?? [...available];
	const { builtin, mcp } = splitToolRefs(available);
	const policy = agent.toolPolicy;
	const tools: ToolRef[] = policy.builtin === "all" ? builtin : policy.builtin;
	const servers: ToolRef[] =
		policy.mcp === "all" ? mcp.map(mcpToolRef) : policy.mcp.map(mcpToolRef);
	return [...tools, ...servers];
};

/**
 * Narrows an Agent's Skill selection to a Workspace's allowed platform Skill IDs. The IDs may name Skills that are
 * offline now; they stay selected and become usable again once enabled, and never match a same-named replacement.
 */
export function restrictSkillSelection(
	agent: Pick<AgentDefinition, "skills" | "toolPolicy">,
	allowedSkillIds: readonly string[],
	skills: Record<string, Pick<SkillInfo, "id">>,
): { skills: string[]; toolPolicy?: ToolPolicy } {
	const allowed = new Set(allowedSkillIds);
	if (!agent.toolPolicy) {
		const allowedNames = new Set(
			Object.entries(skills)
				.filter(([, info]) => allowed.has(info.id))
				.map(([name]) => name),
		);
		return {
			skills: (agent.skills ?? []).filter((name) => allowedNames.has(name)),
		};
	}
	const selected =
		agent.toolPolicy.skills === "all"
			? Object.values(skills)
					.map((info) => info.id)
					.filter((id) => allowed.has(id))
			: agent.toolPolicy.skills.filter((id) => allowed.has(id));
	const chosen = new Set(selected);
	return {
		toolPolicy: { ...agent.toolPolicy, skills: selected },
		skills: Object.entries(skills)
			.filter(([, info]) => chosen.has(info.id))
			.map(([name]) => name),
	};
}

/** The Skills a Run of `agent` offers: those its Tool Policy selects that are enabled, none without a Sandbox Provider. */
export const turnSkills = (
	config: { skills: Record<string, SkillInfo>; sandboxProvider?: unknown },
	agent: { skills?: readonly string[]; toolPolicy?: ToolPolicy },
) => {
	if (!config.sandboxProvider) return [];
	if (!agent.toolPolicy) {
		return (agent.skills ?? []).flatMap((name) => {
			const skill = config.skills[name];
			return skill ? [{ name, ...skill }] : [];
		});
	}
	const entries = Object.entries(config.skills).map(([name, skill]) => ({
		name,
		...skill,
	}));
	const selection = agent.toolPolicy.skills;
	if (selection === "all") return entries;
	const byId = new Map(entries.map((entry) => [entry.id, entry]));
	return selection.flatMap((id) => {
		const entry = byId.get(id);
		return entry ? [entry] : [];
	});
};

/** One Run's effective platform selection: the usable items, and selected ones unavailable now. */
export interface ToolScope {
	/** Whether Personal Tools are allowed by the Agent Definition. */
	personal: boolean;
	/** Built-in Tools usable now, in selection or platform order. */
	builtin: ToolName[];
	/** Platform MCP Servers usable now, by service id. */
	mcp: string[];
	/** The Tool entry for each usable built-in Tool and MCP Server. */
	tools: ToolRef[];
	/** Enabled Skill candidates, none without a Sandbox Provider. */
	skills: (SkillInfo & { name: string })[];
	/** Selected items unusable now, kept recognizable; a missing stable ID is never replaced by a same-named item. */
	unavailable: { builtin: ToolName[]; mcp: string[]; skills: string[] };
}

/**
 * The platform effective scope of an Agent's Tool Policy: selected Built-in Tools, MCP Servers and Skill candidates
 * that are usable now, and selected ones that are unavailable now. Stable IDs keep missing items recognizable.
 */
export function effectiveToolScope(
	platform: {
		tools: ToolServices["tools"];
		mcpServers: McpSnapshot["mcpServers"];
		skills: Record<string, SkillInfo>;
		sandboxProvider?: unknown;
	},
	agent: {
		tools?: ToolRef[];
		skills?: readonly string[];
		toolPolicy?: ToolPolicy;
		missingSkills?: readonly string[];
	},
): ToolScope {
	const skillsCatalog = Object.entries(platform.skills).map(([name, info]) => ({
		id: info.id,
		name,
	}));
	const decoded = agent.toolPolicy
		? {
				policy: agent.toolPolicy,
				missingSkills: [...(agent.missingSkills ?? [])],
			}
		: decodeToolPolicy(
				{ tools: agent.tools, skills: agent.skills },
				{ skills: skillsCatalog },
			);
	const policy = decoded.policy;

	const availableBuiltin = availableBuiltinTools(platform);
	const builtinSet = new Set<ToolName>(availableBuiltin);
	let builtin: ToolName[];
	let unavailableBuiltin: ToolName[];
	if (policy.builtin === "all") {
		builtin = availableBuiltin;
		unavailableBuiltin = [];
	} else {
		builtin = policy.builtin.filter((name) => builtinSet.has(name));
		unavailableBuiltin = policy.builtin.filter((name) => !builtinSet.has(name));
	}

	const availableMcp = Object.keys(platform.mcpServers);
	const mcpSet = new Set(availableMcp);
	let mcp: string[];
	let unavailableMcp: string[];
	if (policy.mcp === "all") {
		mcp = availableMcp;
		unavailableMcp = [];
	} else {
		mcp = policy.mcp.filter((id) => mcpSet.has(id));
		unavailableMcp = policy.mcp.filter((id) => !mcpSet.has(id));
	}

	const enabledById = new Map(
		Object.entries(platform.skills).map(([name, info]) => [
			info.id,
			{ name, ...info },
		]),
	);
	const hasSandbox = !!platform.sandboxProvider;
	let skills: (SkillInfo & { name: string })[];
	const unavailableSkills: string[] = [];
	if (policy.skills === "all") {
		skills =
			hasSandbox && enabledById.size
				? Object.entries(platform.skills).map(([name, info]) => ({
						name,
						...info,
					}))
				: [];
		if (!hasSandbox) unavailableSkills.push(...enabledById.keys());
	} else {
		skills = [];
		for (const id of policy.skills) {
			const entry = hasSandbox ? enabledById.get(id) : undefined;
			if (entry) skills.push(entry);
			else unavailableSkills.push(id);
		}
	}
	unavailableSkills.push(...decoded.missingSkills);

	return {
		personal: policy.personal,
		builtin,
		mcp,
		tools: [...builtin, ...mcp.map(mcpToolRef)],
		skills,
		unavailable: {
			builtin: unavailableBuiltin,
			mcp: unavailableMcp,
			skills: unavailableSkills,
		},
	};
}
