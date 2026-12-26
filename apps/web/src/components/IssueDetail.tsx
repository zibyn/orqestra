import {
	Link,
	useNavigate,
	useRouter,
	useRouterState,
} from "@tanstack/react-router";
import {
	ArrowLeftIcon,
	CheckIcon,
	ChevronDownIcon,
	ChevronUpIcon,
	LinkIcon,
	Trash2Icon,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
	AgentQuestionCard,
	DeliverableList,
	IssueTimeline,
} from "#/components/CommentFeed";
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
import { Button } from "#/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "#/components/ui/dialog";
import { Empty, EmptyDescription, EmptyHeader } from "#/components/ui/empty";
import { Field, FieldError, FieldLabel } from "#/components/ui/field";
import { Input } from "#/components/ui/input";
import { Spinner } from "#/components/ui/spinner";
import { api, ok } from "#/lib/api";
import {
	type Comment,
	type CommentPage,
	commentActivity,
	commentAuthor,
	commentCitation,
	questionAnswer,
} from "#/lib/comments";
import { firstErrorCode } from "#/lib/form-errors";
import {
	editorDraft,
	type IssueDraft,
	type IssuePatch,
	issueSavePlan,
	reconcilePatchBaseline,
} from "#/lib/issue-editor";
import {
	canTriggerIssueWork,
	type IssueDetail,
	issueErrorText,
	issueHash,
	issueHashTarget,
	shouldStopOnTakeOver,
	type WorkspaceMember,
} from "#/lib/issues";
import { memberName } from "#/lib/threads";
import { cn } from "#/lib/utils";
import { m } from "#/paraglide/messages";

type WorkspaceSummary = {
	id: string;
	name: string;
	state: "active" | "archived" | "deleting";
	myRole: "owner" | "editor" | "viewer";
};

type SaveState = "idle" | "saving" | "saved" | "failed";
type ErrorTarget = "" | "title" | "body" | "properties";

/** Which control a failed PATCH belongs beside. */
function errorTarget(patch: IssuePatch): ErrorTarget {
	if (patch.title !== undefined) return "title";
	if (patch.body !== undefined) return "body";
	return "properties";
}

/**
 * An Issue's overlay: the header with breadcrumbs and previous/next navigation, the main column with its
 * editable title, description, Links and comments, and the Properties rail.
 */
