import { describe, expect, it } from "vitest";
import { m } from "#/paraglide/messages";
import {
	contentTabs,
	contextTabs,
	parseWorkspaceTab,
	resolveWorkspaceTab,
} from "./workspace-tabs";

describe("contentTabs", () => {
	it("lists the Workspace content tabs in order with their labels", () => {
		expect(contentTabs.map((tab) => tab.value)).toEqual([
			"overview",
			"issues",
			"workspace",
			"context",
			"activity",
		]);
		expect(contentTabs.map((tab) => tab.label())).toEqual([
			m.workspace_overview(),
			m.workspace_tab_issues(),
			m.workspace_tab_workspace(),
			m.workspace_tab_context(),
			m.workspace_tab_activity(),
		]);
	});
});

describe("contextTabs", () => {
	it("lists the 资料 sub-views in order with their labels", () => {
		expect(contextTabs.map((tab) => tab.value)).toEqual(["brief", "files"]);
		expect(contextTabs.map((tab) => tab.label())).toEqual([
			m.workspace_tab_context_brief(),
			m.workspace_tab_context_files(),
		]);
	});
});

describe("parseWorkspaceTab", () => {
	it("resolves no tab or an unknown tab to Overview", () => {
		expect(resolveWorkspaceTab(parseWorkspaceTab({}))).toBe("overview");
		expect(resolveWorkspaceTab(parseWorkspaceTab({ tab: "unknown" }))).toBe(
			"overview",
		);
	});

	it("keeps the content tabs and parses the 资料 sub-tab, defaulting to brief", () => {
		expect(parseWorkspaceTab({ tab: "issues" })).toEqual({ tab: "issues" });
		expect(parseWorkspaceTab({ tab: "workspace" })).toEqual({
			tab: "workspace",
		});
		expect(parseWorkspaceTab({ tab: "activity" })).toEqual({ tab: "activity" });
		expect(parseWorkspaceTab({ tab: "context" })).toEqual({
			tab: "context",
			context: "brief",
		});
		expect(parseWorkspaceTab({ tab: "context", context: "files" })).toEqual({
			tab: "context",
			context: "files",
		});
		expect(parseWorkspaceTab({ tab: "context", context: "nope" })).toEqual({
			tab: "context",
			context: "brief",
		});
	});

	it("maps legacy brief/files/chats links onto the new tabs", () => {
		expect(parseWorkspaceTab({ tab: "brief" })).toEqual({
			tab: "context",
			context: "brief",
		});
		expect(parseWorkspaceTab({ tab: "files" })).toEqual({
			tab: "context",
			context: "files",
		});
		expect(parseWorkspaceTab({ tab: "chats" })).toEqual({ tab: "overview" });
		expect(parseWorkspaceTab({ tab: "conversations" })).toEqual({
			tab: "overview",
		});
		expect(parseWorkspaceTab({ tab: "issues", context: "files" })).toEqual({
			tab: "issues",
		});
	});

	it("keeps the legacy Settings links", () => {
		expect(parseWorkspaceTab({ tab: "members" })).toEqual({
			tab: "settings",
			section: "members",
		});
		expect(parseWorkspaceTab({ tab: "statuses" })).toEqual({});
		expect(parseWorkspaceTab({ tab: "settings", section: "brief" })).toEqual({
			tab: "context",
			context: "brief",
		});
		expect(
			parseWorkspaceTab({ tab: "settings", section: "templates" }),
		).toEqual({
			tab: "settings",
			section: "templates",
		});
		expect(parseWorkspaceTab({ tab: "settings" })).toEqual({ tab: "settings" });
	});
});
