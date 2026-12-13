import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import {
	ArrowLeftIcon,
	BotIcon,
	FileIcon,
	Trash2Icon,
	XIcon,
} from "lucide-react";
import { useEffect, useState } from "react";
import { TypeMark } from "#/components/IssueCard";
import { IssueFieldInputs } from "#/components/IssueForm";
import { Links } from "#/components/Links";
import { Badge } from "#/components/ui/badge";
import { Button } from "#/components/ui/button";
import { Field, FieldLabel } from "#/components/ui/field";
import { Input } from "#/components/ui/input";
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/components/ui/select";
import { Switch } from "#/components/ui/switch";
import { Textarea } from "#/components/ui/textarea";
import { api, ok } from "#/lib/api";
import {
	dueDateParam,
	dueDateValue,
	emptyFieldValue,
	fieldMissing,
	type IssueAttachment,
	type IssueDetail,
	type IssuePriority,
	type IssueType,
	issueErrorText,
	issueFieldParamsForUpdate,
	memberLabel,
	type ProjectMember,
	type ProjectStatus,
	priorityLabels,
	type ThreadItem,
	type TypeFields,
	typeLabel,
	valuesByKey,
} from "#/lib/issues";
import { memberName, threadTime } from "#/lib/threads";
import { m } from "#/paraglide/messages";
import { getLocale } from "#/paraglide/runtime";

type ProjectSummary = {
	id: string;
	name: string;
	state: "active" | "archived" | "deleting";
	myRole: "owner" | "editor" | "viewer";
};

const eventLabels: Record<string, () => string> = {
	issue_created: m.activity_issue_created,
	issue_deleted: m.activity_issue_deleted,
	status_changed: m.activity_status_changed,
	issue_participant_added: m.activity_issue_participant_added,
	issue_participant_removed: m.activity_issue_participant_removed,
	thread_linked: m.activity_thread_linked,
};