export function IssueDetailView({
	workspace,
	detail,
	members,
	comments,
	issueOrder,
	currentUserId,
	canWrite,
}: {
	workspace: WorkspaceSummary;
	detail: IssueDetail;
	members: WorkspaceMember[];
	comments: CommentPage;
	/** The Issue ids in the current filtered view, in the order the list shows them. */
	issueOrder: string[];
	currentUserId: string;
	canWrite: boolean;
}) {
	const router = useRouter();
	const navigate = useNavigate();
	const hash = useRouterState({ select: (state) => state.location.hash });
	const issue = detail.issue;
	const canTrigger = canTriggerIssueWork(issue, canWrite);
	const overlayRef = useRef<HTMLElement | null>(null);
	const [busy, setBusy] = useState(false);
	const [confirmDelete, setConfirmDelete] = useState(false);
	const [error, setError] = useState("");
	const [copied, setCopied] = useState(false);

	const [draft, setDraftState] = useState<IssueDraft>(() =>
		editorDraft(detail),
	);
	const [saveState, setSaveState] = useState<SaveState>("idle");
	const [saveError, setSaveError] = useState("");
	const [saveErrorTarget, setSaveErrorTarget] = useState<ErrorTarget>("");
	const [bodyConflict, setBodyConflict] = useState(false);
	const [latestDetail, setLatestDetail] = useState<IssueDetail | null>(null);
	const [latestLoading, setLatestLoading] = useState(false);
	const [answering, setAnswering] = useState<string | null>(null);
	const [answerError, setAnswerError] = useState("");
	const [citeComment, setCiteComment] = useState<Comment | null>(null);
	const [citeText, setCiteText] = useState("");
	const [citeSaving, setCiteSaving] = useState(false);
	const [citeError, setCiteError] = useState("");
	const [takeOverError, setTakeOverError] = useState("");
	const [peopleBusy, setPeopleBusy] = useState(false);
	const [peopleError, setPeopleError] = useState("");
	const draftRef = useRef(draft);
	const savedRef = useRef(draft);
	const bodyVersionRef = useRef(detail.issue.bodyVersion);
	const conflictRef = useRef(false);
	const savingRef = useRef(false);
	const queuedRef = useRef(false);
	const timerRef = useRef<number | undefined>(undefined);
	const saveRef = useRef<() => Promise<void>>(async () => {});

	// Each recorded pending Question appears in the question area; legacy Questions still answer through their Agent
	const recordedQuestions = comments.questions;
	const pendingQuestions = recordedQuestions.filter(
		(question) => question.status === "pending",
	);
	const pendingConversations = new Set(
		pendingQuestions.map((question) => question.conversationId),
	);
	const fallbackQuestions = detail.executions
		.filter((execution) => execution.awaitingReply && execution.question)
		.filter(
			(execution) =>
				!pendingConversations.has(execution.conversationId) &&
				!comments.comments.some(
					(comment) =>
						commentActivity(comment).question?.question ===
							execution.question?.question &&
						comment.sourceConversationId === execution.conversationId,
				),
		);

	const updateDraft = useCallback((next: IssueDraft) => {
		draftRef.current = next;
		setDraftState(next);
	}, []);

	// a failed PATCH puts the properties it optimistically changed back to the saved values, unless
	// the user changed that property again while the request was in flight (then the newer value stays
	// queued and is sent next)
	const revertProperties = useCallback(
		(patch: IssuePatch, baseline: IssueDraft) => {
			const current = draftRef.current;
			const revert: Partial<IssueDraft> = {};
			if (patch.status !== undefined && current.status === patch.status)
				revert.status = baseline.status;
			if (Object.keys(revert).length) updateDraft({ ...current, ...revert });
		},
		[updateDraft],
	);

	const save = useCallback(async () => {
		if (!canWrite || conflictRef.current) return;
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
			bodyVersionRef.current,
		);
		if (plan.kind === "noop") return;
		if (plan.kind === "invalid") {
			setSaveState("failed");
			setSaveError(m.issue_title_required());
			setSaveErrorTarget("title");
			return;
		}
		const snapshot = draftRef.current;
		savingRef.current = true;
		setSaveState("saving");
		setSaveError("");
		setSaveErrorTarget("");
		try {
			const result = await ok(
				api()
					.api.workspaces({ id: workspace.id })
					.issues({ issueId: issue.id })
					.patch(plan.patch),
			);
			const next = reconcilePatchBaseline({
				previous: {
					saved: savedRef.current,
					bodyVersion: bodyVersionRef.current,
				},
				snapshot,
				current: draftRef.current,
				returned: {
					body: result.issue.body,
					bodyVersion: result.issue.bodyVersion,
				},
			});
			savedRef.current = next.baseline.saved;
			bodyVersionRef.current = next.baseline.bodyVersion;
			if (next.draft !== draftRef.current) updateDraft(next.draft);
			conflictRef.current = false;
			setBodyConflict(false);
			setLatestDetail(null);
			setSaveState("saved");
			await router.invalidate();
		} catch (e) {
			const conflict = firstErrorCode(e) === "body_conflict";
			setSaveState("failed");
			setSaveError(issueErrorText(e));
			setSaveErrorTarget(conflict ? "body" : errorTarget(plan.patch));
			if (conflict) {
				conflictRef.current = true;
				setBodyConflict(true);
				setLatestDetail(null);
				queuedRef.current = false;
			}
			revertProperties(plan.patch, savedRef.current);
		} finally {
			savingRef.current = false;
			if (queuedRef.current) {
				queuedRef.current = false;
				void saveRef.current();
			}
		}
	}, [canWrite, issue.id, workspace.id, revertProperties, router, updateDraft]);

	useEffect(() => {
		saveRef.current = save;
	}, [save]);

	const commit = useCallback(
		(patch: Partial<IssueDraft>, mode: "immediate" | "debounced") => {
			if (!canWrite) return;
			if (
				conflictRef.current &&
				(patch.title !== undefined || patch.status !== undefined)
			)
				return;
			updateDraft({ ...draftRef.current, ...patch });
			// a body conflict stays unresolved until the user views and chooses the latest body
			if (conflictRef.current) return;
			setSaveError("");
			setSaveErrorTarget("");
			if (timerRef.current) window.clearTimeout(timerRef.current);
			if (mode === "immediate") {
				void saveRef.current();
			} else {
				timerRef.current = window.setTimeout(() => void saveRef.current(), 800);
			}
		},
		[canWrite, updateDraft],
	);

	// the server's copy replaces the draft only while nothing local is unsaved; a stale baseline
	// stays in place until the user explicitly views and chooses the latest body
	useEffect(() => {
		if (savingRef.current) return;
		const plan = issueSavePlan(
			savedRef.current,
			draftRef.current,
			bodyVersionRef.current,
		);
		if (plan.kind !== "noop") return;
		const next = editorDraft(detail);
		savedRef.current = next;
		draftRef.current = next;
		bodyVersionRef.current = detail.issue.bodyVersion;
		setDraftState(next);
		conflictRef.current = false;
		setBodyConflict(false);
		setLatestDetail(null);
	}, [detail]);

	async function loadLatestBody() {
		if (latestLoading) return;
		setLatestLoading(true);
		try {
			const next = await ok(
				api()
					.api.workspaces({ id: workspace.id })
					.issues({ issueId: issue.id })
					.get(),
			);
			setLatestDetail(next);
		} catch (e) {
			setSaveError(issueErrorText(e));
		} finally {
			setLatestLoading(false);
		}
	}

	function applyLatestBody() {
		if (!latestDetail) return;
		const next = editorDraft(latestDetail);
		savedRef.current = next;
		draftRef.current = next;
		bodyVersionRef.current = latestDetail.issue.bodyVersion;
		setDraftState(next);
		conflictRef.current = false;
		setBodyConflict(false);
		setLatestDetail(null);
		setSaveState("idle");
		setSaveError("");
		setSaveErrorTarget("");
		void router.invalidate();
	}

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
				to: "/workspaces/$workspaceId/issues/$issueId",
				params: { workspaceId: workspace.id, issueId },
				search: true,
				replace: true,
			});
		},
		[navigate, workspace.id],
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

	// a Workbench, Inbox or old deep link opens at its exact Question, delivery or execution;
	// #issue-question and a withdrawn/answered Question still enter the question area
	useEffect(() => {
		const target = issueHashTarget(hash);
		if (!target) return;
		const element = document.getElementById(target.id);
		if (element) {
			element.scrollIntoView({ block: "start" });
			element.focus({ preventScroll: true });
			return;
		}
		if (!target.questionFallback) return;
		const section = document.getElementById("issue-discussion");
		section?.scrollIntoView({ block: "start" });
		section
			?.querySelector<HTMLElement>("textarea, [contenteditable='true']")
			?.focus({ preventScroll: true });
	}, [hash]);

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
					to: "/workspaces/$workspaceId",
					params: { workspaceId: workspace.id },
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
	}, [navigate, workspace.id, nextId, previousId, goTo]);

	const canDelete =
		canWrite &&
		(workspace.myRole === "owner" ||
			(issue.createdByKind === "user" && issue.createdById === currentUserId));

	async function copyLink() {
		try {
			await navigator.clipboard.writeText(
				`${window.location.origin}/workspaces/${workspace.id}/issues/${issue.id}`,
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
					.api.workspaces({ id: workspace.id })
					.issues({ issueId: issue.id })
					.delete(),
			);
			await router.invalidate();
			await navigate({
				to: "/workspaces/$workspaceId",
				params: { workspaceId: workspace.id },
				search: true,
			});
		} catch (e) {
			setError(issueErrorText(e));
			setBusy(false);
		}
	}

	// an answer is bound to its exact Question id; legacy Question replies still use its comment and Agent
	async function answerQuestion(
		text: string,
		target: { comment?: Comment; agentId?: string; questionId?: string },
	) {
		if (!canWrite || answering !== null) return;
		setAnswering(text);
		setAnswerError("");
		const answer = target.comment
			? questionAnswer(target.comment)
			: {
					replyToId: undefined,
					mentions: target.agentId
						? [{ actorKind: "agent" as const, actorId: target.agentId }]
						: [],
				};
		try {
			if (target.questionId) {
				await ok(
					api()
						.api.workspaces({ id: workspace.id })
						.issues({ issueId: issue.id })
						.questions({ questionId: target.questionId })
						.answer.post({ text }),
				);
			} else {
				await ok(
					api()
						.api.workspaces({ id: workspace.id })
						.issues({ issueId: issue.id })
						.comments.post({
							text,
							replyToId: answer.replyToId,
							mentions: answer.mentions,
						}),
				);
			}
			await router.invalidate();
		} catch (e) {
			setAnswerError(issueErrorText(e));
		} finally {
			setAnswering(null);
		}
	}

	/** Opens the short write-back path for one comment's selected conclusion. */
	function openCitation(comment: Comment) {
		if (!canWrite) return;
		setCiteText(comment.text.trim());
		setCiteError("");
		setCiteComment(comment);
	}

	/**
	 * Writes the edited conclusion into the saved Issue body with its author and comment link, using the read
	 * bodyVersion baseline. The comment answer, if any, already happened separately; this never re-answers or wakes.
	 */
	async function saveCitation() {
		if (!citeComment || !canWrite || citeSaving) return;
		const text = citeText.trim();
		if (!text) {
			setCiteError(m.issue_cite_required());
			return;
		}
		setCiteSaving(true);
		setCiteError("");
		try {
			// settle any pending body draft save so the citation appends to the same saved baseline
			const clear = () =>
				issueSavePlan(
					savedRef.current,
					draftRef.current,
					bodyVersionRef.current,
				).kind === "noop";
			if (!clear()) await saveRef.current();
			for (let i = 0; i < 80 && (savingRef.current || queuedRef.current); i++)
				await new Promise((resolve) => setTimeout(resolve, 25));
			if (conflictRef.current || !clear()) {
				setCiteError(m.issue_cite_unsaved());
				return;
			}
			const result = await ok(
				api()
					.api.workspaces({ id: workspace.id })
					.issues({ issueId: issue.id })
					.citations.post({
						commentId: citeComment.id,
						text,
						bodyVersion: bodyVersionRef.current,
					}),
			);
			const next = editorDraft(result);
			savedRef.current = next;
			draftRef.current = next;
			bodyVersionRef.current = result.issue.bodyVersion;
			updateDraft(next);
			conflictRef.current = false;
			setBodyConflict(false);
			setLatestDetail(null);
			setSaveState("saved");
			setSaveError("");
			setSaveErrorTarget("");
			setCiteComment(null);
			setCiteText("");
			setCiteError("");
			await router.invalidate();
		} catch (e) {
			const conflict = firstErrorCode(e) === "body_conflict";
			if (conflict) {
				conflictRef.current = true;
				setBodyConflict(true);
				setLatestDetail(null);
				setSaveState("failed");
				setSaveError(issueErrorText(e));
				setSaveErrorTarget("body");
			}
			setCiteError(issueErrorText(e));
		} finally {
			setCiteSaving(false);
		}
	}

	/** Brings the Issue's comment composer into view so continuing goes through comments or an existing @. */
	function focusComment() {
		const composer = document.getElementById("issue-comment-composer");
		composer?.scrollIntoView({ block: "center" });
		composer?.querySelector("textarea")?.focus();
	}

	// taking over stops the selected current execution root and its descendants through the existing stop entry;
	// continuing stays in the Issue's comments and existing @ rather than starting an Agent automatically
	async function takeOver(conversationId: string) {
		if (!canTrigger) return;
		setTakeOverError("");
		try {
			if (shouldStopOnTakeOver(detail.executions, conversationId)) {
				await ok(
					api()
						.api.workspaces({ id: workspace.id })
						.issues({ issueId: issue.id })
						.executions({ conversationId })
						.stop.post(),
				);
				await router.invalidate();
			}
			focusComment();
		} catch (e) {
			setTakeOverError(issueErrorText(e));
		}
	}

	async function addParticipant(member: WorkspaceMember) {
		setPeopleBusy(true);
		setPeopleError("");
		try {
			await ok(
				api()
					.api.workspaces({ id: workspace.id })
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
					.api.workspaces({ id: workspace.id })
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

	return (
		<div className="mx-auto flex min-h-0 w-full max-w-6xl flex-1 flex-col gap-6 overflow-y-auto px-4 py-4 md:px-6 md:py-5">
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
									to="/workspaces/$workspaceId"
									params={{ workspaceId: workspace.id }}
									search
								/>
							}
						>
							<ArrowLeftIcon />
						</Button>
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
							{saveState === "failed" && !bodyConflict && (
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

				<Dialog
					open={citeComment !== null}
					onOpenChange={(open) => {
						if (!open && !citeSaving) {
							setCiteComment(null);
							setCiteError("");
						}
					}}
				>
					<DialogContent className="max-w-xl">
						<DialogHeader>
							<DialogTitle>{m.issue_cite_title()}</DialogTitle>
							<DialogDescription>
								{m.issue_cite_description()}
							</DialogDescription>
						</DialogHeader>
						{citeComment &&
							(() => {
								const authorName =
									commentAuthor(citeComment, members) ||
									m.comment_author_unknown();
								const citation = commentCitation({
									comment: citeComment,
									authorName,
									workspaceId: workspace.id,
									issueId: issue.id,
									text: citeText,
								});
								const commentHref = `/workspaces/${workspace.id}/issues/${issue.id}#issue-comment-${citeComment.id}`;
								return (
									<div className="flex flex-col gap-3">
										<Field className="gap-1">
											<FieldLabel htmlFor="issue-detail-cite">
												{m.issue_cite_label()}
											</FieldLabel>
											<MarkdownEditor
												id="issue-detail-cite"
												ariaLabel={m.issue_cite_label()}
												value={citeText}
												minHeight="4rem"
												onChange={(value) => setCiteText(value)}
											/>
										</Field>
										<p className="text-xs text-muted-foreground">
											{m.issue_cite_source({ name: authorName })}{" "}
											<a
												href={commentHref}
												className="text-link underline-offset-2 hover:underline"
											>
												#{citeComment.id}
											</a>
										</p>
										<div className="flex flex-col gap-1">
											<span className="text-xs text-muted-foreground">
												{m.issue_cite_preview()}
											</span>
											<pre className="whitespace-pre-wrap rounded-md border bg-muted/30 p-3 font-sans text-xs">
												{citation}
											</pre>
										</div>
										{citeError && (
											<Alert variant="destructive">
												<AlertDescription>{citeError}</AlertDescription>
											</Alert>
										)}
										<DialogFooter>
											<Button
												type="button"
												variant="outline"
												disabled={citeSaving}
												onClick={() => {
													setCiteComment(null);
													setCiteError("");
												}}
											>
												{m.cancel()}
											</Button>
											<Button
												type="button"
												disabled={!citeText.trim() || citeSaving}
												onClick={() => void saveCitation()}
											>
												{citeSaving && <Spinner data-icon="inline-start" />}
												{m.issue_cite_submit()}
											</Button>
										</DialogFooter>
									</div>
								);
							})()}
					</DialogContent>
				</Dialog>

				{issue.status === "closed" && (
					<Alert>
						<AlertDescription className="flex flex-wrap items-center gap-2">
							<span>{m.issue_closed_hint()}</span>
							{canWrite && (
								<Button
									variant="outline"
									size="sm"
									disabled={bodyConflict}
									onClick={() => commit({ status: "open" }, "immediate")}
								>
									{m.issue_reopen()}
								</Button>
							)}
						</AlertDescription>
					</Alert>
				)}

				{!canWrite && (
					<Alert>
						<AlertDescription>
							{workspace.state !== "active"
								? m.workspace_archived_read_only()
								: m.issue_read_only()}
						</AlertDescription>
					</Alert>
				)}

				<div className="flex flex-col-reverse gap-6 lg:grid lg:grid-cols-[minmax(0,1fr)_20rem] lg:items-start">
					<main className="flex min-w-0 flex-col gap-6">
						<div className="flex items-start gap-2">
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
										disabled={bodyConflict}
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
									onBlur={() => {
										if (!conflictRef.current) void saveRef.current();
									}}
								/>
								{saveErrorTarget === "body" && saveError && (
									<FieldError>{saveError}</FieldError>
								)}
								{bodyConflict && (
									<Alert>
										<AlertDescription className="flex flex-col gap-2">
											<span>{m.issue_body_conflict_kept()}</span>
											<span>{m.issue_body_conflict_fields_locked()}</span>
											{latestDetail ? (
												<>
													<span className="text-xs text-muted-foreground">
														{m.issue_body_conflict_latest()}
													</span>
													<MarkdownEditor
														value={latestDetail.issue.body}
														onChange={() => {}}
														readOnly
														minHeight="3rem"
													/>
													<div>
														<Button
															type="button"
															variant="outline"
															size="sm"
															onClick={applyLatestBody}
														>
															{m.issue_body_conflict_use_latest()}
														</Button>
													</div>
												</>
											) : (
												<div>
													<Button
														type="button"
														variant="outline"
														size="sm"
														disabled={latestLoading}
														onClick={() => void loadLatestBody()}
													>
														{latestLoading
															? m.issue_saving()
															: m.issue_body_conflict_view_latest()}
													</Button>
												</div>
											)}
										</AlertDescription>
									</Alert>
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

						{(pendingQuestions.length > 0 || fallbackQuestions.length > 0) && (
							<section
								id="issue-question"
								tabIndex={-1}
								aria-label={m.comment_questions()}
								className="flex scroll-mt-24 flex-col gap-3 outline-none"
							>
								<h2 className="text-sm font-medium text-muted-foreground">
									{m.comment_questions()}
								</h2>
								{pendingQuestions.map((question) => (
									<div
										key={question.id}
										id={issueHash(
											"question",
											question.publicMessageId ?? question.id,
										)}
										tabIndex={-1}
										className="scroll-mt-24 outline-none"
									>
										<AgentQuestionCard
											author={memberName(members, "agent", question.agentId)}
											question={question.question}
											suggestions={question.suggestions}
											status="waiting"
											answering={answering}
											canWrite={canWrite}
											onAnswer={(text) =>
												void answerQuestion(text, {
													questionId: question.id,
												})
											}
										/>
									</div>
								))}
								{fallbackQuestions.map((execution) => (
									<div
										key={execution.conversationId}
										id={issueHash(
											"question",
											execution.question?.messageId ?? execution.conversationId,
										)}
										tabIndex={-1}
										className="scroll-mt-24 outline-none"
									>
										<AgentQuestionCard
											author={memberName(members, "agent", execution.agentId)}
											question={execution.question?.question ?? ""}
											suggestions={execution.question?.suggestions ?? []}
											status="waiting"
											answering={answering}
											canWrite={canWrite}
											onAnswer={(text) =>
												void answerQuestion(text, {
													agentId: execution.agentId,
												})
											}
										/>
									</div>
								))}
							</section>
						)}

						{takeOverError && (
							<Alert variant="destructive">
								<AlertDescription>{takeOverError}</AlertDescription>
							</Alert>
						)}
						<DeliverableList
							workspaceId={workspace.id}
							issueId={issue.id}
							conversationId={comments.conversationId}
							deliverables={comments.deliverables}
							members={members}
							bodyVersion={detail.issue.bodyVersion}
							canWrite={canWrite}
							canTrigger={canTrigger}
							onContinue={focusComment}
							onTakeOver={(deliverable) =>
								void takeOver(deliverable.conversationId)
							}
						/>

						<IssueTimeline
							key={issue.id}
							workspaceId={workspace.id}
							issueId={issue.id}
							page={comments}
							activity={detail.activity}
							members={members}
							canWrite={canWrite}
							answerError={answerError}
							onAnswer={(text, comment) =>
								void answerQuestion(text, { comment })
							}
							onTakeOverExecution={
								canTrigger
									? (conversationId) => void takeOver(conversationId)
									: undefined
							}
							onCite={canWrite ? openCitation : undefined}
							answering={answering}
						/>
					</main>

					<IssueProperties
						detail={detail}
						members={members}
						canWrite={canWrite}
						draft={draft}
						onChange={(patch) => commit(patch, "immediate")}
						statusDisabled={bodyConflict}
						fieldError={saveErrorTarget === "properties" ? saveError : ""}
						peopleBusy={peopleBusy}
						peopleError={peopleError}
						onAddParticipant={(member) => void addParticipant(member)}
						onRemoveParticipant={(person) => void removeParticipant(person)}
					/>
				</div>
			</article>
		</div>
	);
}
