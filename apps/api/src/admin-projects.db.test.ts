import { beforeEach, describe, expect, it } from "bun:test";
import type { Conversations } from "@orqestra/conversations";
import { db } from "@orqestra/db";
import { memoryStore } from "@orqestra/db/store";
import { sql } from "drizzle-orm";
import { createApp, type User } from "./app.ts";
import { createCapabilities } from "./capabilities.ts";

// Needs a migrated, throwaway Postgres: TEST_DATABASE_URL, wiped before every test (see test-env.ts)
const url = process.env.TEST_DATABASE_URL;

const ada: User = { id: "ada", name: "Ada", email: "ada@x.io", admin: false };
const bob: User = { id: "bob", name: "Bob", email: "bob@x.io", admin: false };
const root: User = {
	id: "root",
	name: "Root",
	email: "root@x.io",
	admin: true,
};

/** A User who has signed in at least once, as the Admin list's Owner lookup reads them. */
const addUser = (user: User) =>
	db.execute(sql`insert into "user" (id, name, email, last_active_at)
		values (${user.id}, ${user.name}, ${user.email ?? null}, now())
		on conflict (id) do update set name = excluded.name, email = excluded.email`);

/** The app, every request signed in as user; `conversations` is never reached by these routes but stopping Runs is. */
function app(user: User | null) {
	const api = createApp({
		config: createCapabilities(db, memoryStore().store),
		session: async () => ({ user, cookies: [] }),
		auth: () => new Response(),
		conversations: {
			stopProject: async () => {},
		} as unknown as Conversations,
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
		// biome-ignore lint/suspicious/noExplicitAny: a test reads whatever JSON shape the route promises
		let parsed: any;
		try {
			parsed = text ? JSON.parse(text) : undefined;
		} catch {
			parsed = text;
		}
		return { status: response.status, body: parsed };
	};
}

describe.skipIf(!url)("Admin Projects through the api", () => {
	beforeEach(async () => {
		await db.$client.query(
			'truncate project, conversation, usage, limits, "user" cascade',
		);
	});

	it("lists every Project's metadata to an Admin, and no Brief, Conversation or File content", async () => {
		await addUser(ada);
		await addUser(bob);
		const call = app(ada);
		const id = (await call("POST", "/api/projects", { name: "Paper" })).body
			.id as string;
		await call("PATCH", `/api/projects/${id}`, {
			description: "a private description",
			brief: "a private Brief",
		});
		await call("POST", `/api/projects/${id}/collaborators`, {
			email: "bob@x.io",
			role: "viewer",
		});

		const listed = await app(root)("GET", "/api/admin/projects");
		expect(listed.status).toBe(200);
		expect(listed.body).toEqual([
			{
				id,
				name: "Paper",
				owner: { id: "ada", name: "Ada", email: "ada@x.io" },
				collaborators: 2,
				state: "active",
				createdAt: expect.any(String),
				updatedAt: expect.any(String),
			},
		]);
		expect(Object.keys(listed.body[0]).sort()).toEqual([
			"collaborators",
			"createdAt",
			"id",
			"name",
			"owner",
			"state",
			"updatedAt",
		]);
	});

	it("refuses every Admin Project route to a signed-out request and to a Member", async () => {
		const id = "00000000-0000-0000-0000-000000000000";
		const routes = [
			["GET", "/api/admin/projects", undefined],
			["POST", `/api/admin/projects/${id}/owner`, { userId: "ada" }],
			["POST", `/api/admin/projects/${id}/archive`, undefined],
		] as const;
		for (const [method, path, body] of routes) {
			expect(
				(await app(null)(method, path, body)).status,
				`signed out ${method} ${path}`,
			).toBe(401);
			expect(
				await app(ada)(method, path, body),
				`Member ${method} ${path}`,
			).toEqual({
				status: 403,
				body: { errors: { session: { code: "forbidden" } } },
			});
		}
	});

	it("transfers a Project's Owner to any existing User, and answers an unknown Project or User 404", async () => {
		await addUser(ada);
		await addUser(bob);
		const id = (await app(ada)("POST", "/api/projects", { name: "Paper" })).body
			.id as string;
		// bob is not a Collaborator: the recovery path makes him the Owner anyway
		expect(
			await app(root)("POST", `/api/admin/projects/${id}/owner`, {
				userId: "bob",
			}),
		).toMatchObject({ status: 200 });
		const collaborators = (
			await app(ada)("GET", `/api/projects/${id}/collaborators`)
		).body as { userId: string; role: string }[];
		expect(
			Object.fromEntries(collaborators.map((c) => [c.userId, c.role])),
		).toEqual({ ada: "editor", bob: "owner" });
		expect(
			(await app(root)("GET", "/api/admin/projects")).body.find(
				(row: { id: string }) => row.id === id,
			).owner,
		).toEqual({ id: "bob", name: "Bob", email: "bob@x.io" });

		expect(
			await app(root)("POST", `/api/admin/projects/${id}/owner`, {
				userId: "nobody",
			}),
		).toEqual({
			status: 404,
			body: { errors: { userId: { code: "not_found" } } },
		});
		expect(
			await app(root)(
				"POST",
				"/api/admin/projects/00000000-0000-0000-0000-000000000000/owner",
				{ userId: "ada" },
			),
		).toEqual({
			status: 404,
			body: { errors: { project: { code: "not_found" } } },
		});
	});

	it("archives any Project for an Admin, and answers a missing Project 404", async () => {
		await addUser(ada);
		const id = (await app(ada)("POST", "/api/projects", { name: "Paper" })).body
			.id as string;
		expect(
			await app(root)("POST", `/api/admin/projects/${id}/archive`),
		).toEqual({ status: 200, body: { id, state: "archived" } });
		expect((await app(ada)("GET", `/api/projects/${id}`)).body.state).toBe(
			"archived",
		);
		expect(
			await app(root)(
				"POST",
				"/api/admin/projects/00000000-0000-0000-0000-000000000000/archive",
			),
		).toEqual({
			status: 404,
			body: { errors: { project: { code: "not_found" } } },
		});
	});
});
