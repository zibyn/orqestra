import { m } from "#/paraglide/messages";
import type {
	IssueListSummary,
	IssuePriority,
	StatusType,
	WorkspaceMember,
	WorkspaceStatus,
} from "./issues";
import { priorityLabels } from "./issues";
import { memberName } from "./threads";

export type IssueViewMode = "list" | "board";
export type IssueGrouping = "status" | "priority" | "person";
export type IssueOrdering = "updated" | "created" | "priority";
export type IssuePersonFilter = "all" | "me" | "my-agents";
export type IssueDisplayProperty =
	| "status"
	| "priority"
	| "participants"
	| "links"
	| "updated";

/** The Issue list/board view the URL restores: filters, display mode and the visible row properties. */
export type IssueView = {
	view: IssueViewMode;
	group: IssueGrouping;
	order: IssueOrdering;
	type: string | null;
	status: string | null;
	statusTypes?: StatusType[];
	priority: IssuePriority | null;
	person: IssuePersonFilter;
	q: string;
	display: IssueDisplayProperty[];
	/** The selected saved view, if any; the URL carries only its id. */
	savedViewId?: string | null;
};

/** The non-default Issue view params written to the URL. */
export type IssueViewSearch = {
	view?: IssueViewMode;
	group?: IssueGrouping;
	order?: IssueOrdering;
	type?: string;
	status?: string;
	statusTypes?: string;
	priority?: IssuePriority;
	person?: IssuePersonFilter;
	q?: string;
	display?: string;
	viewId?: string;
};

/** The row properties Display options offers, in the order rows show them. */
export const issueDisplayProperties: IssueDisplayProperty[] = [
	"status",
	"priority",
	"participants",
	"links",
	"updated",
];

const statusTypeOrder: StatusType[] = ["todo", "active", "done", "canceled"];

const issueViewDefaults: IssueView = {
	view: "board",
	group: "status",
	order: "updated",
	type: null,
	status: null,
	priority: null,
	person: "all",
	q: "",
	display: issueDisplayProperties,
};

/** One of `values`, or undefined when the URL value is not in the set. */
function oneOf<T extends string>(
	value: unknown,
	values: readonly T[],
): T | undefined {
	return typeof value === "string" && values.includes(value as T)
		? (value as T)
		: undefined;
}

/** A non-empty string param, trimmed; anything else is undefined. */
function textParam(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	const text = value.trim();
	return text || undefined;
}

/** The display properties in canonical order, deduplicated; undefined when the param is absent or unknown. */
function displayParam(value: unknown): IssueDisplayProperty[] | undefined {
	if (typeof value !== "string") return undefined;
	const requested = value
		.split(",")
		.map((item) => item.trim())
		.filter(Boolean);
	// an explicit empty list is "show none"
	if (requested.length === 0) return [];
	const display = issueDisplayProperties.filter((property) =>
		requested.includes(property),
	);
	// a list with no known property is invalid, not empty
	return display.length ? display : undefined;
}

/** The Status types in canonical order; absent when the param is absent or has no known type. */
function statusTypesParam(value: unknown): StatusType[] | undefined {
	if (typeof value !== "string") return undefined;
	const requested = value
		.split(",")
		.map((item) => item.trim())
		.filter(Boolean);
	if (requested.length === 0) return [];
	const statusTypes = statusTypeOrder.filter((type) =>
		requested.includes(type),
	);
	return statusTypes.length ? statusTypes : undefined;
}

/** Reads the Issue view params, falling back for absent or invalid values. */
export function parseIssueView(search: Record<string, unknown>): IssueView {
	const rawDisplay =
		typeof search.display === "string" ? search.display : undefined;
	const display = displayParam(rawDisplay);
	const statusTypes = statusTypesParam(search.statusTypes);
	const savedViewId = textParam(search.viewId);
	const view: IssueView = {
		view:
			oneOf(search.view, ["list", "board"] as const) ?? issueViewDefaults.view,
		group:
			oneOf(search.group, ["status", "priority", "person"] as const) ??
			issueViewDefaults.group,
		order:
			oneOf(search.order, ["updated", "created", "priority"] as const) ??
			issueViewDefaults.order,
		type: textParam(search.type) ?? null,
		status: textParam(search.status) ?? null,
		priority:
			oneOf(search.priority, ["low", "normal", "high", "urgent"] as const) ??
			null,
		person:
			oneOf(search.person, ["all", "me", "my-agents"] as const) ??
			issueViewDefaults.person,
		q: textParam(search.q) ?? "",
		// an explicit empty list means "show none"; an absent or unknown list falls back to all
		display: display ?? [...issueViewDefaults.display],
	};
	if (statusTypes !== undefined) view.statusTypes = statusTypes;
	if (savedViewId) view.savedViewId = savedViewId;
	return view;
}

