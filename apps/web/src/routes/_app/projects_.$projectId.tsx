import {
	createFileRoute,
	getRouteApi,
	Link,
	notFound,
	useNavigate,
	useRouter,
} from "@tanstack/react-router";
import { useState } from "react";
import { Composer } from "#/components/Composer";
import { LibraryFiles } from "#/components/LibraryFiles";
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
import { Textarea } from "#/components/ui/textarea";
import { api, ok } from "#/lib/api";
import { uploadFiles } from "#/lib/uploads";
import { m } from "#/paraglide/messages";

export const Route = createFileRoute("/_app/projects_/$projectId")({
	loader: async ({ params }) => {
		const [project, conversations, collaborators] = await Promise.all([
			api().api.projects({ id: params.projectId }).get(),
			api().api.projects({ id: params.projectId }).conversations.get(),
			api().api.projects({ id: params.projectId }).collaborators.get(),
		]);
		// not a Collaborator, or no such Project
		if (project.error?.status === 404 || conversations.error?.status === 404)
			throw notFound();
		if (project.error) throw project.error;
		if (conversations.error) throw conversations.error;
		if (collaborators.error) throw collaborators.error;
		return {
			project: project.data,
			conversations: conversations.data,
			collaborators: collaborators.data,
		};
	},
	component: ProjectView,
});

const app = getRouteApi("/_app");

type MemberRole = "editor" | "viewer";

