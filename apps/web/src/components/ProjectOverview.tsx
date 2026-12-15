import { Link, useRouter } from "@tanstack/react-router";
import {
	BotIcon,
	FileTextIcon,
	Loader2Icon,
	MoreHorizontalIcon,
	PencilLineIcon,
	PlusIcon,
	Trash2Icon,
} from "lucide-react";
import { useState } from "react";
import { MarkdownEditor, MarkdownPreview } from "#/components/MarkdownEditor";
import {
	activityKindLabel,
	activitySubjectTitle,
} from "#/components/ProjectActivity";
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
import {
	Empty,
	EmptyContent,
	EmptyDescription,
	EmptyHeader,
	EmptyTitle,
} from "#/components/ui/empty";
import { ToggleGroup, ToggleGroupItem } from "#/components/ui/toggle-group";
import { api, ok } from "#/lib/api";
import { memberLabel, statusTypeLabels } from "#/lib/issues";
import {
	type ActivityEvent,
	type IssueSummary,
	memberName,
	type ProjectMember,
	threadTime,
} from "#/lib/threads";
import { m } from "#/paraglide/messages";
import { getLocale } from "#/paraglide/runtime";

export type ProjectUpdateHealth = "on_track" | "at_risk" | "off_track";

export type ProjectUpdate = {
	id: string;
	projectId: string;
	authorUserId: string;
	health: ProjectUpdateHealth;
	body: string;
	createdAt: Date | string;
	updatedAt: Date | string;
};

export type ProjectIssueStats = {
	total: number;
	todo: number;
	active: number;
	done: number;
	canceled: number;
};

const healthOrder: ProjectUpdateHealth[] = ["on_track", "at_risk", "off_track"];

const healthLabels: Record<ProjectUpdateHealth, () => string> = {
	on_track: m.project_update_health_on_track,
	at_risk: m.project_update_health_at_risk,
	off_track: m.project_update_health_off_track,
};

const healthClasses: Record<ProjectUpdateHealth, string> = {
	on_track: "border-emerald-500/40 text-emerald-700 dark:text-emerald-400",
	at_risk: "border-amber-500/40 text-amber-700 dark:text-amber-400",
	off_track: "border-destructive/40 text-destructive",
};

const roleLabels: Record<ProjectMember["role"], () => string> = {
	owner: m.project_role_owner,
	editor: m.project_role_editor,
	viewer: m.project_role_viewer,
};

const updateErrorTexts: Record<string, () => string> = {
	invalid: m.project_update_error_invalid,
	invalid_health: m.project_update_error_invalid,
	required: m.project_update_error_body,
	too_long: m.project_update_error_too_long,
	forbidden: m.issue_error_forbidden,
	archived: m.issue_error_archived,
	not_found: m.issue_error_not_found,
};

/** What to show for a failed update request: its first field error, translated, or a generic failure. */
function updateErrorText(error: unknown, fallback: () => string) {
	const errors = (
		error as { value?: { errors?: Record<string, { code?: string }> } } | null
	)?.value?.errors;
	const code = errors && Object.values(errors)[0]?.code;
	if (code && code in updateErrorTexts) return updateErrorTexts[code]();
	return fallback();
}

/** Whether an Update has been edited after it was posted. */
const wasEdited = (update: ProjectUpdate) =>
	new Date(update.updatedAt).getTime() > new Date(update.createdAt).getTime();

export function HealthBadge({ health }: { health: ProjectUpdateHealth }) {
	return (
		<Badge variant="outline" className={healthClasses[health]}>
			{healthLabels[health]()}
		</Badge>
	);
}

