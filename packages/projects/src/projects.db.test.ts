import { beforeEach, describe, expect, it } from "vitest";

// Needs a migrated, throwaway Postgres: TEST_DATABASE_URL is wiped before every test
const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;
const { db } = await import("@orqestra/db");
const schema = await import("@orqestra/db/schema");
const { sql } = await import("drizzle-orm");
const {
	addCollaborator,
	archiveProject,
	archiveProjectAsAdmin,
	createProject,
	deletingProjects,
	finishPurge,
	getProject,
	listCollaborators,
	listProjects,
	listProjectsForAdmin,
	markDeleting,
	projectRole,
	removeCollaborator,
	transferOwner,
	transferOwnerAsAdmin,
	unarchiveProject,
	updateCollaboratorRole,
	updateProject,
} = await import("./index.ts");

/** A User who has signed in at least once, as the email lookup reads them. */
const addUser = (id: string, email: string | null) =>
	db
		.insert(schema.user)
		.values({ id, name: id, email, lastActiveAt: new Date() });

const limitTo = (maxProjectsPerUser: number, maxCollaboratorsPerProject = 20) =>
	db.execute(
		sql`insert into limits (id, max_scheduled_tasks_per_user, min_firing_interval, timer_rings_per_user_message,
			unattended_max_steps, unattended_max_duration, max_subagent_depth, spending_limit, reset_time_zone,
			max_projects_per_user, max_collaborators_per_project)
			values (1, 10, 3600, 10, 50, 1800, 2, '{"mode":"unlimited"}', 'UTC', ${maxProjectsPerUser}, ${maxCollaboratorsPerProject})`,
	);

