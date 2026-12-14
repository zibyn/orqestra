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
import { IssueProperties } from "#/components/IssueProperties";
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
import { api, ok } from "#/lib/api";
import type { CommentPage } from "#/lib/comments";
import {
	type IssueDetail,
	type IssueFieldValue,
	issueErrorText,
	type ProjectMember,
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

/**
 * An Issue's overlay: the header with breadcrumbs and previous/next navigation, the main column with its title,
 * description, Fields, Links and comments, and the read-only Properties rail.
 */
export function IssueDetailView({
	project,
	detail,
	members,
	comments,
	issueOrder,
	currentUserId,
	canWrite,
}: {
	project: ProjectSummary;
	detail: IssueDetail;
	members: ProjectMember[];
	comments: CommentPage;
	/** The Issue ids in the current filtered view, in the order the list or board shows them. */
	issueOrder: string[];
	currentUserId: string;
	canWrite: boolean;
}) {
	const router = useRouter();
	const navigate = useNavigate();
	const locale = getLocale();
	const issue = detail.issue;
	const overlayRef = useRef<HTMLElement | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const [copied, setCopied] = useState(false);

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
										{issue.title}
									</BreadcrumbPage>
								</BreadcrumbItem>
							</BreadcrumbList>
						</Breadcrumb>
						<div className="flex items-center gap-1">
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
								<TypeMark type={detail.type} />
							</span>
							<h1
								id="issue-detail-title"
								className={cn(
									"-mx-2 min-w-0 flex-1 rounded-lg px-2 py-1 text-3xl font-semibold tracking-tight",
									canWrite && "hover:bg-muted/40",
								)}
							>
								{issue.title}
							</h1>
						</div>

						{issue.body ? (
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
							{detail.fields.length === 0 ? (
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
					/>
				</div>
			</article>
		</div>
	);
}
