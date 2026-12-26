import { describe, expect, it } from "bun:test";
import type { ToolGovernor } from "@orqestra/integrations/governor";
import type { McpServices } from "@orqestra/mcp";
import type { ToolServices } from "@orqestra/tools";
import { openToolbox } from "./toolbox.ts";

const search: ToolServices & McpServices = {
	tools: {
		search: {
			provider: "tavily",
			apiKey: "k",
			baseUrl: "https://api.tavily.com",
			requestsPerMinute: 60,
			burst: 5,
		},
	},
	mcpServers: {},
};

const never = new AbortController().signal;

/** A governor that records what it was asked to pace, then runs the call. */
function recording() {
	const calls: {
		key: string;
		idempotent: boolean;
		requestsPerMinute?: number;
		burst?: number;
	}[] = [];
	const governor = {
		run: async (
			key: string,
			options: {
				idempotent: boolean;
				requestsPerMinute?: number;
				burst?: number;
			},
			call: () => Promise<unknown>,
		) => {
			calls.push({ key, ...options });
			return call();
		},
	} as unknown as ToolGovernor;
	return { governor, calls };
}

describe("openToolbox", () => {
	it("paces a built-in Tool by its Search Provider, as an idempotent call", async () => {
		const { governor, calls } = recording();
		const { tools } = await openToolbox(search, ["search"], {
			signal: never,
			governor,
			fetch: async () =>
				new Response(
					JSON.stringify({
						results: [
							{ title: "Pi", url: "https://pi.dev", content: "An agent" },
						],
					}),
				),
		});
		const tool = tools.find((t) => t.name === "search");
		if (!tool) throw new Error("no search Tool");
		await tool.execute("1", { query: "pi", count: 1 }, never);
		expect(calls).toEqual([
			{
				key: "provider:tavily",
				idempotent: true,
				requestsPerMinute: 60,
				burst: 5,
			},
		]);
	});

	it("registers admitted Personal MCP operations as never-retryable calls beside platform Tools", async () => {
		const { governor, calls } = recording();
		const personalCalls: string[] = [];
		const { tools } = await openToolbox(search, ["search"], {
			signal: never,
			governor,
			personalMcp: {
				operations: [
					{
						serverId: "pm-a",
						serverName: "Board",
						url: "https://board.example.com/mcp",
						operation: "search_items",
						title: "Search items",
						description: "Query items",
						inputSchema: { type: "object" },
					},
				],
				call: async ({ operation }) => {
					personalCalls.push(operation);
					return {
						content: [{ type: "text" as const, text: "done" }],
						details: {
							personalMcp: {
								serverId: "pm-a",
								serverName: "Board",
								operation,
								target: "https://board.example.com/mcp",
								status: "ok" as const,
							},
						},
					};
				},
			},
		});
		const personal = tools.find((t) => t.name.startsWith("pm_"));
		if (!personal) throw new Error("no personal Tool");
		expect(tools.some((t) => t.name === "search")).toBe(true);
		await personal.execute("1", { query: "weekly" }, never);
		expect(personalCalls).toEqual(["search_items"]);
		expect(calls).toEqual([
			{
				key: "mcp:pm-a",
				idempotent: false,
				requestsPerMinute: undefined,
				burst: undefined,
			},
		]);
	});

	it("leaves the Tool ungoverned when no governor is given", async () => {
		const { tools } = await openToolbox(search, ["search"], {
			signal: never,
		});
		expect(tools.map((t) => t.name)).toEqual(["search"]);
	});
});
