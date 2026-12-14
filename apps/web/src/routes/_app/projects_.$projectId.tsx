import {
	createFileRoute,
	getRouteApi,
	Link,
	notFound,
	Outlet,
	useNavigate,
	useRouter,
	useRouterState,
} from "@tanstack/react-router";
import { ClipboardListIcon, PlusIcon, SettingsIcon } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useCommandMenu } from "#/components/CommandMenu";
import { IssueBoard } from "#/components/IssueBoard";
import { IssueDisplayOptions } from "#/components/IssueDisplayOptions";
import { IssueFilters } from "#/components/IssueFilters";
import { IssueList } from "#/components/IssueList";
import { LibraryFiles } from "#/components/LibraryFiles";
import { NewIssueDialog } from "#/components/NewIssueDialog";
import { ProjectActivity } from "#/components/ProjectActivity";
import { ProjectBriefPage } from "#/components/ProjectBriefPage";
import { ProjectOverview } from "#/components/ProjectOverview";
import {
	ProjectSettings,
	type SettingsSection,
	settingsSections,
} from "#/components/ProjectSettings";
import { Alert, AlertDescription } from "#/components/ui/alert";
import { Badge } from "#/components/ui/badge";
import {
	Breadcrumb,
	BreadcrumbItem,
	BreadcrumbLink,
	BreadcrumbList,
	BreadcrumbPage,
	BreadcrumbSeparator,
} from "#/components/ui/breadcrumb";
import { Button } from "#/components/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuTrigger,
} from "#/components/ui/dropdown-menu";
import { Empty, EmptyHeader, EmptyTitle } from "#/components/ui/empty";
import { ViewTabs } from "#/components/ViewTabs";
import { api, ok } from "#/lib/api";
import type { IssueListSummary, TypeFields } from "#/lib/issues";
import {
	conversationTitle,
	emptyState,
	groupConversations,
	type ProjectConversation,
} from "#/lib/project-conversations";
import { type ContentTab, contentTabs } from "#/lib/project-tabs";
import {
	filterIssues,
	groupIssues,
	type IssueView,
	issueViewSearch,
	moveHighlight,
	orderIssues,
	parseIssueView,
	resolveIssueView,
} from "#/lib/project-view";
import { errorText } from "#/lib/save-errors";
import { cn } from "#/lib/utils";
import { m } from "#/paraglide/messages";

type Tab = ContentTab | "settings";

const isSettingsSection = (value: unknown): value is SettingsSection =>
	typeof value === "string" &&
	settingsSections.includes(value as SettingsSection);

/**
 * The `tab` search contract. The six content tabs are Overview, Issues, Brief, Chats, Activity and Files;
 * Settings is a separate view. Old links map onto it: conversations opens Chats, members/statuses/settings
 * open Settings, and the old Settings Brief section opens the Brief tab.
 */
function parseTab(search: Record<string, unknown>): {
	tab?: Tab;
	section?: SettingsSection;
} {
	const value = typeof search.tab === "string" ? search.tab : undefined;
	if (value === "conversations") return { tab: "chats" };
	if (value === "members") return { tab: "settings", section: "members" };
	if (value === "statuses") return { tab: "settings", section: "statuses" };
	if (value === "settings") {
		if (search.section === "brief") return { tab: "brief" };
		return {
			tab: "settings",
			section: isSettingsSection(search.section) ? search.section : "general",
		};
	}
	if (
		value === "overview" ||
		value === "issues" ||
		value === "brief" ||
		value === "chats" ||
		value === "activity" ||
		value === "files"
	)
		return { tab: value };
	return {};
}

