import { useRouter } from "@tanstack/react-router";
import {
	BotIcon,
	MoreHorizontalIcon,
	PlusIcon,
	Trash2Icon,
} from "lucide-react";
import { useState } from "react";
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
import { memberLabel, type ProjectMember, throwEdenError } from "#/lib/issues";
import { m } from "#/paraglide/messages";

type MemberRole = "editor" | "viewer";
type AddMode = "user" | "agent";
type AgentOption = { id: string; name: string; pickable: boolean };
type MemberDialog = { kind: "transfer" | "remove"; member: ProjectMember };

const roleLabels: Record<ProjectMember["role"], () => string> = {
	owner: m.project_role_owner,
	editor: m.project_role_editor,
	viewer: m.project_role_viewer,
};

const roles: { value: MemberRole; label: () => string }[] = [
	{ value: "editor", label: m.project_role_editor },
	{ value: "viewer", label: m.project_role_viewer },
];

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** The Project's Users and Agents with their roles and Sponsors; the Owner adds, changes, removes and transfers. */
export function ProjectMembers({
	projectId,
	members,
	agents,
	currentUserId,
	isOwner,
	canWrite,
	readOnlyNotice,
}: {
	projectId: string;
	members: ProjectMember[];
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
	const sponsorName = (id: string | null) => {
		if (!id) return "";
		const member = userMembers.find((row) => row.actorId === id);
		return member ? memberLabel(member) : id;
	};

	async function changeRole(member: ProjectMember, role: MemberRole) {
		if (busy) return;
		setBusy(true);
		setError("");
		try {
			throwEdenError(
				await api()
					.api.projects({ id: projectId })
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

	function openDialog(kind: MemberDialog["kind"], member: ProjectMember) {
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
						.api.projects({ id: projectId })
						.owner.post({ userId: dialog.member.actorId }),
				);
			} else {
				throwEdenError(
					await api()
						.api.projects({ id: projectId })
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
				<CardTitle>{m.project_tab_members()}</CardTitle>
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
											memberLabel(member).charAt(0)
										)}
									</AvatarFallback>
								</Avatar>
								<div className="min-w-0 flex-1">
									<p className="truncate font-medium">{memberLabel(member)}</p>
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
									name: memberLabel(dialog.member),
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
								{m.member_remove_confirm({ name: memberLabel(dialog.member) })}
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
				projectId={projectId}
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
	projectId,
	members,
	agents,
	currentUserId,
	open,
	onOpenChange,
}: {
	projectId: string;
	members: ProjectMember[];
	agents: AgentOption[];
	currentUserId: string;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}) {
	const router = useRouter();
	const [mode, setMode] = useState<AddMode>("user");
	const [email, setEmail] = useState("");
	const [userRole, setUserRole] = useState<MemberRole>("editor");
	const [agentId, setAgentId] = useState("");
	const [agentRole, setAgentRole] = useState<MemberRole>("editor");
	const [sponsorUserId, setSponsorUserId] = useState(currentUserId);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const [fieldErrors, setFieldErrors] = useState<{
		email?: string;
		agentId?: string;
	}>({});

	const userMembers = members.filter((member) => member.actorKind === "user");
	const sponsors = userMembers.filter(
		(member) => member.role === "owner" || member.role === "editor",
	);
	const sponsorValue = sponsors.some(
		(member) => member.actorId === sponsorUserId,
	)
		? sponsorUserId
		: sponsors.some((member) => member.actorId === currentUserId)
			? currentUserId
			: (sponsors[0]?.actorId ?? "");
	const pickable = agents.filter(
		(agent) =>
			agent.pickable &&
			!members.some(
				(member) => member.actorKind === "agent" && member.actorId === agent.id,
			),
	);

	function reset() {
		setMode("user");
		setEmail("");
		setUserRole("editor");
		setAgentId("");
		setAgentRole("editor");
		setError("");
		setFieldErrors({});
	}

	function close() {
		if (busy) return;
		reset();
		onOpenChange(false);
	}

	async function submit(event: React.FormEvent) {
		event.preventDefault();
		if (busy) return;
		setError("");

		if (mode === "user") {
			const trimmed = email.trim();
			if (!trimmed) {
				setFieldErrors({ email: m.member_error_email_required() });
				return;
			}
			if (!emailPattern.test(trimmed)) {
				setFieldErrors({ email: m.member_error_email_invalid() });
				return;
			}
		} else if (!agentId) {
			setFieldErrors({ agentId: m.member_error_agent_required() });
			return;
		} else if (!sponsorValue) {
			setError(m.member_error_sponsor_invalid());
			return;
		}

		setFieldErrors({});
		setBusy(true);
		try {
			if (mode === "user") {
				throwEdenError(
					await api().api.projects({ id: projectId }).members.post({
						kind: "user",
						email: email.trim(),
						role: userRole,
					}),
				);
			} else {
				throwEdenError(
					await api().api.projects({ id: projectId }).members.post({
						kind: "agent",
						agentId,
						role: agentRole,
						sponsorUserId: sponsorValue,
					}),
				);
			}
			await router.invalidate();
			reset();
			onOpenChange(false);
		} catch (e) {
			setError(memberErrorText(e));
		} finally {
			setBusy(false);
		}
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
				<form onSubmit={submit} className="flex flex-col gap-4">
					<FieldGroup className="gap-4">
						<Field data-disabled={busy || undefined} className="gap-2">
							<FieldTitle id="add-member-mode">{m.field_type()}</FieldTitle>
							<ToggleGroup
								aria-labelledby="add-member-mode"
								variant="outline"
								spacing={0}
								value={[mode]}
								disabled={busy}
								onValueChange={([value]) => {
									if (!value) return;
									setMode(value as AddMode);
									setError("");
									setFieldErrors({});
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

						{mode === "user" ? (
							<>
								<Field
									data-invalid={fieldErrors.email ? true : undefined}
									data-disabled={busy || undefined}
								>
									<FieldLabel htmlFor="add-member-email">
										{m.member_email()}
									</FieldLabel>
									<Input
										id="add-member-email"
										type="email"
										value={email}
										placeholder={m.member_email_placeholder()}
										disabled={busy}
										aria-invalid={fieldErrors.email ? true : undefined}
										onChange={(event) => {
											setEmail(event.currentTarget.value);
											if (fieldErrors.email)
												setFieldErrors({ ...fieldErrors, email: undefined });
											if (error) setError("");
										}}
									/>
									{fieldErrors.email && (
										<FieldError>{fieldErrors.email}</FieldError>
									)}
								</Field>
								<Field className="w-40" data-disabled={busy || undefined}>
									<FieldLabel htmlFor="add-member-role">
										{m.member_role()}
									</FieldLabel>
									<Select
										items={roles.map((role) => ({
											value: role.value,
											label: role.label(),
										}))}
										value={userRole}
										disabled={busy}
										onValueChange={(value) =>
											value && setUserRole(value as MemberRole)
										}
									>
										<SelectTrigger
											id="add-member-role"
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
								</Field>
							</>
						) : (
							<>
								<Field
									data-invalid={fieldErrors.agentId ? true : undefined}
									data-disabled={busy || pickable.length === 0 || undefined}
								>
									<FieldLabel htmlFor="add-member-agent">
										{m.member_agent()}
									</FieldLabel>
									<Select
										items={pickable.map((agent) => ({
											value: agent.id,
											label: agent.name,
										}))}
										value={agentId || null}
										disabled={busy || pickable.length === 0}
										onValueChange={(value) => {
											setAgentId(value ?? "");
											if (fieldErrors.agentId)
												setFieldErrors({ ...fieldErrors, agentId: undefined });
											if (error) setError("");
										}}
									>
										<SelectTrigger
											id="add-member-agent"
											aria-label={m.member_agent()}
											aria-invalid={fieldErrors.agentId ? true : undefined}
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
									{fieldErrors.agentId && (
										<FieldError>{fieldErrors.agentId}</FieldError>
									)}
								</Field>
								<div className="flex flex-wrap gap-3">
									<Field className="w-40" data-disabled={busy || undefined}>
										<FieldLabel htmlFor="add-member-agent-role">
											{m.member_role()}
										</FieldLabel>
										<Select
											items={roles.map((role) => ({
												value: role.value,
												label: role.label(),
											}))}
											value={agentRole}
											disabled={busy}
											onValueChange={(value) =>
												value && setAgentRole(value as MemberRole)
											}
										>
											<SelectTrigger
												id="add-member-agent-role"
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
									</Field>
									<Field
										className="min-w-40 flex-1"
										data-disabled={busy || sponsors.length === 0 || undefined}
									>
										<FieldLabel htmlFor="add-member-sponsor">
											{m.member_sponsor()}
										</FieldLabel>
										<Select
											items={sponsors.map((member) => ({
												value: member.actorId,
												label: memberLabel(member),
											}))}
											value={sponsorValue || null}
											disabled={busy || sponsors.length === 0}
											onValueChange={(value) =>
												value && setSponsorUserId(value)
											}
										>
											<SelectTrigger
												id="add-member-sponsor"
												aria-label={m.member_sponsor()}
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
															{memberLabel(member)}
														</SelectItem>
													))}
												</SelectGroup>
											</SelectContent>
										</Select>
										<FieldDescription>
											{m.member_sponsor_default()}
										</FieldDescription>
									</Field>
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
							disabled={busy}
							onClick={close}
						>
							{m.cancel()}
						</Button>
						<Button type="submit" disabled={busy}>
							{m.member_add()}
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}
