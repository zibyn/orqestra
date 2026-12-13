import { beforeEach, describe, expect, it } from "vitest";

// Needs a migrated, throwaway Postgres: TEST_DATABASE_URL is wiped before every test
const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;
const { db } = await import("@orqestra/db");
const { sql } = await import("drizzle-orm");
const { createProject, getProject, listProjects, projectRole, ProjectError } =
	await import("./index.ts");

const limitTo = (maxProjectsPerUser: number) =>
	db.execute(
		sql`insert into limits (id, max_scheduled_tasks_per_user, min_firing_interval, timer_rings_per_user_message,
			unattended_max_steps, unattended_max_duration, max_subagent_depth, spending_limit, reset_time_zone,
			max_projects_per_user, max_collaborators_per_project)
			values (1, 10, 3600, 10, 50, 1800, 2, '{"mode":"unlimited"}', 'UTC', ${maxProjectsPerUser}, 20)`,
	);

describe.skipIf(!url)("Projects (Postgres)", () => {
	beforeEach(async () => {
		await db.execute(sql`truncate project, limits cascade`);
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

	it("exposes ProjectError with the field and code the api answers", () => {
		const error = new ProjectError("Too many", "name", "max_projects_reached");
		expect([error.field, error.code]).toEqual(["name", "max_projects_reached"]);
	});
});
