import type { IssueStatus } from "@orqestra/conversations/shared";
import { m } from "#/paraglide/messages";
import { cursorPageKey } from "./cursor-pages";
import type { IssueListSummary, WorkspaceMember } from "./issues";
import { issueStatuses, statusLabels } from "./issues";
import { memberName } from "./threads";

export type IssueGrouping = "status" | "person";
export type IssueOrdering = "updated" | "created";
export type IssuePersonFilter = "all" | "me" | "my-agents";
export type IssueDisplayProperty =
	| "status"
	| "participants"
	| "links"
	| "updated";

export type BuiltInViewId = "all" | "active" | "my-items" | "my-agents";

/** The Issue list view the URL restores: filters, grouping, ordering and the visible row properties. */
export type IssueView = {
	group: IssueGrouping;
	order: IssueOrdering;
	statuses?: IssueStatus[];
	person: IssuePersonFilter;
	q: string;
	display: IssueDisplayProperty[];
	/** The selected built-in view, if any; the URL carries only its id. */
	preset?: BuiltInViewId;
};

/** The non-default Issue view params written to the URL. */
export type IssueViewSearch = {
	group?: IssueGrouping;
	order?: IssueOrdering;
	statuses?: string;
	person?: IssuePersonFilter;
	q?: string;
	display?: string;
	viewId?: string;
};

/** The row properties Display options offers, in the order rows show them. */
export const issueDisplayProperties: IssueDisplayProperty[] = [
	"status",
	"participants",
	"links",
	"updated",
];

const issueViewDefaults: IssueView = {
	group: "status",
	order: "updated",
	person: "all",
	q: "",
	display: issueDisplayProperties,
};

const builtInView = (overrides: Partial<IssueView>): IssueView => ({
	...issueViewDefaults,
	display: [...issueViewDefaults.display],
	...overrides,
});

export type BuiltInIssueView = {
	id: BuiltInViewId;
	label: () => string;
	view: IssueView;
};

/** The built-in views computed in the web, as local presentation presets. */
export const builtInViews: BuiltInIssueView[] = [
	{ id: "all", label: m.workspace_view_all, view: builtInView({}) },
	{
		id: "active",
		label: m.workspace_view_active,
		view: builtInView({ statuses: ["open"] }),
	},
	{
		id: "my-items",
		label: m.workspace_view_my_items,
		view: builtInView({ person: "me" }),
	},
	{
		id: "my-agents",
		label: m.workspace_view_my_agents,
		view: builtInView({ person: "my-agents" }),
	},
];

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

/** Old Status query values still used by shared links, mapped onto open/closed. */
const legacyStatuses: Record<string, IssueStatus> = {
	todo: "open",
	doing: "open",
	done: "closed",
	canceled: "closed",
};

/** The fixed Statuses in canonical order; old query links map to open/closed. */
function statusesParam(value: unknown): IssueStatus[] | undefined {
	if (typeof value !== "string") return undefined;
	const requested = value
		.split(",")
		.map((item) => item.trim())
		.filter(Boolean)
		.map((item) => legacyStatuses[item] ?? (item as IssueStatus));
	if (requested.length === 0) return [];
	const statuses = issueStatuses.filter((status) => requested.includes(status));
	return statuses.length ? statuses : undefined;
}

/** Reads the Issue view params, falling back for absent or invalid values. */
export function parseIssueView(search: Record<string, unknown>): IssueView {
	const preset = builtInViews.find((item) => item.id === search.viewId);
	if (preset)
		return {
			...preset.view,
			...(preset.view.statuses === undefined
				? {}
				: { statuses: [...preset.view.statuses] }),
			display: [...preset.view.display],
			preset: preset.id,
		};
	const rawDisplay =
		typeof search.display === "string" ? search.display : undefined;
	const display = displayParam(rawDisplay);
	const statuses = statusesParam(search.statuses);
	const view: IssueView = {
		group:
			oneOf(search.group, ["status", "person"] as const) ??
			issueViewDefaults.group,
		order:
			oneOf(search.order, ["updated", "created"] as const) ??
			issueViewDefaults.order,
		person:
			oneOf(search.person, ["all", "me", "my-agents"] as const) ??
			issueViewDefaults.person,
		q: textParam(search.q) ?? "",
		// an explicit empty list means "show none"; an absent or unknown list falls back to all
		display: display ?? [...issueViewDefaults.display],
	};
	if (statuses !== undefined) view.statuses = statuses;
	return view;
}

