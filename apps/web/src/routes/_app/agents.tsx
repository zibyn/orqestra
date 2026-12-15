import {
	createFileRoute,
	getRouteApi,
	Link,
	useRouter,
} from "@tanstack/react-router";
import {
	BotIcon,
	CircleStopIcon,
	FolderKanbanIcon,
	InboxIcon,
} from "lucide-react";
import { useState } from "react";
import { RouteError } from "#/components/RouteState";
import { Alert, AlertDescription } from "#/components/ui/alert";
import { Badge } from "#/components/ui/badge";
import { Button } from "#/components/ui/button";
import {
	Empty,
	EmptyContent,
	EmptyDescription,
	EmptyHeader,
	EmptyMedia,
	EmptyTitle,
} from "#/components/ui/empty";
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/components/ui/select";
import { Spinner } from "#/components/ui/spinner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "#/components/ui/tabs";
import { useTimeZone } from "#/hooks/use-time-zone";
import {
	type AgentMember,
	type AgentRun,
	type AgentRunStatus,
	type AgentRunSummary,
	agentRunStatuses,
	agentRunStatusLabels,
	agentRunSummaryKey,
	agentRunTitle,
	agentStatusDotClasses,
	isAgentRunStatus,
	summarizeAgentRuns,
} from "#/lib/agents";
import { api, ok } from "#/lib/api";
import { threadTime } from "#/lib/threads";
import { cn } from "#/lib/utils";
import { m } from "#/paraglide/messages";
import { getLocale } from "#/paraglide/runtime";

type AgentsTab = "team" | "sessions";

const agentsTabs = [
	{ value: "team", label: m.agents_tab_team },
	{ value: "sessions", label: m.agents_tab_sessions },
] as const;

const isAgentsTab = (value: unknown): value is AgentsTab =>
	value === "team" || value === "sessions";

type AgentsSearch = {
	tab?: AgentsTab;
	projectId?: string;
	agentId?: string;
	status?: AgentRunStatus;
};

type AgentsData = {
	tab: AgentsTab;
	members: AgentMember[];
	items: AgentRun[];
	next?: string;
};

type AgentsLoad = {
	base: AgentsData;
	items: AgentRun[];
	next?: string;
	loading: boolean;
	error: string;
};

const all = "all";

export const Route = createFileRoute("/_app/agents")({
	validateSearch: (search: Record<string, unknown>): AgentsSearch => ({
		tab: isAgentsTab(search.tab) ? search.tab : undefined,
		projectId:
			typeof search.projectId === "string" && search.projectId
				? search.projectId
				: undefined,
		agentId:
			typeof search.agentId === "string" && search.agentId
				? search.agentId
				: undefined,
		status: isAgentRunStatus(search.status) ? search.status : undefined,
	}),
	loaderDeps: ({ search: { tab, projectId, agentId, status } }) => ({
		tab: tab ?? "team",
		projectId,
		agentId,
		status,
	}),
	loader: async ({ deps }): Promise<AgentsData> => {
		if (deps.tab === "team") {
			const [members, page] = await Promise.all([
				ok(api().api.agents.members.get()),
				ok(api().api.agents.runs.get({ query: { limit: 100 } })),
			]);
			return {
				tab: "team",
				members: members as unknown as AgentMember[],
				items: page.items as unknown as AgentRun[],
				next: page.next,
			};
		}
		const page = await ok(
			api().api.agents.runs.get({
				query: {
					...(deps.projectId ? { projectId: deps.projectId } : {}),
					...(deps.agentId ? { agentId: deps.agentId } : {}),
					...(deps.status ? { status: deps.status } : {}),
					limit: 100,
				},
			}),
		);
		return {
			tab: "sessions",
			members: [],
			items: page.items as unknown as AgentRun[],
			next: page.next,
		};
	},
	errorComponent: RouteError,
	component: AgentsPage,
});

const app = getRouteApi("/_app");

