import { beforeEach, describe, expect, it } from "vitest";

// Needs a migrated, throwaway Postgres: TEST_DATABASE_URL is wiped before every test
const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;
const { db } = await import("@orqestra/db");
const schema = await import("@orqestra/db/schema");
const { and, eq, sql } = await import("drizzle-orm");
const { addUserMember, createWorkspace, listStatuses } = await import(
	"./index.ts"
);
const { listIssueTypes } = await import("./issue-types.ts");
const {
	attachField,
	createField,
	deleteField,
	detachField,
	listFields,
	resolveFieldValues,
	updateField,
} = await import("./fields.ts");

describe.skipIf(!url)("Workspace Fields (Postgres)", () => {
	beforeEach(async () => {
		await db.execute(sql`truncate workspace, limits, agent, "user" cascade`);
	});

	it("defines a Field, attaches it to a Type, and validates a required value", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		const [task] = await listIssueTypes("user", "owner", workspaceId);

		const field = await createField("user", "owner", workspaceId, {
			key: "estimate",
			name: " Estimate ",
			type: "number",
		});
		expect(field).toEqual(
			expect.objectContaining({
				workspaceId,
				key: "estimate",
				name: "Estimate",
				type: "number",
				options: [],
			}),
		);
		expect(await listFields("user", "owner", workspaceId)).toEqual([field]);
		await attachField("user", "owner", workspaceId, task.id, field.id, {
			required: true,
			position: 1,
		});

		expect(await resolveFieldValues(task.id, { estimate: 3 })).toEqual([
			{ fieldId: field.id, key: "estimate", value: 3 },
		]);
		await expect(resolveFieldValues(task.id, {})).rejects.toMatchObject({
			field: "estimate",
			code: "field_required",
		});
	});

	it("validates the key, name, type and select options, keeping keys unique per Workspace", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		const other = await createWorkspace("owner", { name: "Other" });

		await expect(
			createField("user", "owner", workspaceId, {
				key: "   ",
				name: "Note",
				type: "text",
			}),
		).rejects.toMatchObject({ field: "key", code: "required" });
		await expect(
			createField("user", "owner", workspaceId, {
				key: "x".repeat(41),
				name: "Note",
				type: "text",
			}),
		).rejects.toMatchObject({ field: "key", code: "too_long" });
		await expect(
			createField("user", "owner", workspaceId, {
				key: "note",
				name: "x".repeat(81),
				type: "text",
			}),
		).rejects.toMatchObject({ field: "name", code: "too_long" });
		await expect(
			createField("user", "owner", workspaceId, {
				key: "note",
				name: "Note",
				type: "rich_text" as never,
			}),
		).rejects.toMatchObject({ field: "type", code: "invalid_type" });
		await expect(
			createField("user", "owner", workspaceId, {
				key: "note",
				name: "Note",
				type: "text",
				options: [{ id: "a", label: "A" }],
			}),
		).rejects.toMatchObject({ field: "options", code: "invalid_options" });
		await expect(
			createField("user", "owner", workspaceId, {
				key: "size",
				name: "Size",
				type: "select",
				options: [{ id: "a", label: "" }],
			}),
		).rejects.toMatchObject({ field: "options", code: "invalid_options" });

		await createField("user", "owner", workspaceId, {
			key: "note",
			name: "Note",
			type: "text",
		});
		await expect(
			createField("user", "owner", workspaceId, {
				key: " note ",
				name: "Note again",
				type: "text",
			}),
		).rejects.toMatchObject({ field: "key", code: "key_taken" });
		await expect(
			createField("user", "owner", other, {
				key: "note",
				name: "Note",
				type: "text",
			}),
		).resolves.toMatchObject({ key: "note" });
	});

	it("attaches idempotently, and detaching hides a value without deleting it", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		const [task] = await listIssueTypes("user", "owner", workspaceId);
		const field = await createField("user", "owner", workspaceId, {
			key: "note",
			name: "Note",
			type: "text",
		});

		await attachField("user", "owner", workspaceId, task.id, field.id, {
			required: false,
			position: 2,
		});
		const again = await attachField(
			"user",
			"owner",
			workspaceId,
			task.id,
			field.id,
			{ required: true, position: 3 },
		);
		expect(again).toEqual(
			expect.objectContaining({
				issueTypeId: task.id,
				fieldId: field.id,
				required: true,
				position: 3,
			}),
		);
		expect(
			await db
				.select()
				.from(schema.issueTypeField)
				.where(
					and(
						eq(schema.issueTypeField.issueTypeId, task.id),
						eq(schema.issueTypeField.fieldId, field.id),
					),
				),
		).toHaveLength(1);

		const [, todo] = await listStatuses("user", "owner", workspaceId);
		const [issue] = await db
			.insert(schema.issue)
			.values({
				workspaceId,
				number: 1,
				typeId: task.id,
				title: "With a value",
				statusId: todo.id,
				createdByKind: "user",
				createdById: "owner",
			})
			.returning({ id: schema.issue.id });
		await db
			.insert(schema.issueFieldValue)
			.values({ issueId: issue.id, fieldId: field.id, value: "kept" });

		await detachField("user", "owner", workspaceId, task.id, field.id);
		await expect(
			resolveFieldValues(task.id, { note: "again" }),
		).rejects.toMatchObject({ field: "note", code: "field_not_on_type" });
		expect(
			await db
				.select()
				.from(schema.issueFieldValue)
				.where(eq(schema.issueFieldValue.fieldId, field.id)),
		).toEqual([expect.objectContaining({ value: "kept" })]);
	});

	it("refuses to change a Field's type or delete it while values exist", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		const [task] = await listIssueTypes("user", "owner", workspaceId);
		const field = await createField("user", "owner", workspaceId, {
			key: "note",
			name: "Note",
			type: "text",
		});
		await attachField("user", "owner", workspaceId, task.id, field.id);
		const [, todo] = await listStatuses("user", "owner", workspaceId);
		const [issue] = await db
			.insert(schema.issue)
			.values({
				workspaceId,
				number: 1,
				typeId: task.id,
				title: "With a value",
				statusId: todo.id,
				createdByKind: "user",
				createdById: "owner",
			})
			.returning({ id: schema.issue.id });
		await db
			.insert(schema.issueFieldValue)
			.values({ issueId: issue.id, fieldId: field.id, value: "kept" });

		await expect(
			updateField("user", "owner", workspaceId, field.id, { type: "number" }),
		).rejects.toMatchObject({ field: "type", code: "field_in_use" });
		await expect(
			deleteField("user", "owner", workspaceId, field.id),
		).rejects.toMatchObject({ field: "fieldId", code: "field_in_use" });

		await expect(
			updateField("user", "owner", workspaceId, field.id, { name: "Renamed" }),
		).resolves.toMatchObject({ name: "Renamed", type: "text" });
	});

	it("validates every controlled Field type, its options and its person membership", async () => {
		await db.insert(schema.user).values({
			id: "ada",
			name: "ada",
			email: "ada@x.io",
			lastActiveAt: new Date(),
		});
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addUserMember("owner", workspaceId, {
			email: "ada@x.io",
			role: "viewer",
		});
		const [task] = await listIssueTypes("user", "owner", workspaceId);

		const definitions = [
			{ key: "summary", name: "Summary", type: "text" },
			{ key: "estimate", name: "Estimate", type: "number" },
			{
				key: "size",
				name: "Size",
				type: "select",
				options: [
					{ id: "s", label: "Small" },
					{ id: "l", label: "Large" },
				],
			},
			{
				key: "tags",
				name: "Tags",
				type: "multi_select",
				options: [
					{ id: "s", label: "Small" },
					{ id: "l", label: "Large" },
				],
			},
			{ key: "due", name: "Due", type: "date" },
			{ key: "reviewer", name: "Reviewer", type: "person" },
			{ key: "spec", name: "Spec", type: "url" },
			{ key: "flag", name: "Flag", type: "checkbox" },
		] as const;
		for (const definition of definitions)
			await attachField(
				"user",
				"owner",
				workspaceId,
				task.id,
				(
					await createField("user", "owner", workspaceId, {
						...definition,
						options:
							"options" in definition ? [...definition.options] : undefined,
					})
				).id,
			);
		const fields = await listFields("user", "owner", workspaceId);
		const valid = {
			summary: "A note",
			estimate: 2,
			size: "s",
			tags: ["s", "l"],
			due: "2026-02-28",
			reviewer: { actorKind: "user", actorId: "ada" },
			spec: "https://example.com/spec",
			flag: true,
		};

		const resolved = await resolveFieldValues(task.id, valid);
		expect(
			Object.fromEntries(resolved.map((row) => [row.key, row.value])),
		).toEqual(valid);
		expect(resolved.map((row) => row.fieldId).sort()).toEqual(
			fields.map((field) => field.id).sort(),
		);

		const invalid = [
			{ summary: 1 },
			{ estimate: "2" },
			{ size: "m" },
			{ tags: ["s", "m"] },
			{ due: "2026-02-30" },
			{ due: "28/02/2026" },
			{ reviewer: { actorKind: "user", actorId: "eve" } },
			{ spec: "not a url" },
			{ flag: "true" },
		];
		for (const change of invalid) {
			const key = Object.keys(change)[0];
			await expect(
				resolveFieldValues(task.id, { ...valid, ...change }),
			).rejects.toMatchObject({ field: key, code: "field_invalid" });
		}
		await expect(
			resolveFieldValues(task.id, { ...valid, unknown: 1 }),
		).rejects.toMatchObject({ field: "unknown", code: "field_not_on_type" });
	});

	it("refuses writes by a Viewer or non-Member", async () => {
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
		const [task] = await listIssueTypes("user", "owner", workspaceId);

		await expect(
			createField("user", "viewer", workspaceId, {
				key: "note",
				name: "Note",
				type: "text",
			}),
		).rejects.toMatchObject({ field: "workspace", code: "forbidden" });
		await expect(
			createField("user", "eve", workspaceId, {
				key: "note",
				name: "Note",
				type: "text",
			}),
		).rejects.toMatchObject({ field: "workspace", code: "not_found" });
		await expect(listFields("user", "viewer", workspaceId)).resolves.toEqual(
			[],
		);
		await expect(
			attachField(
				"user",
				"viewer",
				workspaceId,
				task.id,
				"00000000-0000-0000-0000-000000000000",
			),
		).rejects.toMatchObject({ field: "workspace", code: "forbidden" });
	});
});
