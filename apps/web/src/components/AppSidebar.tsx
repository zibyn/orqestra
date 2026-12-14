import type { User } from "@orqestra/api";
import {
	Link,
	useLocation,
	useNavigate,
	useParams,
	useRouter,
} from "@tanstack/react-router";
import {
	BrainIcon,
	CalendarClockIcon,
	EyeOffIcon,
	FolderKanbanIcon,
	InboxIcon,
	LibraryIcon,
	ListTodoIcon,
	Loader2Icon,
	MoreHorizontalIcon,
	PencilIcon,
	PlugIcon,
	PlusIcon,
	SquarePenIcon,
	Trash2Icon,
	XCircleIcon,
} from "lucide-react";
import { useEffect, useState } from "react";
import { NavUser } from "#/components/NavUser";
import { UnreadMark } from "#/components/UnreadMark";
import { Button } from "#/components/ui/button";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "#/components/ui/collapsible";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "#/components/ui/dropdown-menu";
import {
	Sidebar,
	SidebarContent,
	SidebarFooter,
	SidebarGroup,
	SidebarGroupLabel,
	SidebarHeader,
	SidebarInput,
	SidebarMenu,
	SidebarMenuAction,
	SidebarMenuBadge,
	SidebarMenuButton,
	SidebarMenuItem,
	SidebarMenuSub,
	SidebarMenuSubButton,
	SidebarMenuSubItem,
} from "#/components/ui/sidebar";
import { api, ok } from "#/lib/api";
import type { Task } from "#/lib/tasks";
import { cn } from "#/lib/utils";
import { m } from "#/paraglide/messages";
import { getLocale } from "#/paraglide/runtime";

type Listed = NonNullable<
	Awaited<
		ReturnType<ReturnType<typeof api>["api"]["conversations"]["get"]>
	>["data"]
>[number];

type Project = NonNullable<
	Awaited<ReturnType<ReturnType<typeof api>["api"]["projects"]["get"]>>["data"]
>[number];

type NavItem = {
	to:
		| "/inbox"
		| "/my-work"
		| "/library"
		| "/tasks"
		| "/memory"
		| "/connections";
	label: string;
	icon: typeof InboxIcon;
	badge?: number;
};

/** A Conversation-list row as the sidebar reads it: a personal Conversation, or a Project Thread. */
type SidebarConversation = {
	id: string;
	title: string | null;
	incognito: boolean;
	unread: boolean;
	awaitingReply: boolean;
	background: boolean;
	projectId: string | null;
	/** The Project a private Project Conversation is about; null for a personal Conversation. */
	contextProjectName: string | null;
	unreadCount: number;
};

/**
 * The row the api returns, narrowed for the sidebar: Project Threads come back as loose records, personal
 * Conversations with `unread` and `awaitingReply`.
 */
function sidebarConversation(value: Listed): SidebarConversation {
	const row = value as Partial<SidebarConversation>;
	return {
		id: typeof row.id === "string" ? row.id : "",
		title: typeof row.title === "string" ? row.title : null,
		incognito: row.incognito === true,
		unread: row.unread === true,
		awaitingReply: row.awaitingReply === true,
		background: row.background === true,
		projectId: typeof row.projectId === "string" ? row.projectId : null,
		contextProjectName:
			typeof row.contextProjectName === "string"
				? row.contextProjectName
				: null,
		unreadCount: typeof row.unreadCount === "number" ? row.unreadCount : 0,
	};
}

