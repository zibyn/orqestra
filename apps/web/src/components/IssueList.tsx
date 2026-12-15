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
	type ProjectMember,
	priorityLabels,
} from "#/lib/issues";
import type { IssueDisplayProperty, IssueGroup } from "#/lib/project-view";
import { memberName, threadTime } from "#/lib/threads";
import { cn } from "#/lib/utils";
import { m } from "#/paraglide/messages";
import { getLocale } from "#/paraglide/runtime";

const propertyLabels: Record<IssueDisplayProperty, () => string> = {
	status: m.issue_status,
	priority: m.issue_priority,
	participants: m.issue_participants,
	links: m.board_links,
	updated: m.board_updated,
};

/** The List: named groups in the view's group order, each row showing the properties Display options keeps. */
export function IssueList({
	projectId,
	groups,
	members,
	display,
	highlightedId,
	onHighlight,
}: {
	projectId: string;
	groups: IssueGroup[];
	members: ProjectMember[];
	display: IssueDisplayProperty[];
	highlightedId: string | null;
	onHighlight: (issueId: string) => void;
}) {
	const locale = getLocale();
	const timeZone = useTimeZone();
	const has = (property: IssueDisplayProperty) => display.includes(property);
	const names = (issue: IssueListSummary) =>
		issue.participants
			.map((participant) =>
				memberName(members, participant.actorKind, participant.actorId),
			)
			.filter(Boolean)
			.join(", ");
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
											{propertyLabels[property]()}
										</TableHead>
									))}
								</TableRow>
							</TableHeader>
							<TableBody>
								{group.issues.map((issue) => (
									<TableRow
										key={issue.id}
										className={cn(highlightedId === issue.id && "bg-accent")}
										onMouseEnter={() => onHighlight(issue.id)}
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
													to="/projects/$projectId/issues/$issueId"
													params={{ projectId, issueId: issue.id }}
													search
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
												{names(issue) || m.issue_participants_none()}
											</TableCell>
										)}
										{has("links") && (
											<TableCell className="text-right">
												{issue.linkCount}
											</TableCell>
										)}
										{has("updated") && (
											<TableCell className="text-right text-xs text-muted-foreground">
												{threadTime(issue.updatedAt, locale, timeZone)}
											</TableCell>
										)}
									</TableRow>
								))}
							</TableBody>
						</Table>
					</div>
				</section>
			))}
		</div>
	);
}
