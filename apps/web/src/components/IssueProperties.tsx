import { Link } from "@tanstack/react-router";
import { BotIcon, ChevronDownIcon, PlusIcon, XIcon } from "lucide-react";
import { Fragment, useState } from "react";
import { IssueFieldInputs, IssuePicker } from "#/components/IssueForm";
import { IssueRelations } from "#/components/IssueRelations";
import { Links } from "#/components/Links";
import { Alert, AlertDescription, AlertTitle } from "#/components/ui/alert";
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
import { Empty, EmptyDescription, EmptyHeader } from "#/components/ui/empty";
import {
	Field,
	FieldGroup,
	FieldLabel,
	FieldLegend,
	FieldSet,
} from "#/components/ui/field";
import { Input } from "#/components/ui/input";
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/components/ui/select";
import { Separator } from "#/components/ui/separator";
import { Spinner } from "#/components/ui/spinner";
import { useTimeZone } from "#/hooks/use-time-zone";
import type { IssueDraft } from "#/lib/issue-editor";
import {
	agentStatusLabels,
	type IssueAgentStatus,
	type IssueDetail,
	type IssueFieldValue,
	type IssueListSummary,
	type IssuePriority,
	type IssueRelationKind,
	type IssueType,
	memberLabel,
	NO_LEAD,
	type ProjectMember,
	type ProjectStatus,
	priorityLabels,
	type TypeField,
	typeLabel,
} from "#/lib/issues";
import { type ActorKind, memberName, threadTime } from "#/lib/threads";
import { cn } from "#/lib/utils";
import { m } from "#/paraglide/messages";
import { getLocale } from "#/paraglide/runtime";

type AgentSummary = { id: string; name: string } | null;

export type Person = {
	key: string;
	actorKind: "user" | "agent";
	actorId: string;
	name: string;
	sponsor: string | null;
	replies: boolean;
};

/** The Issue's Participants, with each Agent Participant's Sponsor and reply marker. */
function people(
	detail: IssueDetail,
	members: ProjectMember[],
	agent: AgentSummary,
): Person[] {
	const sponsorOf = (agentId: string): string | null => {
		const agentMember = members.find(
			(member) => member.actorKind === "agent" && member.actorId === agentId,
		);
		if (!agentMember?.sponsorUserId) return null;
		return memberName(members, "user", agentMember.sponsorUserId) || null;
	};
	return detail.participants.map((participant) => ({
		key: `${participant.actorKind}:${participant.actorId}`,
		actorKind: participant.actorKind,
		actorId: participant.actorId,
		name:
			memberName(members, participant.actorKind, participant.actorId) ||
			participant.name ||
			participant.email ||
			participant.actorId,
		sponsor:
			participant.actorKind === "agent" ? sponsorOf(participant.actorId) : null,
		replies:
			participant.actorKind === "agent" && agent?.id === participant.actorId,
	}));
}

const dueText = (
	value: Date | string | null,
	locale: string,
	timeZone: string,
) =>
	value
		? new Date(value).toLocaleDateString(locale, {
				dateStyle: "medium",
				timeZone,
			})
		: m.issue_due_none();

/** A custom Field's stored value as the reader sees it, with select and person values shown by name. */
function fieldText(
	field: IssueFieldValue,
	members: ProjectMember[],
	locale: string,
): string {
	const value = field.value;
	if (field.type === "checkbox")
		return value === true ? m.issue_field_yes() : m.issue_field_no();
	if (
		value === null ||
		value === undefined ||
		value === "" ||
		(Array.isArray(value) && value.length === 0)
	)
		return m.issue_field_none();
	if (field.type === "multi_select")
		return (Array.isArray(value) ? value : [])
			.map(
				(id) => field.options.find((option) => option.id === id)?.label ?? id,
			)
			.join(", ");
	if (field.type === "select")
		return (
			field.options.find((option) => option.id === value)?.label ??
			String(value)
		);
	if (field.type === "date")
		// a date Field is a calendar day, not an instant: draw it in UTC so every zone shows that day
		return new Date(value as string).toLocaleDateString(locale, {
			dateStyle: "medium",
			timeZone: "UTC",
		});
	if (field.type === "person") {
		const person = value as {
			actorKind?: ActorKind | null;
			actorId?: string | null;
		};
		return (
			memberName(members, person.actorKind ?? null, person.actorId ?? null) ||
			m.issue_unknown()
		);
	}
	return String(value);
}

