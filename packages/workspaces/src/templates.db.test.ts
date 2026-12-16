import { beforeEach, describe, expect, it } from "vitest";

// Needs a migrated, throwaway Postgres: TEST_DATABASE_URL is wiped before every test
const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;
const { db } = await import("@orqestra/db");
const schema = await import("@orqestra/db/schema");
const { sql } = await import("drizzle-orm");
const {
	addUserMember,
	attachField,
	createField,
	createIssue,
	createIssueTemplate,
	createIssueType,
	createWorkspace,
	createStatus,
	deleteField,
	deleteIssueTemplate,
	deleteIssueType,
	deleteStatus,
	getIssue,
	listIssueTemplates,
	updateIssueTemplate,
} = await import("./index.ts");

/** A User who has signed in at least once, as the email lookup reads them. */
const addUser = (id: string, email: string) =>
	db.insert(schema.user).values({
		id,
		name: id,
		email,
		lastActiveAt: new Date(),
	});

describe.skipIf(!url)("Issue Templates (Postgres)", () => {
	beforeEach(async () => {
		await db.execute(sql`truncate workspace, limits, agent, "user" cascade`);
	});

	it("creates an Issue Template with defaults and lists it", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		const type = await createIssueType("user", "owner", workspaceId, {
			name: "Bug report",
		});
		const status = await createStatus("user", "owner", workspaceId, {
			name: "Triage",
			type: "todo",
		});
		const field = await createField("user", "owner", workspaceId, {
			key: "impact",
			name: "Impact",
			type: "text",
		});

		const created = await createIssueTemplate("user", "owner", workspaceId, {
			name: "  Crash report  ",
			typeId: type.id,
			statusId: status.id,
			priority: "high",
			fieldValues: { impact: "App closes on save" },
			body: "## Steps\n\n1. Save",
		});
		expect(created).toEqual(
			expect.objectContaining({
				workspaceId,
				name: "Crash report",
				typeId: type.id,
				statusId: status.id,
				priority: "high",
				fieldValues: { impact: "App closes on save" },
				body: "## Steps\n\n1. Save",
				position: 0,
				createdByKind: "user",
				createdById: "owner",
			}),
		);
		expect(field.key).toBe("impact");
		expect(await listIssueTemplates("user", "owner", workspaceId)).toEqual([
			created,
		]);
	});

	it("fills nullable defaults and orders templates by position", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });

		const first = await createIssueTemplate("user", "owner", workspaceId, {
			name: "Feature",
		});
		expect(first).toEqual(
			expect.objectContaining({
				name: "Feature",
				typeId: null,
				statusId: null,
				priority: null,
				fieldValues: {},
				body: "",
				position: 0,
			}),
		);
		const second = await createIssueTemplate("user", "owner", workspaceId, {
			name: "Pinned",
			position: 5,
		});
		expect(second.position).toBe(5);
		const third = await createIssueTemplate("user", "owner", workspaceId, {
			name: "Last",
		});
		expect(third.position).toBe(6);
		expect(
			(await listIssueTemplates("user", "owner", workspaceId)).map(
				(template) => template.name,
			),
		).toEqual(["Feature", "Pinned", "Last"]);
	});

	it("validates name, Type and Status references, priority, body, Field values and position", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		const otherId = await createWorkspace("owner", { name: "Other" });
		const otherType = await createIssueType("user", "owner", otherId, {
			name: "Other type",
		});
		const otherStatus = await createStatus("user", "owner", otherId, {
			name: "Other status",
			type: "active",
		});
		const otherField = await createField("user", "owner", otherId, {
			key: "other",
			name: "Other",
			type: "text",
		});
		await createField("user", "owner", workspaceId, {
			key: "impact",
			name: "Impact",
			type: "text",
		});

		const accepted = await createIssueTemplate("user", "owner", workspaceId, {
			name: "x".repeat(60),
			priority: "urgent",
			body: "b".repeat(20_000),
			fieldValues: { impact: "High" },
			position: 0,
		});
		expect(accepted.name).toHaveLength(60);
		expect(accepted.body).toHaveLength(20_000);

		for (const [label, input] of [
			["blank name", { name: "   " }],
			["long name", { name: "x".repeat(61) }],
		] as const) {
			await expect(
				createIssueTemplate("user", "owner", workspaceId, input),
				label,
			).rejects.toMatchObject({ field: "name" });
		}
		await expect(
			createIssueTemplate("user", "owner", workspaceId, {
				name: "Nope",
				priority: "highest" as never,
			}),
		).rejects.toMatchObject({ field: "priority", code: "invalid_priority" });
		await expect(
			createIssueTemplate("user", "owner", workspaceId, {
				name: "Nope",
				body: "b".repeat(20_001),
			}),
		).rejects.toMatchObject({ field: "body", code: "too_long" });
		for (const fieldValues of [
			[],
			"text",
			null,
			{ missing: "x" },
			{ [otherField.key]: "x" },
		] as unknown[]) {
			await expect(
				createIssueTemplate("user", "owner", workspaceId, {
					name: "Nope",
					fieldValues: fieldValues as Record<string, unknown>,
				}),
			).rejects.toMatchObject({
				field: "fieldValues",
				code: "invalid_field_values",
			});
		}
		for (const [label, input] of [
			["other Workspace Type", { typeId: otherType.id }],
			["unknown Type", { typeId: crypto.randomUUID() }],
		] as const) {
			await expect(
				createIssueTemplate("user", "owner", workspaceId, {
					name: "Nope",
					...input,
				}),
				label,
			).rejects.toMatchObject({
				field: "typeId",
				code: "invalid_issue_type",
			});
		}
		for (const [label, input] of [
			["other Workspace Status", { statusId: otherStatus.id }],
			["unknown Status", { statusId: crypto.randomUUID() }],
		] as const) {
			await expect(
				createIssueTemplate("user", "owner", workspaceId, {
					name: "Nope",
					...input,
				}),
				label,
			).rejects.toMatchObject({ field: "statusId", code: "invalid_status" });
		}
		for (const position of [-1, 1.5]) {
			await expect(
				createIssueTemplate("user", "owner", workspaceId, {
					name: "Nope",
					position,
				}),
			).rejects.toMatchObject({ field: "position", code: "invalid_position" });
		}
	});

	it("lets any Member read but only Owner or Editor write, and refuses archived Workspaces", async () => {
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

		const created = await createIssueTemplate("user", "editor", workspaceId, {
			name: "Bug report",
		});
		expect(await listIssueTemplates("user", "viewer", workspaceId)).toEqual([
			created,
		]);
		await expect(
			createIssueTemplate("user", "viewer", workspaceId, { name: "Nope" }),
		).rejects.toMatchObject({ field: "workspace", code: "forbidden" });
		await expect(
			updateIssueTemplate("user", "viewer", workspaceId, created.id, {
				name: "Nope",
			}),
		).rejects.toMatchObject({ field: "workspace", code: "forbidden" });
		await expect(
			deleteIssueTemplate("user", "viewer", workspaceId, created.id),
		).rejects.toMatchObject({ field: "workspace", code: "forbidden" });
		await expect(
			listIssueTemplates("user", "eve", workspaceId),
		).rejects.toMatchObject({ field: "workspace", code: "not_found" });
		await expect(
			createIssueTemplate("user", "eve", workspaceId, { name: "Nope" }),
		).rejects.toMatchObject({ field: "workspace", code: "not_found" });

		await db.execute(
			sql`update workspace set state = 'archived' where id = ${workspaceId}`,
		);
		expect(await listIssueTemplates("user", "viewer", workspaceId)).toEqual([
			created,
		]);
		await expect(
			createIssueTemplate("user", "owner", workspaceId, { name: "Too late" }),
		).rejects.toMatchObject({ field: "workspace", code: "archived" });
		await expect(
			updateIssueTemplate("user", "owner", workspaceId, created.id, {
				name: "Too late",
			}),
		).rejects.toMatchObject({ field: "workspace", code: "archived" });
		await expect(
			deleteIssueTemplate("user", "owner", workspaceId, created.id),
		).rejects.toMatchObject({ field: "workspace", code: "archived" });
	});

	it("updates templates partially, clears nullable references and deletes them", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		const otherId = await createWorkspace("owner", { name: "Other" });
		const type = await createIssueType("user", "owner", workspaceId, {
			name: "Incident",
		});
		const status = await createStatus("user", "owner", workspaceId, {
			name: "Triage",
			type: "todo",
		});
		await createField("user", "owner", workspaceId, {
			key: "impact",
			name: "Impact",
			type: "text",
		});
		const otherType = await createIssueType("user", "owner", otherId, {
			name: "Other incident",
		});
		const otherStatus = await createStatus("user", "owner", otherId, {
			name: "Other status",
			type: "active",
		});
		const created = await createIssueTemplate("user", "owner", workspaceId, {
			name: "Crash",
			typeId: type.id,
			statusId: status.id,
			priority: "high",
			fieldValues: { impact: "Crash" },
			body: "Body",
		});

		const updated = await updateIssueTemplate(
			"user",
			"owner",
			workspaceId,
			created.id,
			{
				name: "  Crash report  ",
				priority: "urgent",
				fieldValues: { impact: "Data loss" },
				body: "New body",
				position: 3,
			},
		);
		expect(updated).toEqual(
			expect.objectContaining({
				id: created.id,
				workspaceId,
				name: "Crash report",
				typeId: type.id,
				statusId: status.id,
				priority: "urgent",
				fieldValues: { impact: "Data loss" },
				body: "New body",
				position: 3,
				createdByKind: "user",
				createdById: "owner",
			}),
		);
		const renamed = await updateIssueTemplate(
			"user",
			"owner",
			workspaceId,
			created.id,
			{ name: "Renamed" },
		);
		expect(renamed).toEqual(
			expect.objectContaining({
				name: "Renamed",
				priority: "urgent",
				fieldValues: { impact: "Data loss" },
			}),
		);
		expect(
			await updateIssueTemplate("user", "owner", workspaceId, created.id, {}),
		).toEqual(renamed);
		const cleared = await updateIssueTemplate(
			"user",
			"owner",
			workspaceId,
			created.id,
			{ typeId: null, statusId: null, priority: null },
		);
		expect(cleared).toEqual(
			expect.objectContaining({
				typeId: null,
				statusId: null,
				priority: null,
			}),
		);

		for (const [label, input] of [
			["blank name", { name: "  " }],
			["long name", { name: "x".repeat(61) }],
			["long body", { body: "b".repeat(20_001) }],
			["bad priority", { priority: "highest" as never }],
			["bad position", { position: -1 }],
			[
				"bad field values",
				{ fieldValues: [] as unknown as Record<string, unknown> },
			],
		] as const) {
			await expect(
				updateIssueTemplate("user", "owner", workspaceId, created.id, input),
				label,
			).rejects.toThrow();
		}
		await expect(
			updateIssueTemplate("user", "owner", workspaceId, created.id, {
				typeId: otherType.id,
			}),
		).rejects.toMatchObject({ field: "typeId", code: "invalid_issue_type" });
		await expect(
			updateIssueTemplate("user", "owner", workspaceId, created.id, {
				statusId: otherStatus.id,
			}),
		).rejects.toMatchObject({ field: "statusId", code: "invalid_status" });
		await expect(
			updateIssueTemplate("user", "owner", workspaceId, crypto.randomUUID(), {
				name: "Missing",
			}),
		).rejects.toMatchObject({ field: "templateId", code: "not_found" });
		await expect(
			updateIssueTemplate("user", "owner", otherId, created.id, {
				name: "Wrong Workspace",
			}),
		).rejects.toMatchObject({ field: "templateId", code: "not_found" });

		await deleteIssueTemplate("user", "owner", workspaceId, created.id);
		expect(await listIssueTemplates("user", "owner", workspaceId)).toEqual([]);
		await expect(
			deleteIssueTemplate("user", "owner", workspaceId, created.id),
		).rejects.toMatchObject({ field: "templateId", code: "not_found" });
		await expect(
			deleteIssueTemplate("user", "owner", otherId, created.id),
		).rejects.toMatchObject({ field: "templateId", code: "not_found" });
	});

	it("applies through normal Issue validation and clears deleted Type, Status and Field references", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		const type = await createIssueType("user", "owner", workspaceId, {
			name: "Incident",
		});
		const status = await createStatus("user", "owner", workspaceId, {
			name: "Triage",
			type: "active",
		});
		const impact = await createField("user", "owner", workspaceId, {
			key: "impact",
			name: "Impact",
			type: "text",
		});
		await attachField("user", "owner", workspaceId, type.id, impact.id, {
			required: true,
		});

		const template = await createIssueTemplate("user", "owner", workspaceId, {
			name: "Crash",
			typeId: type.id,
			statusId: status.id,
			priority: "urgent",
			fieldValues: { impact: "Data loss" },
			body: "## Steps",
		});
		const applied = await createIssue("user", "owner", workspaceId, {
			typeId: template.typeId ?? undefined,
			statusId: template.statusId ?? undefined,
			priority: template.priority ?? undefined,
			body: template.body,
			fields: template.fieldValues,
			title: "From template",
		});
		expect(applied).toEqual(
			expect.objectContaining({
				typeId: type.id,
				statusId: status.id,
				priority: "urgent",
				body: "## Steps",
			}),
		);
		expect(
			(await getIssue("user", "owner", workspaceId, applied.id)).fields.find(
				(field) => field.key === "impact",
			)?.value,
		).toBe("Data loss");

		const incomplete = await createIssueTemplate("user", "owner", workspaceId, {
			name: "No impact",
			typeId: type.id,
		});
		await expect(
			createIssue("user", "owner", workspaceId, {
				typeId: incomplete.typeId ?? undefined,
				fields: incomplete.fieldValues,
				title: "Missing required",
			}),
		).rejects.toMatchObject({ field: "impact", code: "field_required" });

		const notes = await createField("user", "owner", workspaceId, {
			key: "notes",
			name: "Notes",
			type: "text",
		});
		const unusedType = await createIssueType("user", "owner", workspaceId, {
			name: "Unused type",
		});
		const unusedStatus = await createStatus("user", "owner", workspaceId, {
			name: "Unused status",
			type: "todo",
		});
		const stale = await createIssueTemplate("user", "owner", workspaceId, {
			name: "Stale refs",
			typeId: unusedType.id,
			statusId: unusedStatus.id,
			fieldValues: { notes: "Keep" },
		});
		await deleteField("user", "owner", workspaceId, notes.id);
		await deleteIssueType("user", "owner", workspaceId, unusedType.id);
		await deleteStatus("user", "owner", workspaceId, unusedStatus.id);
		expect(
			(await listIssueTemplates("user", "owner", workspaceId)).find(
				(item) => item.id === stale.id,
			),
		).toEqual(
			expect.objectContaining({
				typeId: null,
				statusId: null,
				fieldValues: { notes: "Keep" },
			}),
		);
	});

	it("ignores and drops Field keys deleted after the template was created when updating", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await createField("user", "owner", workspaceId, {
			key: "impact",
			name: "Impact",
			type: "text",
		});
		const notes = await createField("user", "owner", workspaceId, {
			key: "notes",
			name: "Notes",
			type: "text",
		});
		const template = await createIssueTemplate("user", "owner", workspaceId, {
			name: "Crash",
			fieldValues: { impact: "High", notes: "Keep" },
		});
		const onlyStale = await createIssueTemplate("user", "owner", workspaceId, {
			name: "Notes only",
			fieldValues: { notes: "Keep" },
		});
		await deleteField("user", "owner", workspaceId, notes.id);

		const fetched = (
			await listIssueTemplates("user", "owner", workspaceId)
		).find((item) => item.id === template.id);
		expect(fetched?.fieldValues).toEqual({ impact: "High", notes: "Keep" });

		const updated = await updateIssueTemplate(
			"user",
			"owner",
			workspaceId,
			template.id,
			{ name: "Crash report", fieldValues: fetched?.fieldValues },
		);
		expect(updated).toEqual(
			expect.objectContaining({
				name: "Crash report",
				fieldValues: { impact: "High" },
			}),
		);

		const changed = await updateIssueTemplate(
			"user",
			"owner",
			workspaceId,
			onlyStale.id,
			{ fieldValues: { notes: "Keep" } },
		);
		expect(changed.fieldValues).toEqual({});

		await expect(
			updateIssueTemplate("user", "owner", workspaceId, template.id, {
				fieldValues: { missing: "x" },
			}),
		).rejects.toMatchObject({
			field: "fieldValues",
			code: "invalid_field_values",
		});
	});

	it("enforces table CHECKs and cascades with the Workspace", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		const insert = (
			values: Partial<typeof schema.issueTemplate.$inferInsert>,
		) =>
			db.insert(schema.issueTemplate).values({
				workspaceId,
				name: "Template",
				createdByKind: "user",
				createdById: "owner",
				...values,
			});

		await expect(insert({ name: "" })).rejects.toThrow();
		await expect(insert({ name: "x".repeat(61) })).rejects.toThrow();
		await expect(insert({ priority: "critical" as never })).rejects.toThrow();
		await expect(insert({ body: "b".repeat(20_001) })).rejects.toThrow();
		await expect(
			insert({ fieldValues: [] as unknown as Record<string, unknown> }),
		).rejects.toThrow();
		await expect(
			insert({ createdByKind: "system" as never }),
		).rejects.toThrow();

		await insert({ name: "Valid" });
		await db.execute(sql`delete from workspace where id = ${workspaceId}`);
		expect(await db.select().from(schema.issueTemplate)).toEqual([]);
	});
});
