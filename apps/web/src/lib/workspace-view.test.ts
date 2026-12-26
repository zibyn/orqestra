import { describe, expect, it } from "vitest";
import { m } from "#/paraglide/messages";
import type {
	IssueListSummary,
	IssueParticipant,
	WorkspaceMember,
} from "./issues";
import {
	builtInViewId,
	builtInViews,
	filterIssues,
	groupIssues,
	issueViewSearch,
	moveHighlight,
	orderIssues,
	panelIssueQuery,
	parseIssueView,
	parseWorkspacePanel,
	patchIssueView,
	resolveWorkspacePanel,
	workspacePanelCursorKey,
	workspacePanelSearch,
	workspacePanelViews,
} from "./workspace-view";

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
	addedByKind: "user",
	addedById: "user-1",
	createdAt: new Date("2026-01-01T00:00:00.000Z"),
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
	title: `Issue ${id}`,
	body: "",
	bodyVersion: 0,
	status: "open",
	createdByKind: "user",
	createdById: "user-1",
	createdAt: new Date("2026-01-01T00:00:00.000Z"),
	updatedAt: new Date("2026-01-02T00:00:00.000Z"),
	participants: [],
	linkCount: 0,
	progress: {
		draft: false,
		waitingQuestions: 0,
		waitingAgents: 0,
		runningAgents: 0,
		failedAgents: 0,
		deliverables: 0,
		unreviewedDeliverables: 0,
	},
	...overrides,
});

/** The view a Workspace shows when the URL carries no Issue view params. */
const defaults = {
	group: "status",
	order: "updated",
	person: "all",
	q: "",
	display: ["status", "participants", "links", "updated"],
};

describe("parseIssueView", () => {
	it("falls back to the default list view when the URL has no Issue view params", () => {
		expect(parseIssueView({})).toEqual(defaults);
	});

	it("omits default values when writing the URL again", () => {
		expect(issueViewSearch(parseIssueView({}))).toEqual({});
	});

	it("round-trips every non-default view param", () => {
		const parsed = parseIssueView({
			group: "person",
			order: "created",
			statuses: "closed,open",
			person: "my-agents",
			q: "  crash  ",
			display: "updated,status",
		});
		expect(parsed).toEqual({
			group: "person",
			order: "created",
			statuses: ["open", "closed"],
			person: "my-agents",
			q: "crash",
			display: ["status", "updated"],
		});
		expect(issueViewSearch(parsed)).toEqual({
			group: "person",
			order: "created",
			statuses: "open,closed",
			person: "my-agents",
			q: "crash",
			display: "status,updated",
		});
		expect(parseIssueView(issueViewSearch(parsed))).toEqual(parsed);
	});

	it("falls back for invalid values and keeps an explicit empty display list", () => {
		expect(
			parseIssueView({
				group: "priority",
				order: "priority",
				statuses: "bogus",
				person: "them",
				q: "   ",
				display: "bogus",
			}),
		).toEqual(defaults);
		expect(parseIssueView({ display: "" }).display).toEqual([]);
		expect(issueViewSearch(parseIssueView({ display: "" }))).toEqual({
			display: "",
		});
		expect(parseIssueView({ statuses: "" }).statuses).toEqual([]);
		expect(issueViewSearch(parseIssueView({ statuses: "" }))).toEqual({
			statuses: "",
		});
	});

	it("maps old Status query links to open/closed and old board links to the list", () => {
		expect(parseIssueView({ statuses: "todo,doing" }).statuses).toEqual([
			"open",
		]);
		expect(parseIssueView({ statuses: "done,canceled" }).statuses).toEqual([
			"closed",
		]);
		expect(parseIssueView({ statuses: "todo,canceled" }).statuses).toEqual([
			"open",
			"closed",
		]);
		const oldBoard = parseIssueView({ view: "board", statuses: "doing" });
		expect(oldBoard).toEqual({ ...defaults, statuses: ["open"] });
		expect(issueViewSearch(oldBoard)).toEqual({ statuses: "open" });
		expect(parseIssueView({ view: "board" })).toEqual(defaults);
		expect(issueViewSearch(parseIssueView({ view: "board" }))).toEqual({});
		expect(parseIssueView({ view: "grid" })).toEqual(defaults);
	});
});

