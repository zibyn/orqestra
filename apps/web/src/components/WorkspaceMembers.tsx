import { useForm, useSelector } from "@tanstack/react-form";
import { useRouter } from "@tanstack/react-router";
import {
	BotIcon,
	MoreHorizontalIcon,
	PlusIcon,
	Trash2Icon,
} from "lucide-react";
import { useState } from "react";
import { z } from "zod";
import { Alert, AlertDescription } from "#/components/ui/alert";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "#/components/ui/alert-dialog";
import { Avatar, AvatarFallback } from "#/components/ui/avatar";
import { Badge } from "#/components/ui/badge";
import { Button } from "#/components/ui/button";
import {
	Card,
	CardAction,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "#/components/ui/card";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "#/components/ui/dialog";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "#/components/ui/dropdown-menu";
import { Empty, EmptyHeader, EmptyTitle } from "#/components/ui/empty";
import {
	Field,
	FieldDescription,
	FieldError,
	FieldGroup,
	FieldLabel,
	FieldTitle,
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
import { ToggleGroup, ToggleGroupItem } from "#/components/ui/toggle-group";
import { api } from "#/lib/api";
import { memberErrorText } from "#/lib/collaboration";
import {
	type FormError,
	type FormErrors,
	formErrorMessage,
} from "#/lib/form-errors";
import { throwEdenError, type WorkspaceMember } from "#/lib/issues";
import { roleLabels } from "#/lib/labels";
import { memberName } from "#/lib/threads";
import { m } from "#/paraglide/messages";

type MemberRole = "editor" | "viewer";
type AddMode = "user" | "agent";
type AgentOption = { id: string; name: string; pickable: boolean };
type MemberDialog = { kind: "transfer" | "remove"; member: WorkspaceMember };

const roles: { value: MemberRole; label: () => string }[] = [
	{ value: "editor", label: roleLabels.editor },
	{ value: "viewer", label: roleLabels.viewer },
];

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const addMemberSchema = z
	.object({
		mode: z.enum(["user", "agent"]),
		email: z.string(),
		userRole: z.enum(["editor", "viewer"]),
		agentId: z.string(),
		agentRole: z.enum(["editor", "viewer"]),
		sponsorUserId: z.string(),
	})
	.superRefine((value, ctx) => {
		if (value.mode === "user") {
			const email = value.email.trim();
			if (!email)
				ctx.addIssue({
					code: "custom",
					path: ["email"],
					message: m.member_error_email_required(),
				});
			else if (!emailPattern.test(email))
				ctx.addIssue({
					code: "custom",
					path: ["email"],
					message: m.member_error_email_invalid(),
				});
			return;
		}
		if (!value.agentId)
			ctx.addIssue({
				code: "custom",
				path: ["agentId"],
				message: m.member_error_agent_required(),
			});
		if (!value.sponsorUserId)
			ctx.addIssue({
				code: "custom",
				path: ["sponsorUserId"],
				message: m.member_error_sponsor_invalid(),
			});
	});

const memberFieldNames = new Set(["email", "agentId", "sponsorUserId"]);

/** A failed Member save as form errors, with known fields keyed by the form's fields. */
function memberFormErrors(error: unknown): FormErrors {
	const errors = (
		error as { value?: { errors?: Record<string, unknown> } } | null
	)?.value?.errors;
	if (!errors || !Object.keys(errors).length)
		return { form: { message: memberErrorText(error) }, fields: {} };
	const fields: Record<string, FormError> = {};
	let form: FormError | undefined;
	for (const [field, value] of Object.entries(errors)) {
		const fieldError = {
			message: memberErrorText({ value: { errors: { [field]: value } } }),
		};
		if (memberFieldNames.has(field)) fields[field] = fieldError;
		else form = fieldError;
	}
	return form ? { form, fields } : { fields };
}

/** The Workspace's Users and Agents with their roles and Sponsors; the Owner adds, changes, removes and transfers. */
export function WorkspaceMembers({
	workspaceId,
	members,
	agents,
	currentUserId,
	isOwner,
	canWrite,
	readOnlyNotice,
}: {
	workspaceId: string;
	members: WorkspaceMember[];
	agents: AgentOption[];
	currentUserId: string;
	isOwner: boolean;
	canWrite: boolean;
	readOnlyNotice?: string;
}) {
	const router = useRouter();
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const [dialog, setDialog] = useState<MemberDialog>();
	const [dialogError, setDialogError] = useState("");
	const [addOpen, setAddOpen] = useState(false);

	const canManage = isOwner && canWrite;
	const userMembers = members.filter((member) => member.actorKind === "user");
	const sponsorName = (id: string | null) =>
		id ? memberName(userMembers, "user", id) : "";

	async function changeRole(member: WorkspaceMember, role: MemberRole) {
		if (busy) return;
		setBusy(true);
		setError("");
		try {
			throwEdenError(
				await api()
					.api.workspaces({ id: workspaceId })
					.members({ kind: member.actorKind })({ actorId: member.actorId })
					.patch({ role }),
			);
			await router.invalidate();
		} catch (e) {
			setError(memberErrorText(e));
		} finally {
			setBusy(false);
		}
	}

	function openDialog(kind: MemberDialog["kind"], member: WorkspaceMember) {
		if (busy) return;
		setDialogError("");
		setDialog({ kind, member });
	}

	function closeDialog() {
		if (busy) return;
		setDialog(undefined);
		setDialogError("");
	}

	async function confirmDialog() {
		if (!dialog || busy) return;
		setBusy(true);
		setDialogError("");
		try {
			if (dialog.kind === "transfer") {
				throwEdenError(
					await api()
						.api.workspaces({ id: workspaceId })
						.owner.post({ userId: dialog.member.actorId }),
				);
			} else {
				throwEdenError(
					await api()
						.api.workspaces({ id: workspaceId })
						.members({ kind: dialog.member.actorKind })({
							actorId: dialog.member.actorId,
						})
						.delete(),
				);
			}
			setDialog(undefined);
			await router.invalidate();
		} catch (e) {
			setDialogError(memberErrorText(e));
		} finally {
			setBusy(false);
		}
	}

	return (
		<Card>
			<CardHeader>
				<CardTitle>{m.workspace_tab_members()}</CardTitle>
				<CardDescription>{m.member_hint()}</CardDescription>
				{canManage && (
					<CardAction>
						<Button type="button" onClick={() => setAddOpen(true)}>
							<PlusIcon data-icon="inline-start" />
							{m.member_add()}
						</Button>
					</CardAction>
				)}
			</CardHeader>
			<CardContent className="flex flex-col gap-4">
				{readOnlyNotice && (
					<Alert>
						<AlertDescription>{readOnlyNotice}</AlertDescription>
					</Alert>
				)}
				{error && (
					<Alert variant="destructive">
						<AlertDescription>{error}</AlertDescription>
					</Alert>
				)}
				{members.length === 0 ? (
					<Empty className="border">
						<EmptyHeader>
							<EmptyTitle>{m.member_none()}</EmptyTitle>
						</EmptyHeader>
					</Empty>
				) : (
					<ul className="flex flex-col divide-y rounded-xl border">
						{members.map((member) => (
							<li
								key={`${member.actorKind}:${member.actorId}`}
								className="flex flex-wrap items-center gap-3 px-4 py-2.5"
							>
								<Avatar className="size-8">
									<AvatarFallback
										className={
											member.actorKind === "agent"
												? undefined
												: "text-xs font-medium uppercase"
										}
									>
										{member.actorKind === "agent" ? (
											<BotIcon aria-hidden="true" className="size-4" />
										) : (
											memberName(
												members,
												member.actorKind,
												member.actorId,
											).charAt(0)
										)}
									</AvatarFallback>
								</Avatar>
								<div className="min-w-0 flex-1">
									<p className="truncate font-medium">
										{memberName(members, member.actorKind, member.actorId)}
									</p>
									<p className="truncate text-xs text-muted-foreground">
										{member.description ?? member.email ?? member.actorId}
									</p>
									{member.actorKind === "agent" && member.sponsorUserId && (
										<p className="truncate text-xs text-muted-foreground">
											{m.member_sponsor_of({
												name: sponsorName(member.sponsorUserId),
											})}
										</p>
									)}
								</div>
								{member.actorKind === "agent" && (
									<Badge variant="secondary">
										<BotIcon />
										{m.member_agent_badge()}
									</Badge>
								)}
								{member.role !== "owner" && canManage ? (
									<Select
										items={roles.map((role) => ({
											value: role.value,
											label: role.label(),
										}))}
										value={member.role}
										disabled={busy}
										onValueChange={(value) => {
											if (!value || busy || value === member.role) return;
											void changeRole(member, value as MemberRole);
										}}
									>
										<SelectTrigger
											className="w-28"
											aria-label={m.member_role()}
										>
											<SelectValue />
										</SelectTrigger>
										<SelectContent>
											<SelectGroup>
												{roles.map((role) => (
													<SelectItem key={role.value} value={role.value}>
														{role.label()}
													</SelectItem>
												))}
											</SelectGroup>
										</SelectContent>
									</Select>
								) : (
									<Badge variant="outline">{roleLabels[member.role]()}</Badge>
								)}
								{member.role !== "owner" && canManage && (
									<DropdownMenu>
										<DropdownMenuTrigger
											render={
												<Button
													type="button"
													variant="ghost"
													size="icon-sm"
													aria-label={m.member_actions()}
													disabled={busy}
												/>
											}
										>
											<MoreHorizontalIcon />
										</DropdownMenuTrigger>
										<DropdownMenuContent align="end">
											<DropdownMenuGroup>
												{member.actorKind === "user" && (
													<DropdownMenuItem
														onClick={() => openDialog("transfer", member)}
													>
														{m.member_transfer()}
													</DropdownMenuItem>
												)}
												<DropdownMenuItem
													variant="destructive"
													onClick={() => openDialog("remove", member)}
												>
													<Trash2Icon />
													{m.member_remove()}
												</DropdownMenuItem>
											</DropdownMenuGroup>
										</DropdownMenuContent>
									</DropdownMenu>
								)}
							</li>
						))}
					</ul>
				)}
			</CardContent>

			{dialog?.kind === "transfer" && (
				<Dialog
					open
					onOpenChange={(open) => {
						if (!open) closeDialog();
					}}
				>
					<DialogContent>
						<DialogHeader>
							<DialogTitle>{m.member_transfer()}</DialogTitle>
							<DialogDescription>
								{m.member_transfer_confirm({
									name: memberName(
										members,
										dialog.member.actorKind,
										dialog.member.actorId,
									),
								})}
							</DialogDescription>
						</DialogHeader>
						{dialogError && (
							<Alert variant="destructive">
								<AlertDescription>{dialogError}</AlertDescription>
							</Alert>
						)}
						<DialogFooter>
							<Button
								type="button"
								variant="outline"
								disabled={busy}
								onClick={closeDialog}
							>
								{m.cancel()}
							</Button>
							<Button
								type="button"
								disabled={busy}
								onClick={() => void confirmDialog()}
							>
								{m.member_transfer()}
							</Button>
						</DialogFooter>
					</DialogContent>
				</Dialog>
			)}

			{dialog?.kind === "remove" && (
				<AlertDialog
					open
					onOpenChange={(open) => {
						if (!open) closeDialog();
					}}
				>
					<AlertDialogContent>
						<AlertDialogHeader>
							<AlertDialogTitle>{m.member_remove()}</AlertDialogTitle>
							<AlertDialogDescription>
								{m.member_remove_confirm({
									name: memberName(
										members,
										dialog.member.actorKind,
										dialog.member.actorId,
									),
								})}
							</AlertDialogDescription>
						</AlertDialogHeader>
						{dialogError && (
							<Alert variant="destructive">
								<AlertDescription>{dialogError}</AlertDescription>
							</Alert>
						)}
						<AlertDialogFooter>
							<AlertDialogCancel disabled={busy}>
								{m.cancel()}
							</AlertDialogCancel>
							<AlertDialogAction
								type="button"
								variant="destructive"
								disabled={busy}
								onClick={() => void confirmDialog()}
							>
								{m.remove()}
							</AlertDialogAction>
						</AlertDialogFooter>
					</AlertDialogContent>
				</AlertDialog>
			)}

			<AddMemberDialog
				workspaceId={workspaceId}
				members={members}
				agents={agents}
				currentUserId={currentUserId}
				open={addOpen}
				onOpenChange={setAddOpen}
			/>
		</Card>
	);
}

/** The focused Add member dialog: add a User by email or an Agent with a Sponsor. */
function AddMemberDialog({
	workspaceId,
	members,
	agents,
	currentUserId,
	open,
	onOpenChange,
}: {
	workspaceId: string;
	members: WorkspaceMember[];
	agents: AgentOption[];
	currentUserId: string;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}) {
	const router = useRouter();
	const userMembers = members.filter((member) => member.actorKind === "user");
	const sponsors = userMembers.filter(
		(member) => member.role === "owner" || member.role === "editor",
	);
	const sponsorFallback = sponsors.some(
		(member) => member.actorId === currentUserId,
	)
		? currentUserId
		: (sponsors[0]?.actorId ?? "");
	const pickable = agents.filter(
		(agent) =>
			agent.pickable &&
			!members.some(
				(member) => member.actorKind === "agent" && member.actorId === agent.id,
			),
	);

	const form = useForm({
		defaultValues: {
			mode: "user" as AddMode,
			email: "",
			userRole: "editor" as MemberRole,
			agentId: "",
			agentRole: "editor" as MemberRole,
			sponsorUserId: sponsorFallback,
		},
		validators: { onSubmit: addMemberSchema },
		onSubmit: async ({ value, formApi }) => {
			const sponsorUserId = sponsors.some(
				(member) => member.actorId === value.sponsorUserId,
			)
				? value.sponsorUserId
				: sponsorFallback;
			try {
				if (value.mode === "user") {
					throwEdenError(
						await api().api.workspaces({ id: workspaceId }).members.post({
							kind: "user",
							email: value.email.trim(),
							role: value.userRole,
						}),
					);
				} else {
					throwEdenError(
						await api().api.workspaces({ id: workspaceId }).members.post({
							kind: "agent",
							agentId: value.agentId,
							role: value.agentRole,
							sponsorUserId,
						}),
					);
				}
			} catch (e) {
				formApi.setErrorMap({ onSubmit: memberFormErrors(e) });
				return;
			}
			await router.invalidate();
			reset();
			onOpenChange(false);
		},
	});
	const isSubmitting = useSelector(form.store, (state) => state.isSubmitting);
	const mode = useSelector(form.store, (state) => state.values.mode);
	const error = useSelector(form.store, (state) =>
		formErrorMessage(state.errorMap.onSubmit),
	);

	function reset() {
		form.reset({
			...form.state.values,
			mode: "user",
			email: "",
			userRole: "editor",
			agentId: "",
			agentRole: "editor",
		});
	}

	function close() {
		if (isSubmitting) return;
		reset();
		onOpenChange(false);
	}

	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				if (next) onOpenChange(true);
				else close();
			}}
		>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>{m.member_add()}</DialogTitle>
					<DialogDescription>{m.member_add_hint()}</DialogDescription>
				</DialogHeader>
				<form
					noValidate
					onSubmit={(event) => {
						event.preventDefault();
						if (!isSubmitting) void form.handleSubmit();
					}}
					className="flex flex-col gap-4"
				>
					<FieldGroup className="gap-4">
						<form.Field name="mode">
							{(field) => (
								<Field
									data-disabled={isSubmitting || undefined}
									className="gap-2"
								>
									<FieldTitle id="add-member-mode">
										{m.member_type()}
									</FieldTitle>
									<ToggleGroup
										aria-labelledby="add-member-mode"
										variant="outline"
										spacing={0}
										value={[field.state.value]}
										disabled={isSubmitting}
										onValueChange={([value]) => {
											if (!value) return;
											field.handleChange(value as AddMode);
											form.setErrorMap({ onSubmit: { fields: {} } });
										}}
									>
										<ToggleGroupItem type="button" value="user">
											{m.member_mode_user()}
										</ToggleGroupItem>
										<ToggleGroupItem type="button" value="agent">
											{m.member_mode_agent()}
										</ToggleGroupItem>
									</ToggleGroup>
								</Field>
							)}
						</form.Field>

						{mode === "user" ? (
							<>
								<form.Field name="email">
									{(field) => {
										const isInvalid =
											field.state.meta.isTouched && !field.state.meta.isValid;
										return (
											<Field
												data-invalid={isInvalid}
												data-disabled={isSubmitting || undefined}
											>
												<FieldLabel htmlFor="add-member-email">
													{m.member_email()}
												</FieldLabel>
												<Input
													id="add-member-email"
													name={field.name}
													type="email"
													value={field.state.value}
													placeholder={m.member_email_placeholder()}
													disabled={isSubmitting}
													aria-invalid={isInvalid}
													onBlur={field.handleBlur}
													onChange={(event) =>
														field.handleChange(event.currentTarget.value)
													}
												/>
												<FieldError errors={field.state.meta.errors} />
											</Field>
										);
									}}
								</form.Field>
								<form.Field name="userRole">
									{(field) => {
										const isInvalid =
											field.state.meta.isTouched && !field.state.meta.isValid;
										return (
											<Field
												className="w-40"
												data-invalid={isInvalid}
												data-disabled={isSubmitting || undefined}
											>
												<FieldLabel htmlFor="add-member-role">
													{m.member_role()}
												</FieldLabel>
												<Select
													items={roles.map((role) => ({
														value: role.value,
														label: role.label(),
													}))}
													value={field.state.value}
													disabled={isSubmitting}
													onValueChange={(value) =>
														value && field.handleChange(value as MemberRole)
													}
												>
													<SelectTrigger
														id="add-member-role"
														aria-label={m.member_role()}
														aria-invalid={isInvalid}
													>
														<SelectValue />
													</SelectTrigger>
													<SelectContent>
														<SelectGroup>
															{roles.map((role) => (
																<SelectItem key={role.value} value={role.value}>
																	{role.label()}
																</SelectItem>
															))}
														</SelectGroup>
													</SelectContent>
												</Select>
												<FieldError errors={field.state.meta.errors} />
											</Field>
										);
									}}
								</form.Field>
							</>
						) : (
							<>
								<form.Field name="agentId">
									{(field) => {
										const isInvalid =
											field.state.meta.isTouched && !field.state.meta.isValid;
										return (
											<Field
												data-invalid={isInvalid}
												data-disabled={
													isSubmitting || pickable.length === 0 || undefined
												}
											>
												<FieldLabel htmlFor="add-member-agent">
													{m.member_agent()}
												</FieldLabel>
												<Select
													items={pickable.map((agent) => ({
														value: agent.id,
														label: agent.name,
													}))}
													value={field.state.value || null}
													disabled={isSubmitting || pickable.length === 0}
													onValueChange={(value) =>
														field.handleChange(value ?? "")
													}
												>
													<SelectTrigger
														id="add-member-agent"
														aria-label={m.member_agent()}
														aria-invalid={isInvalid}
													>
														<SelectValue placeholder={m.member_agent_none()} />
													</SelectTrigger>
													<SelectContent>
														<SelectGroup>
															{pickable.map((agent) => (
																<SelectItem key={agent.id} value={agent.id}>
																	{agent.name}
																</SelectItem>
															))}
														</SelectGroup>
													</SelectContent>
												</Select>
												<FieldError errors={field.state.meta.errors} />
											</Field>
										);
									}}
								</form.Field>
								<div className="flex flex-wrap gap-3">
									<form.Field name="agentRole">
										{(field) => {
											const isInvalid =
												field.state.meta.isTouched && !field.state.meta.isValid;
											return (
												<Field
													className="w-40"
													data-invalid={isInvalid}
													data-disabled={isSubmitting || undefined}
												>
													<FieldLabel htmlFor="add-member-agent-role">
														{m.member_role()}
													</FieldLabel>
													<Select
														items={roles.map((role) => ({
															value: role.value,
															label: role.label(),
														}))}
														value={field.state.value}
														disabled={isSubmitting}
														onValueChange={(value) =>
															value && field.handleChange(value as MemberRole)
														}
													>
														<SelectTrigger
															id="add-member-agent-role"
															aria-label={m.member_role()}
															aria-invalid={isInvalid}
														>
															<SelectValue />
														</SelectTrigger>
														<SelectContent>
															<SelectGroup>
																{roles.map((role) => (
																	<SelectItem
																		key={role.value}
																		value={role.value}
																	>
																		{role.label()}
																	</SelectItem>
																))}
															</SelectGroup>
														</SelectContent>
													</Select>
													<FieldError errors={field.state.meta.errors} />
												</Field>
											);
										}}
									</form.Field>
									<form.Field name="sponsorUserId">
										{(field) => {
											const isInvalid =
												field.state.meta.isTouched && !field.state.meta.isValid;
											const sponsorValue = sponsors.some(
												(member) => member.actorId === field.state.value,
											)
												? field.state.value
												: sponsorFallback;
											return (
												<Field
													className="min-w-40 flex-1"
													data-invalid={isInvalid}
													data-disabled={
														isSubmitting || sponsors.length === 0 || undefined
													}
												>
													<FieldLabel htmlFor="add-member-sponsor">
														{m.member_sponsor()}
													</FieldLabel>
													<Select
														items={sponsors.map((member) => ({
															value: member.actorId,
															label: memberName(
																members,
																member.actorKind,
																member.actorId,
															),
														}))}
														value={sponsorValue || null}
														disabled={isSubmitting || sponsors.length === 0}
														onValueChange={(value) =>
															value && field.handleChange(value)
														}
													>
														<SelectTrigger
															id="add-member-sponsor"
															aria-label={m.member_sponsor()}
															aria-invalid={isInvalid}
														>
															<SelectValue />
														</SelectTrigger>
														<SelectContent>
															<SelectGroup>
																{sponsors.map((member) => (
																	<SelectItem
																		key={member.actorId}
																		value={member.actorId}
																	>
																		{memberName(
																			members,
																			member.actorKind,
																			member.actorId,
																		)}
																	</SelectItem>
																))}
															</SelectGroup>
														</SelectContent>
													</Select>
													<FieldDescription>
														{m.member_sponsor_default()}
													</FieldDescription>
													<FieldError errors={field.state.meta.errors} />
												</Field>
											);
										}}
									</form.Field>
								</div>
							</>
						)}
					</FieldGroup>

					{error && (
						<Alert variant="destructive">
							<AlertDescription>{error}</AlertDescription>
						</Alert>
					)}
					<DialogFooter>
						<Button
							type="button"
							variant="outline"
							disabled={isSubmitting}
							onClick={close}
						>
							{m.cancel()}
						</Button>
						<Button type="submit" disabled={isSubmitting}>
							{m.member_add()}
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}
