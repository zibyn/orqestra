import { beforeEach, describe, expect, it } from "vitest";

// Needs a migrated, throwaway Postgres: TEST_DATABASE_URL is wiped before every test
const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;
const { db } = await import("@orqestra/db");
const schema = await import("@orqestra/db/schema");
const { sql } = await import("drizzle-orm");
const {
	addUserMember,
	createIssue,
	createWorkspace,
	createWorkspaceUpdate,
	createStatus,
	deleteWorkspaceUpdate,
	getWorkspaceIssueStats,
	listActivity,
	listWorkspaceUpdates,
	listStatuses,
	updateWorkspaceUpdate,
} = await import("./index.ts");

/** A User who has signed in at least once, as the email lookup reads them. */
const addUser = (id: string, email: string) =>
	db.insert(schema.user).values({
		id,
		name: id,
		email,
		lastActiveAt: new Date(),
	});

describe.skipIf(!url)("Workspace Updates (Postgres)", () => {
	beforeEach(async () => {
		await db.execute(sql`truncate workspace, limits, agent, "user" cascade`);
	});

	it("posts a Workspace Update and lists it for every Member, recording Activity", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });

		const created = await createWorkspaceUpdate("owner", workspaceId, {
			health: "on_track",
			body: "**Shipped** the first draft.",
		});
		expect(created).toEqual(
			expect.objectContaining({
				workspaceId,
				authorUserId: "owner",
				health: "on_track",
				body: "**Shipped** the first draft.",
			}),
		);
		expect(await listWorkspaceUpdates("owner", workspaceId)).toEqual({
			updates: [created],
		});
		expect(await listActivity("user", "owner", workspaceId)).toEqual(
			expect.objectContaining({
				events: [
					expect.objectContaining({
						actorKind: "user",
						actorId: "owner",
						kind: "workspace_update_posted",
						subjectKind: "workspace_update",
						subjectId: created.id,
					}),
				],
			}),
		);
	});

	it("lets any Member read updates but only an Owner or Editor post them, and refuses archived Workspaces", async () => {
		await addUser("editor", "editor@x.io");
		await addUser("viewer", "viewer@x.io");
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addUserMember("owner", workspaceId, {
			email: "editor@x.io",
			role: "editor",
		});
		await addUserMember("owner", workspaceId, {
			email: "viewer@x.io",
			role: "viewer",
		});

		const update = await createWorkspaceUpdate("editor", workspaceId, {
			health: "at_risk",
			body: "Waiting on data.",
		});
		expect(await listWorkspaceUpdates("viewer", workspaceId)).toEqual({
			updates: [update],
		});
		await expect(
			createWorkspaceUpdate("viewer", workspaceId, {
				health: "on_track",
				body: "Nope.",
			}),
		).rejects.toMatchObject({ field: "workspace", code: "forbidden" });
		await expect(
			createWorkspaceUpdate("eve", workspaceId, {
				health: "on_track",
				body: "Nope.",
			}),
		).rejects.toMatchObject({ field: "workspace", code: "not_found" });
		await expect(
			listWorkspaceUpdates("eve", workspaceId),
		).rejects.toMatchObject({
			field: "workspace",
			code: "not_found",
		});

		await db.execute(
			sql`update workspace set state = 'archived' where id = ${workspaceId}`,
		);
		await expect(
			createWorkspaceUpdate("owner", workspaceId, {
				health: "off_track",
				body: "Too late.",
			}),
		).rejects.toMatchObject({ field: "workspace", code: "archived" });
		expect(await listWorkspaceUpdates("viewer", workspaceId)).toEqual({
			updates: [update],
		});
	});

	it("validates health and body length, refusing a blank body", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });

		await expect(
			createWorkspaceUpdate("owner", workspaceId, {
				health: "great" as never,
				body: "Fine.",
			}),
		).rejects.toMatchObject({ field: "health", code: "invalid_health" });
		await expect(
			createWorkspaceUpdate("owner", workspaceId, {
				health: "on_track",
				body: "   ",
			}),
		).rejects.toMatchObject({ field: "body", code: "required" });
		await expect(
			createWorkspaceUpdate("owner", workspaceId, {
				health: "on_track",
				body: "x".repeat(20_001),
			}),
		).rejects.toMatchObject({ field: "body", code: "too_long" });

		const longest = await createWorkspaceUpdate("owner", workspaceId, {
			health: "off_track",
			body: "x".repeat(20_000),
		});
		expect(longest.body).toHaveLength(20_000);
	});

	it("lists updates newest first, page by page with a cursor", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		const first = await createWorkspaceUpdate("owner", workspaceId, {
			health: "on_track",
			body: "First",
		});
		await new Promise((resolve) => setTimeout(resolve, 5));
		const second = await createWorkspaceUpdate("owner", workspaceId, {
			health: "at_risk",
			body: "Second",
		});
		await new Promise((resolve) => setTimeout(resolve, 5));
		const third = await createWorkspaceUpdate("owner", workspaceId, {
			health: "off_track",
			body: "Third",
		});

		expect(await listWorkspaceUpdates("owner", workspaceId)).toEqual({
			updates: [third, second, first],
		});
		const page1 = await listWorkspaceUpdates("owner", workspaceId, {
			limit: 2,
		});
		expect(page1.updates).toEqual([third, second]);
		expect(page1.next).toEqual(expect.any(String));
		const page2 = await listWorkspaceUpdates("owner", workspaceId, {
			limit: 2,
			cursor: page1.next,
		});
		expect(page2).toEqual({ updates: [first] });
	});

	it("enforces the table and event CHECKs and cascades updates and Activity with the Workspace", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await expect(
			db.insert(schema.workspaceUpdate).values({
				workspaceId,
				authorUserId: "owner",
				health: "great" as never,
				body: "Fine.",
			}),
		).rejects.toThrow();
		await expect(
			db.insert(schema.workspaceUpdate).values({
				workspaceId,
				authorUserId: "owner",
				health: "on_track",
				body: "x".repeat(20_001),
			}),
		).rejects.toThrow();
		await expect(
			db.insert(schema.workspaceEvent).values({
				workspaceId,
				actorKind: "user",
				actorId: "owner",
				kind: "not_a_kind" as never,
				subjectKind: "workspace_update",
				subjectId: "x",
			}),
		).rejects.toThrow();
		await expect(
			db.insert(schema.workspaceEvent).values({
				workspaceId,
				actorKind: "user",
				actorId: "owner",
				kind: "workspace_update_posted",
				subjectKind: "not_a_subject" as never,
				subjectId: "x",
			}),
		).rejects.toThrow();

		await createWorkspaceUpdate("owner", workspaceId, {
			health: "on_track",
			body: "Will be deleted.",
		});
		await db.execute(sql`delete from workspace where id = ${workspaceId}`);
		expect(await db.select().from(schema.workspaceUpdate)).toEqual([]);
		expect(await db.select().from(schema.workspaceEvent)).toEqual([]);
	});

	it("lets only the creator edit an Update, recording edited Activity", async () => {
		await addUser("editor", "editor@x.io");
		await addUser("viewer", "viewer@x.io");
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addUserMember("owner", workspaceId, {
			email: "editor@x.io",
			role: "editor",
		});
		await addUserMember("owner", workspaceId, {
			email: "viewer@x.io",
			role: "viewer",
		});
		const created = await createWorkspaceUpdate("editor", workspaceId, {
			health: "on_track",
			body: "First",
		});
		await new Promise((resolve) => setTimeout(resolve, 5));
		const edited = await updateWorkspaceUpdate(
			"editor",
			workspaceId,
			created.id,
			{
				health: "at_risk",
				body: "Second",
			},
		);
		expect(edited).toMatchObject({
			id: created.id,
			authorUserId: "editor",
			health: "at_risk",
			body: "Second",
		});
		expect(edited.createdAt).toEqual(created.createdAt);
		expect(new Date(edited.updatedAt).getTime()).toBeGreaterThan(
			new Date(created.createdAt).getTime(),
		);
		expect(await listWorkspaceUpdates("viewer", workspaceId)).toEqual({
			updates: [edited],
		});
		expect(
			(await listActivity("user", "editor", workspaceId)).events[0],
		).toMatchObject({
			actorKind: "user",
			actorId: "editor",
			kind: "workspace_update_edited",
			subjectKind: "workspace_update",
			subjectId: created.id,
			payload: { health: "at_risk", changed: ["health", "body"] },
		});

		// an unchanged edit records no Activity
		const eventsBefore = (await listActivity("user", "editor", workspaceId))
			.events.length;
		expect(
			await updateWorkspaceUpdate("editor", workspaceId, created.id, {
				health: "at_risk",
				body: "Second",
			}),
		).toEqual(edited);
		expect(
			(await listActivity("user", "editor", workspaceId)).events,
		).toHaveLength(eventsBefore);

		await expect(
			updateWorkspaceUpdate("editor", workspaceId, created.id, {
				health: "great" as never,
				body: "Fine.",
			}),
		).rejects.toMatchObject({ field: "health", code: "invalid_health" });
		await expect(
			updateWorkspaceUpdate("editor", workspaceId, created.id, { body: "   " }),
		).rejects.toMatchObject({ field: "body", code: "required" });
		await expect(
			updateWorkspaceUpdate("editor", workspaceId, created.id, {
				body: "x".repeat(20_001),
			}),
		).rejects.toMatchObject({ field: "body", code: "too_long" });

		await expect(
			updateWorkspaceUpdate("owner", workspaceId, created.id, {
				body: "Nope.",
			}),
		).rejects.toMatchObject({ field: "updateId", code: "forbidden" });
		await expect(
			updateWorkspaceUpdate("viewer", workspaceId, created.id, {
				body: "Nope.",
			}),
		).rejects.toMatchObject({ field: "workspace", code: "forbidden" });
		await expect(
			updateWorkspaceUpdate("eve", workspaceId, created.id, { body: "Nope." }),
		).rejects.toMatchObject({ field: "workspace", code: "not_found" });
		await expect(
			updateWorkspaceUpdate(
				"editor",
				workspaceId,
				"00000000-0000-0000-0000-000000000000",
				{ body: "Nope." },
			),
		).rejects.toMatchObject({ field: "updateId", code: "not_found" });

		await db.execute(
			sql`update workspace set state = 'archived' where id = ${workspaceId}`,
		);
		await expect(
			updateWorkspaceUpdate("editor", workspaceId, created.id, {
				body: "Late.",
			}),
		).rejects.toMatchObject({ field: "workspace", code: "archived" });
	});

	it("lets its creator or the Workspace Owner delete an Update, recording deleted Activity", async () => {
		await addUser("editor", "editor@x.io");
		await addUser("editor2", "editor2@x.io");
		await addUser("viewer", "viewer@x.io");
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addUserMember("owner", workspaceId, {
			email: "editor@x.io",
			role: "editor",
		});
		await addUserMember("owner", workspaceId, {
			email: "editor2@x.io",
			role: "editor",
		});
		await addUserMember("owner", workspaceId, {
			email: "viewer@x.io",
			role: "viewer",
		});
		const update = await createWorkspaceUpdate("editor", workspaceId, {
			health: "off_track",
			body: "Wrong.",
		});
		await expect(
			deleteWorkspaceUpdate("editor2", workspaceId, update.id),
		).rejects.toMatchObject({ field: "updateId", code: "forbidden" });
		await expect(
			deleteWorkspaceUpdate("viewer", workspaceId, update.id),
		).rejects.toMatchObject({ field: "workspace", code: "forbidden" });
		await expect(
			deleteWorkspaceUpdate("eve", workspaceId, update.id),
		).rejects.toMatchObject({ field: "workspace", code: "not_found" });
		await expect(
			deleteWorkspaceUpdate(
				"editor",
				workspaceId,
				"00000000-0000-0000-0000-000000000000",
			),
		).rejects.toMatchObject({ field: "updateId", code: "not_found" });

		// the Workspace Owner may delete another User's Update
		await deleteWorkspaceUpdate("owner", workspaceId, update.id);
		expect(await listWorkspaceUpdates("editor", workspaceId)).toEqual({
			updates: [],
		});
		expect(
			(await listActivity("user", "owner", workspaceId)).events[0],
		).toMatchObject({
			actorKind: "user",
			actorId: "owner",
			kind: "workspace_update_deleted",
			subjectKind: "workspace_update",
			subjectId: update.id,
			payload: { health: "off_track" },
		});

		// its creator may still delete their own Update
		const own = await createWorkspaceUpdate("editor", workspaceId, {
			health: "on_track",
			body: "Own.",
		});
		await deleteWorkspaceUpdate("editor", workspaceId, own.id);
		expect(await listWorkspaceUpdates("editor", workspaceId)).toEqual({
			updates: [],
		});
		expect(
			(await listActivity("user", "editor", workspaceId)).events[0],
		).toMatchObject({
			actorKind: "user",
			actorId: "editor",
			kind: "workspace_update_deleted",
			subjectKind: "workspace_update",
			subjectId: own.id,
			payload: { health: "on_track" },
		});

		const kept = await createWorkspaceUpdate("editor", workspaceId, {
			health: "on_track",
			body: "Kept.",
		});
		await db.execute(
			sql`update workspace set state = 'archived' where id = ${workspaceId}`,
		);
		await expect(
			deleteWorkspaceUpdate("owner", workspaceId, kept.id),
		).rejects.toMatchObject({ field: "workspace", code: "archived" });
		await expect(
			deleteWorkspaceUpdate("editor", workspaceId, kept.id),
		).rejects.toMatchObject({ field: "workspace", code: "archived" });
	});

	it("counts Issues accurately by Status type for the Overview", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		const canceled = await createStatus("user", "owner", workspaceId, {
			name: "Canceled",
			type: "canceled",
		});
		const statuses = await listStatuses("user", "owner", workspaceId);
		const statusOf = (type: string) =>
			statuses.find((status) => status.type === type)?.id;
		await createIssue("user", "owner", workspaceId, { title: "Todo one" });
		await createIssue("user", "owner", workspaceId, { title: "Todo two" });
		await createIssue("user", "owner", workspaceId, {
			title: "Active",
			statusId: statusOf("active"),
		});
		await createIssue("user", "owner", workspaceId, {
			title: "Done",
			statusId: statusOf("done"),
		});
		await createIssue("user", "owner", workspaceId, {
			title: "Canceled",
			statusId: canceled.id,
		});

		expect(await getWorkspaceIssueStats("owner", workspaceId)).toEqual({
			total: 5,
			todo: 2,
			active: 1,
			done: 1,
			canceled: 1,
		});
		await expect(
			getWorkspaceIssueStats("eve", workspaceId),
		).rejects.toMatchObject({
			field: "workspace",
			code: "not_found",
		});
	});
});
