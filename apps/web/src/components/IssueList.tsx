import { Link } from "@tanstack/react-router";
import { TypeMark } from "#/components/IssueCard";
import { Badge } from "#/components/ui/badge";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "#/components/ui/table";
import {
	type IssueListSummary,
	type ProjectMember,
	priorityLabels,
} from "#/lib/issues";
import { memberName, threadTime } from "#/lib/threads";
import { m } from "#/paraglide/messages";
import { getLocale } from "#/paraglide/runtime";

/** The List: the same Issue fields as the Board, as a table. */
export function IssueList({
	projectId,
	issues,
	members,
}: {
	projectId: string;
	issues: IssueListSummary[];
	members: ProjectMember[];
}) {
	const locale = getLocale();
	const names = (issue: IssueListSummary) =>
		issue.participants
			.map((participant) =>
				memberName(members, participant.actorKind, participant.actorId),
			)
			.filter(Boolean)
			.join(", ");
	return (
		<div className="overflow-x-auto rounded-xl border">
			<Table>
				<TableHeader>
					<TableRow>
						<TableHead>{m.issue_type()}</TableHead>
						<TableHead>{m.issue_title()}</TableHead>
						<TableHead>{m.issue_status()}</TableHead>
						<TableHead>{m.issue_priority()}</TableHead>
						<TableHead>{m.issue_participants()}</TableHead>
						<TableHead className="text-right">{m.board_links()}</TableHead>
						<TableHead className="text-right">{m.board_updated()}</TableHead>
					</TableRow>
				</TableHeader>
				<TableBody>
					{issues.map((issue) => (
						<TableRow key={issue.id}>
							<TableCell>
								<span className="flex items-center gap-2">
									<TypeMark type={issue.type} />
									{issue.type.name}
								</span>
							</TableCell>
							<TableCell className="max-w-xs truncate font-medium">
								<Link
									to="/projects/$projectId/issues/$issueId"
									params={{ projectId, issueId: issue.id }}
									className="hover:underline"
								>
									{issue.title}
								</Link>
							</TableCell>
							<TableCell>
								<Badge variant="outline">{issue.status.name}</Badge>
							</TableCell>
							<TableCell>{priorityLabels[issue.priority]()}</TableCell>
							<TableCell className="max-w-xs truncate text-muted-foreground">
								{names(issue) || m.issue_participants_none()}
							</TableCell>
							<TableCell className="text-right">{issue.linkCount}</TableCell>
							<TableCell className="text-right text-xs text-muted-foreground">
								{threadTime(issue.updatedAt, locale)}
							</TableCell>
						</TableRow>
					))}
				</TableBody>
			</Table>
		</div>
	);
}
