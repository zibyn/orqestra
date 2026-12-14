import {
	createFileRoute,
	getRouteApi,
	Link,
	notFound,
	Outlet,
	useNavigate,
} from "@tanstack/react-router";
import {
	ClipboardListIcon,
	PlusIcon,
	SearchIcon,
	SettingsIcon,
} from "lucide-react";
import { useMemo, useState } from "react";
import { IssueBoard } from "#/components/IssueBoard";
import { IssueForm } from "#/components/IssueForm";
import { IssueList } from "#/components/IssueList";
import { LibraryFiles } from "#/components/LibraryFiles";
import { ProjectActivity } from "#/components/ProjectActivity";
import {
	ProjectSettings,
	type SettingsSection,
	settingsSections,
} from "#/components/ProjectSettings";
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
import { Input } from "#/components/ui/input";
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/components/ui/select";
import { ToggleGroup, ToggleGroupItem } from "#/components/ui/toggle-group";
import { api, ok } from "#/lib/api";
import type { TypeFields } from "#/lib/issues";
import {
	conversationTitle,
	emptyState,
	groupConversations,
	type ProjectConversation,
} from "#/lib/project-conversations";
import { errorText } from "#/lib/save-errors";
import { cn } from "#/lib/utils";
import { m } from "#/paraglide/messages";

type ContentTab = "issues" | "chats" | "activity" | "files";
type Tab = ContentTab | "settings";

const contentTabs: { value: ContentTab; label: () => string }[] = [
	{ value: "issues", label: m.project_tab_issues },
	{ value: "chats", label: m.project_tab_chats },
	{ value: "activity", label: m.project_tab_activity },
	{ value: "files", label: m.project_tab_files },
];

const isSettingsSection = (value: unknown): value is SettingsSection =>
	typeof value === "string" &&
	settingsSections.includes(value as SettingsSection);

/**
 * The `tab` search contract. The four content tabs are Issues, Chats, Activity and Files; Settings is a
 * separate view. Old links map onto it: conversations opens Chats, and members/statuses/settings open Settings.
 */
function parseTab(search: Record<string, unknown>): {
	tab?: Tab;
	section?: SettingsSection;
} {
	const value = typeof search.tab === "string" ? search.tab : undefined;
	if (value === "conversations") return { tab: "chats" };
	if (value === "members") return { tab: "settings", section: "members" };
	if (value === "statuses") return { tab: "settings", section: "statuses" };
	if (value === "settings")
		return {
			tab: "settings",
			section: isSettingsSection(search.section) ? search.section : "general",
		};
	if (
		value === "issues" ||
		value === "chats" ||
		value === "activity" ||
		value === "files"
	)
		return { tab: value };
	return {};
}