export function AppSidebar({
	user,
	conversations,
	projects,
	tasks,
	attention,
}: {
	user: User;
	conversations: Listed[];
	projects: Project[];
	tasks: Task[];
	attention: number;
}) {
	const { pathname } = useLocation();
	const rows = conversations.map(sidebarConversation);
	const activeProjects = projects.filter((p) => p.state !== "archived");
	const archivedProjects = projects.filter((p) => p.state === "archived");
	const nav: NavItem[] = [
		{ to: "/inbox", label: m.inbox_page(), icon: InboxIcon, badge: attention },
		{ to: "/my-work", label: m.my_work_page(), icon: ListTodoIcon },
		{ to: "/library", label: m.library_page(), icon: LibraryIcon },
		{ to: "/tasks", label: m.tasks_page(), icon: CalendarClockIcon },
		{ to: "/memory", label: m.memory_page(), icon: BrainIcon },
		{ to: "/connections", label: m.connections_page(), icon: PlugIcon },
	];
	return (
		<Sidebar variant="inset">
			<SidebarHeader>
				<Button
					variant="secondary"
					className="w-full justify-start"
					nativeButton={false}
					render={<Link to="/" />}
				>
					<SquarePenIcon />
					{m.new_conversation()}
				</Button>
				<SidebarMenu>
					{nav.map((item) => (
						<SidebarMenuItem key={item.to}>
							<SidebarMenuButton
								isActive={pathname.startsWith(item.to)}
								render={<Link to={item.to} />}
							>
								<item.icon />
								{item.label}
							</SidebarMenuButton>
							{!!item.badge && (
								<SidebarMenuBadge>
									{item.badge > 99 ? "99+" : item.badge}
								</SidebarMenuBadge>
							)}
						</SidebarMenuItem>
					))}
				</SidebarMenu>
			</SidebarHeader>
			<SidebarContent>
				{!!tasks.length && (
					<SidebarGroup>
						<SidebarMenu>
							{tasks.map((t) => (
								<TaskItem key={t.id} task={t} />
							))}
						</SidebarMenu>
					</SidebarGroup>
				)}
				<SidebarGroup>
					<SidebarGroupLabel>{m.projects()}</SidebarGroupLabel>
					<SidebarMenu>
						<SidebarMenuItem>
							<SidebarMenuButton
								isActive={pathname === "/projects"}
								render={<Link to="/projects" />}
							>
								<PlusIcon />
								{m.project_new()}
							</SidebarMenuButton>
						</SidebarMenuItem>
						{activeProjects.map((project) => (
							<ProjectItem
								key={project.id}
								project={project}
								threads={rows.filter((row) => row.projectId === project.id)}
							/>
						))}
					</SidebarMenu>
				</SidebarGroup>
				{!!archivedProjects.length && (
					<SidebarGroup>
						<SidebarGroupLabel>{m.project_archived()}</SidebarGroupLabel>
						<SidebarMenu>
							{archivedProjects.map((project) => (
								<ProjectItem
									key={project.id}
									project={project}
									threads={rows.filter((row) => row.projectId === project.id)}
								/>
							))}
						</SidebarMenu>
					</SidebarGroup>
				)}
				<SidebarGroup>
					<SidebarGroupLabel>{m.conversations()}</SidebarGroupLabel>
					<SidebarMenu>
						{rows
							.filter((row) => row.projectId === null)
							.map((row) => (
								<ConversationItem key={row.id} conversation={row} />
							))}
					</SidebarMenu>
				</SidebarGroup>
			</SidebarContent>
			<SidebarFooter>
				<NavUser user={user} />
			</SidebarFooter>
		</Sidebar>
	);
}

/** A Project in the sidebar: its Threads, Issues and Activity, rather than every Conversation it holds. */
function ProjectItem({
	project,
	threads,
}: {
	project: Project;
	threads: SidebarConversation[];
}) {
	const params = useParams({ strict: false });
	const { searchStr } = useLocation();
	const active = params.projectId === project.id;
	const tab = active ? new URLSearchParams(searchStr).get("tab") : null;
	const unread = threads.reduce((sum, thread) => sum + thread.unreadCount, 0);
	// controlled: opening the Project's page expands it without changing an uncontrolled default
	const [open, setOpen] = useState(active);
	useEffect(() => {
		if (active) setOpen(true);
	}, [active]);
	return (
		<Collapsible
			open={open}
			onOpenChange={setOpen}
			render={<SidebarMenuItem />}
		>
			<CollapsibleTrigger render={<SidebarMenuButton isActive={active} />}>
				<FolderKanbanIcon className="text-muted-foreground" />
				<span className="truncate">{project.name}</span>
				<UnreadMark unread={unread > 0} awaitingReply={false} />
			</CollapsibleTrigger>
			<CollapsibleContent>
				<SidebarMenuSub>
					<SidebarMenuSubItem>
						<SidebarMenuSubButton
							isActive={active && (tab === null || tab === "threads")}
							render={
								<Link
									to="/projects/$projectId"
									params={{ projectId: project.id }}
									search={{ tab: "threads" }}
								/>
							}
						>
							<span className="truncate">{m.project_tab_threads()}</span>
							{unread > 0 && (
								<span className="ml-auto size-2 shrink-0 rounded-full bg-foreground" />
							)}
						</SidebarMenuSubButton>
					</SidebarMenuSubItem>
					<SidebarMenuSubItem>
						<SidebarMenuSubButton
							isActive={active && tab === "issues"}
							render={
								<Link
									to="/projects/$projectId"
									params={{ projectId: project.id }}
									search={{ tab: "issues" }}
								/>
							}
						>
							<span className="truncate">{m.project_tab_issues()}</span>
						</SidebarMenuSubButton>
					</SidebarMenuSubItem>
					<SidebarMenuSubItem>
						<SidebarMenuSubButton
							isActive={active && tab === "activity"}
							render={
								<Link
									to="/projects/$projectId"
									params={{ projectId: project.id }}
									search={{ tab: "activity" }}
								/>
							}
						>
							<span className="truncate">{m.project_tab_activity()}</span>
						</SidebarMenuSubButton>
					</SidebarMenuSubItem>
				</SidebarMenuSub>
			</CollapsibleContent>
		</Collapsible>
	);
}

