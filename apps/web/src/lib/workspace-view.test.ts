import { describe, expect, it } from "vitest";
import { m } from "#/paraglide/messages";
import type {
	IssueListSummary,
	IssueParticipant,
	IssuePriority,
	StatusType,
	WorkspaceMember,
	WorkspaceStatus,
} from "./issues";
import {
	builtInViewId,
	builtInViews,
	filterIssues,
	groupIssues,
	issueViewSearch,
	moveHighlight,
	orderIssues,
	parseIssueView,
	patchIssueView,
} from "./workspace-view";

/** A Workspace Status with only what grouping reads. */
const status = (
	id: string,
	name: string,
	position: number,
	type: StatusType = "active",
): WorkspaceStatus => ({
	id,
	name,
	type,
	position,
});

/** A Workspace Member with only what person grouping reads. */
const member = (
	actorKind: "user" | "agent",
	actorId: string,
	name: string,
): WorkspaceMember => ({
	actorKind,
	actorId,
	role: "editor",
	sponsorUserId: null,
	name,
	email: null,
	description: null,
});

/** An Issue Participant with only what filtering and grouping read. */
const participant = (
	actorKind: "user" | "agent",
	actorId: string,
): IssueParticipant => ({
	actorKind,
	actorId,
	name: null,
	email: null,
	description: null,
});

/** An Issue summary with only what the view helpers read. */
const issue = (
	id: string,
	overrides: Partial<IssueListSummary> = {},
): IssueListSummary => ({
	id,
	workspaceId: "workspace-1",
	number: 1,
	typeId: "type-1",
	title: `Issue ${id}`,
	body: "",
	statusId: "status-1",
	createdByKind: "user",
	createdById: "user-1",
	leadUserId: null,
	priority: "normal",
	dueAt: null,
	createdAt: "2026-01-01T00:00:00.000Z",
	updatedAt: "2026-01-02T00:00:00.000Z",
	type: {
		id: "type-1",
		name: "Bug",
		icon: null,
		color: null,
		position: 0,
		isDefault: true,
	},
	status: status("status-1", "Todo", 0),
	lead: null,
	participants: [],
	linkCount: 0,
	...overrides,
});

/** The view a Workspace shows when the URL carries no Issue view params. */
const defaults = {
	view: "board",
	group: "status",
	order: "updated",
	type: null,
	status: null,
	priority: null,
	person: "all",
	q: "",
	display: ["status", "priority", "participants", "links", "updated"],
};

describe("parseIssueView", () => {
	it("falls back to the default view when the URL has no Issue view params", () => {
		expect(parseIssueView({})).toEqual(defaults);
	});

	it("omits default values when writing the URL again", () => {
		expect(issueViewSearch(parseIssueView({}))).toEqual({});
	});

	it("round-trips every non-default view param", () => {
		const parsed = parseIssueView({
			view: "list",
			group: "priority",
			order: "created",
			type: "type-2",
			status: "status-2",
			priority: "urgent",
			person: "my-agents",
			q: "  crash  ",
			display: "updated,status",
		});
		expect(parsed).toEqual({
			view: "list",
			group: "priority",
			order: "created",
			type: "type-2",
			status: "status-2",
			priority: "urgent",
			person: "my-agents",
			q: "crash",
			display: ["status", "updated"],
		});
		expect(issueViewSearch(parsed)).toEqual({
			view: "list",
			group: "priority",
			order: "created",
			type: "type-2",
			status: "status-2",
			priority: "urgent",
			person: "my-agents",
			q: "crash",
			display: "status,updated",
		});
		expect(parseIssueView(issueViewSearch(parsed))).toEqual(parsed);
	});

	it("falls back for invalid values and keeps an explicit empty display list", () => {
		expect(
			parseIssueView({
				view: "grid",
				group: "label",
				order: "title",
				type: "   ",
				status: 42,
				priority: "highest",
				person: "them",
				q: "   ",
				display: "bogus",
			}),
		).toEqual(defaults);
		expect(parseIssueView({ display: "" }).display).toEqual([]);
		expect(issueViewSearch(parseIssueView({ display: "" }))).toEqual({
			display: "",
		});
	});
});