describe("workspace panel", () => {
	it("offers related, all and closed views and defaults to related", () => {
		expect(workspacePanelViews.map((item) => item.value)).toEqual([
			"mine",
			"all",
			"closed",
		]);
		expect(workspacePanelViews.map((item) => item.label())).toEqual([
			m.workspace_panel_mine(),
			m.workspace_panel_all(),
			m.workspace_panel_closed(),
		]);
		expect(resolveWorkspacePanel(parseWorkspacePanel({}))).toBe("mine");
		expect(resolveWorkspacePanel(parseWorkspacePanel({ panel: "nope" }))).toBe(
			"mine",
		);
	});

	it("round-trips panel view and trimmed search in the URL", () => {
		expect(parseWorkspacePanel({})).toEqual({});
		expect(parseWorkspacePanel({ panel: "all", panelQ: "  crash  " })).toEqual({
			panel: "all",
			panelQ: "crash",
		});
		expect(parseWorkspacePanel({ panel: "closed", panelQ: "   " })).toEqual({
			panel: "closed",
		});
		expect(parseWorkspacePanel({ panel: "bogus", panelQ: 7 })).toEqual({});
		expect(workspacePanelSearch("mine", "")).toEqual({});
		expect(workspacePanelSearch("all", " crash ")).toEqual({
			panel: "all",
			panelQ: "crash",
		});
	});

	it("builds the server query for related, status, search, cursor and limit", () => {
		expect(panelIssueQuery("mine", "", undefined, 20)).toEqual({
			related: "me",
			limit: 20,
		});
		expect(panelIssueQuery("all", "   ", undefined, 20)).toEqual({ limit: 20 });
		expect(panelIssueQuery("closed", "#24", "next", 15)).toEqual({
			status: "closed",
			q: "#24",
			cursor: "next",
			limit: 15,
		});
		expect(panelIssueQuery("mine", "128")).toEqual({
			related: "me",
			q: "128",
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
			number: 2,
			title: "Add board",
			status: "closed",
			participants: [participant("agent", "agent-1")],
		}),
		issue("c", { title: "Crash on save", status: "closed" }),
	];
	const context = { currentUserId: "user-1", myAgentIds: ["agent-1"] };
	const matching = (search: Record<string, unknown>) =>
		filterIssues(issues, parseIssueView(search), context).map(
			(item) => item.id,
		);

	it("matches each filter on the loaded Issue summaries", () => {
		expect(matching({ statuses: "closed" })).toEqual(["b", "c"]);
		expect(matching({ statuses: "open,closed" })).toEqual(["a", "b", "c"]);
		expect(matching({ statuses: "open" })).toEqual(["a"]);
		expect(matching({ statuses: "todo" })).toEqual(["a"]);
		expect(matching({ statuses: "done" })).toEqual(["b", "c"]);
		expect(matching({ person: "me" })).toEqual(["a"]);
		expect(matching({ person: "my-agents" })).toEqual(["b"]);
		expect(matching({ q: "CRASH" })).toEqual(["a", "c"]);
		expect(matching({ q: "save", statuses: "closed" })).toEqual(["c"]);
		expect(matching({ q: "#2" })).toEqual(["b"]);
		expect(matching({ q: "2" })).toEqual(["b"]);
		expect(matching({ q: "BOARD" })).toEqual(["b"]);
		expect(matching({ person: "all" })).toEqual(["a", "b", "c"]);
	});
});

describe("built-in views", () => {
	const base = {
		group: "status" as const,
		order: "updated" as const,
		person: "all" as const,
		q: "",
		display: ["status", "participants", "links", "updated"],
	};

	it("defines the built-in All, Active, My items and My agents list views", () => {
		expect(builtInViews.map((item) => item.id)).toEqual([
			"all",
			"active",
			"my-items",
			"my-agents",
		]);
		expect(builtInViews.map((item) => item.view)).toEqual([
			base,
			{ ...base, statuses: ["open"] },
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
		expect(builtInViewId(parseIssueView({ statuses: "open" }))).toBe("active");
		expect(builtInViewId(parseIssueView({ statuses: "todo,doing" }))).toBe(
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
			statuses: ["open"],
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
		const filtered = patchIssueView(active, { statuses: ["closed"] });
		expect(filtered.preset).toBeUndefined();
		expect(issueViewSearch(filtered)).toEqual({ statuses: "closed" });
		expect(parseIssueView(issueViewSearch(filtered))).toMatchObject({
			statuses: ["closed"],
		});

		const searched = patchIssueView(active, { q: "crash" });
		expect(searched.preset).toBeUndefined();
		expect(issueViewSearch(searched)).toEqual({
			statuses: "open",
			q: "crash",
		});
		const displayed = patchIssueView(active, { display: ["status"] });
		expect(displayed.preset).toBeUndefined();
		expect(issueViewSearch(displayed)).toEqual({
			statuses: "open",
			display: "status",
		});
	});

	it("clears all filters and serializes the reset URL", () => {
		const active = parseIssueView({
			viewId: "active",
			statuses: "closed",
			person: "me",
			q: "crash",
		});
		const filtered = patchIssueView(active, {
			statuses: undefined,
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
	const issues = [
		issue("old", {
			updatedAt: new Date("2026-01-01T00:00:00.000Z"),
			createdAt: new Date("2025-12-03T00:00:00.000Z"),
		}),
		issue("newest", {
			updatedAt: new Date("2026-01-03T00:00:00.000Z"),
			createdAt: new Date("2025-12-01T00:00:00.000Z"),
		}),
		issue("middle", {
			updatedAt: new Date("2026-01-02T00:00:00.000Z"),
			createdAt: new Date("2025-12-02T00:00:00.000Z"),
		}),
	];
	const ids = (order: "updated" | "created") =>
		orderIssues(issues, order).map((item) => item.id);

	it("sorts by updated or created", () => {
		expect(ids("updated")).toEqual(["newest", "middle", "old"]);
		expect(ids("created")).toEqual(["old", "middle", "newest"]);
	});
});

describe("groupIssues", () => {
	it("groups by the two open/closed Statuses in order, with names and counts", () => {
		const issues = [
			issue("a", { status: "open" }),
			issue("b", { status: "closed" }),
			issue("c", { status: "open" }),
			issue("d", { status: "closed" }),
		];
		const groups = groupIssues(issues, "status", { members: [] });
		expect(
			groups.map((group) => ({
				key: group.key,
				name: group.name,
				count: group.count,
				ids: group.issues.map((item) => item.id),
			})),
		).toEqual([
			{ key: "status:open", name: m.status_open(), count: 2, ids: ["a", "c"] },
			{
				key: "status:closed",
				name: m.status_closed(),
				count: 2,
				ids: ["b", "d"],
			},
		]);
	});

	it("groups by the first participant", () => {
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
			groupIssues(people, "person", { members }).map((group) => [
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

describe("workspacePanelCursorKey", () => {
	it("keeps the same key when a loader refresh returns the same rows in a new object", () => {
		const first = workspacePanelCursorKey("mine", "", {
			issues: [{ id: "a" }, { id: "b" }],
			next: "b",
		});
		const refreshed = workspacePanelCursorKey("mine", "  ", {
			issues: [{ id: "a" }, { id: "b" }],
			next: "b",
		});
		expect(refreshed).toBe(first);
	});

	it("changes the key when the view, search, rows or cursor change", () => {
		const key = workspacePanelCursorKey("mine", "", {
			issues: [{ id: "a" }],
			next: "a",
		});
		expect(
			workspacePanelCursorKey("all", "", {
				issues: [{ id: "a" }],
				next: "a",
			}),
		).not.toBe(key);
		expect(
			workspacePanelCursorKey("mine", "fix", {
				issues: [{ id: "a" }],
				next: "a",
			}),
		).not.toBe(key);
		expect(
			workspacePanelCursorKey("mine", "", {
				issues: [{ id: "b" }],
				next: "a",
			}),
		).not.toBe(key);
		expect(
			workspacePanelCursorKey("mine", "", {
				issues: [{ id: "a" }],
				next: "b",
			}),
		).not.toBe(key);
	});
});
