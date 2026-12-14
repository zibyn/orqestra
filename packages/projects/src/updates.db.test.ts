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
	createProject,
	createProjectUpdate,
	createStatus,
	deleteProjectUpdate,
	getProjectIssueStats,
	listActivity,
	listProjectUpdates,
	listStatuses,
	updateProjectUpdate,
} = await import("./index.ts");

/** A User who has signed in at least once, as the email lookup reads them. */
const addUser = (id: string, email: string) =>
	db.insert(schema.user).values({
		id,
		name: id,
		email,
		lastActiveAt: new Date(),
	});

describe.skipIf(!url)("Project Updates (Postgres)", () => {
	beforeEach(async () => {
		await db.execute(sql`truncate project, limits, agent, "user" cascade`);
	});

	it("posts a Project Update and lists it for every Member, recording Activity", async () => {
		const projectId = await createProject("owner", { name: "Paper" });

		const created = await createProjectUpdate("owner", projectId, {
			health: "on_track",
			body: "**Shipped** the first draft.",
		});
		expect(created).toEqual(
			expect.objectContaining({
				projectId,
				authorUserId: "owner",
				health: "on_track",
				body: "**Shipped** the first draft.",
			}),
		);
		expect(await listProjectUpdates("owner", projectId)).toEqual({
			updates: [created],
		});
		expect(await listActivity("user", "owner", projectId)).toEqual(
			expect.objectContaining({
				events: [
					expect.objectContaining({
						actorKind: "user",
						actorId: "owner",
						kind: "project_update_posted",
						subjectKind: "project_update",
						subjectId: created.id,
					}),
				],
			}),
		);
	});

	it("lets any Member read updates but only an Owner or Editor post them, and refuses archived Projects", async () => {
		await addUser("editor", "editor@x.io");
		await addUser("viewer", "viewer@x.io");
		const projectId = await createProject("owner", { name: "Paper" });
		await addUserMember("owner", projectId, {
			email: "editor@x.io",
			role: "editor",
		});
		await addUserMember("owner", projectId, {
			email: "viewer@x.io",
			role: "viewer",
		});

		const update = await createProjectUpdate("editor", projectId, {
			health: "at_risk",
			body: "Waiting on data.",
		});
		expect(await listProjectUpdates("viewer", projectId)).toEqual({
			updates: [update],
		});
		await expect(
			createProjectUpdate("viewer", projectId, {
				health: "on_track",
				body: "Nope.",
			}),
		).rejects.toMatchObject({ field: "project", code: "forbidden" });
		await expect(
			createProjectUpdate("eve", projectId, {
				health: "on_track",
				body: "Nope.",
			}),
		).rejects.toMatchObject({ field: "project", code: "not_found" });
		await expect(listProjectUpdates("eve", projectId)).rejects.toMatchObject({
			field: "project",
			code: "not_found",
		});

		await db.execute(
			sql`update project set state = 'archived' where id = ${projectId}`,
		);
		await expect(
			createProjectUpdate("owner", projectId, {
				health: "off_track",
				body: "Too late.",
			}),
		).rejects.toMatchObject({ field: "project", code: "archived" });
		expect(await listProjectUpdates("viewer", projectId)).toEqual({
			updates: [update],
		});
	});

	it("validates health and body length, refusing a blank body", async () => {
		const projectId = await createProject("owner", { name: "Paper" });

		await expect(
			createProjectUpdate("owner", projectId, {
				health: "great" as never,
				body: "Fine.",
			}),
		).rejects.toMatchObject({ field: "health", code: "invalid_health" });
		await expect(
			createProjectUpdate("owner", projectId, {
				health: "on_track",
				body: "   ",
			}),
		).rejects.toMatchObject({ field: "body", code: "required" });
		await expect(
			createProjectUpdate("owner", projectId, {
				health: "on_track",
				body: "x".repeat(20_001),
			}),
		).rejects.toMatchObject({ field: "body", code: "too_long" });

		const longest = await createProjectUpdate("owner", projectId, {
			health: "off_track",
			body: "x".repeat(20_000),
		});
		expect(longest.body).toHaveLength(20_000);
	});

	it("lists updates newest first, page by page with a cursor", async () => {
		const projectId = await createProject("owner", { name: "Paper" });
		const first = await createProjectUpdate("owner", projectId, {
			health: "on_track",
			body: "First",
		});
		await new Promise((resolve) => setTimeout(resolve, 5));
		const second = await createProjectUpdate("owner", projectId, {
			health: "at_risk",
			body: "Second",
		});
		await new Promise((resolve) => setTimeout(resolve, 5));
		const third = await createProjectUpdate("owner", projectId, {
			health: "off_track",
			body: "Third",
		});

		expect(await listProjectUpdates("owner", projectId)).toEqual({
			updates: [third, second, first],
		});
		const page1 = await listProjectUpdates("owner", projectId, { limit: 2 });
		expect(page1.updates).toEqual([third, second]);
		expect(page1.next).toEqual(expect.any(String));
		const page2 = await listProjectUpdates("owner", projectId, {
			limit: 2,
			cursor: page1.next,
		});
		expect(page2).toEqual({ updates: [first] });
	});

	it("enforces the table and event CHECKs and cascades updates and Activity with the Project", async () => {
		const projectId = await createProject("owner", { name: "Paper" });
		await expect(
			db.insert(schema.projectUpdate).values({
				projectId,
				authorUserId: "owner",
				health: "great" as never,
				body: "Fine.",
			}),
		).rejects.toThrow();
		await expect(
			db.insert(schema.projectUpdate).values({
				projectId,
				authorUserId: "owner",
				health: "on_track",
				body: "x".repeat(20_001),
			}),
		).rejects.toThrow();
		await expect(
			db.insert(schema.projectEvent).values({
				projectId,
				actorKind: "user",
				actorId: "owner",
				kind: "not_a_kind" as never,
				subjectKind: "project_update",
				subjectId: "x",
			}),
		).rejects.toThrow();
		await expect(
			db.insert(schema.projectEvent).values({
				projectId,
				actorKind: "user",
				actorId: "owner",
				kind: "project_update_posted",
				subjectKind: "not_a_subject" as never,
				subjectId: "x",
			}),
		).rejects.toThrow();

		await createProjectUpdate("owner", projectId, {
			health: "on_track",
			body: "Will be deleted.",
		});
		await db.execute(sql`delete from project where id = ${projectId}`);
		expect(await db.select().from(schema.projectUpdate)).toEqual([]);
		expect(await db.select().from(schema.projectEvent)).toEqual([]);
	});

	it("lets only the creator edit an Update, recording edited Activity", async () => {
		await addUser("editor", "editor@x.io");
		await addUser("viewer", "viewer@x.io");
		const projectId = await createProject("owner", { name: "Paper" });
		await addUserMember("owner", projectId, {
			email: "editor@x.io",
			role: "editor",
		});
		await addUserMember("owner", projectId, {
			email: "viewer@x.io",
			role: "viewer",
		});
		const created = await createProjectUpdate("editor", projectId, {
			health: "on_track",
			body: "First",
		});
		await new Promise((resolve) => setTimeout(resolve, 5));
		const edited = await updateProjectUpdate("editor", projectId, created.id, {
			health: "at_risk",
			body: "Second",
		});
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
		expect(await listProjectUpdates("viewer", projectId)).toEqual({
			updates: [edited],
		});
		expect(
			(await listActivity("user", "editor", projectId)).events[0],
		).toMatchObject({
			actorKind: "user",
			actorId: "editor",
			kind: "project_update_edited",
			subjectKind: "project_update",
			subjectId: created.id,
			payload: { health: "at_risk", changed: ["health", "body"] },
		});

		// an unchanged edit records no Activity
		const eventsBefore = (await listActivity("user", "editor", projectId))
			.events.length;
		expect(
			await updateProjectUpdate("editor", projectId, created.id, {
				health: "at_risk",
				body: "Second",
			}),
		).toEqual(edited);
		expect(
			(await listActivity("user", "editor", projectId)).events,
		).toHaveLength(eventsBefore);

		await expect(
			updateProjectUpdate("editor", projectId, created.id, {
				health: "great" as never,
				body: "Fine.",
			}),
		).rejects.toMatchObject({ field: "health", code: "invalid_health" });
		await expect(
			updateProjectUpdate("editor", projectId, created.id, { body: "   " }),
		).rejects.toMatchObject({ field: "body", code: "required" });
		await expect(
			updateProjectUpdate("editor", projectId, created.id, {
				body: "x".repeat(20_001),
			}),
		).rejects.toMatchObject({ field: "body", code: "too_long" });

		await expect(
			updateProjectUpdate("owner", projectId, created.id, { body: "Nope." }),
		).rejects.toMatchObject({ field: "updateId", code: "forbidden" });
		await expect(
			updateProjectUpdate("viewer", projectId, created.id, { body: "Nope." }),
		).rejects.toMatchObject({ field: "project", code: "forbidden" });
		await expect(
			updateProjectUpdate("eve", projectId, created.id, { body: "Nope." }),
		).rejects.toMatchObject({ field: "project", code: "not_found" });
		await expect(
			updateProjectUpdate(
				"editor",
				projectId,
				"00000000-0000-0000-0000-000000000000",
				{ body: "Nope." },
			),
		).rejects.toMatchObject({ field: "updateId", code: "not_found" });

		await db.execute(
			sql`update project set state = 'archived' where id = ${projectId}`,
		);
		await expect(
			updateProjectUpdate("editor", projectId, created.id, { body: "Late." }),
		).rejects.toMatchObject({ field: "project", code: "archived" });
	});

	it("lets its creator or the Project Owner delete an Update, recording deleted Activity", async () => {
		await addUser("editor", "editor@x.io");
		await addUser("editor2", "editor2@x.io");
		await addUser("viewer", "viewer@x.io");
		const projectId = await createProject("owner", { name: "Paper" });
		await addUserMember("owner", projectId, {
			email: "editor@x.io",
			role: "editor",
		});
		await addUserMember("owner", projectId, {
			email: "editor2@x.io",
			role: "editor",
		});
		await addUserMember("owner", projectId, {
			email: "viewer@x.io",
			role: "viewer",
		});
		const update = await createProjectUpdate("editor", projectId, {
			health: "off_track",
			body: "Wrong.",
		});
		await expect(
			deleteProjectUpdate("editor2", projectId, update.id),
		).rejects.toMatchObject({ field: "updateId", code: "forbidden" });
		await expect(
			deleteProjectUpdate("viewer", projectId, update.id),
		).rejects.toMatchObject({ field: "project", code: "forbidden" });
		await expect(
			deleteProjectUpdate("eve", projectId, update.id),
		).rejects.toMatchObject({ field: "project", code: "not_found" });
		await expect(
			deleteProjectUpdate(
				"editor",
				projectId,
				"00000000-0000-0000-0000-000000000000",
			),
		).rejects.toMatchObject({ field: "updateId", code: "not_found" });

		// the Project Owner may delete another User's Update
		await deleteProjectUpdate("owner", projectId, update.id);
		expect(await listProjectUpdates("editor", projectId)).toEqual({
			updates: [],
		});
		expect(
			(await listActivity("user", "owner", projectId)).events[0],
		).toMatchObject({
			actorKind: "user",
			actorId: "owner",
			kind: "project_update_deleted",
			subjectKind: "project_update",
			subjectId: update.id,
			payload: { health: "off_track" },
		});

		// its creator may still delete their own Update
		const own = await createProjectUpdate("editor", projectId, {
			health: "on_track",
			body: "Own.",
		});
		await deleteProjectUpdate("editor", projectId, own.id);
		expect(await listProjectUpdates("editor", projectId)).toEqual({
			updates: [],
		});
		expect(
			(await listActivity("user", "editor", projectId)).events[0],
		).toMatchObject({
			actorKind: "user",
			actorId: "editor",
			kind: "project_update_deleted",
			subjectKind: "project_update",
			subjectId: own.id,
			payload: { health: "on_track" },
		});

		const kept = await createProjectUpdate("editor", projectId, {
			health: "on_track",
			body: "Kept.",
		});
		await db.execute(
			sql`update project set state = 'archived' where id = ${projectId}`,
		);
		await expect(
			deleteProjectUpdate("owner", projectId, kept.id),
		).rejects.toMatchObject({ field: "project", code: "archived" });
		await expect(
			deleteProjectUpdate("editor", projectId, kept.id),
		).rejects.toMatchObject({ field: "project", code: "archived" });
	});

	it("counts Issues accurately by Status type for the Overview", async () => {
		const projectId = await createProject("owner", { name: "Paper" });
		const canceled = await createStatus("user", "owner", projectId, {
			name: "Canceled",
			type: "canceled",
		});
		const statuses = await listStatuses("user", "owner", projectId);
		const statusOf = (type: string) =>
			statuses.find((status) => status.type === type)?.id;
		await createIssue("user", "owner", projectId, { title: "Todo one" });
		await createIssue("user", "owner", projectId, { title: "Todo two" });
		await createIssue("user", "owner", projectId, {
			title: "Active",
			statusId: statusOf("active"),
		});
		await createIssue("user", "owner", projectId, {
			title: "Done",
			statusId: statusOf("done"),
		});
		await createIssue("user", "owner", projectId, {
			title: "Canceled",
			statusId: canceled.id,
		});

		expect(await getProjectIssueStats("owner", projectId)).toEqual({
			total: 5,
			todo: 2,
			active: 1,
			done: 1,
			canceled: 1,
		});
		await expect(getProjectIssueStats("eve", projectId)).rejects.toMatchObject({
			field: "project",
			code: "not_found",
		});
	});
});
