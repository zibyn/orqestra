import { afterAll, beforeEach, describe, expect, it } from "bun:test";
import type { Conversations } from "@orqestra/conversations";
import { db } from "@orqestra/db";
import { memorySetting } from "@orqestra/db/schema";
import { memoryStore } from "@orqestra/db/store";
import { InvalidMemory, type MemoryService } from "@orqestra/memory";
import { testMemoryService } from "@orqestra/memory/testing";
import { inArray } from "drizzle-orm";
import { createApp, type User } from "./app.ts";
import { createCapabilities } from "./capabilities.ts";

// Needs a migrated, throwaway Postgres at TEST_DATABASE_URL (see test-env.ts), for the memory switch
const url = process.env.TEST_DATABASE_URL;

// ids of this file's own, so it leaves the rows of tests running beside it on the same database
const ada: User = { id: "memories-ada", name: "Ada", admin: true };
const bob: User = { id: "memories-bob", name: "Bob", admin: false };

const memories = await testMemoryService();
afterAll(() => memories.cleanup());

// Ada's sidebar has one Conversation
const chat = { id: "11111111-1111-4111-8111-111111111111", title: "Pets talk" };
const conversations = {
	list: async (userId: string) => (userId === ada.id ? [chat] : []),
} as unknown as Conversations;

/** A request to the api as user, or signed out with null; without the Memory Service with `service` false, or through another. */
function call(
	user: User | null,
	method: string,
	path: string,
	body?: unknown,
	service: boolean | MemoryService = true,
) {
	const api = createApp({
		config: createCapabilities(db, memoryStore().store),
		session: async () => ({ user, cookies: [] }),
		auth: () => new Response(null, { status: 404 }),
		conversations,
		memoryService: service === true ? memories.service : service || undefined,
	});
	return api.handle(
		new Request(`http://localhost/api${path}`, {
			method,
			...(body !== undefined && {
				headers: { "content-type": "application/json" },
				body: JSON.stringify(body),
			}),
		}),
	);
}

const list = async (user: User) =>
	(await call(user, "GET", "/memories")).json() as Promise<{
		memories: { path: string; source: string }[];
		on: boolean;
	}>;
const paths = async (user: User) =>
	(await list(user)).memories.map((m) => m.path);

/** The Agent's memory_write from `conversationId`, through the Memory Service. */
async function agentWrites(
	user: User,
	conversationId: string,
	path: string,
	source: string,
) {
	const run = memories.service.forRun({
		userId: user.id,
		conversationId,
		readOnly: false,
	});
	try {
		const tool = (await run.tools(AbortSignal.timeout(5000))).find(
			(t) => t.name === "memory_write",
		);
		await tool?.execute("call-1", {
			path,
			description: "From a chat",
			source,
			body: "noted",
		});
	} finally {
		await run.close();
	}
}

