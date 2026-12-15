import {
	type ContentTab,
	type ContextTab,
	contentTabs,
} from "#/lib/project-tabs";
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
	search: {
		tab: ContentTab | "settings";
		context?: ContextTab;
		section?: "general" | "templates" | "agents";
	};
};

const settingsJumps = [
	{
		key: "settings",
		section: "general",
		label: m.project_settings,
		keywords: "settings general",
	},
	{
		key: "templates",
		section: "templates",
		label: m.project_settings_templates,
		keywords: "settings templates",
	},
	{
		key: "agents",
		section: "agents",
		label: m.project_settings_agents,
		keywords: "settings agents",
	},
] as const;

/**
 * The Project page jumps for one Project: its content tabs, then Settings, Templates and Agents.
 * The global menu prefixes each label with the Project name so several Projects' jumps read apart.
 */
export function projectJumps(
	project: NavigationProject,
	{ withProjectName = false }: { withProjectName?: boolean } = {},
): ProjectJump[] {
	const label = (text: string) =>
		withProjectName ? `${project.name} · ${text}` : text;
	const keywords = (extra: string) => `${project.name} ${project.id} ${extra}`;
	return [
		...contentTabs.map((tab) => ({
			id: `${project.id}-${tab.value}`,
			projectId: project.id,
			label: label(tab.label()),
			keywords: keywords(tab.value),
			search: {
				tab: tab.value,
				...(tab.value === "context" ? { context: "brief" as const } : {}),
				section: undefined,
			},
		})),
		...settingsJumps.map(
			(jump): ProjectJump => ({
				id: `${project.id}-${jump.key}`,
				projectId: project.id,
				label: label(jump.label()),
				keywords: keywords(jump.keywords),
				search: { tab: "settings", section: jump.section },
			}),
		),
	];
}

/** Every Project's jumps, for the command menu outside a Project. */
export function allProjectJumps(projects: NavigationProject[]): ProjectJump[] {
	return projects.flatMap((project) =>
		projectJumps(project, { withProjectName: true }),
	);
}
