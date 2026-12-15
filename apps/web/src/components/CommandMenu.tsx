import { useNavigate, useRouter } from "@tanstack/react-router";
import { ArrowLeftIcon } from "lucide-react";
import {
	createContext,
	type KeyboardEvent as ReactKeyboardEvent,
	type ReactNode,
	use,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { Button } from "#/components/ui/button";
import {
	Dialog,
	DialogClose,
	DialogContent,
	DialogTitle,
} from "#/components/ui/dialog";
import { Input } from "#/components/ui/input";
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
	type ProjectJump,
	projectJumps,
} from "#/lib/navigation";
import { cn } from "#/lib/utils";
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

type CommandOption = {
	id: string;
	label: string;
	/** Extra words that should match the filter, such as English aliases. */
	keywords?: string;
	disabled?: boolean;
	run: () => void | Promise<void>;
};

const pickerTitle = (picker: Picker) =>
	picker === "status"
		? m.command_change_status()
		: picker === "priority"
			? m.command_set_priority()
			: m.command_assign();

const matches = (option: CommandOption, query: string) => {
	const text = query.trim().toLowerCase();
	if (!text) return true;
	return `${option.label} ${option.keywords ?? ""}`
		.toLowerCase()
		.includes(text);
};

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
	const [activeIndex, setActiveIndex] = useState(0);
	const [error, setError] = useState("");
	const issueId = openIssueId ?? context?.highlightedIssueId ?? null;
	const sessionRef = useRef(0);

	// every closing starts the menu over, and so does every picker change
	const reset = useCallback(() => {
		sessionRef.current += 1;
		setQuery("");
		setPicker(null);
		setActiveIndex(0);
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
		setActiveIndex(0);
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

	const navigationCommands: CommandOption[] = [
		{
			id: "go-inbox",
			label: m.inbox_page(),
			run: () => void navigate({ to: "/inbox" }),
		},
		{
			id: "go-my-work",
			label: m.my_work_page(),
			run: () => void navigate({ to: "/my-work" }),
		},
		{
			id: "go-agents",
			label: m.agents_page(),
			run: () => void navigate({ to: "/agents" }),
		},
		{
			id: "go-projects",
			label: m.projects(),
			run: () => void navigate({ to: "/projects" }),
		},
		{
			id: "go-library",
			label: m.library_page(),
			run: () => void navigate({ to: "/library" }),
		},
		{
			id: "go-tasks",
			label: m.tasks_page(),
			run: () => void navigate({ to: "/tasks" }),
		},
		{
			id: "go-memory",
			label: m.memory_page(),
			run: () => void navigate({ to: "/memory" }),
		},
		{
			id: "go-connections",
			label: m.connections_page(),
			run: () => void navigate({ to: "/connections" }),
		},
		{
			id: "new-conversation",
			label: m.new_conversation(),
			run: () => void navigate({ to: "/" }),
		},
	].map((command) => ({
		...command,
		run: () => {
			close();
			command.run();
		},
	}));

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
					search: (prev) => ({ ...prev, ...jump.search }),
				});
			},
		}));

	const projectCommands: CommandOption[] = context
		? [
				...(context.canWrite
					? [
							{
								id: "new-issue",
								label: m.issue_new(),
								keywords: "new issue",
								run: () => {
									close();
									context.openCreateIssue();
								},
							},
						]
					: []),
				...jumpCommands(projectJumps(context.project)),
			]
		: [];

	const globalProjectCommands: CommandOption[] = context
		? []
		: jumpCommands(allProjectJumps(projects));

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

	const options = picker
		? pickerCommands
		: [
				...navigationCommands,
				...projectCommands,
				...issueCommands,
				...globalProjectCommands,
			];
	const filtered = options.filter((option) => matches(option, query));
	const active = filtered.length
		? Math.min(Math.max(activeIndex, 0), filtered.length - 1)
		: -1;
	const title = picker ? pickerTitle(picker) : m.command_menu();

	useEffect(() => {
		if (active < 0) return;
		document
			.getElementById(`command-option-${active}`)
			?.scrollIntoView({ block: "nearest" });
	}, [active]);

	function onKeyDown(event: ReactKeyboardEvent<HTMLInputElement>) {
		if (event.nativeEvent.isComposing) return;
		if (event.key === "ArrowDown") {
			event.preventDefault();
			setActiveIndex(
				active < 0 ? 0 : Math.min(filtered.length - 1, active + 1),
			);
		} else if (event.key === "ArrowUp") {
			event.preventDefault();
			setActiveIndex(active <= 0 ? 0 : active - 1);
		} else if (event.key === "Enter" && active >= 0) {
			event.preventDefault();
			const option = filtered[active];
			if (!option.disabled) void option.run();
		}
	}

	return (
		<Dialog open={open} onOpenChange={handleOpenChange}>
			<DialogContent
				initialFocus={() => document.getElementById("command-menu-input")}
				showCloseButton={false}
				className="top-[18%] flex max-h-[min(32rem,calc(100dvh-4rem))] translate-y-0 flex-col gap-2 p-2 sm:max-w-[38rem]"
			>
				<DialogTitle className="sr-only">{title}</DialogTitle>
				<div className="flex items-center gap-2">
					{picker && (
						<Button
							variant="ghost"
							size="icon-sm"
							aria-label={m.command_back()}
							onClick={() => changePicker(null)}
						>
							<ArrowLeftIcon />
						</Button>
					)}
					<Input
						id="command-menu-input"
						role="combobox"
						aria-label={picker ? title : m.command_filter()}
						aria-expanded={true}
						aria-controls="command-menu-listbox"
						aria-activedescendant={
							active >= 0 ? `command-option-${active}` : undefined
						}
						aria-autocomplete="list"
						autoComplete="off"
						placeholder={m.command_placeholder()}
						value={query}
						onChange={(event) => {
							setQuery(event.currentTarget.value);
							setActiveIndex(0);
						}}
						onKeyDown={onKeyDown}
					/>
				</div>
				<div
					id="command-menu-listbox"
					role="listbox"
					aria-label={title}
					className="flex min-h-0 flex-col gap-0.5 overflow-y-auto"
				>
					{filtered.map((option, index) => (
						<button
							key={option.id}
							id={`command-option-${index}`}
							type="button"
							role="option"
							aria-selected={index === active}
							aria-disabled={option.disabled || undefined}
							tabIndex={-1}
							className={cn(
								"w-full rounded-md px-2.5 py-1.5 text-left text-sm",
								index === active && "bg-accent text-accent-foreground",
								option.disabled && "text-muted-foreground opacity-60",
							)}
							onMouseDown={(event) => event.preventDefault()}
							onMouseEnter={() => setActiveIndex(index)}
							onClick={() => {
								if (!option.disabled) void option.run();
							}}
						>
							{option.label}
						</button>
					))}
				</div>
				{filtered.length === 0 && (
					<p
						role="status"
						className="px-2.5 py-6 text-center text-sm text-muted-foreground"
					>
						{m.command_no_results()}
					</p>
				)}
				{error && (
					<p role="alert" className="px-2.5 text-sm text-destructive">
						{error}
					</p>
				)}
				<p
					aria-hidden="true"
					className="border-t px-2.5 pt-2 text-xs text-muted-foreground"
				>
					{m.command_hint()}
				</p>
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
