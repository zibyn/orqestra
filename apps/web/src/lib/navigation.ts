import { m } from "#/paraglide/messages";

/** The Workspace fields a navigation jump needs. */
export type NavigationWorkspace = {
	id: string;
	name: string;
};

/** One jump into a Workspace page, with the search that lands on it. */
export type WorkspaceJump = {
	id: string;
	workspaceId: string;
	label: string;
	keywords: string;
	search: { tab: "overview" };
};

/** The single command-menu entry for a Workspace: it opens the Workspace Overview. */
export function workspaceJump(workspace: NavigationWorkspace): WorkspaceJump {
	return {
		id: workspace.id,
		workspaceId: workspace.id,
		label: workspace.name,
		keywords: `${workspace.name} ${workspace.id}`,
		search: { tab: "overview" },
	};
}

/** Every Workspace's single entry, for the command menu outside a Workspace. */
export function allWorkspaceJumps(
	workspaces: NavigationWorkspace[],
): WorkspaceJump[] {
	return workspaces.map(workspaceJump);
}

/** A context action the command menu offers inside a Workspace. */
export type WorkspaceQuickAction = {
	id: "new-issue" | "workspace-settings";
	label: string;
	keywords: string;
	/** The Workspace page the action opens; absent for an action the caller runs in place. */
	search?: { tab: "settings" };
};

/** The Workspace's context actions: creating an Issue when the User may write, and opening Settings. */
export function workspaceQuickActions(
	workspace: NavigationWorkspace,
	{ canWrite }: { canWrite: boolean },
): WorkspaceQuickAction[] {
	return [
		...(canWrite
			? [
					{
						id: "new-issue" as const,
						label: m.issue_new(),
						keywords: `${workspace.name} new issue`,
					},
				]
			: []),
		{
			id: "workspace-settings",
			label: m.command_workspace_settings(),
			keywords: `${workspace.name} settings workspace`,
			search: { tab: "settings" },
		},
	];
}

/** A global navigation command in the command menu. */
export type NavigationAction = {
	id: string;
	label: string;
	keywords: string;
	route:
		| "/inbox"
		| "/my-work"
		| "/agents"
		| "/workspaces"
		| "/library"
		| "/tasks"
		| "/memory"
		| "/connections"
		| "/";
	search?: { compose: true };
};

/** The global navigation commands, in menu order. */
export function navigationActions(): NavigationAction[] {
	return [
		{
			id: "go-workbench",
			label: m.workbench_page(),
			keywords: "workbench home",
			route: "/",
		},
		{
			id: "go-inbox",
			label: m.inbox_page(),
			keywords: "inbox",
			route: "/inbox",
		},
		{
			id: "go-my-work",
			label: m.my_work_page(),
			keywords: "my work",
			route: "/my-work",
		},
		{
			id: "go-agents",
			label: m.agents_page(),
			keywords: "agents",
			route: "/agents",
		},
		{
			id: "go-workspaces",
			label: m.sidebar_all_workspaces(),
			keywords: "workspaces all workspaces",
			route: "/workspaces",
		},
		{
			id: "go-library",
			label: m.library_page(),
			keywords: "library",
			route: "/library",
		},
		{
			id: "go-tasks",
			label: m.tasks_page(),
			keywords: "tasks scheduled tasks",
			route: "/tasks",
		},
		{
			id: "go-memory",
			label: m.memory_page(),
			keywords: "memory",
			route: "/memory",
		},
		{
			id: "go-connections",
			label: m.connections_page(),
			keywords: "connections",
			route: "/connections",
		},
		{
			id: "new-conversation",
			label: m.new_conversation_action(),
			keywords: "new conversation chat",
			route: "/",
			search: { compose: true },
		},
	];
}
