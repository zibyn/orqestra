import type { McpSnapshot } from "@orqestra/mcp";
import { type ModelSettings, resolveModels } from "@orqestra/models";
import type { SkillInfo } from "@orqestra/skills";
import type { ToolServices } from "@orqestra/tools";
import { describe, expect, it } from "vitest";
import {
	availableTools,
	effectiveToolScope,
	effectiveTools,
	resolveAgents,
	resolveTurn,
	subagentInstructions,
	turnSkills,
} from "./index";

/** Stored Models, Agent Definitions and what a Run can use; the Sandbox Provider is only passed on to `turnSkills`. */
type Settings = ModelSettings & {
	agents: { id: string; definition: unknown }[];
	tools?: ToolServices["tools"];
	mcpServers?: McpSnapshot["mcpServers"];
	skills?: Record<string, SkillInfo>;
	sandboxProvider?: unknown;
};
/** The Models and Agents side by side, as a process's snapshot holds them. */
const loadConfig = async ({
	agents,
	tools = {},
	mcpServers = {},
	skills = {},
	sandboxProvider,
	...settings
}: Settings) => {
	const models = await resolveModels(settings);
	return {
		...models,
		...resolveAgents(agents),
		tools,
		mcpServers,
		skills,
		sandboxProvider,
	};
};
const turnTools = (
	config: Awaited<ReturnType<typeof loadConfig>>,
	id: string | null,
) => {
	const turn = resolveTurn(config, id);
	return turn && effectiveTools(turn.agent.toolPolicy, availableTools(config));
};

const defaultPolicy = {
	builtin: "all",
	mcp: "all",
	skills: [],
	personal: false,
} as const;
const general = {
	name: "General",
	description: "Helps with anything",
	instructions: "You are a helpful assistant.",
	toolPolicy: defaultPolicy,
	default: true,
};
const agentWith = (fields: Record<string, unknown>) => ({
	name: "G",
	description: "d",
	instructions: "hi",
	toolPolicy: defaultPolicy,
	default: true,
	...fields,
});

const deepseek = (
	enabled = ["deepseek-flash", "deepseek-v4-pro"],
	provider: Partial<Settings["providers"][number]> = {},
	agents: Record<string, unknown> = { general },
): Settings => ({
	providers: [
		{ id: "deepseek", apiKey: "sk-test", baseUrl: null, ...provider },
	],
	enabledModels: enabled.map((id) => `deepseek/${id}`),
	modelPrices: {},
	agents: Object.entries(agents).map(([id, definition]) => ({
		id,
		definition,
	})),
});
const withAgents = (agents: Record<string, unknown>, enabled?: string[]) =>
	deepseek(enabled, {}, agents);

