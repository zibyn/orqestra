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
	issueViewFromConfig,
	issueViewSearch,
	moveHighlight,
	orderIssues,
	parseIssueView,
	patchIssueView,
	resolveIssueView,
	viewConfigFromIssueView,
	type WorkspaceViewConfig,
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
	parentId: null,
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
	subIssueTotal: 0,
	subIssueDone: 0,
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

describe("saved views", () => {
	const defaultConfig: WorkspaceViewConfig = {
		view: "board",
		group: "status",
		order: "updated",
		typeId: null,
		statusId: null,
		priority: null,
		person: "all",
		q: "",
		display: ["status", "priority", "participants", "links", "updated"],
	};
	const config: WorkspaceViewConfig = {
		view: "list",
		group: "priority",
		order: "created",
		typeId: "type-2",
		statusId: "status-2",
		statusTypes: ["active", "todo"],
		priority: "urgent",
		person: "my-agents",
		q: "crash",
		display: ["updated", "status"],
	};

	it("maps saved view configs to and from IssueView", () => {
		const mapped = issueViewFromConfig(config);
		expect(mapped).toEqual({
			view: "list",
			group: "priority",
			order: "created",
			type: "type-2",
			status: "status-2",
			statusTypes: ["todo", "active"],
			priority: "urgent",
			person: "my-agents",
			q: "crash",
			display: ["status", "updated"],
		});
		expect(viewConfigFromIssueView(mapped)).toEqual({
			view: "list",
			group: "priority",
			order: "created",
			typeId: "type-2",
			statusId: "status-2",
			statusTypes: ["todo", "active"],
			priority: "urgent",
			person: "my-agents",
			q: "crash",
			display: ["status", "updated"],
		});
		const withoutStatusTypes = viewConfigFromIssueView(
			issueViewFromConfig(defaultConfig),
		);
		expect(withoutStatusTypes).toEqual(defaultConfig);
		expect("statusTypes" in withoutStatusTypes).toBe(false);
	});

	it("defines the built-in All, Active, My items and My agents views", () => {
		expect(builtInViews.map((item) => item.id)).toEqual([
			"all",
			"active",
			"my-items",
			"my-agents",
		]);
		expect(builtInViews.map((item) => item.config)).toEqual([
			defaultConfig,
			{ ...defaultConfig, statusTypes: ["todo", "active"] },
			{ ...defaultConfig, person: "me" },
			{ ...defaultConfig, person: "my-agents" },
		]);
		expect(builtInViews.map((item) => item.label())).toEqual([
			m.workspace_view_all(),
			m.workspace_view_active(),
			m.workspace_view_my_items(),
			m.workspace_view_my_agents(),
		]);
		expect(builtInViewId(issueViewFromConfig(defaultConfig))).toBe("all");
		expect(builtInViewId(parseIssueView({ statusTypes: "todo,active" }))).toBe(
			"active",
		);
		expect(
			builtInViewId(issueViewFromConfig({ ...defaultConfig, person: "me" })),
		).toBe("my-items");
		expect(
			builtInViewId(
				issueViewFromConfig({ ...defaultConfig, person: "my-agents" }),
			),
		).toBe("my-agents");
		expect(
			builtInViewId({
				...issueViewFromConfig(defaultConfig),
				savedViewId: "view-1",
			}),
		).toBeNull();
		expect(builtInViewId(parseIssueView({ q: "crash" }))).toBeNull();
	});

	it("resolves defaults per User and saved view ids while keeping legacy URL params", () => {
		const view = (
			id: string,
			scope: "shared" | "personal",
			ownerUserId: string | null,
			isDefault: boolean,
			overrides: Partial<WorkspaceViewConfig> = {},
		) => ({
			id,
			scope,
			ownerUserId,
			isDefault,
			config: { ...defaultConfig, ...overrides } as WorkspaceViewConfig,
		});
		const views = [
			view("shared-other", "shared", null, false, { view: "list" }),
			view("shared-default", "shared", null, true, { order: "created" }),
			view("owner-default", "personal", "owner", true, {
				person: "me",
			}),
			view("viewer-default", "personal", "viewer", true, { q: "mine" }),
		];

		expect(resolveIssueView({}, views, "owner")).toMatchObject({
			savedViewId: "owner-default",
			person: "me",
		});
		expect(resolveIssueView({}, views, "viewer")).toMatchObject({
			savedViewId: "viewer-default",
			q: "mine",
		});
		expect(resolveIssueView({}, views, "editor")).toMatchObject({
			savedViewId: "shared-default",
			order: "created",
		});
		expect(
			resolveIssueView({}, [views[0]], "owner").savedViewId,
		).toBeUndefined();
		expect(
			resolveIssueView({ viewId: "shared-default" }, views, "owner"),
		).toMatchObject({
			savedViewId: "shared-default",
			order: "created",
		});
		expect(
			parseIssueView(issueViewSearch(resolveIssueView({}, views, "owner")))
				.savedViewId,
		).toBe("owner-default");
		const legacy = resolveIssueView(
			{ person: "my-agents", view: "list" },
			views,
			"owner",
		);
		expect(legacy).toEqual({
			...parseIssueView({ person: "my-agents", view: "list" }),
		});
		expect(legacy.savedViewId).toBeUndefined();
		expect(
			resolveIssueView({ viewId: "viewer-default" }, views, "owner")
				.savedViewId,
		).toBeUndefined();
	});

	it("keeps an explicitly chosen built-in view despite a default saved view", () => {
		const view = {
			id: "shared-default",
			scope: "shared" as const,
			ownerUserId: null,
			isDefault: true,
			config: { ...defaultConfig, statusTypes: undefined },
		};
		expect(resolveIssueView({ viewId: "all" }, [view], "owner")).toEqual({
			...issueViewFromConfig(defaultConfig),
			savedViewId: "all",
		});
		expect(resolveIssueView({ viewId: "active" }, [view], "owner")).toEqual({
			...issueViewFromConfig({
				...defaultConfig,
				statusTypes: ["todo", "active"],
			}),
			savedViewId: "active",
		});
		expect(
			builtInViewId(resolveIssueView({ viewId: "my-items" }, [view], "owner")),
		).toBe("my-items");
		expect(
			issueViewSearch({
				...issueViewFromConfig(defaultConfig),
				savedViewId: "all",
			}),
		).toEqual({ viewId: "all" });
	});
});

