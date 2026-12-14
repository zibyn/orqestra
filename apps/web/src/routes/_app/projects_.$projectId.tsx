import {
	createFileRoute,
	getRouteApi,
	notFound,
	useNavigate,
	useRouter,
} from "@tanstack/react-router";
import { ClipboardListIcon, PlusIcon, SearchIcon } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { IssueBoard } from "#/components/IssueBoard";
import { IssueForm } from "#/components/IssueForm";
import { IssueList } from "#/components/IssueList";
import { IssueTypeFieldsSettings } from "#/components/IssueTypeFieldsSettings";
import { LibraryFiles } from "#/components/LibraryFiles";
import { ProjectActivity } from "#/components/ProjectActivity";
import { ProjectMembers } from "#/components/ProjectMembers";
import { ProjectStatuses } from "#/components/ProjectStatuses";
import { ThreadsList } from "#/components/ThreadsList";
import { Badge } from "#/components/ui/badge";
import { Button } from "#/components/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuTrigger,
} from "#/components/ui/dropdown-menu";
import { Field, FieldLabel } from "#/components/ui/field";
import { Input } from "#/components/ui/input";
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/components/ui/select";
import {
	Table,
	TableBody,
	TableCell,
	TableFooter,
	TableHead,
	TableHeader,
	TableRow,
} from "#/components/ui/table";
import { Textarea } from "#/components/ui/textarea";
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
import { type UsagePreset, usageRange } from "#/lib/usage";
import { m } from "#/paraglide/messages";
import { getLocale } from "#/paraglide/runtime";

type Tab =
	| "conversations"
	| "threads"
	| "issues"
	| "activity"
	| "files"
	| "members"
	| "statuses"
	| "settings";

const tabs: { value: Tab; label: () => string }[] = [
	{ value: "conversations", label: m.project_tab_conversations },
	{ value: "threads", label: m.project_tab_threads },
	{ value: "issues", label: m.project_tab_issues },
	{ value: "activity", label: m.project_tab_activity },
	{ value: "files", label: m.project_tab_files },
	{ value: "members", label: m.project_tab_members },
	{ value: "statuses", label: m.status_tab },
	{ value: "settings", label: m.project_tab_settings },
];