describe("loadConfig", () => {
	it("loads an Agent Definition with its instructions", async () => {
		const config = await loadConfig(deepseek());
		expect(config.defaultAgent).toEqual({
			id: "general",
			name: "General",
			description: "Helps with anything",
			instructions: "You are a helpful assistant.",
			pickable: true,
			default: true,
			toolPolicy: defaultPolicy,
		});
	});

	describe("Tools", () => {
		it("gives an Agent with the all groups every Tool available to the Run, including an MCP Server enabled since", async () => {
			const search = {
				provider: "tavily",
				apiKey: "k",
				baseUrl: "https://x",
			} as const;
			const before = await loadConfig({ ...deepseek(), tools: { search } });
			expect(turnTools(before, "general")).toEqual(["search"]);

			// the next Run reads the newer snapshot: the same Conversation picks the MCP Server up
			const after = await loadConfig({
				...deepseek(),
				tools: { search },
				mcpServers: {
					github: {
						name: "GitHub",
						url: "https://mcp.example.com/mcp",
						headers: {},
					},
				},
			});
			expect(turnTools(after, "general")).toEqual(["search", "mcp:github"]);
		});

		it("gives an Agent with selected Tools only those, even when more are available", async () => {
			const config = await loadConfig({
				...withAgents({
					general: agentWith({
						toolPolicy: {
							builtin: ["search"],
							mcp: [],
							skills: [],
							personal: false,
						},
					}),
				}),
				tools: {
					search: { provider: "tavily", apiKey: "k", baseUrl: "https://x" },
					scrape: { provider: "tavily", apiKey: "k", baseUrl: "https://x" },
				},
				mcpServers: {
					github: {
						name: "GitHub",
						url: "https://mcp.example.com/mcp",
						headers: {},
					},
				},
			});
			expect(turnTools(config, "general")).toEqual(["search"]);
		});

		it("keeps the all platform groups dynamic and Skills disabled unless selected", async () => {
			const search = {
				provider: "tavily",
				apiKey: "k",
				baseUrl: "https://x",
			} as const;
			const server = (name: string) => ({
				name,
				url: `https://${name}.example.com/mcp`,
				headers: {},
			});
			const base = await loadConfig({
				...withAgents({
					general: agentWith({}),
					empty: agentWith({
						default: false,
						toolPolicy: {
							builtin: [],
							mcp: [],
							skills: [],
							personal: false,
						},
					}),
				}),
				tools: { search },
				mcpServers: { github: server("github") },
				sandboxProvider: {},
			});
			const pdf = {
				id: "00000000-0000-4000-8000-000000000001",
				versionId: 1,
				description: "pdf things",
				disableModelInvocation: false,
			};
			expect(base.defaultAgent.toolPolicy).toEqual({
				builtin: "all",
				mcp: "all",
				skills: [],
				personal: false,
			});
			expect(base.agents.find((a) => a.id === "empty")?.toolPolicy).toEqual({
				builtin: [],
				mcp: [],
				skills: [],
				personal: false,
			});
			expect(turnTools(base, "general")).toEqual(["search", "mcp:github"]);
			expect(turnTools(base, "empty")).toEqual([]);

			// a platform MCP Server added later reaches the all group, never the explicit empty group; a new Skill
			// never enters an empty Skills selection
			const after = {
				...base,
				mcpServers: {
					github: server("github"),
					wiki: server("wiki"),
				},
				skills: {
					pdf,
					doc: { ...pdf, id: "00000000-0000-4000-8000-000000000002" },
				},
			};
			expect(turnTools(after, "general")).toEqual([
				"search",
				"mcp:github",
				"mcp:wiki",
			]);
			expect(turnTools(after, "empty")).toEqual([]);
			expect(turnSkills(after, base.defaultAgent)).toEqual([]);
			expect(
				turnSkills(after, base.agents.find((a) => a.id === "empty")!),
			).toEqual([]);
		});

		it("keeps the four Tool Policy shapes, and lets a new platform service reach only an all group", async () => {
			const agents = {
				general: agentWith({}),
				empty: agentWith({
					default: false,
					toolPolicy: {
						builtin: [],
						mcp: [],
						skills: [],
						personal: false,
					},
				}),
				one: agentWith({
					default: false,
					toolPolicy: {
						builtin: [],
						mcp: ["github"],
						skills: [],
						personal: false,
					},
				}),
				mixed: agentWith({
					default: false,
					toolPolicy: {
						builtin: ["search"],
						mcp: ["github"],
						skills: [],
						personal: false,
					},
				}),
			};
			const before = await loadConfig(withAgents(agents));
			expect(
				Object.fromEntries(
					before.agents.map((a) => [a.id, turnTools(before, a.id)]),
				),
			).toEqual({
				general: [],
				empty: [],
				one: ["mcp:github"],
				mixed: ["search", "mcp:github"],
			});

			const after = await loadConfig({
				...withAgents(agents),
				tools: {
					search: { provider: "tavily", apiKey: "k", baseUrl: "https://x" },
					scrape: { provider: "tavily", apiKey: "k", baseUrl: "https://x" },
				},
				mcpServers: {
					github: {
						name: "GitHub",
						url: "https://mcp.example.com/mcp",
						headers: {},
					},
					wiki: {
						name: "Wiki",
						url: "https://wiki.example.com/mcp",
						headers: {},
					},
				},
			});
			expect(
				Object.fromEntries(
					after.agents.map((a) => [a.id, turnTools(after, a.id)]),
				),
			).toEqual({
				general: ["search", "scrape", "mcp:github", "mcp:wiki"],
				empty: [],
				one: ["mcp:github"],
				mixed: ["search", "mcp:github"],
			});
		});
	});

	describe("Tool Policy", () => {
		const pdf = {
			id: "00000000-0000-4000-8000-000000000001",
			versionId: 1,
			description: "pdf things",
			disableModelInvocation: false,
		};
		const doc = {
			id: "00000000-0000-4000-8000-000000000002",
			versionId: 2,
			description: "doc things",
			disableModelInvocation: true,
		};
		const manual = {
			id: "00000000-0000-4000-8000-000000000003",
			versionId: 1,
			description: "manual things",
			disableModelInvocation: true,
		};
		const tavily = {
			provider: "tavily",
			apiKey: "k",
			baseUrl: "https://x",
		} as const;
		const server = (name: string) => ({
			name,
			url: `https://${name}.example.com/mcp`,
			headers: {},
		});
		const base = {
			tools: { search: tavily, scrape: tavily },
			mcpServers: { github: server("github"), wiki: server("wiki") },
			skills: { pdf, doc },
			sandboxProvider: {},
		};

		it("derives a Run's Tools and Skills from the all, selected and empty groups", async () => {
			const config = await loadConfig({
				...withAgents({
					general: agentWith({
						toolPolicy: {
							builtin: "all",
							mcp: ["github"],
							skills: "all",
							personal: true,
						},
					}),
					narrowed: agentWith({
						default: false,
						toolPolicy: {
							builtin: ["search"],
							mcp: ["wiki"],
							skills: [pdf.id],
							personal: false,
						},
					}),
					none: agentWith({
						default: false,
						toolPolicy: {
							builtin: [],
							mcp: [],
							skills: [],
							personal: false,
						},
					}),
				}),
				...base,
			});
			expect(turnTools(config, "general")).toEqual([
				"search",
				"scrape",
				"mcp:github",
			]);
			expect(
				turnSkills(config, config.agents.find((a) => a.id === "general")!),
			).toEqual([
				{ name: "pdf", ...pdf },
				{ name: "doc", ...doc },
			]);
			expect(turnTools(config, "narrowed")).toEqual(["search", "mcp:wiki"]);
			expect(
				turnSkills(config, config.agents.find((a) => a.id === "narrowed")!),
			).toEqual([{ name: "pdf", ...pdf }]);
			expect(turnTools(config, "none")).toEqual([]);
			expect(
				turnSkills(config, config.agents.find((a) => a.id === "none")!),
			).toEqual([]);
			expect(config.agents[0]?.toolPolicy.personal).toBe(true);
		});

		it("keeps a canonical Tool Policy as stored, without legacy projections or missing-name fallback", async () => {
			const gone = "00000000-0000-4000-8000-000000000009";
			const config = await loadConfig({
				...withAgents({
					general: agentWith({
						toolPolicy: {
							builtin: ["search"],
							mcp: ["github"],
							skills: [pdf.id, gone],
							personal: false,
						},
					}),
				}),
				mcpServers: { github: server("github") },
				skills: { pdf },
				sandboxProvider: {},
			});
			expect(config.defaultAgent.toolPolicy).toEqual({
				builtin: ["search"],
				mcp: ["github"],
				skills: [pdf.id, gone],
				personal: false,
			});
			expect(config.defaultAgent).not.toHaveProperty("tools");
			expect(config.defaultAgent).not.toHaveProperty("skills");
			expect(config.defaultAgent).not.toHaveProperty("missingSkills");
			expect(
				effectiveToolScope(config, config.defaultAgent).unavailable.skills,
			).toEqual([gone]);
		});

		it("includes platform items added later only in the all groups", async () => {
			const agents = {
				general: agentWith({
					toolPolicy: {
						builtin: "all",
						mcp: "all",
						skills: "all",
						personal: false,
					},
				}),
				narrowed: agentWith({
					default: false,
					toolPolicy: {
						builtin: ["search"],
						mcp: ["github"],
						skills: [pdf.id],
						personal: false,
					},
				}),
			};
			const config = await loadConfig({ ...withAgents(agents), ...base });
			const after = await loadConfig({
				...withAgents(agents),
				tools: {
					...base.tools,
					parse: { baseUrl: "https://parse", apiKey: "k" },
				},
				mcpServers: { ...base.mcpServers, docs: server("docs") },
				skills: { ...base.skills, manual },
				sandboxProvider: {},
			});
			expect(turnTools(config, "general")).toEqual([
				"search",
				"scrape",
				"mcp:github",
				"mcp:wiki",
			]);
			expect(turnTools(after, "general")).toEqual([
				"search",
				"scrape",
				"parse",
				"mcp:github",
				"mcp:wiki",
				"mcp:docs",
			]);
			expect(
				turnSkills(after, after.agents.find((a) => a.id === "general")!),
			).toEqual([
				{ name: "pdf", ...pdf },
				{ name: "doc", ...doc },
				{ name: "manual", ...manual },
			]);
			expect(turnTools(after, "narrowed")).toEqual(["search", "mcp:github"]);
			expect(
				turnSkills(after, after.agents.find((a) => a.id === "narrowed")!),
			).toEqual([{ name: "pdf", ...pdf }]);
		});

		it("reports usable items and keeps offline, missing and same-named replacements out", async () => {
			const goneSkill = "00000000-0000-4000-8000-000000000009";
			const config = await loadConfig({
				...withAgents({
					narrowed: agentWith({
						default: true,
						toolPolicy: {
							builtin: ["parse", "search"],
							mcp: ["github", "gone"],
							skills: [pdf.id, goneSkill],
							personal: true,
						},
					}),
				}),
				tools: { search: tavily },
				mcpServers: { github: server("github") },
				skills: { pdf },
				sandboxProvider: {},
			});
			const narrowed = config.agents.find((a) => a.id === "narrowed")!;
			expect(effectiveToolScope(config, narrowed)).toEqual({
				personal: true,
				builtin: ["search"],
				mcp: ["github"],
				tools: ["search", "mcp:github"],
				skills: [{ name: "pdf", ...pdf }],
				unavailable: {
					builtin: ["parse"],
					mcp: ["gone"],
					skills: [goneSkill],
				},
			});
			// the same name now belongs to another stable ID: the missing selection is not replaced
			const replaced = await loadConfig({
				...withAgents({
					narrowed: agentWith({
						default: true,
						toolPolicy: {
							builtin: ["search"],
							mcp: [],
							skills: [goneSkill],
							personal: false,
						},
					}),
				}),
				tools: { search: tavily },
				mcpServers: {},
				skills: { pdf: { ...pdf, id: "00000000-0000-4000-8000-000000000010" } },
				sandboxProvider: {},
			});
			const byId = replaced.agents.find((a) => a.id === "narrowed")!;
			expect(turnSkills(replaced, byId)).toEqual([]);
			expect(effectiveToolScope(replaced, byId).unavailable.skills).toEqual([
				goneSkill,
			]);

			// no Sandbox Provider: selected Skills stay recognized as unavailable
			const noSandbox = await loadConfig({
				...withAgents({
					narrowed: agentWith({
						default: true,
						toolPolicy: {
							builtin: ["search"],
							mcp: [],
							skills: [pdf.id],
							personal: false,
						},
					}),
				}),
				tools: { search: tavily },
				mcpServers: {},
				skills: { pdf },
			});
			expect(
				effectiveToolScope(
					noSandbox,
					noSandbox.agents.find((a) => a.id === "narrowed")!,
				).skills,
			).toEqual([]);
			expect(
				effectiveToolScope(
					noSandbox,
					noSandbox.agents.find((a) => a.id === "narrowed")!,
				).unavailable.skills,
			).toEqual([pdf.id]);
		});
	});

	describe("Skills", () => {
		const ids: Record<string, string> = {
			pdf: "00000000-0000-4000-8000-0000000000a1",
			off: "00000000-0000-4000-8000-0000000000a2",
			gone: "00000000-0000-4000-8000-0000000000a3",
			unused: "00000000-0000-4000-8000-0000000000a4",
		};
		const skill = (name: string) => ({
			id: ids[name],
			versionId: 1,
			description: `${name} things`,
			disableModelInvocation: false,
		});
		const orrery = {
			url: "http://orrery.internal",
			token: "orr_1_s",
			template: null,
			cpu: 2,
			memory: 2147483648,
		};
		const policyWithSkills = (skills: string[]) => ({
			...defaultPolicy,
			skills,
		});
		const load = async (sandboxProvider?: Settings["sandboxProvider"]) => ({
			...(await loadConfig({
				...withAgents({
					general: agentWith({
						toolPolicy: policyWithSkills([ids.pdf, ids.off, ids.gone]),
					}),
					template: agentWith({
						default: false,
						pickable: false,
						toolPolicy: policyWithSkills([ids.off]),
					}),
					plain: agentWith({ default: false }),
				}),
				sandboxProvider,
				// the Skills' snapshot: "off" is disabled
				skills: { pdf: skill("pdf"), unused: skill("unused") },
			})),
		});

		it("keeps an Agent's Tool Policy Skills as written", async () => {
			const config = await load(orrery);
			expect(config.agents.map((a) => [a.id, a.toolPolicy.skills])).toEqual([
				["general", [ids.pdf, ids.off, ids.gone]],
				["template", [ids.off]],
				["plain", []],
			]);
		});

		it("offers a Run only the enabled Skills the Agent allows", async () => {
			const config = await load(orrery);
			expect(turnSkills(config, config.defaultAgent)).toEqual([
				{
					name: "pdf",
					id: ids.pdf,
					versionId: 1,
					description: "pdf things",
					disableModelInvocation: false,
				},
			]);
		});

		it("offers none without a Sandbox Provider", async () => {
			const config = await load();
			expect(turnSkills(config, config.defaultAgent)).toEqual([]);
		});

		it("offers no Skills when the selection is empty", async () => {
			const config = {
				...(await loadConfig({
					...withAgents({
						general: agentWith({}),
						empty: agentWith({ default: false }),
					}),
					sandboxProvider: orrery,
				})),
				skills: { pdf: skill("pdf") },
			};
			expect(config.agents.map((a) => [a.id, a.toolPolicy.skills])).toEqual([
				["general", []],
				["empty", []],
			]);
			for (const a of config.agents) expect(turnSkills(config, a)).toEqual([]);
		});

		it("offers a referenced Skill again once it is enabled after being disabled", async () => {
			const agent = agentWith({
				toolPolicy: policyWithSkills([ids.pdf]),
			});
			const disabled = { skills: {}, sandboxProvider: orrery };
			expect(turnSkills(disabled, agent)).toEqual([]);
			const enabled = {
				skills: { pdf: skill("pdf") },
				sandboxProvider: orrery,
			};
			expect(turnSkills(enabled, agent)).toEqual([
				{
					name: "pdf",
					id: ids.pdf,
					versionId: 1,
					description: "pdf things",
					disableModelInvocation: false,
				},
			]);
		});

		it("gives the general worker no Skill, a Subagent from a template the template's", async () => {
			const config = await load(orrery);
			expect(resolveTurn(config, null)?.agent.toolPolicy.skills).toEqual([]);
			expect(resolveTurn(config, "template")?.agent.toolPolicy.skills).toEqual([
				ids.off,
			]);
		});
	});

	describe("rejects invalid configuration", () => {
		const fails = async (agents: Record<string, unknown>, pattern: RegExp) => {
			await expect(loadConfig(withAgents(agents))).rejects.toThrow(pattern);
		};

		it("no default Agent", () =>
			fails(
				{ general: { ...general, default: false } },
				/exactly one Agent must be the default \(found none\)/,
			));

		it("two default Agents", () =>
			fails(
				{ general, other: general },
				/exactly one Agent must be the default \(found general, other\)/,
			));

		it("a default Agent Users cannot pick", () =>
			fails(
				{ general: { ...general, pickable: false } },
				/Agent "general": pickable/,
			));

		it("a missing name", () =>
			fails({ general: { ...general, name: undefined } }, /"general": name/));

		it("a field the definition does not know, such as a user", () =>
			fails({ general: { ...general, userId: "u1" } }, /"general": .*userId/));

		it("a Model, thinking level, memory or compaction, which are not the Agent's", () =>
			fails(
				{
					general: agentWith({
						models: ["deepseek/deepseek-flash"],
						defaultModel: "deepseek/deepseek-flash",
						memory: true,
						compaction: { reserveTokens: 1000 },
					}),
				},
				/"general": models, defaultModel, memory, compaction/,
			));

		it("a thinking level it may run at as a Subagent that is none, such as the allowed levels of old", () =>
			fails(
				{ general: agentWith({ thinking: { default: "low" } }) },
				/"general": thinking/,
			));

		it("an unknown Tool", () =>
			fails(
				{
					general: agentWith({
						toolPolicy: {
							...defaultPolicy,
							builtin: ["search", "browse"],
						},
					}),
				},
				/"general": toolPolicy/,
			));

		it("a malformed MCP Server entry", () =>
			fails(
				{
					general: agentWith({
						toolPolicy: {
							...defaultPolicy,
							mcp: ["mcp:Not Valid"],
						},
					}),
				},
				/"general": toolPolicy/,
			));

		it("a legacy tools or skills definition", async () => {
			await fails(
				{ general: agentWith({ tools: ["search"] }) },
				/"general": tools/,
			);
			await fails(
				{ general: agentWith({ skills: ["pdf"] }) },
				/"general": skills/,
			);
			await fails(
				{
					general: agentWith({
						tools: ["search"],
						toolPolicy: defaultPolicy,
					}),
				},
				/"general": tools/,
			);
		});

		it("a malformed Tool Policy that could widen scope or name personal resources", async () => {
			const policy = {
				builtin: "all",
				mcp: "all",
				skills: "all",
				personal: false,
			};
			for (const bad of [
				{ ...policy, skills: ["not-a-uuid"] },
				{ ...policy, builtin: ["browse"] },
				{ ...policy, mcp: ["mcp:github"] },
				{ ...policy, personal: "yes" },
				{ ...policy, userId: "u1" },
				{ builtin: "all", mcp: "all", skills: "all" },
			])
				await fails(
					{ general: agentWith({ toolPolicy: bad }) },
					/"general": toolPolicy/,
				);
		});
	});
});

