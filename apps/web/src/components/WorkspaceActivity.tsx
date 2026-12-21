import { Link } from "@tanstack/react-router";
import { Fragment, useMemo } from "react";
import { Badge } from "#/components/ui/badge";
import { Empty, EmptyHeader, EmptyTitle } from "#/components/ui/empty";
import { Item, ItemGroup, ItemSeparator } from "#/components/ui/item";
import { useTimeZone } from "#/hooks/use-time-zone";
import {
	type IssueListSummary as IssueSummary,
	issueStatusChangeText,
	statusLabels,
} from "#/lib/issues";
import {
	type ActivityEvent,
	memberName,
	threadTime,
	type WorkspaceMember,
} from "#/lib/threads";
import { m } from "#/paraglide/messages";
import { getLocale } from "#/paraglide/runtime";

const kindLabels: Record<string, () => string> = {
	issue_created: m.activity_issue_created,
	issue_deleted: m.activity_issue_deleted,
	status_changed: m.activity_status_changed,
	issue_participant_added: m.activity_issue_participant_added,
	issue_participant_removed: m.activity_issue_participant_removed,
	link_added: m.activity_link_added,
	link_removed: m.activity_link_removed,
	run_started: m.activity_run_started,
	run_ended: m.activity_run_ended,
	member_added: m.activity_member_added,
	member_removed: m.activity_member_removed,
	member_role_changed: m.activity_member_role_changed,
	agent_config_changed: m.activity_agent_config_changed,
};

export const activityKindLabel = (kind: string) =>
	(kindLabels[kind] ?? (() => kind))();

/** What an Activity row is about: an Issue title, a Member or a Link. */
export function activitySubjectTitle(
	event: ActivityEvent,
	members: WorkspaceMember[],
	issues: IssueSummary[],
) {
	const payload = (event.payload ?? {}) as Record<string, unknown>;
	if (event.subjectKind === "issue")
		return (
			(typeof payload.title === "string" && payload.title) ||
			issues.find((issue) => issue.id === event.subjectId)?.title ||
			event.subjectId
		);
	if (event.subjectKind === "member")
		return (
			(payload.name as string | undefined) ??
			memberName(
				members,
				event.kind === "agent_config_changed"
					? "agent"
					: event.actorKind === "system"
						? null
						: event.actorKind,
				event.subjectId,
			) ??
			event.subjectId
		);
	return (
		(payload.title as string | undefined) ??
		(payload.url as string | undefined) ??
		event.subjectId
	);
}

/** The Issue an Activity event belongs to; link events carry their Issue in the payload. */
function eventIssueId(event: ActivityEvent): string | null {
	if (event.subjectKind === "issue") return event.subjectId;
	if (event.subjectKind === "link") {
		const payload = (event.payload ?? {}) as Record<string, unknown>;
		if (
			payload.subjectKind === "issue" &&
			typeof payload.subjectId === "string"
		)
			return payload.subjectId;
	}
	return null;
}

/** A Workspace's append-only Activity, viewed per Issue, newest first. */
export function WorkspaceActivity({
	workspaceId,
	events,
	members,
	issues,
}: {
	workspaceId: string;
	events: ActivityEvent[];
	members: WorkspaceMember[];
	issues: IssueSummary[];
}) {
	const locale = getLocale();
	const timeZone = useTimeZone();
	const groups = useMemo(() => {
		const byIssue = new Map<string, ActivityEvent[]>();
		for (const event of events) {
			if (event.subjectKind === "thread") continue;
			const issueId = eventIssueId(event);
			if (!issueId) continue;
			const list = byIssue.get(issueId);
			if (list) list.push(event);
			else byIssue.set(issueId, [event]);
		}
		return [...byIssue];
	}, [events]);

	return (
		<section className="flex flex-col gap-4">
			<h2 className="text-sm font-medium text-muted-foreground">
				{m.workspace_activity_by_issue()}
			</h2>
			{groups.length ? (
				groups.map(([issueId, rows]) => {
					const issue = issues.find((item) => item.id === issueId);
					const headingClass =
						"flex flex-wrap items-center gap-2 text-sm font-medium";
					return (
						<div key={issueId} className="flex flex-col gap-2">
							{issue ? (
								<Link
									to="/workspaces/$workspaceId/issues/$issueId"
									params={{ workspaceId, issueId }}
									className={`${headingClass} hover:underline`}
								>
									<span className="tabular-nums text-muted-foreground">
										#{issue.number}
									</span>
									<span>{issue.title}</span>
									<Badge variant="outline">
										{statusLabels[issue.status]()}
									</Badge>
								</Link>
							) : (
								<div className={headingClass}>
									{activitySubjectTitle(rows[0], members, issues)}
								</div>
							)}
							<ItemGroup className="gap-0 rounded-xl border">
								{rows.map((event, index) => (
									<Fragment key={event.id}>
										{index > 0 && <ItemSeparator className="my-0" />}
										<Item size="sm" className="flex-wrap px-4 py-3">
											<span className="font-medium">
												{event.actorKind === "system"
													? m.activity_system()
													: memberName(members, event.actorKind, event.actorId)}
											</span>
											{event.kind === "status_changed"
												? (issueStatusChangeText(event.payload) ??
													activityKindLabel(event.kind))
												: activityKindLabel(event.kind)}
											{event.subjectKind !== "issue" && (
												<Badge variant="outline">
													{activitySubjectTitle(event, members, issues)}
												</Badge>
											)}
											<span className="ml-auto text-xs text-muted-foreground">
												{threadTime(event.createdAt, locale, timeZone)}
											</span>
										</Item>
									</Fragment>
								))}
							</ItemGroup>
						</div>
					);
				})
			) : (
				<Empty className="border">
					<EmptyHeader>
						<EmptyTitle>{m.activity_empty()}</EmptyTitle>
					</EmptyHeader>
				</Empty>
			)}
		</section>
	);
}
