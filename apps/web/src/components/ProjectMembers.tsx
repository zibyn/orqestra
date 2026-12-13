import { useRouter } from "@tanstack/react-router";
import { BotIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";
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
import { api } from "#/lib/api";
import { memberErrorText } from "#/lib/collaboration";
import { memberLabel, type ProjectMember, throwEdenError } from "#/lib/issues";
import { m } from "#/paraglide/messages";

type MemberRole = "editor" | "viewer";
type AgentOption = { id: string; name: string; pickable: boolean };

const roleLabels: Record<ProjectMember["role"], () => string> = {
	owner: m.project_role_owner,
	editor: m.project_role_editor,
	viewer: m.project_role_viewer,
};

const roles: { value: MemberRole; label: () => string }[] = [
	{ value: "editor", label: m.project_role_editor },
	{ value: "viewer", label: m.project_role_viewer },
];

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
	const [email, setEmail] = useState("");
	const [userRole, setUserRole] = useState<MemberRole>("editor");
	const [agentId, setAgentId] = useState("");
	const [agentRole, setAgentRole] = useState<MemberRole>("editor");
	const [sponsorUserId, setSponsorUserId] = useState(currentUserId);

	const userMembers = members.filter((member) => member.actorKind === "user");
	const sponsors = userMembers.filter(
		(member) => member.role === "owner" || member.role === "editor",
	);
	const pickable = agents.filter(
		(agent) =>
			agent.pickable &&
			!members.some(
				(member) => member.actorKind === "agent" && member.actorId === agent.id,
			),
	);
	const sponsorName = (id: string | null) => {
		if (!id) return "";
		const member = userMembers.find((row) => row.actorId === id);
		return member ? memberLabel(member) : id;
	};

	async function act(action: () => Promise<unknown>) {
		setBusy(true);
		setError("");
		try {
			throwEdenError(await action());
			await router.invalidate();
		} catch (e) {
			setError(memberErrorText(e));
		} finally {
			setBusy(false);
		}
	}

	async function addUser(event: React.FormEvent) {
		event.preventDefault();
		if (!email.trim() || busy) return;
		await act(() =>
			api()
				.api.projects({ id: projectId })
				.members.post({ kind: "user", email: email.trim(), role: userRole }),
		);
		setEmail("");
	}

	async function addAgent(event: React.FormEvent) {
		event.preventDefault();
		if (!agentId || busy) return;
		await act(() =>
			api().api.projects({ id: projectId }).members.post({
				kind: "agent",
				agentId,
				role: agentRole,
				sponsorUserId,
			}),
		);
		setAgentId("");
	}

	return (
		<section className="flex flex-col gap-4">
			<div>
				<h2 className="text-sm font-medium text-muted-foreground">
					{m.project_tab_members()}
				</h2>
				<p className="pt-1 text-sm text-muted-foreground">{m.member_hint()}</p>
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
						className="flex flex-wrap items-center gap-3 px-4 py-3"
					>
						<span className="flex size-8 shrink-0 items-center justify-center rounded-full border bg-muted text-sm font-medium uppercase">
							{member.actorKind === "agent" ? (
								<BotIcon className="size-4" />
							) : (
								memberLabel(member).charAt(0)
							)}
						</span>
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
						{member.role !== "owner" && isOwner && canWrite ? (
							<Select
								items={roles.map((role) => ({
									value: role.value,
									label: role.label(),
								}))}
								value={member.role}
								disabled={busy}
								onValueChange={(value) =>
									value &&
									void act(() =>
										api()
											.api.projects({ id: projectId })
											.members({ kind: member.actorKind })({
												actorId: member.actorId,
											})
											.patch({ role: value as MemberRole }),
									)
								}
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
						{member.role !== "owner" && isOwner && canWrite && (
							<>
								{member.actorKind === "user" && (
									<Button
										variant="outline"
										size="sm"
										disabled={busy}
										onClick={() => {
											if (
												!window.confirm(
													m.member_transfer_confirm({
														name: memberLabel(member),
													}),
												)
											)
												return;
											void act(() =>
												api()
													.api.projects({ id: projectId })
													.owner.post({ userId: member.actorId }),
											);
										}}
									>
										{m.member_transfer()}
									</Button>
								)}
								<Button
									variant="ghost"
									size="icon-sm"
									aria-label={m.member_remove()}
									disabled={busy}
									onClick={() => {
										if (
											!window.confirm(
												m.member_remove_confirm({ name: memberLabel(member) }),
											)
										)
											return;
										void act(() =>
											api()
												.api.projects({ id: projectId })
												.members({ kind: member.actorKind })({
													actorId: member.actorId,
												})
												.delete(),
										);
									}}
								>
									<Trash2Icon />
								</Button>
							</>
						)}
					</li>
				))}
			</ul>

			{isOwner && canWrite && (
				<div className="grid gap-3 md:grid-cols-2">
					<form
						onSubmit={addUser}
						className="flex flex-col gap-3 rounded-xl border border-dashed p-3"
					>
						<h3 className="text-sm font-medium">{m.member_add_user()}</h3>
						<Field>
							<FieldLabel htmlFor="member-email">{m.member_email()}</FieldLabel>
							<Input
								id="member-email"
								type="email"
								value={email}
								placeholder={m.member_email_placeholder()}
								onChange={(event) => setEmail(event.currentTarget.value)}
							/>
						</Field>
						<Field className="w-40">
							<FieldLabel>{m.member_role()}</FieldLabel>
							<Select
								items={roles.map((role) => ({
									value: role.value,
									label: role.label(),
								}))}
								value={userRole}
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
						<Button
							type="submit"
							variant="outline"
							disabled={busy || !email.trim()}
						>
							{m.member_add_user_button()}
						</Button>
					</form>

					<form
						onSubmit={addAgent}
						className="flex flex-col gap-3 rounded-xl border border-dashed p-3"
					>
						<h3 className="text-sm font-medium">{m.member_add_agent()}</h3>
						<Field>
							<FieldLabel>{m.member_agent()}</FieldLabel>
							<Select
								items={pickable.map((agent) => ({
									value: agent.id,
									label: agent.name,
								}))}
								value={agentId || null}
								onValueChange={(value) => setAgentId(value ?? "")}
							>
								<SelectTrigger aria-label={m.member_agent()}>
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
									value={sponsorUserId}
									onValueChange={(value) => value && setSponsorUserId(value)}
								>
									<SelectTrigger aria-label={m.member_sponsor()}>
										<SelectValue />
									</SelectTrigger>
									<SelectContent>
										<SelectGroup>
											{sponsors.map((member) => (
												<SelectItem key={member.actorId} value={member.actorId}>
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
						<Button type="submit" variant="outline" disabled={busy || !agentId}>
							{m.member_add_agent_button()}
						</Button>
					</form>
				</div>
			)}
		</section>
	);
}
