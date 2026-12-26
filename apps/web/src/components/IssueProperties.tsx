import type { IssueStatus } from "@orqestra/conversations/shared";
import { Link } from "@tanstack/react-router";
import { BotIcon, PlusIcon, XIcon } from "lucide-react";
import { AgentStatusBadge } from "#/components/AgentStatusBadge";
import { Links } from "#/components/Links";
import { MarkdownPreview } from "#/components/MarkdownEditor";
import { Alert, AlertDescription } from "#/components/ui/alert";
import { Badge } from "#/components/ui/badge";
import { Button } from "#/components/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuLabel,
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
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/components/ui/select";
import { Separator } from "#/components/ui/separator";
import { useTimeZone } from "#/hooks/use-time-zone";
import { agentStatus } from "#/lib/agents";
import { deliverableEvidenceState } from "#/lib/comments";
import type { IssueDraft } from "#/lib/issue-editor";
import {
	type IssueDetail,
	issueHash,
	issueStatuses,
	statusLabels,
	type WorkspaceMember,
} from "#/lib/issues";
import { memberName, threadTime } from "#/lib/threads";
import { m } from "#/paraglide/messages";
import { getLocale } from "#/paraglide/runtime";

export type Person = {
	key: string;
	actorKind: "user" | "agent";
	actorId: string;
	name: string;
	sponsor: string | null;
	replies: boolean;
};

/** The Issue's Participants, with each Agent Participant's Sponsor and running marker. */
function people(detail: IssueDetail, members: WorkspaceMember[]): Person[] {
	const sponsorOf = (agentId: string): string | null => {
		const agentMember = members.find(
			(member) => member.actorKind === "agent" && member.actorId === agentId,
		);
		if (!agentMember?.sponsorUserId) return null;
		return memberName(members, "user", agentMember.sponsorUserId);
	};
	return detail.participants.map((participant) => ({
		key: `${participant.actorKind}:${participant.actorId}`,
		actorKind: participant.actorKind,
		actorId: participant.actorId,
		name: memberName(members, participant.actorKind, participant.actorId),
		sponsor:
			participant.actorKind === "agent" ? sponsorOf(participant.actorId) : null,
		replies:
			participant.actorKind === "agent" &&
			detail.executions.some(
				(execution) => execution.agentId === participant.actorId,
			),
	}));
}

