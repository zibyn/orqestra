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
import { ClipboardListIcon, SettingsIcon } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useCommandMenu } from "#/components/CommandMenu";
import { IssueBoard } from "#/components/IssueBoard";
import { IssueDisplayOptions } from "#/components/IssueDisplayOptions";
import { IssueFilters } from "#/components/IssueFilters";
import { IssueList } from "#/components/IssueList";
import { LibraryFiles } from "#/components/LibraryFiles";
import { NewIssueDialog } from "#/components/NewIssueDialog";
import { Alert, AlertDescription } from "#/components/ui/alert";
import { Badge } from "#/components/ui/badge";
import { Button } from "#/components/ui/button";
import { Empty, EmptyHeader, EmptyTitle } from "#/components/ui/empty";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "#/components/ui/tabs";
import { ViewTabs } from "#/components/ViewTabs";
import { WorkspaceActivity } from "#/components/WorkspaceActivity";
import { WorkspaceBriefPage } from "#/components/WorkspaceBriefPage";
import { WorkspaceOverview } from "#/components/WorkspaceOverview";
import {
	type SettingsSection,
	settingsSections,
	WorkspaceSettings,
} from "#/components/WorkspaceSettings";
import type { AgentMember, AgentRunStatus } from "#/lib/agents";
import { api, ok } from "#/lib/api";
import type { IssueListSummary, TypeFields } from "#/lib/issues";
import { roleLabels } from "#/lib/labels";
import {
	contentTabs,
	contextTabs,
	parseWorkspaceTab,
	resolveWorkspaceTab,
} from "#/lib/workspace-tabs";
import {
	filterIssues,
	groupIssues,
	type IssueView,
	issueViewSearch,
	moveHighlight,
	orderIssues,
	parseIssueView,
	patchIssueView,
	resolveIssueView,
} from "#/lib/workspace-view";
import { m } from "#/paraglide/messages";

const isSettingsSection = (value: unknown): value is SettingsSection =>
	typeof value === "string" &&
	settingsSections.includes(value as SettingsSection);

export const Route = createFileRoute("/_app/workspaces_/$workspaceId")({
	// the sidebar links to the Workspace; no tab opens Overview
	validateSearch: (search: Record<string, unknown>) => {
		const { tab, context, section } = parseWorkspaceTab(search);
		return {
			...(tab ? { tab } : {}),
			...(context ? { context } : {}),
			...(tab === "settings"
				? { section: isSettingsSection(section) ? section : "general" }
				: {}),
			// keep only valid, non-default Issue view params so the URL and Back stay clean
			...issueViewSearch(parseIssueView(search)),
		};
	},
	loader: async ({ params }) => {
		const workspaceApi = api().api.workspaces({ id: params.workspaceId });
		const workspace = await workspaceApi.get();
		// not a Member, or no such Workspace
		if (workspace.error) {
			if (workspace.error.status === 404) throw notFound();
			throw workspace.error;
		}
		if (!workspace.data) throw notFound();
		const membersCall = ok(workspaceApi.members.get());
		const typesCall = ok(workspaceApi["issue-types"].get());
		const typeFieldsCall = typesCall.then((types) =>
			Promise.all(
				types.map((type) =>
					ok(workspaceApi["issue-types"]({ typeId: type.id }).fields.get()),
				),
			).then(
				(typeFieldLists): TypeFields =>
					Object.fromEntries(
						types.map((type, index) => [type.id, typeFieldLists[index]]),
					),
			),
		);
		const agentConfigsCall = membersCall.then((members) =>
			Promise.all(
				members
					.filter((member) => member.actorKind === "agent")
					.map(async (member) => {
						const config = await ok(
							workspaceApi.agents({ agentId: member.actorId }).config.get(),
						);
						return [member.actorId, config] as const;
					}),
			).then((agentConfigEntries) => Object.fromEntries(agentConfigEntries)),
		);
		// Agent status is presence only: a failed read leaves the Overview working, with every Agent idle
		const agentMembersCall = ok(api().api.agents.members.get()).then(
			(rows) => rows as unknown as AgentMember[],
			() => [] as AgentMember[],
		);
		void typeFieldsCall.catch(() => {});
		void agentConfigsCall.catch(() => {});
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
			typeFields,
			agentConfigs,
			agentMembers,
		] = await Promise.all([
			membersCall,
			ok(workspaceApi.issues.get({ query: { limit: 100 } })),
			ok(workspaceApi.activity.get({ query: { limit: 100 } })),
			ok(workspaceApi.statuses.get()),
			typesCall,
			ok(workspaceApi.fields.get()),
			ok(workspaceApi.updates.get({ query: { limit: 50 } })),
			ok(workspaceApi.stats.get()),
			ok(workspaceApi.views.get()),
			ok(workspaceApi["issue-templates"].get()),
			typeFieldsCall,
			agentConfigsCall,
			agentMembersCall,
		]);
		const issues: IssueListSummary[] = issuePage.issues;
		const agentStatuses: Record<string, AgentRunStatus> = {};
		for (const member of agentMembers)
			if (member.workspaceId === params.workspaceId)
				agentStatuses[member.agentId] = member.status;
		return {
			workspace: workspace.data,
			members,
			agentConfigs,
			agentStatuses,
			issues,
			activity: activity.events,
			statuses,
			types,
			fields,
			typeFields,
			updates: updatePage.updates,
			updatesNext: updatePage.next,
			issueStats: stats.issues,
			views,
			templates,
		};
	},
	component: WorkspaceView,
});