describe.skipIf(!url)("/api/memories", () => {
	beforeEach(async () => {
		await db
			.delete(memorySetting)
			.where(inArray(memorySetting.userId, [ada.id, bob.id]));
		for (const user of [ada, bob]) {
			const mine = memories.service.forUser(user.id);
			await mine.deleteAll();
		}
		await memories.service
			.forUser(ada.id)
			.update("ada/pets", { description: "Pets", body: "a cat" });
		await memories.service
			.forUser(bob.id)
			.update("bob/pets", { description: "Pets", body: "a dog" });
	});

	it("lists the User's own Memories with their source, their switch and the limits", async () => {
		const response = await call(ada, "GET", "/memories");
		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({
			memories: [
				{
					path: "ada/pets",
					description: "Pets",
					body: "a cat",
					source: "stated",
					updatedAt: expect.any(String),
					conversation: null,
				},
			],
			on: true,
			limits: { description: 150, body: 4096 },
		});
	});

	it("links a Memory to the Conversation that wrote it, untitled when not in the sidebar", async () => {
		await agentWrites(ada, chat.id, "ada/cat", "inferred");
		const other = "22222222-2222-4222-8222-222222222222";
		await agentWrites(ada, other, "ada/dog", "confirmed");
		const { memories: mine } = await list(ada);
		expect(mine).toContainEqual(
			expect.objectContaining({
				path: "ada/cat",
				source: "inferred",
				conversation: chat,
			}),
		);
		expect(mine).toContainEqual(
			expect.objectContaining({
				path: "ada/dog",
				source: "confirmed",
				conversation: { id: other, title: null },
			}),
		);
	});

	it("is 401 without a User", async () => {
		for (const [method, path, body] of [
			["GET", "/memories"],
			["PUT", "/memories", { path: "ada/pets", description: "", body: "" }],
			["DELETE", "/memories/ada%2Fpets"],
			["DELETE", "/memories"],
			["PUT", "/memories/on", { on: false }],
		] as const) {
			const response = await call(null, method, path, body);
			expect(response.status).toBe(401);
		}
	});

	it("is 503 without a Memory Service, the switch aside", async () => {
		for (const [method, path, body] of [
			["GET", "/memories"],
			["PUT", "/memories", { path: "ada/pets", description: "", body: "" }],
			["DELETE", "/memories/ada%2Fpets"],
			["DELETE", "/memories"],
		] as const) {
			const response = await call(ada, method, path, body, false);
			expect(response.status).toBe(503);
			expect(await response.json()).toEqual({
				errors: { "": { code: "unavailable" } },
			});
		}
		const on = await call(ada, "PUT", "/memories/on", { on: false }, false);
		expect(on.status).toBe(204);
	});

	it("saves a Memory's description, body and source, or a new one", async () => {
		const response = await call(ada, "PUT", "/memories", {
			path: "ada/pets",
			description: "Animals",
			body: "two cats",
			source: "confirmed",
		});
		expect(response.status).toBe(204);
		const created = await call(ada, "PUT", "/memories", {
			path: "ada/food",
			description: "Food",
			body: "pasta",
		});
		expect(created.status).toBe(204);
		expect((await list(ada)).memories).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					path: "ada/pets",
					description: "Animals",
					body: "two cats",
					source: "confirmed",
				}),
				expect.objectContaining({ path: "ada/food", source: "stated" }),
			]),
		);
	});

	it("refuses a Memory over the limits, or a bad source, with 422", async () => {
		const response = await call(ada, "PUT", "/memories", {
			path: "ada/pets",
			description: "Pets",
			body: "x".repeat(4097),
		});
		expect(response.status).toBe(422);
		expect(await response.json()).toEqual({
			errors: {
				"": { code: "invalid", detail: expect.stringContaining("4097") },
			},
		});
		const source = await call(ada, "PUT", "/memories", {
			path: "ada/pets",
			description: "Pets",
			body: "",
			source: "guessed",
		});
		expect(source.status).toBe(422);
	});

	it("deletes one Memory, or all of them", async () => {
		await memories.service
			.forUser(ada.id)
			.update("ada/food", { description: "Food", body: "pasta" });
		const one = await call(
			ada,
			"DELETE",
			`/memories/${encodeURIComponent("ada/pets")}`,
		);
		expect(one.status).toBe(204);
		expect(await paths(ada)).toEqual(["ada/food"]);
		const all = await call(ada, "DELETE", "/memories");
		expect(all.status).toBe(204);
		expect(await paths(ada)).toEqual([]);
		expect(await paths(bob)).toEqual(["bob/pets"]);
	});

	it("refuses a delete with 422 when the Memory changed meanwhile", async () => {
		const raced: MemoryService = {
			...memories.service,
			forUser: (userId) => ({
				...memories.service.forUser(userId),
				delete: async () => {
					throw new InvalidMemory("The memory changed meanwhile.");
				},
			}),
		};
		const response = await call(
			ada,
			"DELETE",
			`/memories/${encodeURIComponent("ada/pets")}`,
			undefined,
			raced,
		);
		expect(response.status).toBe(422);
		expect(await response.json()).toEqual({
			errors: {
				"": { code: "invalid", detail: "The memory changed meanwhile." },
			},
		});
	});

	it("turns memory off and on", async () => {
		expect((await call(ada, "PUT", "/memories/on", { on: false })).status).toBe(
			204,
		);
		expect((await list(ada)).on).toBe(false);
		expect((await list(bob)).on).toBe(true);
		await call(ada, "PUT", "/memories/on", { on: true });
		expect((await list(ada)).on).toBe(true);
	});

	it("never shows or changes another User's Memories: 404 as if absent", async () => {
		expect(await paths(ada)).toEqual(["ada/pets"]);
		const remove = await call(
			ada,
			"DELETE",
			`/memories/${encodeURIComponent("bob/pets")}`,
		);
		expect(remove.status).toBe(404);
		expect(await remove.json()).toEqual({
			errors: { path: { code: "not_found" } },
		});
		// a save at the same path is Ada's own Memory
		await call(ada, "PUT", "/memories", {
			path: "bob/pets",
			description: "Mine now",
			body: "",
		});
		await call(ada, "DELETE", "/memories");
		expect((await list(bob)).memories).toMatchObject([
			{ path: "bob/pets", description: "Pets", body: "a dog" },
		]);
	});
});
