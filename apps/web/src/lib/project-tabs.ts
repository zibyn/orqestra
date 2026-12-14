import { m } from "#/paraglide/messages";

/** The Project page's content tabs, in navigation order. Settings is a separate view. */
export const contentTabs = [
	{ value: "overview", label: m.project_overview },
	{ value: "issues", label: m.project_tab_issues },
	{ value: "brief", label: m.project_tab_brief },
	{ value: "chats", label: m.project_tab_chats },
	{ value: "activity", label: m.project_tab_activity },
	{ value: "files", label: m.project_tab_files },
] as const;

export type ContentTab = (typeof contentTabs)[number]["value"];
