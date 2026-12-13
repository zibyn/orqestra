import { Link } from "@tanstack/react-router";
import { BotIcon, LinkIcon, MessageSquareIcon } from "lucide-react";
import { Badge } from "#/components/ui/badge";
import {
	type IssueDetail,
	memberLabel,
	type ProjectMember,
	priorityLabels,
} from "#/lib/issues";
import { memberName, threadTime } from "#/lib/threads";
import { m } from "#/paraglide/messages";
import { getLocale } from "#/paraglide/runtime";

/** The marker a Type shows on a card: its icon, or its first letter in its color. */
export function TypeMark({ type }: { type: IssueDetail["type"] }) {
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

/** One Issue as a card: its Type, title, Status, Participants, Links, Threads and last activity. */
export function IssueCard({
	projectId,
	issue,
	members,
}: {
	projectId: string;
	issue: IssueDetail;
	members: ProjectMember[];
}) {
	const locale = getLocale();
	const shown = issue.participants.slice(0, 3);
	return (
		<Link
			to="/projects/$projectId/issues/$issueId"
			params={{ projectId, issueId: issue.issue.id }}
			className="flex flex-col gap-2 rounded-lg border bg-background p-3 hover:bg-accent"
		>
			<div className="flex items-start gap-2">
				<TypeMark type={issue.type} />
				<span className="min-w-0 flex-1 font-medium">{issue.issue.title}</span>
			</div>
			<div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
				<Badge variant="outline">{issue.status.name}</Badge>
				<Badge variant="ghost" title={m.issue_priority()}>
					{priorityLabels[issue.issue.priority]()}
				</Badge>
				{shown.length > 0 && (
					<span className="flex items-center gap-1">
						{shown.map((participant) => (
							<span
								key={`${participant.actorKind}:${participant.actorId}`}
								className="flex size-5 items-center justify-center rounded-full border bg-muted text-[10px] font-medium uppercase"
								title={memberName(
									members,
									participant.actorKind,
									participant.actorId,
								)}
							>
								{participant.actorKind === "agent" ? (
									<BotIcon className="size-3" />
								) : (
									memberName(
										members,
										participant.actorKind,
										participant.actorId,
									).charAt(0)
								)}
							</span>
						))}
					</span>
				)}
				{issue.links.length > 0 && (
					<span className="flex items-center gap-1" title={m.board_links()}>
						<LinkIcon className="size-3.5" />
						{issue.links.length}
					</span>
				)}
				{issue.threads.length > 0 && (
					<span className="flex items-center gap-1" title={m.board_threads()}>
						<MessageSquareIcon className="size-3.5" />
						{issue.threads.length}
					</span>
				)}
				<span className="ml-auto">
					{threadTime(issue.issue.updatedAt, locale)}
				</span>
			</div>
		</Link>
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