/** A Scheduled Task, folded open on its latest Firings' Conversations: bold while any of its Firings' is Unread, an error icon once it paused itself. */
function TaskItem({ task }: { task: Task }) {
	const params = useParams({ strict: false });
	return (
		<Collapsible defaultOpen render={<SidebarMenuItem />}>
			<CollapsibleTrigger render={<SidebarMenuButton />}>
				<CalendarClockIcon className="text-muted-foreground" />
				<span className={cn("truncate", task.unread && "font-medium")}>
					{task.name}
				</span>
				{task.state === "auto_paused" && (
					<XCircleIcon
						role="img"
						aria-label={m.task_state_auto_paused()}
						className="ml-auto text-destructive"
					/>
				)}
			</CollapsibleTrigger>
			<CollapsibleContent>
				<SidebarMenuSub>
					{task.conversations.map((c) => (
						<SidebarMenuSubItem key={c.id}>
							<SidebarMenuSubButton
								isActive={params.conversationId === c.id}
								render={
									<Link
										to="/c/$conversationId"
										params={{ conversationId: c.id }}
									/>
								}
							>
								<span className={cn("truncate", c.unread && "font-medium")}>
									{c.title ??
										new Date(c.firedAt).toLocaleString(getLocale(), {
											dateStyle: "short",
											timeStyle: "short",
										})}
								</span>
								<UnreadMark unread={c.unread} awaitingReply={c.awaitingReply} />
							</SidebarMenuSubButton>
						</SidebarMenuSubItem>
					))}
				</SidebarMenuSub>
			</CollapsibleContent>
		</Collapsible>
	);
}

/** A personal Conversation, with its rename and delete actions. */
function ConversationItem({
	conversation,
}: {
	conversation: SidebarConversation;
}) {
	const router = useRouter();
	const navigate = useNavigate();
	const params = useParams({ strict: false });
	const active = params.conversationId === conversation.id;
	const [editing, setEditing] = useState(false);
	const title = conversation.title ?? m.untitled_conversation();

	const rename = async (value: string) => {
		setEditing(false);
		if (!value.trim() || value === title) return;
		await ok(
			api().api.conversations({ id: conversation.id }).patch({ title: value }),
		);
		await router.invalidate();
	};

	if (editing)
		return (
			<SidebarMenuItem>
				<SidebarInput
					autoFocus
					aria-label={m.rename()}
					defaultValue={title}
					onBlur={(e) => void rename(e.currentTarget.value)}
					onKeyDown={(e) => {
						if (e.key === "Enter") e.currentTarget.blur();
						if (e.key === "Escape") setEditing(false);
					}}
				/>
			</SidebarMenuItem>
		);

	return (
		<SidebarMenuItem>
			<SidebarMenuButton
				isActive={active}
				render={
					<Link
						to="/c/$conversationId"
						params={{ conversationId: conversation.id }}
					/>
				}
			>
				{conversation.incognito && (
					<EyeOffIcon
						role="img"
						aria-label={m.incognito()}
						className="text-muted-foreground"
					/>
				)}
				<span className={cn(conversation.unread && "font-medium")}>
					{title}
				</span>
				{conversation.contextProjectName && (
					<span className="ml-2 flex min-w-0 shrink items-center gap-1 text-xs text-muted-foreground">
						<FolderKanbanIcon className="size-3 shrink-0" />
						<span className="truncate">{conversation.contextProjectName}</span>
					</span>
				)}
				{conversation.background ? (
					<Loader2Icon
						aria-label={m.background_subagents()}
						className="ml-auto animate-spin text-signal"
					/>
				) : (
					<UnreadMark
						unread={conversation.unread}
						awaitingReply={conversation.awaitingReply}
					/>
				)}
			</SidebarMenuButton>
			<DropdownMenu>
				<DropdownMenuTrigger
					render={<SidebarMenuAction showOnHover aria-label={m.more()} />}
				>
					<MoreHorizontalIcon />
				</DropdownMenuTrigger>
				<DropdownMenuContent side="right" align="start">
					<DropdownMenuItem onClick={() => setEditing(true)}>
						<PencilIcon />
						{m.rename()}
					</DropdownMenuItem>
					<DropdownMenuItem
						variant="destructive"
						onClick={async () => {
							// shortcut: native confirm until the app has an AlertDialog component
							if (!window.confirm(m.delete_confirm())) return;
							await ok(
								api().api.conversations({ id: conversation.id }).delete(),
							);
							if (active) await navigate({ to: "/" });
							await router.invalidate();
						}}
					>
						<Trash2Icon />
						{m.delete()}
					</DropdownMenuItem>
				</DropdownMenuContent>
			</DropdownMenu>
		</SidebarMenuItem>
	);
}
