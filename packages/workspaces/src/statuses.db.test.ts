import { beforeEach, describe, expect, it } from "vitest";

// Needs a migrated, throwaway Postgres: TEST_DATABASE_URL is wiped before every test
const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;
const { db } = await import("@orqestra/db");
const schema = await import("@orqestra/db/schema");
const { and, eq, sql } = await import("drizzle-orm");
const { createWorkspace, addAgentMember, addUserMember } = await import(
	"./index.ts"
);
const {
	createStatus,
	defaultStatusId,
	deleteStatus,
	listStatuses,
	updateStatus,
} = await import("./statuses.ts");

/** A User who has signed in at least once, as the email lookup reads them. */
const addUser = (id: string, email: string | null) =>
	db
		.insert(schema.user)
		.values({ id, name: id, email, lastActiveAt: new Date() });

/** An Agent Definition as the console stores it: the name and description a Member list shows live in its JSON. */
const addAgent = (id: string, name: string) =>
	db.insert(schema.agent).values({
		id,
		definition: {
			id,
			name,
			description: "",
			instructions: "",
			pickable: true,
			default: false,
			skills: [],
		},
	});

/** The Workspace's seeded default Issue Type, needed only so an Issue can point at one in the "Status in use" test. */
const addIssueType = (workspaceId: string) =>
	db
		.select({ id: schema.issueType.id })
		.from(schema.issueType)
		.where(
			and(
				eq(schema.issueType.workspaceId, workspaceId),
				eq(schema.issueType.isDefault, true),
			),
		);

