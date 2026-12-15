import { useNavigate, useRouter } from "@tanstack/react-router";
import { ArrowLeftIcon } from "lucide-react";
import {
	createContext,
	type ReactNode,
	use,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { Alert, AlertDescription } from "#/components/ui/alert";
import { Badge } from "#/components/ui/badge";
import { Button } from "#/components/ui/button";
import {
	Command,
	CommandEmpty,
	CommandGroup,
	CommandInput,
	CommandItem,
	CommandList,
} from "#/components/ui/command";
import {
	Dialog,
	DialogClose,
	DialogContent,
	DialogDescription,
	DialogTitle,
} from "#/components/ui/dialog";
import { Separator } from "#/components/ui/separator";
import { useGlobalShortcuts } from "#/hooks/use-global-shortcuts";
import { api, ok } from "#/lib/api";
import type { IssuePatch } from "#/lib/issue-editor";
import {
	type IssuePriority,
	type IssueType,
	issueErrorText,
	memberLabel,
	type ProjectMember,
	type ProjectStatus,
	priorityLabels,
} from "#/lib/issues";
import {
	allProjectJumps,
	type NavigationProject,
	navigationActions,
	type ProjectJump,
	projectQuickActions,
} from "#/lib/navigation";
import { m } from "#/paraglide/messages";

/** The Project facts the command menu needs; the Project route supplies them. */
export type CommandProjectContext = {
	project: {
		id: string;
		name: string;
		state: "active" | "archived" | "deleting";
		myRole: "owner" | "editor" | "viewer";
	};
	statuses: ProjectStatus[];
	members: ProjectMember[];
	types: IssueType[];
	canWrite: boolean;
	openCreateIssue: () => void;
	/** The Issue highlighted in the list or board, if any. */
	highlightedIssueId: string | null;
};

type CommandMenuApi = {
	setProjectContext: (context: CommandProjectContext | null) => void;
	setOpenIssueId: (issueId: string | null) => void;
};

const CommandMenuContext = createContext<CommandMenuApi | null>(null);

/** The registration surface the Project route and the Issue overlay use to teach the menu their context. */
export function useCommandMenu() {
	const value = use(CommandMenuContext);
	if (!value)
		throw new Error("useCommandMenu must be used inside CommandMenuProvider");
	return value;
}

/**
 * Owns the command menu and the shortcuts sheet, and registers `Cmd/Ctrl+K` and `?` for the whole app. The
 * menu reads the current Project and Issue from what the routes register, so the shell stays free of Project
 * data.
 */
export function CommandMenuProvider({
	children,
	projects,
}: {
	children: ReactNode;
	projects: NavigationProject[];
}) {
	const [project, setProjectContext] = useState<CommandProjectContext | null>(
		null,
	);
	const [openIssueId, setOpenIssueId] = useState<string | null>(null);
	const [menuOpen, setMenuOpen] = useState(false);
	const [shortcutsOpen, setShortcutsOpen] = useState(false);
	const openMenu = useCallback(() => setMenuOpen(true), []);
	const openShortcuts = useCallback(() => setShortcutsOpen(true), []);
	useGlobalShortcuts({
		onCommandMenu: openMenu,
		onShortcuts: openShortcuts,
	});
	const registration = useMemo(
		() => ({ setProjectContext, setOpenIssueId }),
		[],
	);
	return (
		<CommandMenuContext value={registration}>
			{children}
			<CommandMenu
				open={menuOpen}
				onOpenChange={setMenuOpen}
				context={project}
				projects={projects}
				openIssueId={openIssueId}
			/>
			<ShortcutsDialog open={shortcutsOpen} onOpenChange={setShortcutsOpen} />
		</CommandMenuContext>
	);
}

type Picker = "status" | "priority" | "assign";

type SearchResults = {
	projects: { id: string; name: string }[];
	issues: {
		id: string;
		projectId: string;
		projectName: string;
		number: number;
		title: string;
	}[];
	conversations: {
		id: string;
		title: string;
		projectName?: string | null;
	}[];
};

const emptySearch: SearchResults = {
	projects: [],
	issues: [],
	conversations: [],
};

type CommandOption = {
	id: string;
	label: string;
	/** Extra words that should match the filter, such as English aliases. */
	keywords?: string;
	/** Secondary text shown beside the label, such as the Project name. */
	meta?: string;
	metaAsBadge?: boolean;
	disabled?: boolean;
	run: () => void | Promise<void>;
};

type CommandGroupModel = {
	key: string;
	heading?: string;
	options: CommandOption[];
};

const pickerTitle = (picker: Picker) =>
	picker === "status"
		? m.command_change_status()
		: picker === "priority"
			? m.command_set_priority()
			: m.command_assign();

/** The filterable command menu: navigation, Project targets and the highlighted or open Issue's actions. */
function CommandMenu({
	open,
	onOpenChange,
	context,
	projects,
	openIssueId,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	context: CommandProjectContext | null;
	projects: NavigationProject[];
	openIssueId: string | null;
}) {
	const navigate = useNavigate();
	const router = useRouter();
	const [query, setQuery] = useState("");
	const [picker, setPicker] = useState<Picker | null>(null);
	const [error, setError] = useState("");
	const [results, setResults] = useState<SearchResults>(emptySearch);
	const issueId = openIssueId ?? context?.highlightedIssueId ?? null;
	const sessionRef = useRef(0);

	// the query searches through the api after a short pause; a stale answer is dropped
	useEffect(() => {
		const q = query.trim();
		if (!open || picker || !q) {
			setResults(emptySearch);
			return;
		}
		let cancelled = false;
		setResults(emptySearch);
		const timer = window.setTimeout(async () => {
			try {
				const data = await ok(api().api.search.get({ query: { q } }));
				if (!cancelled) setResults(data);
			} catch {
				if (!cancelled) setResults(emptySearch);
			}
		}, 200);
		return () => {
			cancelled = true;
			window.clearTimeout(timer);
		};
	}, [open, picker, query]);

	// every closing starts the menu over, and so does every picker change
	const reset = useCallback(() => {
		sessionRef.current += 1;
		setQuery("");
		setPicker(null);
		setError("");
	}, []);

	const close = useCallback(() => {
		reset();
		onOpenChange(false);
	}, [onOpenChange, reset]);

	function handleOpenChange(next: boolean) {
		reset();
		onOpenChange(next);
	}

	function changePicker(next: Picker | null) {
		sessionRef.current += 1;
		setPicker(next);
		setQuery("");
		setError("");
	}

	const applyPatch = useCallback(
		async (patch: IssuePatch) => {
			if (!context || !issueId) return;
			const session = sessionRef.current;
			setError("");
			try {
				await ok(
					api()
						.api.projects({ id: context.project.id })
						.issues({ issueId })
						.patch(patch),
				);
				await router.invalidate();
				close();
			} catch (e) {
				if (sessionRef.current === session) setError(issueErrorText(e));
			}
		},
		[close, context, issueId, router],
	);

	const assign = useCallback(
		async (agentId: string) => {
			if (!context || !issueId) return;
			const session = sessionRef.current;
			setError("");
			try {
				await ok(
					api()
						.api.projects({ id: context.project.id })
						.issues({ issueId })
						.assign.post({ agentId, wake: false }),
				);
				await router.invalidate();
				close();
			} catch (e) {
				if (sessionRef.current === session) setError(issueErrorText(e));
			}
		},
		[close, context, issueId, router],
	);

	const copyIssueUrl = useCallback(async () => {
		if (!context || !issueId) return;
		const session = sessionRef.current;
		setError("");
		try {
			const url = `${window.location.origin}/projects/${context.project.id}/issues/${issueId}`;
			await navigator.clipboard.writeText(url);
			close();
		} catch {
			if (sessionRef.current === session) setError(m.command_copy_failed());
		}
	}, [close, context, issueId]);

	const navigationCommands: CommandOption[] = navigationActions().map(
		(action) => ({
			id: action.id,
			label: action.label,
			keywords: action.keywords,
			run: () => {
				close();
				void navigate({ to: action.route });
			},
		}),
	);

	const jumpCommands = (jumps: ProjectJump[]): CommandOption[] =>
		jumps.map((jump) => ({
			id: `project-${jump.id}`,
			label: jump.label,
			keywords: jump.keywords,
			run: () => {
				close();
				void navigate({
					to: "/projects/$projectId",
					params: { projectId: jump.projectId },
					search: jump.search,
				});
			},
		}));

	const projectCommands: CommandOption[] = context
		? projectQuickActions(context.project, {
				canWrite: context.canWrite,
			}).map((action) =>
				action.id === "new-issue"
					? {
							id: action.id,
							label: action.label,
							keywords: action.keywords,
							run: () => {
								close();
								context.openCreateIssue();
							},
						}
					: {
							id: action.id,
							label: action.label,
							keywords: action.keywords,
							run: () => {
								close();
								void navigate({
									to: "/projects/$projectId",
									params: { projectId: context.project.id },
									search: action.search ?? { tab: "settings" },
								});
							},
						},
			)
		: [];

	const globalProjectCommands: CommandOption[] =
		context || query.trim() ? [] : jumpCommands(allProjectJumps(projects));

	const issueCommands: CommandOption[] =
		context && issueId
			? [
					...(context.canWrite
						? [
								{
									id: "issue-status",
									label: m.command_change_status(),
									run: () => changePicker("status"),
								},
								{
									id: "issue-priority",
									label: m.command_set_priority(),
									run: () => changePicker("priority"),
								},
								{
									id: "issue-assign",
									label: m.command_assign(),
									run: () => changePicker("assign"),
								},
							]
						: []),
					{
						id: "issue-copy-url",
						label: m.command_copy_url(),
						run: copyIssueUrl,
					},
				]
			: [];

	const pickerCommands: CommandOption[] = (() => {
		if (!context || !picker) return [];
		if (picker === "status")
			return [...context.statuses]
				.sort((a, b) => a.position - b.position)
				.map((status) => ({
					id: `status-${status.id}`,
					label: status.name,
					run: () => applyPatch({ statusId: status.id }),
				}));
		if (picker === "priority")
			return (Object.keys(priorityLabels) as IssuePriority[]).map(
				(priority) => ({
					id: `priority-${priority}`,
					label: priorityLabels[priority](),
					run: () => applyPatch({ priority }),
				}),
			);
		const agents = context.members.filter(
			(member) => member.actorKind === "agent",
		);
		if (agents.length === 0)
			return [
				{
					id: "assign-none",
					label: m.command_no_agents(),
					disabled: true,
					run: () => {},
				},
			];
		return agents.map((member) => ({
			id: `assign-${member.actorId}`,
			label: memberLabel(member),
			run: () => assign(member.actorId),
		}));
	})();

	const searchProjectCommands: CommandOption[] = results.projects.map(
		(project) => ({
			id: `search-project-${project.id}`,
			label: project.name,
			keywords: `project ${project.name}`,
			run: () => {
				close();
				void navigate({
					to: "/projects/$projectId",
					params: { projectId: project.id },
					search: { tab: "overview" },
				});
			},
		}),
	);

	const searchIssueCommands: CommandOption[] = results.issues.map((issue) => ({
		id: `search-issue-${issue.id}`,
		label: `#${issue.number} — ${issue.title}`,
		keywords: `${issue.projectName} #${issue.number} ${issue.title}`,
		meta: issue.projectName,
		run: () => {
			close();
			void navigate({
				to: "/projects/$projectId/issues/$issueId",
				params: { projectId: issue.projectId, issueId: issue.id },
			});
		},
	}));

	const searchConversationCommands: CommandOption[] = results.conversations.map(
		(conversation) => ({
			id: `search-conversation-${conversation.id}`,
			label: conversation.title,
			keywords: conversation.projectName
				? `${conversation.projectName} ${conversation.title}`
				: conversation.title,
			meta: conversation.projectName ?? undefined,
			metaAsBadge: true,
			run: () => {
				close();
				void navigate({
					to: "/c/$conversationId",
					params: { conversationId: conversation.id },
				});
			},
		}),
	);

	const title = picker ? pickerTitle(picker) : m.command_menu();

	const valueCounts = new Map<string, number>();
	const renderOption = (option: CommandOption) => {
		const count = (valueCounts.get(option.label) ?? 0) + 1;
		valueCounts.set(option.label, count);
		const value = count === 1 ? option.label : `${option.label} ${count}`;
		return (
			<CommandItem
				key={option.id}
				value={value}
				keywords={option.keywords?.split(/\s+/).filter(Boolean)}
				disabled={option.disabled}
				onSelect={() => void option.run()}
			>
				<span className="min-w-0 flex-1 truncate">{option.label}</span>
				{option.meta &&
					(option.metaAsBadge ? (
						<Badge variant="secondary" className="shrink-0">
							{option.meta}
						</Badge>
					) : (
						<span className="shrink-0 text-xs text-muted-foreground">
							{option.meta}
						</span>
					))}
			</CommandItem>
		);
	};

	const groups: CommandGroupModel[] = (
		picker
			? [{ key: picker, options: pickerCommands }]
			: [
					{
						key: "navigation",
						heading: m.command_group_navigation(),
						options: navigationCommands,
					},
					{
						key: "project",
						heading: m.command_group_project(),
						options: projectCommands,
					},
					{
						key: "issue",
						heading: m.command_group_issue(),
						options: issueCommands,
					},
					{
						key: "search-projects",
						heading: m.command_group_projects(),
						options: searchProjectCommands,
					},
					{
						key: "search-issues",
						heading: m.command_group_issues(),
						options: searchIssueCommands,
					},
					{
						key: "search-conversations",
						heading: m.command_group_conversations(),
						options: searchConversationCommands,
					},
					{
						key: "projects",
						heading: m.command_group_projects(),
						options: globalProjectCommands,
					},
				]
	).filter((group) => group.options.length > 0);

	return (
		<Dialog open={open} onOpenChange={handleOpenChange}>
			<DialogContent
				initialFocus={() =>
					document.querySelector<HTMLElement>(
						'[data-slot="dialog-content"] [cmdk-input]',
					)
				}
				showCloseButton={false}
				className="top-[18%] flex max-h-[min(32rem,calc(100dvh-4rem))] translate-y-0 flex-col gap-2 p-2 sm:max-w-[38rem]"
			>
				<DialogTitle className="sr-only">{title}</DialogTitle>
				<Command
					label={picker ? title : m.command_filter()}
					className="min-h-0 gap-1 rounded-lg! bg-transparent p-0"
				>
					{picker && (
						<div className="p-1 pb-0">
							<Button
								variant="ghost"
								size="icon-sm"
								aria-label={m.command_back()}
								onClick={() => changePicker(null)}
							>
								<ArrowLeftIcon />
							</Button>
						</div>
					)}
					<CommandInput
						placeholder={m.command_placeholder()}
						value={query}
						onValueChange={setQuery}
					/>
					<CommandList label={title} className="max-h-none min-h-0 flex-1">
						<CommandEmpty>{m.command_no_results()}</CommandEmpty>
						{groups.map((group) => (
							<CommandGroup
								key={group.key}
								value={group.key}
								heading={group.heading}
							>
								{group.options.map(renderOption)}
							</CommandGroup>
						))}
					</CommandList>
					{error && (
						<Alert variant="destructive" className="mx-1 px-3 py-2">
							<AlertDescription>{error}</AlertDescription>
						</Alert>
					)}
					<Separator />
					<p
						aria-hidden="true"
						className="px-2.5 pb-1 text-xs text-muted-foreground"
					>
						{m.command_hint()}
					</p>
				</Command>
			</DialogContent>
		</Dialog>
	);
}

const shortcuts = [
	{ keys: "C", label: m.shortcut_new_issue },
	{ keys: "Cmd/Ctrl+K", label: m.shortcut_command_menu },
	{ keys: "j / k", label: m.shortcut_move },
	{ keys: "Enter", label: m.shortcut_open },
	{ keys: "Esc", label: m.shortcut_close },
	{ keys: "?", label: m.shortcut_help },
];

/** The `?` sheet: the shortcuts the Issue surfaces respond to. */
function ShortcutsDialog({
	open,
	onOpenChange,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
}) {
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent
				showCloseButton={false}
				className="flex flex-col gap-4 p-4 sm:max-w-[28rem]"
			>
				<DialogTitle>{m.shortcuts_title()}</DialogTitle>
				<DialogDescription className="sr-only">
					{m.shortcut_help()}
				</DialogDescription>
				<dl className="flex flex-col gap-2 text-sm">
					{shortcuts.map((shortcut) => (
						<div
							key={shortcut.keys}
							className="flex items-center justify-between gap-4"
						>
							<dt className="text-muted-foreground">{shortcut.label()}</dt>
							<dd>
								<kbd className="rounded border bg-muted px-1.5 py-0.5 font-mono text-xs">
									{shortcut.keys}
								</kbd>
							</dd>
						</div>
					))}
				</dl>
				<DialogClose
					render={<Button variant="outline" size="sm" aria-label={m.close()} />}
				>
					{m.close()}
				</DialogClose>
			</DialogContent>
		</Dialog>
	);
}
