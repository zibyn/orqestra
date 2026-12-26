import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import { BotIcon, PlusIcon, SearchIcon } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { Alert, AlertDescription } from "#/components/ui/alert";
import { Badge } from "#/components/ui/badge";
import { Button } from "#/components/ui/button";
import { Empty, EmptyHeader, EmptyTitle } from "#/components/ui/empty";
import {
	InputGroup,
	InputGroupAddon,
	InputGroupInput,
} from "#/components/ui/input-group";
import {
	Item,
	ItemContent,
	ItemDescription,
	ItemGroup,
	ItemTitle,
} from "#/components/ui/item";
import { Spinner } from "#/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "#/components/ui/toggle-group";
import { api, ok } from "#/lib/api";
import { useCursorPages } from "#/lib/cursor-pages";
import {
	type IssueListSummary,
	issueErrorText,
	statusLabels,
	type WorkspaceMember,
} from "#/lib/issues";
import { memberName } from "#/lib/threads";
import { cn } from "#/lib/utils";
import {
	moveHighlight,
	panelIssueQuery,
	resolveWorkspacePanel,
	type WorkspacePanelSearch,
	type WorkspacePanelView,
	workspacePanelCursorKey,
	workspacePanelPageSize,
	workspacePanelViews,
} from "#/lib/workspace-view";
import { m } from "#/paraglide/messages";

type PanelWorkspace = {
	id: string;
	state: "active" | "archived" | "deleting";
	myRole: "owner" | "editor" | "viewer";
};

type PanelIssuePage = { issues: IssueListSummary[]; next?: string };

/** The derived progress badges one Issue row shows; read from existing records, never maintained by hand. */
function IssueProgressBadges({ issue }: { issue: IssueListSummary }) {
	const { progress } = issue;
	const badges: { key: string; label: string; destructive?: boolean }[] = [];
	if (issue.status === "closed")
		badges.push({ key: "closed", label: statusLabels.closed() });
	if (progress.draft)
		badges.push({ key: "draft", label: m.panel_progress_draft() });
	if (progress.waitingQuestions > 0)
		badges.push({
			key: "waiting",
			label: m.panel_progress_waiting({ count: progress.waitingQuestions }),
		});
	if (progress.waitingAgents > 0 && progress.waitingQuestions === 0)
		badges.push({
			key: "waiting-agent",
			label: m.panel_progress_waiting_agent(),
		});
	if (progress.runningAgents > 0)
		badges.push({
			key: "running",
			label: m.panel_progress_running({ count: progress.runningAgents }),
		});
	if (progress.failedAgents > 0)
		badges.push({
			key: "failed",
			label: m.panel_progress_failed({ count: progress.failedAgents }),
			destructive: true,
		});
	if (progress.unreviewedDeliverables > 0)
		badges.push({
			key: "review",
			label: m.panel_progress_review({
				count: progress.unreviewedDeliverables,
			}),
		});
	if (progress.deliverables > 0)
		badges.push({
			key: "delivered",
			label: m.panel_progress_delivered({ count: progress.deliverables }),
		});
	if (!badges.length) return null;
	return (
		<div className="flex flex-wrap items-center gap-1">
			{badges.map((badge) => (
				<Badge
					key={badge.key}
					variant={badge.destructive ? "destructive" : "outline"}
				>
					{badge.label}
				</Badge>
			))}
		</div>
	);
}

