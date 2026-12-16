import { Link, useMatches } from "@tanstack/react-router";
import {
	Breadcrumb,
	BreadcrumbItem,
	BreadcrumbLink,
	BreadcrumbList,
	BreadcrumbPage,
	BreadcrumbSeparator,
} from "#/components/ui/breadcrumb";
import { m } from "#/paraglide/messages";

type WorkspaceSummary = { id: string; name: string };

const sectionLabels: Record<string, () => string> = {
	"/_app/inbox": m.sidebar_group_work,
	"/_app/my-work": m.sidebar_group_work,
	"/_app/agents": m.sidebar_group_work,
	"/_app/library": m.sidebar_group_tools,
	"/_app/tasks": m.sidebar_group_tools,
	"/_app/memory": m.sidebar_group_tools,
	"/_app/connections": m.sidebar_group_tools,
	"/_app/usage": m.sidebar_group_tools,
	"/_app/workspaces": m.workspaces,
	"/_app/": m.conversations,
};

const pageLabels: Record<string, () => string> = {
	"/_app/inbox": m.inbox_page,
	"/_app/my-work": m.my_work_page,
	"/_app/agents": m.agents_page,
	"/_app/library": m.library_page,
	"/_app/tasks": m.tasks_page,
	"/_app/memory": m.memory_page,
	"/_app/connections": m.connections_page,
	"/_app/usage": m.usage_page,
	"/_app/workspaces": m.sidebar_all_workspaces,
	"/_app/": m.new_conversation,
};

/**
 * The shell's top-bar breadcrumb, driven by the active route matches: the one place every page's location
 * (Workspaces, a Workspace, an Issue, a Conversation or a global page) is shown, outside the page's own scroll.
 */
export function AppBreadcrumbs() {
	const matches = useMatches();
	const workspaceMatch = matches.find(
		(match) => match.routeId === "/_app/workspaces_/$workspaceId",
	);
	const issueMatch = matches.find(
		(match) =>
			match.routeId === "/_app/workspaces_/$workspaceId/issues/$issueId",
	);
	const conversationMatch = matches.find(
		(match) => match.routeId === "/_app/c/$conversationId",
	);
	const current = matches.at(-1);

	if (workspaceMatch) {
		const workspace = (
			workspaceMatch.loaderData as { workspace?: WorkspaceSummary } | undefined
		)?.workspace;
		const tab = (workspaceMatch.search as { tab?: string } | undefined)?.tab;
		if (!workspace) return null;
		if (issueMatch) {
			const issue = (
				issueMatch.loaderData as
					| { detail?: { issue?: { number: number; title: string } } }
					| undefined
			)?.detail?.issue;
			return (
				<Breadcrumb className="min-w-0">
					<BreadcrumbList className="flex-nowrap">
						<BreadcrumbItem className="hidden shrink-0 sm:inline-flex">
							<BreadcrumbLink render={<Link to="/workspaces" />}>
								{m.workspaces()}
							</BreadcrumbLink>
						</BreadcrumbItem>
						<BreadcrumbSeparator className="hidden sm:block" />
						<BreadcrumbItem className="min-w-0">
							<BreadcrumbLink
								className="block truncate"
								render={
									<Link
										to="/workspaces/$workspaceId"
										params={{ workspaceId: workspace.id }}
										search={{ tab: "issues" }}
									/>
								}
							>
								{workspace.name}
							</BreadcrumbLink>
						</BreadcrumbItem>
						<BreadcrumbSeparator />
						<BreadcrumbItem className="hidden shrink-0 sm:inline-flex">
							<BreadcrumbLink
								render={
									<Link
										to="/workspaces/$workspaceId"
										params={{ workspaceId: workspace.id }}
										search={{ tab: "issues" }}
									/>
								}
							>
								{m.workspace_tab_issues()}
							</BreadcrumbLink>
						</BreadcrumbItem>
						<BreadcrumbSeparator className="hidden sm:block" />
						<BreadcrumbItem className="min-w-0">
							<BreadcrumbPage className="truncate">
								{issue
									? `#${issue.number} — ${issue.title || m.untitled_conversation()}`
									: m.workspace_tab_issues()}
							</BreadcrumbPage>
						</BreadcrumbItem>
					</BreadcrumbList>
				</Breadcrumb>
			);
		}
		return (
			<Breadcrumb className="min-w-0">
				<BreadcrumbList className="flex-nowrap">
					<BreadcrumbItem className="hidden shrink-0 sm:inline-flex">
						<BreadcrumbLink render={<Link to="/workspaces" />}>
							{m.workspaces()}
						</BreadcrumbLink>
					</BreadcrumbItem>
					<BreadcrumbSeparator className="hidden sm:block" />
					<BreadcrumbItem className="min-w-0">
						{tab === "settings" ? (
							<BreadcrumbLink
								className="block truncate"
								render={
									<Link
										to="/workspaces/$workspaceId"
										params={{ workspaceId: workspace.id }}
									/>
								}
							>
								{workspace.name}
							</BreadcrumbLink>
						) : (
							<BreadcrumbPage className="truncate">
								{workspace.name}
							</BreadcrumbPage>
						)}
					</BreadcrumbItem>
					{tab === "settings" && (
						<>
							<BreadcrumbSeparator />
							<BreadcrumbItem className="shrink-0">
								<BreadcrumbPage>{m.workspace_settings()}</BreadcrumbPage>
							</BreadcrumbItem>
						</>
					)}
				</BreadcrumbList>
			</Breadcrumb>
		);
	}

	if (conversationMatch) {
		const title = (
			conversationMatch.loaderData as { title?: string | null } | undefined
		)?.title;
		return (
			<Breadcrumb className="min-w-0">
				<BreadcrumbList className="flex-nowrap">
					<BreadcrumbItem className="hidden shrink-0 sm:inline-flex">
						<span>{m.conversations()}</span>
					</BreadcrumbItem>
					<BreadcrumbSeparator className="hidden sm:block" />
					<BreadcrumbItem className="min-w-0">
						<BreadcrumbPage className="truncate">
							{title || m.untitled_conversation()}
						</BreadcrumbPage>
					</BreadcrumbItem>
				</BreadcrumbList>
			</Breadcrumb>
		);
	}

	if (!current) return null;
	const routeId = current.routeId;
	const section = sectionLabels[routeId];
	const page = pageLabels[routeId];
	if (!section || !page) return null;
	return (
		<Breadcrumb className="min-w-0">
			<BreadcrumbList className="flex-nowrap">
				<BreadcrumbItem className="hidden shrink-0 sm:inline-flex">
					<span>{section()}</span>
				</BreadcrumbItem>
				<BreadcrumbSeparator className="hidden sm:block" />
				<BreadcrumbItem className="min-w-0">
					<BreadcrumbPage className="truncate">{page()}</BreadcrumbPage>
				</BreadcrumbItem>
			</BreadcrumbList>
		</Breadcrumb>
	);
}
