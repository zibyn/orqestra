import { beforeEach, describe, expect, it } from "vitest";

// Needs a migrated, throwaway Postgres: TEST_DATABASE_URL is wiped before every test
const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;
const { db } = await import("@orqestra/db");
const schema = await import("@orqestra/db/schema");
const { sql } = await import("drizzle-orm");
const {
	addUserMember,
	createIssueType,
	createProject,
	createProjectView,
	createStatus,
	deleteProjectView,
	updateProjectView,
	listProjectViews,
} = await import("./index.ts");

/** A User who has signed in at least once, as the email lookup reads them. */
const addUser = (id: string, email: string) =>
	db.insert(schema.user).values({
		id,
		name: id,
		email,
		lastActiveAt: new Date(),
	});

const fullConfig = {
	view: "list" as const,
	group: "priority" as const,
	order: "created" as const,
	typeId: null,
	statusId: null,
	statusTypes: ["todo", "active"] as const,
	priority: "high" as const,
	person: "me" as const,
	q: "crash",
	display: ["status", "updated"] as const,
};

describe.skipIf(!url)("Project Views (Postgres)", () => {
	beforeEach(async () => {
		await db.execute(sql`truncate project, limits, agent, "user" cascade`);
	});

	it("creates a shared view and lists it for every Member", async () => {
		await addUser("viewer", "viewer@x.io");
		const projectId = await createProject("owner", { name: "Paper" });
		await addUserMember("owner", projectId, {
			email: "viewer@x.io",
			role: "viewer",
		});

		const created = await createProjectView("owner", projectId, {
			name: "Crash list",
			scope: "shared",
			config: fullConfig,
		});
		expect(created).toEqual(
			expect.objectContaining({
				projectId,
				name: "Crash list",
				scope: "shared",
				ownerUserId: null,
				config: {
					...fullConfig,
					statusTypes: ["todo", "active"],
					display: ["status", "updated"],
				},
				position: 0,
				isDefault: false,
				createdByUserId: "owner",
			}),
		);
		expect(await listProjectViews("owner", projectId)).toEqual([created]);
		expect(await listProjectViews("viewer", projectId)).toEqual([created]);
	});

	it("keeps personal views owner-only and lets a Viewer save one but not a shared view", async () => {
		await addUser("viewer", "viewer@x.io");
		const projectId = await createProject("owner", { name: "Paper" });
		await addUserMember("owner", projectId, {
			email: "viewer@x.io",
			role: "viewer",
		});

		const shared = await createProjectView("owner", projectId, {
			name: "Shared",
			scope: "shared",
			config: fullConfig,
		});
		const ownerPersonal = await createProjectView("owner", projectId, {
			name: "Mine",
			scope: "personal",
			config: fullConfig,
		});
		expect(ownerPersonal.ownerUserId).toBe("owner");
		const viewerPersonal = await createProjectView("viewer", projectId, {
			name: "Viewer mine",
			scope: "personal",
			config: fullConfig,
		});
		expect(viewerPersonal.ownerUserId).toBe("viewer");

		expect(await listProjectViews("owner", projectId)).toEqual([
			shared,
			ownerPersonal,
		]);
		expect(await listProjectViews("viewer", projectId)).toEqual([
			shared,
			viewerPersonal,
		]);
		await expect(
			createProjectView("viewer", projectId, {
				name: "Viewer shared",
				scope: "shared",
				config: fullConfig,
			}),
		).rejects.toMatchObject({ field: "project", code: "forbidden" });
		await expect(listProjectViews("eve", projectId)).rejects.toMatchObject({
			field: "project",
			code: "not_found",
		});
		await expect(
			createProjectView("eve", projectId, {
				name: "Eve",
				scope: "personal",
				config: fullConfig,
			}),
		).rejects.toMatchObject({ field: "project", code: "not_found" });
	});

	it("validates names, scopes, config values and Type/Status references within the Project", async () => {
		const projectId = await createProject("owner", { name: "Paper" });
		const otherId = await createProject("owner", { name: "Other" });
		const type = await createIssueType("user", "owner", projectId, {
			name: "Incident",
		});
		const status = await createStatus("user", "owner", projectId, {
			name: "Reviewing",
			type: "active",
		});
		const otherType = await createIssueType("user", "owner", otherId, {
			name: "Other incident",
		});
		const otherStatus = await createStatus("user", "owner", otherId, {
			name: "Other reviewing",
			type: "active",
		});

		const accepted = await createProjectView("owner", projectId, {
			name: "  Valid  ",
			scope: "shared",
			config: {
				...fullConfig,
				typeId: type.id,
				statusId: status.id,
				statusTypes: ["active", "todo"],
				display: ["updated", "status"],
			},
		});
		expect(accepted.name).toBe("Valid");
		expect(accepted.config).toEqual({
			...fullConfig,
			typeId: type.id,
			statusId: status.id,
			statusTypes: ["todo", "active"],
			display: ["status", "updated"],
		});

		const defaults = await createProjectView("owner", projectId, {
			name: "Defaults",
			scope: "personal",
			config: {},
		});
		expect(defaults.config).toEqual({
			view: "board",
			group: "status",
			order: "updated",
			typeId: null,
			statusId: null,
			priority: null,
			person: "all",
			q: "",
			display: ["status", "priority", "participants", "links", "updated"],
		});

		for (const [label, config] of [
			["unknown key", { ...fullConfig, extra: true }],
			["bad view", { ...fullConfig, view: "grid" }],
			["bad group", { ...fullConfig, group: "label" }],
			["bad order", { ...fullConfig, order: "title" }],
			["bad person", { ...fullConfig, person: "them" }],
			["bad priority", { ...fullConfig, priority: "highest" }],
			["bad statusTypes", { ...fullConfig, statusTypes: ["todo", "nope"] }],
			["bad display", { ...fullConfig, display: ["title"] }],
			["not an object", []],
		] as const) {
			await expect(
				createProjectView("owner", projectId, {
					name: "Nope",
					scope: "shared",
					config,
				}),
				label,
			).rejects.toMatchObject({ field: "config", code: "invalid_config" });
		}
		for (const [label, config] of [
			["other Project Type", { ...fullConfig, typeId: otherType.id }],
			["other Project Status", { ...fullConfig, statusId: otherStatus.id }],
			["unknown Type", { ...fullConfig, typeId: crypto.randomUUID() }],
			["unknown Status", { ...fullConfig, statusId: crypto.randomUUID() }],
		] as const) {
			await expect(
				createProjectView("owner", projectId, {
					name: "Nope",
					scope: "shared",
					config,
				}),
				label,
			).rejects.toMatchObject({ field: "config", code: "invalid_reference" });
		}

		await expect(
			createProjectView("owner", projectId, {
				name: "   ",
				scope: "shared",
				config: fullConfig,
			}),
		).rejects.toMatchObject({ field: "name", code: "required" });
		await expect(
			createProjectView("owner", projectId, {
				name: "x".repeat(61),
				scope: "shared",
				config: fullConfig,
			}),
		).rejects.toMatchObject({ field: "name", code: "too_long" });
		const longest = await createProjectView("owner", projectId, {
			name: "x".repeat(60),
			scope: "shared",
			config: fullConfig,
		});
		expect(longest.name).toHaveLength(60);
		await expect(
			createProjectView("owner", projectId, {
				name: "Nope",
				scope: "everyone" as never,
				config: fullConfig,
			}),
		).rejects.toMatchObject({ field: "scope", code: "invalid_scope" });
	});

	it("keeps one default per scope and owner, leaving other Users' defaults alone", async () => {
		await addUser("viewer", "viewer@x.io");
		const projectId = await createProject("owner", { name: "Paper" });
		await addUserMember("owner", projectId, {
			email: "viewer@x.io",
			role: "viewer",
		});

		const first = await createProjectView("owner", projectId, {
			name: "First shared",
			scope: "shared",
			config: fullConfig,
		});
		const second = await createProjectView("owner", projectId, {
			name: "Second shared",
			scope: "shared",
			config: fullConfig,
		});
		const markedFirst = await updateProjectView("owner", projectId, first.id, {
			isDefault: true,
		});
		expect(markedFirst.isDefault).toBe(true);
		const markedSecond = await updateProjectView(
			"owner",
			projectId,
			second.id,
			{
				isDefault: true,
			},
		);
		expect(markedSecond.isDefault).toBe(true);
		expect(
			(await listProjectViews("owner", projectId))
				.filter((view) => view.scope === "shared")
				.map((view) => [view.name, view.isDefault]),
		).toEqual([
			["First shared", false],
			["Second shared", true],
		]);

		const ownerOne = await createProjectView("owner", projectId, {
			name: "Owner one",
			scope: "personal",
			config: fullConfig,
		});
		const ownerTwo = await createProjectView("owner", projectId, {
			name: "Owner two",
			scope: "personal",
			config: fullConfig,
		});
		await updateProjectView("owner", projectId, ownerOne.id, {
			isDefault: true,
		});
		await updateProjectView("owner", projectId, ownerTwo.id, {
			isDefault: true,
		});
		const viewerOne = await createProjectView("viewer", projectId, {
			name: "Viewer one",
			scope: "personal",
			config: fullConfig,
		});
		await updateProjectView("viewer", projectId, viewerOne.id, {
			isDefault: true,
		});
		expect(
			(await listProjectViews("owner", projectId))
				.filter((view) => view.scope === "personal")
				.map((view) => [view.name, view.isDefault]),
		).toEqual([
			["Owner one", false],
			["Owner two", true],
		]);
		expect(
			(await listProjectViews("viewer", projectId))
				.filter((view) => view.scope === "personal")
				.map((view) => [view.name, view.isDefault]),
		).toEqual([["Viewer one", true]]);

		const third = await createProjectView("owner", projectId, {
			name: "Third shared",
			scope: "shared",
			config: fullConfig,
			isDefault: true,
		});
		expect(third.isDefault).toBe(true);
		expect(
			(await listProjectViews("owner", projectId))
				.filter((view) => view.scope === "shared" && view.isDefault)
				.map((view) => view.name),
		).toEqual(["Third shared"]);
	});

	it("updates and deletes views under their permissions, reorders them and refuses archived Projects", async () => {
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

		const first = await createProjectView("owner", projectId, {
			name: "First",
			scope: "shared",
			config: fullConfig,
		});
		const second = await createProjectView("owner", projectId, {
			name: "Second",
			scope: "shared",
			config: fullConfig,
		});
		const saved = await updateProjectView("editor", projectId, second.id, {
			name: "Renamed",
			config: { ...fullConfig, view: "board" },
			position: 0,
		});
		expect(saved).toEqual(
			expect.objectContaining({
				name: "Renamed",
				position: 0,
				config: expect.objectContaining({ view: "board" }),
			}),
		);
		await updateProjectView("owner", projectId, first.id, { position: 1 });
		expect(
			(await listProjectViews("viewer", projectId)).map((view) => view.name),
		).toEqual(["Renamed", "First"]);

		await expect(
			updateProjectView("viewer", projectId, first.id, { name: "Nope" }),
		).rejects.toMatchObject({ field: "project", code: "forbidden" });
		await expect(
			deleteProjectView("viewer", projectId, first.id),
		).rejects.toMatchObject({ field: "project", code: "forbidden" });
		await expect(
			updateProjectView("eve", projectId, first.id, { name: "Nope" }),
		).rejects.toMatchObject({ field: "project", code: "not_found" });

		const personal = await createProjectView("owner", projectId, {
			name: "Owner personal",
			scope: "personal",
			config: fullConfig,
		});
		await expect(
			updateProjectView("editor", projectId, personal.id, { name: "Taken" }),
		).rejects.toMatchObject({ field: "viewId", code: "not_found" });
		await expect(
			deleteProjectView("editor", projectId, personal.id),
		).rejects.toMatchObject({ field: "viewId", code: "not_found" });
		const viewerPersonal = await createProjectView("viewer", projectId, {
			name: "Viewer personal",
			scope: "personal",
			config: fullConfig,
		});
		expect(
			(
				await updateProjectView("viewer", projectId, viewerPersonal.id, {
					name: "Viewer renamed",
				})
			).name,
		).toBe("Viewer renamed");
		await deleteProjectView("viewer", projectId, viewerPersonal.id);
		expect(
			(await listProjectViews("viewer", projectId)).map((view) => view.name),
		).toEqual(["Renamed", "First"]);

		await expect(
			updateProjectView("owner", projectId, first.id, {
				config: { ...fullConfig, typeId: crypto.randomUUID() },
			}),
		).rejects.toMatchObject({ field: "config", code: "invalid_reference" });
		await expect(
			updateProjectView("owner", projectId, first.id, { position: -1 }),
		).rejects.toMatchObject({ field: "position", code: "invalid_position" });

		await deleteProjectView("owner", projectId, second.id);
		expect(
			(await listProjectViews("owner", projectId)).map((view) => view.name),
		).toEqual(["First", "Owner personal"]);

		await db.execute(
			sql`update project set state = 'archived' where id = ${projectId}`,
		);
		expect(
			(await listProjectViews("viewer", projectId)).map((view) => view.name),
		).toEqual(["First"]);
		await expect(
			updateProjectView("owner", projectId, first.id, { name: "Too late" }),
		).rejects.toMatchObject({ field: "project", code: "archived" });
		await expect(
			deleteProjectView("owner", projectId, first.id),
		).rejects.toMatchObject({ field: "project", code: "archived" });
		await expect(
			createProjectView("owner", projectId, {
				name: "Too late",
				scope: "shared",
				config: fullConfig,
			}),
		).rejects.toMatchObject({ field: "project", code: "archived" });
		await expect(
			createProjectView("viewer", projectId, {
				name: "Too late",
				scope: "personal",
				config: fullConfig,
			}),
		).rejects.toMatchObject({ field: "project", code: "archived" });
	});

	it("enforces table CHECKs, one default per list, and cascades with the Project", async () => {
		const projectId = await createProject("owner", { name: "Paper" });
		const insert = (values: Partial<typeof schema.projectView.$inferInsert>) =>
			db.insert(schema.projectView).values({
				projectId,
				name: "View",
				scope: "shared",
				config: fullConfig,
				createdByUserId: "owner",
				...values,
			});

		await expect(
			insert({ scope: "personal", ownerUserId: null }),
		).rejects.toThrow();
		await expect(
			insert({ scope: "shared", ownerUserId: "owner" }),
		).rejects.toThrow();
		await expect(insert({ scope: "team" as never })).rejects.toThrow();
		await expect(insert({ name: "" })).rejects.toThrow();
		await expect(insert({ name: "x".repeat(61) })).rejects.toThrow();
		await expect(
			insert({ config: [] as unknown as Record<string, unknown> }),
		).rejects.toThrow();

		await insert({ name: "Default one", isDefault: true });
		await expect(
			insert({ name: "Default two", isDefault: true }),
		).rejects.toThrow();
		await insert({
			name: "Personal one",
			scope: "personal",
			ownerUserId: "owner",
			isDefault: true,
		});
		await expect(
			insert({
				name: "Personal two",
				scope: "personal",
				ownerUserId: "owner",
				isDefault: true,
			}),
		).rejects.toThrow();
		await insert({
			name: "Personal other",
			scope: "personal",
			ownerUserId: "someone",
			isDefault: true,
		});

		await db.execute(sql`delete from project where id = ${projectId}`);
		expect(await db.select().from(schema.projectView)).toEqual([]);
	});
});
