import { describe, expect, it } from "vitest";
import { m } from "#/paraglide/messages";
import { allProjectJumps, projectJumps } from "./navigation";

const project = { id: "project-1", name: "Paper reproduction" };

describe("projectJumps", () => {
	it("jumps to every Project content tab, Settings, Templates and Agents", () => {
		const jumps = projectJumps(project);
		expect(
			jumps.map((jump) => [
				jump.search.tab,
				jump.search.context,
				jump.search.section,
				jump.label,
			]),
		).toEqual([
			["overview", undefined, undefined, m.project_overview()],
			["issues", undefined, undefined, m.project_tab_issues()],
			["context", "brief", undefined, m.project_tab_context()],
			["activity", undefined, undefined, m.project_tab_activity()],
			["settings", undefined, "general", m.project_settings()],
			["settings", undefined, "templates", m.project_settings_templates()],
			["settings", undefined, "agents", m.project_settings_agents()],
		]);
		expect(new Set(jumps.map((jump) => jump.id)).size).toBe(jumps.length);
		expect(jumps.every((jump) => jump.projectId === project.id)).toBe(true);
	});

	it("prefixes labels with the Project name for the global menu", () => {
		const jumps = projectJumps(project, { withProjectName: true });
		expect(jumps[0]?.label).toBe(`${project.name} · ${m.project_overview()}`);
		expect(jumps.every((jump) => jump.label.includes(project.name))).toBe(true);
		expect(jumps.every((jump) => jump.keywords.includes(project.name))).toBe(
			true,
		);
	});
});

describe("allProjectJumps", () => {
	it("lists every Project's jumps with unique ids", () => {
		const other = { id: "project-2", name: "Writing" };
		const jumps = allProjectJumps([project, other]);
		expect(jumps).toHaveLength(
			projectJumps(project).length + projectJumps(other).length,
		);
		expect(new Set(jumps.map((jump) => jump.id)).size).toBe(jumps.length);
		expect(
			jumps.some((jump) =>
				jump.label.includes(`${other.name} · ${m.project_overview()}`),
			),
		).toBe(true);
	});
});