function ProjectView() {
	const { project, conversations, collaborators } = Route.useLoaderData();
	const { agents } = app.useLoaderData();
	const agentId = (
		agents.find((a) => a.pickable && a.default) ??
		agents.find((a) => a.pickable)
	)?.id;
	const navigate = useNavigate();
	const router = useRouter();
	const owner = project.role === "owner";
	// the Owner is changed only by transfer, so only the others take a role or a removal
	const memberRoles = [
		{ value: "editor", label: m.project_role_editor() },
		{ value: "viewer", label: m.project_role_viewer() },
	];
	const roleLabels = {
		owner: m.project_role_owner,
		editor: m.project_role_editor,
		viewer: m.project_role_viewer,
	};
	const [email, setEmail] = useState("");
	const [role, setRole] = useState<MemberRole>("viewer");
	const [adding, setAdding] = useState(false);
	const [error, setError] = useState<string>();
	const canEditBrief = project.state === "active" && project.role !== "viewer";
	const [brief, setBrief] = useState(project.brief);
	const [savingBrief, setSavingBrief] = useState(false);
	const [briefStatus, setBriefStatus] = useState<"saved" | "failed">();
	const [deleteName, setDeleteName] = useState("");

	async function saveBrief(event: React.FormEvent) {
		event.preventDefault();
		if (savingBrief) return;
		setSavingBrief(true);
		setBriefStatus(undefined);
		try {
			const { error } = await api()
				.api.projects({ id: project.id })
				.patch({ brief });
			setBriefStatus(error ? "failed" : "saved");
			if (!error) await router.invalidate();
		} finally {
			setSavingBrief(false);
		}
	}

	async function archive() {
		if (!window.confirm(m.project_archive_confirm({ name: project.name })))
			return;
		await ok(api().api.projects({ id: project.id }).archive.post());
		await router.invalidate();
	}

	async function unarchive() {
		await ok(api().api.projects({ id: project.id }).unarchive.post());
		await router.invalidate();
	}

	async function destroy() {
		if (deleteName !== project.name) return;
		await ok(api().api.projects({ id: project.id }).delete());
		await router.invalidate();
		await navigate({ to: "/projects" });
	}

	async function add(event: React.FormEvent) {
		event.preventDefault();
		const address = email.trim();
		if (!address || adding) return;
		setAdding(true);
		setError(undefined);
		try {
			const { error } = await api()
				.api.projects({ id: project.id })
				.collaborators.post({ email: address, role });
			if (error) {
				setError(
					error.status === 404
						? m.project_collaborator_email_not_found()
						: error.status === 422
							? m.project_collaborator_limit()
							: m.request_failed(),
				);
				return;
			}
			setEmail("");
			await router.invalidate();
		} finally {
			setAdding(false);
		}
	}

	async function changeRole(userId: string, next: MemberRole) {
		await ok(
			api()
				.api.projects({ id: project.id })
				.collaborators({ userId })
				.patch({ role: next }),
		);
		await router.invalidate();
	}

	async function remove(userId: string, name: string) {
		if (!window.confirm(m.project_collaborator_remove_confirm({ name })))
			return;
		await ok(
			api().api.projects({ id: project.id }).collaborators({ userId }).delete(),
		);
		await router.invalidate();
	}

	async function transfer(userId: string, name: string) {
		if (!window.confirm(m.project_collaborator_transfer_confirm({ name })))
			return;
		await ok(api().api.projects({ id: project.id }).owner.post({ userId }));
		await router.invalidate();
	}

	return (
		<div className="mx-auto flex min-h-0 w-full max-w-3xl flex-1 flex-col overflow-y-auto px-4 py-8">
			<div className="flex items-center gap-3 pb-2">
				<h1 className="text-2xl font-semibold">{project.name}</h1>
				{project.state !== "active" && (
					<Badge variant="outline">{project.state}</Badge>
				)}
			</div>
			{project.description && (
				<p className="pb-4 text-sm text-muted-foreground">
					{project.description}
				</p>
			)}
			<section className="pb-6">
				<h2 className="pb-2 text-sm font-medium text-muted-foreground">
					{m.project_overview()}
				</h2>
				<div className="rounded-lg border p-4">
					<h3 className="pb-2 text-sm font-medium">{m.project_brief()}</h3>
					{canEditBrief ? (
						<form onSubmit={saveBrief} className="flex flex-col gap-3">
							<Textarea
								id="project-brief"
								aria-label={m.project_brief()}
								value={brief}
								maxLength={20_000}
								rows={10}
								placeholder={m.project_brief_placeholder()}
								onChange={(e) => {
									setBrief(e.currentTarget.value);
									setBriefStatus(undefined);
								}}
							/>
							<div className="flex items-center gap-3">
								<Button
									type="submit"
									disabled={savingBrief || brief === project.brief}
								>
									{m.project_brief_save()}
								</Button>
								{briefStatus === "saved" && (
									<p className="text-sm text-muted-foreground">
										{m.project_brief_saved()}
									</p>
								)}
								{briefStatus === "failed" && (
									<p className="text-sm text-destructive">
										{m.project_brief_failed()}
									</p>
								)}
							</div>
						</form>
					) : (
						<p className="whitespace-pre-wrap text-sm">
							{project.brief || m.project_brief_empty()}
						</p>
					)}
					<p className="pt-2 text-xs text-muted-foreground">
						{m.project_brief_hint()}
					</p>
				</div>
			</section>
			<section className="pb-6">
				<h2 className="pb-2 text-sm font-medium text-muted-foreground">
					{m.project_collaborators()}
				</h2>
				<ul className="flex flex-col divide-y rounded-lg border">
					{collaborators.map((collaborator) => {
						const name =
							collaborator.name ?? collaborator.email ?? collaborator.userId;
						return (
							<li
								key={collaborator.userId}
								className="flex items-center gap-3 px-4 py-3"
							>
								<div className="min-w-0 flex-1">
									<p className="truncate font-medium">{name}</p>
									{collaborator.email && (
										<p className="truncate text-xs text-muted-foreground">
											{collaborator.email}
										</p>
									)}
								</div>
								{owner && collaborator.role !== "owner" ? (
									<>
										<Select
											items={memberRoles}
											value={collaborator.role}
											onValueChange={(value) =>
												value &&
												changeRole(collaborator.userId, value as MemberRole)
											}
										>
											<SelectTrigger size="sm" aria-label={m.role()}>
												<SelectValue />
											</SelectTrigger>
											<SelectContent>
												<SelectGroup>
													{memberRoles.map((item) => (
														<SelectItem key={item.value} value={item.value}>
															{item.label}
														</SelectItem>
													))}
												</SelectGroup>
											</SelectContent>
										</Select>
										<Button
											variant="outline"
											size="sm"
											onClick={() => transfer(collaborator.userId, name)}
										>
											{m.project_collaborator_transfer()}
										</Button>
										<Button
											variant="ghost"
											size="sm"
											onClick={() => remove(collaborator.userId, name)}
										>
											{m.remove()}
										</Button>
									</>
								) : (
									<Badge variant="outline">
										{roleLabels[collaborator.role]()}
									</Badge>
								)}
							</li>
						);
					})}
				</ul>
				{owner && (
					<form onSubmit={add} className="flex items-end gap-3 pt-3">
						<Field className="flex-1">
							<FieldLabel htmlFor="collaborator-email">
								{m.project_collaborator_email()}
							</FieldLabel>
							<Input
								id="collaborator-email"
								type="email"
								value={email}
								placeholder={m.project_collaborator_email_placeholder()}
								onChange={(e) => setEmail(e.currentTarget.value)}
							/>
						</Field>
						<Select
							items={memberRoles}
							value={role}
							onValueChange={(value) => value && setRole(value as MemberRole)}
						>
							<SelectTrigger aria-label={m.role()}>
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								<SelectGroup>
									{memberRoles.map((item) => (
										<SelectItem key={item.value} value={item.value}>
											{item.label}
										</SelectItem>
									))}
								</SelectGroup>
							</SelectContent>
						</Select>
						<Button type="submit" disabled={adding || !email.trim()}>
							{m.project_collaborator_add()}
						</Button>
					</form>
				)}
				{error && <p className="pt-2 text-sm text-destructive">{error}</p>}
			</section>
			{!!conversations.length && (
				<div className="pb-6">
					<h2 className="pb-2 text-sm font-medium text-muted-foreground">
						{m.conversations()}
					</h2>
					<ul className="flex flex-col divide-y rounded-lg border">
						{conversations.map((c) => (
							<li key={c.id}>
								<Link
									to="/c/$conversationId"
									params={{ conversationId: c.id }}
									className="block px-4 py-3 hover:bg-accent"
								>
									{c.title ?? m.untitled_conversation()}
								</Link>
							</li>
						))}
					</ul>
				</div>
			)}
			<section className="flex flex-col gap-3 pb-6">
				<div>
					<h2 className="text-sm font-medium text-muted-foreground">
						{m.project_files()}
					</h2>
					<p className="text-sm text-muted-foreground">
						{m.project_files_hint()}
					</p>
				</div>
				<LibraryFiles
					projectId={project.id}
					canDelete={project.state === "active" && project.role !== "viewer"}
				/>
			</section>
			{owner && project.state !== "deleting" && (
				<section className="flex flex-col gap-3 pb-6">
					<h2 className="text-sm font-medium text-muted-foreground">
						{m.project_settings()}
					</h2>
					{project.state === "active" ? (
						<Button variant="outline" onClick={archive}>
							{m.project_archive()}
						</Button>
					) : (
						<>
							<Button variant="outline" onClick={unarchive}>
								{m.project_unarchive()}
							</Button>
							<div className="flex flex-col gap-3 rounded-lg border border-destructive/40 p-4">
								<p className="text-sm text-muted-foreground">
									{m.project_delete_hint()}
								</p>
								<Field>
									<FieldLabel htmlFor="delete-project-name">
										{m.project_delete_confirm_label()}
									</FieldLabel>
									<Input
										id="delete-project-name"
										value={deleteName}
										onChange={(e) => setDeleteName(e.currentTarget.value)}
									/>
								</Field>
								<Button
									variant="destructive"
									disabled={deleteName !== project.name}
									onClick={destroy}
								>
									{m.project_delete()}
								</Button>
							</div>
						</>
					)}
				</section>
			)}
			{project.state !== "active" ? (
				<p className="mt-auto pb-6 text-center text-sm text-muted-foreground">
					{m.project_archived_read_only()}
				</p>
			) : project.role === "viewer" ? (
				<p className="mt-auto pb-6 text-center text-sm text-muted-foreground">
					{m.project_viewer_read_only()}
				</p>
			) : agentId ? (
				<div className="mt-auto">
					<p className="pb-2 text-sm text-muted-foreground">
						{m.project_start_hint()}
					</p>
					<Composer
						agents={agents.filter((a) => a.pickable)}
						agentId={agentId}
						running={false}
						onStop={() => {}}
						onSend={async ({ files, ...input }) => {
							// attachments need a Conversation to be uploaded into, started in the Project
							let conversationId: string | undefined;
							if (files.length)
								({ id: conversationId } = await ok(
									api().api.conversations.post({
										agentId,
										incognito: false,
										projectId: project.id,
									}),
								));
							const attachments = conversationId
								? await uploadFiles(conversationId, files)
								: [];
							const { conversationId: id } = await ok(
								api().api.messages.post({
									...input,
									agentId,
									projectId: project.id,
									conversationId,
									attachments,
								}),
							);
							await router.invalidate();
							await navigate({
								to: "/c/$conversationId",
								params: { conversationId: id },
							});
						}}
					/>
				</div>
			) : (
				<p className="text-sm text-muted-foreground">{m.agent_offline()}</p>
			)}
		</div>
	);
}
