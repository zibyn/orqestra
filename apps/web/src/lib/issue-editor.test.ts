import { describe, expect, it } from "vitest";
import {
	editorDraft,
	fieldErrorKeys,
	type IssueDraft,
	issueSavePlan,
} from "./issue-editor";
import type { IssueDetail, TypeField } from "./issues";

/** One Type Field with only what the editor reads. */
const field = (
	key: string,
	type: TypeField["type"],
	overrides: Partial<TypeField> = {},
): TypeField => ({
	id: `field-${key}`,
	key,
	name: key,
	type,
	options: [],
	required: false,
	position: 0,
	...overrides,
});

const saved: IssueDraft = {
	title: "Ship it",
	body: "First",
	statusId: "status-todo",
	priority: "normal",
	typeId: "type-bug",
	due: "2026-01-01",
	parentId: null,
	fields: { notes: "a", points: 1, done: false },
};

describe("issueSavePlan", () => {
	it("sends only the changed title", () => {
		expect(
			issueSavePlan(saved, { ...saved, title: "Ship it now" }, []),
		).toEqual({ kind: "save", patch: { title: "Ship it now" } });
	});

	it("sends only the changed property", () => {
		expect(
			issueSavePlan(saved, { ...saved, statusId: "status-done" }, []),
		).toEqual({ kind: "save", patch: { statusId: "status-done" } });
	});

	it("does not send an empty title", () => {
		expect(issueSavePlan(saved, { ...saved, title: "   " }, [])).toEqual({
			kind: "invalid",
			titleRequired: true,
			missingFields: [],
		});
	});

	it("sends only the changed custom Field", () => {
		const fields = [field("notes", "text"), field("points", "number")];
		expect(
			issueSavePlan(
				saved,
				{ ...saved, fields: { ...saved.fields, notes: "b" } },
				fields,
			),
		).toEqual({ kind: "save", patch: { fields: { notes: "b" } } });
	});

	it("clears an optional custom Field with null", () => {
		const fields = [field("notes", "text")];
		expect(
			issueSavePlan(
				saved,
				{ ...saved, fields: { ...saved.fields, notes: "" } },
				fields,
			),
		).toEqual({ kind: "save", patch: { fields: { notes: null } } });
	});

	it("refuses to silently clear a required custom Field", () => {
		const fields = [field("notes", "text", { required: true })];
		expect(
			issueSavePlan(
				saved,
				{ ...saved, fields: { ...saved.fields, notes: "" } },
				fields,
			),
		).toEqual({
			kind: "invalid",
			titleRequired: false,
			missingFields: fields,
		});
	});

	it("converts a number, a multi select and a person to their api values", () => {
		const fields = [
			field("points", "number"),
			field("tags", "multi_select"),
			field("owner", "person"),
		];
		expect(
			issueSavePlan(
				saved,
				{
					...saved,
					fields: {
						...saved.fields,
						points: "2",
						tags: ["a"],
						owner: "user:ada",
					},
				},
				fields,
			),
		).toEqual({
			kind: "save",
			patch: {
				fields: {
					points: 2,
					tags: ["a"],
					owner: { actorKind: "user", actorId: "ada" },
				},
			},
		});
	});

	it("sends a changed body and a changed due date", () => {
		expect(
			issueSavePlan(saved, { ...saved, body: "Second", due: "2026-02-02" }, []),
		).toEqual({
			kind: "save",
			patch: { body: "Second", dueAt: new Date("2026-02-02T00:00:00") },
		});
	});

	it("sends a cleared due date as null", () => {
		expect(issueSavePlan(saved, { ...saved, due: "" }, [])).toEqual({
			kind: "save",
			patch: { dueAt: null },
		});
	});

	it("sends the current values with a Type change", () => {
		expect(
			issueSavePlan(
				saved,
				{
					...saved,
					typeId: "type-task",
					title: "New",
					statusId: "status-done",
				},
				[],
			),
		).toEqual({
			kind: "save",
			patch: {
				typeId: "type-task",
				title: "New",
				statusId: "status-done",
			},
		});
	});

	it("leaves a new Type's unedited Fields to the api", () => {
		const fields = [
			field("notes", "text"),
			field("severity", "select", { required: true }),
		];
		expect(
			issueSavePlan(saved, { ...saved, typeId: "type-task" }, fields),
		).toEqual({ kind: "save", patch: { typeId: "type-task" } });
	});

	it("sends a parent set on an Issue without one", () => {
		expect(
			issueSavePlan(saved, { ...saved, parentId: "issue-parent" }, []),
		).toEqual({ kind: "save", patch: { parentId: "issue-parent" } });
	});

	it("sends a changed parent", () => {
		expect(
			issueSavePlan(
				{ ...saved, parentId: "issue-parent" },
				{ ...saved, parentId: "issue-other" },
				[],
			),
		).toEqual({ kind: "save", patch: { parentId: "issue-other" } });
	});

	it("sends a removed parent as null", () => {
		expect(
			issueSavePlan({ ...saved, parentId: "issue-parent" }, saved, []),
		).toEqual({ kind: "save", patch: { parentId: null } });
	});

	it("does nothing when the parent is unchanged or still absent", () => {
		expect(issueSavePlan(saved, { ...saved, parentId: null }, [])).toEqual({
			kind: "noop",
		});
		expect(
			issueSavePlan(
				{ ...saved, parentId: "issue-parent" },
				{ ...saved, parentId: "issue-parent" },
				[],
			),
		).toEqual({ kind: "noop" });
	});

	it("does nothing after a parent change is reverted to the saved baseline", () => {
		const baseline = { ...saved, parentId: "issue-parent" };
		const changed = { ...baseline, parentId: "issue-other" };
		expect(issueSavePlan(baseline, changed, [])).toEqual({
			kind: "save",
			patch: { parentId: "issue-other" },
		});
		expect(
			issueSavePlan(baseline, { ...changed, parentId: baseline.parentId }, []),
		).toEqual({ kind: "noop" });
	});

	it("does nothing when the draft matches the saved Issue", () => {
		expect(
			issueSavePlan(saved, { ...saved }, [
				field("notes", "text"),
				field("points", "number"),
				field("done", "checkbox"),
			]),
		).toEqual({ kind: "noop" });
	});
});

