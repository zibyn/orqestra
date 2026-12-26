import type { Db } from "@orqestra/db";
import { live } from "@orqestra/db/live";
import { agent, mcpConnection, mcpServer, skill } from "@orqestra/db/schema";
import { decryptSecret } from "@orqestra/db/secret";
import { connectionStatus, type McpServices } from "@orqestra/mcp";
import type { SkillInfo, Skills } from "@orqestra/skills";
import type { ToolServices } from "@orqestra/tools";
import { mcpServerOf, mcpToolRef, type ToolRef } from "@orqestra/tools/shared";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { availableTools, resolveAgents, turnSkills } from "./index.ts";
import {
	type AgentSaveError,
	agentDefinition,
	agentId,
	decodeToolPolicy,
	definitionIssues,
} from "./shared.ts";

/** NOTIFY channel, no payload: an Agent Definition changed, reload them. */
const AGENTS_CHANNEL = "agents_changed";

export const agentInput = z.object({
	id: agentId,
	create: z.boolean(),
	definition: z.unknown(),
});

const isDefault = (stored: { definition: unknown } | undefined) =>
	!!stored && agentDefinition.parse(stored.definition).default;

/**
 * The Agent Definitions: `current()` resolved, and what Admins edit in /console/agents.
 * The only writer of Agent Definitions. Callers check that the User is an Admin.
 */