/** The Properties rail: compact controls that save on change, People and Links. */
export function IssueProperties({
	detail,
	members,
	canWrite,
	draft,
	onChange,
	statusDisabled,
	fieldError,
	peopleBusy,
	peopleError,
	onAddParticipant,
	onRemoveParticipant,
	idPrefix = "",
}: {
	detail: IssueDetail;
	members: WorkspaceMember[];
	canWrite: boolean;
	draft: IssueDraft;
	onChange: (patch: Partial<IssueDraft>) => void;
	statusDisabled: boolean;
	fieldError: string;
	peopleBusy: boolean;
	peopleError: string;
	onAddParticipant: (member: WorkspaceMember) => void;
	onRemoveParticipant: (person: Person) => void;
	/** Keeps element ids unique when the same rail is also shown in a narrow-screen sheet. */
	idPrefix?: string;
}) {
	const locale = getLocale();
	const timeZone = useTimeZone();
	const issue = detail.issue;
	const persons = people(detail, members);
	const personKeys = new Set(persons.map((person) => person.key));
	const addable = members.filter(
		(member) => !personKeys.has(`${member.actorKind}:${member.actorId}`),
	);
	const agentMembers = members.filter((member) => member.actorKind === "agent");
	const executionRows = detail.executions.map((execution) => {
		const member =
			agentMembers.find((item) => item.actorId === execution.agentId) ?? null;
		const sponsorMember = member?.sponsorUserId
			? (members.find(
					(item) =>
						item.actorKind === "user" && item.actorId === member.sponsorUserId,
				) ?? null)
			: null;
		const name = memberName(members, "agent", execution.agentId);
		return {
			execution,
			name,
			sponsor: sponsorMember
				? memberName(members, sponsorMember.actorKind, sponsorMember.actorId)
				: null,
			stopped: execution.stopped,
			status: agentStatus(execution),
			failure:
				execution.status === "failed" && execution.failure
					? execution.failure === "spending_limit"
						? m.run_failed_spending_limit()
						: m.run_failed()
					: "",
		};
	});
	const createdBy = memberName(members, issue.createdByKind, issue.createdById);
	const pendingQuestions = detail.questions.filter(
		(question) => question.status === "pending",
	);
	const options = [
		...new Set(
			pendingQuestions.flatMap((question) => question.suggestions ?? []),
		),
	];
	return (
		<aside
			aria-labelledby={`${idPrefix}issue-properties-heading`}
			className="flex flex-col gap-4 rounded-xl border bg-muted/20 p-4"
		>
			<h2
				id={`${idPrefix}issue-properties-heading`}
				className="text-sm font-semibold"
			>
				{m.issue_state_title()}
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
							items={issueStatuses.map((status) => ({
								value: status,
								label: statusLabels[status](),
							}))}
							value={draft.status}
							disabled={statusDisabled}
							onValueChange={(value) =>
								value && onChange({ status: value as IssueStatus })
							}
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
									{issueStatuses.map((status) => (
										<SelectItem key={status} value={status}>
											{statusLabels[status]()}
										</SelectItem>
									))}
								</SelectGroup>
							</SelectContent>
						</Select>
					) : (
						<Badge variant="outline">{statusLabels[issue.status]()}</Badge>
					)}
				</Field>
				<Field orientation="horizontal" className="gap-2">
					<FieldLabel className="w-16 shrink-0 flex-none! text-muted-foreground">
						{m.issue_agent()}
					</FieldLabel>
					<div className="flex min-w-0 flex-1 flex-col gap-1.5">
						{executionRows.length === 0 ? (
							<span className="text-sm text-muted-foreground">
								{m.issue_agent_none()}
							</span>
						) : (
							<ul className="flex flex-col gap-1.5">
								{executionRows.map((row) => (
									<li
										key={row.execution.conversationId}
										className="flex flex-wrap items-center gap-1.5"
									>
										<span className="min-w-0 truncate text-sm">{row.name}</span>
										{row.stopped ? (
											<span className="text-xs text-muted-foreground">
												{m.comment_executions_stopped({ name: row.name })}
											</span>
										) : (
											<AgentStatusBadge
												status={row.status}
												title={m.issue_agent_status_title()}
											/>
										)}
										{row.sponsor && (
											<span className="text-xs text-muted-foreground">
												{m.issue_agent_sponsor({ name: row.sponsor })}
											</span>
										)}
										{row.failure && (
											<span className="text-xs text-destructive">
												{row.failure}
											</span>
										)}
									</li>
								))}
							</ul>
						)}
					</div>
				</Field>
			</FieldGroup>
			{fieldError && (
				<Alert variant="destructive">
					<AlertDescription>{fieldError}</AlertDescription>
				</Alert>
			)}
			<Separator />
			<section
				aria-labelledby={`${idPrefix}issue-state-decided`}
				className="flex flex-col gap-2"
			>
				<h3
					id={`${idPrefix}issue-state-decided`}
					className="text-sm font-medium"
				>
					{m.issue_state_decided()}
				</h3>
				{issue.body.trim() ? (
					<div className="max-h-72 overflow-y-auto rounded-md border bg-background/60 p-2 text-sm">
						<MarkdownPreview value={issue.body} />
					</div>
				) : (
					<p className="text-xs text-muted-foreground">
						{m.issue_state_decided_empty()}
					</p>
				)}
			</section>
			<Separator />
			<section
				aria-labelledby={`${idPrefix}issue-state-questions`}
				className="flex flex-col gap-2"
			>
				<h3
					id={`${idPrefix}issue-state-questions`}
					className="text-sm font-medium"
				>
					{m.issue_state_questions()}
				</h3>
				{pendingQuestions.length ? (
					<ul className="flex flex-col gap-2">
						{pendingQuestions.map((question) => (
							<li key={question.id} className="flex flex-col gap-1 text-sm">
								<a
									href={`#${issueHash(
										"question",
										question.publicMessageId ?? question.id,
									)}`}
									className="line-clamp-2 rounded-md border bg-background/60 p-2 hover:bg-accent"
								>
									{question.question}
								</a>
								<span className="text-xs text-muted-foreground">
									{m.issue_state_question_asked_by({
										name: memberName(members, "agent", question.agentId),
									})}
								</span>
							</li>
						))}
					</ul>
				) : (
					<p className="text-xs text-muted-foreground">
						{m.issue_state_questions_empty()}
					</p>
				)}
			</section>
			<Separator />
			<section
				aria-labelledby={`${idPrefix}issue-state-options`}
				className="flex flex-col gap-2"
			>
				<h3
					id={`${idPrefix}issue-state-options`}
					className="text-sm font-medium"
				>
					{m.issue_state_options()}
				</h3>
				{options.length ? (
					<ul className="flex flex-wrap gap-1.5">
						{options.map((option) => (
							<Badge key={option} variant="outline">
								{option}
							</Badge>
						))}
					</ul>
				) : (
					<p className="text-xs text-muted-foreground">
						{m.issue_state_options_empty()}
					</p>
				)}
				<p className="text-xs text-muted-foreground">
					{m.issue_state_options_hint()}
				</p>
			</section>
			<Separator />
			<section
				aria-labelledby={`${idPrefix}issue-state-results`}
				className="flex flex-col gap-2"
			>
				<h3
					id={`${idPrefix}issue-state-results`}
					className="text-sm font-medium"
				>
					{m.issue_state_results()}
				</h3>
				{detail.deliverables.length ? (
					<ul className="flex flex-col gap-2">
						{detail.deliverables.map((deliverable) => {
							const evidence = deliverableEvidenceState(
								deliverable,
								detail.issue.bodyVersion,
							);
							return (
								<li key={deliverable.id}>
									<a
										href={`#${issueHash(
											"delivery",
											deliverable.publicMessageId ?? deliverable.id,
										)}`}
										className="flex flex-col gap-1 rounded-md border bg-background/60 p-2 text-sm hover:bg-accent"
									>
										<span className="flex flex-wrap items-center gap-1">
											<span className="font-medium">
												{memberName(members, "agent", deliverable.agentId)}
											</span>
											<Badge variant="outline">
												{evidence.basis === "unknown"
													? m.deliverable_basis_unknown()
													: evidence.basis === "older"
														? m.deliverable_basis_older({
																version: deliverable.basisBodyVersion ?? 0,
																current: detail.issue.bodyVersion,
															})
														: m.deliverable_basis_current({
																version:
																	deliverable.basisBodyVersion ??
																	detail.issue.bodyVersion,
															})}
											</Badge>
										</span>
										<span className="text-xs text-muted-foreground">
											{threadTime(deliverable.createdAt, locale, timeZone)}
										</span>
									</a>
								</li>
							);
						})}
					</ul>
				) : (
					<p className="text-xs text-muted-foreground">
						{m.issue_state_results_empty()}
					</p>
				)}
			</section>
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
												{memberName(members, member.actorKind, member.actorId)}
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
			<Links
				workspaceId={issue.workspaceId}
				issueId={issue.id}
				links={detail.links}
				canWrite={canWrite}
			/>
			<section
				aria-labelledby={`${idPrefix}issue-state-materials`}
				className="flex flex-col gap-2"
			>
				<h3
					id={`${idPrefix}issue-state-materials`}
					className="text-sm font-medium"
				>
					{m.issue_state_materials()}
				</h3>
				<div className="flex flex-wrap gap-2">
					<Button
						variant="outline"
						size="sm"
						nativeButton={false}
						render={
							<Link
								to="/workspaces/$workspaceId"
								params={{ workspaceId: issue.workspaceId }}
								search={{ tab: "context", context: "brief" }}
							/>
						}
					>
						{m.issue_state_workspace_brief()}
					</Button>
					<Button
						variant="outline"
						size="sm"
						nativeButton={false}
						render={
							<Link
								to="/workspaces/$workspaceId"
								params={{ workspaceId: issue.workspaceId }}
								search={{ tab: "context", context: "files" }}
							/>
						}
					>
						{m.workspace_tab_context_files()}
					</Button>
					<Button
						variant="outline"
						size="sm"
						nativeButton={false}
						render={
							<Link
								to="/workspaces/$workspaceId"
								params={{ workspaceId: issue.workspaceId }}
								search={{ tab: "workspace" }}
							/>
						}
					>
						{m.issue_state_workspace_files()}
					</Button>
				</div>
				{detail.links.length === 0 && (
					<p className="text-xs text-muted-foreground">
						{m.issue_state_materials_empty()}
					</p>
				)}
			</section>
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
