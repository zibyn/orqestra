import type { IssueStatus } from "@orqestra/conversations/shared";
import { useRouter } from "@tanstack/react-router";
import { BotIcon, PlusIcon, XIcon } from "lucide-react";
import { useRef, useState } from "react";
import { AgentStatusBadge } from "#/components/AgentStatusBadge";
import { Links } from "#/components/Links";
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
import { Spinner } from "#/components/ui/spinner";
import { useTimeZone } from "#/hooks/use-time-zone";
import { agentStatus } from "#/lib/agents";
import { api, ok } from "#/lib/api";
import type { IssueDraft } from "#/lib/issue-editor";
import {
	type IssueDetail,
	issueErrorText,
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
	fieldError,
	peopleBusy,
	peopleError,
	onAddParticipant,
	onRemoveParticipant,
	onHandOff,
}: {
	detail: IssueDetail;
	members: WorkspaceMember[];
	canWrite: boolean;
	draft: IssueDraft;
	onChange: (patch: Partial<IssueDraft>) => void;
	fieldError: string;
	peopleBusy: boolean;
	peopleError: string;
	onAddParticipant: (member: WorkspaceMember) => void;
	onRemoveParticipant: (person: Person) => void;
	onHandOff: () => void;
}) {
	const router = useRouter();
	const locale = getLocale();
	const timeZone = useTimeZone();
	const issue = detail.issue;
	const [inviting, setInviting] = useState<string | null>(null);
	const [inviteMessage, setInviteMessage] = useState("");
	const [inviteError, setInviteError] = useState("");
	const inviteSubmission = useRef<{ agentId: string; id: string } | null>(null);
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
	async function inviteAgent(member: WorkspaceMember) {
		if (inviting !== null) return;
		const submissionId =
			inviteSubmission.current?.agentId === member.actorId
				? inviteSubmission.current.id
				: crypto.randomUUID();
		inviteSubmission.current = { agentId: member.actorId, id: submissionId };
		setInviting(member.actorId);
		setInviteMessage("");
		setInviteError("");
		try {
			const receipt = await ok(
				api()
					.api.workspaces({ id: issue.workspaceId })
					.issues({ issueId: issue.id })
					.invitations.post({ submissionId, agentId: member.actorId }),
			);
			inviteSubmission.current = null;
			const name = memberName(members, "agent", member.actorId);
			setInviteMessage(
				receipt.started
					? m.issue_invite_started({ name })
					: m.issue_invite_existing({ name }),
			);
			await router.invalidate();
		} catch (e) {
			setInviteError(issueErrorText(e));
		} finally {
			setInviting(null);
		}
	}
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
							items={issueStatuses.map((status) => ({
								value: status,
								label: statusLabels[status](),
							}))}
							value={draft.status}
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
						{canWrite &&
							detail.issue.status === "open" &&
							agentMembers.length > 0 && (
								<Button
									type="button"
									variant="outline"
									size="sm"
									className="w-fit"
									onClick={onHandOff}
								>
									<BotIcon data-icon="inline-start" />
									{m.handoff_action()}
								</Button>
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
				{canWrite &&
					detail.issue.status === "open" &&
					agentMembers.length > 0 && (
						<div className="flex flex-col gap-1.5">
							<DropdownMenu>
								<DropdownMenuTrigger
									render={
										<Button
											type="button"
											variant="outline"
											size="sm"
											className="w-fit"
											disabled={inviting !== null}
										/>
									}
								>
									{inviting !== null ? (
										<Spinner data-icon="inline-start" />
									) : (
										<BotIcon data-icon="inline-start" />
									)}
									{m.issue_invite_action()}
								</DropdownMenuTrigger>
								<DropdownMenuContent align="start">
									<DropdownMenuGroup>
										<DropdownMenuLabel>
											{m.issue_invite_action()}
										</DropdownMenuLabel>
										{agentMembers.map((member) => (
											<DropdownMenuItem
												key={member.actorId}
												disabled={inviting !== null}
												onClick={() => void inviteAgent(member)}
											>
												<BotIcon />
												{memberName(members, "agent", member.actorId)}
												{member.sponsorUserId && (
													<span className="text-xs text-muted-foreground">
														{" "}
														·{" "}
														{memberName(members, "user", member.sponsorUserId)}
													</span>
												)}
											</DropdownMenuItem>
										))}
									</DropdownMenuGroup>
								</DropdownMenuContent>
							</DropdownMenu>
							{inviteMessage && (
								<p
									role="status"
									aria-live="polite"
									className="text-xs text-muted-foreground"
								>
									{inviteMessage}
								</p>
							)}
							{inviteError && (
								<Alert variant="destructive">
									<AlertDescription>{inviteError}</AlertDescription>
								</Alert>
							)}
						</div>
					)}
			</FieldSet>
			<Links
				workspaceId={issue.workspaceId}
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
