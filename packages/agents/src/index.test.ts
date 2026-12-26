import type { McpSnapshot } from "@orqestra/mcp";
import { type ModelSettings, resolveModels } from "@orqestra/models";
import type { ToolServices } from "@orqestra/tools";
import { describe, expect, it } from "vitest";
import {
	availableTools,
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
	sandboxProvider?: unknown;
};
/** The Models and Agents side by side, as a process's snapshot holds them. */
const loadConfig = async ({
	agents,
	tools = {},
	mcpServers = {},
	sandboxProvider,
	...settings
}: Settings) => {
	const models = await resolveModels(settings);
	return {
		...models,
		...resolveAgents(agents),
		tools,
		mcpServers,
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
			})),
			// the Skills' snapshot: "off" is disabled
			skills: { pdf: skill("pdf"), unused: skill("unused") },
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
			const agent = agentWith({ skills: ["pdf"] });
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