/** The Issue view params that differ from the defaults, so the URL stays clean. */
export function issueViewSearch(view: IssueView): IssueViewSearch {
	if (view.preset) return { viewId: view.preset };
	const search: IssueViewSearch = {};
	if (view.group !== issueViewDefaults.group) search.group = view.group;
	if (view.order !== issueViewDefaults.order) search.order = view.order;
	if (view.statuses !== undefined) search.statuses = view.statuses.join(",");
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
 * Applies a filter, search or display change to the current view. Any change leaves a built-in
 * view so the URL carries the resolved settings as custom view params.
 */
export function patchIssueView(
	view: IssueView,
	patch: Partial<IssueView>,
): IssueView {
	const next = { ...view, ...patch };
	if (!("preset" in patch) || !next.preset) delete next.preset;
	if (next.statuses === undefined) delete next.statuses;
	return next;
}

const canonicalStatuses = (statuses: IssueStatus[] | undefined) =>
	statuses === undefined
		? null
		: issueStatuses.filter((status) => statuses.includes(status));

const canonicalDisplay = (display: IssueDisplayProperty[] | undefined) =>
	issueDisplayProperties.filter((property) =>
		(display ?? issueDisplayProperties).includes(property),
	);

const issueViewKey = (view: IssueView) =>
	JSON.stringify({
		group: view.group,
		order: view.order,
		statuses: canonicalStatuses(view.statuses),
		person: view.person,
		q: view.q,
		display: canonicalDisplay(view.display),
	});

/** Which built-in view the current view matches, or null when it is custom. */
export function builtInViewId(view: IssueView): BuiltInViewId | null {
	if (view.preset) return view.preset;
	const key = issueViewKey(view);
	return (
		builtInViews.find((item) => issueViewKey(item.view) === key)?.id ?? null
	);
}

/** The Workspace communication panel's Issue views, in navigation order. */
export type WorkspacePanelView = "mine" | "all" | "closed";

/** How many Issues one panel page loads; more come from the server cursor. */
export const workspacePanelPageSize = 20;

/**
 * The stable cursor-bucket key for one loaded panel page: the selected view and search plus the page's Issue
 * ids and next cursor, so a refresh that returns the same rows keeps the extra pages loaded under it.
 */
export function workspacePanelCursorKey(
	view: WorkspacePanelView,
	q: string,
	page: { issues: readonly { id: string }[]; next?: string },
): string {
	return cursorPageKey(
		`${view}\n${q.trim()}`,
		page.issues.map((issue) => issue.id),
		page.next,
	);
}

/** The panel views; "mine" is the default landing view. */
export const workspacePanelViews: {
	value: WorkspacePanelView;
	label: () => string;
}[] = [
	{ value: "mine", label: m.workspace_panel_mine },
	{ value: "all", label: m.workspace_panel_all },
	{ value: "closed", label: m.workspace_panel_closed },
];

/** The panel state the `panel` and `panelQ` search params select. */
export type WorkspacePanelSearch = {
	panel?: WorkspacePanelView;
	panelQ?: string;
};

/** Reads the panel view and search from the URL. */
export function parseWorkspacePanel(
	search: Record<string, unknown>,
): WorkspacePanelSearch {
	const panel = oneOf(search.panel, ["mine", "all", "closed"] as const);
	const panelQ = textParam(search.panelQ);
	return {
		...(panel && panel !== "mine" ? { panel } : {}),
		...(panelQ ? { panelQ } : {}),
	};
}

/** The panel search params that differ from the defaults, so the URL stays clean. */
export function workspacePanelSearch(
	view: WorkspacePanelView,
	q: string,
): WorkspacePanelSearch {
	const text = q.trim();
	return {
		...(view !== "mine" ? { panel: view } : {}),
		...(text ? { panelQ: text } : {}),
	};
}

/** The panel view a URL selects, defaulting to "mine". */
export function resolveWorkspacePanel(
	search: Pick<WorkspacePanelSearch, "panel">,
): WorkspacePanelView {
	return search.panel ?? "mine";
}

/** The server query behind one panel view: filters and search run before paging. */
export type PanelIssueQuery = {
	related?: "me";
	status?: IssueStatus;
	q?: string;
	cursor?: string;
	limit?: number;
};

/** Builds the Issue list query for the selected panel view, search text and page. */
export function panelIssueQuery(
	view: WorkspacePanelView,
	q: string,
	cursor?: string,
	limit?: number,
): PanelIssueQuery {
	const text = q.trim();
	return {
		...(view === "mine" ? { related: "me" as const } : {}),
		...(view === "closed" ? { status: "closed" as const } : {}),
		...(text ? { q: text } : {}),
		...(cursor ? { cursor } : {}),
		...(limit !== undefined ? { limit } : {}),
	};
}

/** The per-viewer facts person filtering needs: the current User and the Agents they sponsor. */
export type IssuePersonContext = {
	currentUserId: string;
	myAgentIds: string[];
};

/** The loaded Issue summaries that match the view's Status, person and text filters. */
export function filterIssues(
	issues: IssueListSummary[],
	view: IssueView,
	context: IssuePersonContext,
): IssueListSummary[] {
	const q = view.q.toLowerCase();
	const number = /^#?(\d+)$/.exec(q.trim());
	return issues.filter((issue) => {
		if (view.statuses !== undefined && !view.statuses.includes(issue.status))
			return false;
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
				(number !== null && issue.number === Number(number[1])) ||
				issue.title.toLowerCase().includes(q) ||
				issue.body.toLowerCase().includes(q)
			)
		)
			return false;
		return true;
	});
}

const time = (value: Date | string) => new Date(value).getTime();

/** The Issues in the view's order: most recently updated or created first. */
export function orderIssues(
	issues: IssueListSummary[],
	order: IssueOrdering,
): IssueListSummary[] {
	return [...issues].sort((a, b) => {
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
	members: WorkspaceMember[];
};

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
		return issueStatuses
			.map((status) =>
				named(
					`status:${status}`,
					statusLabels[status](),
					issues.filter((issue) => issue.status === status),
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
