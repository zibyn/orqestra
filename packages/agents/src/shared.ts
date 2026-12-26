// No Node imports: browser code can use this module (as @orqestra/agents/shared)
import { skillSelection } from "@orqestra/skills/shared";
import {
	mcpToolRef,
	splitToolRefs,
	type ToolRef,
	toolName,
	toolNames,
} from "@orqestra/tools/shared";
import { z } from "zod";

/** Every thinking level pi knows; which ones a Model offers is narrowed by `resolveThinking`. */
export const thinkingLevel = z.enum([
	"off",
	"minimal",
	"low",
	"medium",
	"high",
	"xhigh",
	"max",
]);

/** An Agent's id, used in `conversation.agent_id`. */
export const agentId = z
	.string()
	.regex(/^[a-z0-9][a-z0-9-]*$/, "lowercase letters, digits and dashes");

/** An Agent's Tool entry, as saved in its Definition: a built-in Tool, or `mcp:<id>` with an MCP Server's id (like an Agent's). */
export const toolRef = z.union([
	toolName,
	z.templateLiteral(["mcp:", agentId]),
]);

/** A group selection: every platform item now and added later, or only the listed identifiers. */
const allOr = <T extends z.ZodType>(item: T) =>
	z.union([z.literal("all"), z.array(item)]);

/**
 * An Agent Definition's unified Tool selection. Each platform group is `all` or listed stable identifiers; Personal
 * Tools are a source flag, never a list of personal resources or Users.
 */
export const toolPolicy = z.strictObject({
	/** Built-in Tools by existing Tool name; `all` includes Tools enabled later. */
	builtin: allOr(toolName),
	/** Platform MCP Servers by service id; `all` includes servers added later. */
	mcp: allOr(agentId),
	/** Platform Skills by stable ID; `all` includes Skills added later. */
	skills: skillSelection,
	/** Whether a personal Conversation may use the current User's Personal Tools. */
	personal: z.boolean(),
});
export type ToolPolicy = z.infer<typeof toolPolicy>;
export type ToolPolicyInput = z.input<typeof toolPolicy>;

// strict: an Agent Definition only says who the Agent is; the Model, thinking level and memory are the User's to pick,
// though it may name the Model and level it runs on as a Subagent
/** An Agent Definition as stored in the database (and edited in /console/agents), without its id. */
export const agentDefinition = z
	.strictObject({
		name: z.string().trim().min(1),
		description: z.string().trim().min(1),
		/** The system prompt, Markdown. */
		instructions: z.string(),
		/** Legacy selection: omitted means every Tool available to the Run; written means only those. */
		tools: z.array(toolRef).optional(),
		/** Legacy selection: allowed Skills by name; omitted means none. */
		skills: z.array(z.string()).optional(),
		/** Unified Tool selection; cannot be mixed with the legacy `tools` or `skills`. */
		toolPolicy: toolPolicy.optional(),
		/** The Model it runs on as a Subagent, `<provider>/<id>`; omitted, its parent's. Users still pick their own when they talk to it. */
		model: z.string().optional(),
		/** The thinking level it runs at as a Subagent; omitted, its parent's. */
		thinking: thinkingLevel.optional(),
		/** Users can start Conversations with it; otherwise it only serves as a Subagent template. */
		pickable: z.boolean().default(true),
		default: z.boolean().default(false),
	})
	.superRefine((def, ctx) => {
		if (
			def.toolPolicy !== undefined &&
			(def.tools !== undefined || def.skills !== undefined)
		)
			ctx.addIssue({
				code: "custom",
				path: ["toolPolicy"],
				message: "cannot mix a toolPolicy with legacy tools or skills",
			});
	});
export type AgentDefinitionInput = z.input<typeof agentDefinition>;

/** A platform Skill's stable ID and current name. */
export interface PlatformSkillRef {
	id: string;
	name: string;
}

/** The platform catalog a compatible decode or legacy projection may consult. */
export interface ToolPolicyCatalog {
	skills?: readonly PlatformSkillRef[];
	/** Platform MCP Server ids, to expand `mcp: "all"` for old callers. */
	mcp?: readonly string[];
}

