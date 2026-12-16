import { useForm, useSelector } from "@tanstack/react-form";
import { Link, useRouter } from "@tanstack/react-router";
import {
	BotIcon,
	ChevronDownIcon,
	FileTextIcon,
	MoreHorizontalIcon,
	PencilLineIcon,
	Trash2Icon,
} from "lucide-react";
import { Fragment, useState } from "react";
import { z } from "zod";
import { AgentStatusBadge } from "#/components/AgentStatusBadge";
import { MarkdownEditor, MarkdownPreview } from "#/components/MarkdownEditor";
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
	CardHeader,
	CardTitle,
} from "#/components/ui/card";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "#/components/ui/collapsible";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuGroup,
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
import {
	Field,
	FieldError,
	FieldGroup,
	FieldTitle,
} from "#/components/ui/field";
import {
	Item,
	ItemContent,
	ItemGroup,
	ItemSeparator,
} from "#/components/ui/item";
import { Spinner } from "#/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "#/components/ui/toggle-group";
import {
	activityKindLabel,
	activitySubjectTitle,
} from "#/components/WorkspaceActivity";
import { useTimeZone } from "#/hooks/use-time-zone";
import type { AgentRunStatus } from "#/lib/agents";
import { api, ok } from "#/lib/api";
import { formErrorMessage } from "#/lib/form-errors";
import { memberLabel, statusTypeLabels } from "#/lib/issues";
import {
	healthClasses,
	healthLabels,
	roleLabels,
	type WorkspaceUpdateHealth,
} from "#/lib/labels";
import {
	type ActivityEvent,
	type IssueSummary,
	memberName,
	threadTime,
	type WorkspaceMember,
} from "#/lib/threads";
import { m } from "#/paraglide/messages";
import { getLocale } from "#/paraglide/runtime";

export type WorkspaceUpdate = {
	id: string;
	workspaceId: string;
	authorUserId: string;
	health: WorkspaceUpdateHealth;
	body: string;
	createdAt: Date | string;
	updatedAt: Date | string;
};

export type WorkspaceIssueStats = {
	total: number;
	todo: number;
	active: number;
	done: number;
	canceled: number;
};

const healthOrder: WorkspaceUpdateHealth[] = [
	"on_track",
	"at_risk",
	"off_track",
];

const updateErrorTexts: Record<string, () => string> = {
	invalid: m.workspace_update_error_invalid,
	invalid_health: m.workspace_update_error_invalid,
	required: m.workspace_update_error_body,
	too_long: m.workspace_update_error_too_long,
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

function updateSchema() {
	return z.object({
		health: z.enum(["on_track", "at_risk", "off_track"]),
		body: z
			.string()
			.refine((body) => body.trim().length > 0, m.workspace_update_error_body())
			.refine(
				(body) => body.length <= 20_000,
				m.workspace_update_error_too_long(),
			),
	});
}

/** Whether an Update has been edited after it was posted. */
const wasEdited = (update: WorkspaceUpdate) =>
	new Date(update.updatedAt).getTime() > new Date(update.createdAt).getTime();

export function HealthBadge({ health }: { health: WorkspaceUpdateHealth }) {
	return (
		<Badge
			variant={health === "off_track" ? "destructive" : "outline"}
			className={healthClasses[health]}
		>
			{healthLabels[health]()}
		</Badge>
	);
}

/** The menu on a Workspace Update: edit for its creator, delete for its creator or the Workspace Owner. */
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
						aria-label={m.workspace_update_actions()}
					/>
				}
			>
				<MoreHorizontalIcon />
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end">
				<DropdownMenuGroup>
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
				</DropdownMenuGroup>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

/**
 * The Workspace's Overview: status update actions, the latest status update with its history and composer, the Brief
 * summary, exact Issue counts, Members and Agents, and recent Activity.
 */
