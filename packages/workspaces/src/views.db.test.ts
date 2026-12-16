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
	createWorkspace,
	createWorkspaceView,
	createStatus,
	deleteWorkspaceView,
	updateWorkspaceView,
	listWorkspaceViews,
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

describe.skipIf(!url)("Workspace Views (Postgres)", () => {
	beforeEach(async () => {
		await db.execute(sql`truncate workspace, limits, agent, "user" cascade`);
	});

	it("creates a shared view and lists it for every Member", async () => {
		await addUser("viewer", "viewer@x.io");
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addUserMember("owner", workspaceId, {
			email: "viewer@x.io",
			role: "viewer",
		});

		const created = await createWorkspaceView("owner", workspaceId, {
			name: "Crash list",
			scope: "shared",
			config: fullConfig,
		});
		expect(created).toEqual(
			expect.objectContaining({
				workspaceId,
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
		expect(await listWorkspaceViews("owner", workspaceId)).toEqual([created]);
		expect(await listWorkspaceViews("viewer", workspaceId)).toEqual([created]);
	});

	it("keeps personal views owner-only and lets a Viewer save one but not a shared view", async () => {
		await addUser("viewer", "viewer@x.io");
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addUserMember("owner", workspaceId, {
			email: "viewer@x.io",
			role: "viewer",
		});

		const shared = await createWorkspaceView("owner", workspaceId, {
			name: "Shared",
			scope: "shared",
			config: fullConfig,
		});
		const ownerPersonal = await createWorkspaceView("owner", workspaceId, {
			name: "Mine",
			scope: "personal",
			config: fullConfig,
		});
		expect(ownerPersonal.ownerUserId).toBe("owner");
		const viewerPersonal = await createWorkspaceView("viewer", workspaceId, {
			name: "Viewer mine",
			scope: "personal",
			config: fullConfig,
		});
		expect(viewerPersonal.ownerUserId).toBe("viewer");

		expect(await listWorkspaceViews("owner", workspaceId)).toEqual([
			shared,
			ownerPersonal,
		]);
		expect(await listWorkspaceViews("viewer", workspaceId)).toEqual([
			shared,
			viewerPersonal,
		]);
		await expect(
			createWorkspaceView("viewer", workspaceId, {
				name: "Viewer shared",
				scope: "shared",
				config: fullConfig,
			}),
		).rejects.toMatchObject({ field: "workspace", code: "forbidden" });
		await expect(listWorkspaceViews("eve", workspaceId)).rejects.toMatchObject({
			field: "workspace",
			code: "not_found",
		});
		await expect(
			createWorkspaceView("eve", workspaceId, {
				name: "Eve",
				scope: "personal",
				config: fullConfig,
			}),
		).rejects.toMatchObject({ field: "workspace", code: "not_found" });
	});

	it("validates names, scopes, config values and Type/Status references within the Workspace", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		const otherId = await createWorkspace("owner", { name: "Other" });
		const type = await createIssueType("user", "owner", workspaceId, {
			name: "Incident",
		});
		const status = await createStatus("user", "owner", workspaceId, {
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

		const accepted = await createWorkspaceView("owner", workspaceId, {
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

		const defaults = await createWorkspaceView("owner", workspaceId, {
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
				createWorkspaceView("owner", workspaceId, {
					name: "Nope",
					scope: "shared",
					config,
				}),
				label,
			).rejects.toMatchObject({ field: "config", code: "invalid_config" });
		}
		for (const [label, config] of [
			["other Workspace Type", { ...fullConfig, typeId: otherType.id }],
			["other Workspace Status", { ...fullConfig, statusId: otherStatus.id }],
			["unknown Type", { ...fullConfig, typeId: crypto.randomUUID() }],
			["unknown Status", { ...fullConfig, statusId: crypto.randomUUID() }],
		] as const) {
			await expect(
				createWorkspaceView("owner", workspaceId, {
					name: "Nope",
					scope: "shared",
					config,
				}),
				label,
			).rejects.toMatchObject({ field: "config", code: "invalid_reference" });
		}

		await expect(
			createWorkspaceView("owner", workspaceId, {
				name: "   ",
				scope: "shared",
				config: fullConfig,
			}),
		).rejects.toMatchObject({ field: "name", code: "required" });
		await expect(
			createWorkspaceView("owner", workspaceId, {
				name: "x".repeat(61),
				scope: "shared",
				config: fullConfig,
			}),
		).rejects.toMatchObject({ field: "name", code: "too_long" });
		const longest = await createWorkspaceView("owner", workspaceId, {
			name: "x".repeat(60),
			scope: "shared",
			config: fullConfig,
		});
		expect(longest.name).toHaveLength(60);
		await expect(
			createWorkspaceView("owner", workspaceId, {
				name: "Nope",
				scope: "everyone" as never,
				config: fullConfig,
			}),
		).rejects.toMatchObject({ field: "scope", code: "invalid_scope" });
	});

	it("keeps one default per scope and owner, leaving other Users' defaults alone", async () => {
		await addUser("viewer", "viewer@x.io");
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addUserMember("owner", workspaceId, {
			email: "viewer@x.io",
			role: "viewer",
		});

		const first = await createWorkspaceView("owner", workspaceId, {
			name: "First shared",
			scope: "shared",
			config: fullConfig,
		});
		const second = await createWorkspaceView("owner", workspaceId, {
			name: "Second shared",
			scope: "shared",
			config: fullConfig,
		});
		const markedFirst = await updateWorkspaceView(
			"owner",
			workspaceId,
			first.id,
			{
				isDefault: true,
			},
		);
		expect(markedFirst.isDefault).toBe(true);
		const markedSecond = await updateWorkspaceView(
			"owner",
			workspaceId,
			second.id,
			{
				isDefault: true,
			},
		);
		expect(markedSecond.isDefault).toBe(true);
		expect(
			(await listWorkspaceViews("owner", workspaceId))
				.filter((view) => view.scope === "shared")
				.map((view) => [view.name, view.isDefault]),
		).toEqual([
			["First shared", false],
			["Second shared", true],
		]);

		const ownerOne = await createWorkspaceView("owner", workspaceId, {
			name: "Owner one",
			scope: "personal",
			config: fullConfig,
		});
		const ownerTwo = await createWorkspaceView("owner", workspaceId, {
			name: "Owner two",
			scope: "personal",
			config: fullConfig,
		});
		await updateWorkspaceView("owner", workspaceId, ownerOne.id, {
			isDefault: true,
		});
		await updateWorkspaceView("owner", workspaceId, ownerTwo.id, {
			isDefault: true,
		});
		const viewerOne = await createWorkspaceView("viewer", workspaceId, {
			name: "Viewer one",
			scope: "personal",
			config: fullConfig,
		});
		await updateWorkspaceView("viewer", workspaceId, viewerOne.id, {
			isDefault: true,
		});
		expect(
			(await listWorkspaceViews("owner", workspaceId))
				.filter((view) => view.scope === "personal")
				.map((view) => [view.name, view.isDefault]),
		).toEqual([
			["Owner one", false],
			["Owner two", true],
		]);
		expect(
			(await listWorkspaceViews("viewer", workspaceId))
				.filter((view) => view.scope === "personal")
				.map((view) => [view.name, view.isDefault]),
		).toEqual([["Viewer one", true]]);

		const third = await createWorkspaceView("owner", workspaceId, {
			name: "Third shared",
			scope: "shared",
			config: fullConfig,
			isDefault: true,
		});
		expect(third.isDefault).toBe(true);
		expect(
			(await listWorkspaceViews("owner", workspaceId))
				.filter((view) => view.scope === "shared" && view.isDefault)
				.map((view) => view.name),
		).toEqual(["Third shared"]);
	});

	it("updates and deletes views under their permissions, reorders them and refuses archived Workspaces", async () => {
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

		const first = await createWorkspaceView("owner", workspaceId, {
			name: "First",
			scope: "shared",
			config: fullConfig,
		});
		const second = await createWorkspaceView("owner", workspaceId, {
			name: "Second",
			scope: "shared",
			config: fullConfig,
		});
		const saved = await updateWorkspaceView("editor", workspaceId, second.id, {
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
		await updateWorkspaceView("owner", workspaceId, first.id, { position: 1 });
		expect(
			(await listWorkspaceViews("viewer", workspaceId)).map(
				(view) => view.name,
			),
		).toEqual(["Renamed", "First"]);

		await expect(
			updateWorkspaceView("viewer", workspaceId, first.id, { name: "Nope" }),
		).rejects.toMatchObject({ field: "workspace", code: "forbidden" });
		await expect(
			deleteWorkspaceView("viewer", workspaceId, first.id),
		).rejects.toMatchObject({ field: "workspace", code: "forbidden" });
		await expect(
			updateWorkspaceView("eve", workspaceId, first.id, { name: "Nope" }),
		).rejects.toMatchObject({ field: "workspace", code: "not_found" });

		const personal = await createWorkspaceView("owner", workspaceId, {
			name: "Owner personal",
			scope: "personal",
			config: fullConfig,
		});
		await expect(
			updateWorkspaceView("editor", workspaceId, personal.id, {
				name: "Taken",
			}),
		).rejects.toMatchObject({ field: "viewId", code: "not_found" });
		await expect(
			deleteWorkspaceView("editor", workspaceId, personal.id),
		).rejects.toMatchObject({ field: "viewId", code: "not_found" });
		const viewerPersonal = await createWorkspaceView("viewer", workspaceId, {
			name: "Viewer personal",
			scope: "personal",
			config: fullConfig,
		});
		expect(
			(
				await updateWorkspaceView("viewer", workspaceId, viewerPersonal.id, {
					name: "Viewer renamed",
				})
			).name,
		).toBe("Viewer renamed");
		await deleteWorkspaceView("viewer", workspaceId, viewerPersonal.id);
		expect(
			(await listWorkspaceViews("viewer", workspaceId)).map(
				(view) => view.name,
			),
		).toEqual(["Renamed", "First"]);

		await expect(
			updateWorkspaceView("owner", workspaceId, first.id, {
				config: { ...fullConfig, typeId: crypto.randomUUID() },
			}),
		).rejects.toMatchObject({ field: "config", code: "invalid_reference" });
		await expect(
			updateWorkspaceView("owner", workspaceId, first.id, { position: -1 }),
		).rejects.toMatchObject({ field: "position", code: "invalid_position" });

		await deleteWorkspaceView("owner", workspaceId, second.id);
		expect(
			(await listWorkspaceViews("owner", workspaceId)).map((view) => view.name),
		).toEqual(["First", "Owner personal"]);

		await db.execute(
			sql`update workspace set state = 'archived' where id = ${workspaceId}`,
		);
		expect(
			(await listWorkspaceViews("viewer", workspaceId)).map(
				(view) => view.name,
			),
		).toEqual(["First"]);
		await expect(
			updateWorkspaceView("owner", workspaceId, first.id, { name: "Too late" }),
		).rejects.toMatchObject({ field: "workspace", code: "archived" });
		await expect(
			deleteWorkspaceView("owner", workspaceId, first.id),
		).rejects.toMatchObject({ field: "workspace", code: "archived" });
		await expect(
			createWorkspaceView("owner", workspaceId, {
				name: "Too late",
				scope: "shared",
				config: fullConfig,
			}),
		).rejects.toMatchObject({ field: "workspace", code: "archived" });
		await expect(
			createWorkspaceView("viewer", workspaceId, {
				name: "Too late",
				scope: "personal",
				config: fullConfig,
			}),
		).rejects.toMatchObject({ field: "workspace", code: "archived" });
	});

	it("enforces table CHECKs, one default per list, and cascades with the Workspace", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		const insert = (
			values: Partial<typeof schema.workspaceView.$inferInsert>,
		) =>
			db.insert(schema.workspaceView).values({
				workspaceId,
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

		await db.execute(sql`delete from workspace where id = ${workspaceId}`);
		expect(await db.select().from(schema.workspaceView)).toEqual([]);
	});
});
