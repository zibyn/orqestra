import { beforeEach, describe, expect, it } from "bun:test";
import type { Conversations } from "@orqestra/conversations";
import { db } from "@orqestra/db";
import * as schema from "@orqestra/db/schema";
import { createIssue, createWorkspace } from "@orqestra/workspaces";
import { createApp, type User } from "./app.ts";
import type { Capabilities } from "./capabilities.ts";

// Needs a migrated, throwaway Postgres: TEST_DATABASE_URL, wiped before every test (see test-env.ts)
const url = process.env.TEST_DATABASE_URL;

const ada: User = {
	id: "ada",
	name: "Ada",
	email: "ada@x.io",
	admin: false,
};

/** The app, every request signed in as user. */
function app(user: User | null) {
	const api = createApp({
		config: {} as Capabilities,
		session: async () => ({ user, cookies: [] }),
		auth: () => new Response(),
		conversations: {} as Conversations,
	});
	return async (method: string, path: string, body?: unknown) => {
		const response = await api.handle(
			new Request(`http://localhost${path}`, {
				method,
				...(body !== undefined && {
					headers: { "content-type": "application/json" },
					body: JSON.stringify(body),
				}),
			}),
		);
		const text = await response.text();
		const parsed = text
			? (() => {
					try {
						return JSON.parse(text);
					} catch {
						return text;
					}
				})()
			: undefined;
		return { status: response.status, body: parsed };
	};
}

describe.skipIf(!url)("Search through the api", () => {
	beforeEach(async () => {
		await db.$client.query(
			'truncate workspace, conversation, limits, agent, "user" cascade',
		);
	});

	it("returns matching Workspaces, Issues and Conversations in one response", async () => {
		const workspaceId = await createWorkspace("ada", { name: "Search Lab" });
		const issue = await createIssue("user", "ada", workspaceId, {
			title: "Fix search notes",
		});
		const [conversation] = await db
			.insert(schema.conversation)
			.values({ userId: "ada", title: "Search notes" })
			.returning({ id: schema.conversation.id });

		const { status, body } = await app(ada)("GET", "/api/search?q=search");

		expect(status).toBe(200);
		expect(body).toEqual({
			workspaces: [{ id: workspaceId, name: "Search Lab" }],
			issues: [
				{
					id: issue.id,
					workspaceId,
					workspaceName: "Search Lab",
					number: issue.number,
					title: "Fix search notes",
				},
			],
			conversations: [{ id: conversation.id, title: "Search notes" }],
		});
	});

	it("is 401 without a User", async () => {
		const { status, body } = await app(null)("GET", "/api/search?q=search");
		expect(status).toBe(401);
		expect(body).toEqual({ errors: { session: { code: "unauthorized" } } });
	});

	it("rejects missing, empty, blank and overlong queries", async () => {
		const call = app(ada);
		for (const path of [
			"/api/search",
			"/api/search?q=",
			"/api/search?q=%20%20",
			`/api/search?q=${"a".repeat(101)}`,
		]) {
			const { status, body } = await call("GET", path);
			expect(status).toBe(422);
			expect(body.errors.q.code).toBe("invalid");
		}
	});

	it("returns 200 for a numeric query too large for an Issue number", async () => {
		const workspaceId = await createWorkspace("ada", { name: "Search Lab" });
		const issue = await createIssue("user", "ada", workspaceId, {
			title: "Ticket 13800138000 follow-up",
		});

		const { status, body } = await app(ada)("GET", "/api/search?q=13800138000");

		expect(status).toBe(200);
		expect(body).toEqual({
			workspaces: [],
			issues: [
				{
					id: issue.id,
					workspaceId,
					workspaceName: "Search Lab",
					number: issue.number,
					title: "Ticket 13800138000 follow-up",
				},
			],
			conversations: [],
		});
	});

	it("returns empty groups when nothing matches", async () => {
		const { status, body } = await app(ada)("GET", "/api/search?q=nothing");
		expect(status).toBe(200);
		expect(body).toEqual({ workspaces: [], issues: [], conversations: [] });
	});
});
