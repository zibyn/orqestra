import { BotIcon } from "lucide-react";
import { Badge } from "#/components/ui/badge";
import {
	type IssueDetail,
	type ProjectMember,
	priorityLabels,
	typeLabel,
} from "#/lib/issues";
import { memberName, threadTime } from "#/lib/threads";
import { m } from "#/paraglide/messages";
import { getLocale } from "#/paraglide/runtime";

type AgentSummary = { id: string; name: string } | null;

type Person = {
	key: string;
	actorKind: "user" | "agent";
	actorId: string;
	name: string;
	replies: boolean;
};

/** Participants and the assigned Agent as one People list; the Agent carries the "replies" marker. */
function people(
	detail: IssueDetail,
	members: ProjectMember[],
	agent: AgentSummary,
): Person[] {
	const list = detail.participants.map((participant) => ({
		key: `${participant.actorKind}:${participant.actorId}`,
		actorKind: participant.actorKind,
		actorId: participant.actorId,
		name:
			memberName(members, participant.actorKind, participant.actorId) ||
			participant.name ||
			participant.email ||
			participant.actorId,
		replies:
			participant.actorKind === "agent" && agent?.id === participant.actorId,
	}));
	if (
		agent &&
		!list.some(
			(person) => person.actorKind === "agent" && person.actorId === agent.id,
		)
	)
		list.push({
			key: `agent:${agent.id}`,
			actorKind: "agent",
			actorId: agent.id,
			name: agent.name,
			replies: true,
		});
	return list;
}

const dueText = (value: Date | string | null, locale: string) =>
	value
		? new Date(value).toLocaleDateString(locale, { dateStyle: "medium" })
		: m.issue_due_none();

/** The read-only Properties rail: Status, Priority, Type, Due, People and the Issue's timestamps. */
export function IssueProperties({
	detail,
	members,
	agent,
}: {
	detail: IssueDetail;
	members: ProjectMember[];
	agent: AgentSummary;
}) {
	const locale = getLocale();
	const issue = detail.issue;
	const persons = people(detail, members, agent);
	const createdBy =
		memberName(members, issue.createdByKind, issue.createdById) ||
		m.issue_unknown();
	return (
		<aside
			aria-labelledby="issue-properties-heading"
			className="flex flex-col gap-4 rounded-xl border bg-muted/20 p-4"
		>
			<h2 id="issue-properties-heading" className="text-sm font-semibold">
				{m.issue_properties()}
			</h2>
			<dl className="grid grid-cols-[5.5rem_minmax(0,1fr)] items-center gap-x-3 gap-y-2 text-sm">
				<dt className="text-muted-foreground">{m.issue_status()}</dt>
				<dd>
					<Badge variant="outline">{detail.status.name}</Badge>
				</dd>
				<dt className="text-muted-foreground">{m.issue_priority()}</dt>
				<dd>{priorityLabels[issue.priority]()}</dd>
				<dt className="text-muted-foreground">{m.issue_type()}</dt>
				<dd>{typeLabel(detail.type)}</dd>
				<dt className="text-muted-foreground">{m.issue_due()}</dt>
				<dd>{dueText(issue.dueAt, locale)}</dd>
			</dl>
			<div className="flex flex-col gap-2 border-t pt-3">
				<h3 className="text-sm font-medium">{m.issue_people()}</h3>
				{persons.length === 0 ? (
					<p className="text-sm text-muted-foreground">
						{m.issue_participants_none()}
					</p>
				) : (
					<ul className="flex flex-wrap gap-2">
						{persons.map((person) => (
							<li key={person.key}>
								<Badge variant="outline" className="gap-1">
									{person.actorKind === "agent" && <BotIcon />}
									<span>{person.name}</span>
									{person.replies && (
										<span className="text-[10px] font-normal text-muted-foreground">
											{m.issue_agent_replies()}
										</span>
									)}
								</Badge>
							</li>
						))}
					</ul>
				)}
			</div>
			<div className="flex flex-col gap-1 border-t pt-3 text-xs text-muted-foreground">
				<p>{m.issue_created_by({ name: createdBy })}</p>
				<p>{threadTime(issue.createdAt, locale)}</p>
				<p>{m.issue_updated({ time: threadTime(issue.updatedAt, locale) })}</p>
			</div>
		</aside>
	);
}
