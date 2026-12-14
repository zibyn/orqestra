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
	createProject,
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
		await db.execute(sql`truncate project, limits, agent, "user" cascade`);
	});

	it("creates an Issue Template with defaults and lists it", async () => {
		const projectId = await createProject("owner", { name: "Paper" });
		const type = await createIssueType("user", "owner", projectId, {
			name: "Bug report",
		});
		const status = await createStatus("user", "owner", projectId, {
			name: "Triage",
			type: "todo",
		});
		const field = await createField("user", "owner", projectId, {
			key: "impact",
			name: "Impact",
			type: "text",
		});

		const created = await createIssueTemplate("user", "owner", projectId, {
			name: "  Crash report  ",
			typeId: type.id,
			statusId: status.id,
			priority: "high",
			fieldValues: { impact: "App closes on save" },
			body: "## Steps\n\n1. Save",
		});
		expect(created).toEqual(
			expect.objectContaining({
				projectId,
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
		expect(await listIssueTemplates("user", "owner", projectId)).toEqual([
			created,
		]);
	});

	it("fills nullable defaults and orders templates by position", async () => {
		const projectId = await createProject("owner", { name: "Paper" });

		const first = await createIssueTemplate("user", "owner", projectId, {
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
		const second = await createIssueTemplate("user", "owner", projectId, {
			name: "Pinned",
			position: 5,
		});
		expect(second.position).toBe(5);
		const third = await createIssueTemplate("user", "owner", projectId, {
			name: "Last",
		});
		expect(third.position).toBe(6);
		expect(
			(await listIssueTemplates("user", "owner", projectId)).map(
				(template) => template.name,
			),
		).toEqual(["Feature", "Pinned", "Last"]);
	});

	it("validates name, Type and Status references, priority, body, Field values and position", async () => {
		const projectId = await createProject("owner", { name: "Paper" });
		const otherId = await createProject("owner", { name: "Other" });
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
		await createField("user", "owner", projectId, {
			key: "impact",
			name: "Impact",
			type: "text",
		});

		const accepted = await createIssueTemplate("user", "owner", projectId, {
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
				createIssueTemplate("user", "owner", projectId, input),
				label,
			).rejects.toMatchObject({ field: "name" });
		}
		await expect(
			createIssueTemplate("user", "owner", projectId, {
				name: "Nope",
				priority: "highest" as never,
			}),
		).rejects.toMatchObject({ field: "priority", code: "invalid_priority" });
		await expect(
			createIssueTemplate("user", "owner", projectId, {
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
				createIssueTemplate("user", "owner", projectId, {
					name: "Nope",
					fieldValues: fieldValues as Record<string, unknown>,
				}),
			).rejects.toMatchObject({
				field: "fieldValues",
				code: "invalid_field_values",
			});
		}
		for (const [label, input] of [
			["other Project Type", { typeId: otherType.id }],
			["unknown Type", { typeId: crypto.randomUUID() }],
		] as const) {
			await expect(
				createIssueTemplate("user", "owner", projectId, {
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
			["other Project Status", { statusId: otherStatus.id }],
			["unknown Status", { statusId: crypto.randomUUID() }],
		] as const) {
			await expect(
				createIssueTemplate("user", "owner", projectId, {
					name: "Nope",
					...input,
				}),
				label,
			).rejects.toMatchObject({ field: "statusId", code: "invalid_status" });
		}
		for (const position of [-1, 1.5]) {
			await expect(
				createIssueTemplate("user", "owner", projectId, {
					name: "Nope",
					position,
				}),
			).rejects.toMatchObject({ field: "position", code: "invalid_position" });
		}
	});

	it("lets any Member read but only Owner or Editor write, and refuses archived Projects", async () => {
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

		const created = await createIssueTemplate("user", "editor", projectId, {
			name: "Bug report",
		});
		expect(await listIssueTemplates("user", "viewer", projectId)).toEqual([
			created,
		]);
		await expect(
			createIssueTemplate("user", "viewer", projectId, { name: "Nope" }),
		).rejects.toMatchObject({ field: "project", code: "forbidden" });
		await expect(
			updateIssueTemplate("user", "viewer", projectId, created.id, {
				name: "Nope",
			}),
		).rejects.toMatchObject({ field: "project", code: "forbidden" });
		await expect(
			deleteIssueTemplate("user", "viewer", projectId, created.id),
		).rejects.toMatchObject({ field: "project", code: "forbidden" });
		await expect(
			listIssueTemplates("user", "eve", projectId),
		).rejects.toMatchObject({ field: "project", code: "not_found" });
		await expect(
			createIssueTemplate("user", "eve", projectId, { name: "Nope" }),
		).rejects.toMatchObject({ field: "project", code: "not_found" });

		await db.execute(
			sql`update project set state = 'archived' where id = ${projectId}`,
		);
		expect(await listIssueTemplates("user", "viewer", projectId)).toEqual([
			created,
		]);
		await expect(
			createIssueTemplate("user", "owner", projectId, { name: "Too late" }),
		).rejects.toMatchObject({ field: "project", code: "archived" });
		await expect(
			updateIssueTemplate("user", "owner", projectId, created.id, {
				name: "Too late",
			}),
		).rejects.toMatchObject({ field: "project", code: "archived" });
		await expect(
			deleteIssueTemplate("user", "owner", projectId, created.id),
		).rejects.toMatchObject({ field: "project", code: "archived" });
	});

	it("updates templates partially, clears nullable references and deletes them", async () => {
		const projectId = await createProject("owner", { name: "Paper" });
		const otherId = await createProject("owner", { name: "Other" });
		const type = await createIssueType("user", "owner", projectId, {
			name: "Incident",
		});
		const status = await createStatus("user", "owner", projectId, {
			name: "Triage",
			type: "todo",
		});
		await createField("user", "owner", projectId, {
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
		const created = await createIssueTemplate("user", "owner", projectId, {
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
			projectId,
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
				projectId,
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
			projectId,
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
			await updateIssueTemplate("user", "owner", projectId, created.id, {}),
		).toEqual(renamed);
		const cleared = await updateIssueTemplate(
			"user",
			"owner",
			projectId,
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
				updateIssueTemplate("user", "owner", projectId, created.id, input),
				label,
			).rejects.toThrow();
		}
		await expect(
			updateIssueTemplate("user", "owner", projectId, created.id, {
				typeId: otherType.id,
			}),
		).rejects.toMatchObject({ field: "typeId", code: "invalid_issue_type" });
		await expect(
			updateIssueTemplate("user", "owner", projectId, created.id, {
				statusId: otherStatus.id,
			}),
		).rejects.toMatchObject({ field: "statusId", code: "invalid_status" });
		await expect(
			updateIssueTemplate("user", "owner", projectId, crypto.randomUUID(), {
				name: "Missing",
			}),
		).rejects.toMatchObject({ field: "templateId", code: "not_found" });
		await expect(
			updateIssueTemplate("user", "owner", otherId, created.id, {
				name: "Wrong Project",
			}),
		).rejects.toMatchObject({ field: "templateId", code: "not_found" });

		await deleteIssueTemplate("user", "owner", projectId, created.id);
		expect(await listIssueTemplates("user", "owner", projectId)).toEqual([]);
		await expect(
			deleteIssueTemplate("user", "owner", projectId, created.id),
		).rejects.toMatchObject({ field: "templateId", code: "not_found" });
		await expect(
			deleteIssueTemplate("user", "owner", otherId, created.id),
		).rejects.toMatchObject({ field: "templateId", code: "not_found" });
	});

	it("applies through normal Issue validation and clears deleted Type, Status and Field references", async () => {
		const projectId = await createProject("owner", { name: "Paper" });
		const type = await createIssueType("user", "owner", projectId, {
			name: "Incident",
		});
		const status = await createStatus("user", "owner", projectId, {
			name: "Triage",
			type: "active",
		});
		const impact = await createField("user", "owner", projectId, {
			key: "impact",
			name: "Impact",
			type: "text",
		});
		await attachField("user", "owner", projectId, type.id, impact.id, {
			required: true,
		});

		const template = await createIssueTemplate("user", "owner", projectId, {
			name: "Crash",
			typeId: type.id,
			statusId: status.id,
			priority: "urgent",
			fieldValues: { impact: "Data loss" },
			body: "## Steps",
		});
		const applied = await createIssue("user", "owner", projectId, {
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
			(await getIssue("user", "owner", projectId, applied.id)).fields.find(
				(field) => field.key === "impact",
			)?.value,
		).toBe("Data loss");

		const incomplete = await createIssueTemplate("user", "owner", projectId, {
			name: "No impact",
			typeId: type.id,
		});
		await expect(
			createIssue("user", "owner", projectId, {
				typeId: incomplete.typeId ?? undefined,
				fields: incomplete.fieldValues,
				title: "Missing required",
			}),
		).rejects.toMatchObject({ field: "impact", code: "field_required" });

		const notes = await createField("user", "owner", projectId, {
			key: "notes",
			name: "Notes",
			type: "text",
		});
		const unusedType = await createIssueType("user", "owner", projectId, {
			name: "Unused type",
		});
		const unusedStatus = await createStatus("user", "owner", projectId, {
			name: "Unused status",
			type: "todo",
		});
		const stale = await createIssueTemplate("user", "owner", projectId, {
			name: "Stale refs",
			typeId: unusedType.id,
			statusId: unusedStatus.id,
			fieldValues: { notes: "Keep" },
		});
		await deleteField("user", "owner", projectId, notes.id);
		await deleteIssueType("user", "owner", projectId, unusedType.id);
		await deleteStatus("user", "owner", projectId, unusedStatus.id);
		expect(
			(await listIssueTemplates("user", "owner", projectId)).find(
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
		const projectId = await createProject("owner", { name: "Paper" });
		await createField("user", "owner", projectId, {
			key: "impact",
			name: "Impact",
			type: "text",
		});
		const notes = await createField("user", "owner", projectId, {
			key: "notes",
			name: "Notes",
			type: "text",
		});
		const template = await createIssueTemplate("user", "owner", projectId, {
			name: "Crash",
			fieldValues: { impact: "High", notes: "Keep" },
		});
		const onlyStale = await createIssueTemplate("user", "owner", projectId, {
			name: "Notes only",
			fieldValues: { notes: "Keep" },
		});
		await deleteField("user", "owner", projectId, notes.id);

		const fetched = (await listIssueTemplates("user", "owner", projectId)).find(
			(item) => item.id === template.id,
		);
		expect(fetched?.fieldValues).toEqual({ impact: "High", notes: "Keep" });

		const updated = await updateIssueTemplate(
			"user",
			"owner",
			projectId,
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
			projectId,
			onlyStale.id,
			{ fieldValues: { notes: "Keep" } },
		);
		expect(changed.fieldValues).toEqual({});

		await expect(
			updateIssueTemplate("user", "owner", projectId, template.id, {
				fieldValues: { missing: "x" },
			}),
		).rejects.toMatchObject({
			field: "fieldValues",
			code: "invalid_field_values",
		});
	});

	it("enforces table CHECKs and cascades with the Project", async () => {
		const projectId = await createProject("owner", { name: "Paper" });
		const insert = (
			values: Partial<typeof schema.issueTemplate.$inferInsert>,
		) =>
			db.insert(schema.issueTemplate).values({
				projectId,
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
		await db.execute(sql`delete from project where id = ${projectId}`);
		expect(await db.select().from(schema.issueTemplate)).toEqual([]);
	});
});