export const Route = createFileRoute("/_app/projects_/$projectId")({
	// the sidebar links to the Project; the default is Issues
	validateSearch: parseTab,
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
		const [members, issuePage, activity, statuses, types, fields] =
			await Promise.all([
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
		return {
			project: project.data,
			projectConversations,
			members,
			issues: issuePage.issues,
			activity: activity.events,
			statuses,
			types,
			fields,
			typeFields,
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
		issues,
		activity,
		statuses,
		types,
		fields,
		typeFields,
	} = Route.useLoaderData();
	const { user } = app.useRouteContext();
	const { agents } = app.useLoaderData();
	const navigate = useNavigate();
	const routeNavigate = Route.useNavigate();
	const { tab: tabParam, section } = Route.useSearch();
	const tab = tabParam ?? "issues";
	const setTab = (value: Tab) =>
		void routeNavigate({
			search: (prev) => ({ ...prev, tab: value, section: undefined }),
			replace: true,
		});
	const [newIssue, setNewIssue] = useState(false);
	const [issueView, setIssueView] = useState<"board" | "list">("board");
	const [issueFilter, setIssueFilter] = useState<"all" | "mine" | "agents">(
		"all",
	);
	const [issueType, setIssueType] = useState("all");
	const [issueSearch, setIssueSearch] = useState("");

	const canWrite = project.state === "active" && project.myRole !== "viewer";
	const myAgentIds = members
		.filter(
			(member) =>
				member.actorKind === "agent" && member.sponsorUserId === user.id,
		)
		.map((member) => member.actorId);
	// the Project's pickable Agent Members, the private chats' Agents
	const chatAgents = agents.filter(
		(agent) =>
			agent.pickable &&
			members.some(
				(member) => member.actorKind === "agent" && member.actorId === agent.id,
			),
	);

	const visibleIssues = useMemo(() => {
		const q = issueSearch.trim().toLowerCase();
		return issues.filter((issue) => {
			if (issueType !== "all" && issue.type.id !== issueType) return false;
			if (
				q &&
				!(
					issue.title.toLowerCase().includes(q) ||
					issue.body.toLowerCase().includes(q)
				)
			)
				return false;
			if (issueFilter === "mine")
				return issue.participants.some(
					(participant) =>
						participant.actorKind === "user" && participant.actorId === user.id,
				);
			if (issueFilter === "agents")
				return issue.participants.some(
					(participant) =>
						participant.actorKind === "agent" &&
						myAgentIds.includes(participant.actorId),
				);
			return true;
		});
	}, [issues, issueType, issueSearch, issueFilter, user.id, myAgentIds]);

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
									<Button
										onClick={() => {
											setTab("issues");
											setNewIssue(true);
										}}
									>
										<ClipboardListIcon data-icon="inline-start" />
										{m.issue_new()}
									</Button>
								)}
								<Button
									variant="outline"
									size="icon"
									aria-label={m.project_settings()}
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
							currentUserId={user.id}
							members={members}
							statuses={statuses}
							types={types}
							fields={fields}
							typeFields={typeFields}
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
										: "mx-auto w-full max-w-4xl",
								)}
							>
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
										{canWrite && newIssue && (
											<IssueForm
												projectId={project.id}
												types={types}
												statuses={statuses}
												typeFields={typeFields}
												members={members}
												currentUserId={user.id}
												onCreated={(issueId) => {
													setNewIssue(false);
													void navigate({
														to: "/projects/$projectId/issues/$issueId",
														params: { projectId: project.id, issueId },
													});
												}}
												onCancel={() => setNewIssue(false)}
											/>
										)}
										<div className="flex flex-wrap items-center gap-2">
											<ToggleGroup
												variant="outline"
												size="sm"
												spacing={0}
												value={[issueFilter]}
												onValueChange={([value]) =>
													value && setIssueFilter(value as typeof issueFilter)
												}
											>
												<ToggleGroupItem value="all">
													{m.issue_filter_all()}
												</ToggleGroupItem>
												<ToggleGroupItem value="mine">
													{m.issue_filter_mine()}
												</ToggleGroupItem>
												<ToggleGroupItem value="agents">
													{m.issue_filter_my_agents()}
												</ToggleGroupItem>
											</ToggleGroup>
											<Select
												items={[
													{ value: "all", label: m.issue_filter_all_types() },
													...types.map((type) => ({
														value: type.id,
														label: type.name,
													})),
												]}
												value={issueType}
												onValueChange={(value) => value && setIssueType(value)}
											>
												<SelectTrigger
													className="w-44"
													aria-label={m.issue_filter_type()}
												>
													<SelectValue />
												</SelectTrigger>
												<SelectContent>
													<SelectGroup>
														<SelectItem value="all">
															{m.issue_filter_all_types()}
														</SelectItem>
														{types.map((type) => (
															<SelectItem key={type.id} value={type.id}>
																{type.name}
															</SelectItem>
														))}
													</SelectGroup>
												</SelectContent>
											</Select>
											<div className="flex min-w-48 items-center gap-2 rounded-md border px-2">
												<SearchIcon className="size-4 text-muted-foreground" />
												<Input
													type="search"
													className="border-0 px-0 shadow-none focus-visible:ring-0"
													aria-label={m.issue_search()}
													placeholder={m.issue_search()}
													value={issueSearch}
													onChange={(event) =>
														setIssueSearch(event.currentTarget.value)
													}
												/>
											</div>
											<ToggleGroup
												variant="outline"
												size="sm"
												spacing={0}
												value={[issueView]}
												onValueChange={([value]) =>
													value && setIssueView(value as typeof issueView)
												}
											>
												<ToggleGroupItem value="board">
													{m.board_board()}
												</ToggleGroupItem>
												<ToggleGroupItem value="list">
													{m.board_list()}
												</ToggleGroupItem>
											</ToggleGroup>
										</div>
										{issues.length === 0 ? (
											<p className="rounded-xl border border-dashed px-4 py-10 text-center text-sm text-muted-foreground">
												{m.issue_none()}
											</p>
										) : visibleIssues.length === 0 ? (
											<p className="rounded-xl border border-dashed px-4 py-10 text-center text-sm text-muted-foreground">
												{m.issue_no_match()}
											</p>
										) : issueView === "board" ? (
											<IssueBoard
												projectId={project.id}
												statuses={statuses}
												issues={visibleIssues}
												members={members}
												canWrite={canWrite}
											/>
										) : (
											<IssueList
												projectId={project.id}
												issues={visibleIssues}
												members={members}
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
						<p className="pt-2 text-center text-sm text-muted-foreground">
							{m.project_archived_read_only()}
						</p>
					) : project.myRole === "viewer" ? (
						<p className="pt-2 text-center text-sm text-muted-foreground">
							{m.project_viewer_read_only()}
						</p>
					) : null}
				</div>
			</div>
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
