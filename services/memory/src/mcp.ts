import {
	type CallToolResult,
	createMcpHandler,
	McpServer,
} from "@modelcontextprotocol/server";
import { z } from "zod";
import {
	allows,
	type ChangeResult,
	type Claims,
	type ConflictResult,
	MEMORY_TOOLS,
	type Memory as WireMemory,
} from "./contract.ts";
import type { createSearch } from "./search.ts";
import {
	type Change,
	type Conflict,
	InvalidMemory,
	MAX_MEMORY_BODY,
	MAX_MEMORY_DESCRIPTION,
	MAX_MEMORY_PATH,
	type Memory,
	MemoryNotFound,
	type Store,
	type Who,
} from "./store.ts";
import type { createViews, Entry } from "./views.ts";

/** A Memory as it goes over the wire: its time as ISO text. */
export const wire = (m: Memory): WireMemory => ({
	...m,
	updatedAt: m.updatedAt.toISOString(),
});

const attr = (s: string) =>
	s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
/** A Memory, or a found piece of one, for the model: its fields as attributes, with `rev`, and `text` inside, unable to close the tag early. */
export function memoryTag(
	m: Partial<Memory> & Entry,
	rev: string,
	text?: string,
) {
	const attrs = [
		["path", m.path],
		["rev", rev],
		["description", m.description],
		["source", m.source],
		["confirmed", m.confirmed],
		["updated", m.updatedAt.toISOString()],
		["conversation", m.conversationId],
	]
		.filter(([, v]) => v !== undefined)
		.map(([k, v]) => `${k}="${attr(v as string)}"`)
		.join(" ");
	if (text === undefined) return `<memory ${attrs}/>`;
	const inner = text.replace(/\n$/, "").replace(/<\/memory/gi, "<\\/memory");
	return `<memory ${attrs}>\n${inner}\n</memory>`;
}

const text = (t: string) => [{ type: "text" as const, text: t }];

const SEEN =
	"The rev you saw this memory at: the `rev` given with it by the memory index or a memory update, memory_read, memory_search or memory_list, or the `rev` of your last change's result.";
const path = z
	.string()
	.describe(
		`Like a file path without an extension, e.g. preferences/language; at most ${MAX_MEMORY_PATH} characters.`,
	);
const source = z
	.enum(["stated", "confirmed", "inferred"])
	.describe(
		"stated: the user said it. confirmed: you inferred it and the user confirmed it. inferred: you inferred it and the user has not confirmed it.",
	);

/** What a write Tool answers: the change, or, as an error, the Memory as it is now for the Agent to write again from. */
function changed(
	result: Change | Conflict,
	verb: "Wrote" | "Deleted",
	seen: string | undefined,
): CallToolResult {
	if ("conflict" in result) {
		const { rev, current } = result;
		const structured: ConflictResult = {
			conflict: true,
			rev,
			...(current && { current: wire(current) }),
		};
		const not = verb === "Wrote" ? "Not written" : "Not deleted";
		const since =
			seen === undefined
				? "already exists, and you gave no `seen`"
				: `changed since rev ${seen}`;
		const again =
			verb === "Wrote"
				? `Write it again from this, keeping what changed, with seen "${rev}".`
				: `Delete it again with seen "${rev}" only if it should still go.`;
		return {
			isError: true,
			content: text(
				current
					? `${not}: the memory at ${current.path} ${since}. This is it now:\n${memoryTag(current, rev, current.body)}\n${again}`
					: `${not}: the memory was deleted since rev ${seen}. ${verb === "Wrote" ? `To write it anyway, pass seen "${rev}".` : "Nothing to delete."}`,
			),
			structuredContent: structured,
		};
	}
	const structured: ChangeResult = result;
	return {
		content: text(
			`${verb} ${result.path}. Rev now ${result.rev}: pass it as \`seen\` to change this memory again.`,
		),
		structuredContent: structured,
	};
}

/** Answers a Tool's refusal (over a limit, a bad path, no such Memory) as a result the Agent can act on. */
async function refusing(
	call: () => Promise<CallToolResult>,
): Promise<CallToolResult> {
	try {
		return await call();
	} catch (e) {
		if (e instanceof InvalidMemory || e instanceof MemoryNotFound)
			return { isError: true, content: text(e.message) };
		throw e;
	}
}

