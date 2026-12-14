import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import {
	ArrowLeftIcon,
	CheckIcon,
	ChevronDownIcon,
	ChevronUpIcon,
	LinkIcon,
	Trash2Icon,
} from "lucide-react";
import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { CommentFeed } from "#/components/CommentFeed";
import { TypeMark } from "#/components/IssueCard";
import { IssueFieldInputs } from "#/components/IssueForm";
import { IssueProperties, type Person } from "#/components/IssueProperties";
import { Links } from "#/components/Links";
import {
	Breadcrumb,
	BreadcrumbItem,
	BreadcrumbLink,
	BreadcrumbList,
	BreadcrumbPage,
	BreadcrumbSeparator,
} from "#/components/ui/breadcrumb";
import { Button } from "#/components/ui/button";
import { Input } from "#/components/ui/input";
import { Textarea } from "#/components/ui/textarea";
import { api, ok } from "#/lib/api";
import type { CommentPage } from "#/lib/comments";
import {
	editorDraft,
	fieldErrorKeys,
	type IssueDraft,
	type IssuePatch,
	issueSavePlan,
} from "#/lib/issue-editor";
import {
	type IssueDetail,
	type IssueFieldValue,
	type IssueType,
	issueErrorText,
	type ProjectMember,
	type ProjectStatus,
	type TypeField,
	type TypeFields,
} from "#/lib/issues";
import { type ActorKind, memberName, threadTime } from "#/lib/threads";
import { cn } from "#/lib/utils";
import { m } from "#/paraglide/messages";
import { getLocale } from "#/paraglide/runtime";

type ProjectSummary = {
	id: string;
	name: string;
	state: "active" | "archived" | "deleting";
	myRole: "owner" | "editor" | "viewer";
};

type SaveState = "idle" | "saving" | "saved" | "failed";
type ErrorTarget = "" | "title" | "body" | "properties" | "fields";

const eventLabels: Record<string, () => string> = {
	issue_created: m.activity_issue_created,
	issue_deleted: m.activity_issue_deleted,
	status_changed: m.activity_status_changed,
	issue_participant_added: m.activity_issue_participant_added,
	issue_participant_removed: m.activity_issue_participant_removed,
};

/** A custom Field's stored value as the reader sees it, with select and person values shown by name. */
function fieldText(
	field: IssueFieldValue,
	members: ProjectMember[],
	locale: string,
): string {
	const value = field.value;
	if (field.type === "checkbox")
		return value === true ? m.issue_field_yes() : m.issue_field_no();
	if (
		value === null ||
		value === undefined ||
		value === "" ||
		(Array.isArray(value) && value.length === 0)
	)
		return m.issue_field_none();
	if (field.type === "multi_select")
		return (Array.isArray(value) ? value : [])
			.map(
				(id) => field.options.find((option) => option.id === id)?.label ?? id,
			)
			.join(", ");
	if (field.type === "select")
		return (
			field.options.find((option) => option.id === value)?.label ??
			String(value)
		);
	if (field.type === "date")
		return new Date(value as string).toLocaleDateString(locale, {
			dateStyle: "medium",
		});
	if (field.type === "person") {
		const person = value as {
			actorKind?: ActorKind | null;
			actorId?: string | null;
		};
		return (
			memberName(members, person.actorKind ?? null, person.actorId ?? null) ||
			m.issue_unknown()
		);
	}
	return String(value);
}

/** Which control a failed PATCH belongs beside. */
function errorTarget(patch: IssuePatch): ErrorTarget {
	if (patch.title !== undefined) return "title";
	if (patch.body !== undefined) return "body";
	if (patch.fields !== undefined) return "fields";
	return "properties";
}

/**
 * An Issue's overlay: the header with breadcrumbs and previous/next navigation, the main column with its
 * editable title, description and custom Fields, Links and comments, and the Properties rail.
 */