export function WorkspaceOverview({
	workspace,
	updates,
	updatesNext,
	issueStats,
	members,
	activity,
	issues,
	canWrite,
	currentUserId,
	agentStatuses,
}: {
	workspace: { id: string; brief: string };
	updates: WorkspaceUpdate[];
	updatesNext?: string;
	issueStats: WorkspaceIssueStats;
	members: WorkspaceMember[];
	activity: ActivityEvent[];
	issues: IssueSummary[];
	canWrite: boolean;
	currentUserId: string;
	agentStatuses: Record<string, AgentRunStatus>;
}) {
	const router = useRouter();
	const locale = getLocale();
	const timeZone = useTimeZone();
	const [composer, setComposer] = useState<
		"new" | { update: WorkspaceUpdate } | null
	>(null);
	const [composerKey, setComposerKey] = useState(0);
	const editingId =
		composer !== null && typeof composer === "object"
			? composer.update.id
			: null;
	const [olderUpdates, setOlderUpdates] = useState<WorkspaceUpdate[]>([]);
	const [nextCursor, setNextCursor] = useState(updatesNext);
	const [loadingMore, setLoadingMore] = useState(false);
	const [moreError, setMoreError] = useState("");
	const [deleting, setDeleting] = useState<WorkspaceUpdate | null>(null);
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
	const agentStatusOf = (member: WorkspaceMember) =>
		agentStatuses[member.actorId] ?? "idle";

	async function loadMore() {
		if (!nextCursor || loadingMore) return;
		setLoadingMore(true);
		setMoreError("");
		try {
			const page = await ok(
				api()
					.api.workspaces({ id: workspace.id })
					.updates.get({ query: { cursor: nextCursor, limit: 50 } }),
			);
			setOlderUpdates((current) => [...current, ...page.updates]);
			setNextCursor(page.next);
		} catch {
			setMoreError(m.workspace_update_load_more_failed());
		} finally {
			setLoadingMore(false);
		}
	}

	function openWrite() {
		setComposer("new");
		setComposerKey((key) => key + 1);
	}

	function openEdit(update: WorkspaceUpdate) {
		setComposer({ update });
		setComposerKey((key) => key + 1);
	}

	function closeComposer() {
		setComposer(null);
	}

	function openDelete(update: WorkspaceUpdate) {
		setDeleting(update);
		setDeleteError("");
	}

	function closeDelete() {
		if (deleteBusy) return;
		setDeleting(null);
		setDeleteError("");
	}

	async function confirmDelete() {
		if (!deleting || deleteBusy) return;
		setDeleteBusy(true);
		setDeleteError("");
		try {
			await ok(
				api()
					.api.workspaces({ id: workspace.id })
					.updates({ updateId: deleting.id })
					.delete(),
			);
			if (editingId === deleting.id) setComposer(null);
			setDeleting(null);
			await router.invalidate();
		} catch (e) {
			setDeleteError(updateErrorText(e, m.workspace_update_delete_failed));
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
	const canEditUpdate = (update: WorkspaceUpdate) =>
		canWrite && update.authorUserId === currentUserId;
	const canDeleteUpdate = (update: WorkspaceUpdate) =>
		canWrite && (update.authorUserId === currentUserId || isOwner);

	return (
		<div className="flex flex-col gap-6">
			<div className="flex flex-wrap items-center gap-2">
				{canWrite && (
					<Button variant="outline" onClick={openWrite}>
						<PencilLineIcon data-icon="inline-start" />
						{m.workspace_update_write()}
					</Button>
				)}
				<Button
					variant="outline"
					nativeButton={false}
					render={
						<Link
							to="/workspaces/$workspaceId"
							params={{ workspaceId: workspace.id }}
							search={{ tab: "context", context: "brief" }}
						/>
					}
				>
					<FileTextIcon data-icon="inline-start" />
					{m.workspace_overview_open_brief()}
				</Button>
			</div>

			<div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
				<div className="flex min-w-0 flex-col gap-6">
					<section className="flex flex-col gap-3">
						<h2 className="text-base font-medium">{m.workspace_updates()}</h2>
						{composer !== null && canWrite && (
							<UpdateComposer
								key={composerKey}
								workspaceId={workspace.id}
								update={
									typeof composer === "object" ? composer.update : undefined
								}
								onClose={closeComposer}
							/>
						)}

						{latest ? (
							<>
								<h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
									{m.workspace_update_latest()}
								</h3>
								<Card>
									<CardHeader>
										<CardTitle className="flex flex-wrap items-center gap-2 text-sm">
											<HealthBadge health={latest.health} />
											<span>
												{memberName(members, "user", latest.authorUserId)}
											</span>
											<span className="ml-auto text-xs font-normal text-muted-foreground">
												{threadTime(latest.createdAt, locale, timeZone)}
												{wasEdited(latest) &&
													` · ${m.workspace_update_edited()}`}
											</span>
										</CardTitle>
										{(canEditUpdate(latest) || canDeleteUpdate(latest)) && (
											<CardAction>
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
											</CardAction>
										)}
									</CardHeader>
									<CardContent>
										<MarkdownPreview value={latest.body} />
									</CardContent>
								</Card>
								{earlier.length > 0 && (
									<div className="flex flex-col gap-2">
										<h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
											{m.workspace_update_history()}
										</h3>
										<ul className="flex flex-col gap-2">
											{earlier.map((update) => (
												<li
													key={update.id}
													className="relative rounded-lg border px-3 py-2"
												>
													<Collapsible>
														<CollapsibleTrigger className="group flex w-full cursor-pointer flex-wrap items-center gap-2 pr-8 text-left text-sm">
															<HealthBadge health={update.health} />
															<span className="font-medium">
																{memberName(
																	members,
																	"user",
																	update.authorUserId,
																)}
															</span>
															<span className="ml-auto text-xs text-muted-foreground">
																{threadTime(update.createdAt, locale, timeZone)}
																{wasEdited(update) &&
																	` · ${m.workspace_update_edited()}`}
															</span>
															<ChevronDownIcon className="size-4 shrink-0 text-muted-foreground transition-transform group-data-[panel-open]:rotate-180" />
														</CollapsibleTrigger>
														<CollapsibleContent>
															<div className="pt-3">
																<MarkdownPreview value={update.body} />
															</div>
														</CollapsibleContent>
													</Collapsible>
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
											{loadingMore && <Spinner data-icon="inline-start" />}
											{m.workspace_update_load_more()}
										</Button>
										{moreError && (
											<Alert variant="destructive">
												<AlertDescription>{moreError}</AlertDescription>
											</Alert>
										)}
									</div>
								)}
							</>
						) : (
							composer === null && (
								<Empty className="border">
									<EmptyHeader>
										<EmptyTitle>{m.workspace_update_empty()}</EmptyTitle>
										{canWrite && (
											<EmptyDescription>
												{m.workspace_update_empty_hint()}
											</EmptyDescription>
										)}
									</EmptyHeader>
									{canWrite && (
										<EmptyContent>
											<Button size="sm" onClick={openWrite}>
												<PencilLineIcon data-icon="inline-start" />
												{m.workspace_update_first()}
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
								{m.workspace_overview_activity()}
							</h2>
							<Link
								to="/workspaces/$workspaceId"
								params={{ workspaceId: workspace.id }}
								search={{ tab: "activity" }}
								className="text-xs text-muted-foreground hover:text-foreground"
							>
								{m.workspace_overview_view_all_activity()}
							</Link>
						</div>
						{recentActivity.length ? (
							<ItemGroup className="gap-0 rounded-xl border">
								{recentActivity.map((event, index) => (
									<Fragment key={event.id}>
										{index > 0 && <ItemSeparator className="my-0" />}
										<Item size="sm" className="flex-wrap">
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
												{threadTime(event.createdAt, locale, timeZone)}
											</span>
										</Item>
									</Fragment>
								))}
							</ItemGroup>
						) : (
							<Empty className="border">
								<EmptyHeader>
									<EmptyTitle>{m.activity_empty()}</EmptyTitle>
								</EmptyHeader>
							</Empty>
						)}
					</section>
				</div>

				<aside className="flex min-w-0 flex-col gap-4">
					<Card size="sm">
						<CardHeader>
							<CardTitle>{m.workspace_brief()}</CardTitle>
							<CardAction>
								<Link
									to="/workspaces/$workspaceId"
									params={{ workspaceId: workspace.id }}
									search={{ tab: "context", context: "brief" }}
									className="text-xs text-muted-foreground hover:text-foreground"
								>
									{m.workspace_overview_open_brief()}
								</Link>
							</CardAction>
						</CardHeader>
						<CardContent>
							{workspace.brief.trim() ? (
								<div className="max-h-56 overflow-hidden">
									<MarkdownPreview value={workspace.brief} />
								</div>
							) : (
								<Empty className="p-4">
									<EmptyHeader>
										<EmptyTitle className="text-sm font-normal text-muted-foreground">
											{m.workspace_brief_empty()}
										</EmptyTitle>
									</EmptyHeader>
								</Empty>
							)}
						</CardContent>
					</Card>

					<Card size="sm">
						<CardHeader>
							<CardTitle>{m.workspace_overview_progress()}</CardTitle>
						</CardHeader>
						<CardContent>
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
								{m.workspace_overview_total_issues({ count: issueStats.total })}
							</p>
						</CardContent>
					</Card>

					<Card size="sm">
						<CardHeader>
							<CardTitle>{m.workspace_overview_members()}</CardTitle>
						</CardHeader>
						<CardContent>
							<ItemGroup className="gap-2.5">
								{members.map((member) => (
									<Item
										key={`${member.actorKind}:${member.actorId}`}
										size="xs"
										className="items-start p-0"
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
										<ItemContent className="min-w-0 flex-1">
											<div className="flex flex-wrap items-center gap-1">
												<span className="truncate text-sm font-medium">
													{memberLabel(member)}
												</span>
												<Badge variant="outline">
													{roleLabels[member.role]()}
												</Badge>
												{member.actorKind === "agent" && (
													<>
														<Badge variant="secondary">
															<BotIcon />
															{m.member_agent_badge()}
														</Badge>
														<AgentStatusBadge
															status={agentStatusOf(member)}
															title={m.issue_agent_status_title()}
														/>
													</>
												)}
											</div>
											{member.actorKind === "agent" && member.sponsorUserId && (
												<p className="truncate text-xs text-muted-foreground">
													{m.member_sponsor_of({
														name: sponsorName(member.sponsorUserId),
													})}
												</p>
											)}
										</ItemContent>
									</Item>
								))}
							</ItemGroup>
						</CardContent>
					</Card>
				</aside>
			</div>

			<AlertDialog
				open={!!deleting}
				onOpenChange={(open) => {
					if (!open) closeDelete();
				}}
			>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>
							{m.workspace_update_delete_title()}
						</AlertDialogTitle>
						<AlertDialogDescription>
							{m.workspace_update_delete_confirm()}
						</AlertDialogDescription>
					</AlertDialogHeader>
					{deleteError && (
						<Alert variant="destructive">
							<AlertDescription>{deleteError}</AlertDescription>
						</Alert>
					)}
					<AlertDialogFooter>
						<AlertDialogCancel disabled={deleteBusy}>
							{m.cancel()}
						</AlertDialogCancel>
						<AlertDialogAction
							variant="destructive"
							disabled={deleteBusy}
							onClick={() => void confirmDelete()}
						>
							{deleteBusy && <Spinner data-icon="inline-start" />}
							{deleteBusy ? m.settings_saving() : m.delete()}
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</div>
	);
}

/** The Workspace Update composer: posts a new Update, or edits the one given. */
function UpdateComposer({
	workspaceId,
	update,
	onClose,
}: {
	workspaceId: string;
	update?: WorkspaceUpdate;
	onClose: () => void;
}) {
	const router = useRouter();
	const form = useForm({
		defaultValues: {
			health: update?.health ?? ("on_track" as WorkspaceUpdateHealth),
			body: update?.body ?? "",
		},
		validators: { onSubmit: updateSchema() },
		onSubmit: async ({ value, formApi }) => {
			try {
				if (update) {
					await ok(
						api()
							.api.workspaces({ id: workspaceId })
							.updates({ updateId: update.id })
							.patch({ health: value.health, body: value.body }),
					);
				} else {
					await ok(
						api()
							.api.workspaces({ id: workspaceId })
							.updates.post({ health: value.health, body: value.body }),
					);
				}
			} catch (e) {
				formApi.setErrorMap({
					onSubmit: {
						form: {
							message: updateErrorText(
								e,
								update
									? m.workspace_update_save_failed
									: m.workspace_update_error_failed,
							),
						},
						fields: {},
					},
				});
				return;
			}
			onClose();
			await router.invalidate();
		},
	});
	const isSubmitting = useSelector(form.store, (state) => state.isSubmitting);
	const formError = useSelector(form.store, (state) =>
		formErrorMessage(state.errorMap.onSubmit),
	);

	return (
		<form
			onSubmit={(event) => {
				event.preventDefault();
				if (!isSubmitting) void form.handleSubmit();
			}}
			className="flex flex-col gap-3"
		>
			<FieldGroup className="gap-4">
				{update && (
					<h3 className="text-sm font-medium">{m.workspace_update_edit()}</h3>
				)}
				<form.Field name="health">
					{(field) => {
						const isInvalid =
							field.state.meta.isTouched && !field.state.meta.isValid;
						return (
							<Field data-invalid={isInvalid} className="gap-2">
								<FieldTitle id="workspace-update-health">
									{m.workspace_update_health()}
								</FieldTitle>
								<ToggleGroup
									aria-labelledby="workspace-update-health"
									aria-invalid={isInvalid}
									variant="outline"
									size="sm"
									spacing={0}
									disabled={isSubmitting}
									value={[field.state.value]}
									onValueChange={([next]) => {
										if (
											next === "on_track" ||
											next === "at_risk" ||
											next === "off_track"
										)
											field.handleChange(next);
									}}
								>
									{healthOrder.map((value) => (
										<ToggleGroupItem key={value} value={value}>
											{healthLabels[value]()}
										</ToggleGroupItem>
									))}
								</ToggleGroup>
								<FieldError errors={field.state.meta.errors} />
							</Field>
						);
					}}
				</form.Field>
				<form.Field name="body">
					{(field) => {
						const isInvalid =
							field.state.meta.isTouched && !field.state.meta.isValid;
						return (
							<Field data-invalid={isInvalid}>
								<MarkdownEditor
									id="workspace-update-body"
									ariaLabel={m.workspace_update_body()}
									ariaInvalid={isInvalid}
									value={field.state.value}
									onChange={(next) => field.handleChange(next)}
									onBlur={field.handleBlur}
									maxLength={20_000}
									rows={6}
									minHeight="10rem"
									placeholder={m.workspace_update_placeholder()}
									disabled={isSubmitting}
									footer={
										<div className="flex flex-col gap-2">
											{formError && (
												<Alert variant="destructive">
													<AlertDescription>{formError}</AlertDescription>
												</Alert>
											)}
											<div className="flex items-center justify-end gap-2">
												<Button
													type="button"
													variant="ghost"
													size="sm"
													disabled={isSubmitting}
													onClick={onClose}
												>
													{m.cancel()}
												</Button>
												<Button
													type="submit"
													size="sm"
													disabled={isSubmitting || !field.state.value.trim()}
												>
													{isSubmitting && <Spinner data-icon="inline-start" />}
													{isSubmitting
														? m.settings_saving()
														: update
															? m.save()
															: m.workspace_update_post()}
												</Button>
											</div>
										</div>
									}
								/>
								<FieldError errors={field.state.meta.errors} />
							</Field>
						);
					}}
				</form.Field>
			</FieldGroup>
		</form>
	);
}