/** The menu on a Project Update: edit for its creator, delete for its creator or the Project Owner. */
function UpdateActions({
	onEdit,
	onDelete,
}: {
	onEdit?: () => void;
	onDelete?: () => void;
}) {
	return (
		<DropdownMenu>
			<DropdownMenuTrigger
				render={
					<Button
						type="button"
						variant="ghost"
						size="icon-sm"
						aria-label={m.project_update_actions()}
					/>
				}
			>
				<MoreHorizontalIcon />
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end">
				{onEdit && (
					<DropdownMenuItem onClick={onEdit}>
						<PencilLineIcon />
						{m.edit()}
					</DropdownMenuItem>
				)}
				{onDelete && (
					<DropdownMenuItem variant="destructive" onClick={onDelete}>
						<Trash2Icon />
						{m.delete()}
					</DropdownMenuItem>
				)}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

/**
 * The Project's Overview: quick actions, the latest status update with its history and composer, the Brief
 * summary, exact Issue counts, Members and Agents, and recent Activity.
 */
export function ProjectOverview({
	project,
	updates,
	updatesNext,
	issueStats,
	members,
	activity,
	issues,
	canWrite,
	currentUserId,
	onNewIssue,
}: {
	project: { id: string; brief: string };
	updates: ProjectUpdate[];
	updatesNext?: string;
	issueStats: ProjectIssueStats;
	members: ProjectMember[];
	activity: ActivityEvent[];
	issues: IssueSummary[];
	canWrite: boolean;
	currentUserId: string;
	onNewIssue: () => void;
}) {
	const router = useRouter();
	const locale = getLocale();
	const [composer, setComposer] = useState<"new" | { updateId: string } | null>(
		null,
	);
	const editingId =
		composer !== null && typeof composer === "object"
			? composer.updateId
			: null;
	const [health, setHealth] = useState<ProjectUpdateHealth>("on_track");
	const [body, setBody] = useState("");
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState("");
	const [olderUpdates, setOlderUpdates] = useState<ProjectUpdate[]>([]);
	const [nextCursor, setNextCursor] = useState(updatesNext);
	const [loadingMore, setLoadingMore] = useState(false);
	const [moreError, setMoreError] = useState("");
	const [deleting, setDeleting] = useState<ProjectUpdate | null>(null);
	const [deleteBusy, setDeleteBusy] = useState(false);
	const [deleteError, setDeleteError] = useState("");
	const [previousUpdates, setPreviousUpdates] = useState(updates);
	const [previousUpdatesNext, setPreviousUpdatesNext] = useState(updatesNext);

	// a reloaded first page, such as after posting an update, replaces the loaded history
	if (updates !== previousUpdates || updatesNext !== previousUpdatesNext) {
		setPreviousUpdates(updates);
		setPreviousUpdatesNext(updatesNext);
		setOlderUpdates([]);
		setNextCursor(updatesNext);
		setLoadingMore(false);
		setMoreError("");
	}

	const latest = updates[0];
	const earlier = [...updates.slice(1), ...olderUpdates];
	const recentActivity = activity.slice(0, 5);
	const userMembers = members.filter((member) => member.actorKind === "user");
	const sponsorName = (id: string) => {
		const member = userMembers.find((row) => row.actorId === id);
		return member ? memberLabel(member) : id;
	};

	async function loadMore() {
		if (!nextCursor || loadingMore) return;
		setLoadingMore(true);
		setMoreError("");
		try {
			const page = await ok(
				api()
					.api.projects({ id: project.id })
					.updates.get({ query: { cursor: nextCursor, limit: 50 } }),
			);
			setOlderUpdates((current) => [...current, ...page.updates]);
			setNextCursor(page.next);
		} catch {
			setMoreError(m.project_update_load_more_failed());
		} finally {
			setLoadingMore(false);
		}
	}

	function openWrite() {
		setComposer("new");
		setHealth("on_track");
		setBody("");
		setError("");
	}

	function openEdit(update: ProjectUpdate) {
		setComposer({ updateId: update.id });
		setHealth(update.health);
		setBody(update.body);
		setError("");
	}

	function closeComposer() {
		setComposer(null);
		setError("");
	}

	function openDelete(update: ProjectUpdate) {
		setDeleting(update);
		setDeleteError("");
	}

	function closeDelete() {
		if (deleteBusy) return;
		setDeleting(null);
		setDeleteError("");
	}

	async function postUpdate(event: React.FormEvent) {
		event.preventDefault();
		if (saving || !body.trim()) return;
		setSaving(true);
		setError("");
		try {
			if (editingId) {
				await ok(
					api()
						.api.projects({ id: project.id })
						.updates({ updateId: editingId })
						.patch({ health, body }),
				);
			} else {
				await ok(
					api().api.projects({ id: project.id }).updates.post({ health, body }),
				);
			}
			setBody("");
			setHealth("on_track");
			setComposer(null);
			await router.invalidate();
		} catch (e) {
			setError(
				updateErrorText(
					e,
					editingId
						? m.project_update_save_failed
						: m.project_update_error_failed,
				),
			);
		} finally {
			setSaving(false);
		}
	}

	async function confirmDelete() {
		if (!deleting || deleteBusy) return;
		setDeleteBusy(true);
		setDeleteError("");
		try {
			await ok(
				api()
					.api.projects({ id: project.id })
					.updates({ updateId: deleting.id })
					.delete(),
			);
			if (editingId === deleting.id) {
				setComposer(null);
				setBody("");
				setHealth("on_track");
				setError("");
			}
			setDeleting(null);
			await router.invalidate();
		} catch (e) {
			setDeleteError(updateErrorText(e, m.project_update_delete_failed));
		} finally {
			setDeleteBusy(false);
		}
	}

	const isOwner = members.some(
		(member) =>
			member.actorKind === "user" &&
			member.actorId === currentUserId &&
			member.role === "owner",
	);
	const canEditUpdate = (update: ProjectUpdate) =>
		canWrite && update.authorUserId === currentUserId;
	const canDeleteUpdate = (update: ProjectUpdate) =>
		canWrite && (update.authorUserId === currentUserId || isOwner);

	return (
		<div className="flex flex-col gap-6">
			<div className="flex flex-wrap items-center gap-2">
				{canWrite && (
					<Button onClick={onNewIssue}>
						<PlusIcon data-icon="inline-start" />
						{m.issue_new()}
					</Button>
				)}
				{canWrite && (
					<Button variant="outline" onClick={openWrite}>
						<PencilLineIcon data-icon="inline-start" />
						{m.project_update_write()}
					</Button>
				)}
				<Button
					variant="outline"
					nativeButton={false}
					render={
						<Link
							to="/projects/$projectId"
							params={{ projectId: project.id }}
							search={{ tab: "brief" }}
						/>
					}
				>
					<FileTextIcon data-icon="inline-start" />
					{m.project_overview_open_brief()}
				</Button>
			</div>

			<div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
				<div className="flex min-w-0 flex-col gap-6">
					<section className="flex flex-col gap-3">
						<h2 className="text-base font-medium">{m.project_updates()}</h2>
						{composer !== null && canWrite && (
							<form onSubmit={postUpdate} className="flex flex-col gap-3">
								{editingId && (
									<h3 className="text-sm font-medium">
										{m.project_update_edit()}
									</h3>
								)}
								<div className="flex flex-wrap items-center gap-2">
									<span className="text-sm text-muted-foreground">
										{m.project_update_health()}
									</span>
									<ToggleGroup
										aria-label={m.project_update_health()}
										variant="outline"
										size="sm"
										spacing={0}
										disabled={saving}
										value={[health]}
										onValueChange={([next]) => {
											if (
												next === "on_track" ||
												next === "at_risk" ||
												next === "off_track"
											)
												setHealth(next);
										}}
									>
										{healthOrder.map((value) => (
											<ToggleGroupItem key={value} value={value}>
												{healthLabels[value]()}
											</ToggleGroupItem>
										))}
									</ToggleGroup>
								</div>
								<MarkdownEditor
									id="project-update-body"
									ariaLabel={m.project_update_body()}
									value={body}
									onChange={(next) => setBody(next)}
									maxLength={20_000}
									rows={6}
									minHeight="10rem"
									placeholder={m.project_update_placeholder()}
									disabled={saving}
									footer={
										<div className="flex flex-wrap items-center justify-between gap-2">
											<span
												role="status"
												aria-live="polite"
												className="text-sm text-destructive"
											>
												{error}
											</span>
											<div className="flex items-center gap-2">
												<Button
													type="button"
													variant="ghost"
													size="sm"
													disabled={saving}
													onClick={closeComposer}
												>
													{m.cancel()}
												</Button>
												<Button
													type="submit"
													size="sm"
													disabled={saving || !body.trim()}
												>
													{saving
														? m.settings_saving()
														: editingId
															? m.save()
															: m.project_update_post()}
												</Button>
											</div>
										</div>
									}
								/>
							</form>
						)}

						{latest ? (
							<>
								<h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
									{m.project_update_latest()}
								</h3>
								<article className="flex flex-col gap-3 rounded-xl border p-4">
									<header className="flex flex-wrap items-center gap-2 text-sm">
										<HealthBadge health={latest.health} />
										<span className="font-medium">
											{memberName(members, "user", latest.authorUserId)}
										</span>
										<span className="ml-auto text-xs text-muted-foreground">
											{threadTime(latest.createdAt, locale)}
											{wasEdited(latest) && ` · ${m.project_update_edited()}`}
										</span>
										{(canEditUpdate(latest) || canDeleteUpdate(latest)) && (
											<UpdateActions
												onEdit={
													canEditUpdate(latest)
														? () => openEdit(latest)
														: undefined
												}
												onDelete={
													canDeleteUpdate(latest)
														? () => openDelete(latest)
														: undefined
												}
											/>
										)}
									</header>
									<MarkdownPreview value={latest.body} />
								</article>
								{earlier.length > 0 && (
									<div className="flex flex-col gap-2">
										<h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
											{m.project_update_history()}
										</h3>
										<ul className="flex flex-col gap-2">
											{earlier.map((update) => (
												<li
													key={update.id}
													className="relative rounded-lg border px-3 py-2"
												>
													<details>
														<summary className="flex cursor-pointer flex-wrap items-center gap-2 pr-8 text-sm">
															<HealthBadge health={update.health} />
															<span className="font-medium">
																{memberName(
																	members,
																	"user",
																	update.authorUserId,
																)}
															</span>
															<span className="ml-auto text-xs text-muted-foreground">
																{threadTime(update.createdAt, locale)}
																{wasEdited(update) &&
																	` · ${m.project_update_edited()}`}
															</span>
														</summary>
														<div className="pt-3">
															<MarkdownPreview value={update.body} />
														</div>
													</details>
													{(canEditUpdate(update) ||
														canDeleteUpdate(update)) && (
														<div className="absolute right-2 top-1.5">
															<UpdateActions
																onEdit={
																	canEditUpdate(update)
																		? () => openEdit(update)
																		: undefined
																}
																onDelete={
																	canDeleteUpdate(update)
																		? () => openDelete(update)
																		: undefined
																}
															/>
														</div>
													)}
												</li>
											))}
										</ul>
									</div>
								)}
								{nextCursor && (
									<div className="flex flex-col items-center gap-2">
										<Button
											type="button"
											variant="outline"
											size="sm"
											disabled={loadingMore}
											onClick={() => void loadMore()}
										>
											{loadingMore && (
												<Loader2Icon
													data-icon="inline-start"
													className="animate-spin"
												/>
											)}
											{m.project_update_load_more()}
										</Button>
										{moreError && (
											<p className="text-sm text-destructive">{moreError}</p>
										)}
									</div>
								)}
							</>
						) : (
							composer === null && (
								<Empty className="border">
									<EmptyHeader>
										<EmptyTitle>{m.project_update_empty()}</EmptyTitle>
										{canWrite && (
											<EmptyDescription>
												{m.project_update_empty_hint()}
											</EmptyDescription>
										)}
									</EmptyHeader>
									{canWrite && (
										<EmptyContent>
											<Button size="sm" onClick={openWrite}>
												<PencilLineIcon data-icon="inline-start" />
												{m.project_update_first()}
											</Button>
										</EmptyContent>
									)}
								</Empty>
							)
						)}
					</section>

					<section className="flex flex-col gap-2">
						<div className="flex items-center justify-between gap-2">
							<h2 className="text-base font-medium">
								{m.project_overview_activity()}
							</h2>
							<Link
								to="/projects/$projectId"
								params={{ projectId: project.id }}
								search={{ tab: "activity" }}
								className="text-xs text-muted-foreground hover:text-foreground"
							>
								{m.project_overview_view_all_activity()}
							</Link>
						</div>
						{recentActivity.length ? (
							<ul className="flex flex-col divide-y rounded-xl border">
								{recentActivity.map((event) => (
									<li
										key={event.id}
										className="flex flex-wrap items-center gap-2 px-4 py-2.5 text-sm"
									>
										<span className="font-medium">
											{event.actorKind === "system"
												? m.activity_system()
												: memberName(members, event.actorKind, event.actorId)}
										</span>
										{activityKindLabel(event.kind)}
										<Badge variant="outline">
											{activitySubjectTitle(event, members, issues)}
										</Badge>
										<span className="ml-auto text-xs text-muted-foreground">
											{threadTime(event.createdAt, locale)}
										</span>
									</li>
								))}
							</ul>
						) : (
							<p className="rounded-xl border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">
								{m.activity_empty()}
							</p>
						)}
					</section>
				</div>

				<aside className="flex min-w-0 flex-col gap-4">
					<section className="flex flex-col gap-2 rounded-xl border p-4">
						<div className="flex items-center justify-between gap-2">
							<h2 className="text-sm font-medium">{m.project_brief()}</h2>
							<Link
								to="/projects/$projectId"
								params={{ projectId: project.id }}
								search={{ tab: "brief" }}
								className="text-xs text-muted-foreground hover:text-foreground"
							>
								{m.project_overview_open_brief()}
							</Link>
						</div>
						{project.brief.trim() ? (
							<div className="max-h-56 overflow-hidden">
								<MarkdownPreview value={project.brief} />
							</div>
						) : (
							<p className="text-sm text-muted-foreground">
								{m.project_brief_empty()}
							</p>
						)}
					</section>

					<section className="flex flex-col gap-3 rounded-xl border p-4">
						<h2 className="text-sm font-medium">
							{m.project_overview_progress()}
						</h2>
						<dl className="grid grid-cols-2 gap-2">
							{(
								[
									["todo", issueStats.todo],
									["active", issueStats.active],
									["done", issueStats.done],
									["canceled", issueStats.canceled],
								] as const
							).map(([type, count]) => (
								<div key={type} className="rounded-lg border px-3 py-2">
									<dt className="text-xs text-muted-foreground">
										{statusTypeLabels[type]()}
									</dt>
									<dd className="text-lg font-semibold tabular-nums">
										{count}
									</dd>
								</div>
							))}
						</dl>
						<p className="text-xs text-muted-foreground">
							{m.project_overview_total_issues({ count: issueStats.total })}
						</p>
					</section>

					<section className="flex flex-col gap-3 rounded-xl border p-4">
						<h2 className="text-sm font-medium">
							{m.project_overview_members()}
						</h2>
						<ul className="flex flex-col gap-2.5">
							{members.map((member) => (
								<li
									key={`${member.actorKind}:${member.actorId}`}
									className="flex items-start gap-2"
								>
									{member.actorKind === "agent" ? (
										<span className="flex size-7 shrink-0 items-center justify-center rounded-full border bg-muted">
											<BotIcon className="size-3.5" />
										</span>
									) : (
										<Avatar className="size-7">
											<AvatarFallback className="text-[11px] font-medium uppercase">
												{memberLabel(member).charAt(0)}
											</AvatarFallback>
										</Avatar>
									)}
									<div className="min-w-0 flex-1">
										<div className="flex flex-wrap items-center gap-1">
											<span className="truncate text-sm font-medium">
												{memberLabel(member)}
											</span>
											<Badge variant="outline">
												{roleLabels[member.role]()}
											</Badge>
											{member.actorKind === "agent" && (
												<Badge variant="secondary">
													<BotIcon />
													{m.member_agent_badge()}
												</Badge>
											)}
										</div>
										{member.actorKind === "agent" && member.sponsorUserId && (
											<p className="truncate text-xs text-muted-foreground">
												{m.member_sponsor_of({
													name: sponsorName(member.sponsorUserId),
												})}
											</p>
										)}
									</div>
								</li>
							))}
						</ul>
					</section>
				</aside>
			</div>

			<Dialog
				open={!!deleting}
				onOpenChange={(open) => {
					if (!open) closeDelete();
				}}
			>
				<DialogContent>
					<DialogHeader>
						<DialogTitle>{m.project_update_delete_title()}</DialogTitle>
						<DialogDescription>
							{m.project_update_delete_confirm()}
						</DialogDescription>
					</DialogHeader>
					{deleteError && (
						<p className="text-sm text-destructive">{deleteError}</p>
					)}
					<DialogFooter>
						<Button
							type="button"
							variant="outline"
							disabled={deleteBusy}
							onClick={closeDelete}
						>
							{m.cancel()}
						</Button>
						<Button
							type="button"
							variant="destructive"
							disabled={deleteBusy}
							onClick={() => void confirmDelete()}
						>
							{deleteBusy ? m.settings_saving() : m.delete()}
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</div>
	);
}
