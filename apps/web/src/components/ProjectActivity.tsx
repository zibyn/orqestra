import { useMemo, useState } from "react";
import { Badge } from "#/components/ui/badge";
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/components/ui/select";
import {
	type ActivityEvent,
	type IssueSummary,
	memberName,
	type ProjectMember,
	type ThreadItem,
	threadTime,
} from "#/lib/threads";
import { m } from "#/paraglide/messages";
import { getLocale } from "#/paraglide/runtime";

type Subject = ActivityEvent["subjectKind"];
type Filter = "all" | Subject;

const kindLabels: Record<string, () => string> = {
	thread_created: m.activity_thread_created,
	thread_updated: m.activity_thread_updated,
	thread_linked: m.activity_thread_linked,
	thread_unlinked: m.activity_thread_unlinked,
	thread_deleted: m.activity_thread_deleted,
	thread_participant_added: m.activity_thread_participant_added,
	thread_participant_removed: m.activity_thread_participant_removed,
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
};

/** A Project's append-only Activity, filtered by the kind of object an Event is about. */
export function ProjectActivity({
	events,
	members,
	threads,
	issues,
}: {
	events: ActivityEvent[];
	members: ProjectMember[];
	threads: ThreadItem[];
	issues: IssueSummary[];
}) {
	const locale = getLocale();
	const [filter, setFilter] = useState<Filter>("all");
	const visible = useMemo(
		() =>
			filter === "all"
				? events
				: events.filter((event) => event.subjectKind === filter),
		[events, filter],
	);

	const subjectTitle = (event: ActivityEvent) => {
		const payload = (event.payload ?? {}) as Record<string, unknown>;
		if (event.subjectKind === "thread")
			return (
				threads.find((thread) => thread.id === event.subjectId)?.title ??
				m.thread_untitled()
			);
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
					event.actorKind === "system" ? null : event.actorKind,
					event.subjectId,
				) ??
				event.subjectId
			);
		return (
			(payload.title as string | undefined) ??
			(payload.url as string | undefined) ??
			event.subjectId
		);
	};

	return (
		<section className="flex flex-col gap-3">
			<div className="flex items-center gap-2">
				<Select
					items={[
						{ value: "all", label: m.activity_filter_all() },
						{ value: "thread", label: m.activity_filter_thread() },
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
							<SelectItem value="thread">
								{m.activity_filter_thread()}
							</SelectItem>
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
				<ul className="flex flex-col divide-y rounded-xl border">
					{visible.map((event) => (
						<li
							key={event.id}
							className="flex flex-wrap items-center gap-2 px-4 py-3 text-sm"
						>
							<span className="font-medium">
								{event.actorKind === "system"
									? m.activity_system()
									: memberName(members, event.actorKind, event.actorId)}
							</span>
							{(kindLabels[event.kind] ?? (() => event.kind))()}
							<Badge variant="outline">{subjectTitle(event)}</Badge>
							<span className="ml-auto text-xs text-muted-foreground">
								{threadTime(event.createdAt, locale)}
							</span>
						</li>
					))}
				</ul>
			) : (
				<p className="rounded-xl border border-dashed px-4 py-10 text-center text-sm text-muted-foreground">
					{m.activity_empty()}
				</p>
			)}
		</section>
	);
}
