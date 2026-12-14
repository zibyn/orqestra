import { BotIcon, PlusIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { Badge } from "#/components/ui/badge";
import { Button } from "#/components/ui/button";
import {
	DropdownMenu,
	DropdownMenuCheckboxItem,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "#/components/ui/dropdown-menu";
import { Input } from "#/components/ui/input";
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/components/ui/select";
import type { IssueDraft } from "#/lib/issue-editor";
import {
	type IssueDetail,
	type IssuePriority,
	type IssueType,
	memberLabel,
	type ProjectMember,
	type ProjectStatus,
	priorityLabels,
	typeLabel,
} from "#/lib/issues";
import { memberName, threadTime } from "#/lib/threads";
import { m } from "#/paraglide/messages";
import { getLocale } from "#/paraglide/runtime";

type AgentSummary = { id: string; name: string } | null;

export type Person = {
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

/** The Properties rail: compact controls that save on change, and the People block. */
export function IssueProperties({
	detail,
	members,
	agent,
	statuses,
	types,
	canWrite,
	draft,
	onChange,
	fieldError,
	peopleBusy,
	peopleError,
	onAddParticipant,
	onRemoveParticipant,
	onAssignAgent,
}: {
	detail: IssueDetail;
	members: ProjectMember[];
	agent: AgentSummary;
	statuses: ProjectStatus[];
	types: IssueType[];
	canWrite: boolean;
	draft: IssueDraft;
	onChange: (patch: Partial<IssueDraft>) => void;
	fieldError: string;
	peopleBusy: boolean;
	peopleError: string;
	onAddParticipant: (member: ProjectMember) => void;
	onRemoveParticipant: (person: Person) => void;
	onAssignAgent: (agentId: string, wake: boolean) => void;
}) {
	const locale = getLocale();
	const issue = detail.issue;
	const persons = people(detail, members, agent);
	const personKeys = new Set(persons.map((person) => person.key));
	const addable = members.filter(
		(member) => !personKeys.has(`${member.actorKind}:${member.actorId}`),
	);
	const agentMembers = members.filter((member) => member.actorKind === "agent");
	const [wake, setWake] = useState(false);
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
			<dl className="flex flex-col gap-2 text-sm">
				<div className="flex items-center gap-2">
					<dt className="w-16 shrink-0 text-muted-foreground">
						{m.issue_status()}
					</dt>
					<dd className="min-w-0 flex-1">
						{canWrite ? (
							<Select
								items={statuses.map((status) => ({
									value: status.id,
									label: status.name,
								}))}
								value={draft.statusId || null}
								onValueChange={(value) =>
									value && onChange({ statusId: value })
								}
							>
								<SelectTrigger
									size="sm"
									className="w-full"
									aria-label={m.issue_status()}
								>
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									<SelectGroup>
										{statuses.map((status) => (
											<SelectItem key={status.id} value={status.id}>
												{status.name}
											</SelectItem>
										))}
									</SelectGroup>
								</SelectContent>
							</Select>
						) : (
							<Badge variant="outline">{detail.status.name}</Badge>
						)}
					</dd>
				</div>
				<div className="flex items-center gap-2">
					<dt className="w-16 shrink-0 text-muted-foreground">
						{m.issue_priority()}
					</dt>
					<dd className="min-w-0 flex-1">
						{canWrite ? (
							<Select
								items={(Object.keys(priorityLabels) as IssuePriority[]).map(
									(value) => ({ value, label: priorityLabels[value]() }),
								)}
								value={draft.priority}
								onValueChange={(value) =>
									value && onChange({ priority: value as IssuePriority })
								}
							>
								<SelectTrigger
									size="sm"
									className="w-full"
									aria-label={m.issue_priority()}
								>
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									<SelectGroup>
										{(Object.keys(priorityLabels) as IssuePriority[]).map(
											(value) => (
												<SelectItem key={value} value={value}>
													{priorityLabels[value]()}
												</SelectItem>
											),
										)}
									</SelectGroup>
								</SelectContent>
							</Select>
						) : (
							priorityLabels[issue.priority]()
						)}
					</dd>
				</div>
				<div className="flex items-center gap-2">
					<dt className="w-16 shrink-0 text-muted-foreground">
						{m.issue_type()}
					</dt>
					<dd className="min-w-0 flex-1">
						{canWrite ? (
							<Select
								items={types.map((type) => ({
									value: type.id,
									label: typeLabel(type),
								}))}
								value={draft.typeId || null}
								onValueChange={(value) => value && onChange({ typeId: value })}
							>
								<SelectTrigger
									size="sm"
									className="w-full"
									aria-label={m.issue_type()}
								>
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									<SelectGroup>
										{types.map((type) => (
											<SelectItem key={type.id} value={type.id}>
												{typeLabel(type)}
											</SelectItem>
										))}
									</SelectGroup>
								</SelectContent>
							</Select>
						) : (
							typeLabel(detail.type)
						)}
					</dd>
				</div>
				<div className="flex items-center gap-2">
					<dt className="w-16 shrink-0 text-muted-foreground">
						{m.issue_due()}
					</dt>
					<dd className="min-w-0 flex-1">
						{canWrite ? (
							<Input
								type="date"
								className="h-8 w-full"
								aria-label={m.issue_due()}
								value={draft.due}
								onChange={(event) =>
									onChange({ due: event.currentTarget.value })
								}
							/>
						) : (
							dueText(issue.dueAt, locale)
						)}
					</dd>
				</div>
			</dl>
			{fieldError && (
				<p role="alert" className="text-sm text-destructive">
					{fieldError}
				</p>
			)}
			<div className="flex flex-col gap-2 border-t pt-3">
				<div className="flex items-center justify-between gap-2">
					<h3 className="text-sm font-medium">{m.issue_people()}</h3>
					{canWrite && (
						<div className="flex items-center gap-1">
							<DropdownMenu>
								<DropdownMenuTrigger
									render={
										<Button
											variant="ghost"
											size="icon"
											className="size-7"
											aria-label={m.issue_participants_add()}
											disabled={peopleBusy}
										/>
									}
								>
									<PlusIcon className="size-4" />
								</DropdownMenuTrigger>
								<DropdownMenuContent align="end">
									<DropdownMenuGroup>
										<DropdownMenuLabel>
											{m.issue_participants_add()}
										</DropdownMenuLabel>
										{addable.map((member) => (
											<DropdownMenuItem
												key={`${member.actorKind}:${member.actorId}`}
												onClick={() => onAddParticipant(member)}
											>
												{member.actorKind === "agent" && (
													<BotIcon className="size-4" />
												)}
												{memberLabel(member)}
											</DropdownMenuItem>
										))}
										{addable.length === 0 && (
											<DropdownMenuItem disabled>
												{m.issue_participants_none()}
											</DropdownMenuItem>
										)}
									</DropdownMenuGroup>
								</DropdownMenuContent>
							</DropdownMenu>
							<DropdownMenu>
								<DropdownMenuTrigger
									render={
										<Button
											variant="ghost"
											size="sm"
											disabled={peopleBusy || agentMembers.length === 0}
										/>
									}
								>
									<BotIcon data-icon="inline-start" />
									{m.issue_assign()}
								</DropdownMenuTrigger>
								<DropdownMenuContent align="end">
									<DropdownMenuCheckboxItem
										checked={wake}
										onCheckedChange={(checked) => setWake(checked === true)}
									>
										{m.issue_assign_wake()}
									</DropdownMenuCheckboxItem>
									<DropdownMenuSeparator />
									<DropdownMenuGroup>
										<DropdownMenuLabel>
											{m.issue_assign_agent()}
										</DropdownMenuLabel>
										{agentMembers.map((member) => (
											<DropdownMenuItem
												key={member.actorId}
												onClick={() => onAssignAgent(member.actorId, wake)}
											>
												{memberLabel(member)}
											</DropdownMenuItem>
										))}
									</DropdownMenuGroup>
								</DropdownMenuContent>
							</DropdownMenu>
						</div>
					)}
				</div>
				{peopleError && (
					<p role="alert" className="text-sm text-destructive">
						{peopleError}
					</p>
				)}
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
									{canWrite && (
										<button
											type="button"
											className="rounded-full text-muted-foreground hover:text-foreground"
											aria-label={m.issue_participants_remove({
												name: person.name,
											})}
											disabled={peopleBusy}
											onClick={() => onRemoveParticipant(person)}
										>
											<XIcon className="size-3" />
										</button>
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
