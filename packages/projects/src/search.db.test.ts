import { beforeEach, describe, expect, it } from "vitest";

// Needs a migrated, throwaway Postgres: TEST_DATABASE_URL is wiped before every test
const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;
const { db } = await import("@orqestra/db");
const schema = await import("@orqestra/db/schema");
const { eq, sql } = await import("drizzle-orm");
const {
	addUserMember,
	archiveProject,
	createIssue,
	createProject,
	markDeleting,
	searchWorkspace,
} = await import("./index.ts");

/** A User who has signed in at least once, as the email lookup reads them. */
const addUser = (id: string, email: string) =>
	db
		.insert(schema.user)
		.values({ id, name: id, email, lastActiveAt: new Date() });

describe.skipIf(!url)("Workspace search (Postgres)", () => {
	beforeEach(async () => {
		await db.execute(sql`truncate project, limits, agent, "user" cascade`);
	});

	it("finds Projects the caller belongs to by case-insensitive name substring", async () => {
		await addUser("ada", "ada@x.io");
		const paper = await createProject("owner", { name: "Paper Lab" });
		await addUserMember("owner", paper, {
			email: "ada@x.io",
			role: "editor",
		});
		const other = await createProject("other", { name: "Paper Other" });

		const result = await searchWorkspace("ada", "pApEr");

		expect(result.projects).toEqual([{ id: paper, name: "Paper Lab" }]);
		expect(result.projects.some((project) => project.id === other)).toBe(false);
	});

	it("lists an archived Project but never one being deleted", async () => {
		const kept = await createProject("owner", { name: "Paper Kept" });
		await archiveProject("owner", kept);
		const dropped = await createProject("owner", { name: "Paper Dropped" });
		await archiveProject("owner", dropped);
		await markDeleting("owner", dropped);

		expect(
			(await searchWorkspace("owner", "paper")).projects.map((p) => p.id),
		).toEqual([kept]);
	});

	it("finds Issues by case-insensitive title substring with their Project", async () => {
		const projectId = await createProject("owner", { name: "Paper Lab" });
		const issue = await createIssue("user", "owner", projectId, {
			title: "Fix Strange Bug",
		});

		const result = await searchWorkspace("owner", "strange");

		expect(result.issues).toEqual([
			{
				id: issue.id,
				projectId,
				projectName: "Paper Lab",
				number: issue.number,
				title: "Fix Strange Bug",
			},
		]);
	});

	it("finds an Issue by exact #N or bare number", async () => {
		const projectId = await createProject("owner", { name: "Paper Lab" });
		await createIssue("user", "owner", projectId, { title: "First task" });
		const second = await createIssue("user", "owner", projectId, {
			title: "Second task",
		});
		await createIssue("user", "owner", projectId, { title: "Third task" });

		expect(
			(await searchWorkspace("owner", "#2")).issues.map((row) => row.id),
		).toEqual([second.id]);
		expect(
			(await searchWorkspace("owner", "2")).issues.map((row) => row.id),
		).toEqual([second.id]);
	});

	it("limits Issues to the caller's Projects, excludes deleting Projects and orders newest first", async () => {
		await addUser("ada", "ada@x.io");
		const shared = await createProject("owner", { name: "Shared" });
		await addUserMember("owner", shared, {
			email: "ada@x.io",
			role: "editor",
		});
		const gone = await createProject("owner", { name: "Gone" });
		await addUserMember("owner", gone, {
			email: "ada@x.io",
			role: "editor",
		});
		const hidden = await createProject("other", { name: "Hidden" });

		const old = await createIssue("user", "owner", shared, {
			title: "Alpha old",
		});
		const fresh = await createIssue("user", "owner", shared, {
			title: "Alpha fresh",
		});
		await createIssue("user", "other", hidden, { title: "Alpha hidden" });
		const removed = await createIssue("user", "owner", gone, {
			title: "Alpha removed",
		});
		await archiveProject("owner", gone);
		await markDeleting("owner", gone);
		await db
			.update(schema.issue)
			.set({ updatedAt: new Date("2026-01-01T00:00:00Z") })
			.where(eq(schema.issue.id, old.id));
		await db
			.update(schema.issue)
			.set({ updatedAt: new Date("2026-01-02T00:00:00Z") })
			.where(eq(schema.issue.id, fresh.id));
		await db
			.update(schema.issue)
			.set({ updatedAt: new Date("2026-01-03T00:00:00Z") })
			.where(eq(schema.issue.id, removed.id));

		const result = await searchWorkspace("ada", "alpha");

		expect(result.issues.map((row) => row.id)).toEqual([fresh.id, old.id]);
	});

	it("treats LIKE wildcards in the query as literal text", async () => {
		const projectId = await createProject("owner", { name: "50% off" });
		await createProject("owner", { name: "50X off" });
		const snake = await createIssue("user", "owner", projectId, {
			title: "snake_case",
		});
		await createIssue("user", "owner", projectId, { title: "snakeXcase" });

		expect(
			(await searchWorkspace("owner", "50%")).projects.map((p) => p.name),
		).toEqual(["50% off"]);
		expect(
			(await searchWorkspace("owner", "_")).issues.map((row) => row.id),
		).toEqual([snake.id]);
		expect((await searchWorkspace("owner", "%")).issues).toEqual([]);
	});

	it("caps each group at 10 results", async () => {
		const projectId = await createProject("owner", { name: "Cap project" });
		for (let i = 1; i <= 11; i++)
			await createProject("owner", { name: `Cap other ${i}` });
		for (let i = 1; i <= 12; i++)
			await createIssue("user", "owner", projectId, {
				title: `Cap issue ${i}`,
			});

		const result = await searchWorkspace("owner", "cap");

		expect(result.projects).toHaveLength(10);
		expect(result.issues).toHaveLength(10);
	});

	it("falls back to title matching when a numeric query exceeds the Issue number range", async () => {
		const projectId = await createProject("owner", { name: "Paper Lab" });
		const issue = await createIssue("user", "owner", projectId, {
			title: "Ticket #13800138000 follow-up",
		});

		expect(
			(await searchWorkspace("owner", "13800138000")).issues.map(
				(row) => row.id,
			),
		).toEqual([issue.id]);
		expect(
			(await searchWorkspace("owner", "#13800138000")).issues.map(
				(row) => row.id,
			),
		).toEqual([issue.id]);
	});

	it("returns empty groups for blank or unmatched queries", async () => {
		const projectId = await createProject("owner", { name: "Paper Lab" });
		await createIssue("user", "owner", projectId, { title: "Fix bug" });

		expect(await searchWorkspace("owner", "   ")).toEqual({
			projects: [],
			issues: [],
		});
		expect(await searchWorkspace("owner", "nothing")).toEqual({
			projects: [],
			issues: [],
		});
	});
});
