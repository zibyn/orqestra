// No Node imports: browser code can use this module (as @orqestra/agents/shared)
import { skillSelection } from "@orqestra/skills/shared";
import { toolName } from "@orqestra/tools/shared";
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
export const agentDefinition = z.strictObject({
	name: z.string().trim().min(1),
	description: z.string().trim().min(1),
	/** The system prompt, Markdown. */
	instructions: z.string(),
	/** Unified Tool selection. */
	toolPolicy,
	/** The Model it runs on as a Subagent, `<provider>/<id>`; omitted, its parent's. Users still pick their own when they talk to it. */
	model: z.string().optional(),
	/** The thinking level it runs at as a Subagent; omitted, its parent's. */
	thinking: thinkingLevel.optional(),
	/** Users can start Conversations with it; otherwise it only serves as a Subagent template. */
	pickable: z.boolean().default(true),
	default: z.boolean().default(false),
});
export type AgentDefinitionInput = z.input<typeof agentDefinition>;

/** A fresh copy of a policy, so a parsed snapshot cannot mutate what it came from. */
export function copyPolicy(policy: ToolPolicy): ToolPolicy {
	return {
		builtin: Array.isArray(policy.builtin) ? [...policy.builtin] : "all",
		mcp: Array.isArray(policy.mcp) ? [...policy.mcp] : "all",
		skills: Array.isArray(policy.skills) ? [...policy.skills] : "all",
		personal: policy.personal,
	};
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