export function IssueDetailView({
	project,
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
	project: ProjectSummary;
	detail: IssueDetail;
	members: ProjectMember[];
	comments: CommentPage;
	/** The Issue ids in the current filtered view, in the order the list or board shows them. */
	issueOrder: string[];
	currentUserId: string;
	canWrite: boolean;
	statuses: ProjectStatus[];
	types: IssueType[];
	typeFields: TypeFields;
}) {
	const router = useRouter();
	const navigate = useNavigate();
	const locale = getLocale();
	const issue = detail.issue;
	const overlayRef = useRef<HTMLElement | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const [copied, setCopied] = useState(false);

	const [draft, setDraftState] = useState<IssueDraft>(() =>
		editorDraft(detail),
	);
	const [saveState, setSaveState] = useState<SaveState>("idle");
	const [saveError, setSaveError] = useState("");
	const [saveErrorTarget, setSaveErrorTarget] = useState<ErrorTarget>("");
	const [missingFields, setMissingFields] = useState<TypeField[]>([]);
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

	const updateDraft = useCallback((next: IssueDraft) => {
		draftRef.current = next;
		setDraftState(next);
	}, []);

	// a failed PATCH puts the properties it optimistically changed back to the saved values
	const revertProperties = useCallback(
		(patch: IssuePatch, baseline: IssueDraft) => {
			const revert: Partial<IssueDraft> = {};
			if (patch.statusId !== undefined) revert.statusId = baseline.statusId;
			if (patch.priority !== undefined) revert.priority = baseline.priority;
			if (patch.typeId !== undefined) revert.typeId = baseline.typeId;
			if (patch.dueAt !== undefined) revert.due = baseline.due;
			if (Object.keys(revert).length)
				updateDraft({ ...draftRef.current, ...revert });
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
			revertProperties(plan.patch, savedRef.current);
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
		const next = editorDraft(detail);
		savedRef.current = next;
		draftRef.current = next;
		setDraftState(next);
	}, [detail, typeFields]);

	useEffect(
		() => () => {
			if (timerRef.current) window.clearTimeout(timerRef.current);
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
			if (event.key === "Escape") {
				event.preventDefault();
				void navigate({
					to: "/projects/$projectId",
					params: { projectId: project.id },
					search: true,
				});
				return;
			}
			const target = event.target as HTMLElement | null;
			if (
				target?.closest(
					'input, textarea, select, [contenteditable="true"], [role="dialog"], [role="menu"], [role="menuitem"], [role="listbox"], [role="option"]',
				)
			)
				return;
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
			await navigator.clipboard.writeText(window.location.href);
			setCopied(true);
			window.setTimeout(() => setCopied(false), 2000);
		} catch {
			// the browser refused clipboard access; the URL stays in the address bar
		}
	}

	async function destroy() {
		if (!window.confirm(m.issue_delete_confirm())) return;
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
										{draft.title || issue.title}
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
									onClick={() => void destroy()}
								>
									<Trash2Icon data-icon="inline-start" />
									{m.issue_delete()}
								</Button>
							)}
						</div>
					</div>
					{error && (
						<p role="alert" className="text-sm text-destructive">
							{error}
						</p>
					)}
				</header>

				{!canWrite && (
					<p className="rounded-lg border border-dashed px-4 py-3 text-sm text-muted-foreground">
						{project.state !== "active"
							? m.project_archived_read_only()
							: m.issue_read_only()}
					</p>
				)}

				<div className="flex flex-col-reverse gap-6 lg:grid lg:grid-cols-[minmax(0,1fr)_20rem] lg:items-start">
					<main className="flex min-w-0 flex-col gap-6">
						<div className="flex items-start gap-2">
							<span className="pt-1.5">
								<TypeMark type={type} />
							</span>
							{canWrite ? (
								<div className="flex min-w-0 flex-1 flex-col gap-1">
									<Input
										id="issue-detail-title"
										aria-label={m.issue_title()}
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
										<p role="alert" className="px-2 text-sm text-destructive">
											{saveError}
										</p>
									)}
								</div>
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
							<div className="flex flex-col gap-1">
								<Textarea
									aria-label={m.issue_body()}
									value={draft.body}
									rows={3}
									placeholder={m.issue_body_placeholder()}
									aria-invalid={saveErrorTarget === "body" ? true : undefined}
									className="min-h-20 resize-none border-transparent bg-transparent px-0 text-sm leading-relaxed shadow-none focus-visible:border-input"
									onChange={(event) =>
										commit({ body: event.currentTarget.value }, "debounced")
									}
									onBlur={() => void saveRef.current()}
								/>
								{saveErrorTarget === "body" && saveError && (
									<p role="alert" className="text-sm text-destructive">
										{saveError}
									</p>
								)}
							</div>
						) : issue.body ? (
							<p className="whitespace-pre-wrap text-sm leading-relaxed">
								{issue.body}
							</p>
						) : (
							<p className="text-sm text-muted-foreground">
								{m.issue_body_empty()}
							</p>
						)}

						<section className="flex flex-col gap-3 rounded-xl border p-4">
							<h2 className="text-sm font-medium">{m.issue_custom_fields()}</h2>
							{canWrite ? (
								<IssueFieldInputs
									fields={fields}
									values={draft.fields}
									members={members}
									onChange={(key, value) =>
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
								/>
							) : detail.fields.length === 0 ? (
								<p className="text-sm text-muted-foreground">
									{m.issue_custom_fields_none()}
								</p>
							) : (
								<dl className="grid grid-cols-[minmax(6rem,auto)_1fr] gap-x-4 gap-y-2 text-sm">
									{detail.fields.map((field) => (
										<Fragment key={field.id}>
											<dt className="text-muted-foreground">{field.name}</dt>
											<dd>{fieldText(field, members, locale)}</dd>
										</Fragment>
									))}
								</dl>
							)}
							{saveErrorTarget === "fields" && saveError && (
								<p role="alert" className="text-sm text-destructive">
									{saveError}
								</p>
							)}
							{missingFields.length > 0 && (
								<div
									role="alert"
									className="flex flex-col gap-1 rounded-md border border-destructive/40 bg-destructive/5 p-2 text-sm text-destructive"
								>
									<p>{m.issue_change_type_required()}</p>
									<ul className="list-inside list-disc">
										{missingFields.map((field) => (
											<li key={field.id}>{field.name}</li>
										))}
									</ul>
								</div>
							)}
						</section>

						<CommentFeed
							projectId={project.id}
							issueId={issue.id}
							page={comments}
							members={members}
							canWrite={canWrite}
						/>

						<Links
							projectId={project.id}
							issueId={issue.id}
							links={detail.links}
							canWrite={canWrite}
						/>

						<section className="flex flex-col gap-3">
							<h2 className="text-sm font-medium text-muted-foreground">
								{m.issue_activity()}
							</h2>
							{detail.activity.length === 0 ? (
								<p className="text-sm text-muted-foreground">
									{m.issue_activity_none()}
								</p>
							) : (
								<ul className="flex flex-col divide-y rounded-xl border">
									{detail.activity.map((event) => (
										<li
											key={event.id}
											className="flex flex-wrap items-center gap-2 px-4 py-3 text-sm"
										>
											<span className="font-medium">
												{event.actorKind === "system"
													? m.activity_system()
													: memberName(members, event.actorKind, event.actorId)}
											</span>
											{(eventLabels[event.kind] ?? (() => event.kind))()}
											<span className="ml-auto text-xs text-muted-foreground">
												{threadTime(event.createdAt, locale)}
											</span>
										</li>
									))}
								</ul>
							)}
						</section>
					</main>

					<IssueProperties
						detail={detail}
						members={members}
						agent={comments.agent}
						statuses={statuses}
						types={types}
						canWrite={canWrite}
						draft={draft}
						onChange={(patch) => commit(patch, "immediate")}
						fieldError={saveErrorTarget === "properties" ? saveError : ""}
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
