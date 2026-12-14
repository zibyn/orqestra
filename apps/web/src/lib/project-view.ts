import { m } from "#/paraglide/messages";
import type {
	IssueListSummary,
	IssuePriority,
	ProjectMember,
	ProjectStatus,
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
	priority: IssuePriority | null;
	person: IssuePersonFilter;
	q: string;
	display: IssueDisplayProperty[];
};

/** The non-default Issue view params written to the URL. */
export type IssueViewSearch = {
	view?: IssueViewMode;
	group?: IssueGrouping;
	order?: IssueOrdering;
	type?: string;
	status?: string;
	priority?: IssuePriority;
	person?: IssuePersonFilter;
	q?: string;
	display?: string;
};

/** The row properties Display options offers, in the order rows show them. */
export const issueDisplayProperties: IssueDisplayProperty[] = [
	"status",
	"priority",
	"participants",
	"links",
	"updated",
];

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

/** Reads the Issue view params, falling back for absent or invalid values. */
export function parseIssueView(search: Record<string, unknown>): IssueView {
	const rawDisplay =
		typeof search.display === "string" ? search.display : undefined;
	const display = displayParam(rawDisplay);
	return {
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
}

/** The Issue view params that differ from the defaults, so the URL stays clean. */
export function issueViewSearch(view: IssueView): IssueViewSearch {
	const search: IssueViewSearch = {};
	if (view.view !== issueViewDefaults.view) search.view = view.view;
	if (view.group !== issueViewDefaults.group) search.group = view.group;
	if (view.order !== issueViewDefaults.order) search.order = view.order;
	if (view.type) search.type = view.type;
	if (view.status) search.status = view.status;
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

/** The Project facts grouping names need. */
export type IssueGroupContext = {
	statuses: ProjectStatus[];
	members: ProjectMember[];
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
	for (const projectMember of context.members) {
		const key = `person:${projectMember.actorKind}:${projectMember.actorId}`;
		const items = buckets.get(key);
		if (!items) continue;
		sections.push(
			named(
				key,
				memberName(
					context.members,
					projectMember.actorKind,
					projectMember.actorId,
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
