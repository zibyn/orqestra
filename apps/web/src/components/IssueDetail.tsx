import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import {
	ArrowLeftIcon,
	CheckIcon,
	ChevronDownIcon,
	ChevronUpIcon,
	LinkIcon,
	Trash2Icon,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { AgentQuestionCard, IssueTimeline } from "#/components/CommentFeed";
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
import { Button } from "#/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader } from "#/components/ui/empty";
import { Field, FieldError, FieldLabel } from "#/components/ui/field";
import { Input } from "#/components/ui/input";
import { useTimeZone } from "#/hooks/use-time-zone";
import { api, ok } from "#/lib/api";
import {
	type CommentPage,
	commentActivity,
	questionAnswerMentions,
} from "#/lib/comments";
import {
	editorDraft,
	fieldErrorKeys,
	type IssueDraft,
	type IssuePatch,
	issueSavePlan,
} from "#/lib/issue-editor";
import {
	dueDateParam,
	type IssueDetail,
	type IssueType,
	issueAgentStatus,
	issueErrorText,
	type TypeField,
	type TypeFields,
	type WorkspaceMember,
	type WorkspaceStatus,
} from "#/lib/issues";
import { cn } from "#/lib/utils";
import { m } from "#/paraglide/messages";

type WorkspaceSummary = {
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
	statuses,
	types,
	typeFields,
}: {
	workspace: WorkspaceSummary;
	detail: IssueDetail;
	members: WorkspaceMember[];
	comments: CommentPage;
	/** The Issue ids in the current filtered view, in the order the list or board shows them. */
	issueOrder: string[];
	currentUserId: string;
	canWrite: boolean;
	statuses: WorkspaceStatus[];
	types: IssueType[];
	typeFields: TypeFields;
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
	const [agentBusy, setAgentBusy] = useState(false);
	const [agentError, setAgentError] = useState("");
	const [peopleBusy, setPeopleBusy] = useState(false);
	const [peopleError, setPeopleError] = useState("");
	const draftRef = useRef(draft);
	const savedRef = useRef(draft);
	const savingRef = useRef(false);
	const queuedRef = useRef(false);
	const timerRef = useRef<number | undefined>(undefined);
	const saveRef = useRef<() => Promise<void>>(async () => {});

	const type = types.find((item) => item.id === draft.typeId) ?? detail.type;
	const fields = typeFields[draft.typeId] ?? [];
	const agentSummary = detail.agentSummary;
	const agentStatus = agentSummary
		? issueAgentStatus(agentSummary)
		: issueAgentStatus(comments);
	const waitingQuestion = agentSummary?.awaitingReply
		? agentSummary.question
		: null;
	const questionInTimeline =
		!!waitingQuestion &&
		comments.comments.some(
			(comment) =>
				commentActivity(comment).question?.question ===
				waitingQuestion.question,
		);
	const fallbackQuestion =
		waitingQuestion && !questionInTimeline ? waitingQuestion : null;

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
					.api.workspaces({ id: workspace.id })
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
	}, [canWrite, issue.id, workspace.id, revertProperties, router, typeFields]);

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

	async function changeLead(leadUserId: string | null) {
		if ((issue.leadUserId ?? null) === leadUserId) return;
		setLeadBusy(true);
		setLeadError("");
		try {
			await ok(
				api()
					.api.workspaces({ id: workspace.id })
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

	// an answer goes through the same comment endpoint as the discussion composer
	async function answerQuestion(text: string) {
		if (!canWrite || answering !== null) return;
		setAnswering(text);
		setAnswerError("");
		try {
			await ok(
				api()
					.api.workspaces({ id: workspace.id })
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

	async function assignAgent(agentId: string, wake: boolean) {
		setAgentBusy(true);
		setAgentError("");
		try {
			await ok(
				api()
					.api.workspaces({ id: workspace.id })
					.issues({ issueId: issue.id })
					.assign.post({ agentId, wake }),
			);
			await router.invalidate();
		} catch (e) {
			setAgentError(issueErrorText(e));
		} finally {
			setAgentBusy(false);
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

						{fallbackQuestion && (
							<AgentQuestionCard
								id="issue-question"
								question={fallbackQuestion.question}
								suggestions={fallbackQuestion.suggestions}
								status="waiting"
								answering={answering}
								canWrite={canWrite}
								onAnswer={(text) => void answerQuestion(text)}
							/>
						)}

						<IssueTimeline
							key={issue.id}
							workspaceId={workspace.id}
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
						agentStatus={agentStatus}
						agentBusy={agentBusy}
						agentError={agentError}
						peopleBusy={peopleBusy}
						peopleError={peopleError}
						onAddParticipant={(member) => void addParticipant(member)}
						onRemoveParticipant={(person) => void removeParticipant(person)}
						onAssignAgent={(agentId, wake) => void assignAgent(agentId, wake)}
					/>
				</div>
			</article>
		</div>
	);
}
