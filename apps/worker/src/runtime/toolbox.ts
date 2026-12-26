import type { AgentTool } from "@earendil-works/pi-agent-core";
import {
	mcpServerKey,
	providerKey,
	type ToolGovernor,
} from "@orqestra/integrations/governor";
import {
	type McpServices,
	type McpTool,
	openMcpTools,
	type PersonalMcpRun,
	personalMcpTools,
} from "@orqestra/mcp";
import { builtinTools, type ToolServices } from "@orqestra/tools";
import type { ToolRef } from "@orqestra/tools/shared";

/** The Provider a Tool reaches, so every call to it shares one pace. */
function toolKey(tool: AgentTool | McpTool, services: ToolServices): string {
	if ("mcpServerId" in tool) return mcpServerKey(tool.mcpServerId);
	if (tool.name === "parse") return providerKey("mineru");
	if (tool.name === "search" || tool.name === "scrape")
		return providerKey(services.tools[tool.name]?.provider ?? tool.name);
	return `tool:${tool.name}`;
}

/** The most calls the Tool's Provider's plan allows per minute; undefined: no proactive cap. */
function requestsPerMinute(
	tool: AgentTool | McpTool,
	services: ToolServices & McpServices,
): number | undefined {
	if ("mcpServerId" in tool)
		return services.mcpServers[tool.mcpServerId]?.requestsPerMinute;
	if (tool.name === "parse") return services.tools.parse?.requestsPerMinute;
	if (tool.name === "search" || tool.name === "scrape")
		return services.tools[tool.name]?.requestsPerMinute;
	return undefined;
}

/** How many calls the Tool's Provider may start at once; undefined: 1. */
function burst(
	tool: AgentTool | McpTool,
	services: ToolServices & McpServices,
): number | undefined {
	if ("mcpServerId" in tool)
		return services.mcpServers[tool.mcpServerId]?.burst;
	if (tool.name === "parse") return services.tools.parse?.burst;
	if (tool.name === "search" || tool.name === "scrape")
		return services.tools[tool.name]?.burst;
	return undefined;
}

/** `tool`, its calls paced and retried by `governor`; the Tool itself when there is none. */
function governed(
	tool: AgentTool | McpTool,
	services: ToolServices & McpServices,
	governor?: ToolGovernor,
): AgentTool | McpTool {
	if (!governor) return tool;
	return {
		...tool,
		execute: (toolCallId, params, signal, ...rest) =>
			governor.run(
				toolKey(tool, services),
				{
					// Search, Scrape and Parse only read; an MCP Tool says so itself
					idempotent: "mcpServerId" in tool ? tool.idempotent : true,
					requestsPerMinute: requestsPerMinute(tool, services),
					burst: burst(tool, services),
				},
				() => tool.execute(toolCallId, params, signal, ...rest),
				signal,
			),
	};
}

/**
 * Opens the Tools of one Run: the built-in ones and those of the MCP Servers among `allowed` that are available (see openMcpTools).
 * Call `close` when the Run ends.
 */
export async function openToolbox(
	services: ToolServices & McpServices,
	allowed: readonly ToolRef[],
	options: Parameters<typeof openMcpTools>[2] &
		Parameters<typeof builtinTools>[2] & {
			governor?: ToolGovernor;
			personalMcp?: PersonalMcpRun;
		},
): Promise<{
	/** An MCP Server's Tools say which server they are from. */
	tools: (AgentTool | McpTool)[];
	close: () => Promise<unknown>;
}> {
	const { files, pollMs, governor, personalMcp, ...mcp } = options;
	const { tools, close } = await openMcpTools(services, allowed, mcp);
	const personal = personalMcp
		? personalMcpTools(personalMcp).map((t) => governed(t, services, governor))
		: [];
	// MCP Tool names are `<server>__<tool>`, so none is a built-in Tool's
	return {
		tools: [
			...builtinTools(services, allowed, {
				fetch: mcp.fetch,
				files,
				pollMs,
			}).map((t) => governed(t, services, governor)),
			...personal,
			...tools.map((t) => governed(t, services, governor)),
		],
		close,
	};
}