describe("resolveTurn", () => {
	const load = (defaultModel?: string) =>
		loadConfig({ ...deepseek(), defaultModel });

	it("uses the first enabled Model and its default thinking level when nothing is marked or picked", async () => {
		const turn = resolveTurn(await load(), "general");
		expect(turn?.model.id).toBe("deepseek-flash");
		expect(turn?.thinking).toBe("low");
		expect(turn?.agent.id).toBe("general");
	});

	it("uses the Model an Admin marked as the default", async () => {
		const turn = resolveTurn(await load("deepseek/deepseek-v4-pro"), "general");
		expect(turn?.model.id).toBe("deepseek-v4-pro");
		expect(turn?.defaultModel.id).toBe("deepseek-v4-pro");
	});

	it("keeps any enabled Model and thinking level picked for the message", async () => {
		const turn = resolveTurn(await load(), "general", {
			model: "deepseek/deepseek-v4-pro",
			thinking: "max",
		});
		expect(turn?.model.id).toBe("deepseek-v4-pro");
		expect(turn?.thinking).toBe("max");
		// the Conversation's title comes from the default Model, whatever was picked
		expect(turn?.defaultModel.id).toBe("deepseek-flash");
	});

	it("falls back to the default Model once the picked one is no longer enabled", async () => {
		const turn = resolveTurn(await load(), "general", {
			model: "deepseek/removed-model",
			thinking: "high",
		});
		expect(turn?.model.id).toBe("deepseek-flash");
		expect(turn?.thinking).toBe("high");
	});

	it("falls back to the Model's default level when the picked one is not offered", async () => {
		const turn = resolveTurn(await load(), "general", {
			model: "deepseek/deepseek-v4-pro",
			thinking: "low",
		});
		expect(turn?.thinking).toBe("high");
	});

	it("runs a Subagent without a template as the general worker, on the picked Model, Search and Scrape but neither Parse nor an MCP Server", async () => {
		const turn = resolveTurn(await load(), null, {
			model: "deepseek/deepseek-v4-pro",
		});
		expect(turn?.model.id).toBe("deepseek-v4-pro");
		// its only instructions are those every Subagent gets
		expect(turn?.agent.instructions).toBe("");
		expect(turnTools(await load(), null)).toEqual(["search", "scrape"]);
	});

	it("returns nothing once the Agent is removed or no Model is enabled, so the Conversation is read-only", async () => {
		expect(resolveTurn(await load(), "deleted-agent")).toBeUndefined();
		expect(
			resolveTurn(await loadConfig(deepseek([])), "general"),
		).toBeUndefined();
	});
});

describe("availableTools", () => {
	const tavily = {
		provider: "tavily",
		apiKey: "k",
		baseUrl: "https://x",
	} as const;
	const server = (name: string) => ({
		name,
		url: "https://x/mcp",
		headers: {},
	});

	it("lists the built-in Tools with a Search Provider, then every MCP Server's Tools", () => {
		expect(
			availableTools({
				tools: { scrape: tavily },
				mcpServers: { github: server("GitHub"), wiki: server("Wiki") },
			}),
		).toEqual(["scrape", "mcp:github", "mcp:wiki"]);
	});
});

describe("subagentInstructions", () => {
	it("follows a template's instructions with whom a Subagent works for", () => {
		expect(subagentInstructions("You review code.")).toBe(
			"You review code.\n\nYou are working as a subagent: another agent gave you one task, and your replies go to that agent.",
		);
		expect(subagentInstructions("")).toMatch(/^You are working as a subagent/);
	});
});