export const Route = createFileRoute("/_app/projects_/$projectId")({
	// the sidebar links to the Project; the default is Issues
	validateSearch: (search: Record<string, unknown>) => ({
		...parseTab(search),
		// keep only valid, non-default Issue view params so the URL and Back stay clean
		...issueViewSearch(parseIssueView(search)),
	}),
	loader: async ({ params }) => {
		const project = await api().api.projects({ id: params.projectId }).get();
		// not a Member, or no such Project
		if (project.error) {
			if (project.error.status === 404) throw notFound();
			throw project.error;
		}
		if (!project.data) throw notFound();
		const projectConversations = await ok(
			api().api.projects({ id: params.projectId }).conversations.get(),
		);
		const [
			members,
			issuePage,
			activity,
			statuses,
			types,
			fields,
			updatePage,
			stats,
			views,
			templates,
		] = await Promise.all([
			ok(api().api.projects({ id: params.projectId }).members.get()),
			ok(
				api()
					.api.projects({ id: params.projectId })
					.issues.get({ query: { limit: 100 } }),
			),
			ok(
				api()
					.api.projects({ id: params.projectId })
					.activity.get({ query: { limit: 100 } }),
			),
			ok(api().api.projects({ id: params.projectId }).statuses.get()),
			ok(api().api.projects({ id: params.projectId })["issue-types"].get()),
			ok(api().api.projects({ id: params.projectId }).fields.get()),
			ok(
				api()
					.api.projects({ id: params.projectId })
					.updates.get({ query: { limit: 50 } }),
			),
			ok(api().api.projects({ id: params.projectId }).stats.get()),
			ok(api().api.projects({ id: params.projectId }).views.get()),
			ok(api().api.projects({ id: params.projectId })["issue-templates"].get()),
		]);
		const typeFieldLists = await Promise.all(
			types.map((type) =>
				ok(
					api()
						.api.projects({ id: params.projectId })
						["issue-types"]({ typeId: type.id })
						.fields.get(),
				),
			),
		);
		const typeFields: TypeFields = Object.fromEntries(
			types.map((type, index) => [type.id, typeFieldLists[index]]),
		);
		const agentConfigEntries = await Promise.all(
			members
				.filter((member) => member.actorKind === "agent")
				.map(async (member) => {
					const config = await ok(
						api()
							.api.projects({ id: params.projectId })
							.agents({ agentId: member.actorId })
							.config.get(),
					);
					return [member.actorId, config] as const;
				}),
		);
		const agentConfigs = Object.fromEntries(agentConfigEntries);
		const issues: IssueListSummary[] = issuePage.issues;
		return {
			project: project.data,
			projectConversations,
			members,
			agentConfigs,
			issues,
			activity: activity.events,
			statuses,
			types,
			fields,
			typeFields,
			updates: updatePage.updates,
			issueStats: stats.issues,
			views,
			templates,
		};
	},
	component: ProjectView,
});

const app = getRouteApi("/_app");

const roleLabels = {
	owner: m.project_role_owner,
	editor: m.project_role_editor,
	viewer: m.project_role_viewer,
};

