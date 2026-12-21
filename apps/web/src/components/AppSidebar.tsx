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
	LayoutDashboardIcon,
	LibraryIcon,
	ListTodoIcon,
	MoreHorizontalIcon,
	PencilIcon,
	PlugIcon,
	SquarePenIcon,
	Trash2Icon,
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
	SidebarHeader,
	SidebarInput,
	SidebarMenu,
	SidebarMenuAction,
	SidebarMenuBadge,
	SidebarMenuButton,
	SidebarMenuItem,
} from "#/components/ui/sidebar";
import { Spinner } from "#/components/ui/spinner";
import { api, ok } from "#/lib/api";
import { cn } from "#/lib/utils";
import { m } from "#/paraglide/messages";

type Listed = NonNullable<
	Awaited<
		ReturnType<ReturnType<typeof api>["api"]["conversations"]["get"]>
	>["data"]
>[number];

type Workspace = NonNullable<
	Awaited<
		ReturnType<ReturnType<typeof api>["api"]["workspaces"]["get"]>
	>["data"]
>[number];

type NavItem = {
	to:
		| "/"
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

/** A Conversation-list row as the sidebar reads it. */
type SidebarConversation = {
	id: string;
	title: string | null;
	incognito: boolean;
	unread: boolean;
	awaitingReply: boolean;
	background: boolean;
};

/** The row the api returns, narrowed for the sidebar, with `unread` and `awaitingReply`. */
function sidebarConversation(value: Listed): SidebarConversation {
	const row = value as Partial<SidebarConversation>;
	return {
		id: typeof row.id === "string" ? row.id : "",
		title: typeof row.title === "string" ? row.title : null,
		incognito: row.incognito === true,
		unread: row.unread === true,
		awaitingReply: row.awaitingReply === true,
		background: row.background === true,
	};
}

export function AppSidebar({
	user,
	conversations,
	workspaces,
	attention,
}: {
	user: User;
	conversations: Listed[];
	workspaces: Workspace[];
	attention: number;
}) {
	const { pathname } = useLocation();
	const rows = conversations.map(sidebarConversation);
	const activeWorkspaces = workspaces.filter((p) => p.state !== "archived");
	const archivedWorkspaces = workspaces.filter((p) => p.state === "archived");
	const workNav: NavItem[] = [
		{ to: "/", label: m.workbench_page(), icon: LayoutDashboardIcon },
		{ to: "/inbox", label: m.inbox_page(), icon: InboxIcon, badge: attention },
		{ to: "/my-work", label: m.my_work_page(), icon: ListTodoIcon },
		{ to: "/agents", label: m.agents_page(), icon: BotIcon },
	];
	const toolsNav: NavItem[] = [
		{ to: "/library", label: m.library_page(), icon: LibraryIcon },
		{ to: "/tasks", label: m.tasks_page(), icon: CalendarClockIcon },
		{ to: "/memory", label: m.memory_page(), icon: BrainIcon },
		{ to: "/connections", label: m.connections_page(), icon: PlugIcon },
	];
	const navItems = (items: NavItem[]) =>
		items.map((item) => (
			<SidebarMenuItem key={item.to}>
				<SidebarMenuButton
					isActive={
						item.to === "/" ? pathname === "/" : pathname.startsWith(item.to)
					}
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
			<SidebarHeader>
				<Button
					variant="secondary"
					className="w-full justify-start"
					nativeButton={false}
					render={<Link to="/" search={{ compose: true }} />}
				>
					<SquarePenIcon />
					{m.new_conversation_action()}
				</Button>
			</SidebarHeader>
			<SidebarContent>
				<SidebarGroup>
					<SidebarGroupLabel>{m.sidebar_group_work()}</SidebarGroupLabel>
					<SidebarMenu>{navItems(workNav)}</SidebarMenu>
				</SidebarGroup>
				<SidebarGroup>
					<SidebarGroupLabel>{m.sidebar_group_tools()}</SidebarGroupLabel>
					<SidebarMenu>{navItems(toolsNav)}</SidebarMenu>
				</SidebarGroup>
				<SidebarGroup>
					<SidebarGroupLabel>{m.workspaces()}</SidebarGroupLabel>
					<SidebarMenu>
						<SidebarMenuItem>
							<SidebarMenuButton
								isActive={pathname === "/workspaces"}
								render={<Link to="/workspaces" />}
							>
								<FolderKanbanIcon />
								{m.sidebar_all_workspaces()}
							</SidebarMenuButton>
						</SidebarMenuItem>
						{activeWorkspaces.map((workspace) => (
							<WorkspaceItem key={workspace.id} workspace={workspace} />
						))}
					</SidebarMenu>
					{!!archivedWorkspaces.length && (
						<>
							<SidebarGroupLabel className="mt-2">
								{m.workspace_archived()}
							</SidebarGroupLabel>
							<SidebarMenu>
								{archivedWorkspaces.map((workspace) => (
									<WorkspaceItem key={workspace.id} workspace={workspace} />
								))}
							</SidebarMenu>
						</>
					)}
				</SidebarGroup>
				<SidebarGroup>
					<SidebarGroupLabel>{m.conversations()}</SidebarGroupLabel>
					<SidebarMenu>
						{rows.length ? (
							rows.map((row) => (
								<ConversationItem key={row.id} conversation={row} />
							))
						) : (
							<SidebarMenuItem>
								<p className="px-2 py-1.5 text-xs text-muted-foreground">
									{m.conversations_empty()}
								</p>
							</SidebarMenuItem>
						)}
					</SidebarMenu>
				</SidebarGroup>
			</SidebarContent>
			<SidebarFooter>
				<NavUser user={user} />
			</SidebarFooter>
		</Sidebar>
	);
}

/** A Workspace in the sidebar: one link to the Workspace, whose header carries its content tabs. */
function WorkspaceItem({ workspace }: { workspace: Workspace }) {
	const params = useParams({ strict: false });
	const active = params.workspaceId === workspace.id;
	return (
		<SidebarMenuItem>
			<SidebarMenuButton
				isActive={active}
				render={
					<Link
						to="/workspaces/$workspaceId"
						params={{ workspaceId: workspace.id }}
					/>
				}
			>
				<FolderKanbanIcon className="text-muted-foreground" />
				<span className="truncate">{workspace.name}</span>
			</SidebarMenuButton>
		</SidebarMenuItem>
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