/** The Memory Tools a token of `claims` may use, on an MCP server of its own. */
function memoryServer(
	claims: Claims,
	{
		store,
		views,
		search,
	}: {
		store: Store;
		views: ReturnType<typeof createViews>;
		search: ReturnType<typeof createSearch>;
	},
) {
	const server = new McpServer({ name: "orqestra-memory", version: "1.0.0" });
	const userId = claims.sub;
	const who: Who = {
		userId,
		actor: claims.scope === "manage" ? "user" : "agent",
		conversationId: claims.conv,
	};
	const may = (name: keyof typeof MEMORY_TOOLS) =>
		allows(claims.scope, MEMORY_TOOLS[name]);
	const reading = { readOnlyHint: true };

	if (may("memory_list"))
		server.registerTool(
			"memory_list",
			{
				title: "List memories",
				description:
					"List the memories inside a directory, or all of them without `under`: each one's path, description and source, by path, and the rev to pass as `seen` to change one. Read a body with memory_read.",
				inputSchema: z.object({
					under: z
						.string()
						.optional()
						.describe("A directory, e.g. projects/orqestra"),
				}),
				annotations: reading,
			},
			({ under }) =>
				refusing(async () => {
					const { rev, entries } = await views.list(userId, under);
					return {
						content: text(
							entries.length
								? entries.map((e) => memoryTag(e, rev)).join("\n")
								: `No memory${under ? ` under ${under}` : ""} (rev ${rev}).`,
						),
					};
				}),
		);
	if (may("memory_read"))
		server.registerTool(
			"memory_read",
			{
				title: "Read memory",
				description:
					"Read a memory: its description, source, when it was last confirmed by the user and last updated, the conversation that last wrote it, and its body. Its `rev` is what to pass as `seen` to memory_write or memory_delete.",
				inputSchema: z.object({ path }),
				annotations: reading,
			},
			({ path }) =>
				refusing(async () => {
					const m = await store.read(userId, path);
					if (!m) {
						const rev = await store.rev(userId);
						return {
							isError: true,
							content: text(
								`There is no memory at ${path} (rev ${rev}): memory_write creates it, without \`seen\`.`,
							),
						};
					}
					return { content: text(memoryTag(m, m.rev, m.body)) };
				}),
		);
	if (may("memory_search"))
		server.registerTool(
			"memory_search",
			{
				title: "Search memories",
				description:
					"Find memories by a few keywords, not a sentence: `release date`, not `when do we release?`. A memory matches when every word appears in its path, description or body, as literal text in any case; when no memory has them all, those with the most of them come first. Nothing found: try other words, or fewer. Narrow it with `under`, `source` or `confirmedBefore`; give only those, without `query`, to list every memory that fits them. With `regex`, `query` is one Perl regular expression instead. Returns at most 50 memories, each with its path, description, source, the rev to pass as `seen`, and the first line of its body that matched with a line either side; read the whole body with memory_read.",
				inputSchema: z.object({
					query: z
						.string()
						.optional()
						.describe("A few keywords, separated by spaces"),
					under: z
						.string()
						.optional()
						.describe("Only memories inside this directory"),
					source: source.optional().describe("Only memories of this source"),
					confirmedBefore: z
						.string()
						.optional()
						.describe(
							"YYYY-MM-DD: only memories the user last stated or confirmed before this day (inferred ones have no such day)",
						),
					regex: z
						.boolean()
						.optional()
						.describe("Treat `query` as one Perl regular expression"),
				}),
				annotations: reading,
			},
			(query) =>
				refusing(async () => {
					const { rev, hits } = await search.search(userId, query);
					return {
						content: text(
							hits.length
								? hits.map((h) => memoryTag(h, rev, h.snippet)).join("\n")
								: `No memory matches (rev ${rev}).`,
						),
					};
				}),
		);
	if (may("memory_write"))
		server.registerTool(
			"memory_write",
			{
				title: "Remember",
				description: `Create the memory at a path, or replace it whole. Pass \`seen\`, the rev you saw this memory at; leave it out only to create a memory at a path that has none. If the memory changed since \`seen\`, nothing is written and the result is the memory as it is now, with a new rev: write it again from that, keeping what the other change added, with that rev as \`seen\`. Description: one line, at most ${MAX_MEMORY_DESCRIPTION} characters. Body: Markdown, at most ${MAX_MEMORY_BODY} bytes.`,
				inputSchema: z.object({
					path,
					description: z
						.string()
						.describe("One line saying what the memory holds"),
					source,
					body: z.string().describe("Markdown"),
					seen: z.string().optional().describe(SEEN),
				}),
			},
			({ path, description, source, body, seen }) =>
				refusing(async () =>
					changed(
						await store.write(who, path, { description, source, body }, seen),
						"Wrote",
						seen,
					),
				),
		);
	if (may("memory_edit"))
		server.registerTool(
			"memory_edit",
			{
				title: "Edit memory",
				description:
					"Replace one piece of a memory's body: `old` must occur in it exactly once (include more of the text around it when it occurs more often). Needs no `seen`: when `old` is no longer there, nothing changes. Keeps the description and source; to change those, use memory_write.",
				inputSchema: z.object({
					path,
					old: z.string().describe("The text to replace, as it is in the body"),
					new: z.string().describe("The text to put in its place"),
				}),
			},
			({ path, old, new: replacement }) =>
				refusing(async () => {
					const result = await store.edit(who, path, old, replacement);
					const structured: ChangeResult = { ...result, old, new: replacement };
					return {
						content: text(
							`Edited ${path}. Rev now ${result.rev}: pass it as \`seen\` to change this memory again.`,
						),
						structuredContent: structured,
					};
				}),
		);
	if (may("memory_delete"))
		server.registerTool(
			"memory_delete",
			{
				title: "Forget",
				description:
					"Delete a memory. Pass `seen`, the rev you saw it at: if it changed since, nothing is deleted and the result is the memory as it is now, with a new rev; delete again with that rev only if it should still go.",
				inputSchema: z.object({ path, seen: z.string().describe(SEEN) }),
				annotations: { destructiveHint: true },
			},
			({ path, seen }) =>
				refusing(async () =>
					changed(await store.delete(who, path, seen), "Deleted", seen),
				),
		);
	return server;
}

/** The MCP endpoint, stateless: each request gets a server with the Tools its token's claims allow, passed in as `authInfo.extra.claims`. */
export function memoryMcp(deps: Parameters<typeof memoryServer>[1]) {
	return createMcpHandler(({ authInfo }) =>
		memoryServer(authInfo?.extra?.claims as Claims, deps),
	);
}