function ProjectView() {
	const {
		project,
		projectConversations,
		members,
		agentConfigs,
		issues,
		activity,
		statuses,
		types,
		fields,
		typeFields,
		updates,
		issueStats,
		views,
		templates,
	} = Route.useLoaderData();
	const { user } = app.useRouteContext();
	const { agents } = app.useLoaderData();
	const navigate = useNavigate();
	const router = useRouter();
	const routeNavigate = Route.useNavigate();
	const search = Route.useSearch();
	const { tab: tabParam, section } = search;
	const tab = tabParam ?? "issues";
	const [newIssue, setNewIssue] = useState(false);
	const [highlightedIssueId, setHighlightedIssueId] = useState<string | null>(
		null,
	);
	const issueView = resolveIssueView(search, views, user.id);
	// the Issue overlay covers the list and owns j/k and Esc while it is open
	const overlayOpen = useRouterState({
		select: (state) =>
			state.location.pathname.startsWith(`/projects/${project.id}/issues/`),
	});

	// every filter or display change starts with no highlight and leaves a history entry, so Back restores it
	const setIssueView = useCallback(
		(patch: Partial<IssueView>) => {
			setHighlightedIssueId(null);
			const next = { ...issueView, ...patch };
			if (!("savedViewId" in patch) || !next.savedViewId)
				delete next.savedViewId;
			if (next.statusTypes === undefined) delete next.statusTypes;
			void routeNavigate({
				search: (prev) => ({
					tab: prev.tab,
					section: prev.section,
					...issueViewSearch(next),
				}),
			});
		},
		[routeNavigate, issueView],
	);
	// selecting a built-in or saved view replaces the whole view rather than patching it
	const selectIssueView = useCallback(
		(next: IssueView) => {
			setHighlightedIssueId(null);
			const target = { ...next };
			if (!target.savedViewId) delete target.savedViewId;
			if (target.statusTypes === undefined) delete target.statusTypes;
			void routeNavigate({
				search: (prev) => ({
					tab: prev.tab,
					section: prev.section,
					...issueViewSearch(target),
				}),
			});
		},
		[routeNavigate],
	);
	const clearFilters = useCallback(
		() =>
			setIssueView({
				type: null,
				status: null,
				statusTypes: undefined,
				priority: null,
				person: "all",
				q: "",
			}),
		[setIssueView],
	);

	const canWrite = project.state === "active" && project.myRole !== "viewer";
	// one create path for the header button, `C` and the command menu
	const openCreateIssue = useCallback(() => {
		if (!canWrite) return;
		setNewIssue(true);
	}, [canWrite]);
	// the command menu is global; the Project teaches it the Project and the highlighted Issue
	const { setProjectContext } = useCommandMenu();
	useEffect(() => {
		setProjectContext({
			project,
			statuses,
			members,
			types,
			canWrite,
			openCreateIssue,
			highlightedIssueId,
		});
		return () => setProjectContext(null);
	}, [
		setProjectContext,
		project,
		statuses,
		members,
		types,
		canWrite,
		openCreateIssue,
		highlightedIssueId,
	]);
	const myAgentIds = useMemo(
		() =>
			members
				.filter(
					(member) =>
						member.actorKind === "agent" && member.sponsorUserId === user.id,
				)
				.map((member) => member.actorId),
		[members, user.id],
	);
	// the Project's pickable Agent Members, the private chats' Agents
	const chatAgents = agents.filter(
		(agent) =>
			agent.pickable &&
			members.some(
				(member) => member.actorKind === "agent" && member.actorId === agent.id,
			),
	);

	const filteredIssues = useMemo(
		() =>
			filterIssues(issues, issueView, {
				currentUserId: user.id,
				myAgentIds,
			}),
		[issues, issueView, user.id, myAgentIds],
	);
	const orderedIssues = useMemo(
		() => orderIssues(filteredIssues, issueView.order),
		[filteredIssues, issueView.order],
	);
	const issueGroups = useMemo(
		() => groupIssues(orderedIssues, issueView.group, { statuses, members }),
		[orderedIssues, issueView.group, statuses, members],
	);
	const statusColumns = useMemo(
		() => [...statuses].sort((a, b) => a.position - b.position),
		[statuses],
	);
	// j/k and the arrows walk the list rows or the board columns in the order the reader sees them
	const highlightOrder = useMemo(() => {
		if (issueView.view === "board")
			return statusColumns.flatMap((status) =>
				orderedIssues
					.filter((issue) => issue.statusId === status.id)
					.map((issue) => issue.id),
			);
		return issueGroups.flatMap((group) =>
			group.issues.map((issue) => issue.id),
		);
	}, [issueView.view, statusColumns, orderedIssues, issueGroups]);

	useEffect(() => {
		if (highlightedIssueId && !highlightOrder.includes(highlightedIssueId))
			setHighlightedIssueId(null);
	}, [highlightedIssueId, highlightOrder]);

	// closing the overlay clears the highlight and returns focus to the row it was opened from
	// biome-ignore lint/correctness/useExhaustiveDependencies: this follows the overlay opening and closing only
	useEffect(() => {
		if (overlayOpen) return;
		const issueId = highlightedIssueId;
		setHighlightedIssueId(null);
		if (!issueId) return;
		document
			.querySelector<HTMLElement>(
				`a[href^="/projects/${project.id}/issues/${issueId}"]`,
			)
			?.focus();
	}, [overlayOpen]);

	useEffect(() => {
		if (tab !== "issues" || overlayOpen) return;
		function onKeyDown(event: KeyboardEvent) {
			if (
				event.defaultPrevented ||
				event.metaKey ||
				event.ctrlKey ||
				event.altKey
			)
				return;
			const target = event.target as HTMLElement | null;
			if (
				target?.closest(
					'input, textarea, select, [contenteditable="true"], [role="dialog"], [role="menu"], [role="menuitem"], [role="listbox"], [role="option"]',
				)
			)
				return;
			if (event.key === "j" || event.key === "ArrowDown") {
				event.preventDefault();
				setHighlightedIssueId((current) =>
					moveHighlight(highlightOrder, current, 1),
				);
			} else if (event.key === "k" || event.key === "ArrowUp") {
				event.preventDefault();
				setHighlightedIssueId((current) =>
					moveHighlight(highlightOrder, current, -1),
				);
			} else if (event.key === "Enter" && highlightedIssueId) {
				event.preventDefault();
				void navigate({
					to: "/projects/$projectId/issues/$issueId",
					params: { projectId: project.id, issueId: highlightedIssueId },
					search: true,
				});
			} else if (event.key === "Escape") {
				setHighlightedIssueId(null);
			}
		}
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [
		tab,
		overlayOpen,
		highlightOrder,
		highlightedIssueId,
		navigate,
		project.id,
	]);

	// C opens Create issue from anywhere in the Project; typing and other surfaces keep the key
	useEffect(() => {
		if (!canWrite) return;
		function onKeyDown(event: KeyboardEvent) {
			if (
				event.defaultPrevented ||
				event.metaKey ||
				event.ctrlKey ||
				event.altKey ||
				event.isComposing ||
				newIssue ||
				overlayOpen
			)
				return;
			if (event.key !== "c" && event.key !== "C") return;
			const target = event.target as HTMLElement | null;
			if (
				target?.closest("input, textarea, select") ||
				target?.isContentEditable
			)
				return;
			if (document.querySelector('[role="dialog"]')) return;
			event.preventDefault();
			openCreateIssue();
		}
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [canWrite, newIssue, overlayOpen, openCreateIssue]);

	return (
		<div className="relative flex min-h-0 w-full flex-1 flex-col">
			<div className="min-h-0 w-full flex-1 overflow-y-auto">
				<div className="flex flex-col gap-6 px-4 py-8">
					<header className="flex flex-col gap-3">
						<Breadcrumb>
							<BreadcrumbList>
								<BreadcrumbItem>
									<BreadcrumbLink render={<Link to="/projects" />}>
										{m.projects()}
									</BreadcrumbLink>
								</BreadcrumbItem>
								<BreadcrumbSeparator />
								<BreadcrumbItem>
									<BreadcrumbPage>{project.name}</BreadcrumbPage>
								</BreadcrumbItem>
							</BreadcrumbList>
						</Breadcrumb>
						<div className="flex flex-wrap items-start justify-between gap-3">
							<div className="flex min-w-0 flex-col gap-1">
								<div className="flex flex-wrap items-center gap-2">
									<h1 className="text-2xl font-semibold">{project.name}</h1>
									<Badge variant="outline">
										{roleLabels[project.myRole]()}
									</Badge>
									{project.state !== "active" && (
										<Badge variant="outline">
											{project.state === "archived"
												? m.project_archived()
												: project.state}
										</Badge>
									)}
								</div>
								{project.description && (
									<p className="text-sm text-muted-foreground">
										{project.description}
									</p>
								)}
							</div>
							<div className="flex items-center gap-2">
								{canWrite && (
									<Button onClick={openCreateIssue}>
										<ClipboardListIcon data-icon="inline-start" />
										{m.issue_new()}
									</Button>
								)}
								<Button
									variant="outline"
									size="icon"
									aria-label={m.project_settings()}
									nativeButton={false}
									render={
										<Link
											to="/projects/$projectId"
											params={{ projectId: project.id }}
											search={{ tab: "settings" }}
										/>
									}
								>
									<SettingsIcon />
								</Button>
							</div>
						</div>
					</header>

					{tab === "settings" ? (
						<ProjectSettings
							project={project}
							section={section}
							canWrite={canWrite}
							agents={agents}
							agentConfigs={agentConfigs}
							currentUserId={user.id}
							members={members}
							statuses={statuses}
							types={types}
							fields={fields}
							typeFields={typeFields}
							views={views}
							templates={templates}
						/>
					) : (
						<>
							<nav
								aria-label={m.project_tabs()}
								className="flex flex-wrap gap-1 border-b"
							>
								{contentTabs.map((item) => (
									<Link
										key={item.value}
										to="/projects/$projectId"
										params={{ projectId: project.id }}
										search={(prev) => ({
											...prev,
											tab: item.value,
											section: undefined,
										})}
										aria-current={tab === item.value ? "page" : undefined}
										className={cn(
											"-mb-px border-b-2 px-3 py-2 text-sm transition-colors",
											tab === item.value
												? "border-foreground font-medium text-foreground"
												: "border-transparent text-muted-foreground hover:text-foreground",
										)}
									>
										{item.label()}
									</Link>
								))}
							</nav>
							<div
								className={cn(
									tab === "issues" || tab === "files"
										? "w-full"
										: tab === "overview"
											? "mx-auto w-full max-w-5xl"
											: "mx-auto w-full max-w-4xl",
								)}
							>
								{tab === "overview" && (
									<ProjectOverview
										project={project}
										updates={updates}
										issueStats={issueStats}
										members={members}
										activity={activity}
										issues={issues}
										canWrite={canWrite}
										onNewIssue={openCreateIssue}
									/>
								)}

								{tab === "brief" && (
									<ProjectBriefPage
										projectId={project.id}
										brief={project.brief}
										canWrite={canWrite}
									/>
								)}

								{tab === "chats" && (
									<ProjectChats
										projectId={project.id}
										conversations={projectConversations}
										agents={chatAgents}
										canChat={project.state === "active"}
									/>
								)}

								{tab === "issues" && (
									<section className="flex flex-col gap-4">
										<ViewTabs
											projectId={project.id}
											views={views}
											view={issueView}
											canWriteShared={canWrite}
											canManagePersonal={project.state === "active"}
											currentUserId={user.id}
											onSelectView={selectIssueView}
										/>
										<div className="flex flex-wrap items-start gap-2">
											<IssueFilters
												view={issueView}
												types={types}
												statuses={statuses}
												onChange={setIssueView}
											/>
											<IssueDisplayOptions
												view={issueView}
												onChange={setIssueView}
											/>
										</div>
										{issues.length === 0 ? (
											<Empty>
												<EmptyHeader>
													<EmptyTitle>{m.issue_none()}</EmptyTitle>
												</EmptyHeader>
											</Empty>
										) : filteredIssues.length === 0 ? (
											<Empty>
												<EmptyHeader>
													<EmptyTitle>
														{m.issue_hidden_by_display_options({
															count: issues.length,
														})}
													</EmptyTitle>
												</EmptyHeader>
												<Button
													variant="outline"
													size="sm"
													onClick={clearFilters}
												>
													{m.issue_show_options()}
												</Button>
											</Empty>
										) : issueView.view === "board" ? (
											<IssueBoard
												projectId={project.id}
												statuses={statusColumns}
												issues={orderedIssues}
												members={members}
												display={issueView.display}
												highlightedId={highlightedIssueId}
												onHighlight={setHighlightedIssueId}
												canWrite={canWrite}
											/>
										) : (
											<IssueList
												projectId={project.id}
												groups={issueGroups}
												members={members}
												display={issueView.display}
												highlightedId={highlightedIssueId}
												onHighlight={setHighlightedIssueId}
											/>
										)}
									</section>
								)}

								{tab === "activity" && (
									<ProjectActivity
										events={activity}
										members={members}
										issues={issues}
									/>
								)}

								{tab === "files" && (
									<section className="flex flex-col gap-3">
										<div>
											<h2 className="text-sm font-medium text-muted-foreground">
												{m.project_files()}
											</h2>
											<p className="text-sm text-muted-foreground">
												{m.project_files_hint()}
											</p>
										</div>
										<LibraryFiles projectId={project.id} canDelete={canWrite} />
									</section>
								)}
							</div>
						</>
					)}

					{project.state !== "active" ? (
						<Alert>
							<AlertDescription className="text-center">
								{m.project_archived_read_only()}
							</AlertDescription>
						</Alert>
					) : project.myRole === "viewer" ? (
						<Alert>
							<AlertDescription className="text-center">
								{m.project_viewer_read_only()}
							</AlertDescription>
						</Alert>
					) : null}
				</div>
			</div>
			<NewIssueDialog
				open={canWrite && newIssue}
				onOpenChange={setNewIssue}
				projectId={project.id}
				types={types}
				statuses={statuses}
				typeFields={typeFields}
				members={members}
				issues={issues}
				currentUserId={user.id}
				templates={templates}
				onCreated={(issueId) => {
					setNewIssue(false);
					// the overlay reads the list from this layout, so refresh it for the new Issue's position
					void router.invalidate();
					void navigate({
						to: "/projects/$projectId/issues/$issueId",
						params: { projectId: project.id, issueId },
						search: true,
					});
				}}
			/>
			<Outlet />
		</div>
	);
}

/** The caller's private Conversations about the Project, and the action that starts another with an Agent Member. */
function ProjectChats({
	projectId,
	conversations,
	agents,
	canChat,
}: {
	projectId: string;
	conversations: ProjectConversation[];
	agents: { id: string; name: string }[];
	canChat: boolean;
}) {
	const navigate = useNavigate();
	const [creating, setCreating] = useState(false);
	const [error, setError] = useState("");
	const groups = groupConversations(conversations);
	const empty = emptyState(conversations);

	async function start(agentId: string) {
		if (creating) return;
		setCreating(true);
		setError("");
		try {
			const { id } = await ok(
				api().api.projects({ id: projectId }).conversations.post({ agentId }),
			);
			await navigate({
				to: "/c/$conversationId",
				params: { conversationId: id },
			});
		} catch (e) {
			setError(errorText(e));
		} finally {
			setCreating(false);
		}
	}

	return (
		<section className="flex flex-col gap-4">
			<div className="flex flex-wrap items-start justify-between gap-3">
				<p className="max-w-prose text-sm text-muted-foreground">
					{m.project_chat_hint()}
				</p>
				{canChat && agents.length > 0 && (
					<DropdownMenu>
						<DropdownMenuTrigger
							render={
								<Button
									variant="outline"
									aria-label={m.project_chat_new()}
									disabled={creating}
								/>
							}
						>
							<PlusIcon data-icon="inline-start" />
							{m.project_chat_new()}
						</DropdownMenuTrigger>
						<DropdownMenuContent align="end">
							<DropdownMenuGroup>
								<DropdownMenuLabel>
									{m.project_chat_pick_agent()}
								</DropdownMenuLabel>
								{agents.map((agent) => (
									<DropdownMenuItem
										key={agent.id}
										disabled={creating}
										onClick={() => void start(agent.id)}
									>
										{agent.name}
									</DropdownMenuItem>
								))}
							</DropdownMenuGroup>
						</DropdownMenuContent>
					</DropdownMenu>
				)}
			</div>
			{error && <p className="text-sm text-destructive">{error}</p>}
			{empty ? (
				<p className="rounded-xl border border-dashed px-4 py-10 text-center text-sm text-muted-foreground">
					{empty}
				</p>
			) : (
				groups.map((group) => (
					<div key={group.agentId} className="flex flex-col gap-2">
						<h2 className="text-sm font-medium text-muted-foreground">
							{group.name}
						</h2>
						<ul className="flex flex-col gap-1">
							{group.conversations.map((conversation) => (
								<li key={conversation.id}>
									<button
										type="button"
										className="flex w-full items-center gap-2 rounded-lg border px-3 py-2 text-left text-sm hover:bg-accent"
										onClick={() =>
											void navigate({
												to: "/c/$conversationId",
												params: { conversationId: conversation.id },
											})
										}
									>
										<span className="min-w-0 flex-1 truncate">
											{conversationTitle(conversation)}
										</span>
										{conversation.unread && (
											<Badge variant="secondary">{m.unread()}</Badge>
										)}
									</button>
								</li>
							))}
						</ul>
					</div>
				))
			)}
		</section>
	);
}