const app = getRouteApi("/_app");

function WorkspaceView() {
	const {
		workspace,
		members,
		agentConfigs,
		issues,
		activity,
		statuses,
		types,
		fields,
		typeFields,
		updates,
		updatesNext,
		issueStats,
		views,
		templates,
		agentStatuses,
	} = Route.useLoaderData();
	const { user } = app.useRouteContext();
	const { agents } = app.useLoaderData();
	const navigate = useNavigate();
	const router = useRouter();
	const routeNavigate = Route.useNavigate();
	const search = Route.useSearch();
	const { context, section } = search;
	const tab = resolveWorkspaceTab(search);
	const [newIssue, setNewIssue] = useState(false);
	const [highlightedIssueId, setHighlightedIssueId] = useState<string | null>(
		null,
	);
	const issueView = resolveIssueView(search, views, user.id);
	// the Issue overlay covers the list and owns j/k and Esc while it is open
	const overlayOpen = useRouterState({
		select: (state) =>
			state.location.pathname.startsWith(`/workspaces/${workspace.id}/issues/`),
	});

	// every filter or display change starts with no highlight and leaves a history entry, so Back restores it
	const setIssueView = useCallback(
		(patch: Partial<IssueView>) => {
			setHighlightedIssueId(null);
			const next = patchIssueView(issueView, patch);
			void routeNavigate({
				search: (prev) => ({
					tab: prev.tab,
					context: prev.context,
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
					context: prev.context,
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

	const canWrite =
		workspace.state === "active" && workspace.myRole !== "viewer";
	// one create path for the header button, `C` and the command menu
	const openCreateIssue = useCallback(() => {
		if (!canWrite) return;
		setNewIssue(true);
	}, [canWrite]);
	const { setWorkspaceContext } = useCommandMenu();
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
	// a highlight outside the visible order reads as no highlight
	const activeHighlightedIssueId =
		highlightedIssueId && highlightOrder.includes(highlightedIssueId)
			? highlightedIssueId
			: null;

	// the command menu is global; the Workspace teaches it the Workspace and the highlighted Issue
	useEffect(() => {
		setWorkspaceContext({
			workspace,
			statuses,
			members,
			types,
			canWrite,
			openCreateIssue,
			highlightedIssueId: activeHighlightedIssueId,
		});
		return () => setWorkspaceContext(null);
	}, [
		setWorkspaceContext,
		workspace,
		statuses,
		members,
		types,
		canWrite,
		openCreateIssue,
		activeHighlightedIssueId,
	]);

	// closing the overlay clears the highlight and returns focus to the row it was opened from
	// biome-ignore lint/correctness/useExhaustiveDependencies: this follows the overlay opening and closing only
	useEffect(() => {
		if (overlayOpen) return;
		const issueId = activeHighlightedIssueId;
		setHighlightedIssueId(null);
		if (!issueId) return;
		document
			.querySelector<HTMLElement>(
				`a[href^="/workspaces/${workspace.id}/issues/${issueId}"]`,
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
					'input, textarea, select, [contenteditable="true"], [role="dialog"], [role="alertdialog"], [role="menu"], [role="menuitem"], [role="listbox"], [role="option"]',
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
			} else if (event.key === "Enter" && activeHighlightedIssueId) {
				event.preventDefault();
				void navigate({
					to: "/workspaces/$workspaceId/issues/$issueId",
					params: {
						workspaceId: workspace.id,
						issueId: activeHighlightedIssueId,
					},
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
		activeHighlightedIssueId,
		navigate,
		workspace.id,
	]);

	// C opens Create issue from anywhere in the Workspace; typing and other surfaces keep the key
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
			if (document.querySelector('[role="dialog"], [role="alertdialog"]'))
				return;
			event.preventDefault();
			openCreateIssue();
		}
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [canWrite, newIssue, overlayOpen, openCreateIssue]);

	return (
		<div className="relative flex min-h-0 w-full flex-1 flex-col">
			<div className="min-h-0 w-full flex-1 overflow-y-auto">
				<div className="mx-auto flex w-full max-w-6xl flex-col gap-4 px-4 py-4 md:px-6 md:py-5">
					<header className="flex flex-wrap items-start justify-between gap-3">
						<div className="flex min-w-0 flex-col gap-1">
							<div className="flex flex-wrap items-center gap-2">
								<h1 className="text-2xl font-semibold">{workspace.name}</h1>
								<Badge variant="outline">
									{roleLabels[workspace.myRole]()}
								</Badge>
								{workspace.state !== "active" && (
									<Badge variant="outline">
										{workspace.state === "archived"
											? m.workspace_archived()
											: workspace.state}
									</Badge>
								)}
							</div>
							{workspace.description && (
								<p className="text-sm text-muted-foreground">
									{workspace.description}
								</p>
							)}
						</div>
						<div className="flex flex-wrap items-center gap-2">
							{canWrite && (
								<Button onClick={openCreateIssue}>
									<ClipboardListIcon data-icon="inline-start" />
									{m.issue_new()}
								</Button>
							)}
							{tab !== "settings" && (
								<Button
									variant="outline"
									nativeButton={false}
									render={
										<Link
											to="/workspaces/$workspaceId"
											params={{ workspaceId: workspace.id }}
											search={{ tab: "settings" }}
										/>
									}
								>
									<SettingsIcon data-icon="inline-start" />
									{m.workspace_settings()}
								</Button>
							)}
						</div>
					</header>

					{workspace.state !== "active" ? (
						<Alert>
							<AlertDescription>
								{m.workspace_archived_read_only()}
							</AlertDescription>
						</Alert>
					) : workspace.myRole === "viewer" ? (
						<Alert>
							<AlertDescription>
								{m.workspace_viewer_read_only()}
							</AlertDescription>
						</Alert>
					) : null}

					{tab === "settings" ? (
						<WorkspaceSettings
							workspace={workspace}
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
						<Tabs value={tab} className="gap-4">
							<TabsList
								variant="line"
								aria-label={m.workspace_tabs()}
								className="w-full flex-wrap justify-start gap-1 border-b"
							>
								{contentTabs.map((item) => (
									<TabsTrigger
										key={item.value}
										value={item.value}
										nativeButton={false}
										className="flex-none"
										render={
											<Link
												to="/workspaces/$workspaceId"
												params={{ workspaceId: workspace.id }}
												search={(prev) => ({
													...prev,
													tab: item.value,
													context:
														item.value === "context"
															? (prev.context ?? "brief")
															: undefined,
													section: undefined,
												})}
											/>
										}
									>
										{item.label()}
									</TabsTrigger>
								))}
							</TabsList>
							<TabsContent value="overview" className="w-full">
								<WorkspaceOverview
									workspace={workspace}
									updates={updates}
									updatesNext={updatesNext}
									issueStats={issueStats}
									members={members}
									activity={activity}
									issues={issues}
									canWrite={canWrite}
									currentUserId={user.id}
									agentStatuses={agentStatuses}
								/>
							</TabsContent>

							<TabsContent value="context" className="w-full">
								<Tabs value={context ?? "brief"} className="gap-4">
									<TabsList
										variant="line"
										aria-label={m.workspace_context_tabs()}
										className="w-full justify-start gap-1 border-b"
									>
										{contextTabs.map((item) => (
											<TabsTrigger
												key={item.value}
												value={item.value}
												nativeButton={false}
												className="flex-none"
												render={
													<Link
														to="/workspaces/$workspaceId"
														params={{ workspaceId: workspace.id }}
														search={(prev) => ({
															...prev,
															tab: "context",
															context: item.value,
														})}
													/>
												}
											>
												{item.label()}
											</TabsTrigger>
										))}
									</TabsList>
									<TabsContent value="brief">
										<WorkspaceBriefPage
											workspaceId={workspace.id}
											brief={workspace.brief}
											canWrite={canWrite}
										/>
									</TabsContent>
									<TabsContent value="files" className="w-full">
										<section className="flex flex-col gap-3">
											<p className="text-sm text-muted-foreground">
												{m.workspace_files_hint()}
											</p>
											<LibraryFiles
												workspaceId={workspace.id}
												canDelete={canWrite}
											/>
										</section>
									</TabsContent>
								</Tabs>
							</TabsContent>

							<TabsContent value="issues" className="w-full">
								<section className="flex flex-col gap-4">
									<ViewTabs
										workspaceId={workspace.id}
										views={views}
										view={issueView}
										canWriteShared={canWrite}
										canManagePersonal={workspace.state === "active"}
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
											workspaceId={workspace.id}
											statuses={statusColumns}
											issues={orderedIssues}
											members={members}
											display={issueView.display}
											highlightedId={activeHighlightedIssueId}
											onHighlight={setHighlightedIssueId}
											canWrite={canWrite}
										/>
									) : (
										<IssueList
											workspaceId={workspace.id}
											groups={issueGroups}
											members={members}
											display={issueView.display}
											highlightedId={activeHighlightedIssueId}
											onHighlight={setHighlightedIssueId}
										/>
									)}
								</section>
							</TabsContent>

							<TabsContent value="activity" className="w-full">
								<WorkspaceActivity
									events={activity}
									members={members}
									issues={issues}
								/>
							</TabsContent>
						</Tabs>
					)}
				</div>
			</div>
			<NewIssueDialog
				open={canWrite && newIssue}
				onOpenChange={setNewIssue}
				workspaceId={workspace.id}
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
						to: "/workspaces/$workspaceId/issues/$issueId",
						params: { workspaceId: workspace.id, issueId },
						search: true,
					});
				}}
			/>
			<Outlet />
		</div>
	);
}