describe.skipIf(!url)("Workspace Statuses (Postgres)", () => {
	beforeEach(async () => {
		await db.execute(sql`truncate workspace, limits, agent, "user" cascade`);
	});

	it("seeds Todo, Doing and Done when a Workspace is created, and lists them by position", async () => {
		const id = await createWorkspace("owner", { name: "Paper" });

		expect(await listStatuses("user", "owner", id)).toEqual([
			expect.objectContaining({ name: "Todo", type: "todo", position: 0 }),
			expect.objectContaining({ name: "Doing", type: "active", position: 1 }),
			expect.objectContaining({ name: "Done", type: "done", position: 2 }),
		]);
	});

	it("refuses to list the Statuses of a Workspace the Actor does not take part in", async () => {
		const id = await createWorkspace("owner", { name: "Paper" });

		await expect(listStatuses("user", "eve", id)).rejects.toMatchObject({
			field: "workspace",
			code: "not_found",
		});
	});

	it("lets the Owner add a Status at the end, trimming its name", async () => {
		const id = await createWorkspace("owner", { name: "Paper" });

		const created = await createStatus("user", "owner", id, {
			name: "  Review ",
			type: "active",
		});
		expect(created).toEqual(
			expect.objectContaining({
				workspaceId: id,
				name: "Review",
				type: "active",
				position: 3,
			}),
		);
		expect(
			(await listStatuses("user", "owner", id)).map((s) => s.name),
		).toEqual(["Todo", "Doing", "Done", "Review"]);
	});

	it("refuses a Viewer's write", async () => {
		await addUser("viewer", "viewer@x.io");
		const id = await createWorkspace("owner", { name: "Paper" });
		await addUserMember("owner", id, {
			email: "viewer@x.io",
			role: "viewer",
		});

		await expect(
			createStatus("user", "viewer", id, { name: "Review", type: "active" }),
		).rejects.toMatchObject({ field: "workspace", code: "forbidden" });
	});

	it("refuses a write to an archived Workspace", async () => {
		const id = await createWorkspace("owner", { name: "Paper" });
		await db
			.update(schema.workspace)
			.set({ state: "archived" })
			.where(sql`${schema.workspace.id} = ${id}`);

		await expect(
			createStatus("user", "owner", id, { name: "Review", type: "active" }),
		).rejects.toMatchObject({ field: "workspace", code: "archived" });
	});

	it("requires a trimmed name of 1 to 50 characters", async () => {
		const id = await createWorkspace("owner", { name: "Paper" });

		await expect(
			createStatus("user", "owner", id, { name: "   ", type: "active" }),
		).rejects.toMatchObject({ field: "name", code: "required" });
		await expect(
			createStatus("user", "owner", id, {
				name: "x".repeat(51),
				type: "active",
			}),
		).rejects.toMatchObject({ field: "name", code: "too_long" });
	});

	it("keeps names unique per Workspace, as stored", async () => {
		const id = await createWorkspace("owner", { name: "Paper" });
		const other = await createWorkspace("other", { name: "Other" });
		await createStatus("user", "owner", id, { name: "Review", type: "active" });

		await expect(
			createStatus("user", "owner", id, { name: " Review ", type: "active" }),
		).rejects.toMatchObject({ field: "name", code: "name_taken" });
		await expect(
			createStatus("user", "other", other, { name: "Review", type: "active" }),
		).resolves.toMatchObject({ name: "Review" });
	});

	it("refuses a type outside todo, active, done and canceled", async () => {
		const id = await createWorkspace("owner", { name: "Paper" });

		await expect(
			createStatus("user", "owner", id, {
				name: "Blocked",
				type: "blocked" as never,
			}),
		).rejects.toMatchObject({ field: "type", code: "invalid_type" });
	});

	it("persists an explicit position and lists by position, then name", async () => {
		const id = await createWorkspace("owner", { name: "Paper" });

		const zeta = await createStatus("user", "owner", id, {
			name: "Zeta",
			type: "active",
			position: 1,
		});
		await createStatus("user", "owner", id, {
			name: "Alpha",
			type: "active",
			position: 1,
		});

		expect(zeta.position).toBe(1);
		expect(
			(await listStatuses("user", "owner", id)).map((s) => s.name),
		).toEqual(["Todo", "Alpha", "Doing", "Zeta", "Done"]);
	});

	it("lets an Owner rename, retype and reposition a Status", async () => {
		const id = await createWorkspace("owner", { name: "Paper" });
		const [todo] = await listStatuses("user", "owner", id);

		const updated = await updateStatus("user", "owner", id, todo.id, {
			name: "  Backlog ",
			type: "todo",
			position: 5,
		});
		expect(updated).toEqual(
			expect.objectContaining({ name: "Backlog", type: "todo", position: 5 }),
		);
		expect(
			(await listStatuses("user", "owner", id)).map((s) => s.name),
		).toEqual(["Doing", "Done", "Backlog"]);
	});

	it("refuses a Status that belongs to another Workspace", async () => {
		const id = await createWorkspace("owner", { name: "Paper" });
		const other = await createWorkspace("owner", { name: "Other" });
		const [todo] = await listStatuses("user", "owner", id);

		await expect(
			updateStatus("user", "owner", other, todo.id, { name: "Nope" }),
		).rejects.toMatchObject({ field: "statusId", code: "not_found" });
		expect((await listStatuses("user", "owner", id))[0].name).toBe("Todo");
	});

	it("refuses a rename onto another Status's name, but accepts its own", async () => {
		const id = await createWorkspace("owner", { name: "Paper" });
		await createStatus("user", "owner", id, { name: "Review", type: "active" });
		const [todo] = await listStatuses("user", "owner", id);

		await expect(
			updateStatus("user", "owner", id, todo.id, { name: "Review" }),
		).rejects.toMatchObject({ field: "name", code: "name_taken" });
		await expect(
			updateStatus("user", "owner", id, todo.id, { name: "Todo" }),
		).resolves.toMatchObject({ name: "Todo" });
	});

	it("changes a Status's type for future done checks", async () => {
		const id = await createWorkspace("owner", { name: "Paper" });
		const [todo] = await listStatuses("user", "owner", id);

		const updated = await updateStatus("user", "owner", id, todo.id, {
			type: "canceled",
		});
		expect(updated.type).toBe("canceled");
		expect((await listStatuses("user", "owner", id))[0].type).toBe("canceled");
	});

	it("lets an Owner delete an unused Status", async () => {
		const id = await createWorkspace("owner", { name: "Paper" });
		const review = await createStatus("user", "owner", id, {
			name: "Review",
			type: "active",
		});

		await deleteStatus("user", "owner", id, review.id);
		expect(
			(await listStatuses("user", "owner", id)).map((s) => s.name),
		).toEqual(["Todo", "Doing", "Done"]);
	});

	it("keeps at least one Status in the Workspace", async () => {
		const id = await createWorkspace("owner", { name: "Paper" });
		const [todo, doing, done] = await listStatuses("user", "owner", id);
		await deleteStatus("user", "owner", id, todo.id);
		await deleteStatus("user", "owner", id, doing.id);

		await expect(
			deleteStatus("user", "owner", id, done.id),
		).rejects.toMatchObject({ field: "statusId", code: "last_status" });
		expect(await listStatuses("user", "owner", id)).toHaveLength(1);
	});

	it("refuses to delete a Status an Issue uses", async () => {
		const id = await createWorkspace("owner", { name: "Paper" });
		const [issueType] = await addIssueType(id);
		const [, doing] = await listStatuses("user", "owner", id);
		await db.insert(schema.issue).values({
			workspaceId: id,
			number: 1,
			typeId: issueType.id,
			title: "An Issue",
			statusId: doing.id,
			createdByKind: "user",
			createdById: "owner",
		});

		await expect(
			deleteStatus("user", "owner", id, doing.id),
		).rejects.toMatchObject({ field: "statusId", code: "status_in_use" });
		expect(await listStatuses("user", "owner", id)).toHaveLength(3);
	});

	it("answers last_status when the only Status is also in use", async () => {
		const id = await createWorkspace("owner", { name: "Paper" });
		const [issueType] = await addIssueType(id);
		const [todo, doing, done] = await listStatuses("user", "owner", id);
		await deleteStatus("user", "owner", id, todo.id);
		await deleteStatus("user", "owner", id, doing.id);
		await db.insert(schema.issue).values({
			workspaceId: id,
			number: 1,
			typeId: issueType.id,
			title: "An Issue",
			statusId: done.id,
			createdByKind: "user",
			createdById: "owner",
		});

		await expect(
			deleteStatus("user", "owner", id, done.id),
		).rejects.toMatchObject({ field: "statusId", code: "last_status" });
	});

	it("gives Agent and User Editors the same power to add and delete Statuses", async () => {
		await addUser("ada", "ada@x.io");
		await addAgent("helper", "Helper");
		const id = await createWorkspace("owner", { name: "Paper" });
		await addUserMember("owner", id, { email: "ada@x.io", role: "editor" });
		await addAgentMember("owner", id, { agentId: "helper", role: "editor" });

		const byUser = await createStatus("user", "ada", id, {
			name: "Review",
			type: "active",
		});
		const byAgent = await createStatus("agent", "helper", id, {
			name: "Blocked",
			type: "active",
		});
		expect([byUser.position, byAgent.position]).toEqual([3, 4]);

		await deleteStatus("agent", "helper", id, byUser.id);
		await deleteStatus("user", "ada", id, byAgent.id);
		expect(
			(await listStatuses("user", "owner", id)).map((s) => s.name),
		).toEqual(["Todo", "Doing", "Done"]);
	});

	it("refuses a delete by a non-Member, a Viewer, or for another Workspace's Status", async () => {
		await addUser("viewer", "viewer@x.io");
		const id = await createWorkspace("owner", { name: "Paper" });
		const other = await createWorkspace("owner", { name: "Other" });
		await addUserMember("owner", id, {
			email: "viewer@x.io",
			role: "viewer",
		});
		const [todo] = await listStatuses("user", "owner", id);

		await expect(
			deleteStatus("user", "eve", id, todo.id),
		).rejects.toMatchObject({ field: "workspace", code: "not_found" });
		await expect(
			deleteStatus("user", "viewer", id, todo.id),
		).rejects.toMatchObject({ field: "workspace", code: "forbidden" });
		await expect(
			deleteStatus("user", "owner", other, todo.id),
		).rejects.toMatchObject({ field: "statusId", code: "not_found" });
		expect(await listStatuses("user", "owner", id)).toHaveLength(3);
	});

	it("picks the first todo by position, else the first by position", async () => {
		const id = await createWorkspace("owner", { name: "Paper" });
		const [todo, doing, done] = await listStatuses("user", "owner", id);
		expect(await defaultStatusId(id)).toBe(todo.id);

		// the first by position is now Done, but a todo Status still wins
		await updateStatus("user", "owner", id, done.id, { position: -1 });
		expect(await defaultStatusId(id)).toBe(todo.id);

		// no todo Status remains: the first by position wins
		await updateStatus("user", "owner", id, todo.id, { type: "done" });
		await updateStatus("user", "owner", id, doing.id, { type: "done" });
		expect(await defaultStatusId(id)).toBe(done.id);
	});

	it("refuses an update by a non-Member or a Viewer", async () => {
		await addUser("viewer", "viewer@x.io");
		const id = await createWorkspace("owner", { name: "Paper" });
		await addUserMember("owner", id, {
			email: "viewer@x.io",
			role: "viewer",
		});
		const [todo] = await listStatuses("user", "owner", id);

		await expect(
			updateStatus("user", "eve", id, todo.id, { name: "Nope" }),
		).rejects.toMatchObject({ field: "workspace", code: "not_found" });
		await expect(
			updateStatus("user", "viewer", id, todo.id, { name: "Nope" }),
		).rejects.toMatchObject({ field: "workspace", code: "forbidden" });
	});
});
