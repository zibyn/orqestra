import { memoryStore } from "@orqestra/db/store";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Snapshots } from "./index.ts";

// Needs a migrated, throwaway Postgres: TEST_DATABASE_URL is wiped before every test
const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;
const { db } = await import("@orqestra/db");
const schema = await import("@orqestra/db/schema");
const { sql } = await import("drizzle-orm");
const { testMemoryService } = await import("@orqestra/memory/testing");
const { createConversations } = await import("./index.ts");
const { noMcpServerDeletes } = await import("./testing.ts");

const newConversation = async (userId: string) =>
	(
		await db
			.insert(schema.conversation)
			.values({ userId, agentId: "a" })
			.returning()
	)[0].id;
const memories = await testMemoryService();
afterAll(async () => {
	await memories.cleanup();
	await db.$client.end();
});

describe.skipIf(!url)(
	"Undoing a Memory change from the Conversation (Postgres)",
	() => {
		// no Agents: the Conversation is read-only, which undoing ignores
		const capabilities = {
			...noMcpServerDeletes,
			current: async () => ({ agents: [], models: [] }) as unknown as Snapshots,
			skillFiles: async () => [],
		};
		const conversations = createConversations({
			store: memoryStore().store,
			capabilities,
			memoryService: memories.service,
		});
		const mine = memories.service.forUser("u1");
		let conversationId: string;
		let run: ReturnType<typeof memories.service.forRun>;
		let calls = 0;
		beforeEach(async () => {
			await db.execute(sql`truncate conversation cascade`);
			await mine.deleteAll();
			conversationId = await newConversation("u1");
			run = memories.service.forRun({
				userId: "u1",
				conversationId,
				readOnly: false,
			});
		});
		afterEach(() => run.close());
		/** Saves the result of the Agent's Memory Tool call as a Run does; returns the call's id. */
		const called = async (toolName: string, details: unknown) => {
			const toolCallId = `call-${++calls}`;
			await db.insert(schema.message).values({
				conversationId,
				model: "faux/faux-1",
				thinkingLevel: "off",
				message: {
					role: "toolResult",
					toolCallId,
					toolName,
					content: [{ type: "text", text: "ok" }],
					details,
					isError: false,
					timestamp: Date.now(),
				},
			});
			return toolCallId;
		};
		/** The Agent's memory_write through the Memory Service, its result saved; `seen` is the rev it saw the Memory at. */
		const write = async (path: string, body: string, seen?: string) => {
			const tool = (await run.tools(AbortSignal.timeout(5000))).find(
				(t) => t.name === "memory_write",
			);
			const result = await tool?.execute(`call-${calls + 1}`, {
				path,
				description: "d",
				source: "stated",
				body,
				...(seen && { seen }),
			});
			return called("memory_write", result?.details);
		};
		const body = async (path: string) =>
			(await mine.list()).find((m) => m.path === path)?.body;

		it("reverses the change", async () => {
			const { rev } = await mine.update("p", { description: "d", body: "old" });
			const id = await write("p", "new", rev);
			expect(await body("p")).toBe("new");
			expect(await conversations.undoMemory("u1", conversationId, id)).toEqual(
				{},
			);
			expect(await body("p")).toBe("old");
		});

		it("tells the pages showing the Conversation that it changed", async () => {
			const id = await write("p", "b");
			const stream = await conversations.subscribe(
				"u1",
				conversationId,
				new AbortController().signal,
			);
			const reader = (stream as ReadableStream<Uint8Array>)
				.pipeThrough(
					new TextDecoderStream() as unknown as TransformStream<
						Uint8Array,
						string
					>,
				)
				.getReader();
			await conversations.undoMemory("u1", conversationId, id);
			expect((await reader.read()).value).toContain('"saved"');
			await reader.cancel();
		});

		it("marks the change undone, and undoing it again changes nothing", async () => {
			const id = await write("p", "b");
			await conversations.undoMemory("u1", conversationId, id);
			const conv = await conversations.get("u1", conversationId);
			expect(conv?.messages[0].message).toMatchObject({
				details: { undone: true },
			});
			// the service has it undone already: as good as done, so a retry after a failed mark goes through
			expect(await conversations.undoMemory("u1", conversationId, id)).toEqual(
				{},
			);
			expect(await body("p")).toBeUndefined();
		});

		it("refuses when the Memory changed since", async () => {
			const id = await write("p", "b");
			await mine.update("p", { description: "d", body: "changed" });
			expect(await conversations.undoMemory("u1", conversationId, id)).toEqual({
				error: "changed",
			});
			const conv = await conversations.get("u1", conversationId);
			expect(conv?.messages[0].message).not.toMatchObject({
				details: { undone: true },
			});
		});

		it("lets only the Conversation's owner undo, and only Memory changes the service made", async () => {
			const id = await write("p", "b");
			expect(await conversations.undoMemory("u2", conversationId, id)).toEqual({
				error: "not_found",
			});
			expect(await body("p")).toBe("b");
			const read = await called("memory_read", undefined);
			// written before the Memory Service: no change id to undo by
			const old = await called("memory_write", {
				path: "p",
				after: { description: "d", body: "b" },
			});
			for (const call of [read, old, "call-none"])
				expect(
					await conversations.undoMemory("u1", conversationId, call),
				).toEqual({ error: "not_found" });
			expect(await body("p")).toBe("b");
		});

		it("undoes nothing without a Memory Service", async () => {
			const id = await write("p", "b");
			const without = createConversations({
				store: memoryStore().store,
				capabilities,
			});
			expect(await without.undoMemory("u1", conversationId, id)).toEqual({
				error: "not_found",
			});
			expect(await body("p")).toBe("b");
		});
	},
);
