import { beforeEach, describe, expect, it } from "vitest";

// Needs a migrated, throwaway Postgres: TEST_DATABASE_URL is wiped before every test
const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;
const { db } = await import("@orqestra/db");
const schema = await import("@orqestra/db/schema");
const { sql } = await import("drizzle-orm");
const { addUserMember, createWorkspace, listStatuses } = await import(
	"./index.ts"
);
const { createIssueType, deleteIssueType, listIssueTypes, updateIssueType } =
	await import("./issue-types.ts");

describe.skipIf(!url)("Workspace Issue Types (Postgres)", () => {
	beforeEach(async () => {
		await db.execute(sql`truncate workspace, limits, agent, "user" cascade`);
	});

	it("seeds Task, Bug and Feature, with Task as the one default", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });

		expect(await listIssueTypes("user", "owner", workspaceId)).toEqual([
			expect.objectContaining({
				name: "Task",
				position: 0,
				isDefault: true,
			}),
			expect.objectContaining({
				name: "Bug",
				position: 1,
				isDefault: false,
			}),
			expect.objectContaining({
				name: "Feature",
				position: 2,
				isDefault: false,
			}),
		]);
	});

	it("adds a Type at the end, trimmed and unique per Workspace", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		const other = await createWorkspace("owner", { name: "Other" });

		const created = await createIssueType("user", "owner", workspaceId, {
			name: "  Spike ",
			icon: "flask",
			color: "#123456",
		});
		expect(created).toEqual(
			expect.objectContaining({
				workspaceId,
				name: "Spike",
				icon: "flask",
				color: "#123456",
				position: 3,
				isDefault: false,
			}),
		);
		await expect(
			createIssueType("user", "owner", workspaceId, { name: " Spike " }),
		).rejects.toMatchObject({ field: "name", code: "name_taken" });
		await expect(
			createIssueType("user", "owner", other, { name: "Spike" }),
		).resolves.toMatchObject({ name: "Spike" });
	});

	it("requires a trimmed name of 1 to 50 characters", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });

		await expect(
			createIssueType("user", "owner", workspaceId, { name: "   " }),
		).rejects.toMatchObject({ field: "name", code: "required" });
		await expect(
			createIssueType("user", "owner", workspaceId, {
				name: "x".repeat(51),
			}),
		).rejects.toMatchObject({ field: "name", code: "too_long" });
	});

	it("keeps exactly one default, moving it on request", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		const [, bug] = await listIssueTypes("user", "owner", workspaceId);

		await updateIssueType("user", "owner", workspaceId, bug.id, {
			isDefault: true,
			position: 5,
		});

		const types = await listIssueTypes("user", "owner", workspaceId);
		expect(
			types.filter((type) => type.isDefault).map((type) => type.name),
		).toEqual(["Bug"]);
		expect(types.find((type) => type.name === "Bug")).toEqual(
			expect.objectContaining({ position: 5 }),
		);
	});

	it("refuses to leave the Workspace without a default", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		const [task] = await listIssueTypes("user", "owner", workspaceId);

		await expect(
			updateIssueType("user", "owner", workspaceId, task.id, {
				isDefault: false,
			}),
		).rejects.toMatchObject({ field: "isDefault", code: "invalid_issue_type" });
	});

	it("deletes an unused Type, but not the default or one an Issue uses", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		const [task, bug, feature] = await listIssueTypes(
			"user",
			"owner",
			workspaceId,
		);

		await expect(
			deleteIssueType("user", "owner", workspaceId, task.id),
		).rejects.toMatchObject({ field: "typeId", code: "invalid_issue_type" });

		const [, todo] = await listStatuses("user", "owner", workspaceId);
		await db.insert(schema.issue).values({
			workspaceId,
			number: 1,
			typeId: bug.id,
			title: "Uses Bug",
			statusId: todo.id,
			createdByKind: "user",
			createdById: "owner",
		});
		await expect(
			deleteIssueType("user", "owner", workspaceId, bug.id),
		).rejects.toMatchObject({ field: "typeId", code: "issue_type_in_use" });

		await deleteIssueType("user", "owner", workspaceId, feature.id);
		expect(
			(await listIssueTypes("user", "owner", workspaceId)).map((t) => t.name),
		).toEqual(["Task", "Bug"]);
	});

	it("keeps at least one Type, even a default", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		const [task, bug, feature] = await listIssueTypes(
			"user",
			"owner",
			workspaceId,
		);
		await updateIssueType("user", "owner", workspaceId, bug.id, {
			isDefault: true,
		});
		await deleteIssueType("user", "owner", workspaceId, task.id);
		await deleteIssueType("user", "owner", workspaceId, feature.id);

		await expect(
			deleteIssueType("user", "owner", workspaceId, bug.id),
		).rejects.toMatchObject({ field: "typeId", code: "last_issue_type" });
	});

	it("refuses writes by a Viewer or non-Member, and lists for a Member only", async () => {
		await db.insert(schema.user).values({
			id: "viewer",
			name: "viewer",
			email: "viewer@x.io",
			lastActiveAt: new Date(),
		});
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addUserMember("owner", workspaceId, {
			email: "viewer@x.io",
			role: "viewer",
		});

		await expect(
			listIssueTypes("user", "eve", workspaceId),
		).rejects.toMatchObject({ field: "workspace", code: "not_found" });
		await expect(
			createIssueType("user", "eve", workspaceId, { name: "Spike" }),
		).rejects.toMatchObject({ field: "workspace", code: "not_found" });
		await expect(
			createIssueType("user", "viewer", workspaceId, { name: "Spike" }),
		).rejects.toMatchObject({ field: "workspace", code: "forbidden" });
		await expect(
			listIssueTypes("user", "viewer", workspaceId),
		).resolves.toHaveLength(3);
	});
});