export function createAgents(
	db: Db,
	{
		skills,
		available,
	}: {
		/** Deleting a Skill goes through here, so it is forgotten after. */
		skills: Pick<Skills, "delete">;
		/** What a Run can use now, for the Agent form: the Tools', MCP Servers' and Skills' snapshots. */
		available: () => Promise<
			ToolServices &
				McpServices & {
					skills: Record<string, SkillInfo>;
					sandboxProvider?: unknown;
				}
		>;
	},
) {
	const stored = live(db, {
		channel: AGENTS_CHANNEL,
		load: async () => {
			const [rows, skillRows, mcpRows] = await Promise.all([
				db.select().from(agent).orderBy(agent.createdAt),
				db.select({ id: skill.id, name: skill.name }).from(skill),
				db.select({ id: mcpServer.id }).from(mcpServer),
			]);
			return resolveAgents(rows, {
				skills: skillRows,
				mcp: mcpRows.map((r) => r.id),
			});
		},
	});
	const { current } = stored;
	const { write } = stored;

	/** Removes a Tool or Skill from every Agent Definition that allows it, both legacy and Tool Policy forms. */
	const forget = (ref: { tool: ToolRef } | { skill: string; id?: string }) =>
		write(async (tx) => {
			const rows = await tx
				.select({ id: agent.id, definition: agent.definition })
				.from(agent);
			for (const row of rows) {
				const definition = forgetInDefinition(row.definition, ref);
				if (definition !== undefined)
					await tx
						.update(agent)
						.set({ definition })
						.where(eq(agent.id, row.id));
			}
		});

	return {
		current,
		write,
		close: () => stored.close(),
		forget,

		/** Deletes a Skill, then removes it from every Agent Definition. */
		async deleteSkill(name: string) {
			const [found] = await db
				.select({ id: skill.id })
				.from(skill)
				.where(eq(skill.name, name));
			await skills.delete(name);
			await forget({ skill: name, id: found?.id });
		},

		/** Agent Definitions as stored and as resolved, with what an Admin can pick from when editing one. */
		async list() {
			const [rows, usable, servers, skillRows] = await Promise.all([
				db.select().from(agent).orderBy(agent.createdAt),
				available(),
				db
					.select({ id: mcpServer.id, name: mcpServer.name })
					.from(mcpServer)
					.orderBy(mcpServer.createdAt),
				db
					.select({ id: skill.id, name: skill.name, enabled: skill.enabled })
					.from(skill)
					.orderBy(skill.name),
			]);
			const skillNames = skillRows.map((s) => s.name);
			const availableSkillNames = new Set(
				turnSkills(usable, { skills: skillNames }).map((s) => s.name),
			);
			const catalog = {
				skills: skillRows,
				mcp: servers.map((s) => s.id),
			};
			return {
				agents: rows.map((r) => {
					const definition = agentDefinition.parse(r.definition);
					const decoded = decodeToolPolicy(definition, catalog);
					return {
						id: r.id,
						definition,
						toolPolicy: decoded.policy,
						...(decoded.missingSkills.length
							? { missingSkills: decoded.missingSkills }
							: {}),
					};
				}),
				/** Every configured MCP Server, enabled or not. */
				mcpServers: servers,
				/** Built-in Tools with a usable Search Provider or Document Parser, and `mcp:<id>` of available MCP Servers. */
				availableTools: availableTools(usable),
				/** Every platform Skill by stable ID, enabled or not, and whether a Run can use it now. */
				platformSkills: skillRows.map((s) => ({
					...s,
					available: availableSkillNames.has(s.name),
				})),
				/** Every Skill's name, enabled or not. */
				skills: skillNames,
				/** Skills a Run can use: enabled, with a Sandbox Provider configured. */
				availableSkills: [...availableSkillNames],
			};
		},

		async save(
			input: z.infer<typeof agentInput>,
		): Promise<{ errors: Record<string, AgentSaveError> }> {
			const parsed = agentDefinition.safeParse(input.definition);
			if (!parsed.success)
				return {
					errors: Object.fromEntries(
						parsed.error.issues.map((i) => [
							i.path.join("."),
							{ code: "invalid", detail: i.message },
						]),
					),
				};
			const def = parsed.data;
			const errors: Record<string, AgentSaveError> = Object.fromEntries(
				definitionIssues(def).map((i) => [i.field, i.error]),
			);
			const stored = await db.query.agent.findFirst({
				where: eq(agent.id, input.id),
			});
			if (input.create && stored) errors.id = { code: "id_taken" };
			if (!input.create && !stored) errors.id = { code: "not_found" };
			// exactly one default: another Agent must take over instead
			if (isDefault(stored) && !def.default)
				errors.default = { code: "default_required" };
			if (Object.keys(errors).length) return { errors };

			await write(async (tx) => {
				// exactly one default: this one takes over
				if (def.default)
					await tx.execute(
						sql`update ${agent} set definition = definition || '{"default": false}'::jsonb where ${agent.id} <> ${input.id}`,
					);
				await tx
					.insert(agent)
					.values({ id: input.id, definition: def })
					.onConflictDoUpdate({ target: agent.id, set: { definition: def } });
			});
			return { errors: {} };
		},

		/**
		 * Turns on the Personal Tools source for the selected Agents, converting legacy definitions to the canonical
		 * Tool Policy without touching other Agents or other fields; reports each id that could not be saved.
		 */
		async enablePersonal(ids: string[]) {
			return write(async (tx) => {
				const [rows, skillRows, mcpRows] = await Promise.all([
					tx.select({ id: agent.id, definition: agent.definition }).from(agent),
					tx.select({ id: skill.id, name: skill.name }).from(skill),
					tx.select({ id: mcpServer.id }).from(mcpServer),
				]);
				const byId = new Map(rows.map((row) => [row.id, row]));
				const catalog = {
					skills: skillRows,
					mcp: mcpRows.map((row) => row.id),
				};
				const updated: string[] = [];
				const failed: { id: string; code: "not_found" | "invalid" }[] = [];
				for (const id of new Set(ids)) {
					const row = byId.get(id);
					if (!row) {
						failed.push({ id, code: "not_found" });
						continue;
					}
					const parsed = agentDefinition.safeParse(row.definition);
					if (!parsed.success) {
						failed.push({ id, code: "invalid" });
						continue;
					}
					const {
						tools: _tools,
						skills: _skills,
						toolPolicy,
						...rest
					} = parsed.data;
					const policy = toolPolicy
						? { ...toolPolicy, personal: true }
						: {
								...decodeToolPolicy(parsed.data, catalog).policy,
								personal: true,
							};
					const next = agentDefinition.safeParse({
						...rest,
						toolPolicy: policy,
					});
					if (!next.success) {
						failed.push({ id, code: "invalid" });
						continue;
					}
					await tx
						.update(agent)
						.set({ definition: next.data })
						.where(eq(agent.id, id));
					updated.push(id);
				}
				return { updated, failed };
			});
		},

		/** Its Conversations become read-only; Runs already using it finish. The default Agent cannot be deleted, so one always exists. */
		async delete(id: string) {
			const stored = await db.query.agent.findFirst({
				where: eq(agent.id, id),
			});
			if (isDefault(stored))
				throw new Error("The default Agent cannot be deleted");
			await write((tx) => tx.delete(agent).where(eq(agent.id, id)));
		},

		/**
		 * What a User's Connections page lists: every per-User OAuth MCP Server, disabled ones included, with the User's Connection
		 * to it and the Agents the User can pick that use it. Never a token.
		 */
		async userConnections(userId: string) {
			const [rows, { agents }] = await Promise.all([
				db
					.select({
						id: mcpServer.id,
						name: mcpServer.name,
						enabled: mcpServer.enabled,
						status: mcpConnection.status,
						tokens: mcpConnection.tokens,
						connectedAt: mcpConnection.connectedAt,
					})
					.from(mcpServer)
					.leftJoin(
						mcpConnection,
						and(
							eq(mcpConnection.mcpServerId, mcpServer.id),
							eq(mcpConnection.userId, userId),
						),
					)
					.where(eq(mcpServer.auth, "oauth"))
					.orderBy(mcpServer.createdAt),
				current(),
			]);
			return rows.map(
				({ enabled, status, tokens, connectedAt, ...server }) => ({
					...server,
					disabled: !enabled,
					agents: agents
						.filter(
							(a) =>
								a.pickable &&
								(a.toolPolicy
									? a.toolPolicy.mcp === "all" ||
										a.toolPolicy.mcp.includes(server.id)
									: a.tools === undefined ||
										a.tools.includes(mcpToolRef(server.id))),
						)
						.map((a) => a.name),
					status:
						tokens && status
							? connectionStatus({ status, tokens: decryptSecret(tokens) })
							: ("none" as const),
					connectedAt,
				}),
			);
		},
	};
}