describe("filterIssues", () => {
	const issues = [
		issue("a", {
			title: "Fix login crash",
			body: "Users cannot sign in",
			participants: [participant("user", "user-1")],
		}),
		issue("b", {
			typeId: "type-2",
			type: {
				id: "type-2",
				name: "Feature",
				icon: null,
				color: null,
				position: 1,
				isDefault: false,
			},
			title: "Add board",
			priority: "high",
			statusId: "status-2",
			status: status("status-2", "In progress", 1),
			participants: [participant("agent", "agent-1")],
		}),
		issue("c", {
			title: "Crash on save",
			priority: "urgent",
			statusId: "status-2",
			status: status("status-2", "In progress", 1),
		}),
	];
	const context = { currentUserId: "user-1", myAgentIds: ["agent-1"] };
	const matching = (search: Record<string, unknown>) =>
		filterIssues(issues, parseIssueView(search), context).map(
			(item) => item.id,
		);

	it("matches each filter on the loaded Issue summaries", () => {
		expect(matching({ type: "type-1" })).toEqual(["a", "c"]);
		expect(matching({ status: "status-2" })).toEqual(["b", "c"]);
		expect(matching({ priority: "urgent" })).toEqual(["c"]);
		expect(matching({ person: "me" })).toEqual(["a"]);
		expect(matching({ person: "my-agents" })).toEqual(["b"]);
		expect(matching({ q: "CRASH" })).toEqual(["a", "c"]);
		expect(matching({ type: "type-1", q: "save", priority: "urgent" })).toEqual(
			["c"],
		);
		expect(matching({ person: "all" })).toEqual(["a", "b", "c"]);
	});

	it("filters by Status type and round-trips statusTypes in the URL", () => {
		const issues = [
			issue("todo", {
				statusId: "status-todo",
				status: status("status-todo", "Todo", 0, "todo"),
			}),
			issue("active", {
				statusId: "status-active",
				status: status("status-active", "Doing", 1, "active"),
			}),
			issue("done", {
				statusId: "status-done",
				status: status("status-done", "Done", 2, "done"),
			}),
			issue("canceled", {
				statusId: "status-canceled",
				status: status("status-canceled", "Canceled", 3, "canceled"),
			}),
		];
		const context = { currentUserId: "user-1", myAgentIds: [] };
		const matching = (search: Record<string, unknown>) =>
			filterIssues(issues, parseIssueView(search), context).map(
				(item) => item.id,
			);

		expect(matching({ statusTypes: "todo,active" })).toEqual([
			"todo",
			"active",
		]);
		expect(matching({ statusTypes: "active,todo" })).toEqual([
			"todo",
			"active",
		]);
		expect(matching({ statusTypes: "done" })).toEqual(["done"]);
		expect(matching({})).toEqual(["todo", "active", "done", "canceled"]);
		const parsed = parseIssueView({ statusTypes: "active,todo" });
		expect(parsed.statusTypes).toEqual(["todo", "active"]);
		expect(issueViewSearch(parsed)).toEqual({ statusTypes: "todo,active" });
		expect(parseIssueView(issueViewSearch(parsed)).statusTypes).toEqual([
			"todo",
			"active",
		]);
		expect(
			parseIssueView({ statusTypes: "bogus" }).statusTypes,
		).toBeUndefined();
		expect(parseIssueView({}).statusTypes).toBeUndefined();
	});
});

describe("built-in views", () => {
	const base = {
		view: "board" as const,
		group: "status" as const,
		order: "updated" as const,
		type: null,
		status: null,
		priority: null,
		person: "all" as const,
		q: "",
		display: ["status", "priority", "participants", "links", "updated"],
	};

	it("defines the built-in All, Active, My items and My agents views", () => {
		expect(builtInViews.map((item) => item.id)).toEqual([
			"all",
			"active",
			"my-items",
			"my-agents",
		]);
		expect(builtInViews.map((item) => item.view)).toEqual([
			base,
			{ ...base, statusTypes: ["todo", "active"] },
			{ ...base, person: "me" },
			{ ...base, person: "my-agents" },
		]);
		expect(builtInViews.map((item) => item.label())).toEqual([
			m.workspace_view_all(),
			m.workspace_view_active(),
			m.workspace_view_my_items(),
			m.workspace_view_my_agents(),
		]);
		expect(builtInViewId(parseIssueView({}))).toBe("all");
		expect(builtInViewId(parseIssueView({ statusTypes: "todo,active" }))).toBe(
			"active",
		);
		expect(builtInViewId(parseIssueView({ person: "me" }))).toBe("my-items");
		expect(builtInViewId(parseIssueView({ person: "my-agents" }))).toBe(
			"my-agents",
		);
		expect(builtInViewId(parseIssueView({ q: "crash" }))).toBeNull();
	});

	it("reads a built-in view id from the URL and writes it back", () => {
		const active = parseIssueView({ viewId: "active" });
		expect(active).toEqual({
			...base,
			statusTypes: ["todo", "active"],
			preset: "active",
		});
		expect(issueViewSearch(active)).toEqual({ viewId: "active" });
		expect(parseIssueView({ viewId: "unknown", q: "crash" })).toEqual(
			parseIssueView({ q: "crash" }),
		);
	});
});

