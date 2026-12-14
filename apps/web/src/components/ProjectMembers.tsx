import { useRouter } from "@tanstack/react-router";
import {
	BotIcon,
	MoreHorizontalIcon,
	PlusIcon,
	Trash2Icon,
} from "lucide-react";
import { useState } from "react";
import { Avatar, AvatarFallback } from "#/components/ui/avatar";
import { Badge } from "#/components/ui/badge";
import { Button } from "#/components/ui/button";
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
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "#/components/ui/dropdown-menu";
import { Field, FieldError, FieldLabel } from "#/components/ui/field";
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
		<section className="flex flex-col gap-4">
			<div className="flex flex-wrap items-start justify-between gap-3">
				<div className="min-w-0">
					<h2 className="text-base font-medium">{m.project_tab_members()}</h2>
					<p className="pt-1 text-sm text-muted-foreground">
						{m.member_hint()}
					</p>
				</div>
				{canManage && (
					<Button type="button" onClick={() => setAddOpen(true)}>
						<PlusIcon data-icon="inline-start" />
						{m.member_add()}
					</Button>
				)}
			</div>
			{readOnlyNotice && (
				<p className="rounded-lg border border-dashed px-3 py-2 text-sm text-muted-foreground">
					{readOnlyNotice}
				</p>
			)}
			{error && <p className="text-sm text-destructive">{error}</p>}
			<ul className="flex flex-col divide-y rounded-xl border">
				{members.length === 0 && (
					<li className="px-4 py-6 text-center text-sm text-muted-foreground">
						{m.member_none()}
					</li>
				)}
				{members.map((member) => (
					<li
						key={`${member.actorKind}:${member.actorId}`}
						className="flex flex-wrap items-center gap-3 px-4 py-2.5"
					>
						{member.actorKind === "agent" ? (
							<span className="flex size-8 shrink-0 items-center justify-center rounded-full border bg-muted">
								<BotIcon className="size-4" />
							</span>
						) : (
							<Avatar className="size-8">
								<AvatarFallback className="text-xs font-medium uppercase">
									{memberLabel(member).charAt(0)}
								</AvatarFallback>
							</Avatar>
						)}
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
								<SelectTrigger className="w-28" aria-label={m.member_role()}>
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
								</DropdownMenuContent>
							</DropdownMenu>
						)}
					</li>
				))}
			</ul>

			{dialog && (
				<Dialog
					open
					onOpenChange={(open) => {
						if (!open) closeDialog();
					}}
				>
					<DialogContent>
						<DialogHeader>
							<DialogTitle>
								{dialog.kind === "transfer"
									? m.member_transfer()
									: m.member_remove()}
							</DialogTitle>
							<DialogDescription>
								{dialog.kind === "transfer"
									? m.member_transfer_confirm({
											name: memberLabel(dialog.member),
										})
									: m.member_remove_confirm({
											name: memberLabel(dialog.member),
										})}
							</DialogDescription>
						</DialogHeader>
						{dialogError && (
							<p className="text-sm text-destructive">{dialogError}</p>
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
								variant={dialog.kind === "remove" ? "destructive" : "default"}
								disabled={busy}
								onClick={() => void confirmDialog()}
							>
								{dialog.kind === "transfer" ? m.member_transfer() : m.remove()}
							</Button>
						</DialogFooter>
					</DialogContent>
				</Dialog>
			)}

			<AddMemberDialog
				projectId={projectId}
				members={members}
				agents={agents}
				currentUserId={currentUserId}
				open={addOpen}
				onOpenChange={setAddOpen}
			/>
		</section>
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
					<ToggleGroup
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

					{mode === "user" ? (
						<>
							<Field>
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
							<Field className="w-40">
								<FieldLabel>{m.member_role()}</FieldLabel>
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
									<SelectTrigger aria-label={m.member_role()}>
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
							<Field>
								<FieldLabel>{m.member_agent()}</FieldLabel>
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
								<Field className="w-40">
									<FieldLabel>{m.member_role()}</FieldLabel>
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
										<SelectTrigger aria-label={m.member_role()}>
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
								<Field className="min-w-40 flex-1">
									<FieldLabel>{m.member_sponsor()}</FieldLabel>
									<Select
										items={sponsors.map((member) => ({
											value: member.actorId,
											label: memberLabel(member),
										}))}
										value={sponsorValue || null}
										disabled={busy || sponsors.length === 0}
										onValueChange={(value) => value && setSponsorUserId(value)}
									>
										<SelectTrigger aria-label={m.member_sponsor()}>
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
									<p className="text-xs text-muted-foreground">
										{m.member_sponsor_default()}
									</p>
								</Field>
							</div>
						</>
					)}

					{error && <FieldError>{error}</FieldError>}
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