/** An Issue's page: its fields, Participants, Assign to Agent, Threads, Links, Attachments and Activity. */
export function IssueDetailView({
	project,
	detail,
	statuses,
	types,
	typeFields,
	members,
	threads,
	attachments,
	currentUserId,
	canWrite,
}: {
	project: ProjectSummary;
	detail: IssueDetail;
	statuses: ProjectStatus[];
	types: IssueType[];
	typeFields: TypeFields;
	members: ProjectMember[];
	threads: ThreadItem[];
	attachments: IssueAttachment[];
	currentUserId: string;
	canWrite: boolean;
}) {
	const router = useRouter();
	const navigate = useNavigate();
	const locale = getLocale();
	const issue = detail.issue;
	const [typeId, setTypeId] = useState(issue.typeId);
	const [title, setTitle] = useState(issue.title);
	const [body, setBody] = useState(issue.body);
	const [statusId, setStatusId] = useState(issue.statusId);
	const [priority, setPriority] = useState<IssuePriority>(issue.priority);
	const [due, setDue] = useState(dueDateValue(issue.dueAt));
	const [values, setValues] = useState<Record<string, unknown>>(
		valuesByKey(detail.fields),
	);
	const [participantKey, setParticipantKey] = useState("");
	const [agentId, setAgentId] = useState("");
	const [wake, setWake] = useState(false);
	const [linkThreadId, setLinkThreadId] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const [saved, setSaved] = useState(false);

	// a Type change shows its own Fields; stored values for its keys carry over
	const fields = typeFields[typeId] ?? [];
	// biome-ignore lint/correctness/useExhaustiveDependencies: resetting the form follows the saved Issue only
	useEffect(() => {
		setTypeId(issue.typeId);
		setTitle(issue.title);
		setBody(issue.body);
		setStatusId(issue.statusId);
		setPriority(issue.priority);
		setDue(dueDateValue(issue.dueAt));
		setValues(valuesByKey(detail.fields));
	}, [issue.id, issue.updatedAt]);

	const canDelete =
		canWrite &&
		(project.myRole === "owner" ||
			(issue.createdByKind === "user" && issue.createdById === currentUserId));
	const creatorsName = memberName(
		members,
		issue.createdByKind,
		issue.createdById,
	);

	async function act(action: () => Promise<unknown>) {
		setBusy(true);
		setError("");
		try {
			await action();
			await router.invalidate();
		} catch (e) {
			setError(issueErrorText(e));
		} finally {
			setBusy(false);
		}
	}

	async function save(event: React.FormEvent) {
		event.preventDefault();
		if (busy) return;
		if (!title.trim()) {
			setError(m.issue_title_required());
			return;
		}
		const missing = fields.some(
			(field) => field.required && fieldMissing(field.type, values[field.key]),
		);
		if (missing) {
			setError(
				typeId === issue.typeId
					? m.field_error_required()
					: m.issue_change_type_required(),
			);
			return;
		}
		setSaved(false);
		setBusy(true);
		setError("");
		try {
			await ok(
				api()
					.api.projects({ id: project.id })
					.issues({ issueId: issue.id })
					.patch({
						typeId,
						title: title.trim(),
						body,
						statusId,
						priority,
						dueAt: due ? dueDateParam(due) : null,
						fields: issueFieldParamsForUpdate(fields, values),
					}),
			);
			setSaved(true);
			await router.invalidate();
		} catch (e) {
			setError(issueErrorText(e));
		} finally {
			setBusy(false);
		}
	}

	const addable = members.filter(
		(member) =>
			!detail.participants.some(
				(participant) =>
					participant.actorKind === member.actorKind &&
					participant.actorId === member.actorId,
			),
	);
	const agentMembers = members.filter((member) => member.actorKind === "agent");
	const linkable = threads.filter(
		(thread) => !thread.issueId && thread.visibility === "project",
	);

	async function assign() {
		if (!agentId) return;
		setBusy(true);
		setError("");
		try {
			const result = await ok(
				api()
					.api.projects({ id: project.id })
					.issues({ issueId: issue.id })
					.assign.post({ agentId, wake }),
			);
			await router.invalidate();
			await navigate({
				to: "/projects/$projectId/threads/$threadId",
				params: { projectId: project.id, threadId: result.threadId },
			});
		} catch (e) {
			setError(issueErrorText(e));
		} finally {
			setBusy(false);
		}
	}

	async function destroy() {
		if (!window.confirm(m.issue_delete_confirm())) return;
		setBusy(true);
		setError("");
		try {
			await ok(
				api()
					.api.projects({ id: project.id })
					.issues({ issueId: issue.id })
					.delete(),
			);
			await router.invalidate();
			await navigate({
				to: "/projects/$projectId",
				params: { projectId: project.id },
			});
		} catch (e) {
			setError(issueErrorText(e));
			setBusy(false);
		}
	}

	return (
		<div className="mx-auto flex min-h-0 w-full max-w-5xl flex-1 flex-col gap-6 overflow-y-auto px-4 py-6">
			<div className="flex flex-wrap items-center gap-2">
				<Button
					variant="ghost"
					size="sm"
					nativeButton={false}
					render={
						<Link
							to="/projects/$projectId"
							params={{ projectId: project.id }}
						/>
					}
				>
					<ArrowLeftIcon data-icon="inline-start" />
					{m.issue_back()}
				</Button>
				<TypeMark type={detail.type} />
				<h1 className="min-w-0 flex-1 truncate text-2xl font-semibold">
					{issue.title}
				</h1>
				<Badge variant="outline">{detail.status.name}</Badge>
				{canDelete && (
					<Button
						variant="ghost"
						size="sm"
						disabled={busy}
						onClick={() => void destroy()}
					>
						<Trash2Icon data-icon="inline-start" />
						{m.issue_delete()}
					</Button>
				)}
			</div>

			{!canWrite && (
				<p className="rounded-lg border border-dashed px-4 py-3 text-sm text-muted-foreground">
					{project.state !== "active"
						? m.project_archived_read_only()
						: m.issue_read_only()}
				</p>
			)}

			<form onSubmit={save} className="flex flex-col gap-4">
				<div className="grid gap-3 sm:grid-cols-2">
					<Field>
						<FieldLabel htmlFor="issue-title">{m.issue_title()}</FieldLabel>
						<Input
							id="issue-title"
							value={title}
							maxLength={200}
							disabled={!canWrite}
							onChange={(event) => setTitle(event.currentTarget.value)}
						/>
					</Field>
					<Field>
						<FieldLabel>{m.issue_type()}</FieldLabel>
						<Select
							items={types.map((type) => ({
								value: type.id,
								label: typeLabel(type),
							}))}
							value={typeId}
							onValueChange={(value) => {
								if (!value || value === typeId) return;
								setTypeId(value);
								const next = typeFields[value] ?? [];
								setValues((current) =>
									Object.fromEntries(
										next.map((field) => [
											field.key,
											field.key in current
												? current[field.key]
												: emptyFieldValue(field.type),
										]),
									),
								);
							}}
						>
							<SelectTrigger disabled={!canWrite} aria-label={m.issue_type()}>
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
					</Field>
					<Field>
						<FieldLabel>{m.issue_status()}</FieldLabel>
						<Select
							items={statuses.map((status) => ({
								value: status.id,
								label: status.name,
							}))}
							value={statusId}
							onValueChange={(value) => value && setStatusId(value)}
						>
							<SelectTrigger disabled={!canWrite} aria-label={m.issue_status()}>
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
					</Field>
					<div className="flex flex-wrap gap-3">
						<Field className="min-w-32">
							<FieldLabel>{m.issue_priority()}</FieldLabel>
							<Select
								items={(Object.keys(priorityLabels) as IssuePriority[]).map(
									(value) => ({ value, label: priorityLabels[value]() }),
								)}
								value={priority}
								onValueChange={(value) =>
									value && setPriority(value as IssuePriority)
								}
							>
								<SelectTrigger
									disabled={!canWrite}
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
						</Field>
						<Field className="min-w-44">
							<FieldLabel htmlFor="issue-due">{m.issue_due()}</FieldLabel>
							<Input
								id="issue-due"
								type="date"
								value={due}
								disabled={!canWrite}
								onChange={(event) => setDue(event.currentTarget.value)}
							/>
						</Field>
					</div>
				</div>

				<Field>
					<FieldLabel htmlFor="issue-body">{m.issue_body()}</FieldLabel>
					<Textarea
						id="issue-body"
						value={body}
						rows={6}
						disabled={!canWrite}
						placeholder={m.issue_body_placeholder()}
						onChange={(event) => setBody(event.currentTarget.value)}
					/>
				</Field>

				<div className="flex flex-col gap-2 rounded-lg border p-3">
					<h2 className="text-sm font-medium">{m.issue_custom_fields()}</h2>
					<IssueFieldInputs
						fields={fields}
						values={values}
						members={members}
						disabled={!canWrite}
						onChange={(key, value) =>
							setValues((current) => ({ ...current, [key]: value }))
						}
					/>
				</div>

				<div className="flex flex-wrap items-center gap-3">
					<span className="text-sm text-muted-foreground">
						{m.issue_created_by({ name: creatorsName })}
					</span>
					{canWrite && (
						<Button type="submit" disabled={busy}>
							{m.issue_save()}
						</Button>
					)}
					{saved && (
						<p className="text-sm text-muted-foreground">{m.issue_saved()}</p>
					)}
					{error && <p className="text-sm text-destructive">{error}</p>}
				</div>
			</form>

			<section className="flex flex-col gap-3">
				<h2 className="text-sm font-medium text-muted-foreground">
					{m.issue_participants()}
				</h2>
				<div className="flex flex-wrap items-center gap-2">
					{detail.participants.length === 0 && (
						<p className="text-sm text-muted-foreground">
							{m.issue_participants_none()}
						</p>
					)}
					{detail.participants.map((participant) => {
						const name = memberName(
							members,
							participant.actorKind,
							participant.actorId,
						);
						return (
							<Badge
								key={`${participant.actorKind}:${participant.actorId}`}
								variant="outline"
							>
								{participant.actorKind === "agent" && <BotIcon />}
								{name}
								{canWrite && (
									<button
										type="button"
										aria-label={m.issue_participants_remove({ name })}
										disabled={busy}
										onClick={() =>
											void act(() =>
												ok(
													api()
														.api.projects({ id: project.id })
														.issues({ issueId: issue.id })
														.participants({
															actorKind: participant.actorKind,
														})({ actorId: participant.actorId })
														.delete(),
												),
											)
										}
									>
										<XIcon className="size-3" />
									</button>
								)}
							</Badge>
						);
					})}
				</div>
				{canWrite && addable.length > 0 && (
					<div className="flex items-end gap-2">
						<Field className="min-w-44 flex-1">
							<FieldLabel>{m.issue_participants_add()}</FieldLabel>
							<Select
								items={addable.map((member) => ({
									value: `${member.actorKind}:${member.actorId}`,
									label: memberLabel(member),
								}))}
								value={participantKey || null}
								onValueChange={(value) => setParticipantKey(value ?? "")}
							>
								<SelectTrigger aria-label={m.issue_participants_add()}>
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									<SelectGroup>
										{addable.map((member) => (
											<SelectItem
												key={`${member.actorKind}:${member.actorId}`}
												value={`${member.actorKind}:${member.actorId}`}
											>
												{memberLabel(member)}
											</SelectItem>
										))}
									</SelectGroup>
								</SelectContent>
							</Select>
						</Field>
						<Button
							type="button"
							variant="outline"
							disabled={!participantKey || busy}
							onClick={() => {
								const [actorKind, ...id] = participantKey.split(":");
								const actorId = id.join(":");
								setParticipantKey("");
								void act(() =>
									ok(
										api()
											.api.projects({ id: project.id })
											.issues({ issueId: issue.id })
											.participants.post({
												actorKind: actorKind as "user" | "agent",
												actorId,
											}),
									),
								);
							}}
						>
							{m.thread_participants_add_button()}
						</Button>
					</div>
				)}
			</section>

			{canWrite && agentMembers.length > 0 && (
				<section className="flex flex-col gap-2 rounded-lg border p-3">
					<h2 className="text-sm font-medium">{m.issue_assign()}</h2>
					<div className="flex flex-wrap items-end gap-3">
						<Field className="min-w-44">
							<FieldLabel>{m.issue_assign_agent()}</FieldLabel>
							<Select
								items={agentMembers.map((member) => ({
									value: member.actorId,
									label: memberLabel(member),
								}))}
								value={agentId || null}
								onValueChange={(value) => setAgentId(value ?? "")}
							>
								<SelectTrigger aria-label={m.issue_assign_agent()}>
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									<SelectGroup>
										{agentMembers.map((member) => (
											<SelectItem key={member.actorId} value={member.actorId}>
												{memberLabel(member)}
											</SelectItem>
										))}
									</SelectGroup>
								</SelectContent>
							</Select>
						</Field>
						<span className="flex items-center gap-2 pb-2 text-sm">
							<Switch
								aria-label={m.issue_assign_wake()}
								checked={wake}
								onCheckedChange={setWake}
							/>
							{m.issue_assign_wake()}
						</span>
						<Button
							type="button"
							variant="outline"
							disabled={!agentId || busy}
							onClick={() => void assign()}
						>
							{m.issue_assign_button()}
						</Button>
					</div>
				</section>
			)}

			<section className="flex flex-col gap-3">
				<h2 className="text-sm font-medium text-muted-foreground">
					{m.issue_threads()}
				</h2>
				{detail.threads.length === 0 ? (
					<p className="text-sm text-muted-foreground">
						{m.issue_threads_none()}
					</p>
				) : (
					<ul className="flex flex-col divide-y rounded-xl border">
						{detail.threads.map((thread) => (
							<li
								key={thread.id}
								className="flex flex-wrap items-center gap-2 px-4 py-3"
							>
								<Link
									to="/projects/$projectId/threads/$threadId"
									params={{ projectId: project.id, threadId: thread.id }}
									className="min-w-0 flex-1 truncate font-medium hover:underline"
								>
									{thread.title ?? m.thread_untitled()}
								</Link>
								<Badge variant="outline">
									{thread.visibility === "private"
										? m.visibility_private()
										: m.visibility_project()}
								</Badge>
								<Badge variant="secondary">{thread.status}</Badge>
								{canWrite && (
									<Button
										type="button"
										variant="ghost"
										size="sm"
										disabled={busy}
										onClick={() =>
											void act(() =>
												ok(
													api()
														.api.projects({ id: project.id })
														.threads({ threadId: thread.id })
														.unlink.post(),
												),
											)
										}
									>
										{m.issue_threads_unlink()}
									</Button>
								)}
							</li>
						))}
					</ul>
				)}
				{canWrite && linkable.length > 0 && (
					<div className="flex items-end gap-2">
						<Field className="min-w-52 flex-1">
							<FieldLabel>{m.issue_threads_link()}</FieldLabel>
							<Select
								items={linkable.map((thread) => ({
									value: thread.id,
									label: thread.title ?? m.thread_untitled(),
								}))}
								value={linkThreadId || null}
								onValueChange={(value) => setLinkThreadId(value ?? "")}
							>
								<SelectTrigger aria-label={m.issue_threads_link()}>
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									<SelectGroup>
										{linkable.map((thread) => (
											<SelectItem key={thread.id} value={thread.id}>
												{thread.title ?? m.thread_untitled()}
											</SelectItem>
										))}
									</SelectGroup>
								</SelectContent>
							</Select>
						</Field>
						<Button
							type="button"
							variant="outline"
							disabled={!linkThreadId || busy}
							onClick={() => {
								const threadId = linkThreadId;
								setLinkThreadId("");
								void act(() =>
									ok(
										api()
											.api.projects({ id: project.id })
											.threads({ threadId })
											.link.post({ issueId: issue.id }),
									),
								);
							}}
						>
							{m.issue_threads_link()}
						</Button>
					</div>
				)}
			</section>

			<Links
				projectId={project.id}
				issueId={issue.id}
				links={detail.links}
				canWrite={canWrite}
			/>

			<section className="flex flex-col gap-3">
				<h2 className="text-sm font-medium text-muted-foreground">
					{m.issue_attachments()}
				</h2>
				{attachments.length === 0 ? (
					<p className="text-sm text-muted-foreground">
						{m.issue_attachments_none()}
					</p>
				) : (
					<ul className="flex flex-col gap-2">
						{attachments.map((attachment) => (
							<li key={`${attachment.threadId}:${attachment.path}`}>
								<a
									href={`/api/conversations/${attachment.threadId}/files?${new URLSearchParams(
										{ name: attachment.name },
									)}`}
									className="flex items-center gap-2 text-sm text-primary hover:underline"
								>
									<FileIcon className="size-4" />
									{attachment.name}
								</a>
							</li>
						))}
					</ul>
				)}
			</section>

			<section className="flex flex-col gap-3">
				<h2 className="text-sm font-medium text-muted-foreground">
					{m.issue_activity()}
				</h2>
				{detail.activity.length === 0 ? (
					<p className="text-sm text-muted-foreground">
						{m.issue_activity_none()}
					</p>
				) : (
					<ul className="flex flex-col divide-y rounded-xl border">
						{detail.activity.map((event) => (
							<li
								key={event.id}
								className="flex flex-wrap items-center gap-2 px-4 py-3 text-sm"
							>
								<span className="font-medium">
									{event.actorKind === "system"
										? m.activity_system()
										: memberName(members, event.actorKind, event.actorId)}
								</span>
								{(eventLabels[event.kind] ?? (() => event.kind))()}
								<span className="ml-auto text-xs text-muted-foreground">
									{threadTime(event.createdAt, locale)}
								</span>
							</li>
						))}
					</ul>
				)}
			</section>
		</div>
	);
}