/** A compatible decode: the canonical selection plus old Skill names no platform Skill has now. */
export interface DecodedToolPolicy {
	policy: ToolPolicy;
	/** Old Skill names with no matching platform Skill; kept missing, so a later same-named Skill never takes over. */
	missingSkills: string[];
}

/**
 * Reads either selection form into the canonical Tool Policy. A legacy omitted `tools` selects every built-in Tool and
 * platform MCP Server (ones added later included); a legacy list splits by its original type; legacy Skills omit to
 * none and resolve by ID through the catalog. Names that match no Skill stay in `missingSkills`.
 */
export function decodeToolPolicy(
	definition: {
		tools?: readonly ToolRef[];
		skills?: readonly string[];
		toolPolicy?: ToolPolicy;
	},
	catalog: ToolPolicyCatalog = {},
): DecodedToolPolicy {
	if (definition.toolPolicy !== undefined)
		return { policy: copyPolicy(definition.toolPolicy), missingSkills: [] };
	const tools = definition.tools;
	const split = tools === undefined ? undefined : splitToolRefs(tools);
	const byName = new Map(
		(catalog.skills ?? []).map((skill) => [skill.name, skill.id]),
	);
	const skills: string[] = [];
	const missingSkills: string[] = [];
	for (const name of definition.skills ?? []) {
		const id = byName.get(name);
		if (id === undefined) missingSkills.push(name);
		else skills.push(id);
	}
	return {
		policy: {
			builtin: split ? split.builtin : "all",
			mcp: split ? split.mcp : "all",
			skills,
			personal: false,
		},
		missingSkills,
	};
}

/** A fresh copy of a policy, so a decoded snapshot cannot mutate what was parsed. */
export function copyPolicy(policy: ToolPolicy): ToolPolicy {
	return {
		builtin: Array.isArray(policy.builtin) ? [...policy.builtin] : "all",
		mcp: Array.isArray(policy.mcp) ? [...policy.mcp] : "all",
		skills: Array.isArray(policy.skills) ? [...policy.skills] : "all",
		personal: policy.personal,
	};
}

/**
 * Projects a Tool Policy to the legacy `tools` and Skill names old callers read during the transition; 06 removes
 * this. A group `all` expands to the current platform entries when the legacy field cannot say `all`.
 */
export function projectToolPolicy(
	policy: ToolPolicy,
	catalog: ToolPolicyCatalog = {},
): { tools?: ToolRef[]; skills: string[] } {
	const { builtin, mcp } = policy;
	let tools: ToolRef[] | undefined;
	if (builtin === "all") {
		tools = mcp === "all" ? undefined : [...toolNames, ...mcp.map(mcpToolRef)];
	} else if (mcp === "all") {
		tools = [...builtin, ...(catalog.mcp ?? []).map(mcpToolRef)];
	} else tools = [...builtin, ...mcp.map(mcpToolRef)];
	const byId = new Map((catalog.skills ?? []).map((s) => [s.id, s.name]));
	const skills =
		policy.skills === "all"
			? (catalog.skills ?? []).map((s) => s.name)
			: policy.skills.flatMap((id) => {
					const name = byId.get(id);
					return name === undefined ? [] : [name];
				});
	return { ...(tools === undefined ? {} : { tools }), skills };
}

/** Why a field of an Agent Definition's save was refused, as a code the console translates; `detail` is zod's message for `invalid`. */
export type AgentSaveError =
	| {
			code:
				| "not_found"
				| "id_taken"
				| "default_required"
				| "default_not_pickable";
	  }
	| { code: "invalid"; detail: string };

/** Rules across fields of one definition; "exactly one default" spans all of them and is checked by the caller. */
export function definitionIssues(def: z.infer<typeof agentDefinition>) {
	const issues: { field: string; message: string; error: AgentSaveError }[] =
		[];
	if (def.default && !def.pickable)
		issues.push({
			field: "pickable",
			message: "the default Agent must be pickable by Users",
			error: { code: "default_not_pickable" },
		});
	return issues;
}

/** A name turned into an Agent or MCP Server id; "" when nothing usable is left (e.g. a Chinese name). */
export const slugify = (name: string) =>
	name
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "");