function AgentsPage() {
	const data = Route.useLoaderData();
	const search = Route.useSearch();
	const navigate = Route.useNavigate();
	const { projects, agents } = app.useLoaderData();
	const locale = getLocale();
	const tab: AgentsTab = search.tab ?? "team";
	const [more, setMore] = useState<AgentsLoad | null>(null);
	const active = more && more.base === data ? more : null;
	const items =
		data.tab === "sessions" && active
			? [...data.items, ...active.items]
			: data.items;
	const next = data.tab === "sessions" && active ? active.next : data.next;
	const summaries = summarizeAgentRuns(data.items);

	const loadMore = async () => {
		if (!next || active?.loading) return;
		const base = data;
		const cursor = next;
		const loaded = active?.items ?? [];
		setMore({
			base,
			items: loaded,
			next: cursor,
			loading: true,
			error: "",
		});
		try {
			const page = await ok(
				api().api.agents.runs.get({
					query: {
						...(search.projectId ? { projectId: search.projectId } : {}),
						...(search.agentId ? { agentId: search.agentId } : {}),
						...(search.status ? { status: search.status } : {}),
						cursor,
						limit: 100,
					},
				}),
			);
			setMore((current) =>
				current?.base === base
					? {
							base,
							items: [
								...current.items,
								...(page.items as unknown as AgentRun[]),
							],
							next: page.next,
							loading: false,
							error: "",
						}
					: current,
			);
		} catch {
			setMore((current) =>
				current?.base === base
					? {
							...current,
							loading: false,
							error: m.agents_load_more_failed(),
						}
					: current,
			);
		}
	};

	// Every Agent either an Agent Definition offers or a loaded session names, so the filter still
	// knows names while offline or after an Agent Definition is gone.
	const agentNames = new Map<string, string>(
		agents.map((agent) => [agent.id, agent.name]),
	);
	for (const run of items)
		if (!agentNames.has(run.agentId))
			agentNames.set(run.agentId, run.agentName);
	if (search.agentId && !agentNames.has(search.agentId))
		agentNames.set(search.agentId, search.agentId);
	const agentOptions = [...agentNames]
		.map(([id, name]) => ({ id, name }))
		.sort((a, b) => a.name.localeCompare(b.name));

	const setFilter = (nextFilter: AgentsSearch) =>
		void navigate({
			search: {
				tab: search.tab,
				projectId: nextFilter.projectId || undefined,
				agentId: nextFilter.agentId || undefined,
				status: nextFilter.status,
			},
			replace: true,
		});

	return (
		<div className="flex-1 overflow-y-auto px-4 py-6 md:px-10 md:py-10">
			<div className="mx-auto flex w-full max-w-4xl flex-col gap-6">
				<header className="flex flex-col gap-1">
					<h1 className="text-2xl font-semibold tracking-tight">
						{m.agents_page()}
					</h1>
					<p className="text-sm text-muted-foreground">
						{tab === "team" ? m.agents_team_hint() : m.agents_hint()}
					</p>
				</header>

				<Tabs value={tab} className="gap-6">
					<TabsList
						variant="line"
						aria-label={m.agents_tabs()}
						className="w-full flex-wrap justify-start gap-1 border-b"
					>
						{agentsTabs.map((item) => (
							<TabsTrigger
								key={item.value}
								value={item.value}
								nativeButton={false}
								className="flex-none"
								render={
									<Link
										to="/agents"
										search={{
											tab: item.value,
											projectId: search.projectId,
											agentId: search.agentId,
											status: search.status,
										}}
									/>
								}
							>
								{item.label()}
							</TabsTrigger>
						))}
					</TabsList>

					<TabsContent value="team" className="flex flex-col gap-4">
						{data.members.length ? (
							<ul className="flex flex-col divide-y rounded-xl border">
								{data.members.map((member) => {
									const summary = summaries[
										agentRunSummaryKey(member.projectId, member.agentId)
									] ?? {
										status: "idle",
										activeCount: 0,
										totalCount: 0,
									};
									return (
										<li key={`${member.projectId}:${member.agentId}`}>
											<AgentMemberRow member={member} summary={summary} />
										</li>
									);
								})}
							</ul>
						) : (
							<Empty className="border">
								<EmptyHeader>
									<EmptyMedia variant="icon">
										<BotIcon />
									</EmptyMedia>
									<EmptyTitle>{m.agents_team_empty_title()}</EmptyTitle>
									<EmptyDescription>
										{m.agents_team_empty_hint()}
									</EmptyDescription>
								</EmptyHeader>
								<EmptyContent>
									{projects.length ? (
										<div className="flex flex-wrap justify-center gap-2">
											{projects.map((project) => (
												<Button
													key={project.id}
													variant="outline"
													size="sm"
													nativeButton={false}
													render={
														<Link
															to="/projects/$projectId"
															params={{ projectId: project.id }}
															search={{ tab: "settings", section: "members" }}
														/>
													}
												>
													{m.agents_team_empty_project({
														name: project.name,
													})}
												</Button>
											))}
										</div>
									) : (
										<Button
											variant="outline"
											size="sm"
											nativeButton={false}
											render={<Link to="/projects" />}
										>
											{m.agents_team_empty_action()}
										</Button>
									)}
								</EmptyContent>
							</Empty>
						)}
					</TabsContent>

					<TabsContent value="sessions" className="flex flex-col gap-4">
						<div className="flex flex-wrap items-center gap-2">
							<Select
								items={[
									{ value: all, label: m.agents_filter_all_projects() },
									...projects.map((project) => ({
										value: project.id,
										label: project.name,
									})),
								]}
								value={search.projectId ?? all}
								onValueChange={(value) =>
									setFilter({
										...search,
										projectId: value === all ? undefined : (value ?? undefined),
									})
								}
							>
								<SelectTrigger
									className="w-52"
									aria-label={m.agents_filter_project()}
								>
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									<SelectGroup>
										<SelectItem value={all}>
											{m.agents_filter_all_projects()}
										</SelectItem>
										{projects.map((project) => (
											<SelectItem key={project.id} value={project.id}>
												{project.name}
											</SelectItem>
										))}
									</SelectGroup>
								</SelectContent>
							</Select>
							<Select
								items={[
									{ value: all, label: m.agents_filter_all_agents() },
									...agentOptions.map((agent) => ({
										value: agent.id,
										label: agent.name,
									})),
								]}
								value={search.agentId ?? all}
								onValueChange={(value) =>
									setFilter({
										...search,
										agentId: value === all ? undefined : (value ?? undefined),
									})
								}
							>
								<SelectTrigger
									className="w-48"
									aria-label={m.agents_filter_agent()}
								>
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									<SelectGroup>
										<SelectItem value={all}>
											{m.agents_filter_all_agents()}
										</SelectItem>
										{agentOptions.map((agent) => (
											<SelectItem key={agent.id} value={agent.id}>
												{agent.name}
											</SelectItem>
										))}
									</SelectGroup>
								</SelectContent>
							</Select>
							<Select
								items={[
									{ value: all, label: m.agents_filter_all_statuses() },
									...agentRunStatuses.map((status) => ({
										value: status,
										label: agentRunStatusLabels[status](),
									})),
								]}
								value={search.status ?? all}
								onValueChange={(value) =>
									setFilter({
										...search,
										status:
											value === all
												? undefined
												: isAgentRunStatus(value)
													? value
													: undefined,
									})
								}
							>
								<SelectTrigger
									className="w-44"
									aria-label={m.agents_filter_status()}
								>
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									<SelectGroup>
										<SelectItem value={all}>
											{m.agents_filter_all_statuses()}
										</SelectItem>
										{agentRunStatuses.map((status) => (
											<SelectItem key={status} value={status}>
												{agentRunStatusLabels[status]()}
											</SelectItem>
										))}
									</SelectGroup>
								</SelectContent>
							</Select>
						</div>

						{items.length ? (
							<ul className="flex flex-col divide-y rounded-xl border">
								{items.map((run) => (
									<li key={run.id}>
										<AgentRunRow run={run} locale={locale} />
									</li>
								))}
							</ul>
						) : (
							<Empty className="border">
								<EmptyHeader>
									<EmptyMedia variant="icon">
										<BotIcon />
									</EmptyMedia>
									<EmptyTitle>{m.agents_empty_title()}</EmptyTitle>
									<EmptyDescription>{m.agents_empty_hint()}</EmptyDescription>
								</EmptyHeader>
							</Empty>
						)}

						{next && (
							<div className="flex flex-col items-center gap-2">
								<Button
									variant="outline"
									disabled={active?.loading ?? false}
									onClick={() => void loadMore()}
								>
									{active?.loading && <Spinner data-icon="inline-start" />}
									{m.agents_load_more()}
								</Button>
								{active?.error && (
									<Alert variant="destructive" className="w-full max-w-md">
										<AlertDescription>{active.error}</AlertDescription>
									</Alert>
								)}
							</div>
						)}
					</TabsContent>
				</Tabs>
			</div>
		</div>
	);
}