/** The Properties rail: compact controls that save on change, People, custom Fields, Relations and Links. */
export function IssueProperties({
	detail,
	members,
	issues,
	agent,
	statuses,
	types,
	fields,
	canWrite,
	draft,
	onChange,
	onFieldChange,
	fieldError,
	fieldsError,
	missingFields,
	leadBusy,
	leadError,
	onLeadChange,
	agentStatus,
	agentBusy,
	agentError,
	peopleBusy,
	peopleError,
	onAddParticipant,
	onRemoveParticipant,
	onAssignAgent,
	relationsBusy,
	relationsError,
	onAddRelation,
	onRemoveRelation,
}: {
	detail: IssueDetail;
	members: ProjectMember[];
	issues: IssueListSummary[];
	agent: AgentSummary;
	statuses: ProjectStatus[];
	types: IssueType[];
	fields: TypeField[];
	canWrite: boolean;
	draft: IssueDraft;
	onChange: (patch: Partial<IssueDraft>) => void;
	onFieldChange: (key: string, value: unknown) => void;
	fieldError: string;
	fieldsError: string;
	missingFields: TypeField[];
	leadBusy: boolean;
	leadError: string;
	onLeadChange: (leadUserId: string | null) => void;
	agentStatus: IssueAgentStatus;
	agentBusy: boolean;
	agentError: string;
	peopleBusy: boolean;
	peopleError: string;
	onAddParticipant: (member: ProjectMember) => void;
	onRemoveParticipant: (person: Person) => void;
	onAssignAgent: (agentId: string, wake: boolean) => void;
	relationsBusy: boolean;
	relationsError: string;
	onAddRelation: (
		relatedIssueId: string,
		kind: IssueRelationKind,
	) => Promise<boolean>;
	onRemoveRelation: (relationId: string) => Promise<boolean>;
}) {
	const locale = getLocale();
	const timeZone = useTimeZone();
	const issue = detail.issue;
	const persons = people(detail, members, agent);
	const personKeys = new Set(persons.map((person) => person.key));
	const addable = members.filter(
		(member) => !personKeys.has(`${member.actorKind}:${member.actorId}`),
	);
	const agentMembers = members.filter((member) => member.actorKind === "agent");
	const userMembers = members.filter((member) => member.actorKind === "user");
	const leadName = issue.leadUserId
		? (detail.lead?.name ??
			detail.lead?.email ??
			memberName(members, "user", issue.leadUserId))
		: null;
	const assignedAgentId = detail.agentSummary?.agentId ?? agent?.id ?? null;
	const assignedAgentMember = assignedAgentId
		? (agentMembers.find((member) => member.actorId === assignedAgentId) ??
			null)
		: null;
	const assignedAgentName = assignedAgentId
		? (assignedAgentMember?.name ??
			(agent?.id === assignedAgentId ? agent.name : null) ??
			assignedAgentMember?.email ??
			assignedAgentId)
		: null;
	const sponsorMember = assignedAgentMember?.sponsorUserId
		? (members.find(
				(member) =>
					member.actorKind === "user" &&
					member.actorId === assignedAgentMember.sponsorUserId,
			) ?? null)
		: null;
	const agentSponsor = sponsorMember?.name ?? sponsorMember?.email ?? null;
	const agentFailure =
		agentStatus === "failed" && detail.agentSummary?.failure
			? detail.agentSummary.failure === "spending_limit"
				? m.run_failed_spending_limit()
				: m.run_failed()
			: "";
	const [wake, setWake] = useState(false);
	const createdBy =
		memberName(members, issue.createdByKind, issue.createdById) ||
		m.issue_unknown();
	const parent =
		draft.parentId === null
			? null
			: (issues.find((item) => item.id === draft.parentId) ??
				(detail.parent?.id === draft.parentId ? detail.parent : null));
	return (
		<aside
			aria-labelledby="issue-properties-heading"
			className="flex flex-col gap-4 rounded-xl border bg-muted/20 p-4"
		>
			<h2 id="issue-properties-heading" className="text-sm font-semibold">
				{m.issue_properties()}
			</h2>
			<FieldGroup className="gap-2 text-sm">
				<Field orientation="horizontal" className="gap-2">
					<FieldLabel
						htmlFor={canWrite ? "issue-property-status" : undefined}
						className="w-16 shrink-0 flex-none! text-muted-foreground"
					>
						{m.issue_status()}
					</FieldLabel>
					{canWrite ? (
						<Select
							items={statuses.map((status) => ({
								value: status.id,
								label: status.name,
							}))}
							value={draft.statusId || null}
							onValueChange={(value) => value && onChange({ statusId: value })}
						>
							<SelectTrigger
								id="issue-property-status"
								size="sm"
								className="min-w-0 flex-1"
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
				</Field>
				<Field orientation="horizontal" className="gap-2">
					<FieldLabel
						htmlFor={canWrite ? "issue-property-priority" : undefined}
						className="w-16 shrink-0 flex-none! text-muted-foreground"
					>
						{m.issue_priority()}
					</FieldLabel>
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
								id="issue-property-priority"
								size="sm"
								className="min-w-0 flex-1"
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
				</Field>
				<Field orientation="horizontal" className="gap-2">
					<FieldLabel
						htmlFor={canWrite ? "issue-property-type" : undefined}
						className="w-16 shrink-0 flex-none! text-muted-foreground"
					>
						{m.issue_type()}
					</FieldLabel>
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
								id="issue-property-type"
								size="sm"
								className="min-w-0 flex-1"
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
				</Field>
				<Field orientation="horizontal" className="gap-2">
					<FieldLabel
						htmlFor={canWrite ? "issue-property-due" : undefined}
						className="w-16 shrink-0 flex-none! text-muted-foreground"
					>
						{m.issue_due()}
					</FieldLabel>
					{canWrite ? (
						<Input
							id="issue-property-due"
							type="date"
							className="h-8 min-w-0 flex-1"
							value={draft.due}
							onChange={(event) => onChange({ due: event.currentTarget.value })}
						/>
					) : (
						dueText(issue.dueAt, locale, timeZone)
					)}
				</Field>
				<Field orientation="horizontal" className="gap-2">
					<FieldLabel
						htmlFor={canWrite ? "issue-property-parent" : undefined}
						className="w-16 shrink-0 flex-none! text-muted-foreground"
					>
						{m.issue_parent()}
					</FieldLabel>
					{canWrite ? (
						parent ? (
							<div className="flex min-w-0 flex-1 items-center gap-1">
								<Link
									to="/projects/$projectId/issues/$issueId"
									params={{ projectId: issue.projectId, issueId: parent.id }}
									search
									className="min-w-0 flex-1 truncate text-sm hover:underline"
								>
									<span className="tabular-nums text-muted-foreground">
										#{parent.number}
									</span>{" "}
									— {parent.title}
								</Link>
								<IssuePicker
									issues={issues}
									excludeId={issue.id}
									value={draft.parentId}
									onSelect={(parentId) => onChange({ parentId })}
									triggerLabel={m.issue_parent_change()}
									triggerVariant="ghost"
									align="end"
									className="shrink-0"
									triggerClassName="size-7 px-0"
									triggerContent={<ChevronDownIcon />}
								/>
								<Button
									variant="ghost"
									size="icon"
									className="size-7 shrink-0"
									aria-label={m.issue_parent_clear()}
									onClick={() => onChange({ parentId: null })}
								>
									<XIcon />
								</Button>
							</div>
						) : (
							<IssuePicker
								issues={issues}
								excludeId={issue.id}
								value={null}
								onSelect={(parentId) => onChange({ parentId })}
								triggerLabel={m.issue_parent_add()}
								triggerVariant="outline"
								className="min-w-0 flex-1"
								triggerClassName="h-8 w-full min-w-0 justify-start font-normal text-muted-foreground"
								triggerContent={<span>{m.issue_parent_add()}</span>}
							/>
						)
					) : parent ? (
						<Link
							to="/projects/$projectId/issues/$issueId"
							params={{ projectId: issue.projectId, issueId: parent.id }}
							search
							className="min-w-0 flex-1 truncate text-sm hover:underline"
						>
							<span className="tabular-nums text-muted-foreground">
								#{parent.number}
							</span>{" "}
							— {parent.title}
						</Link>
					) : (
						<span className="min-w-0 flex-1 text-muted-foreground">
							{m.issue_field_none()}
						</span>
					)}
				</Field>
				<Field orientation="horizontal" className="gap-2">
					<FieldLabel
						htmlFor={canWrite ? "issue-property-lead" : undefined}
						className="w-16 shrink-0 flex-none! text-muted-foreground"
					>
						{m.issue_lead()}
					</FieldLabel>
					{canWrite ? (
						<Select
							items={[
								{ value: NO_LEAD, label: m.issue_lead_none() },
								...userMembers.map((member) => ({
									value: member.actorId,
									label: memberLabel(member),
								})),
							]}
							value={issue.leadUserId ?? NO_LEAD}
							onValueChange={(value) => {
								if (!value) return;
								onLeadChange(value === NO_LEAD ? null : value);
							}}
						>
							<SelectTrigger
								id="issue-property-lead"
								size="sm"
								disabled={leadBusy}
								className="min-w-0 flex-1"
							>
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								<SelectGroup>
									<SelectItem value={NO_LEAD}>{m.issue_lead_none()}</SelectItem>
									{userMembers.map((member) => (
										<SelectItem key={member.actorId} value={member.actorId}>
											{memberLabel(member)}
										</SelectItem>
									))}
								</SelectGroup>
							</SelectContent>
						</Select>
					) : (
						<span className="min-w-0 flex-1 truncate text-sm">
							{leadName ?? m.issue_lead_none()}
						</span>
					)}
				</Field>
				<Field orientation="horizontal" className="gap-2">
					<FieldLabel className="w-16 shrink-0 flex-none! text-muted-foreground">
						{m.issue_agent()}
					</FieldLabel>
					<div className="flex min-w-0 flex-1 flex-col gap-1.5">
						{assignedAgentId ? (
							<div className="flex flex-wrap items-center gap-1.5">
								<span className="min-w-0 truncate text-sm">
									{assignedAgentName}
								</span>
								<Badge
									variant="outline"
									title={m.issue_agent_status_title()}
									className="gap-1.5"
								>
									{agentStatus === "running" ? (
										<Spinner className="text-signal" />
									) : (
										<span
											className={cn(
												"size-1.5 rounded-full",
												agentStatus === "failed"
													? "bg-destructive"
													: agentStatus === "waiting"
														? "bg-warning"
														: "bg-muted-foreground/50",
											)}
										/>
									)}
									{agentStatusLabels[agentStatus]()}
								</Badge>
								{agentSponsor && (
									<span className="text-xs text-muted-foreground">
										{m.issue_agent_sponsor({ name: agentSponsor })}
									</span>
								)}
							</div>
						) : (
							<span className="text-sm text-muted-foreground">
								{m.issue_agent_none()}
							</span>
						)}
						{agentFailure && (
							<span className="text-xs text-destructive">{agentFailure}</span>
						)}
						{canWrite && agentMembers.length > 0 && (
							<DropdownMenu>
								<DropdownMenuTrigger
									render={
										<Button
											type="button"
											variant="outline"
											size="sm"
											className="w-fit"
											disabled={agentBusy}
										/>
									}
								>
									<BotIcon data-icon="inline-start" />
									{assignedAgentId ? m.issue_agent_change() : m.issue_assign()}
								</DropdownMenuTrigger>
								<DropdownMenuContent align="start">
									<DropdownMenuGroup>
										<DropdownMenuCheckboxItem
											checked={wake}
											onCheckedChange={(checked) => setWake(checked === true)}
										>
											{m.issue_assign_wake()}
										</DropdownMenuCheckboxItem>
									</DropdownMenuGroup>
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
						)}
						{agentError && (
							<p className="text-xs text-destructive" role="alert">
								{agentError}
							</p>
						)}
					</div>
				</Field>
			</FieldGroup>
			{fieldError && (
				<Alert variant="destructive">
					<AlertDescription>{fieldError}</AlertDescription>
				</Alert>
			)}
			{leadError && (
				<Alert variant="destructive">
					<AlertDescription>{leadError}</AlertDescription>
				</Alert>
			)}
			<Separator />
			<FieldSet className="flex flex-col gap-2">
				<FieldLegend
					variant="label"
					className="mb-0 flex w-full items-center justify-between gap-2"
				>
					<span>{m.issue_people()}</span>
					{canWrite && (
						<span className="flex items-center gap-1">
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
									<PlusIcon />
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
												{member.actorKind === "agent" && <BotIcon />}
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
						</span>
					)}
				</FieldLegend>
				{peopleError && (
					<Alert variant="destructive">
						<AlertDescription>{peopleError}</AlertDescription>
					</Alert>
				)}
				{persons.length === 0 ? (
					<Empty className="p-4">
						<EmptyHeader>
							<EmptyDescription>{m.issue_participants_none()}</EmptyDescription>
						</EmptyHeader>
					</Empty>
				) : (
					<ul className="flex flex-wrap gap-2">
						{persons.map((person) => (
							<li key={person.key}>
								<Badge
									variant="outline"
									className="gap-1"
									title={
										person.sponsor
											? m.issue_agent_sponsor({ name: person.sponsor })
											: undefined
									}
								>
									{person.actorKind === "agent" && <BotIcon />}
									{person.actorKind === "agent" && (
										<span className="text-[10px] font-normal text-muted-foreground">
											{m.issue_agent_badge()}
										</span>
									)}
									<span>{person.name}</span>
									{person.sponsor && (
										<span
											className="text-[10px] font-normal text-muted-foreground"
											title={m.issue_agent_sponsor({ name: person.sponsor })}
										>
											{m.issue_agent_sponsor({ name: person.sponsor })}
										</span>
									)}
									{person.replies && (
										<span className="text-[10px] font-normal text-muted-foreground">
											{m.issue_agent_replies()}
										</span>
									)}
									{canWrite && (
										<Button
											type="button"
											variant="ghost"
											size="icon-xs"
											aria-label={m.issue_participants_remove({
												name: person.name,
											})}
											disabled={peopleBusy}
											onClick={() => onRemoveParticipant(person)}
										>
											<XIcon />
										</Button>
									)}
								</Badge>
							</li>
						))}
					</ul>
				)}
			</FieldSet>
			{(canWrite ? fields.length > 0 : detail.fields.length > 0) ||
			fieldsError ||
			missingFields.length > 0 ? (
				<>
					<Separator />
					<div className="flex flex-col gap-2">
						<h3 className="text-sm font-medium">{m.issue_fields()}</h3>
						{canWrite ? (
							<IssueFieldInputs
								compact
								fields={fields}
								values={draft.fields}
								members={members}
								onChange={onFieldChange}
							/>
						) : (
							<dl className="grid grid-cols-[minmax(4rem,auto)_1fr] gap-x-4 gap-y-2 text-sm">
								{detail.fields.map((field) => (
									<Fragment key={field.id}>
										<dt className="text-muted-foreground">
											{field.name}
											{field.required && (
												<span className="text-destructive"> *</span>
											)}
										</dt>
										<dd className="min-w-0 break-words">
											{fieldText(field, members, locale)}
										</dd>
									</Fragment>
								))}
							</dl>
						)}
						{fieldsError && (
							<Alert variant="destructive">
								<AlertDescription>{fieldsError}</AlertDescription>
							</Alert>
						)}
						{missingFields.length > 0 && (
							<Alert variant="destructive">
								<AlertTitle>{m.issue_change_type_required()}</AlertTitle>
								<AlertDescription>
									<ul className="list-inside list-disc">
										{missingFields.map((field) => (
											<li key={field.id}>{field.name}</li>
										))}
									</ul>
								</AlertDescription>
							</Alert>
						)}
					</div>
				</>
			) : null}
			<IssueRelations
				projectId={issue.projectId}
				currentIssueId={issue.id}
				relations={detail.relations}
				issues={issues}
				canWrite={canWrite}
				busy={relationsBusy}
				error={relationsError}
				onAddRelation={onAddRelation}
				onRemoveRelation={onRemoveRelation}
			/>
			<Links
				projectId={issue.projectId}
				issueId={issue.id}
				links={detail.links}
				canWrite={canWrite}
			/>
			<Separator />
			<div className="flex flex-col gap-1 text-xs text-muted-foreground">
				<p>{m.issue_created_by({ name: createdBy })}</p>
				<p>{threadTime(issue.createdAt, locale, timeZone)}</p>
				<p>
					{m.issue_updated({
						time: threadTime(issue.updatedAt, locale, timeZone),
					})}
				</p>
			</div>
		</aside>
	);
}