describe("patchIssueView", () => {
	const defaultConfig: WorkspaceViewConfig = {
		view: "board",
		group: "status",
		order: "updated",
		typeId: null,
		statusId: null,
		priority: null,
		person: "all",
		q: "",
		display: ["status", "priority", "participants", "links", "updated"],
	};
	const savedView = {
		id: "saved-1",
		scope: "shared" as const,
		ownerUserId: null,
		isDefault: true,
		config: {
			...defaultConfig,
			view: "list" as const,
			priority: "high" as const,
		},
	};

	it("leaves a built-in or saved view when a filter, search or display setting changes", () => {
		const active = resolveIssueView({ viewId: "active" }, [], "user-1");
		const filtered = patchIssueView(active, { priority: "urgent" });
		expect(filtered.savedViewId).toBeUndefined();
		expect(filtered.statusTypes).toEqual(["todo", "active"]);
		expect(issueViewSearch(filtered)).toEqual({
			statusTypes: "todo,active",
			priority: "urgent",
		});
		expect(
			resolveIssueView(issueViewSearch(filtered), [], "user-1"),
		).toMatchObject({
			statusTypes: ["todo", "active"],
			priority: "urgent",
		});

		const saved = resolveIssueView({}, [savedView], "user-1");
		const searched = patchIssueView(saved, { q: "crash" });
		expect(searched.savedViewId).toBeUndefined();
		expect(issueViewSearch(searched)).toEqual({
			view: "list",
			priority: "high",
			q: "crash",
		});
		const displayed = patchIssueView(saved, { display: ["status"] });
		expect(displayed.savedViewId).toBeUndefined();
		expect(issueViewSearch(displayed)).toEqual({
			view: "list",
			priority: "high",
			display: "status",
		});
	});

	it("clears all filters from a saved view and serializes the reset URL", () => {
		const saved = resolveIssueView(
			{},
			[
				{
					...savedView,
					config: {
						...defaultConfig,
						typeId: "type-1",
						statusId: "status-1",
						statusTypes: ["todo", "active"],
						person: "me",
						q: "crash",
					},
				},
			],
			"user-1",
		);
		const cleared = patchIssueView(saved, {
			type: null,
			status: null,
			statusTypes: undefined,
			priority: null,
			person: "all",
			q: "",
		});
		expect(cleared.savedViewId).toBeUndefined();
		expect(issueViewSearch(cleared)).toEqual({});
	});

	it("keeps a view id when the change explicitly selects one", () => {
		const active = resolveIssueView({ viewId: "active" }, [], "user-1");
		expect(patchIssueView(active, { savedViewId: "all" }).savedViewId).toBe(
			"all",
		);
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
