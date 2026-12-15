import { describe, expect, it } from "vitest";
import { m } from "#/paraglide/messages";
import {
	contentTabs,
	contextTabs,
	parseProjectTab,
	resolveProjectTab,
} from "./project-tabs";

describe("contentTabs", () => {
	it("lists the Project content tabs in order with their labels", () => {
		expect(contentTabs.map((tab) => tab.value)).toEqual([
			"overview",
			"issues",
			"context",
			"activity",
		]);
		expect(contentTabs.map((tab) => tab.label())).toEqual([
			m.project_overview(),
			m.project_tab_issues(),
			m.project_tab_context(),
			m.project_tab_activity(),
		]);
	});
});

describe("contextTabs", () => {
	it("lists the 资料 sub-views in order with their labels", () => {
		expect(contextTabs.map((tab) => tab.value)).toEqual(["brief", "files"]);
		expect(contextTabs.map((tab) => tab.label())).toEqual([
			m.project_tab_context_brief(),
			m.project_tab_context_files(),
		]);
	});
});

describe("parseProjectTab", () => {
	it("resolves no tab or an unknown tab to Overview", () => {
		expect(resolveProjectTab(parseProjectTab({}))).toBe("overview");
		expect(resolveProjectTab(parseProjectTab({ tab: "unknown" }))).toBe(
			"overview",
		);
	});

	it("keeps the content tabs and parses the 资料 sub-tab, defaulting to brief", () => {
		expect(parseProjectTab({ tab: "issues" })).toEqual({ tab: "issues" });
		expect(parseProjectTab({ tab: "activity" })).toEqual({ tab: "activity" });
		expect(parseProjectTab({ tab: "context" })).toEqual({
			tab: "context",
			context: "brief",
		});
		expect(parseProjectTab({ tab: "context", context: "files" })).toEqual({
			tab: "context",
			context: "files",
		});
		expect(parseProjectTab({ tab: "context", context: "nope" })).toEqual({
			tab: "context",
			context: "brief",
		});
	});

	it("maps legacy brief/files/chats links onto the new tabs", () => {
		expect(parseProjectTab({ tab: "brief" })).toEqual({
			tab: "context",
			context: "brief",
		});
		expect(parseProjectTab({ tab: "files" })).toEqual({
			tab: "context",
			context: "files",
		});
		expect(parseProjectTab({ tab: "chats" })).toEqual({ tab: "overview" });
		expect(parseProjectTab({ tab: "conversations" })).toEqual({
			tab: "overview",
		});
		expect(parseProjectTab({ tab: "issues", context: "files" })).toEqual({
			tab: "issues",
		});
	});

	it("keeps the legacy Settings links", () => {
		expect(parseProjectTab({ tab: "members" })).toEqual({
			tab: "settings",
			section: "members",
		});
		expect(parseProjectTab({ tab: "statuses" })).toEqual({
			tab: "settings",
			section: "statuses",
		});
		expect(parseProjectTab({ tab: "settings", section: "brief" })).toEqual({
			tab: "context",
			context: "brief",
		});
		expect(parseProjectTab({ tab: "settings", section: "templates" })).toEqual({
			tab: "settings",
			section: "templates",
		});
		expect(parseProjectTab({ tab: "settings" })).toEqual({ tab: "settings" });
	});
});