/** The workspace's default communication panel: an Issue list beside the selected discussion. */
export function WorkspaceOverview({
	workspace,
	members,
	canWrite,
	panel,
	initialIssues,
	issueId,
	workspaceEmpty,
	onSelectView,
	onSearch,
	children,
}: {
	workspace: PanelWorkspace;
	members: WorkspaceMember[];
	canWrite: boolean;
	panel: WorkspacePanelSearch;
	initialIssues: PanelIssuePage;
	issueId: string | null;
	workspaceEmpty: boolean;
	onSelectView: (view: WorkspacePanelView) => void;
	onSearch: (q: string) => void;
	children: ReactNode;
}) {
	const navigate = useNavigate();
	const view = resolveWorkspacePanel(panel);
	const q = panel.panelQ ?? "";
	const [text, setText] = useState(q);
	const emitted = useRef(q);
	const [previousQ, setPreviousQ] = useState(q);
	const [highlightedId, setHighlightedId] = useState<string | null>(null);
	const { items, next, loading, error, loadMore } = useCursorPages<
		PanelIssuePage,
		IssueListSummary
	>({
		base: initialIssues,
		baseKey: workspacePanelCursorKey(view, q, initialIssues),
		items: initialIssues.issues,
		next: initialIssues.next,
		loadPage: async (cursor) => {
			const page = await ok(
				api()
					.api.workspaces({ id: workspace.id })
					.issues.get({
						query: panelIssueQuery(view, q, cursor, workspacePanelPageSize),
					}),
			);
			return { items: page.issues, next: page.next };
		},
		errorText: m.issue_error_unknown(),
	});

	// a URL change such as Back updates the box; our own debounced write does not clobber typing
	if (q !== previousQ) {
		setPreviousQ(q);
		if (q !== emitted.current) {
			emitted.current = q;
			setText(q);
		}
	}

	useEffect(() => {
		const trimmed = text.trim();
		if (trimmed === q) return;
		const timer = setTimeout(() => {
			emitted.current = trimmed;
			onSearch(trimmed);
		}, 300);
		return () => clearTimeout(timer);
	}, [text, q, onSearch]);

	const order = useMemo(() => items.map((issue) => issue.id), [items]);
	const activeHighlightedId =
		highlightedId && order.includes(highlightedId) ? highlightedId : null;

	useEffect(() => {
		if (issueId) return;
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
				setHighlightedId((current) => moveHighlight(order, current, 1));
			} else if (event.key === "k" || event.key === "ArrowUp") {
				event.preventDefault();
				setHighlightedId((current) => moveHighlight(order, current, -1));
			} else if (event.key === "Enter" && activeHighlightedId) {
				event.preventDefault();
				void navigate({
					to: "/workspaces/$workspaceId/issues/$issueId",
					params: { workspaceId: workspace.id, issueId: activeHighlightedId },
					search: true,
				});
			} else if (event.key === "Escape") {
				setHighlightedId(null);
			}
		}
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [issueId, order, activeHighlightedId, navigate, workspace.id]);

	const agentMembers = members.filter((member) => member.actorKind === "agent");

	function switchView(nextView: WorkspacePanelView) {
		if (nextView === view) return;
		onSelectView(nextView);
	}

	return (
		<div className="flex min-h-0 flex-1 gap-4">
			<aside
				aria-label={m.workspace_panel_list_label()}
				className={cn(
					"flex min-h-0 w-full flex-col gap-3 rounded-xl border bg-background p-3 lg:w-72 lg:shrink-0",
					(issueId || workspaceEmpty) && "hidden lg:flex",
				)}
			>
				<div className="flex flex-col gap-2">
					<ToggleGroup
						variant="outline"
						size="sm"
						spacing={0}
						aria-label={m.workspace_panel_list_label()}
						value={[view]}
						onValueChange={([value]) => {
							if (value === "mine" || value === "all" || value === "closed")
								switchView(value);
						}}
					>
						{workspacePanelViews.map((item) => (
							<ToggleGroupItem key={item.value} value={item.value}>
								{item.label()}
							</ToggleGroupItem>
						))}
					</ToggleGroup>
					<InputGroup className="h-8">
						<InputGroupAddon>
							<SearchIcon />
						</InputGroupAddon>
						<InputGroupInput
							type="search"
							aria-label={m.workspace_panel_search()}
							placeholder={m.workspace_panel_search()}
							value={text}
							onChange={(event) => setText(event.currentTarget.value)}
						/>
					</InputGroup>
				</div>

				{items.length ? (
					<div className="min-h-0 flex-1 overflow-y-auto">
						<ItemGroup className="gap-0 divide-y rounded-xl border">
							{items.map((issue) => (
								<Item
									key={issue.id}
									className={cn(
										"items-start px-3 py-2.5",
										(activeHighlightedId === issue.id ||
											issueId === issue.id) &&
											"bg-accent",
									)}
									onMouseEnter={() => setHighlightedId(issue.id)}
									render={
										<Link
											to="/workspaces/$workspaceId/issues/$issueId"
											params={{ workspaceId: workspace.id, issueId: issue.id }}
											search
										/>
									}
								>
									<ItemContent className="min-w-0 gap-1">
										<ItemTitle className="min-w-0">
											<span className="shrink-0 tabular-nums text-muted-foreground">
												#{issue.number}
											</span>
											<span className="truncate">{issue.title}</span>
										</ItemTitle>
										<IssueProgressBadges issue={issue} />
										{issue.participants.length > 0 && (
											<ItemDescription className="truncate">
												{issue.participants
													.map((participant) =>
														memberName(
															members,
															participant.actorKind,
															participant.actorId,
														),
													)
													.join(", ")}
											</ItemDescription>
										)}
									</ItemContent>
								</Item>
							))}
						</ItemGroup>
					</div>
				) : (
					<div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-4 text-center">
						<p className="text-sm text-muted-foreground">
							{workspaceEmpty
								? m.workspace_panel_empty_title()
								: q
									? m.workspace_panel_no_match()
									: view === "mine"
										? m.workspace_panel_no_related()
										: m.workspace_panel_no_match()}
						</p>
						{!workspaceEmpty && view === "mine" && !q && (
							<Button
								variant="outline"
								size="sm"
								onClick={() => switchView("all")}
							>
								{m.workspace_panel_view_all()}
							</Button>
						)}
					</div>
				)}

				{next && (
					<Button
						variant="outline"
						size="sm"
						disabled={loading}
						onClick={loadMore}
					>
						{loading && <Spinner data-icon="inline-start" />}
						{m.workspace_panel_load_more()}
					</Button>
				)}
				{error && (
					<Alert variant="destructive">
						<AlertDescription>{error}</AlertDescription>
					</Alert>
				)}

				{agentMembers.length === 0 && (
					<TopLevelNoAgentsHint workspace={workspace} members={members} />
				)}
			</aside>

			<section
				className={cn(
					"flex min-h-0 min-w-0 flex-1 flex-col",
					!issueId && "hidden lg:flex",
				)}
			>
				{issueId ? (
					children
				) : workspaceEmpty ? (
					<EmptyWorkspaceCreate
						workspace={workspace}
						members={members}
						canWrite={canWrite}
					/>
				) : (
					<div className="flex flex-1 items-center justify-center rounded-xl border bg-background p-8">
						<Empty>
							<EmptyHeader>
								<EmptyTitle className="text-base font-medium">
									{m.workspace_panel_select_issue()}
								</EmptyTitle>
							</EmptyHeader>
						</Empty>
					</div>
				)}
			</section>
		</div>
	);
}

