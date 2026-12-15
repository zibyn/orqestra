import type { User } from "@orqestra/api";
import {
	Link,
	useLocation,
	useNavigate,
	useParams,
	useRouter,
} from "@tanstack/react-router";
import {
	BotIcon,
	BrainIcon,
	CalendarClockIcon,
	EyeOffIcon,
	FolderKanbanIcon,
	InboxIcon,
	LibraryIcon,
	ListTodoIcon,
	MoreHorizontalIcon,
	PencilIcon,
	PlugIcon,
	SquarePenIcon,
	Trash2Icon,
	XCircleIcon,
} from "lucide-react";
import { useState } from "react";
import { NavUser } from "#/components/NavUser";
import { UnreadMark } from "#/components/UnreadMark";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "#/components/ui/alert-dialog";
import { Button } from "#/components/ui/button";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "#/components/ui/collapsible";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "#/components/ui/dropdown-menu";
import {
	Sidebar,
	SidebarContent,
	SidebarFooter,
	SidebarGroup,
	SidebarGroupLabel,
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
import { Spinner } from "#/components/ui/spinner";
import { useTimeZone } from "#/hooks/use-time-zone";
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
		| "/agents"
		| "/library"
		| "/tasks"
		| "/memory"
		| "/connections";
	label: string;
	icon: typeof InboxIcon;
	badge?: number;
};

/** A Conversation-list row as the sidebar reads it: a personal Conversation or a private Project Conversation. */
type SidebarConversation = {
	id: string;
	title: string | null;
	incognito: boolean;
	unread: boolean;
	awaitingReply: boolean;
	background: boolean;
	/** The Project a private Project Conversation is about; null for a personal Conversation. */
	contextProjectName: string | null;
};

/**
 * The row the api returns, narrowed for the sidebar: a personal Conversation or a private Project Conversation,
 * with `unread` and `awaitingReply`.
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
		contextProjectName:
			typeof row.contextProjectName === "string"
				? row.contextProjectName
				: null,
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
	const workNav: NavItem[] = [
		{ to: "/inbox", label: m.inbox_page(), icon: InboxIcon, badge: attention },
		{ to: "/my-work", label: m.my_work_page(), icon: ListTodoIcon },
		{ to: "/agents", label: m.agents_page(), icon: BotIcon },
	];
	const libraryNav: NavItem[] = [
		{ to: "/library", label: m.library_page(), icon: LibraryIcon },
	];
	const tasksNav: NavItem[] = [
		{ to: "/tasks", label: m.tasks_page(), icon: CalendarClockIcon },
	];
	const morePersonalNav: NavItem[] = [
		{ to: "/memory", label: m.memory_page(), icon: BrainIcon },
		{ to: "/connections", label: m.connections_page(), icon: PlugIcon },
	];
	const navItems = (items: NavItem[]) =>
		items.map((item) => (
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
		));
	return (
		<Sidebar variant="inset">
			<SidebarContent>
				<SidebarGroup>
					<SidebarGroupLabel>{m.sidebar_group_work()}</SidebarGroupLabel>
					<SidebarMenu>{navItems(workNav)}</SidebarMenu>
				</SidebarGroup>
				<SidebarGroup>
					<SidebarGroupLabel>{m.projects()}</SidebarGroupLabel>
					<SidebarMenu>
						<SidebarMenuItem>
							<SidebarMenuButton
								isActive={pathname === "/projects"}
								render={<Link to="/projects" />}
							>
								<FolderKanbanIcon />
								{m.sidebar_all_projects()}
							</SidebarMenuButton>
						</SidebarMenuItem>
						{activeProjects.map((project) => (
							<ProjectItem key={project.id} project={project} />
						))}
					</SidebarMenu>
					{!!archivedProjects.length && (
						<>
							<SidebarGroupLabel className="mt-2">
								{m.project_archived()}
							</SidebarGroupLabel>
							<SidebarMenu>
								{archivedProjects.map((project) => (
									<ProjectItem key={project.id} project={project} />
								))}
							</SidebarMenu>
						</>
					)}
				</SidebarGroup>
				<SidebarGroup>
					<SidebarGroupLabel>{m.sidebar_group_personal()}</SidebarGroupLabel>
					<SidebarMenu>
						<SidebarMenuItem>
							<Button
								variant="secondary"
								className="w-full justify-start"
								nativeButton={false}
								render={<Link to="/" />}
							>
								<SquarePenIcon />
								{m.new_conversation()}
							</Button>
						</SidebarMenuItem>
					</SidebarMenu>
					<SidebarGroupLabel className="mt-2">
						{m.conversations()}
					</SidebarGroupLabel>
					<SidebarMenu>
						{rows.map((row) => (
							<ConversationItem key={row.id} conversation={row} />
						))}
					</SidebarMenu>
					<SidebarMenu className="mt-1">
						{navItems(libraryNav)}
						{navItems(tasksNav)}
						{tasks.map((t) => (
							<TaskItem key={t.id} task={t} />
						))}
						{navItems(morePersonalNav)}
					</SidebarMenu>
				</SidebarGroup>
			</SidebarContent>
			<SidebarFooter>
				<NavUser user={user} />
			</SidebarFooter>
		</Sidebar>
	);
}

/** A Project in the sidebar: one link to the Project, whose header carries its content tabs. */
function ProjectItem({ project }: { project: Project }) {
	const params = useParams({ strict: false });
	const active = params.projectId === project.id;
	return (
		<SidebarMenuItem>
			<SidebarMenuButton
				isActive={active}
				render={
					<Link to="/projects/$projectId" params={{ projectId: project.id }} />
				}
			>
				<FolderKanbanIcon className="text-muted-foreground" />
				<span className="truncate">{project.name}</span>
			</SidebarMenuButton>
		</SidebarMenuItem>
	);
}

/** A Scheduled Task, folded open on its latest Firings' Conversations: bold while any of its Firings' is Unread, an error icon once it paused itself. */
function TaskItem({ task }: { task: Task }) {
	const params = useParams({ strict: false });
	const timeZone = useTimeZone();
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
											timeZone,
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
	const [confirmingDelete, setConfirmingDelete] = useState(false);
	const title = conversation.title ?? m.untitled_conversation();

	const rename = async (value: string) => {
		setEditing(false);
		if (!value.trim() || value === title) return;
		await ok(
			api().api.conversations({ id: conversation.id }).patch({ title: value }),
		);
		await router.invalidate();
	};

	const remove = async () => {
		setConfirmingDelete(false);
		await ok(api().api.conversations({ id: conversation.id }).delete());
		if (active) await navigate({ to: "/" });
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
					<Spinner
						aria-label={m.background_subagents()}
						className="ml-auto text-signal"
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
					<DropdownMenuGroup>
						<DropdownMenuItem onClick={() => setEditing(true)}>
							<PencilIcon />
							{m.rename()}
						</DropdownMenuItem>
						<DropdownMenuItem
							variant="destructive"
							onClick={() => setConfirmingDelete(true)}
						>
							<Trash2Icon />
							{m.delete()}
						</DropdownMenuItem>
					</DropdownMenuGroup>
				</DropdownMenuContent>
			</DropdownMenu>
			<AlertDialog open={confirmingDelete} onOpenChange={setConfirmingDelete}>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>{m.delete()}</AlertDialogTitle>
						<AlertDialogDescription>
							{m.delete_confirm()}
						</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel>{m.cancel()}</AlertDialogCancel>
						<AlertDialogAction
							variant="destructive"
							onClick={() => void remove()}
						>
							{m.delete()}
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</SidebarMenuItem>
	);
}
