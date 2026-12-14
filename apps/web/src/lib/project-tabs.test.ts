import { describe, expect, it } from "vitest";
import { m } from "#/paraglide/messages";
import { contentTabs } from "./project-tabs";

describe("contentTabs", () => {
	it("lists the Project content tabs in order with their labels", () => {
		expect(contentTabs.map((tab) => tab.value)).toEqual([
			"overview",
			"issues",
			"brief",
			"chats",
			"activity",
			"files",
		]);
		expect(contentTabs.map((tab) => tab.label())).toEqual([
			m.project_overview(),
			m.project_tab_issues(),
			m.project_tab_brief(),
			m.project_tab_chats(),
			m.project_tab_activity(),
			m.project_tab_files(),
		]);
	});
});
