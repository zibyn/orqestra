import { describe, expect, it } from "vitest";
import { m } from "#/paraglide/messages";
import {
	allProjectJumps,
	navigationActions,
	projectQuickActions,
} from "./navigation";

const project = { id: "project-1", name: "Paper reproduction" };
const other = { id: "project-2", name: "Writing" };

describe("allProjectJumps", () => {
	it("lists one Overview entry per Project with unique ids", () => {
		const jumps = allProjectJumps([project, other]);

		expect(jumps).toHaveLength(2);
		expect(
			jumps.map((jump) => ({
				id: jump.id,
				projectId: jump.projectId,
				label: jump.label,
				search: jump.search,
			})),
		).toEqual([
			{
				id: project.id,
				projectId: project.id,
				label: project.name,
				search: { tab: "overview" },
			},
			{
				id: other.id,
				projectId: other.id,
				label: other.name,
				search: { tab: "overview" },
			},
		]);
		expect(new Set(jumps.map((jump) => jump.id)).size).toBe(jumps.length);
	});
});

describe("projectQuickActions", () => {
	it("offers New issue and Project settings without per-tab entries", () => {
		const actions = projectQuickActions(project, { canWrite: true });

		expect(
			actions.map((action) => ({
				id: action.id,
				label: action.label,
				search: action.search,
			})),
		).toEqual([
			{ id: "new-issue", label: m.issue_new(), search: undefined },
			{
				id: "project-settings",
				label: m.command_project_settings(),
				search: { tab: "settings" },
			},
		]);
		for (const action of actions) {
			expect(action.keywords).toContain(project.name);
			expect(action.keywords).not.toMatch(/brief|chats|files|templates/);
		}
	});

	it("leaves out New issue when the User cannot write", () => {
		expect(
			projectQuickActions(project, { canWrite: false }).map(
				(action) => action.id,
			),
		).toEqual(["project-settings"]);
	});
});

describe("navigationActions", () => {
	it("keeps the nine global commands in order", () => {
		expect(
			navigationActions().map((action) => ({
				id: action.id,
				label: action.label,
				route: action.route,
			})),
		).toEqual([
			{ id: "go-inbox", label: m.inbox_page(), route: "/inbox" },
			{ id: "go-my-work", label: m.my_work_page(), route: "/my-work" },
			{ id: "go-agents", label: m.agents_page(), route: "/agents" },
			{
				id: "go-projects",
				label: m.sidebar_all_projects(),
				route: "/projects",
			},
			{ id: "go-library", label: m.library_page(), route: "/library" },
			{ id: "go-tasks", label: m.tasks_page(), route: "/tasks" },
			{ id: "go-memory", label: m.memory_page(), route: "/memory" },
			{
				id: "go-connections",
				label: m.connections_page(),
				route: "/connections",
			},
			{
				id: "new-conversation",
				label: m.new_conversation(),
				route: "/",
			},
		]);
	});
});
