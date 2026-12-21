import { describe, expect, it } from "vitest";
import { m } from "#/paraglide/messages";
import {
	allWorkspaceJumps,
	navigationActions,
	workspaceQuickActions,
} from "./navigation";

const workspace = { id: "workspace-1", name: "Paper reproduction" };
const other = { id: "workspace-2", name: "Writing" };

describe("allWorkspaceJumps", () => {
	it("lists one Overview entry per Workspace with unique ids", () => {
		const jumps = allWorkspaceJumps([workspace, other]);

		expect(jumps).toHaveLength(2);
		expect(
			jumps.map((jump) => ({
				id: jump.id,
				workspaceId: jump.workspaceId,
				label: jump.label,
				search: jump.search,
			})),
		).toEqual([
			{
				id: workspace.id,
				workspaceId: workspace.id,
				label: workspace.name,
				search: { tab: "overview" },
			},
			{
				id: other.id,
				workspaceId: other.id,
				label: other.name,
				search: { tab: "overview" },
			},
		]);
		expect(new Set(jumps.map((jump) => jump.id)).size).toBe(jumps.length);
	});
});

describe("workspaceQuickActions", () => {
	it("offers New issue and Workspace settings without per-tab entries", () => {
		const actions = workspaceQuickActions(workspace, { canWrite: true });

		expect(
			actions.map((action) => ({
				id: action.id,
				label: action.label,
				search: action.search,
			})),
		).toEqual([
			{ id: "new-issue", label: m.issue_new(), search: undefined },
			{
				id: "workspace-settings",
				label: m.command_workspace_settings(),
				search: { tab: "settings" },
			},
		]);
		for (const action of actions) {
			expect(action.keywords).toContain(workspace.name);
			expect(action.keywords).not.toMatch(/brief|chats|files|templates/);
		}
	});

	it("leaves out New issue when the User cannot write", () => {
		expect(
			workspaceQuickActions(workspace, { canWrite: false }).map(
				(action) => action.id,
			),
		).toEqual(["workspace-settings"]);
	});
});

describe("navigationActions", () => {
	it("keeps the global commands in order, with Workbench and a personal conversation entry", () => {
		expect(
			navigationActions().map((action) => ({
				id: action.id,
				label: action.label,
				route: action.route,
				search: action.search,
			})),
		).toEqual([
			{
				id: "go-workbench",
				label: m.workbench_page(),
				route: "/",
				search: undefined,
			},
			{
				id: "go-inbox",
				label: m.inbox_page(),
				route: "/inbox",
				search: undefined,
			},
			{
				id: "go-my-work",
				label: m.my_work_page(),
				route: "/my-work",
				search: undefined,
			},
			{
				id: "go-agents",
				label: m.agents_page(),
				route: "/agents",
				search: undefined,
			},
			{
				id: "go-workspaces",
				label: m.sidebar_all_workspaces(),
				route: "/workspaces",
				search: undefined,
			},
			{
				id: "go-library",
				label: m.library_page(),
				route: "/library",
				search: undefined,
			},
			{
				id: "go-tasks",
				label: m.tasks_page(),
				route: "/tasks",
				search: undefined,
			},
			{
				id: "go-memory",
				label: m.memory_page(),
				route: "/memory",
				search: undefined,
			},
			{
				id: "go-connections",
				label: m.connections_page(),
				route: "/connections",
				search: undefined,
			},
			{
				id: "new-conversation",
				label: m.new_conversation_action(),
				route: "/",
				search: { compose: true },
			},
		]);
	});
});