const memberRoleLabels: Record<AgentMember["role"], () => string> = {
	editor: m.project_role_editor,
	viewer: m.project_role_viewer,
};

/** One Agent teammate: who it is, where it works, who sponsors it, and what it is doing now. */
function AgentMemberRow({
	member,
	summary,
}: {
	member: AgentMember;
	summary: AgentRunSummary;
}) {
	return (
		<div className="flex flex-wrap items-start justify-between gap-2 px-4 py-3">
			<div className="flex min-w-0 flex-1 flex-col gap-1">
				<div className="flex min-w-0 flex-wrap items-center gap-2">
					<Link
						to="/projects/$projectId"
						params={{ projectId: member.projectId }}
						search={{ tab: "settings", section: "agents" }}
						title={m.project_settings_agents()}
						className="flex min-w-0 items-center gap-2 rounded-sm font-medium hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
					>
						<BotIcon className="size-4 shrink-0" />
						<span className="truncate">{member.agentName}</span>
					</Link>
					<Badge variant="outline">{memberRoleLabels[member.role]()}</Badge>
					{member.projectState === "archived" && (
						<Badge variant="secondary">{m.agents_archived()}</Badge>
					)}
				</div>
				{member.agentDescription && (
					<p className="text-sm text-muted-foreground">
						{member.agentDescription}
					</p>
				)}
				<div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
					<Link
						to="/projects/$projectId"
						params={{ projectId: member.projectId }}
						className="inline-flex items-center gap-1 hover:text-foreground"
					>
						<FolderKanbanIcon className="size-3.5" />
						{member.projectName}
					</Link>
					<span>{m.member_sponsor_of({ name: member.sponsorName })}</span>
					<span>
						{m.agents_team_sessions({
							active: summary.activeCount,
							total: summary.totalCount,
						})}
					</span>
				</div>
			</div>
			<Badge
				variant="outline"
				title={m.issue_agent_status_title()}
				className="gap-1.5"
			>
				<span
					className={cn(
						"size-1.5 rounded-full",
						agentStatusDotClasses[summary.status],
					)}
				/>
				{agentRunStatusLabels[summary.status]()}
			</Badge>
		</div>
	);
}

