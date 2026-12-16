import { describe, expect, it } from "vitest";
import {
	type FieldType,
	type IssueTemplate,
	type IssueType,
	issueAgentStatus,
	issueFieldParams,
	type TypeField,
	type TypeFields,
	templateFormPrefill,
	templatePrefill,
	type WorkspaceStatus,
} from "./issues";

/** One Type Field with only what the params helpers read. */
const field = (
	key: string,
	type: FieldType,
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

describe("issueFieldParams", () => {
	it("omits empty optional Fields when creating an Issue", () => {
		expect(
			issueFieldParams(
				[
					field("notes", "text"),
					field("points", "number"),
					field("tags", "multi_select"),
					field("done", "checkbox"),
				],
				{ notes: "", points: "", tags: [], done: false },
			),
		).toEqual({ done: false });
	});
});

const issueType = (id: string, isDefault = false): IssueType => ({
	id,
	name: id,
	icon: null,
	color: null,
	position: 0,
	isDefault,
});

const issueStatus = (id: string): WorkspaceStatus => ({
	id,
	name: id,
	type: "todo",
	position: 0,
});

const issueTemplate = (
	overrides: Partial<IssueTemplate> = {},
): IssueTemplate => ({
	id: "template-1",
	workspaceId: "workspace-1",
	name: "Crash",
	typeId: null,
	statusId: null,
	priority: null,
	fieldValues: {},
	body: "",
	position: 0,
	createdByKind: "user",
	createdById: "user-1",
	createdAt: "2026-01-01T00:00:00.000Z",
	updatedAt: "2026-01-01T00:00:00.000Z",
	...overrides,
});

describe("templatePrefill", () => {
	it("prefills the template's Type, Status, priority, body and matching Field values", () => {
		const typeFields: TypeFields = {
			"type-bug": [
				field("severity", "select", {
					options: [{ id: "high", label: "High" }],
				}),
				field("tags", "multi_select"),
				field("owner", "person"),
				field("done", "checkbox"),
			],
			"type-task": [field("notes", "text")],
		};
		const prefill = templatePrefill(
			issueTemplate({
				typeId: "type-bug",
				statusId: "status-triage",
				priority: "high",
				body: "## Steps",
				fieldValues: {
					severity: "high",
					tags: ["a", "b"],
					owner: { actorKind: "user", actorId: "ada" },
					done: true,
					deleted: "old key",
					notes: "not on this Type",
				},
			}),
			{
				typeId: "type-task",
				types: [issueType("type-task", true), issueType("type-bug")],
				statuses: [issueStatus("status-todo"), issueStatus("status-triage")],
				typeFields,
			},
		);
		expect(prefill).toEqual({
			typeId: "type-bug",
			statusId: "status-triage",
			priority: "high",
			body: "## Steps",
			values: {
				severity: "high",
				tags: ["a", "b"],
				owner: "user:ada",
				done: true,
			},
		});
	});

	it("ignores deleted Type and Status references and keeps the current Type's Fields", () => {
		const prefill = templatePrefill(
			issueTemplate({
				typeId: "type-deleted",
				statusId: "status-deleted",
				fieldValues: { notes: "Keep", severity: "high" },
			}),
			{
				typeId: "type-task",
				types: [issueType("type-task", true), issueType("type-bug")],
				statuses: [issueStatus("status-todo")],
				typeFields: {
					"type-task": [field("notes", "text")],
					"type-bug": [field("severity", "text")],
				},
			},
		);
		expect(prefill).toEqual({
			typeId: null,
			statusId: null,
			priority: null,
			body: "",
			values: { notes: "Keep" },
		});
	});

	it("leaves Fields the template does not set empty", () => {
		const prefill = templatePrefill(
			issueTemplate({ fieldValues: { notes: "Set" } }),
			{
				typeId: "type-task",
				types: [issueType("type-task", true)],
				statuses: [],
				typeFields: {
					"type-task": [
						field("notes", "text", { required: true }),
						field("impact", "text", { required: true }),
					],
				},
			},
		);
		expect(prefill.values).toEqual({ notes: "Set" });
	});
});

describe("templateFormPrefill", () => {
	const baseline = {
		defaultTypeId: "type-task",
		defaultStatusId: "status-todo",
		defaultPriority: "normal" as const,
		types: [issueType("type-task", true), issueType("type-bug")],
		statuses: [
			{ ...issueStatus("status-todo"), type: "todo" as const },
			{ ...issueStatus("status-done"), type: "done" as const },
		],
		typeFields: {
			"type-task": [field("notes", "text")],
			"type-bug": [field("severity", "text")],
		} satisfies TypeFields,
	};

	it("resets fields omitted by the next template to the form baseline when switching templates", () => {
		const templateA = issueTemplate({
			id: "template-a",
			typeId: "type-bug",
			statusId: "status-done",
			priority: "urgent",
			body: "Crash steps",
			fieldValues: { severity: "high" },
		});
		const templateB = issueTemplate({
			id: "template-b",
			body: "Feature body",
		});

		expect(templateFormPrefill(templateA, baseline)).toEqual({
			templateId: "template-a",
			typeId: "type-bug",
			statusId: "status-done",
			priority: "urgent",
			body: "Crash steps",
			values: { severity: "high" },
		});
		expect(templateFormPrefill(templateB, baseline)).toEqual({
			templateId: "template-b",
			typeId: "type-task",
			statusId: "status-todo",
			priority: "normal",
			body: "Feature body",
			values: {},
		});
	});

	it("clears template prefill back to the form baseline when no template is chosen", () => {
		expect(templateFormPrefill(null, baseline)).toEqual({
			templateId: null,
			typeId: "type-task",
			statusId: "status-todo",
			priority: "normal",
			body: "",
			values: {},
		});
	});
});

describe("issueAgentStatus", () => {
	it("summarizes the conversation as running, waiting, failed or idle", () => {
		expect(issueAgentStatus({ status: "running", awaitingReply: false })).toBe(
			"running",
		);
		expect(issueAgentStatus({ status: "running", awaitingReply: true })).toBe(
			"running",
		);
		expect(issueAgentStatus({ status: "idle", awaitingReply: true })).toBe(
			"waiting",
		);
		expect(issueAgentStatus({ status: "idle", awaitingReply: false })).toBe(
			"idle",
		);
		expect(issueAgentStatus({ status: "failed", awaitingReply: false })).toBe(
			"failed",
		);
		expect(issueAgentStatus({ status: "failed", awaitingReply: true })).toBe(
			"failed",
		);
	});
});
