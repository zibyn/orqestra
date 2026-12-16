import { Link } from "@tanstack/react-router";
import {
	BotIcon,
	LinkIcon,
	ListTreeIcon,
	MoreHorizontalIcon,
} from "lucide-react";
import { Avatar, AvatarFallback } from "#/components/ui/avatar";
import { Badge } from "#/components/ui/badge";
import { Button } from "#/components/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuTrigger,
} from "#/components/ui/dropdown-menu";
import { useTimeZone } from "#/hooks/use-time-zone";
import {
	type IssueListSummary,
	memberLabel,
	priorityLabels,
	type WorkspaceMember,
	type WorkspaceStatus,
} from "#/lib/issues";
import { memberName, threadTime } from "#/lib/threads";
import { cn } from "#/lib/utils";
import type { IssueDisplayProperty } from "#/lib/workspace-view";
import { m } from "#/paraglide/messages";
import { getLocale } from "#/paraglide/runtime";

/** A compact sub-issue progress badge: a tree icon and `done/total`. */
export function SubIssueProgressBadge({
	done,
	total,
}: {
	done: number;
	total: number;
}) {
	if (total <= 0) return null;
	return (
		<Badge
			variant="outline"
			title={m.issue_sub_issues_progress({ done, total })}
		>
			<ListTreeIcon />
			<span className="tabular-nums">
				{done}/{total}
			</span>
		</Badge>
	);
}

/** The marker a Type shows on a card: its icon, or its first letter in its color. */
export function TypeMark({ type }: { type: IssueListSummary["type"] }) {
	return (
		<span
			className="flex size-5 shrink-0 items-center justify-center rounded-full border text-[10px] font-medium"
			style={type.color ? { backgroundColor: type.color } : undefined}
			title={type.name}
		>
			{type.icon ?? type.name.charAt(0)}
		</span>
	);
}

/**
 * One Issue as a card. The fields it shows follow Display options; when the caller may write, its menu moves it
 * to another Status instead of the card carrying a second Status select.
 */
export function IssueCard({
	workspaceId,
	issue,
	members,
	display,
	highlighted = false,
	onHighlight,
	statuses,
	canWrite = false,
	busy = false,
	onMove,
}: {
	workspaceId: string;
	issue: IssueListSummary;
	members: WorkspaceMember[];
	display: IssueDisplayProperty[];
	highlighted?: boolean;
	onHighlight?: (issueId: string) => void;
	statuses?: WorkspaceStatus[];
	canWrite?: boolean;
	busy?: boolean;
	onMove?: (issueId: string, statusId: string) => void;
}) {
	const locale = getLocale();
	const timeZone = useTimeZone();
	const shown = issue.participants.slice(0, 3);
	const has = (property: IssueDisplayProperty) => display.includes(property);
	return (
		<div className="group relative">
			<Link
				to="/workspaces/$workspaceId/issues/$issueId"
				params={{ workspaceId, issueId: issue.id }}
				search
				onMouseEnter={() => onHighlight?.(issue.id)}
				className={cn(
					"flex flex-col gap-2 rounded-lg border bg-background p-3 pr-8 hover:bg-accent",
					highlighted && "bg-accent ring-1 ring-ring",
				)}
			>
				<div className="flex items-start gap-2">
					<TypeMark type={issue.type} />
					<span className="min-w-0 flex-1 font-medium">
						<span className="mr-1.5 font-normal text-muted-foreground tabular-nums">
							#{issue.number}
						</span>
						{issue.title}
					</span>
				</div>
				<div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
					<SubIssueProgressBadge
						done={issue.subIssueDone}
						total={issue.subIssueTotal}
					/>
					{has("status") && (
						<Badge variant="outline">{issue.status.name}</Badge>
					)}
					{has("priority") && (
						<Badge variant="ghost" title={m.issue_priority()}>
							{priorityLabels[issue.priority]()}
						</Badge>
					)}
					{has("participants") && shown.length > 0 && (
						<span className="flex items-center gap-1">
							{shown.map((participant) => (
								<Avatar
									key={`${participant.actorKind}:${participant.actorId}`}
									size="sm"
									title={memberName(
										members,
										participant.actorKind,
										participant.actorId,
									)}
								>
									<AvatarFallback className="text-[10px] font-medium uppercase">
										{participant.actorKind === "agent" ? (
											<BotIcon />
										) : (
											memberName(
												members,
												participant.actorKind,
												participant.actorId,
											).charAt(0)
										)}
									</AvatarFallback>
								</Avatar>
							))}
						</span>
					)}
					{has("links") && issue.linkCount > 0 && (
						<span className="flex items-center gap-1" title={m.board_links()}>
							<LinkIcon className="size-3.5" />
							{issue.linkCount}
						</span>
					)}
					{has("updated") && (
						<span className="ml-auto">
							{threadTime(issue.updatedAt, locale, timeZone)}
						</span>
					)}
				</div>
			</Link>
			{canWrite && statuses && onMove && (
				<DropdownMenu>
					<DropdownMenuTrigger
						render={
							<Button
								variant="ghost"
								size="icon-xs"
								className="absolute top-1.5 right-1.5 opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
								aria-label={m.issue_move_status()}
								disabled={busy}
							/>
						}
					>
						<MoreHorizontalIcon />
					</DropdownMenuTrigger>
					<DropdownMenuContent align="end">
						<DropdownMenuGroup>
							<DropdownMenuLabel>{m.issue_move_status()}</DropdownMenuLabel>
							{statuses
								.filter((status) => status.id !== issue.statusId)
								.map((status) => (
									<DropdownMenuItem
										key={status.id}
										disabled={busy}
										onClick={() => onMove(issue.id, status.id)}
									>
										{status.name}
									</DropdownMenuItem>
								))}
						</DropdownMenuGroup>
					</DropdownMenuContent>
				</DropdownMenu>
			)}
		</div>
	);
}

/** A compact Member badge for the list and detail headers. */
export function MemberBadge({ member }: { member: WorkspaceMember }) {
	return (
		<Badge variant="outline">
			{member.actorKind === "agent" && <BotIcon />}
			{memberLabel(member)}
		</Badge>
	);
}
