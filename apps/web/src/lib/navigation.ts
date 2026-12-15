import { m } from "#/paraglide/messages";

/** The Project fields a navigation jump needs. */
export type NavigationProject = {
	id: string;
	name: string;
};

/** One jump into a Project page, with the search that lands on it. */
export type ProjectJump = {
	id: string;
	projectId: string;
	label: string;
	keywords: string;
	search: { tab: "overview" };
};

/** The single command-menu entry for a Project: it opens the Project Overview. */
export function projectJump(project: NavigationProject): ProjectJump {
	return {
		id: project.id,
		projectId: project.id,
		label: project.name,
		keywords: `${project.name} ${project.id}`,
		search: { tab: "overview" },
	};
}

/** Every Project's single entry, for the command menu outside a Project. */
export function allProjectJumps(projects: NavigationProject[]): ProjectJump[] {
	return projects.map(projectJump);
}

/** A context action the command menu offers inside a Project. */
export type ProjectQuickAction = {
	id: "new-issue" | "project-settings";
	label: string;
	keywords: string;
	/** The Project page the action opens; absent for an action the caller runs in place. */
	search?: { tab: "settings" };
};

/** The Project's context actions: creating an Issue when the User may write, and opening Settings. */
export function projectQuickActions(
	project: NavigationProject,
	{ canWrite }: { canWrite: boolean },
): ProjectQuickAction[] {
	return [
		...(canWrite
			? [
					{
						id: "new-issue" as const,
						label: m.issue_new(),
						keywords: `${project.name} new issue`,
					},
				]
			: []),
		{
			id: "project-settings",
			label: m.command_project_settings(),
			keywords: `${project.name} settings project`,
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
		| "/projects"
		| "/library"
		| "/tasks"
		| "/memory"
		| "/connections"
		| "/";
};

/** The global navigation commands, in menu order. */
export function navigationActions(): NavigationAction[] {
	return [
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
			id: "go-projects",
			label: m.sidebar_all_projects(),
			keywords: "projects all projects",
			route: "/projects",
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
			label: m.new_conversation(),
			keywords: "new conversation chat",
			route: "/",
		},
	];
}
