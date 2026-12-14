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
import {
	type IssueListSummary,
	memberLabel,
	type ProjectMember,
	type ProjectStatus,
	priorityLabels,
} from "#/lib/issues";
import type { IssueDisplayProperty } from "#/lib/project-view";
import { memberName, threadTime } from "#/lib/threads";
import { cn } from "#/lib/utils";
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
		<span
			className="inline-flex shrink-0 items-center gap-1 rounded-full border px-1.5 py-0.5 text-xs font-normal text-muted-foreground"
			title={m.issue_sub_issues_progress({ done, total })}
		>
			<ListTreeIcon className="size-3.5" />
			<span className="tabular-nums">
				{done}/{total}
			</span>
		</span>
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
	projectId,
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
	projectId: string;
	issue: IssueListSummary;
	members: ProjectMember[];
	display: IssueDisplayProperty[];
	highlighted?: boolean;
	onHighlight?: (issueId: string) => void;
	statuses?: ProjectStatus[];
	canWrite?: boolean;
	busy?: boolean;
	onMove?: (issueId: string, statusId: string) => void;
}) {
	const locale = getLocale();
	const shown = issue.participants.slice(0, 3);
	const has = (property: IssueDisplayProperty) => display.includes(property);
	return (
		<div className="group relative">
			<Link
				to="/projects/$projectId/issues/$issueId"
				params={{ projectId, issueId: issue.id }}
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
											<BotIcon className="size-3" />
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
							{threadTime(issue.updatedAt, locale)}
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
export function MemberBadge({ member }: { member: ProjectMember }) {
	return (
		<Badge variant="outline">
			{member.actorKind === "agent" && <BotIcon />}
			{memberLabel(member)}
		</Badge>
	);
}

/** A small hint shown when a list has nothing. */
export function EmptyHint({ text }: { text: string }) {
	return (
		<p className="rounded-xl border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">
			{text}
		</p>
	);
}