/** The empty Workspace's first step: write one sentence and create an Issue without configuring Agents. */
function EmptyWorkspaceCreate({
	workspace,
	members,
	canWrite,
}: {
	workspace: PanelWorkspace;
	members: WorkspaceMember[];
	canWrite: boolean;
}) {
	const workspaceId = workspace.id;
	const router = useRouter();
	const navigate = useNavigate();
	const [title, setTitle] = useState("");
	const [creating, setCreating] = useState(false);
	const [error, setError] = useState("");

	async function create() {
		const text = title.trim();
		if (!text || creating || !canWrite) return;
		setCreating(true);
		setError("");
		try {
			const created = await ok(
				api().api.workspaces({ id: workspaceId }).issues.post({ title: text }),
			);
			setTitle("");
			await router.invalidate();
			await navigate({
				to: "/workspaces/$workspaceId/issues/$issueId",
				params: { workspaceId, issueId: created.issue.id },
				search: true,
			});
		} catch (e) {
			setError(issueErrorText(e));
		} finally {
			setCreating(false);
		}
	}

	return (
		<div className="flex flex-1 items-center justify-center rounded-xl border bg-background p-6">
			<div className="flex w-full max-w-md flex-col items-center gap-3 text-center">
				<h2 className="text-lg font-medium">
					{m.workspace_panel_empty_title()}
				</h2>
				<p className="text-sm text-muted-foreground">
					{m.workspace_panel_empty_hint()}
				</p>
				{canWrite && (
					<form
						className="flex w-full items-center gap-2"
						onSubmit={(event) => {
							event.preventDefault();
							void create();
						}}
					>
						<InputGroup className="flex-1">
							<InputGroupInput
								aria-label={m.workspace_panel_empty_placeholder()}
								placeholder={m.workspace_panel_empty_placeholder()}
								value={title}
								maxLength={200}
								onChange={(event) => setTitle(event.currentTarget.value)}
							/>
						</InputGroup>
						<Button type="submit" disabled={!title.trim() || creating}>
							{creating ? (
								<Spinner data-icon="inline-start" />
							) : (
								<PlusIcon data-icon="inline-start" />
							)}
							{creating
								? m.workspace_panel_creating()
								: m.issue_create_submit()}
						</Button>
					</form>
				)}
				{members.every((member) => member.actorKind !== "agent") && (
					<div className="w-full border-t pt-3 text-left text-xs text-muted-foreground">
						<TopLevelNoAgentsHint workspace={workspace} members={members} />
					</div>
				)}
				{error && (
					<Alert variant="destructive" className="w-full text-left">
						<AlertDescription>{error}</AlertDescription>
					</Alert>
				)}
			</div>
		</div>
	);
}

/** Shows the right way to add an Agent when the Workspace has none: Settings for the Owner, the Owner for others. */
function TopLevelNoAgentsHint({
	workspace,
	members,
}: {
	workspace: PanelWorkspace;
	members: WorkspaceMember[];
}) {
	const owner =
		members.find(
			(member) => member.actorKind === "user" && member.role === "owner",
		) ?? null;
	const ownerName = owner
		? memberName(members, "user", owner.actorId)
		: m.workspace_panel_owner_unknown();
	return (
		<div className="flex items-start gap-2 text-xs text-muted-foreground">
			<BotIcon className="mt-0.5 size-3.5 shrink-0" />
			{workspace.myRole === "owner" ? (
				<p>
					{m.workspace_panel_no_agents_owner()}{" "}
					<Link
						to="/workspaces/$workspaceId"
						params={{ workspaceId: workspace.id }}
						search={{ tab: "settings", section: "members" }}
						className="text-link underline-offset-2 hover:underline"
					>
						{m.workspace_agents_manage_members()}
					</Link>
				</p>
			) : (
				<p>{m.workspace_no_agents_member({ name: ownerName })}</p>
			)}
		</div>
	);
}