/** The Issue view params that differ from the defaults, so the URL stays clean. */
export function issueViewSearch(view: IssueView): IssueViewSearch {
	if (view.savedViewId) return { viewId: view.savedViewId };
	const search: IssueViewSearch = {};
	if (view.view !== issueViewDefaults.view) search.view = view.view;
	if (view.group !== issueViewDefaults.group) search.group = view.group;
	if (view.order !== issueViewDefaults.order) search.order = view.order;
	if (view.type) search.type = view.type;
	if (view.status) search.status = view.status;
	if (view.statusTypes !== undefined)
		search.statusTypes = view.statusTypes.join(",");
	if (view.priority) search.priority = view.priority;
	if (view.person !== issueViewDefaults.person) search.person = view.person;
	if (view.q) search.q = view.q;
	if (
		view.display.length !== issueViewDefaults.display.length ||
		view.display.some(
			(property, index) => property !== issueViewDefaults.display[index],
		)
	)
		search.display = view.display.join(",");
	return search;
}

/**
 * Applies a filter, search or display change to the current view. Any change leaves a saved or built-in
 * view so the URL carries the resolved settings as custom view params, unless the patch explicitly
 * selects another saved view id.
 */
export function patchIssueView(
	view: IssueView,
	patch: Partial<IssueView>,
): IssueView {
	const next = { ...view, ...patch };
	if (!("savedViewId" in patch) || !next.savedViewId) delete next.savedViewId;
	if (next.statusTypes === undefined) delete next.statusTypes;
	return next;
}

/** A saved view's configuration as the api stores it. */
export type WorkspaceViewConfig = {
	view: IssueViewMode;
	group: IssueGrouping;
	order: IssueOrdering;
	typeId: string | null;
	statusId: string | null;
	statusTypes?: StatusType[];
	priority: IssuePriority | null;
	person: IssuePersonFilter;
	q: string;
	display: IssueDisplayProperty[];
};

/** A saved view as the Issues page needs it. */
export type SavedIssueView = {
	id: string;
	scope: "shared" | "personal";
	ownerUserId: string | null;
	isDefault: boolean;
	config: WorkspaceViewConfig;
};

export type BuiltInViewId = "all" | "active" | "my-items" | "my-agents";

export type BuiltInIssueView = {
	id: BuiltInViewId;
	label: () => string;
	config: WorkspaceViewConfig;
};

const defaultViewConfig = (): WorkspaceViewConfig => ({
	view: issueViewDefaults.view,
	group: issueViewDefaults.group,
	order: issueViewDefaults.order,
	typeId: null,
	statusId: null,
	priority: null,
	person: issueViewDefaults.person,
	q: "",
	display: [...issueViewDefaults.display],
});

/** The built-in views computed in the web, with the same config shape as saved views. */
export const builtInViews: BuiltInIssueView[] = [
	{ id: "all", label: m.workspace_view_all, config: defaultViewConfig() },
	{
		id: "active",
		label: m.workspace_view_active,
		config: { ...defaultViewConfig(), statusTypes: ["todo", "active"] },
	},
	{
		id: "my-items",
		label: m.workspace_view_my_items,
		config: { ...defaultViewConfig(), person: "me" },
	},
	{
		id: "my-agents",
		label: m.workspace_view_my_agents,
		config: { ...defaultViewConfig(), person: "my-agents" },
	},
];

const canonicalStatusTypes = (types: StatusType[] | undefined) =>
	types === undefined
		? undefined
		: statusTypeOrder.filter((type) => types.includes(type));

const canonicalDisplay = (display: IssueDisplayProperty[] | undefined) =>
	display === undefined
		? [...issueViewDefaults.display]
		: issueDisplayProperties.filter((property) => display.includes(property));

/** Maps a saved view config to the Issue view the page renders. */
export function issueViewFromConfig(config: WorkspaceViewConfig): IssueView {
	const view: IssueView = {
		view: config.view,
		group: config.group,
		order: config.order,
		type: config.typeId ?? null,
		status: config.statusId ?? null,
		priority: config.priority ?? null,
		person: config.person ?? issueViewDefaults.person,
		q: config.q ?? "",
		display: canonicalDisplay(config.display),
	};
	const statusTypes = canonicalStatusTypes(config.statusTypes);
	if (statusTypes !== undefined) view.statusTypes = statusTypes;
	return view;
}