describe("patchIssueView", () => {
	it("leaves a built-in view when a filter, search or display setting changes", () => {
		const active = parseIssueView({ viewId: "active" });
		const filtered = patchIssueView(active, { priority: "urgent" });
		expect(filtered.preset).toBeUndefined();
		expect(filtered.statusTypes).toEqual(["todo", "active"]);
		expect(issueViewSearch(filtered)).toEqual({
			statusTypes: "todo,active",
			priority: "urgent",
		});
		expect(parseIssueView(issueViewSearch(filtered))).toMatchObject({
			statusTypes: ["todo", "active"],
			priority: "urgent",
		});

		const searched = patchIssueView(active, { q: "crash" });
		expect(searched.preset).toBeUndefined();
		expect(issueViewSearch(searched)).toEqual({
			statusTypes: "todo,active",
			q: "crash",
		});
		const displayed = patchIssueView(active, { display: ["status"] });
		expect(displayed.preset).toBeUndefined();
		expect(issueViewSearch(displayed)).toEqual({
			statusTypes: "todo,active",
			display: "status",
		});
	});

	it("clears all filters and serializes the reset URL", () => {
		const active = parseIssueView({
			viewId: "active",
			type: "type-1",
			status: "status-1",
			priority: "high",
			person: "me",
			q: "crash",
		});
		const filtered = patchIssueView(active, {
			type: null,
			status: null,
			statusTypes: undefined,
			priority: null,
			person: "all",
			q: "",
		});
		expect(filtered.preset).toBeUndefined();
		expect(issueViewSearch(filtered)).toEqual({});
	});

	it("keeps a view preset when the change explicitly selects one", () => {
		const active = parseIssueView({ viewId: "active" });
		expect(patchIssueView(active, { preset: "all" }).preset).toBe("all");
	});
});

describe("orderIssues", () => {
	const priority = (value: IssuePriority) => value;
	const issues = [
		issue("old", {
			updatedAt: "2026-01-01T00:00:00.000Z",
			createdAt: "2025-12-03T00:00:00.000Z",
			priority: priority("low"),
		}),
		issue("newest", {
			updatedAt: "2026-01-03T00:00:00.000Z",
			createdAt: "2025-12-01T00:00:00.000Z",
			priority: priority("normal"),
		}),
		issue("urgent", {
			updatedAt: "2026-01-02T00:00:00.000Z",
			createdAt: "2025-12-02T00:00:00.000Z",
			priority: priority("urgent"),
		}),
	];
	const ids = (order: "updated" | "created" | "priority") =>
		orderIssues(issues, order).map((item) => item.id);

	it("sorts by updated, created or priority rank", () => {
		expect(ids("updated")).toEqual(["newest", "urgent", "old"]);
		expect(ids("created")).toEqual(["old", "urgent", "newest"]);
		expect(ids("priority")).toEqual(["urgent", "newest", "old"]);
	});
});

describe("groupIssues", () => {
	const todo = status("todo", "Todo", 0);
	const active = status("active", "In progress", 1);
	const done = status("done", "Done", 2);

	it("groups by Status in position order, with names and counts", () => {
		const issues = [
			issue("a", { statusId: todo.id, status: todo }),
			issue("b", { statusId: active.id, status: active }),
			issue("c", { statusId: todo.id, status: todo }),
		];
		const groups = groupIssues(issues, "status", {
			statuses: [done, todo, active],
			members: [],
		});
		expect(
			groups.map((group) => ({
				key: group.key,
				name: group.name,
				count: group.count,
				ids: group.issues.map((item) => item.id),
			})),
		).toEqual([
			{ key: "status:todo", name: "Todo", count: 2, ids: ["a", "c"] },
			{
				key: "status:active",
				name: "In progress",
				count: 1,
				ids: ["b"],
			},
		]);
	});

	it("groups by Priority rank and by the first participant", () => {
		const issues = [
			issue("low", { priority: "low" }),
			issue("urgent", { priority: "urgent" }),
			issue("normal", { priority: "normal" }),
			issue("high", { priority: "high" }),
		];
		expect(
			groupIssues(issues, "priority", { statuses: [], members: [] }).map(
				(group) => group.key,
			),
		).toEqual([
			"priority:urgent",
			"priority:high",
			"priority:normal",
			"priority:low",
		]);

		const members = [
			member("user", "user-1", "Ada"),
			member("agent", "agent-1", "Bot"),
			member("user", "user-2", "Bob"),
		];
		const people = [
			issue("bob", {
				participants: [participant("user", "user-2")],
			}),
			issue("ada", {
				participants: [
					participant("user", "user-1"),
					participant("user", "user-2"),
				],
			}),
			issue("bot", {
				participants: [participant("agent", "agent-1")],
			}),
			issue("none"),
		];
		expect(
			groupIssues(people, "person", { statuses: [], members }).map((group) => [
				group.key,
				group.name,
				group.issues.map((item) => item.id),
			]),
		).toEqual([
			["person:user:user-1", "Ada", ["ada"]],
			["person:agent:agent-1", "Bot", ["bot"]],
			["person:user:user-2", "Bob", ["bob"]],
			["person:none", m.issue_group_no_person(), ["none"]],
		]);
	});
});

describe("moveHighlight", () => {
	const ids = ["a", "b", "c"];

	it("moves from no highlight and clamps at both ends", () => {
		expect(moveHighlight(ids, null, 1)).toBe("a");
		expect(moveHighlight(ids, null, -1)).toBe("c");
		expect(moveHighlight(ids, "a", 1)).toBe("b");
		expect(moveHighlight(ids, "b", -1)).toBe("a");
		expect(moveHighlight(ids, "a", -1)).toBe("a");
		expect(moveHighlight(ids, "c", 1)).toBe("c");
		expect(moveHighlight(ids, "gone", 1)).toBe("a");
		expect(moveHighlight([], null, 1)).toBeNull();
	});
});
