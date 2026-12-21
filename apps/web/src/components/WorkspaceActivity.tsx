import { Fragment, useMemo, useState } from "react";
import { Badge } from "#/components/ui/badge";
import { Empty, EmptyHeader, EmptyTitle } from "#/components/ui/empty";
import { Item, ItemGroup, ItemSeparator } from "#/components/ui/item";
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/components/ui/select";
import { useTimeZone } from "#/hooks/use-time-zone";
import { issueStatusChangeText } from "#/lib/issues";
import {
	type ActivityEvent,
	type IssueSummary,
	memberName,
	threadTime,
	type WorkspaceMember,
} from "#/lib/threads";
import { m } from "#/paraglide/messages";
import { getLocale } from "#/paraglide/runtime";

type Subject = Exclude<ActivityEvent["subjectKind"], "thread">;
type Filter = "all" | Subject;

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
			issues.find((issue) => issue.id === event.subjectId)?.title ??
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

/** A Workspace's append-only Activity, filtered by the kind of object an Event is about. */
export function WorkspaceActivity({
	events,
	members,
	issues,
}: {
	events: ActivityEvent[];
	members: WorkspaceMember[];
	issues: IssueSummary[];
}) {
	const locale = getLocale();
	const timeZone = useTimeZone();
	const [filter, setFilter] = useState<Filter>("all");
	const visible = useMemo(
		() =>
			events.filter(
				(event) =>
					event.subjectKind !== "thread" &&
					(filter === "all" || event.subjectKind === filter),
			),
		[events, filter],
	);

	return (
		<section className="flex flex-col gap-3">
			<div className="flex items-center gap-2">
				<Select
					items={[
						{ value: "all", label: m.activity_filter_all() },
						{ value: "issue", label: m.activity_filter_issue() },
						{ value: "link", label: m.activity_filter_link() },
						{ value: "member", label: m.activity_filter_member() },
					]}
					value={filter}
					onValueChange={(value) => value && setFilter(value as Filter)}
				>
					<SelectTrigger className="w-52" aria-label={m.activity_filter()}>
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						<SelectGroup>
							<SelectItem value="all">{m.activity_filter_all()}</SelectItem>
							<SelectItem value="issue">{m.activity_filter_issue()}</SelectItem>
							<SelectItem value="link">{m.activity_filter_link()}</SelectItem>
							<SelectItem value="member">
								{m.activity_filter_member()}
							</SelectItem>
						</SelectGroup>
					</SelectContent>
				</Select>
			</div>
			{visible.length ? (
				<ItemGroup className="gap-0 rounded-xl border">
					{visible.map((event, index) => (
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
								<Badge variant="outline">
									{activitySubjectTitle(event, members, issues)}
								</Badge>
								<span className="ml-auto text-xs text-muted-foreground">
									{threadTime(event.createdAt, locale, timeZone)}
								</span>
							</Item>
						</Fragment>
					))}
				</ItemGroup>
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