/** One Agent session: who and where it is, how it stands, when it changed, and the actions it allows. */
function AgentRunRow({ run, locale }: { run: AgentRun; locale: string }) {
	const router = useRouter();
	const timeZone = useTimeZone();
	const [stopping, setStopping] = useState(false);
	const [error, setError] = useState("");
	const title = agentRunTitle(run);
	const failure =
		run.status === "failed" && run.failure
			? run.failure === "spending_limit"
				? m.run_failed_spending_limit()
				: m.run_failed()
			: "";

	const body = (
		<>
			<div className="flex min-w-0 flex-wrap items-center gap-2">
				<Badge variant="outline" className="gap-1">
					<BotIcon />
					{run.agentName}
				</Badge>
				<Badge variant="outline" className="gap-1">
					<FolderKanbanIcon />
					{run.projectName}
				</Badge>
				{run.projectState === "archived" && (
					<Badge variant="secondary">{m.agents_archived()}</Badge>
				)}
				<span className="min-w-0 flex-1 truncate font-medium">{title}</span>
				<span className="shrink-0 text-xs text-muted-foreground">
					{threadTime(run.updatedAt, locale, timeZone)}
				</span>
			</div>
			<div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
				<Badge variant="outline" className="gap-1.5">
					<span
						className={cn(
							"size-1.5 rounded-full",
							agentStatusDotClasses[run.status],
						)}
					/>
					{agentRunStatusLabels[run.status]()}
				</Badge>
				{run.status === "waiting" && <span>{m.agents_waiting_reason()}</span>}
				{failure && <span className="text-destructive">{failure}</span>}
			</div>
		</>
	);
	const linkClass =
		"flex min-w-0 flex-1 flex-col gap-2 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

	const stop = async () => {
		setStopping(true);
		setError("");
		try {
			await ok(api().api.conversations({ id: run.id }).stop.post());
			await router.invalidate();
		} catch {
			setError(m.agents_stop_failed());
		} finally {
			setStopping(false);
		}
	};

	return (
		<div className="flex flex-col gap-2 px-4 py-3">
			<div className="flex items-start gap-3">
				{run.kind === "issue" && run.issueId ? (
					<Link
						to="/projects/$projectId/issues/$issueId"
						params={{ projectId: run.projectId, issueId: run.issueId }}
						hash={run.status === "waiting" ? "issue-question" : undefined}
						className={linkClass}
					>
						{body}
					</Link>
				) : (
					<Link
						to="/c/$conversationId"
						params={{ conversationId: run.id }}
						className={linkClass}
					>
						{body}
					</Link>
				)}
				<div className="flex shrink-0 items-center gap-1">
					{run.status === "waiting" && (
						<Button
							variant="outline"
							size="sm"
							nativeButton={false}
							render={<Link to="/inbox" search={{ reason: "question" }} />}
						>
							<InboxIcon data-icon="inline-start" />
							{m.agents_open_inbox()}
						</Button>
					)}
					{run.status === "running" && run.canStop && (
						<Button
							variant="outline"
							size="sm"
							disabled={stopping}
							onClick={() => void stop()}
						>
							{stopping ? (
								<Spinner data-icon="inline-start" />
							) : (
								<CircleStopIcon data-icon="inline-start" />
							)}
							{m.agents_stop()}
						</Button>
					)}
				</div>
			</div>
			{error && (
				<Alert variant="destructive">
					<AlertDescription>{error}</AlertDescription>
				</Alert>
			)}
		</div>
	);
}