describe("fieldErrorKeys", () => {
	it("names the Fields an api error reports", () => {
		expect(
			fieldErrorKeys({
				value: {
					errors: {
						severity: { code: "field_required" },
						notes: { code: "field_invalid" },
					},
				},
			}),
		).toEqual(["severity", "notes"]);
	});

	it("is empty when the error carries no Fields", () => {
		expect(fieldErrorKeys(new Error("boom"))).toEqual([]);
	});
});

describe("editorDraft", () => {
	it("reads an Issue into the editor's draft", () => {
		const detail = {
			issue: {
				title: "Ship it",
				body: "First",
				statusId: "status-todo",
				priority: "normal",
				dueAt: "2026-01-01T00:00:00.000Z",
			},
			type: { id: "type-bug" },
			fields: [
				{
					key: "owner",
					type: "person",
					value: { actorKind: "user", actorId: "ada" },
				},
			],
		} as unknown as IssueDetail;
		expect(editorDraft(detail, "UTC")).toEqual({
			...saved,
			due: "2026-01-01",
			fields: { owner: "user:ada" },
		});
	});

	it("reads the Issue's parent into the editor's draft", () => {
		const detail = {
			issue: {
				title: "Ship it",
				body: "First",
				statusId: "status-todo",
				priority: "normal",
				dueAt: null,
				parentId: "issue-parent",
			},
			type: { id: "type-bug" },
			fields: [],
		} as unknown as IssueDetail;
		expect(editorDraft(detail, "UTC").parentId).toBe("issue-parent");
	});

	it("draws the due date on the clocks of the time zone given", () => {
		const detail = {
			issue: {
				title: "Ship it",
				body: "First",
				statusId: "status-todo",
				priority: "normal",
				dueAt: "2026-01-01T20:00:00.000Z",
			},
			type: { id: "type-bug" },
			fields: [],
		} as unknown as IssueDetail;
		expect(editorDraft(detail, "UTC").due).toBe("2026-01-01");
		expect(editorDraft(detail, "Asia/Shanghai").due).toBe("2026-01-02");
	});
});
