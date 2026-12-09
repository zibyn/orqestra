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
		},
	},
	mcpServers: {},
};

const never = new AbortController().signal;

/** A governor that records what it was asked to pace, then runs the call. */
function recording() {
	const calls: { key: string; idempotent: boolean }[] = [];
	const governor = {
		run: async (
			key: string,
			idempotent: boolean,
			call: () => Promise<unknown>,
		) => {
			calls.push({ key, idempotent });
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
		expect(calls).toEqual([{ key: "provider:tavily", idempotent: true }]);
	});

	it("leaves the Tool ungoverned when no governor is given", async () => {
		const { tools } = await openToolbox(search, ["search"], {
			signal: never,
		});
		expect(tools.map((t) => t.name)).toEqual(["search"]);
	});
});