/** Maps the current Issue view to the config a saved view stores. */
export function viewConfigFromIssueView(view: IssueView): WorkspaceViewConfig {
	return {
		view: view.view,
		group: view.group,
		order: view.order,
		typeId: view.type,
		statusId: view.status,
		...(view.statusTypes === undefined
			? {}
			: { statusTypes: canonicalStatusTypes(view.statusTypes) }),
		priority: view.priority,
		person: view.person,
		q: view.q,
		display: canonicalDisplay(view.display),
	};
}

const viewConfigKey = (config: WorkspaceViewConfig) =>
	JSON.stringify({
		view: config.view,
		group: config.group,
		order: config.order,
		typeId: config.typeId ?? null,
		statusId: config.statusId ?? null,
		statusTypes: canonicalStatusTypes(config.statusTypes) ?? null,
		priority: config.priority ?? null,
		person: config.person ?? issueViewDefaults.person,
		q: config.q ?? "",
		display: canonicalDisplay(config.display),
	});

/** Which built-in view the current view matches, or null when it is custom or another saved view. */
export function builtInViewId(view: IssueView): BuiltInViewId | null {
	if (view.savedViewId)
		return (
			builtInViews.find((item) => item.id === view.savedViewId)?.id ?? null
		);
	const key = viewConfigKey(viewConfigFromIssueView(view));
	return (
		builtInViews.find((item) => viewConfigKey(item.config) === key)?.id ?? null
	);
}

/** The User's personal default when they have one, else the Workspace's shared default. */
export function defaultSavedView<T extends SavedIssueView>(
	views: T[],
	currentUserId: string,
): T | undefined {
	return (
		views.find(
			(view) =>
				view.scope === "personal" &&
				view.ownerUserId === currentUserId &&
				view.isDefault,
		) ?? views.find((view) => view.scope === "shared" && view.isDefault)
	);
}

const viewSearchKeys = [
	"viewId",
	"view",
	"group",
	"order",
	"type",
	"status",
	"statusTypes",
	"priority",
	"person",
	"q",
	"display",
] as const;

/** Whether the URL carries any Issue view param at all, so a default saved view applies only to a clean URL. */
export function hasIssueViewParams(search: Record<string, unknown>) {
	return viewSearchKeys.some((key) => search[key] !== undefined);
}

/**
 * The Issue view the page shows: an explicit saved view id, otherwise the URL's view params, or the
 * User's default saved view (personal over shared) when the URL has no view params.
 */
export function resolveIssueView(
	search: Record<string, unknown>,
	views: SavedIssueView[],
	currentUserId: string,
): IssueView {
	const parsed = parseIssueView(search);
	if (!hasIssueViewParams(search)) {
		const fallback = defaultSavedView(views, currentUserId);
		if (fallback)
			return {
				...issueViewFromConfig(fallback.config),
				savedViewId: fallback.id,
			};
	}
	if (parsed.savedViewId) {
		const builtIn = builtInViews.find((item) => item.id === parsed.savedViewId);
		if (builtIn)
			return {
				...issueViewFromConfig(builtIn.config),
				savedViewId: builtIn.id,
			};
		const found = views.find(
			(view) =>
				view.id === parsed.savedViewId &&
				(view.scope === "shared" || view.ownerUserId === currentUserId),
		);
		if (found)
			return {
				...issueViewFromConfig(found.config),
				savedViewId: found.id,
			};
		const { savedViewId: _savedViewId, ...rest } = parsed;
		return rest;
	}
	return parsed;
}

/** The per-viewer facts person filtering needs: the current User and the Agents they sponsor. */
export type IssuePersonContext = {
	currentUserId: string;
	myAgentIds: string[];
};

/** The loaded Issue summaries that match the view's Type, Status, Priority, person and text filters. */
export function filterIssues(
	issues: IssueListSummary[],
	view: IssueView,
	context: IssuePersonContext,
): IssueListSummary[] {
	const q = view.q.toLowerCase();
	return issues.filter((issue) => {
		if (view.type && issue.type.id !== view.type) return false;
		if (view.status && issue.statusId !== view.status) return false;
		if (
			view.statusTypes !== undefined &&
			!view.statusTypes.includes(issue.status.type)
		)
			return false;
		if (view.priority && issue.priority !== view.priority) return false;
		if (
			view.person === "me" &&
			!issue.participants.some(
				(participant) =>
					participant.actorKind === "user" &&
					participant.actorId === context.currentUserId,
			)
		)
			return false;
		if (
			view.person === "my-agents" &&
			!issue.participants.some(
				(participant) =>
					participant.actorKind === "agent" &&
					context.myAgentIds.includes(participant.actorId),
			)
		)
			return false;
		if (
			q &&
			!(
				issue.title.toLowerCase().includes(q) ||
				issue.body.toLowerCase().includes(q)
			)
		)
			return false;
		return true;
	});
}

