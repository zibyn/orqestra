import { Link } from "@tanstack/react-router";
import { SubIssueProgressBadge, TypeMark } from "#/components/IssueCard";
import { Badge } from "#/components/ui/badge";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "#/components/ui/table";
import { useTimeZone } from "#/hooks/use-time-zone";
import {
	type IssueListSummary,
	priorityLabels,
	type WorkspaceMember,
} from "#/lib/issues";
import { issuePropertyLabels } from "#/lib/labels";
import { memberName, threadTime } from "#/lib/threads";
import { cn } from "#/lib/utils";
import type { IssueDisplayProperty, IssueGroup } from "#/lib/workspace-view";
import { m } from "#/paraglide/messages";
import { getLocale } from "#/paraglide/runtime";

export { issuePropertyLabels };

/**
 * One Issue as a list row: its Type, number and title link, sub-issue progress and the Display properties it
 * shows. The Workspace Issue list and My Work share this presentation; My Work adds its Workspace column.
 */
export function IssueListRow({
	workspaceId,
	issue,
	members,
	display,
	highlighted = false,
	onHighlight,
	workspaceName,
	keepSearch = false,
}: {
	workspaceId: string;
	issue: IssueListSummary;
	members?: WorkspaceMember[];
	display: IssueDisplayProperty[];
	highlighted?: boolean;
	onHighlight?: (issueId: string) => void;
	workspaceName?: string;
	keepSearch?: boolean;
}) {
	const locale = getLocale();
	const timeZone = useTimeZone();
	const has = (property: IssueDisplayProperty) => display.includes(property);
	const names = issue.participants
		.map((participant) =>
			members
				? memberName(members, participant.actorKind, participant.actorId)
				: (participant.name ?? participant.email ?? participant.actorId),
		)
		.filter(Boolean)
		.join(", ");
	return (
		<TableRow
			className={cn(highlighted && "bg-accent")}
			onMouseEnter={() => onHighlight?.(issue.id)}
		>
			<TableCell>
				<span className="flex items-center gap-2">
					<TypeMark type={issue.type} />
					{issue.type.name}
				</span>
			</TableCell>
			<TableCell className="max-w-xs">
				<div className="flex min-w-0 items-center gap-2">
					<Link
						to="/workspaces/$workspaceId/issues/$issueId"
						params={{ workspaceId, issueId: issue.id }}
						search={keepSearch ? true : undefined}
						className="min-w-0 flex-1 truncate font-medium hover:underline"
					>
						<span className="mr-1.5 font-normal text-muted-foreground tabular-nums">
							#{issue.number}
						</span>
						{issue.title}
					</Link>
					<SubIssueProgressBadge
						done={issue.subIssueDone}
						total={issue.subIssueTotal}
					/>
				</div>
			</TableCell>
			{workspaceName !== undefined && (
				<TableCell>
					<Badge variant="outline">{workspaceName}</Badge>
				</TableCell>
			)}
			{has("status") && (
				<TableCell>
					<Badge variant="outline">{issue.status.name}</Badge>
				</TableCell>
			)}
			{has("priority") && (
				<TableCell>{priorityLabels[issue.priority]()}</TableCell>
			)}
			{has("participants") && (
				<TableCell className="max-w-xs truncate text-muted-foreground">
					{names || m.issue_participants_none()}
				</TableCell>
			)}
			{has("links") && (
				<TableCell className="text-right">{issue.linkCount}</TableCell>
			)}
			{has("updated") && (
				<TableCell className="text-right text-xs text-muted-foreground">
					{threadTime(issue.updatedAt, locale, timeZone)}
				</TableCell>
			)}
		</TableRow>
	);
}

/** The List: named groups in the view's group order, each row showing the properties Display options keeps. */
export function IssueList({
	workspaceId,
	groups,
	members,
	display,
	highlightedId,
	onHighlight,
}: {
	workspaceId: string;
	groups: IssueGroup[];
	members: WorkspaceMember[];
	display: IssueDisplayProperty[];
	highlightedId: string | null;
	onHighlight: (issueId: string) => void;
}) {
	return (
		<div className="flex flex-col gap-3">
			{groups.map((group) => (
				<section key={group.key} className="flex flex-col gap-1">
					<h2 className="flex items-center gap-2 px-1 text-sm font-medium">
						<span>{group.name}</span>
						<span className="text-xs text-muted-foreground">{group.count}</span>
					</h2>
					<div className="overflow-x-auto rounded-xl border">
						<Table>
							<TableHeader>
								<TableRow>
									<TableHead>{m.issue_type()}</TableHead>
									<TableHead>{m.issue_title()}</TableHead>
									{display.map((property) => (
										<TableHead
											key={property}
											className={
												property === "links" || property === "updated"
													? "text-right"
													: undefined
											}
										>
											{issuePropertyLabels[property]()}
										</TableHead>
									))}
								</TableRow>
							</TableHeader>
							<TableBody>
								{group.issues.map((issue) => (
									<IssueListRow
										key={issue.id}
										workspaceId={workspaceId}
										issue={issue}
										members={members}
										display={display}
										highlighted={highlightedId === issue.id}
										onHighlight={onHighlight}
										keepSearch
									/>
								))}
							</TableBody>
						</Table>
					</div>
				</section>
			))}
		</div>
	);
}
