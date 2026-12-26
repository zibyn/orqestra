import type { McpSnapshot } from "@orqestra/mcp";
import { type ModelSettings, resolveModels } from "@orqestra/models";
import type { SkillInfo } from "@orqestra/skills";
import type { ToolServices } from "@orqestra/tools";
import { describe, expect, it } from "vitest";
import {
	availableTools,
	effectiveToolScope,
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
		...resolveAgents(agents, {
			skills: Object.entries(skills).map(([name, info]) => ({
				id: info.id,
				name,
			})),
			mcp: Object.keys(mcpServers),
		}),
		tools,
		mcpServers,
		skills,
		sandboxProvider,
	};
};

const general = {
	name: "General",
	description: "Helps with anything",
	instructions: "You are a helpful assistant.",
	default: true,
};
const agentWith = (fields: Record<string, unknown>) => ({
	name: "G",
	description: "d",
	instructions: "hi",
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
			skills: [],
			toolPolicy: {
				builtin: "all",
				mcp: "all",
				skills: [],
				personal: false,
			},
		});
	});

	describe("Tools", () => {
		it("keeps an Agent's `tools` as written", async () => {
			const config = await loadConfig(
				withAgents({ general: agentWith({ tools: ["scrape"] }) }),
			);
			expect(config.defaultAgent.tools).toEqual(["scrape"]);
		});

		it("keeps `mcp:<id>` as written, even for an MCP Server that is not configured", async () => {
			const config = await loadConfig(
				withAgents({
					general: agentWith({ tools: ["search", "mcp:github", "mcp:gone"] }),
				}),
			);
			expect(config.defaultAgent.tools).toEqual([
				"search",
				"mcp:github",
				"mcp:gone",
			]);
		});

		it("gives an Agent without `tools` every Tool available to the Run, including an MCP Server enabled since", async () => {
			const search = {
				provider: "tavily",
				apiKey: "k",
				baseUrl: "https://x",
			} as const;
			const before = await loadConfig({ ...deepseek(), tools: { search } });
			expect(resolveTurn(before, "general")?.agent.tools).toEqual(["search"]);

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
			expect(resolveTurn(after, "general")?.agent.tools).toEqual([
				"search",
				"mcp:github",
			]);
		});

		it("gives an Agent with `tools` only those, even when more are available", async () => {
			const config = await loadConfig({
				...withAgents({ general: agentWith({ tools: ["search"] }) }),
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
			expect(resolveTurn(config, "general")?.agent.tools).toEqual(["search"]);
		});

		it("keeps omitted platform tools dynamic and omitted Skills empty", async () => {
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
					empty: agentWith({ default: false, tools: [], skills: [] }),
				}),
				tools: { search },
				mcpServers: { github: server("github") },
				sandboxProvider: {},
			});
			const pdf = {
				id: "pdf-id",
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
			expect(resolveTurn(base, "general")?.agent.tools).toEqual([
				"search",
				"mcp:github",
			]);
			expect(resolveTurn(base, "empty")?.agent.tools).toEqual([]);

			// a platform MCP Server added later reaches the omitted tools, never the explicit empty group; a new Skill
			// never enters omitted Skills
			const after = {
				...base,
				mcpServers: {
					github: server("github"),
					wiki: server("wiki"),
				},
				skills: {
					pdf,
					doc: { ...pdf, id: "doc-id" },
				},
			};
			expect(resolveTurn(after, "general")?.agent.tools).toEqual([
				"search",
				"mcp:github",
				"mcp:wiki",
			]);
			expect(resolveTurn(after, "empty")?.agent.tools).toEqual([]);
			expect(turnSkills(after, base.defaultAgent)).toEqual([]);
			expect(
				turnSkills(after, base.agents.find((a) => a.id === "empty")!),
			).toEqual([]);
		});

		it("keeps the four legacy `tools` shapes, and lets a new platform service reach only the inherited one", async () => {
			const agents = {
				general: agentWith({}),
				empty: agentWith({ default: false, tools: [] }),
				one: agentWith({ default: false, tools: ["mcp:github"] }),
				mixed: agentWith({
					default: false,
					tools: ["search", "mcp:github"],
				}),
			};
			const before = await loadConfig(withAgents(agents));
			expect(
				Object.fromEntries(
					before.agents.map((a) => [
						a.id,
						resolveTurn(before, a.id)?.agent.tools,
					]),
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
					after.agents.map((a) => [
						a.id,
						resolveTurn(after, a.id)?.agent.tools,
					]),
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
			expect(resolveTurn(config, "general")?.agent.tools).toEqual([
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
			expect(resolveTurn(config, "narrowed")?.agent.tools).toEqual([
				"search",
				"mcp:wiki",
			]);
			expect(
				turnSkills(config, config.agents.find((a) => a.id === "narrowed")!),
			).toEqual([{ name: "pdf", ...pdf }]);
			expect(resolveTurn(config, "none")?.agent.tools).toEqual([]);
			expect(
				turnSkills(config, config.agents.find((a) => a.id === "none")!),
			).toEqual([]);
			expect(config.agents[0]?.toolPolicy?.personal).toBe(true);
		});

		it("splits a legacy list by type and maps Skill names to stable IDs, keeping missing names recognizable", async () => {
			const pdfId = "00000000-0000-4000-8000-000000000001";
			const config = await loadConfig({
				...withAgents({
					general: agentWith({
						tools: ["search", "mcp:github"],
						skills: ["pdf", "gone"],
					}),
				}),
				skills: { pdf: { ...pdf, id: pdfId } },
			});
			expect(config.defaultAgent.toolPolicy).toEqual({
				builtin: ["search"],
				mcp: ["github"],
				skills: [pdfId],
				personal: false,
			});
			expect(config.defaultAgent.missingSkills).toEqual(["gone"]);
			expect(config.defaultAgent.tools).toEqual(["search", "mcp:github"]);
			expect(config.defaultAgent.skills).toEqual(["pdf", "gone"]);
		});

		it("projects a Tool Policy to the legacy tools and Skill names old callers read", async () => {
			const config = await loadConfig({
				...withAgents({
					general: agentWith({
						toolPolicy: {
							builtin: "all",
							mcp: ["github"],
							skills: [pdf.id],
							personal: false,
						},
					}),
					all: agentWith({
						default: false,
						toolPolicy: {
							builtin: "all",
							mcp: "all",
							skills: "all",
							personal: false,
						},
					}),
				}),
				mcpServers: { github: server("github"), wiki: server("wiki") },
				skills: { pdf, doc },
			});
			const general = config.agents.find((a) => a.id === "general")!;
			expect(general.tools).toEqual([
				"search",
				"scrape",
				"parse",
				"mcp:github",
			]);
			expect(general.skills).toEqual(["pdf"]);
			const all = config.agents.find((a) => a.id === "all")!;
			expect(all.tools).toBeUndefined();
			expect(all.skills).toEqual(["pdf", "doc"]);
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
			expect(resolveTurn(config, "general")?.agent.tools).toEqual([
				"search",
				"scrape",
				"mcp:github",
				"mcp:wiki",
			]);
			expect(resolveTurn(after, "general")?.agent.tools).toEqual([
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
			expect(resolveTurn(after, "narrowed")?.agent.tools).toEqual([
				"search",
				"mcp:github",
			]);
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
		const skill = (name: string) => ({
			id: `${name}-id`,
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
		const load = async (sandboxProvider?: Settings["sandboxProvider"]) => ({
			...(await loadConfig({
				...withAgents({
					general: agentWith({ skills: ["pdf", "off", "gone"] }),
					template: agentWith({
						default: false,
						pickable: false,
						skills: ["off"],
					}),
					plain: agentWith({ default: false }),
				}),
				sandboxProvider,
				// the Skills' snapshot: "off" is disabled
				skills: { pdf: skill("pdf"), unused: skill("unused") },
			})),
		});

		it("keeps an Agent's `skills` as written, none when omitted", async () => {
			const config = await load(orrery);
			expect(config.agents.map((a) => [a.id, a.skills])).toEqual([
				["general", ["pdf", "off", "gone"]],
				["template", ["off"]],
				["plain", []],
			]);
		});

		it("offers a Run only the enabled Skills the Agent allows", async () => {
			const config = await load(orrery);
			expect(turnSkills(config, config.defaultAgent)).toEqual([
				{
					name: "pdf",
					id: "pdf-id",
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

		it("offers no Skills when `skills` is omitted or explicitly empty", async () => {
			const config = {
				...(await loadConfig({
					...withAgents({
						general: agentWith({}),
						empty: agentWith({ default: false, skills: [] }),
					}),
					sandboxProvider: orrery,
				})),
				skills: { pdf: skill("pdf") },
			};
			expect(config.agents.map((a) => [a.id, a.skills])).toEqual([
				["general", []],
				["empty", []],
			]);
			for (const a of config.agents) expect(turnSkills(config, a)).toEqual([]);
		});

		it("offers a referenced Skill again once it is enabled after being disabled", async () => {
			const agent = { ...agentWith({ skills: ["pdf"] }), skills: ["pdf"] };
			const disabled = { skills: {}, sandboxProvider: orrery };
			expect(turnSkills(disabled, agent)).toEqual([]);
			const enabled = {
				skills: { pdf: skill("pdf") },
				sandboxProvider: orrery,
			};
			expect(turnSkills(enabled, agent)).toEqual([
				{
					name: "pdf",
					id: "pdf-id",
					versionId: 1,
					description: "pdf things",
					disableModelInvocation: false,
				},
			]);
		});

		it("gives the general worker no Skill, a Subagent from a template the template's", async () => {
			const config = await load(orrery);
			expect(resolveTurn(config, null)?.agent.skills).toEqual([]);
			expect(resolveTurn(config, "template")?.agent.skills).toEqual(["off"]);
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
				{ general: agentWith({ tools: ["search", "browse"] }) },
				/"general": tools\.1/,
			));

		it("a malformed MCP Server entry", () =>
			fails(
				{ general: agentWith({ tools: ["search", "mcp:Not Valid"] }) },
				/"general": tools\.1/,
			));

		it("a Tool Policy mixed with legacy tools or skills", () =>
			fails(
				{
					general: agentWith({
						tools: ["search"],
						toolPolicy: {
							builtin: "all",
							mcp: "all",
							skills: [],
							personal: false,
						},
					}),
				},
				/"general": toolPolicy: cannot mix/,
			));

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
		expect(turn?.agent.tools).toEqual(["search", "scrape"]);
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