export const Route = createFileRoute("/_app/projects_/$projectId")({
	// the sidebar links to a tab; the default is Threads
	validateSearch: (search): { tab?: Tab } =>
		tabs.some((tab) => tab.value === search.tab)
			? { tab: search.tab as Tab }
			: {},
	loader: async ({ params }) => {
		const project = await api().api.projects({ id: params.projectId }).get();
		// not a Member, or no such Project
		if (project.error) {
			if (project.error.status === 404) throw notFound();
			throw project.error;
		}
		if (!project.data) throw notFound();
		const threads = await ok(
			api()
				.api.projects({ id: params.projectId })
				.threads.get({ query: { limit: 100 } }),
		);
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
		// the cards need Participants, Links and linked Threads, which the detail carries
		const issueViews = await Promise.all(
			issuePage.issues.map((issue) =>
				ok(
					api()
						.api.projects({ id: params.projectId })
						.issues({ issueId: issue.id })
						.get(),
				),
			),
		);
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
			threads: threads.items,
			projectConversations,
			members,
			issues: issuePage.issues,
			issueViews,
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
		threads,
		projectConversations,
		members,
		issues,
		issueViews,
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
	const router = useRouter();
	const { tab: tabParam } = Route.useSearch();
	const tab = tabParam ?? "threads";
	const setTab = (value: Tab) =>
		void routeNavigate({
			search: (prev) => ({ ...prev, tab: value }),
			replace: true,
		});
	const [newThread, setNewThread] = useState(false);
	const [newIssue, setNewIssue] = useState(false);
	const [issueView, setIssueView] = useState<"board" | "list">("board");
	const [issueFilter, setIssueFilter] = useState<"all" | "mine" | "agents">(
		"all",
	);
	const [issueType, setIssueType] = useState("all");
	const [issueSearch, setIssueSearch] = useState("");
	const [brief, setBrief] = useState(project.brief);
	const [savingBrief, setSavingBrief] = useState(false);
	const [briefStatus, setBriefStatus] = useState<"saved" | "failed">();
	const [deleteName, setDeleteName] = useState("");

	const canWrite = project.state === "active" && project.myRole !== "viewer";
	const owner = project.myRole === "owner";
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
		return issueViews.filter((view) => {
			if (issueType !== "all" && view.type.id !== issueType) return false;
			if (
				q &&
				!(
					view.issue.title.toLowerCase().includes(q) ||
					view.issue.body.toLowerCase().includes(q)
				)
			)
				return false;
			if (issueFilter === "mine")
				return view.participants.some(
					(participant) =>
						participant.actorKind === "user" && participant.actorId === user.id,
				);
			if (issueFilter === "agents")
				return view.participants.some(
					(participant) =>
						participant.actorKind === "agent" &&
						myAgentIds.includes(participant.actorId),
				);
			return true;
		});
	}, [issueViews, issueType, issueSearch, issueFilter, user.id, myAgentIds]);

	async function saveBrief(event: React.FormEvent) {
		event.preventDefault();
		if (savingBrief) return;
		setSavingBrief(true);
		setBriefStatus(undefined);
		try {
			const { error } = await api()
				.api.projects({ id: project.id })
				.patch({ brief });
			setBriefStatus(error ? "failed" : "saved");
			if (!error) await router.invalidate();
		} finally {
			setSavingBrief(false);
		}
	}

	async function archive() {
		if (!window.confirm(m.project_archive_confirm({ name: project.name })))
			return;
		await ok(api().api.projects({ id: project.id }).archive.post());
		await router.invalidate();
	}

	async function unarchive() {
		await ok(api().api.projects({ id: project.id }).unarchive.post());
		await router.invalidate();
	}

	async function destroy() {
		if (deleteName !== project.name) return;
		await ok(api().api.projects({ id: project.id }).delete());
		await router.invalidate();
		await navigate({ to: "/projects" });
	}

	return (
		<div className="mx-auto flex min-h-0 w-full max-w-4xl flex-1 flex-col overflow-y-auto px-4 py-8">
			<div className="flex flex-wrap items-center gap-3 pb-2">
				<h1 className="text-2xl font-semibold">{project.name}</h1>
				<Badge variant="outline">{roleLabels[project.myRole]()}</Badge>
				{project.state !== "active" && (
					<Badge variant="outline">{project.state}</Badge>
				)}
				<div className="ml-auto flex items-center gap-2">
					{canWrite && (
						<Button
							onClick={() => {
								setTab("threads");
								setNewThread(true);
							}}
						>
							<PlusIcon data-icon="inline-start" />
							{m.thread_new()}
						</Button>
					)}
					{canWrite && (
						<Button
							variant="outline"
							onClick={() => {
								setTab("issues");
								setNewIssue(true);
							}}
						>
							<ClipboardListIcon data-icon="inline-start" />
							{m.issue_new()}
						</Button>
					)}
				</div>
			</div>
			{project.description && (
				<p className="pb-3 text-sm text-muted-foreground">
					{project.description}
				</p>
			)}
			<div className="pb-6">
				<ToggleGroup
					variant="outline"
					spacing={0}
					value={[tab]}
					onValueChange={([value]) => value && setTab(value as Tab)}
				>
					{tabs.map((item) => (
						<ToggleGroupItem key={item.value} value={item.value}>
							{item.label()}
						</ToggleGroupItem>
					))}
				</ToggleGroup>
			</div>

			{tab === "conversations" && (
				<ProjectChats
					projectId={project.id}
					conversations={projectConversations}
					agents={chatAgents}
					canChat={project.state === "active"}
				/>
			)}

			{tab === "threads" && (
				<ThreadsList
					projectId={project.id}
					threads={threads}
					members={members}
					issues={issues}
					currentUserId={user.id}
					myAgentIds={myAgentIds}
					canWrite={canWrite}
					newOpen={newThread}
					onNewOpen={setNewThread}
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
								onChange={(event) => setIssueSearch(event.currentTarget.value)}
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
							<ToggleGroupItem value="board">{m.board_board()}</ToggleGroupItem>
							<ToggleGroupItem value="list">{m.board_list()}</ToggleGroupItem>
						</ToggleGroup>
						{canWrite && !newIssue && (
							<Button
								size="sm"
								className="ml-auto"
								onClick={() => setNewIssue(true)}
							>
								<PlusIcon data-icon="inline-start" />
								{m.issue_new()}
							</Button>
						)}
					</div>
					{issueViews.length === 0 ? (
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
					threads={threads}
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

			{tab === "members" && (
				<ProjectMembers
					projectId={project.id}
					members={members}
					agents={agents}
					currentUserId={user.id}
					isOwner={owner}
					canWrite={canWrite}
					readOnlyNotice={
						project.state !== "active"
							? m.project_archived_read_only()
							: project.myRole !== "owner"
								? m.member_read_only()
								: undefined
					}
				/>
			)}

			{tab === "statuses" && (
				<ProjectStatuses
					projectId={project.id}
					statuses={statuses}
					canWrite={canWrite}
					readOnlyNotice={
						project.state !== "active"
							? m.project_archived_read_only()
							: project.myRole === "viewer"
								? m.status_read_only()
								: undefined
					}
				/>
			)}

			{tab === "settings" && (
				<section className="flex flex-col gap-6">
					<ProjectDetails project={project} canWrite={canWrite} />
					<div className="rounded-lg border p-4">
						<h2 className="pb-2 text-sm font-medium">{m.project_brief()}</h2>
						{canWrite ? (
							<form onSubmit={saveBrief} className="flex flex-col gap-3">
								<Textarea
									id="project-brief"
									aria-label={m.project_brief()}
									value={brief}
									maxLength={20_000}
									rows={10}
									placeholder={m.project_brief_placeholder()}
									onChange={(event) => {
										setBrief(event.currentTarget.value);
										setBriefStatus(undefined);
									}}
								/>
								<div className="flex items-center gap-3">
									<Button
										type="submit"
										disabled={savingBrief || brief === project.brief}
									>
										{m.project_brief_save()}
									</Button>
									{briefStatus === "saved" && (
										<p className="text-sm text-muted-foreground">
											{m.project_brief_saved()}
										</p>
									)}
									{briefStatus === "failed" && (
										<p className="text-sm text-destructive">
											{m.project_brief_failed()}
										</p>
									)}
								</div>
							</form>
						) : (
							<p className="whitespace-pre-wrap text-sm">
								{project.brief || m.project_brief_empty()}
							</p>
						)}
						<p className="pt-2 text-xs text-muted-foreground">
							{m.project_brief_hint()}
						</p>
					</div>

					<IssueTypeFieldsSettings
						projectId={project.id}
						types={types}
						fields={fields}
						typeFields={typeFields}
						canWrite={canWrite}
					/>

					<ProjectUsage projectId={project.id} />

					{owner && project.state !== "deleting" && (
						<div className="flex flex-col gap-3">
							<h2 className="text-sm font-medium text-muted-foreground">
								{m.project_settings()}
							</h2>
							{project.state === "active" ? (
								<Button variant="outline" onClick={archive}>
									{m.project_archive()}
								</Button>
							) : (
								<>
									<Button variant="outline" onClick={unarchive}>
										{m.project_unarchive()}
									</Button>
									<div className="flex flex-col gap-3 rounded-lg border border-destructive/40 p-4">
										<p className="text-sm text-muted-foreground">
											{m.project_delete_hint()}
										</p>
										<Field>
											<FieldLabel htmlFor="delete-project-name">
												{m.project_delete_confirm_label()}
											</FieldLabel>
											<Input
												id="delete-project-name"
												value={deleteName}
												onChange={(event) =>
													setDeleteName(event.currentTarget.value)
												}
											/>
										</Field>
										<Button
											variant="destructive"
											disabled={deleteName !== project.name}
											onClick={destroy}
										>
											{m.project_delete()}
										</Button>
									</div>
								</>
							)}
						</div>
					)}
				</section>
			)}

			{project.state !== "active" ? (
				<p className="mt-auto pt-6 text-center text-sm text-muted-foreground">
					{m.project_archived_read_only()}
				</p>
			) : project.myRole === "viewer" ? (
				<p className="mt-auto pt-6 text-center text-sm text-muted-foreground">
					{m.project_viewer_read_only()}
				</p>
			) : null}
		</div>
	);
}

/** The Project's name and description, editable by an Owner or Editor while it is active. */
function ProjectDetails({
	project,
	canWrite,
}: {
	project: { id: string; name: string; description: string | null };
	canWrite: boolean;
}) {
	const router = useRouter();
	const [name, setName] = useState(project.name);
	const [description, setDescription] = useState(project.description ?? "");
	const [saving, setSaving] = useState(false);
	const [status, setStatus] = useState<"saved" | "failed">();

	async function save(event: React.FormEvent) {
		event.preventDefault();
		if (saving || !name.trim()) return;
		setSaving(true);
		setStatus(undefined);
		try {
			const { error } = await api()
				.api.projects({ id: project.id })
				.patch({ name: name.trim(), description });
			setStatus(error ? "failed" : "saved");
			if (!error) await router.invalidate();
		} finally {
			setSaving(false);
		}
	}

	return (
		<div className="rounded-lg border p-4">
			<h2 className="pb-1 text-sm font-medium">{m.project_settings()}</h2>
			<p className="pb-3 text-sm text-muted-foreground">{m.settings_hint()}</p>
			{canWrite ? (
				<form onSubmit={save} className="flex flex-col gap-3">
					<Field>
						<FieldLabel htmlFor="settings-project-name">
							{m.settings_name()}
						</FieldLabel>
						<Input
							id="settings-project-name"
							value={name}
							maxLength={100}
							onChange={(event) => {
								setName(event.currentTarget.value);
								setStatus(undefined);
							}}
						/>
					</Field>
					<Field>
						<FieldLabel htmlFor="settings-project-description">
							{m.settings_description()}
						</FieldLabel>
						<Textarea
							id="settings-project-description"
							value={description}
							maxLength={500}
							rows={3}
							onChange={(event) => {
								setDescription(event.currentTarget.value);
								setStatus(undefined);
							}}
						/>
					</Field>
					<div className="flex items-center gap-3">
						<Button
							type="submit"
							disabled={
								saving ||
								!name.trim() ||
								(name.trim() === project.name &&
									description === (project.description ?? ""))
							}
						>
							{m.settings_save()}
						</Button>
						{status === "saved" && (
							<p className="text-sm text-muted-foreground">
								{m.settings_saved()}
							</p>
						)}
						{status === "failed" && (
							<p className="text-sm text-destructive">{m.settings_failed()}</p>
						)}
					</div>
				</form>
			) : (
				<div className="flex flex-col gap-1 text-sm">
					<p className="font-medium">{project.name}</p>
					{project.description && (
						<p className="text-muted-foreground">{project.description}</p>
					)}
				</div>
			)}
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

const usagePresets: Record<UsagePreset | "custom", () => string> = {
	today: m.usage_today,
	"7d": m.usage_7d,
	"30d": m.usage_30d,
	month: m.usage_month,
	custom: m.usage_custom,
};

const fetchProjectUsage = (id: string, range: { from: string; to: string }) =>
	ok(
		api()
			.api.projects({ id })
			.usage.get({ query: { ...range, group: "user" } }),
	);
type ProjectUsageData = Awaited<ReturnType<typeof fetchProjectUsage>>;

/** The Project's Usage over a range, by the Member who ran each request, read-only. */
function ProjectUsage({ projectId }: { projectId: string }) {
	const [preset, setPreset] = useState<UsagePreset | "custom">("month");
	const [custom, setCustom] = useState({ from: "", to: "" });
	const [data, setData] = useState<ProjectUsageData>();
	const [error, setError] = useState("");

	// fetched in the browser, whose time zone draws the days
	useEffect(() => {
		if (preset === "custom" && !(custom.from && custom.to)) return;
		let current = true;
		fetchProjectUsage(
			projectId,
			usageRange(preset === "custom" ? custom : preset),
		).then(
			(result) => {
				if (!current) return;
				setData(result);
				setError("");
			},
			(e) => current && setError(errorText(e)),
		);
		return () => {
			current = false;
		};
	}, [projectId, preset, custom]);

	const locale = getLocale();
	const number = (n: number) => n.toLocaleString(locale);
	const usd = (n: number) =>
		n.toLocaleString(locale, {
			style: "currency",
			currency: "USD",
			maximumFractionDigits: 4,
		});

	return (
		<section className="flex flex-col gap-3">
			<div>
				<h2 className="text-sm font-medium text-muted-foreground">
					{m.project_usage()}
				</h2>
				<p className="text-sm text-muted-foreground">
					{m.project_usage_hint()}
				</p>
			</div>
			<div className="flex flex-wrap items-center gap-3">
				<ToggleGroup
					variant="outline"
					spacing={0}
					value={[preset]}
					onValueChange={([p]) => p && setPreset(p as typeof preset)}
				>
					{(Object.keys(usagePresets) as (keyof typeof usagePresets)[]).map(
						(p) => (
							<ToggleGroupItem key={p} value={p}>
								{usagePresets[p]()}
							</ToggleGroupItem>
						),
					)}
				</ToggleGroup>
				{preset === "custom" && (
					<div className="flex items-center gap-2">
						<Input
							type="date"
							aria-label={m.usage_from()}
							value={custom.from}
							onChange={(event) =>
								setCustom({ ...custom, from: event.currentTarget.value })
							}
						/>
						<span>–</span>
						<Input
							type="date"
							aria-label={m.usage_to()}
							value={custom.to}
							onChange={(event) =>
								setCustom({ ...custom, to: event.currentTarget.value })
							}
						/>
					</div>
				)}
			</div>
			{error && <p className="text-sm text-destructive">{error}</p>}
			<div className="overflow-x-auto rounded-xl border">
				<Table>
					<TableHeader>
						<TableRow>
							<TableHead>{m.usage_user()}</TableHead>
							<TableHead className="text-right">{m.usage_requests()}</TableHead>
							<TableHead className="text-right">{m.usage_input()}</TableHead>
							<TableHead className="text-right">{m.usage_output()}</TableHead>
							<TableHead className="text-right">
								{m.usage_cache_read()}
							</TableHead>
							<TableHead className="text-right">
								{m.usage_cache_write()}
							</TableHead>
							<TableHead className="text-right">{m.usage_cost()}</TableHead>
						</TableRow>
					</TableHeader>
					<TableBody>
						{data?.rows.length === 0 && (
							<TableRow>
								<TableCell
									colSpan={7}
									className="text-center text-muted-foreground"
								>
									{m.usage_none()}
								</TableCell>
							</TableRow>
						)}
						{data?.rows.map((row) => (
							<TableRow key={row.key ?? ""}>
								<TableCell className="font-medium">{row.name}</TableCell>
								<TableCell className="text-right">
									{number(row.requests)}
								</TableCell>
								<TableCell className="text-right">
									{number(row.inputTokens)}
								</TableCell>
								<TableCell className="text-right">
									{number(row.outputTokens)}
								</TableCell>
								<TableCell className="text-right">
									{number(row.cacheReadTokens)}
								</TableCell>
								<TableCell className="text-right">
									{number(row.cacheWriteTokens)}
								</TableCell>
								<TableCell className="text-right">{usd(row.cost)}</TableCell>
							</TableRow>
						))}
					</TableBody>
					{data && data.rows.length > 0 && (
						<TableFooter>
							<TableRow>
								<TableCell className="font-medium">
									{m.project_usage_total()}
								</TableCell>
								<TableCell className="text-right">
									{number(data.totals.requests)}
								</TableCell>
								<TableCell className="text-right">
									{number(data.totals.inputTokens)}
								</TableCell>
								<TableCell className="text-right">
									{number(data.totals.outputTokens)}
								</TableCell>
								<TableCell className="text-right">
									{number(data.totals.cacheReadTokens)}
								</TableCell>
								<TableCell className="text-right">
									{number(data.totals.cacheWriteTokens)}
								</TableCell>
								<TableCell className="text-right">
									{usd(data.totals.cost)}
								</TableCell>
							</TableRow>
						</TableFooter>
					)}
				</Table>
			</div>
		</section>
	);
}