export type Agents = ReturnType<typeof createAgents>;

/** Removes a forgotten Tool or Skill from a stored Definition, keeping its written format. */
function forgetInDefinition(
	definition: unknown,
	ref: { tool: ToolRef } | { skill: string; id?: string },
): unknown | undefined {
	if (
		!definition ||
		typeof definition !== "object" ||
		Array.isArray(definition)
	)
		return undefined;
	const current = definition as Record<string, unknown>;
	const next = { ...current };
	let changed = false;
	if ("tool" in ref) {
		if (Array.isArray(current.tools)) {
			const tools = current.tools.filter((t) => t !== ref.tool);
			if (tools.length !== current.tools.length) {
				next.tools = tools;
				changed = true;
			}
		}
		const policy = current.toolPolicy;
		if (policy && typeof policy === "object" && !Array.isArray(policy)) {
			const p = policy as Record<string, unknown>;
			const server = mcpServerOf(ref.tool);
			const key = server === undefined ? "builtin" : "mcp";
			const value = server ?? ref.tool;
			const list = p[key];
			if (Array.isArray(list)) {
				const filtered = list.filter((x) => x !== value);
				if (filtered.length !== list.length) {
					next.toolPolicy = { ...p, [key]: filtered };
					changed = true;
				}
			}
		}
	} else {
		if (Array.isArray(current.skills)) {
			const skills = current.skills.filter((s) => s !== ref.skill);
			if (skills.length !== current.skills.length) {
				next.skills = skills;
				changed = true;
			}
		}
		if (ref.id !== undefined) {
			const policy = current.toolPolicy;
			if (policy && typeof policy === "object" && !Array.isArray(policy)) {
				const p = policy as Record<string, unknown>;
				if (Array.isArray(p.skills)) {
					const skills = p.skills.filter((x) => x !== ref.id);
					if (skills.length !== p.skills.length) {
						next.toolPolicy = { ...p, skills };
						changed = true;
					}
				}
			}
		}
	}
	return changed ? next : undefined;
}
