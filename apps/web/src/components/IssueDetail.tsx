import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import {
	ArrowLeftIcon,
	BotIcon,
	CheckIcon,
	ChevronDownIcon,
	ChevronUpIcon,
	CircleCheckIcon,
	CircleDotIcon,
	CircleIcon,
	CircleXIcon,
	CornerDownRightIcon,
	LinkIcon,
	PlusIcon,
	Trash2Icon,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { MessageResponse } from "#/components/ai-elements/message";
import { IssueTimeline } from "#/components/CommentFeed";
import { TypeMark } from "#/components/IssueCard";
import { IssueProperties, type Person } from "#/components/IssueProperties";
import { MarkdownEditor } from "#/components/MarkdownEditor";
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
import {
	Breadcrumb,
	BreadcrumbItem,
	BreadcrumbLink,
	BreadcrumbList,
	BreadcrumbPage,
	BreadcrumbSeparator,
} from "#/components/ui/breadcrumb";
import { Bubble, BubbleContent } from "#/components/ui/bubble";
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
import { Field, FieldError, FieldLabel } from "#/components/ui/field";
import { Input } from "#/components/ui/input";
import { Spinner } from "#/components/ui/spinner";
import { useTimeZone } from "#/hooks/use-time-zone";
import { api, ok } from "#/lib/api";
import { type CommentPage, questionAnswerMentions } from "#/lib/comments";
import {
	editorDraft,
	fieldErrorKeys,
	type IssueDraft,
	type IssuePatch,
	issueSavePlan,
} from "#/lib/issue-editor";
import {
	agentStatusLabels,
	dueDateParam,
	type IssueDetail,
	type IssueListSummary,
	type IssueRelationKind,
	type IssueType,
	issueAgentStatus,
	issueErrorText,
	memberLabel,
	type ProjectMember,
	type ProjectStatus,
	type TypeField,
	type TypeFields,
} from "#/lib/issues";
import { memberName } from "#/lib/threads";
import { cn } from "#/lib/utils";
import { m } from "#/paraglide/messages";

type ProjectSummary = {
	id: string;
	name: string;
	state: "active" | "archived" | "deleting";
	myRole: "owner" | "editor" | "viewer";
};

type SaveState = "idle" | "saving" | "saved" | "failed";
type ErrorTarget = "" | "title" | "body" | "properties" | "fields";

/** Which control a failed PATCH belongs beside. */
function errorTarget(patch: IssuePatch): ErrorTarget {
	if (patch.title !== undefined) return "title";
	if (patch.body !== undefined) return "body";
	if (patch.fields !== undefined) return "fields";
	return "properties";
}

/** A Status's icon for sub-issue rows. */
function StatusIcon({ status }: { status: ProjectStatus }) {
	if (status.type === "done") return <CircleCheckIcon className="size-3.5" />;
	if (status.type === "canceled") return <CircleXIcon className="size-3.5" />;
	if (status.type === "active") return <CircleDotIcon className="size-3.5" />;
	return <CircleIcon className="size-3.5" />;
}

/**
 * An Issue's overlay: the header with breadcrumbs and previous/next navigation, the main column with its
 * editable title, description, Links and comments, and the Properties rail.
 */
export function IssueDetailView({
	project,
	detail,
	members,
	issues,
	comments,
	issueOrder,
	currentUserId,
	canWrite,
	statuses,
	types,
	typeFields,
	onAddSubIssue,
}: {
	project: ProjectSummary;
	detail: IssueDetail;
	members: ProjectMember[];
	issues: IssueListSummary[];
	comments: CommentPage;
	/** The Issue ids in the current filtered view, in the order the list or board shows them. */
	issueOrder: string[];
	currentUserId: string;
	canWrite: boolean;
	statuses: ProjectStatus[];
	types: IssueType[];
	typeFields: TypeFields;
	onAddSubIssue: () => void;
}) {
	const router = useRouter();
	const navigate = useNavigate();
	const timeZone = useTimeZone();
	const issue = detail.issue;
	const overlayRef = useRef<HTMLElement | null>(null);
	const [busy, setBusy] = useState(false);
	const [confirmDelete, setConfirmDelete] = useState(false);
	const [error, setError] = useState("");
	const [copied, setCopied] = useState(false);

	const [draft, setDraftState] = useState<IssueDraft>(() =>
		editorDraft(detail, timeZone),
	);
	const [saveState, setSaveState] = useState<SaveState>("idle");
	const [saveError, setSaveError] = useState("");
	const [saveErrorTarget, setSaveErrorTarget] = useState<ErrorTarget>("");
	const [missingFields, setMissingFields] = useState<TypeField[]>([]);
	const [leadBusy, setLeadBusy] = useState(false);
	const [leadError, setLeadError] = useState("");
	const [answering, setAnswering] = useState<string | null>(null);
	const [answerError, setAnswerError] = useState("");
	const [peopleBusy, setPeopleBusy] = useState(false);
	const [peopleError, setPeopleError] = useState("");
	const [relationsBusy, setRelationsBusy] = useState(false);
	const [relationsError, setRelationsError] = useState("");
	const draftRef = useRef(draft);
	const savedRef = useRef(draft);
	const savingRef = useRef(false);
	const queuedRef = useRef(false);
	const timerRef = useRef<number | undefined>(undefined);
	const saveRef = useRef<() => Promise<void>>(async () => {});

	const type = types.find((item) => item.id === draft.typeId) ?? detail.type;
	const fields = typeFields[draft.typeId] ?? [];
	const subIssues = [...detail.subIssues].sort((a, b) => a.number - b.number);
	const issueById = new Map(issues.map((item) => [item.id, item]));
	const agentParticipants = detail.participants.filter(
		(participant) => participant.actorKind === "agent",
	);
	const agentMembers = members.filter((member) => member.actorKind === "agent");
	const agentSummary = detail.agentSummary;
	const primaryAgentId =
		agentSummary?.agentId ??
		comments.agent?.id ??
		agentParticipants[0]?.actorId ??
		null;
	const primaryAgent = primaryAgentId
		? {
				id: primaryAgentId,
				name:
					memberName(members, "agent", primaryAgentId) ||
					agentParticipants.find(
						(participant) => participant.actorId === primaryAgentId,
					)?.name ||
					(comments.agent?.id === primaryAgentId
						? comments.agent.name
						: null) ||
					primaryAgentId,
			}
		: null;
	const agentStatus = agentSummary
		? issueAgentStatus(agentSummary)
		: issueAgentStatus(comments);
	const waitingQuestion = agentSummary?.awaitingReply
		? agentSummary.question
		: null;
	const failureText =
		agentStatus === "failed" && agentSummary?.failure
			? agentSummary.failure === "spending_limit"
				? m.run_failed_spending_limit()
				: m.run_failed()
			: "";

	const updateDraft = useCallback((next: IssueDraft) => {
		draftRef.current = next;
		setDraftState(next);
	}, []);

	// a failed PATCH puts the properties it optimistically changed back to the saved values, unless
	// the user changed that property again while the request was in flight (then the newer value stays
	// queued and is sent next)
	const revertProperties = useCallback(
		(patch: IssuePatch, baseline: IssueDraft, keepType = false) => {
			const current = draftRef.current;
			const revert: Partial<IssueDraft> = {};
			if (patch.statusId !== undefined && current.statusId === patch.statusId)
				revert.statusId = baseline.statusId;
			if (patch.priority !== undefined && current.priority === patch.priority)
				revert.priority = baseline.priority;
			if (
				!keepType &&
				patch.typeId !== undefined &&
				current.typeId === patch.typeId
			)
				revert.typeId = baseline.typeId;
			if (
				patch.dueAt !== undefined &&
				(dueDateParam(current.due)?.getTime() ?? null) ===
					(patch.dueAt?.getTime() ?? null)
			)
				revert.due = baseline.due;
			if (patch.parentId !== undefined && current.parentId === patch.parentId)
				revert.parentId = baseline.parentId;
			if (Object.keys(revert).length) updateDraft({ ...current, ...revert });
		},
		[updateDraft],
	);

	const save = useCallback(async () => {
		if (!canWrite) return;
		if (savingRef.current) {
			queuedRef.current = true;
			return;
		}
		if (timerRef.current) {
			window.clearTimeout(timerRef.current);
			timerRef.current = undefined;
		}
		const plan = issueSavePlan(
			savedRef.current,
			draftRef.current,
			typeFields[draftRef.current.typeId] ?? [],
		);
		if (plan.kind === "noop") return;
		if (plan.kind === "invalid") {
			setSaveState("failed");
			setSaveError(
				plan.titleRequired
					? m.issue_title_required()
					: m.field_error_required(),
			);
			setSaveErrorTarget(plan.titleRequired ? "title" : "fields");
			setMissingFields(plan.missingFields);
			return;
		}
		const snapshot = draftRef.current;
		const attemptedTypeId = snapshot.typeId;
		savingRef.current = true;
		setSaveState("saving");
		setSaveError("");
		setSaveErrorTarget("");
		setMissingFields([]);
		try {
			await ok(
				api()
					.api.projects({ id: project.id })
					.issues({ issueId: issue.id })
					.patch(plan.patch),
			);
			savedRef.current = snapshot;
			setSaveState("saved");
			await router.invalidate();
		} catch (e) {
			setSaveState("failed");
			setSaveError(issueErrorText(e));
			setSaveErrorTarget(errorTarget(plan.patch));
			const keys = fieldErrorKeys(e);
			setMissingFields(
				(typeFields[attemptedTypeId] ?? []).filter((field) =>
					keys.includes(field.key),
				),
			);
			// a Type change refused for missing required Fields keeps the new Type so its inputs stay
			revertProperties(
				plan.patch,
				savedRef.current,
				plan.patch.typeId !== undefined && keys.length > 0,
			);
		} finally {
			savingRef.current = false;
			if (queuedRef.current) {
				queuedRef.current = false;
				void saveRef.current();
			}
		}
	}, [canWrite, issue.id, project.id, revertProperties, router, typeFields]);

	useEffect(() => {
		saveRef.current = save;
	}, [save]);

	const commit = useCallback(
		(patch: Partial<IssueDraft>, mode: "immediate" | "debounced") => {
			if (!canWrite) return;
			updateDraft({ ...draftRef.current, ...patch });
			setSaveError("");
			setSaveErrorTarget("");
			setMissingFields([]);
			if (timerRef.current) window.clearTimeout(timerRef.current);
			if (mode === "immediate") {
				void saveRef.current();
			} else {
				timerRef.current = window.setTimeout(() => void saveRef.current(), 800);
			}
		},
		[canWrite, updateDraft],
	);

	// the server's copy replaces the draft only while nothing local is unsaved
	useEffect(() => {
		if (savingRef.current) return;
		const plan = issueSavePlan(
			savedRef.current,
			draftRef.current,
			typeFields[draftRef.current.typeId] ?? [],
		);
		if (plan.kind !== "noop") return;
		const next = editorDraft(detail, timeZone);
		savedRef.current = next;
		draftRef.current = next;
		setDraftState(next);
	}, [detail, typeFields, timeZone]);

	useEffect(
		() => () => {
			if (timerRef.current === undefined) return;
			window.clearTimeout(timerRef.current);
			timerRef.current = undefined;
			void saveRef.current();
		},
		[],
	);

	const position = issueOrder.indexOf(issue.id);
	const total = issueOrder.length;
	const previousId = position > 0 ? issueOrder[position - 1] : null;
	const nextId =
		position >= 0 && position + 1 < total ? issueOrder[position + 1] : null;

	const goTo = useCallback(
		(issueId: string | null) => {
			if (!issueId) return;
			void navigate({
				to: "/projects/$projectId/issues/$issueId",
				params: { projectId: project.id, issueId },
				search: true,
				replace: true,
			});
		},
		[navigate, project.id],
	);

	// focus moves into the overlay on open and back to the list on close
	useEffect(() => {
		const previous =
			document.activeElement instanceof HTMLElement
				? document.activeElement
				: null;
		overlayRef.current?.focus();
		return () => {
			if (previous?.isConnected) previous.focus();
		};
	}, []);

	// an Inbox Question row opens here with #issue-question: focus the Question, else the discussion
	useEffect(() => {
		if (window.location.hash !== "#issue-question") return;
		const question = document.getElementById("issue-question");
		if (question) {
			question.scrollIntoView({ block: "start" });
			question.focus({ preventScroll: true });
			return;
		}
		const section = document.getElementById("issue-discussion");
		section?.scrollIntoView({ block: "start" });
		section
			?.querySelector<HTMLElement>("textarea, [contenteditable='true']")
			?.focus({ preventScroll: true });
	}, []);

	// Esc closes the overlay; j/k and the arrows walk the current filtered order while focus is not in a field
	useEffect(() => {
		function onKeyDown(event: KeyboardEvent) {
			if (
				event.defaultPrevented ||
				event.metaKey ||
				event.ctrlKey ||
				event.altKey
			)
				return;
			const target = event.target as HTMLElement | null;
			if (
				target?.closest(
					'input, textarea, select, [contenteditable="true"], [role=dialog], [role=alertdialog], [role=menu], [role=menuitem], [role=listbox], [role=option]',
				)
			)
				return;
			if (event.key === "Escape") {
				event.preventDefault();
				void navigate({
					to: "/projects/$projectId",
					params: { projectId: project.id },
					search: true,
				});
				return;
			}
			if (event.key === "j" || event.key === "ArrowDown") {
				event.preventDefault();
				goTo(nextId);
			} else if (event.key === "k" || event.key === "ArrowUp") {
				event.preventDefault();
				goTo(previousId);
			}
		}
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [navigate, project.id, nextId, previousId, goTo]);

	const canDelete =
		canWrite &&
		(project.myRole === "owner" ||
			(issue.createdByKind === "user" && issue.createdById === currentUserId));

	async function copyLink() {
		try {
			await navigator.clipboard.writeText(
				`${window.location.origin}/projects/${project.id}/issues/${issue.id}`,
			);
			setCopied(true);
			window.setTimeout(() => setCopied(false), 2000);
		} catch {
			// the browser refused clipboard access; the URL stays in the address bar
		}
	}

	async function destroy() {
		setConfirmDelete(false);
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
				search: true,
			});
		} catch (e) {
			setError(issueErrorText(e));
			setBusy(false);
		}
	}

	async function changeLead(leadUserId: string | null) {
		if ((issue.leadUserId ?? null) === leadUserId) return;
		setLeadBusy(true);
		setLeadError("");
		try {
			await ok(
				api()
					.api.projects({ id: project.id })
					.issues({ issueId: issue.id })
					.patch({ leadUserId }),
			);
			await router.invalidate();
		} catch (e) {
			setLeadError(issueErrorText(e));
		} finally {
			setLeadBusy(false);
		}
	}

	function openDiscussion() {
		const section = document.getElementById("issue-discussion");
		section?.scrollIntoView({ behavior: "smooth", block: "start" });
		section
			?.querySelector<HTMLElement>("textarea, [contenteditable='true']")
			?.focus({ preventScroll: true });
	}

	// an answer goes through the same comment endpoint as the discussion composer
	async function answerQuestion(text: string) {
		if (!canWrite || answering !== null) return;
		setAnswering(text);
		setAnswerError("");
		try {
			await ok(
				api()
					.api.projects({ id: project.id })
					.issues({ issueId: issue.id })
					.comments.post({
						text,
						mentions: questionAnswerMentions(
							detail.agentSummary?.agentId ?? comments.agent?.id,
						),
					}),
			);
			await router.invalidate();
		} catch (e) {
			setAnswerError(issueErrorText(e));
		} finally {
			setAnswering(null);
		}
	}

	async function addParticipant(member: ProjectMember) {
		setPeopleBusy(true);
		setPeopleError("");
		try {
			await ok(
				api()
					.api.projects({ id: project.id })
					.issues({ issueId: issue.id })
					.participants.post({
						actorKind: member.actorKind,
						actorId: member.actorId,
					}),
			);
			await router.invalidate();
		} catch (e) {
			setPeopleError(issueErrorText(e));
		} finally {
			setPeopleBusy(false);
		}
	}

	async function removeParticipant(person: Person) {
		setPeopleBusy(true);
		setPeopleError("");
		try {
			await ok(
				api()
					.api.projects({ id: project.id })
					.issues({ issueId: issue.id })
					.participants({ actorKind: person.actorKind })({
						actorId: person.actorId,
					})
					.delete(),
			);
			await router.invalidate();
		} catch (e) {
			setPeopleError(issueErrorText(e));
		} finally {
			setPeopleBusy(false);
		}
	}

	async function assignAgent(agentId: string, wake: boolean) {
		setPeopleBusy(true);
		setPeopleError("");
		try {
			await ok(
				api()
					.api.projects({ id: project.id })
					.issues({ issueId: issue.id })
					.assign.post({ agentId, wake }),
			);
			await router.invalidate();
		} catch (e) {
			setPeopleError(issueErrorText(e));
		} finally {
			setPeopleBusy(false);
		}
	}

	async function addRelation(
		relatedIssueId: string,
		kind: IssueRelationKind,
	): Promise<boolean> {
		setRelationsBusy(true);
		setRelationsError("");
		try {
			await ok(
				api()
					.api.projects({ id: project.id })
					.issues({ issueId: issue.id })
					.relations.post({ relatedIssueId, kind }),
			);
			await router.invalidate();
			return true;
		} catch (e) {
			setRelationsError(issueErrorText(e));
			return false;
		} finally {
			setRelationsBusy(false);
		}
	}

	async function removeRelation(relationId: string): Promise<boolean> {
		setRelationsBusy(true);
		setRelationsError("");
		try {
			await ok(
				api()
					.api.projects({ id: project.id })
					.issues({ issueId: issue.id })
					.relations({ relationId })
					.delete(),
			);
			await router.invalidate();
			return true;
		} catch (e) {
			setRelationsError(issueErrorText(e));
			return false;
		} finally {
			setRelationsBusy(false);
		}
	}

	return (
		<div className="mx-auto flex min-h-0 w-full max-w-6xl flex-1 flex-col gap-6 overflow-y-auto px-4 py-6">
			<article
				ref={overlayRef}
				role="document"
				tabIndex={-1}
				aria-labelledby="issue-detail-title"
				className="flex flex-col gap-6 outline-none"
			>
				<header className="flex flex-col gap-3 border-b pb-4">
					<div className="flex flex-wrap items-center gap-2">
						<Button
							variant="ghost"
							size="icon"
							aria-label={m.issue_back()}
							nativeButton={false}
							render={
								<Link
									to="/projects/$projectId"
									params={{ projectId: project.id }}
									search
								/>
							}
						>
							<ArrowLeftIcon />
						</Button>
						<Breadcrumb className="min-w-0 flex-1">
							<BreadcrumbList>
								<BreadcrumbItem>
									<BreadcrumbLink
										render={
											<Link
												to="/projects/$projectId"
												params={{ projectId: project.id }}
												search
											/>
										}
									>
										{project.name}
									</BreadcrumbLink>
								</BreadcrumbItem>
								<BreadcrumbSeparator />
								<BreadcrumbItem>
									<BreadcrumbLink
										render={
											<Link
												to="/projects/$projectId"
												params={{ projectId: project.id }}
												search
											/>
										}
									>
										{m.project_tab_issues()}
									</BreadcrumbLink>
								</BreadcrumbItem>
								<BreadcrumbSeparator />
								<BreadcrumbItem className="min-w-0">
									<BreadcrumbPage className="truncate">
										#{issue.number} — {draft.title || issue.title}
									</BreadcrumbPage>
								</BreadcrumbItem>
							</BreadcrumbList>
						</Breadcrumb>
						<div className="flex items-center gap-1">
							{saveState !== "idle" && (
								<span
									role="status"
									aria-live="polite"
									className={cn(
										"px-1 text-xs",
										saveState === "failed"
											? "text-destructive"
											: "text-muted-foreground",
									)}
								>
									{saveState === "saving"
										? m.issue_saving()
										: saveState === "saved"
											? m.issue_saved()
											: m.issue_save_failed()}
								</span>
							)}
							{saveState === "failed" && (
								<Button
									variant="ghost"
									size="sm"
									onClick={() => void saveRef.current()}
								>
									{m.issue_retry()}
								</Button>
							)}
							<span className="px-1 text-xs tabular-nums text-muted-foreground">
								{position >= 0 ? `${position + 1} / ${total}` : `– / ${total}`}
							</span>
							<Button
								variant="ghost"
								size="icon"
								aria-label={m.issue_previous()}
								disabled={!previousId}
								onClick={() => goTo(previousId)}
							>
								<ChevronUpIcon />
							</Button>
							<Button
								variant="ghost"
								size="icon"
								aria-label={m.issue_next()}
								disabled={!nextId}
								onClick={() => goTo(nextId)}
							>
								<ChevronDownIcon />
							</Button>
							<Button variant="ghost" size="sm" onClick={() => void copyLink()}>
								{copied ? (
									<CheckIcon data-icon="inline-start" />
								) : (
									<LinkIcon data-icon="inline-start" />
								)}
								{copied ? m.issue_copy_link_done() : m.issue_copy_link()}
							</Button>
							{canDelete && (
								<Button
									variant="ghost"
									size="sm"
									disabled={busy}
									onClick={() => setConfirmDelete(true)}
								>
									<Trash2Icon data-icon="inline-start" />
									{m.issue_delete()}
								</Button>
							)}
						</div>
					</div>
					{error && (
						<Alert variant="destructive">
							<AlertDescription>{error}</AlertDescription>
						</Alert>
					)}
				</header>

				<AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
					<AlertDialogContent>
						<AlertDialogHeader>
							<AlertDialogTitle>{m.issue_delete()}</AlertDialogTitle>
							<AlertDialogDescription>
								{m.issue_delete_confirm()}
							</AlertDialogDescription>
						</AlertDialogHeader>
						<AlertDialogFooter>
							<AlertDialogCancel>{m.cancel()}</AlertDialogCancel>
							<AlertDialogAction
								variant="destructive"
								disabled={busy}
								onClick={() => void destroy()}
							>
								{m.issue_delete()}
							</AlertDialogAction>
						</AlertDialogFooter>
					</AlertDialogContent>
				</AlertDialog>

				{primaryAgent && (
					<Bubble variant="muted" className="w-full max-w-full">
						<BubbleContent className="flex w-full flex-col gap-2">
							<div className="flex flex-wrap items-center gap-2">
								<BotIcon className="size-4 shrink-0" />
								<span className="font-medium">{primaryAgent.name}</span>
								<Badge
									variant="outline"
									title={m.issue_agent_status_title()}
									className="gap-1.5"
								>
									{agentStatus === "running" ? (
										<Spinner className="text-signal" />
									) : (
										<span
											className={cn(
												"size-1.5 rounded-full",
												agentStatus === "failed"
													? "bg-destructive"
													: agentStatus === "waiting"
														? "bg-warning"
														: "bg-muted-foreground/50",
											)}
										/>
									)}
									{agentStatusLabels[agentStatus]()}
								</Badge>
								{failureText && (
									<span className="text-xs text-destructive">
										{failureText}
									</span>
								)}
								<div className="ml-auto flex items-center gap-1">
									<Button
										type="button"
										variant="outline"
										size="sm"
										onClick={openDiscussion}
									>
										{m.issue_agent_open_discussion()}
									</Button>
									{canWrite && (
										<DropdownMenu>
											<DropdownMenuTrigger
												render={
													<Button
														type="button"
														variant="outline"
														size="sm"
														disabled={peopleBusy || agentMembers.length === 0}
													/>
												}
											>
												<BotIcon data-icon="inline-start" />
												{m.issue_assign()}
											</DropdownMenuTrigger>
											<DropdownMenuContent align="end">
												<DropdownMenuGroup>
													<DropdownMenuLabel>
														{m.issue_assign_agent()}
													</DropdownMenuLabel>
													{agentMembers.map((member) => (
														<DropdownMenuItem
															key={member.actorId}
															onClick={() =>
																void assignAgent(member.actorId, false)
															}
														>
															{memberLabel(member)}
														</DropdownMenuItem>
													))}
												</DropdownMenuGroup>
											</DropdownMenuContent>
										</DropdownMenu>
									)}
								</div>
							</div>
							{waitingQuestion && (
								<Bubble variant="outline" className="max-w-full self-start">
									<BubbleContent className="flex w-full flex-col items-start gap-2">
										<p className="text-xs font-medium text-muted-foreground">
											{m.comment_question()}
										</p>
										<MessageResponse>
											{waitingQuestion.question}
										</MessageResponse>
										{waitingQuestion.suggestions.length > 0 && (
											<div className="flex flex-wrap items-center gap-2">
												<span className="text-xs text-muted-foreground">
													{m.comment_suggested_replies()}
												</span>
												{waitingQuestion.suggestions.map((suggestion, i) => (
													<Button
														// biome-ignore lint/suspicious/noArrayIndexKey: two suggestions may share a text
														key={`${suggestion}-${i}`}
														type="button"
														variant="outline"
														size="sm"
														disabled={!canWrite || answering !== null}
														onClick={() => void answerQuestion(suggestion)}
													>
														{answering === suggestion && (
															<Spinner data-icon="inline-start" />
														)}
														{suggestion}
													</Button>
												))}
											</div>
										)}
										{answerError && (
											<Alert variant="destructive" className="w-full">
												<AlertDescription>{answerError}</AlertDescription>
											</Alert>
										)}
									</BubbleContent>
								</Bubble>
							)}
						</BubbleContent>
					</Bubble>
				)}

				{!canWrite && (
					<Alert>
						<AlertDescription>
							{project.state !== "active"
								? m.project_archived_read_only()
								: m.issue_read_only()}
						</AlertDescription>
					</Alert>
				)}

				<div className="flex flex-col-reverse gap-6 lg:grid lg:grid-cols-[minmax(0,1fr)_20rem] lg:items-start">
					<main className="flex min-w-0 flex-col gap-6">
						{detail.parent && (
							<div className="flex min-w-0 items-center gap-1.5 text-sm text-muted-foreground">
								<CornerDownRightIcon className="size-4 shrink-0" />
								<span>{m.issue_parent()}:</span>
								<Link
									to="/projects/$projectId/issues/$issueId"
									params={{
										projectId: project.id,
										issueId: detail.parent.id,
									}}
									search
									className="min-w-0 truncate hover:text-foreground hover:underline"
								>
									<span className="tabular-nums">#{detail.parent.number}</span>{" "}
									{detail.parent.title}
								</Link>
							</div>
						)}
						<div className="flex items-start gap-2">
							<span className="pt-1.5">
								<TypeMark type={type} />
							</span>
							<span className="pt-1 text-3xl font-semibold tabular-nums text-muted-foreground">
								#{issue.number}
							</span>
							{canWrite ? (
								<Field
									data-invalid={saveErrorTarget === "title" ? true : undefined}
									className="min-w-0 flex-1 gap-1"
								>
									<FieldLabel htmlFor="issue-detail-title" className="sr-only">
										{m.issue_title()}
									</FieldLabel>
									<Input
										id="issue-detail-title"
										value={draft.title}
										maxLength={200}
										aria-invalid={
											saveErrorTarget === "title" ? true : undefined
										}
										className="h-auto rounded-lg border-transparent bg-transparent px-2 py-1 text-3xl font-semibold tracking-tight shadow-none focus-visible:border-input"
										onChange={(event) =>
											commit({ title: event.currentTarget.value }, "debounced")
										}
										onBlur={() => void saveRef.current()}
									/>
									{saveErrorTarget === "title" && saveError && (
										<FieldError className="px-2">{saveError}</FieldError>
									)}
								</Field>
							) : (
								<h1
									id="issue-detail-title"
									className="-mx-2 min-w-0 flex-1 px-2 py-1 text-3xl font-semibold tracking-tight"
								>
									{issue.title}
								</h1>
							)}
						</div>

						{canWrite ? (
							<Field
								data-invalid={saveErrorTarget === "body" ? true : undefined}
								className="gap-1"
							>
								<FieldLabel htmlFor="issue-detail-body" className="sr-only">
									{m.issue_body()}
								</FieldLabel>
								<MarkdownEditor
									id="issue-detail-body"
									value={draft.body}
									placeholder={m.issue_body_placeholder()}
									ariaLabel={m.issue_body()}
									ariaInvalid={saveErrorTarget === "body"}
									minHeight="5.5rem"
									onChange={(body) => commit({ body }, "debounced")}
									onBlur={() => void saveRef.current()}
								/>
								{saveErrorTarget === "body" && saveError && (
									<FieldError>{saveError}</FieldError>
								)}
							</Field>
						) : issue.body ? (
							<MarkdownEditor value={issue.body} onChange={() => {}} readOnly />
						) : (
							<Empty className="p-4">
								<EmptyHeader>
									<EmptyDescription>{m.issue_body_empty()}</EmptyDescription>
								</EmptyHeader>
							</Empty>
						)}

						{(subIssues.length > 0 || canWrite) && (
							<section
								aria-labelledby="issue-sub-issues-heading"
								className="flex flex-col gap-2"
							>
								<div className="flex flex-wrap items-center gap-2">
									<h2
										id="issue-sub-issues-heading"
										className="text-sm font-medium text-muted-foreground"
									>
										{m.issue_sub_issues()}
									</h2>
									<span className="text-xs text-muted-foreground tabular-nums">
										{m.issue_sub_issues_progress({
											done: detail.progress.done,
											total: detail.progress.total,
										})}
									</span>
								</div>
								{subIssues.length === 0 ? (
									<Empty className="p-4">
										<EmptyHeader>
											<EmptyDescription>
												{m.issue_sub_issues_empty()}
											</EmptyDescription>
										</EmptyHeader>
									</Empty>
								) : (
									<ul className="flex flex-col gap-1">
										{subIssues.map((subIssue) => {
											const participants =
												issueById.get(subIssue.id)?.participants ?? [];
											const names = participants
												.map((participant) =>
													memberName(
														members,
														participant.actorKind,
														participant.actorId,
													),
												)
												.filter(Boolean);
											return (
												<li
													key={subIssue.id}
													className="flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 text-sm"
												>
													<TypeMark type={subIssue.type} />
													<span
														className="flex items-center gap-1 text-xs text-muted-foreground"
														title={subIssue.status.name}
													>
														<StatusIcon status={subIssue.status} />
														{subIssue.status.name}
													</span>
													<Link
														to="/projects/$projectId/issues/$issueId"
														params={{
															projectId: project.id,
															issueId: subIssue.id,
														}}
														search
														className="min-w-0 flex-1 truncate font-medium hover:underline"
													>
														<span className="mr-1.5 font-normal text-muted-foreground tabular-nums">
															#{subIssue.number}
														</span>
														{subIssue.title}
													</Link>
													{participants.length > 0 && (
														<span className="ml-auto flex items-center gap-1 text-xs text-muted-foreground">
															{participants.slice(0, 3).map((participant) => {
																const name = memberName(
																	members,
																	participant.actorKind,
																	participant.actorId,
																);
																return (
																	<Avatar
																		key={`${participant.actorKind}:${participant.actorId}`}
																		size="sm"
																		title={name}
																	>
																		<AvatarFallback className="text-[10px] font-medium uppercase">
																			{participant.actorKind === "agent" ? (
																				<BotIcon className="size-3" />
																			) : (
																				name.charAt(0)
																			)}
																		</AvatarFallback>
																	</Avatar>
																);
															})}
															{names.length > 0 && (
																<span className="max-w-40 truncate">
																	{names.join(", ")}
																</span>
															)}
														</span>
													)}
												</li>
											);
										})}
									</ul>
								)}
								{canWrite && (
									<div>
										<Button
											type="button"
											variant="outline"
											size="sm"
											onClick={onAddSubIssue}
										>
											<PlusIcon data-icon="inline-start" />
											{m.issue_sub_issue_add()}
										</Button>
									</div>
								)}
							</section>
						)}

						<IssueTimeline
							key={issue.id}
							projectId={project.id}
							issueId={issue.id}
							page={comments}
							activity={detail.activity}
							members={members}
							canWrite={canWrite}
							answerError={answerError}
							onAnswer={(text) => void answerQuestion(text)}
							answering={answering}
						/>
					</main>

					<IssueProperties
						detail={detail}
						members={members}
						issues={issues}
						agent={comments.agent}
						statuses={statuses}
						types={types}
						fields={fields}
						canWrite={canWrite}
						draft={draft}
						onChange={(patch) => commit(patch, "immediate")}
						onFieldChange={(key, value) =>
							commit(
								{
									fields: {
										...draftRef.current.fields,
										[key]: value,
									},
								},
								"immediate",
							)
						}
						fieldError={saveErrorTarget === "properties" ? saveError : ""}
						fieldsError={saveErrorTarget === "fields" ? saveError : ""}
						missingFields={missingFields}
						leadBusy={leadBusy}
						leadError={leadError}
						onLeadChange={(leadUserId) => void changeLead(leadUserId)}
						peopleBusy={peopleBusy}
						peopleError={peopleError}
						onAddParticipant={(member) => void addParticipant(member)}
						onRemoveParticipant={(person) => void removeParticipant(person)}
						onAssignAgent={(agentId, wake) => void assignAgent(agentId, wake)}
						relationsBusy={relationsBusy}
						relationsError={relationsError}
						onAddRelation={addRelation}
						onRemoveRelation={removeRelation}
					/>
				</div>
			</article>
		</div>
	);
}