const priorityRank: Record<IssuePriority, number> = {
	urgent: 0,
	high: 1,
	normal: 2,
	low: 3,
};

const time = (value: Date | string) => new Date(value).getTime();

/** The Issues in the view's order; priority rank ties break by most recently updated. */
export function orderIssues(
	issues: IssueListSummary[],
	order: IssueOrdering,
): IssueListSummary[] {
	return [...issues].sort((a, b) => {
		if (order === "priority") {
			const rank = priorityRank[a.priority] - priorityRank[b.priority];
			if (rank !== 0) return rank;
			return time(b.updatedAt) - time(a.updatedAt);
		}
		const field = order === "created" ? "createdAt" : "updatedAt";
		return time(b[field]) - time(a[field]);
	});
}

/** One named List section: its Issues keep the view's order. */
export type IssueGroup = {
	key: string;
	name: string;
	count: number;
	issues: IssueListSummary[];
};

/** The Workspace facts grouping names need. */
export type IssueGroupContext = {
	statuses: WorkspaceStatus[];
	members: WorkspaceMember[];
};

const issuePriorityOrder: IssuePriority[] = ["urgent", "high", "normal", "low"];

/**
 * Splits the ordered Issues into List sections. Person grouping uses each Issue's first Participant, since the
 * list has no single assignee; an Issue without Participants falls into the trailing "No participants" group.
 */
export function groupIssues(
	issues: IssueListSummary[],
	group: IssueGrouping,
	context: IssueGroupContext,
): IssueGroup[] {
	const named = (
		key: string,
		name: string,
		items: IssueListSummary[],
	): IssueGroup => ({ key, name, count: items.length, issues: items });

	if (group === "status") {
		return [...context.statuses]
			.sort((a, b) => a.position - b.position)
			.map((status) =>
				named(
					`status:${status.id}`,
					status.name,
					issues.filter((issue) => issue.statusId === status.id),
				),
			)
			.filter((section) => section.count > 0);
	}

	if (group === "priority") {
		return issuePriorityOrder
			.map((priority) =>
				named(
					`priority:${priority}`,
					priorityLabels[priority](),
					issues.filter((issue) => issue.priority === priority),
				),
			)
			.filter((section) => section.count > 0);
	}

	const buckets = new Map<string, IssueListSummary[]>();
	for (const issue of issues) {
		const first = issue.participants[0];
		const key = first
			? `person:${first.actorKind}:${first.actorId}`
			: "person:none";
		const items = buckets.get(key);
		if (items) items.push(issue);
		else buckets.set(key, [issue]);
	}
	const sections: IssueGroup[] = [];
	const placed = new Set<string>();
	for (const workspaceMember of context.members) {
		const key = `person:${workspaceMember.actorKind}:${workspaceMember.actorId}`;
		const items = buckets.get(key);
		if (!items) continue;
		sections.push(
			named(
				key,
				memberName(
					context.members,
					workspaceMember.actorKind,
					workspaceMember.actorId,
				),
				items,
			),
		);
		placed.add(key);
	}
	for (const [key, items] of buckets) {
		if (placed.has(key)) continue;
		sections.push(
			named(
				key,
				key === "person:none"
					? m.issue_group_no_person()
					: key.split(":")[2] || key,
				items,
			),
		);
	}
	return sections;
}

/**
 * The Issue id a `j`/`k` or arrow press highlights next. With nothing highlighted, down starts at the top and up
 * starts at the bottom; both directions clamp at the ends.
 */
export function moveHighlight(
	issueIds: string[],
	currentId: string | null,
	step: number,
): string | null {
	if (issueIds.length === 0) return null;
	const current = currentId === null ? -1 : issueIds.indexOf(currentId);
	if (current === -1)
		return step < 0 ? issueIds[issueIds.length - 1] : issueIds[0];
	const next = Math.min(issueIds.length - 1, Math.max(0, current + step));
	return issueIds[next];
}