describe.skipIf(!url)("Projects (Postgres)", () => {
	beforeEach(async () => {
		await db.execute(sql`truncate project, limits, "user" cascade`);
	});

	it("creates a Project with its Owner, and lists it for them with the role", async () => {
		const id = await createProject("u1", { name: "Paper" });
		expect(await projectRole("u1", id)).toBe("owner");
		expect(await getProject("u1", id)).toEqual(
			expect.objectContaining({
				id,
				name: "Paper",
				role: "owner",
				state: "active",
			}),
		);
		expect(await listProjects("u1")).toEqual([
			expect.objectContaining({ id, name: "Paper", role: "owner" }),
		]);
	});

	it("never lists or returns another User's Project", async () => {
		const id = await createProject("u1", { name: "Paper" });
		expect(await listProjects("u2")).toEqual([]);
		expect(await getProject("u2", id)).toBeUndefined();
		expect(await projectRole("u2", id)).toBeUndefined();
	});

	it("refuses a Project past the User's maxProjectsPerUser, counted over the ones they own", async () => {
		await limitTo(2);
		await addUser("u1", "u1@x.io");
		await addUser("u2", "u2@x.io");
		// u1 owns one Project and is only an Editor in another User's
		await createProject("u1", { name: "One" });
		const theirs = await createProject("u2", { name: "Theirs" });
		await addCollaborator("u2", theirs, "u1@x.io", "editor");
		// a second owned Project is within the limit: the Editor place does not count
		const second = await createProject("u1", { name: "Two" });
		expect(await getProject("u1", second)).toEqual(
			expect.objectContaining({ id: second, role: "owner" }),
		);
		// a third owned Project exceeds it
		await expect(createProject("u1", { name: "Three" })).rejects.toMatchObject({
			name: "ProjectError",
			code: "limit",
		});
		expect(await listProjects("u1")).toHaveLength(3);
		expect(await listProjects("u2")).toHaveLength(1);
	});

	it("adds an existing User by exact email, ignoring case, as an Editor", async () => {
		await addUser("ada", "ada@x.io");
		const id = await createProject("owner", { name: "Paper" });
		await addCollaborator("owner", id, "ADA@X.IO", "editor");
		expect(await projectRole("ada", id)).toBe("editor");
		expect(await listProjects("ada")).toEqual([
			expect.objectContaining({ id, name: "Paper", role: "editor" }),
		]);
	});

	it("refuses an email no User has", async () => {
		await addUser("ada", "ada@x.io");
		const id = await createProject("owner", { name: "Paper" });
		await expect(
			addCollaborator("owner", id, "nobody@x.io", "viewer"),
		).rejects.toMatchObject({
			name: "ProjectError",
			field: "email",
			code: "email_not_found",
		});
	});

	it("updates an existing Collaborator's role instead of duplicating them", async () => {
		await addUser("ada", "ada@x.io");
		const id = await createProject("owner", { name: "Paper" });
		await addCollaborator("owner", id, "ada@x.io", "viewer");
		await addCollaborator("owner", id, "ada@x.io", "editor");
		expect(await projectRole("ada", id)).toBe("editor");
		expect(await listCollaborators(id)).toHaveLength(2);
	});

	it("lets only the Owner change membership; a non-Collaborator sees nothing", async () => {
		await addUser("ada", "ada@x.io");
		await addUser("eve", "eve@x.io");
		const id = await createProject("owner", { name: "Paper" });
		await addCollaborator("owner", id, "ada@x.io", "editor");
		for (const attempt of [
			() => addCollaborator("ada", id, "eve@x.io", "viewer"),
			() => updateCollaboratorRole("ada", id, "ada", "viewer"),
			() => removeCollaborator("ada", id, "owner"),
			() => transferOwner("ada", id, "ada"),
		])
			await expect(attempt()).rejects.toMatchObject({ code: "forbidden" });
		await expect(
			addCollaborator("eve", id, "ada@x.io", "viewer"),
		).rejects.toMatchObject({ code: "not_found" });
	});

	it("keeps the Owner in place: not addable, demotable or removable", async () => {
		await addUser("owner", "owner@x.io");
		const id = await createProject("owner", { name: "Paper" });
		await expect(
			addCollaborator("owner", id, "owner@x.io", "editor"),
		).rejects.toMatchObject({ code: "forbidden" });
		await expect(
			updateCollaboratorRole("owner", id, "owner", "viewer"),
		).rejects.toMatchObject({ code: "forbidden" });
		await expect(
			removeCollaborator("owner", id, "owner"),
		).rejects.toMatchObject({ code: "forbidden" });
	});

	it("refuses a new Collaborator past maxCollaboratorsPerProject, counting the Owner", async () => {
		await limitTo(20, 2);
		await addUser("ada", "ada@x.io");
		await addUser("eve", "eve@x.io");
		const id = await createProject("owner", { name: "Paper" });
		// the Project's Owner fills one of the two places
		await addCollaborator("owner", id, "ada@x.io", "viewer");
		// an existing Collaborator may still change role at the limit
		await addCollaborator("owner", id, "ada@x.io", "editor");
		await expect(
			addCollaborator("owner", id, "eve@x.io", "viewer"),
		).rejects.toMatchObject({ code: "limit" });
		expect(await projectRole("eve", id)).toBeUndefined();
	});

	it("transfers ownership in one step, leaving one Owner and an Editor behind", async () => {
		await addUser("ada", "ada@x.io");
		await addUser("eve", "eve@x.io");
		const id = await createProject("owner", { name: "Paper" });
		await addCollaborator("owner", id, "ada@x.io", "viewer");
		await expect(transferOwner("owner", id, "eve")).rejects.toMatchObject({
			code: "not_found",
		});
		await transferOwner("owner", id, "ada");
		expect(await projectRole("owner", id)).toBe("editor");
		expect(await projectRole("ada", id)).toBe("owner");
		expect(
			(await listCollaborators(id)).filter((c) => c.role === "owner"),
		).toHaveLength(1);
	});

	it("removes a Collaborator's access immediately", async () => {
		await addUser("ada", "ada@x.io");
		const id = await createProject("owner", { name: "Paper" });
		await addCollaborator("owner", id, "ada@x.io", "editor");
		await removeCollaborator("owner", id, "ada");
		expect(await projectRole("ada", id)).toBeUndefined();
		expect(await listProjects("ada")).toEqual([]);
		expect(await listCollaborators(id)).toEqual([
			expect.objectContaining({ userId: "owner", role: "owner" }),
		]);
	});

	it("lets an Editor replace the Brief whole, last write winning", async () => {
		await addUser("ada", "ada@x.io");
		const id = await createProject("owner", { name: "Paper" });
		await addCollaborator("owner", id, "ada@x.io", "editor");

		expect(
			await updateProject("ada", id, { brief: "Goal: reproduce." }),
		).toEqual(expect.objectContaining({ id, brief: "Goal: reproduce." }));
		expect((await getProject("ada", id))?.brief).toBe("Goal: reproduce.");

		await updateProject("ada", id, { brief: "Now: write it up." });
		expect((await getProject("ada", id))?.brief).toBe("Now: write it up.");
	});

	it("refuses a Viewer's write and reads a non-Collaborator's as missing", async () => {
		await addUser("ada", "ada@x.io");
		await addUser("eve", "eve@x.io");
		const id = await createProject("owner", { name: "Paper" });
		await addCollaborator("owner", id, "ada@x.io", "viewer");

		await expect(
			updateProject("ada", id, { brief: "Mine now." }),
		).rejects.toMatchObject({ field: "project", code: "forbidden" });
		await expect(
			updateProject("eve", id, { brief: "Mine now." }),
		).rejects.toMatchObject({ field: "project", code: "not_found" });
		expect((await getProject("owner", id))?.brief).toBe("");
	});

	it("refuses a write to an archived Project", async () => {
		const id = await createProject("owner", { name: "Paper" });
		await db
			.update(schema.project)
			.set({ state: "archived" })
			.where(sql`${schema.project.id} = ${id}`);

		await expect(
			updateProject("owner", id, { brief: "Too late." }),
		).rejects.toMatchObject({ field: "project", code: "archived" });
		expect((await getProject("owner", id))?.brief).toBe("");
	});

	it("validates the Brief, name and description, leaving absent fields alone", async () => {
		const id = await createProject("owner", { name: "Paper" });
		await updateProject("owner", id, { brief: "Started." });

		await expect(
			updateProject("owner", id, { brief: "x".repeat(20_001) }),
		).rejects.toMatchObject({ field: "brief", code: "too_long" });
		await expect(
			updateProject("owner", id, { name: "  " }),
		).rejects.toMatchObject({ field: "name", code: "required" });
		await expect(
			updateProject("owner", id, { name: "x".repeat(101) }),
		).rejects.toMatchObject({ field: "name", code: "too_long" });
		await expect(
			updateProject("owner", id, { description: "x".repeat(501) }),
		).rejects.toMatchObject({ field: "description", code: "too_long" });

		const saved = await updateProject("owner", id, {
			brief: "x".repeat(20_000),
			name: "  Renamed  ",
			description: "x".repeat(500),
		});
		expect(saved).toEqual(
			expect.objectContaining({
				name: "Renamed",
				description: "x".repeat(500),
				brief: "x".repeat(20_000),
			}),
		);

		await updateProject("owner", id, { name: "Renamed again" });
		expect(await getProject("owner", id)).toEqual(
			expect.objectContaining({
				name: "Renamed again",
				brief: "x".repeat(20_000),
			}),
		);
	});

	it("returns the current Project when the update changes nothing", async () => {
		const id = await createProject("owner", { name: "Paper" });
		await updateProject("owner", id, { brief: "Kept." });
		expect(await updateProject("owner", id, {})).toEqual(
			expect.objectContaining({
				id,
				name: "Paper",
				brief: "Kept.",
				state: "active",
			}),
		);
	});

	it("archives a Project for its Owner, and unarchives it back to active", async () => {
		await addUser("ada", "ada@x.io");
		const id = await createProject("owner", { name: "Paper" });
		await addCollaborator("owner", id, "ada@x.io", "editor");

		await archiveProject("owner", id);
		expect(await getProject("owner", id)).toEqual(
			expect.objectContaining({ state: "archived" }),
		);
		// archived Projects stay in the list, for the sidebar's Archived section
		expect(await listProjects("owner")).toEqual([
			expect.objectContaining({ id, state: "archived" }),
		]);

		await expect(archiveProject("ada", id)).rejects.toMatchObject({
			code: "forbidden",
		});
		await expect(archiveProject("eve", id)).rejects.toMatchObject({
			code: "not_found",
		});

		await unarchiveProject("owner", id);
		expect(await getProject("owner", id)).toEqual(
			expect.objectContaining({ state: "active" }),
		);
	});

	it("marks an archived Project deleting, hides it from the list, and refuses an active one", async () => {
		await addUser("ada", "ada@x.io");
		const id = await createProject("owner", { name: "Paper" });
		await addCollaborator("owner", id, "ada@x.io", "editor");

		// only an archived Project may be deleted
		await expect(markDeleting("owner", id)).rejects.toMatchObject({
			field: "project",
			code: "not_archived",
		});
		await expect(markDeleting("ada", id)).rejects.toMatchObject({
			code: "forbidden",
		});
		await expect(markDeleting("eve", id)).rejects.toMatchObject({
			code: "not_found",
		});

		await archiveProject("owner", id);
		await markDeleting("owner", id);
		// asking again is not an error, so a DELETE may re-enqueue a purge that failed
		await markDeleting("owner", id);
		// unreadable the moment deletion is asked for
		expect(await getProject("owner", id)).toBeUndefined();
		expect(await listProjects("owner")).toEqual([]);
		expect(await deletingProjects()).toEqual([id]);
		// a Project being deleted does not come back
		await expect(unarchiveProject("owner", id)).rejects.toMatchObject({
			code: "deleting",
		});
	});

	it("finds the Projects a crash left deleting and purges their rows idempotently", async () => {
		await addUser("ada", "ada@x.io");
		const gone = await createProject("owner", { name: "Gone" });
		await addCollaborator("owner", gone, "ada@x.io", "editor");
		const kept = await createProject("owner", { name: "Kept" });
		await archiveProject("owner", gone);
		await markDeleting("owner", gone);

		// the worker's startup requeue reads this
		expect(await deletingProjects()).toEqual([gone]);

		await finishPurge(gone);
		expect(await getProject("owner", gone)).toBeUndefined();
		expect(await listCollaborators(gone)).toEqual([]);
		expect(await deletingProjects()).toEqual([]);
		expect(await listProjects("owner")).toEqual([
			expect.objectContaining({ id: kept, state: "active" }),
		]);

		// a retry that finds the Project gone is not an error
		await finishPurge(gone);
	});

	it("lists every Project's metadata to an Admin, with its Owner and Collaborator count, and no content", async () => {
		await addUser("ada", "ada@x.io");
		await addUser("bob", "bob@x.io");
		const id = await createProject("ada", { name: "Paper" });
		await updateProject("ada", id, {
			description: "a private description",
			brief: "a private Brief",
		});
		await addCollaborator("ada", id, "bob@x.io", "viewer");
		const other = await createProject("cara", { name: "Other" });

		const rows = await listProjectsForAdmin();
		const paper = rows.find((row) => row.id === id);
		expect(paper).toEqual({
			id,
			name: "Paper",
			owner: { id: "ada", name: "ada", email: "ada@x.io" },
			collaborators: 2,
			state: "active",
			createdAt: expect.any(Date),
			updatedAt: expect.any(Date),
		});
		// metadata only: no Brief, description or other content columns
		expect(Object.keys(paper ?? {}).sort()).toEqual([
			"collaborators",
			"createdAt",
			"id",
			"name",
			"owner",
			"state",
			"updatedAt",
		]);
		// every Project, not only one the Admin takes part in
		expect(rows.map((row) => row.id)).toEqual(
			expect.arrayContaining([id, other]),
		);
	});

	it("shows archived and deleting Projects to an Admin, so their state can be seen", async () => {
		const archived = await createProject("ada", { name: "Archived" });
		await archiveProject("ada", archived);
		const deleting = await createProject("ada", { name: "Deleting" });
		await archiveProject("ada", deleting);
		await markDeleting("ada", deleting);

		const states = Object.fromEntries(
			(await listProjectsForAdmin()).map((row) => [row.id, row.state]),
		);
		expect(states).toMatchObject({
			[archived]: "archived",
			[deleting]: "deleting",
		});
	});

	it("lets an Admin transfer ownership to any existing User, adding them when absent, with one Owner left", async () => {
		await addUser("ada", "ada@x.io");
		await addUser("bob", "bob@x.io");
		await addUser("cara", "cara@x.io");
		const id = await createProject("ada", { name: "Paper" });

		// the recovery path: the target need not be a Collaborator yet
		await transferOwnerAsAdmin(id, "bob");
		expect(await projectRole("ada", id)).toBe("editor");
		expect(await projectRole("bob", id)).toBe("owner");
		expect(
			(await listCollaborators(id)).filter((c) => c.role === "owner"),
		).toEqual([expect.objectContaining({ userId: "bob" })]);

		// an existing Collaborator receives it too, still leaving exactly one Owner
		await addCollaborator("bob", id, "cara@x.io", "viewer");
		await transferOwnerAsAdmin(id, "cara");
		expect(await projectRole("bob", id)).toBe("editor");
		expect(await projectRole("cara", id)).toBe("owner");
		expect(
			(await listCollaborators(id)).filter((c) => c.role === "owner"),
		).toHaveLength(1);

		// an unknown Project or User is missing, not a changed role
		await expect(
			transferOwnerAsAdmin("00000000-0000-0000-0000-000000000000", "bob"),
		).rejects.toMatchObject({ field: "project", code: "not_found" });
		await expect(transferOwnerAsAdmin(id, "nobody")).rejects.toMatchObject({
			field: "userId",
			code: "not_found",
		});
	});

	it("lets an Admin archive any Project, refusing one whose purge has begun", async () => {
		const id = await createProject("ada", { name: "Paper" });
		await archiveProjectAsAdmin(id);
		expect(
			(await listProjectsForAdmin()).find((row) => row.id === id)?.state,
		).toBe("archived");
		// archiving an archived Project changes nothing
		await archiveProjectAsAdmin(id);

		const gone = await createProject("ada", { name: "Gone" });
		await archiveProject("ada", gone);
		await markDeleting("ada", gone);
		await expect(archiveProjectAsAdmin(gone)).rejects.toMatchObject({
			field: "project",
			code: "deleting",
		});
		await expect(
			archiveProjectAsAdmin("00000000-0000-0000-0000-000000000000"),
		).rejects.toMatchObject({ field: "project", code: "not_found" });
	});
});
