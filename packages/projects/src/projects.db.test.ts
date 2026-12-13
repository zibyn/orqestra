import { beforeEach, describe, expect, it } from "vitest";

// Needs a migrated, throwaway Postgres: TEST_DATABASE_URL is wiped before every test
const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;
const { db } = await import("@orqestra/db");
const schema = await import("@orqestra/db/schema");
const { sql } = await import("drizzle-orm");
const {
	addCollaborator,
	createProject,
	getProject,
	listCollaborators,
	listProjects,
	projectRole,
	ProjectError,
	removeCollaborator,
	transferOwner,
	updateCollaboratorRole,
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
		await limitTo(1);
		await createProject("u1", { name: "One" });
		// another User's own count is separate
		await createProject("u2", { name: "Theirs" });
		await expect(createProject("u1", { name: "Two" })).rejects.toMatchObject({
			name: "ProjectError",
			code: "max_projects_reached",
		});
		expect(await listProjects("u1")).toHaveLength(1);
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

	it("exposes ProjectError with the field and code the api answers", () => {
		const error = new ProjectError("Too many", "name", "max_projects_reached");
		expect([error.field, error.code]).toEqual(["name", "max_projects_reached"]);
	});
});
