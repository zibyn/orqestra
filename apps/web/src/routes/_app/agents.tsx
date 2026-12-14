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
	Loader2Icon,
	RefreshCwIcon,
} from "lucide-react";
import { useState } from "react";
import { Badge } from "#/components/ui/badge";
import { Button } from "#/components/ui/button";
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/components/ui/select";
import {
	type AgentRun,
	type AgentRunStatus,
	agentRunStatuses,
	agentRunStatusLabels,
	agentRunTitle,
	isAgentRunStatus,
} from "#/lib/agents";
import { api, ok } from "#/lib/api";
import { threadTime } from "#/lib/threads";
import { cn } from "#/lib/utils";
import { m } from "#/paraglide/messages";
import { getLocale } from "#/paraglide/runtime";

type AgentsSearch = {
	projectId?: string;
	agentId?: string;
	status?: AgentRunStatus;
};

type AgentsData = {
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
	loaderDeps: ({ search: { projectId, agentId, status } }) => ({
		projectId,
		agentId,
		status,
	}),
	loader: async ({ deps }) => {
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
			items: page.items as unknown as AgentRun[],
			next: page.next,
		};
	},
	pendingComponent: AgentsPending,
	errorComponent: AgentsError,
	component: AgentsPage,
});

function AgentsPending() {
	return (
		<div className="flex flex-1 items-center justify-center gap-2 text-sm text-muted-foreground">
			<Loader2Icon className="size-4 animate-spin" />
			{m.agents_loading()}
		</div>
	);
}

function AgentsError({ reset }: { error: unknown; reset: () => void }) {
	return (
		<div className="flex flex-1 flex-col items-center justify-center gap-3 px-4 py-10 text-center">
			<p className="text-lg font-medium">{m.agents_load_failed_title()}</p>
			<p className="text-sm text-muted-foreground">
				{m.agents_load_failed_hint()}
			</p>
			<Button variant="outline" size="sm" onClick={() => reset()}>
				<RefreshCwIcon data-icon="inline-start" />
				{m.agents_retry()}
			</Button>
		</div>
	);
}

const app = getRouteApi("/_app");

function AgentsPage() {
	const data = Route.useLoaderData();
	const search = Route.useSearch();
	const navigate = Route.useNavigate();
	const { projects, agents } = app.useLoaderData();
	const locale = getLocale();
	const [more, setMore] = useState<AgentsLoad | null>(null);
	const active = more && more.base === data ? more : null;
	const items = active ? [...data.items, ...active.items] : data.items;
	const next = active ? active.next : data.next;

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

	const setFilter = (next: AgentsSearch) =>
		void navigate({
			search: {
				projectId: next.projectId || undefined,
				agentId: next.agentId || undefined,
				status: next.status,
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
					<p className="text-sm text-muted-foreground">{m.agents_hint()}</p>
				</header>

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
					<div className="flex flex-col items-center gap-2 rounded-xl border border-dashed py-12 text-center">
						<BotIcon className="size-8 text-muted-foreground" />
						<p className="text-lg font-medium">{m.agents_empty_title()}</p>
						<p className="max-w-md text-sm text-muted-foreground">
							{m.agents_empty_hint()}
						</p>
					</div>
				)}

				{next && (
					<div className="flex flex-col items-center gap-2">
						<Button
							variant="outline"
							disabled={active?.loading ?? false}
							onClick={() => void loadMore()}
						>
							{active?.loading && (
								<Loader2Icon
									data-icon="inline-start"
									className="animate-spin"
								/>
							)}
							{m.agents_load_more()}
						</Button>
						{active?.error && (
							<p className="text-sm text-destructive">{active.error}</p>
						)}
					</div>
				)}
			</div>
		</div>
	);
}

const statusDots: Record<AgentRunStatus, string> = {
	running: "animate-pulse bg-signal",
	waiting: "bg-amber-500",
	failed: "bg-destructive",
	idle: "bg-muted-foreground/50",
};

/** One Agent session: who and where it is, how it stands, when it changed, and the actions it allows. */
function AgentRunRow({ run, locale }: { run: AgentRun; locale: string }) {
	const router = useRouter();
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
					<BotIcon className="size-3" />
					{run.agentName}
				</Badge>
				<Badge variant="outline" className="gap-1">
					<FolderKanbanIcon className="size-3" />
					{run.projectName}
				</Badge>
				{run.projectState === "archived" && (
					<Badge variant="secondary">{m.agents_archived()}</Badge>
				)}
				<span className="min-w-0 flex-1 truncate font-medium">{title}</span>
				<span className="shrink-0 text-xs text-muted-foreground">
					{threadTime(run.updatedAt, locale)}
				</span>
			</div>
			<div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
				<Badge variant="outline" className="gap-1.5">
					<span
						className={cn("size-1.5 rounded-full", statusDots[run.status])}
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
								<Loader2Icon
									data-icon="inline-start"
									className="animate-spin"
								/>
							) : (
								<CircleStopIcon data-icon="inline-start" />
							)}
							{m.agents_stop()}
						</Button>
					)}
				</div>
			</div>
			{error && <p className="text-xs text-destructive">{error}</p>}
		</div>
	);
}
