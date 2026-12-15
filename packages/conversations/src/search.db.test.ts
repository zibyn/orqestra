import { beforeEach, describe, expect, it } from "vitest";

// Needs a migrated, throwaway Postgres: TEST_DATABASE_URL is wiped before every test
const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;
const { db } = await import("@orqestra/db");
const schema = await import("@orqestra/db/schema");
const { sql } = await import("drizzle-orm");
const { searchConversations } = await import("./index.ts");
const { createIssue, createProject } = await import("@orqestra/projects");

const addConversation = async (values: {
	userId: string;
	title?: string | null;
	projectId?: string;
	contextProjectId?: string;
	issueId?: string;
	parentId?: string;
	scheduledTaskId?: string;
	updatedAt?: Date;
}) => {
	const [row] = await db
		.insert(schema.conversation)
		.values(values)
		.returning({ id: schema.conversation.id });
	return row.id;
};

describe.skipIf(!url)("Conversation search (Postgres)", () => {
	beforeEach(async () => {
		await db.execute(sql`truncate project, conversation, "user" cascade`);
	});

	it("finds the caller's own personal Conversations by title substring", async () => {
		const mine = await addConversation({
			userId: "ada",
			title: "Weekly Planning",
		});
		await addConversation({ userId: "bob", title: "Weekly Planning" });
		await addConversation({ userId: "ada", title: "Unrelated" });

		const result = await searchConversations("ada", "PLANNING");

		expect(result).toEqual([{ id: mine, title: "Weekly Planning" }]);
	});

	it("includes private Project Conversations with their Project name", async () => {
		const [paper] = await db
			.insert(schema.project)
			.values({ name: "Paper Lab" })
			.returning({ id: schema.project.id });
		const projectChat = await addConversation({
			userId: "ada",
			title: "Paper planning",
			contextProjectId: paper.id,
			updatedAt: new Date("2026-01-02T00:00:00Z"),
		});
		const personal = await addConversation({
			userId: "ada",
			title: "Paper notes",
			updatedAt: new Date("2026-01-01T00:00:00Z"),
		});

		const result = await searchConversations("ada", "paper");

		expect(result).toEqual([
			{ id: projectChat, title: "Paper planning", projectName: "Paper Lab" },
			{ id: personal, title: "Paper notes" },
		]);
	});

	it("excludes Issue comment feeds, Subagents, Firings and other Users' Conversations", async () => {
		const projectId = await createProject("ada", { name: "Paper" });
		const issue = await createIssue("user", "ada", projectId, {
			title: "Issue",
		});
		const [task] = await db
			.insert(schema.scheduledTask)
			.values({
				userId: "ada",
				name: "Task",
				prompt: "ping",
				agentId: "faux",
				model: "faux/faux-1",
				thinkingLevel: "off",
				schedule: { kind: "once", at: "2030-01-01T00:00:00.000Z" },
				timeZone: "UTC",
				incognito: false,
				state: "active",
			})
			.returning({ id: schema.scheduledTask.id });
		const personal = await addConversation({
			userId: "ada",
			title: "Match personal",
			updatedAt: new Date("2026-01-05T00:00:00Z"),
		});
		const parent = await addConversation({
			userId: "ada",
			title: "Match parent",
			updatedAt: new Date("2026-01-04T00:00:00Z"),
		});
		await addConversation({
			userId: "ada",
			title: "Match issue feed",
			projectId,
			issueId: issue.id,
			updatedAt: new Date("2026-01-03T00:00:00Z"),
		});
		await addConversation({
			userId: "ada",
			title: "Match subagent",
			parentId: parent,
			updatedAt: new Date("2026-01-02T00:00:00Z"),
		});
		await addConversation({
			userId: "ada",
			title: "Match firing",
			scheduledTaskId: task.id,
			updatedAt: new Date("2026-01-01T00:00:00Z"),
		});
		await addConversation({
			userId: "bob",
			title: "Match bob",
			contextProjectId: projectId,
			updatedAt: new Date("2026-01-06T00:00:00Z"),
		});

		const result = await searchConversations("ada", "match");

		expect(result).toEqual([
			{ id: personal, title: "Match personal" },
			{ id: parent, title: "Match parent" },
		]);
	});

	it("treats LIKE wildcards literally and ignores empty titles", async () => {
		const percent = await addConversation({
			userId: "ada",
			title: "50% plan",
		});
		await addConversation({ userId: "ada", title: "50X plan" });
		const underscore = await addConversation({
			userId: "ada",
			title: "a_b",
		});
		await addConversation({ userId: "ada", title: "axb" });
		await addConversation({ userId: "ada", title: null });
		await addConversation({ userId: "ada", title: "" });

		expect(
			(await searchConversations("ada", "50%")).map((row) => row.id),
		).toEqual([percent]);
		expect(
			(await searchConversations("ada", "_")).map((row) => row.id),
		).toEqual([underscore]);
		expect(await searchConversations("ada", "   ")).toEqual([]);
	});

	it("returns at most 10 Conversations, newest updated first", async () => {
		const ids: string[] = [];
		for (let i = 1; i <= 12; i++)
			ids.push(
				await addConversation({
					userId: "ada",
					title: `Cap conversation ${i}`,
					updatedAt: new Date(
						`2026-01-${String(i).padStart(2, "0")}T00:00:00Z`,
					),
				}),
			);

		const result = await searchConversations("ada", "conversation");

		expect(result.map((row) => row.id)).toEqual(
			[...ids].reverse().slice(0, 10),
		);
	});
});
