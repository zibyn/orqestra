import { m } from "#/paraglide/messages";

/** The Project page's content tabs, in navigation order. Settings is a separate view. */
export const contentTabs = [
	{ value: "overview", label: m.project_overview },
	{ value: "issues", label: m.project_tab_issues },
	{ value: "context", label: m.project_tab_context },
	{ value: "activity", label: m.project_tab_activity },
] as const;

export type ContentTab = (typeof contentTabs)[number]["value"];

/** The 资料 tab's sub-views, in navigation order. */
export const contextTabs = [
	{ value: "brief", label: m.project_tab_context_brief },
	{ value: "files", label: m.project_tab_context_files },
] as const;

export type ContextTab = (typeof contextTabs)[number]["value"];

/** The Project page's views: the four content tabs plus Settings. */
export type ProjectTab = ContentTab | "settings";

/** The Project page state the `tab`, `context` and `section` search params select. */
export type ProjectTabSearch = {
	tab?: ProjectTab;
	context?: ContextTab;
	section?: string;
};

const isContextTab = (value: unknown): value is ContextTab =>
	value === "brief" || value === "files";

/** Reads the Project page's search params. */
export function parseProjectTab(
	search: Record<string, unknown>,
): ProjectTabSearch {
	const value = typeof search.tab === "string" ? search.tab : undefined;
	if (value === "members") return { tab: "settings", section: "members" };
	if (value === "statuses") return { tab: "settings", section: "statuses" };
	if (value === "settings") {
		if (search.section === "brief") return { tab: "context", context: "brief" };
		return typeof search.section === "string"
			? { tab: "settings", section: search.section }
			: { tab: "settings" };
	}
	if (value === "conversations" || value === "chats")
		return { tab: "overview" };
	if (value === "brief") return { tab: "context", context: "brief" };
	if (value === "files") return { tab: "context", context: "files" };
	if (value === "context")
		return {
			tab: "context",
			context: isContextTab(search.context) ? search.context : "brief",
		};
	if (value === "overview" || value === "issues" || value === "activity")
		return { tab: value };
	return {};
}

/** The Project view to show: the URL's tab, or Overview when it names none. */
export function resolveProjectTab(
	search: Pick<ProjectTabSearch, "tab">,
): ProjectTab {
	return search.tab ?? "overview";
}
