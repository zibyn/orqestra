// The built-in Tools: which are available, and those of one Run. An MCP Server's Tools are @orqestra/mcp's.
// A leaf: knows nothing of how the services are stored or configured.
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { type TSchema, Type } from "@earendil-works/pi-ai";
import { cut } from "@orqestra/db/cut";
import type { Fetch } from "@orqestra/integrations";
import { deepseek } from "@orqestra/integrations/deepseek";
import { firecrawl } from "@orqestra/integrations/firecrawl";
import { mineru } from "@orqestra/integrations/mineru";
import type { SearchProviderId } from "@orqestra/integrations/shared";
import { tavily } from "@orqestra/integrations/tavily";
import { type DocumentParser, type ParseFiles, parseTool } from "./parse.ts";
import {
	type SearchToolName,
	type ToolName,
	type ToolRef,
	toolNames,
} from "./shared.ts";

export type { DocumentParser, ParseFiles } from "./parse.ts";

/** A Tool's Search Provider and its decrypted key. */
export interface ToolService {
	provider: SearchProviderId;
	apiKey: string;
	/** The configured one, else the official one. */
	baseUrl: string;
	/** The most calls this Provider's plan allows per minute; undefined: no proactive cap. */
	requestsPerMinute?: number;
	/** The most calls that may start at once before settling to `requestsPerMinute`; undefined: 1. */
	burst?: number;
}

/** The services the Tools need; only usable ones are listed, the other Tools are unavailable. */
export interface ToolServices {
	tools: Partial<Record<SearchToolName, ToolService>> & {
		parse?: DocumentParser;
	};
}

/** The client of each Search Provider. */
const searchClients: Record<SearchProviderId, typeof tavily> = {
	tavily,
	firecrawl,
	deepseek,
};

/** The built-in Tools that can be offered in a Run now. */
export const availableBuiltinTools = (services: ToolServices): ToolName[] =>
	toolNames.filter((t) => services.tools[t]);

const text = (t: string) => [{ type: "text" as const, text: t }];

// infers `execute`'s params from `parameters`, then fits the Agent's untyped Tool list
const tool = <T extends TSchema>(t: AgentTool<T>) => t as unknown as AgentTool;

/** Search, Scrape and Parse, those of them `offered` that are available; Parse only with the Run's `files`. */
export function builtinTools(
	services: Pick<ToolServices, "tools">,
	offered: readonly ToolRef[],
	{
		// looked up per call, so a fetch replaced later (tests) is used
		fetch = (i, o) => globalThis.fetch(i, o),
		files,
		pollMs,
	}: {
		fetch?: Fetch;
		/** The Run's Attachments, which Parse reads; no Parse without them. */
		files?: ParseFiles;
		/** How often Parse asks the Document Parser whether it is done. */
		pollMs?: number;
	},
): AgentTool[] {
	const tools: AgentTool[] = [];
	const search = offered.includes("search") && services.tools.search;
	if (search) {
		const provider = searchClients[search.provider](search, fetch);
		tools.push(
			tool({
				name: "search",
				label: "Search",
				description:
					"Search the web. Returns matching pages with their title, URL and a snippet.",
				parameters: Type.Object({
					query: Type.String({ description: "What to search for" }),
					count: Type.Optional(
						Type.Integer({
							minimum: 1,
							maximum: 20,
							description: "How many results, 5 by default",
						}),
					),
				}),
				execute: async (_id, { query, count }, signal) => {
					const results = await provider.search(query, count ?? 5, signal);
					return {
						content: text(
							results
								.map((r) => `## ${r.title}\n${r.url}\n\n${r.snippet}`)
								.join("\n\n") || "No results.",
						),
						details: undefined,
					};
				},
			}),
		);
	}
	const scrape = offered.includes("scrape") && services.tools.scrape;
	if (scrape) {
		const provider = searchClients[scrape.provider](scrape, fetch);
		tools.push(
			tool({
				name: "scrape",
				label: "Scrape",
				description: "Read one web page and return its content as Markdown.",
				parameters: Type.Object({
					url: Type.String({ description: "The page's http(s) URL" }),
				}),
				execute: async (_id, { url }, signal) => ({
					content: text(cut(await provider.scrape(url, signal))),
					details: undefined,
				}),
			}),
		);
	}
	const parse = offered.includes("parse") && services.tools.parse;
	if (parse && files)
		tools.push(parseTool(mineru(parse, fetch, { pollMs }), files));
	return tools;
}

export * from "./sandbox.ts";
export { tar } from "./tar.ts";
