import { useForm, useSelector } from "@tanstack/react-form";
import { useQuery } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { BotIcon, PlusIcon, UsersIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import { MarkdownEditor } from "#/components/MarkdownEditor";
import { Alert, AlertDescription } from "#/components/ui/alert";
import { Avatar, AvatarFallback } from "#/components/ui/avatar";
import { Button } from "#/components/ui/button";
import { Checkbox } from "#/components/ui/checkbox";
import {
	Dialog,
	DialogClose,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "#/components/ui/dialog";
import {
	DropdownMenu,
	DropdownMenuCheckboxItem,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuTrigger,
} from "#/components/ui/dropdown-menu";
import {
	Field,
	FieldError,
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
import { Textarea } from "#/components/ui/textarea";
import { api, ok } from "#/lib/api";
import type { FormError } from "#/lib/form-errors";
import { formErrorMessage } from "#/lib/form-errors";
import {
	buildHandoff,
	type HandoffSnippet,
	handoffErrorText,
	handoffPrivateVisibility,
	handoffVisibility,
	toggleAgent,
} from "#/lib/handoff";
import type { IssueStatus } from "@orqestra/conversations/shared";
import {
	issueErrorText,
	issueStatuses,
	memberLabel,
	statusLabels,
	type WorkspaceMember,
} from "#/lib/issues";
import { memberName } from "#/lib/threads";
import { m } from "#/paraglide/messages";

const memberKey = (member: WorkspaceMember) =>
	`${member.actorKind}:${member.actorId}`;

function memberInitial(member: WorkspaceMember) {
	return memberLabel(member).trim().charAt(0).toUpperCase() || "?";
}

const pillTriggerClass =
	"h-7 gap-1 rounded-full border-input px-2.5 py-0 text-xs shadow-none data-[size=sm]:h-7";
const pillLabelClass = "text-muted-foreground";

/** The form rules: a trimmed title and a fixed Status. */
const issueSchema = z.object({
	title: z
		.string()
		.trim()
		.min(1, m.issue_title_required())
		.max(200, m.issue_error_too_long()),
	body: z.string(),
	status: z.enum(["open", "closed"]),
	participantKeys: z.array(z.string()),
});

/** The compact Create issue composer: borderless title, Markdown description, property pills and footer. */
export function IssueForm({
	workspaceId,
	members,
	currentUserId,
	onCreated,
}: {
	workspaceId: string;
	members: WorkspaceMember[];
	currentUserId: string;
	onCreated: (issueId: string) => void;
}) {
	const [recipientIds, setRecipientIds] = useState<string[]>([]);
	const [instruction, setInstruction] = useState("");
	const [handoffError, setHandoffError] = useState("");
	const [handoffBusy, setHandoffBusy] = useState(false);
	const submissionRef = useRef<string>(crypto.randomUUID());
	const resetSubmission = () => {
		submissionRef.current = crypto.randomUUID();
		setHandoffError("");
	};
	const form = useForm({
		defaultValues: {
			title: "",
			body: "",
			status: "open" as IssueStatus,
			participantKeys: [] as string[],
		},
		validators: { onSubmit: issueSchema },
		onSubmit: async ({ value, formApi }) => {
			try {
				const created = await ok(
					api()
						.api.workspaces({ id: workspaceId })
						.issues.post({
							title: value.title.trim(),
							body: value.body || undefined,
							status: value.status,
							participantIds: value.participantKeys.map((key) => {
								const [actorKind, ...id] = key.split(":");
								return {
									actorKind: actorKind as "user" | "agent",
									actorId: id.join(":"),
								};
							}),
						}),
				);
				onCreated(created.issue.id);
			} catch (e) {
				const message = issueErrorText(e);
				const fieldErrors: Record<string, FormError> = {};
				const errors = (
					e as { value?: { errors?: Record<string, unknown> } } | null
				)?.value?.errors;
				for (const key of Object.keys(errors ?? {})) {
					if (key === "title") fieldErrors.title = { message };
					else if (key === "status") fieldErrors.status = { message };
				}
				formApi.setErrorMap({
					onSubmit: { form: { message }, fields: fieldErrors },
				});
			}
		},
		onSubmitInvalid: ({ formApi }) => {
			if (!formApi.state.values.title.trim())
				document.getElementById("new-issue-title")?.focus();
		},
	});
	const isSubmitting = useSelector(form.store, (state) => state.isSubmitting);
	const formError = useSelector(form.store, (state) =>
		formErrorMessage(state.errorMap.onSubmit),
	);
	const others = members.filter(
		(member) =>
			!(member.actorKind === "user" && member.actorId === currentUserId),
	);
	const agentMembers = members.filter((member) => member.actorKind === "agent");

	function submitOnModifierEnter(event: React.KeyboardEvent<HTMLFormElement>) {
		if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
			event.preventDefault();
			event.currentTarget.requestSubmit();
		}
	}

	async function handOff() {
		if (handoffBusy) return;
		const values = form.state.values;
		const built = buildHandoff({
			issueTitle: values.title,
			issueBody: values.body,
			issueStatus: values.status,
			participantIds: values.participantKeys.map((key) => {
				const [actorKind, ...id] = key.split(":");
				return {
					actorKind: actorKind as "user" | "agent",
					actorId: id.join(":"),
				};
			}),
			instruction,
			agentIds: recipientIds,
		});
		if (!built.ok) {
			setHandoffError(
				built.field === "targets"
					? m.handoff_need_recipients()
					: built.field === "instruction"
						? m.handoff_need_instruction()
						: m.handoff_need_title(),
			);
			return;
		}
		setHandoffBusy(true);
		setHandoffError("");
		try {
			const created = await ok(
				api()
					.api.workspaces({ id: workspaceId })
					.handoffs.post({
						...built.body,
						submissionId: submissionRef.current,
					}),
			);
			submissionRef.current = crypto.randomUUID();
			onCreated(created.issueId);
		} catch (e) {
			setHandoffError(handoffErrorText(e));
		} finally {
			setHandoffBusy(false);
		}
	}

	return (
		<form
			onSubmit={(event) => {
				event.preventDefault();
				if (!form.state.isSubmitting) void form.handleSubmit();
			}}
			onKeyDown={submitOnModifierEnter}
			className="flex flex-col"
		>
			<FieldGroup className="gap-3">
				<form.Field name="title">
					{(formField) => {
						const isInvalid =
							formField.state.meta.isTouched && !formField.state.meta.isValid;
						return (
							<Field data-invalid={isInvalid} className="gap-1">
								<FieldLabel htmlFor="new-issue-title" className="sr-only">
									{m.issue_title()}
								</FieldLabel>
								<Input
									id="new-issue-title"
									name={formField.name}
									value={formField.state.value}
									maxLength={200}
									placeholder={m.issue_title()}
									aria-invalid={isInvalid}
									className="h-auto rounded-none border-0 bg-transparent px-0 py-0 text-xl font-semibold tracking-tight shadow-none focus-visible:border-transparent focus-visible:ring-0 aria-invalid:border-transparent aria-invalid:ring-0 md:text-xl"
									onBlur={formField.handleBlur}
									onChange={(event) => {
										resetSubmission();
										formField.handleChange(event.currentTarget.value);
									}}
								/>
								<FieldError errors={formField.state.meta.errors} />
							</Field>
						);
					}}
				</form.Field>

				<form.Field name="body">
					{(formField) => (
						<Field className="gap-1">
							<FieldLabel htmlFor="new-issue-body" className="sr-only">
								{m.issue_body()}
							</FieldLabel>
							<MarkdownEditor
								id="new-issue-body"
								value={formField.state.value}
								placeholder={m.issue_body_placeholder()}
								ariaLabel={m.issue_body()}
								rows={4}
								onChange={(value) => {
									resetSubmission();
									formField.handleChange(value);
								}}
							/>
						</Field>
					)}
				</form.Field>

				<FieldSet className="m-0 flex flex-row flex-wrap items-center gap-1.5 border-0 p-0">
					<FieldLegend variant="label" className="sr-only">
						{m.issue_properties()}
					</FieldLegend>
					<form.Field name="status">
						{(formField) => {
							const isInvalid =
								formField.state.meta.isTouched && !formField.state.meta.isValid;
							return (
								<Select
									items={issueStatuses.map((status) => ({
										value: status,
										label: statusLabels[status](),
									}))}
									value={formField.state.value}
									onValueChange={(value) => {
										if (value) {
											resetSubmission();
											formField.handleChange(value as IssueStatus);
										}
									}}
								>
									<SelectTrigger
										aria-label={m.issue_status()}
										aria-invalid={isInvalid}
										size="sm"
										className={pillTriggerClass}
									>
										<span className={pillLabelClass}>{m.issue_status()}</span>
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
							);
						}}
					</form.Field>

					<form.Field name="participantKeys">
						{(formField) => {
							const participantKeys = formField.state.value;
							return (
								<>
									{participantKeys.map((key) => {
										const member = others.find(
											(item) => memberKey(item) === key,
										);
										if (!member) return null;
										const name = memberLabel(member);
										return (
											<span
												key={key}
												className="inline-flex h-7 items-center gap-1 rounded-full border border-border bg-background pl-1 pr-1.5 text-xs"
											>
												<Avatar className="size-5">
													<AvatarFallback className="text-[10px]">
														{member.actorKind === "agent" ? (
															<BotIcon className="size-3" />
														) : (
															memberInitial(member)
														)}
													</AvatarFallback>
												</Avatar>
												<span className="max-w-32 truncate">{name}</span>
												<Button
													type="button"
													variant="ghost"
													size="icon-xs"
													className="rounded-full text-muted-foreground hover:text-foreground"
													aria-label={m.issue_participants_remove({ name })}
													onClick={() => {
														resetSubmission();
														formField.handleChange(
															participantKeys.filter((item) => item !== key),
														);
													}}
												>
													<XIcon />
												</Button>
											</span>
										);
									})}

									<DropdownMenu>
										<DropdownMenuTrigger
											render={
												<Button
													type="button"
													variant="outline"
													size="sm"
													aria-label={m.issue_participants()}
													className="h-7 gap-1 rounded-full px-2.5 text-xs font-normal shadow-xs"
												/>
											}
										>
											<UsersIcon data-icon="inline-start" />
											<span className={pillLabelClass}>
												{m.issue_participants()}
											</span>
											{participantKeys.length > 0 && (
												<span className="tabular-nums">
													{participantKeys.length}
												</span>
											)}
										</DropdownMenuTrigger>
										<DropdownMenuContent align="start" className="min-w-56">
											<DropdownMenuGroup>
												<DropdownMenuLabel>
													{m.issue_participants()}
												</DropdownMenuLabel>
												{others.length === 0 ? (
													<DropdownMenuItem disabled>
														{m.issue_participants_none()}
													</DropdownMenuItem>
												) : (
													others.map((member) => {
														const key = memberKey(member);
														return (
															<DropdownMenuCheckboxItem
																key={key}
																checked={participantKeys.includes(key)}
																closeOnClick={false}
																onCheckedChange={(checked) => {
																	resetSubmission();
																	formField.handleChange(
																		checked === true
																			? [...participantKeys, key]
																			: participantKeys.filter(
																					(item) => item !== key,
																				),
																	);
																}}
															>
																{member.actorKind === "agent" && <BotIcon />}
																{memberLabel(member)}
															</DropdownMenuCheckboxItem>
														);
													})
												)}
											</DropdownMenuGroup>
										</DropdownMenuContent>
									</DropdownMenu>
								</>
							);
						}}
					</form.Field>
				</FieldSet>

				<Separator />

				<FieldGroup className="gap-2">
					<Field className="gap-1.5">
						<FieldLabel>{m.handoff_recipients()}</FieldLabel>
						<div className="flex flex-wrap gap-2">
							{agentMembers.length === 0 ? (
								<p className="text-xs text-muted-foreground">
									{m.handoff_need_recipients()}
								</p>
							) : (
								agentMembers.map((member) => {
									const id = `new-issue-recipient-${member.actorId}`;
									return (
										<Field
											key={member.actorId}
											orientation="horizontal"
											className="w-auto gap-1.5"
										>
											<Checkbox
												id={id}
												checked={recipientIds.includes(member.actorId)}
												onCheckedChange={(checked) => {
													resetSubmission();
													setRecipientIds((current) =>
														checked
															? toggleAgent(current, member.actorId)
															: current.filter(
																	(item) => item !== member.actorId,
																),
													);
												}}
											/>
											<FieldLabel htmlFor={id} className="font-normal">
												{memberLabel(member)}
											</FieldLabel>
										</Field>
									);
								})
							)}
						</div>
						<p className="text-xs text-muted-foreground">
							{m.handoff_recipients_hint()}
						</p>
					</Field>
					<Field className="gap-1.5">
						<FieldLabel htmlFor="new-issue-instruction">
							{m.handoff_next_step()}
						</FieldLabel>
						<Textarea
							id="new-issue-instruction"
							value={instruction}
							rows={2}
							placeholder={m.handoff_next_step_placeholder()}
							onChange={(event) => {
								resetSubmission();
								setInstruction(event.currentTarget.value);
							}}
						/>
					</Field>
				</FieldGroup>

				<Separator />
				<div className="flex flex-wrap items-center gap-3">
					{formError && (
						<Alert variant="destructive" className="mr-auto w-auto px-3 py-2">
							<AlertDescription>{formError}</AlertDescription>
						</Alert>
					)}
					{handoffError && (
						<Alert variant="destructive" className="mr-auto w-auto px-3 py-2">
							<AlertDescription>{handoffError}</AlertDescription>
						</Alert>
					)}
					<span className="ml-auto text-xs text-muted-foreground">
						{m.handoff_save_hint()}
					</span>
					<Button
						type="submit"
						variant="outline"
						size="sm"
						disabled={isSubmitting}
					>
						{isSubmitting && <Spinner data-icon="inline-start" />}
						{m.handoff_save()}
					</Button>
					<Button
						type="button"
						size="sm"
						disabled={isSubmitting || handoffBusy || agentMembers.length === 0}
						onClick={() => void handOff()}
					>
						{handoffBusy ? (
							<Spinner data-icon="inline-start" />
						) : (
							<PlusIcon data-icon="inline-start" />
						)}
						{m.handoff_submit()}
					</Button>
				</div>
			</FieldGroup>
		</form>
	);
}

export type HandoffMaterial = {
	files?: { id: string; name: string }[];
	fileIds?: string[];
	sandboxPaths?: string[];
	snippets?: HandoffSnippet[];
	links?: { url: string; title?: string }[];
	/** Private material copied from a personal Conversation. */
	private?: boolean;
};

export type HandoffWorkspaceOption = {
	id: string;
	name: string;
	state?: string;
	myRole?: "owner" | "editor" | "viewer";
};

/**
 * One handoff dialog for an existing Issue or a new one: explicit Agent recipients, the next instruction, and the
 * selected material with its visibility. Opening it from a Workspace or a Conversation selects the target accordingly.
 */
export function HandoffDialog({
	open,
	onOpenChange,
	workspaceId,
	workspaces,
	issueId,
	material,
	onDone,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	workspaceId?: string;
	/** Selectable Workspaces; omitted when `workspaceId` fixes the target. */
	workspaces?: HandoffWorkspaceOption[];
	/** The existing Issue; omitted to choose an existing one or create a new one. */
	issueId?: string;
	material?: HandoffMaterial;
	onDone?: (result: { issueId: string; workspaceId: string }) => void;
}) {
	const router = useRouter();
	const pickableWorkspaces = (workspaces ?? []).filter(
		(workspace) =>
			(workspace.state === undefined || workspace.state === "active") &&
			workspace.myRole !== "viewer",
	);
	const [targetWorkspaceId, setTargetWorkspaceId] = useState(workspaceId ?? "");
	const [mode, setMode] = useState<"existing" | "new">(
		issueId ? "existing" : "new",
	);
	const [selectedIssueId, setSelectedIssueId] = useState(issueId ?? "");
	const [title, setTitle] = useState("");
	const [body, setBody] = useState("");
	const [agentIds, setAgentIds] = useState<string[]>([]);
	const [instruction, setInstruction] = useState("");
	const [files, setFiles] = useState<{ id: string; name: string }[]>([]);
	const [sandboxPaths, setSandboxPaths] = useState<string[]>([]);
	const [snippets, setSnippets] = useState<HandoffSnippet[]>([]);
	const [error, setError] = useState("");
	const [saving, setSaving] = useState(false);
	const submissionRef = useRef<string>(crypto.randomUUID());
	const wasOpen = useRef(false);
	const touch = () => {
		submissionRef.current = crypto.randomUUID();
		setError("");
	};

	// Reset once when the dialog opens; changing material while closed is picked up next open.
	// biome-ignore lint/correctness/useExhaustiveDependencies: open transition only
	useEffect(() => {
		if (open && !wasOpen.current) {
			setTargetWorkspaceId(workspaceId ?? pickableWorkspaces[0]?.id ?? "");
			setMode(issueId ? "existing" : "new");
			setSelectedIssueId(issueId ?? "");
			setTitle("");
			setBody("");
			setAgentIds([]);
			setInstruction("");
			const chosen = material?.files
				? material.files
				: (material?.fileIds ?? []).map((id) => ({ id, name: id }));
			const allowed = material?.fileIds ? new Set(material.fileIds) : undefined;
			setFiles(
				allowed ? chosen.filter((file) => allowed.has(file.id)) : chosen,
			);
			setSandboxPaths(material?.sandboxPaths ?? []);
			setSnippets(
				(material?.snippets ?? []).map((snippet) => ({ ...snippet })),
			);
			setError("");
			submissionRef.current = crypto.randomUUID();
		}
		wasOpen.current = open;
	}, [open]);

	const activeWorkspace = !!targetWorkspaceId;
	const workspaceQuery = useQuery({
		queryKey: ["handoff-workspace", targetWorkspaceId],
		enabled: open && activeWorkspace,
		queryFn: () => ok(api().api.workspaces({ id: targetWorkspaceId }).get()),
	});
	const membersQuery = useQuery({
		queryKey: ["handoff-members", targetWorkspaceId],
		enabled: open && activeWorkspace,
		queryFn: () =>
			ok(api().api.workspaces({ id: targetWorkspaceId }).members.get()),
	});
	const issuesQuery = useQuery({
		queryKey: ["handoff-issues", targetWorkspaceId],
		enabled: open && activeWorkspace && !issueId,
		queryFn: () =>
			ok(
				api()
					.api.workspaces({ id: targetWorkspaceId })
					.issues.get({ query: { limit: 100 } }),
			).then((page) => page.issues),
	});
	const members = (membersQuery.data ?? []) as WorkspaceMember[];
	const agents = members.filter((member) => member.actorKind === "agent");
	const workspaceName =
		workspaces?.find((workspace) => workspace.id === targetWorkspaceId)?.name ??
		workspaceQuery.data?.name ??
		"";
	const issueOptions = (issuesQuery.data ?? []).map((issue) => ({
		id: issue.id,
		title: `#${issue.number} ${issue.title}`,
	}));

	async function submit() {
		if (saving || !targetWorkspaceId) return;
		const built = buildHandoff({
			issueId: mode === "existing" ? selectedIssueId : null,
			issueTitle: title,
			issueBody: body,
			instruction,
			agentIds,
			fileIds: files.map((file) => file.id),
			sandboxPaths,
			snippets,
			links: material?.links,
		});
		if (!built.ok) {
			setError(
				built.field === "targets"
					? m.handoff_need_recipients()
					: built.field === "instruction"
						? m.handoff_need_instruction()
						: built.field === "title"
							? m.handoff_need_title()
							: built.field === "issue"
								? m.handoff_need_issue()
								: m.handoff_error_required(),
			);
			return;
		}
		setSaving(true);
		setError("");
		try {
			const result = await ok(
				api()
					.api.workspaces({ id: targetWorkspaceId })
					.handoffs.post({
						...built.body,
						submissionId: submissionRef.current,
					}),
			);
			submissionRef.current = crypto.randomUUID();
			onOpenChange(false);
			await router.invalidate();
			onDone?.({ issueId: result.issueId, workspaceId: targetWorkspaceId });
		} catch (e) {
			setError(handoffErrorText(e));
		} finally {
			setSaving(false);
		}
	}

	const hasMaterial =
		files.length > 0 || sandboxPaths.length > 0 || snippets.length > 0;
	const visibility = material?.private
		? handoffPrivateVisibility(workspaceName)
		: handoffVisibility(workspaceName);

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="flex max-h-[calc(100dvh-2rem)] flex-col gap-3 overflow-y-auto overscroll-contain p-4 sm:max-w-[42rem]">
				<DialogHeader className="flex-row items-center justify-between gap-2">
					<DialogTitle className="text-base font-semibold">
						{m.handoff_title()}
					</DialogTitle>
					<DialogDescription className="sr-only">
						{m.handoff_save_hint()}
					</DialogDescription>
					<DialogClose
						render={
							<Button
								type="button"
								variant="ghost"
								size="icon-sm"
								aria-label={m.close()}
							/>
						}
					>
						<XIcon />
					</DialogClose>
				</DialogHeader>
				<FieldGroup className="gap-3">
					{!workspaceId && (
						<Field className="gap-1.5">
							<FieldLabel>{m.handoff_pick_workspace()}</FieldLabel>
							{pickableWorkspaces.length === 0 ? (
								<p className="text-xs text-muted-foreground">
									{m.handoff_no_workspaces()}
								</p>
							) : (
								<Select
									items={pickableWorkspaces.map((workspace) => ({
										value: workspace.id,
										label: workspace.name,
									}))}
									value={targetWorkspaceId}
									onValueChange={(value) => {
										if (!value) return;
										touch();
										setTargetWorkspaceId(value);
										setSelectedIssueId("");
										setAgentIds([]);
									}}
								>
									<SelectTrigger aria-label={m.handoff_pick_workspace()}>
										<SelectValue />
									</SelectTrigger>
									<SelectContent>
										<SelectGroup>
											{pickableWorkspaces.map((workspace) => (
												<SelectItem key={workspace.id} value={workspace.id}>
													{workspace.name}
												</SelectItem>
											))}
										</SelectGroup>
									</SelectContent>
								</Select>
							)}
						</Field>
					)}

					{!issueId && (
						<Field className="gap-1.5">
							<FieldLabel>{m.issue_properties()}</FieldLabel>
							<Select
								items={[
									{ value: "new", label: m.handoff_new_issue() },
									...(issueOptions.length
										? [
												{
													value: "existing",
													label: m.handoff_existing_issue(),
												},
											]
										: []),
								]}
								value={mode}
								onValueChange={(value) => {
									if (!value) return;
									touch();
									setMode(value as "existing" | "new");
								}}
							>
								<SelectTrigger aria-label={m.issue_properties()}>
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									<SelectGroup>
										<SelectItem value="new">{m.handoff_new_issue()}</SelectItem>
										{issueOptions.length > 0 && (
											<SelectItem value="existing">
												{m.handoff_existing_issue()}
											</SelectItem>
										)}
									</SelectGroup>
								</SelectContent>
							</Select>
						</Field>
					)}

					{mode === "existing" ? (
						!issueId && (
							<Field className="gap-1.5">
								<FieldLabel>{m.handoff_select_issue()}</FieldLabel>
								<Select
									items={issueOptions.map((issue) => ({
										value: issue.id,
										label: issue.title,
									}))}
									value={selectedIssueId}
									onValueChange={(value) => {
										if (!value) return;
										touch();
										setSelectedIssueId(value);
									}}
								>
									<SelectTrigger aria-label={m.handoff_select_issue()}>
										<SelectValue />
									</SelectTrigger>
									<SelectContent>
										<SelectGroup>
											{issueOptions.map((issue) => (
												<SelectItem key={issue.id} value={issue.id}>
													{issue.title}
												</SelectItem>
											))}
										</SelectGroup>
									</SelectContent>
								</Select>
							</Field>
						)
					) : (
						<>
							<Field className="gap-1.5">
								<FieldLabel htmlFor="handoff-issue-title">
									{m.handoff_issue_title()}
								</FieldLabel>
								<Input
									id="handoff-issue-title"
									maxLength={200}
									value={title}
									placeholder={m.issue_title()}
									onChange={(event) => {
										touch();
										setTitle(event.currentTarget.value);
									}}
								/>
							</Field>
							<Field className="gap-1.5">
								<FieldLabel htmlFor="handoff-issue-body">
									{m.handoff_issue_body()}
								</FieldLabel>
								<Textarea
									id="handoff-issue-body"
									rows={2}
									value={body}
									placeholder={m.issue_body_placeholder()}
									onChange={(event) => {
										touch();
										setBody(event.currentTarget.value);
									}}
								/>
							</Field>
						</>
					)}

					<Field className="gap-1.5">
						<FieldLabel>{m.handoff_recipients()}</FieldLabel>
						{agents.length === 0 ? (
							<p className="text-xs text-muted-foreground">
								{m.handoff_need_recipients()}
							</p>
						) : (
							<div className="flex flex-wrap gap-2">
								{agents.map((member) => {
									const id = `handoff-recipient-${member.actorId}`;
									return (
										<Field
											key={member.actorId}
											orientation="horizontal"
											className="w-auto gap-1.5"
										>
											<Checkbox
												id={id}
												checked={agentIds.includes(member.actorId)}
												onCheckedChange={(checked) => {
													touch();
													setAgentIds((current) =>
														checked
															? toggleAgent(current, member.actorId)
															: current.filter(
																	(item) => item !== member.actorId,
																),
													);
												}}
											/>
											<FieldLabel htmlFor={id} className="font-normal">
												{memberLabel(member)}
												{member.sponsorUserId ? (
													<span className="text-xs text-muted-foreground">
														{" "}
														·{" "}
														{memberName(members, "user", member.sponsorUserId)}
													</span>
												) : null}
											</FieldLabel>
										</Field>
									);
								})}
							</div>
						)}
						<p className="text-xs text-muted-foreground">
							{m.handoff_recipients_hint()}
						</p>
					</Field>

					<Field className="gap-1.5">
						<FieldLabel htmlFor="handoff-instruction">
							{m.handoff_next_step()}
						</FieldLabel>
						<Textarea
							id="handoff-instruction"
							rows={3}
							value={instruction}
							placeholder={m.handoff_next_step_placeholder()}
							onChange={(event) => {
								touch();
								setInstruction(event.currentTarget.value);
							}}
						/>
					</Field>

					{hasMaterial && (
						<Field className="gap-1.5">
							<FieldLabel>{m.handoff_materials()}</FieldLabel>
							{files.length > 0 && (
								<div className="flex flex-wrap gap-1.5">
									{files.map((file) => (
										<Button
											key={file.id}
											type="button"
											variant="outline"
											size="sm"
											onClick={() => {
												touch();
												setFiles((current) =>
													current.filter((item) => item.id !== file.id),
												);
											}}
										>
											{file.name}
											<XIcon />
										</Button>
									))}
								</div>
							)}
							{sandboxPaths.length > 0 && (
								<div className="flex flex-wrap gap-1.5">
									{sandboxPaths.map((path) => (
										<Button
											key={path}
											type="button"
											variant="outline"
											size="sm"
											onClick={() => {
												touch();
												setSandboxPaths((current) =>
													current.filter((item) => item !== path),
												);
											}}
										>
											{path}
											<XIcon />
										</Button>
									))}
								</div>
							)}
							{snippets.map((snippet, index) => (
								<Field
									key={`${snippet.conversationId}-${snippet.messageId}`}
									className="gap-1"
								>
									<FieldLabel
										htmlFor={`handoff-snippet-${index}`}
										className="text-xs font-normal text-muted-foreground"
									>
										{m.handoff_snippet_preview()}
									</FieldLabel>
									<Textarea
										id={`handoff-snippet-${index}`}
										rows={2}
										value={snippet.text}
										onChange={(event) => {
											touch();
											const text = event.currentTarget.value;
											setSnippets((current) =>
												current.map((item, i) =>
													i === index ? { ...item, text } : item,
												),
											);
										}}
									/>
								</Field>
							))}
						</Field>
					)}
					{workspaceName && hasMaterial && (
						<Alert>
							<AlertDescription>{visibility}</AlertDescription>
						</Alert>
					)}
					{error && (
						<Alert variant="destructive">
							<AlertDescription>{error}</AlertDescription>
						</Alert>
					)}
				</FieldGroup>
				<DialogFooter>
					<Button
						type="button"
						variant="outline"
						size="sm"
						onClick={() => onOpenChange(false)}
					>
						{m.cancel()}
					</Button>
					<Button
						type="button"
						size="sm"
						disabled={saving || !targetWorkspaceId || agents.length === 0}
						onClick={() => void submit()}
					>
						{saving && <Spinner data-icon="inline-start" />}
						{m.handoff_submit()}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
