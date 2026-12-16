import { describe, expect, it } from "vitest";
import {
	groupRelations,
	relationCandidates,
	relationRefs,
} from "./issue-relations";
import type {
	IssueReference,
	IssueRelation,
	IssueType,
	WorkspaceStatus,
} from "./issues";

const type: IssueType = {
	id: "type-task",
	name: "Task",
	icon: "T",
	color: null,
	position: 0,
	isDefault: true,
};

const status: WorkspaceStatus = {
	id: "status-todo",
	name: "Todo",
	type: "todo",
	position: 0,
};

const reference = (
	id: string,
	number: number,
	title: string,
): IssueReference => ({
	id,
	number,
	title,
	type,
	status,
});

const relation = (
	id: string,
	kind: IssueRelation["kind"],
	number: number,
): IssueRelation => ({
	id,
	kind,
	issue: reference(`issue-${number}`, number, `Issue ${number}`),
});

describe("relationRefs", () => {
	it("builds display refs from the API relation shape", () => {
		const issue = reference("issue-b", 2, "Ship the beta");
		const refs = relationRefs([
			{ id: "relation-1", kind: "blocked_by", issue },
		]);
		expect(refs).toEqual([
			{ relationId: "relation-1", kind: "blocked_by", issue },
		]);
	});
});

describe("groupRelations", () => {
	it("groups relations by perspective in Blocking, Blocked by, Related order, omitting empty groups", () => {
		const groups = groupRelations([
			relation("r5", "related", 5),
			relation("r2", "blocks", 2),
			relation("r9", "blocked_by", 9),
			relation("r1", "blocks", 1),
		]);
		expect(
			groups.map((group) => ({
				kind: group.kind,
				label: group.label(),
				numbers: group.relations.map((item) => item.issue.number),
			})),
		).toEqual([
			{ kind: "blocks", label: "阻塞", numbers: [1, 2] },
			{ kind: "blocked_by", label: "被阻塞", numbers: [9] },
			{ kind: "related", label: "相关", numbers: [5] },
		]);
	});

	it("leaves out groups with no relations", () => {
		const groups = groupRelations([relation("r3", "related", 3)]);
		expect(groups.map((group) => group.kind)).toEqual(["related"]);
	});
});

describe("relationCandidates", () => {
	const issues = [
		{ id: "issue-1", number: 1, title: "Current issue" },
		{ id: "issue-3", number: 3, title: "Blocked task" },
		{ id: "issue-2", number: 2, title: "Related thing" },
		{ id: "issue-4", number: 4, title: "Fresh candidate" },
	];

	it("excludes the current Issue and Issues already related in any kind", () => {
		const candidates = relationCandidates(issues, "issue-1", [
			{ issue: reference("issue-3", 3, "Blocked task") },
			{ issue: reference("issue-2", 2, "Related thing") },
		]);
		expect(candidates.map((issue) => issue.id)).toEqual(["issue-4"]);
	});

	it("filters by #N or title, ignoring case, and orders candidates by number", () => {
		expect(
			relationCandidates(issues, "issue-1", [], "#3").map((issue) => issue.id),
		).toEqual(["issue-3"]);
		expect(
			relationCandidates(issues, "issue-1", [], "  FRESH ").map(
				(issue) => issue.id,
			),
		).toEqual(["issue-4"]);
		expect(
			relationCandidates(issues, "issue-1", []).map((issue) => issue.number),
		).toEqual([2, 3, 4]);
	});
});
