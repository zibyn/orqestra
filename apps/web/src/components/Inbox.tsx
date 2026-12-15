import { Link, useRouter } from "@tanstack/react-router";
import {
	CheckCheckIcon,
	InboxIcon,
	Loader2Icon,
	RefreshCwIcon,
} from "lucide-react";
import { useState } from "react";
import { Badge } from "#/components/ui/badge";
import { Button } from "#/components/ui/button";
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
import {
	type AttentionItem,
	type AttentionReason,
	attentionReasonLabels,
	filterInbox,
	type InboxGroup,
} from "#/lib/collaboration";
import { threadTime } from "#/lib/threads";
import { cn } from "#/lib/utils";
import { m } from "#/paraglide/messages";
import { getLocale } from "#/paraglide/runtime";

export type InboxFilter = {
	projectId?: string;
	reason?: AttentionReason;
	unread?: boolean;
};

const all = "all";

/** The User's Attention, newest first, with a Project, reason and unread filter and a way to clear it. */
export function InboxView({
	items,
	projects,
	titles,
	filter,
	onFilter,
}: {
	items: AttentionItem[];
	projects: { id: string; name: string }[];
	titles: Record<string, string>;
	filter: InboxFilter;
	onFilter: (filter: InboxFilter) => void;
}) {
	const router = useRouter();
	const [busy, setBusy] = useState(false);
	const [group, setGroup] = useState<InboxGroup>("priority");
	const locale = getLocale();
	const projectNames = new Map(projects.map((p) => [p.id, p.name]));
	const visible = filterInbox(items, group);
	const empty =
		items.length > 0
			? {
					title:
						group === "priority"
							? m.inbox_empty_priority_title()
							: m.inbox_empty_other_title(),
					hint:
						group === "priority"
							? m.inbox_empty_priority_hint()
							: m.inbox_empty_other_hint(),
				}
			: { title: m.inbox_empty_title(), hint: m.inbox_empty_hint() };

	async function markAllRead() {
		setBusy(true);
		try {
			await api().api.inbox["read-all"].post({
				query: {
					projectId: filter.projectId,
					reason: filter.reason,
				},
			});
			await router.invalidate();
		} finally {
			setBusy(false);
		}
	}

	return (
		<div className="flex-1 overflow-y-auto px-4 py-6 md:px-10 md:py-10">
			<div className="mx-auto flex w-full max-w-4xl flex-col gap-6">
				<header className="flex flex-wrap items-end justify-between gap-4">
					<div className="flex flex-col gap-1">
						<h1 className="text-2xl font-semibold tracking-tight">
							{m.inbox_page()}
						</h1>
						<p className="text-sm text-muted-foreground">{m.inbox_hint()}</p>
					</div>
					<div className="flex flex-wrap items-center gap-2">
						<Button
							variant="outline"
							size="sm"
							aria-label={m.inbox_refresh()}
							disabled={busy}
							onClick={() => void router.invalidate()}
						>
							<RefreshCwIcon data-icon="inline-start" />
							{m.inbox_refresh()}
						</Button>
						<Button
							variant="outline"
							size="sm"
							disabled={busy || !items.some((item) => !item.readAt)}
							onClick={() => void markAllRead()}
						>
							{busy ? (
								<Loader2Icon
									data-icon="inline-start"
									className="animate-spin"
								/>
							) : (
								<CheckCheckIcon data-icon="inline-start" />
							)}
							{m.inbox_mark_all_read()}
						</Button>
					</div>
				</header>

				<div className="flex flex-wrap items-center gap-2">
					<ToggleGroup
						variant="outline"
						size="sm"
						spacing={0}
						aria-label={m.inbox_group_label()}
						value={[group]}
						onValueChange={([value]) => {
							if (value === "priority" || value === "other") setGroup(value);
						}}
					>
						<ToggleGroupItem value="priority">
							{m.inbox_group_priority()}
						</ToggleGroupItem>
						<ToggleGroupItem value="other">
							{m.inbox_group_other()}
						</ToggleGroupItem>
					</ToggleGroup>
					<Select
						items={[
							{ value: all, label: m.inbox_filter_all_projects() },
							...projects.map((project) => ({
								value: project.id,
								label: project.name,
							})),
						]}
						value={filter.projectId ?? all}
						onValueChange={(value) =>
							onFilter({
								...filter,
								projectId: value === all ? undefined : (value ?? undefined),
							})
						}
					>
						<SelectTrigger
							className="w-52"
							aria-label={m.inbox_filter_project()}
						>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectGroup>
								<SelectItem value={all}>
									{m.inbox_filter_all_projects()}
								</SelectItem>
								{projects.map((project) => (
									<SelectItem key={project.id} value={project.id}>
										{project.name}
									</SelectItem>
								))}
							</SelectGroup>
						</SelectContent>
					</Select>
					<Select
						items={[
							{ value: all, label: m.inbox_filter_all_reasons() },
							...(Object.keys(attentionReasonLabels) as AttentionReason[]).map(
								(reason) => ({
									value: reason,
									label: attentionReasonLabels[reason](),
								}),
							),
						]}
						value={filter.reason ?? all}
						onValueChange={(value) =>
							onFilter({
								...filter,
								reason:
									value === all
										? undefined
										: ((value ?? undefined) as AttentionReason | undefined),
							})
						}
					>
						<SelectTrigger
							className="w-48"
							aria-label={m.inbox_filter_reason()}
						>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectGroup>
								<SelectItem value={all}>
									{m.inbox_filter_all_reasons()}
								</SelectItem>
								{(Object.keys(attentionReasonLabels) as AttentionReason[]).map(
									(reason) => (
										<SelectItem key={reason} value={reason}>
											{attentionReasonLabels[reason]()}
										</SelectItem>
									),
								)}
							</SelectGroup>
						</SelectContent>
					</Select>
					<ToggleGroup
						variant="outline"
						size="sm"
						spacing={0}
						value={[filter.unread ? "unread" : "all"]}
						onValueChange={([value]) =>
							onFilter({ ...filter, unread: value === "unread" || undefined })
						}
					>
						<ToggleGroupItem value="all">
							{m.inbox_filter_all()}
						</ToggleGroupItem>
						<ToggleGroupItem value="unread">
							{m.inbox_filter_unread()}
						</ToggleGroupItem>
					</ToggleGroup>
				</div>

				{visible.length ? (
					<ul className="flex flex-col divide-y rounded-xl border">
						{visible.map((item) => (
							<li key={item.id}>
								<InboxRow
									item={item}
									projectName={
										item.projectId
											? projectNames.get(item.projectId)
											: undefined
									}
									title={inboxTitle(item, titles)}
									locale={locale}
								/>
							</li>
						))}
					</ul>
				) : (
					<div className="flex flex-col items-center gap-2 rounded-xl border border-dashed py-12 text-center">
						<InboxIcon className="size-8 text-muted-foreground" />
						<p className="text-lg font-medium">{empty.title}</p>
						<p className="max-w-md text-sm text-muted-foreground">
							{empty.hint}
						</p>
					</div>
				)}
			</div>
		</div>
	);
}

/** The Issue or Conversation title an Attention is about, when the loader found it. */
function inboxTitle(item: AttentionItem, titles: Record<string, string>) {
	if (item.subjectKind === "issue") return titles[`issue:${item.subjectId}`];
	if (item.issueId) return titles[`issue:${item.issueId}`];
	if (item.conversationId) return titles[`conversation:${item.conversationId}`];
	return titles[`${item.subjectKind}:${item.subjectId}`];
}

/** One Attention: why it was recorded, its subject, the Project and when; opening it marks it read. */
function InboxRow({
	item,
	projectName,
	title,
	locale,
}: {
	item: AttentionItem;
	projectName?: string;
	title?: string;
	locale: string;
}) {
	const router = useRouter();
	const unread = !item.readAt;
	const body = (
		<>
			<span
				className={cn(
					"mt-1.5 size-2 shrink-0 rounded-full",
					unread ? "bg-foreground" : "bg-transparent",
				)}
			/>
			<div className="min-w-0 flex-1">
				<div className="flex flex-wrap items-center gap-2">
					<p className="font-medium">{attentionReasonLabels[item.reason]()}</p>
					<Badge variant="outline" title={item.actorId}>
						{item.actorKind === "agent"
							? m.inbox_actor_agent()
							: item.actorKind === "user"
								? m.inbox_actor_user()
								: m.inbox_actor_system()}
					</Badge>
				</div>
				<p className="truncate text-sm text-muted-foreground">
					{title ?? m.untitled_conversation()}
					{projectName ? ` · ${projectName}` : ""}
				</p>
			</div>
			<time className="shrink-0 text-xs text-muted-foreground">
				{threadTime(item.createdAt, locale)}
			</time>
			{unread && <Badge variant="default">{m.inbox_unread()}</Badge>}
		</>
	);

	const markRead = () => {
		if (!unread) return;
		void api()
			.api.inbox({ id: item.id })
			.read.post()
			// the sidebar's marker and the Inbox row both follow the new state
			.then(() => router.invalidate())
			.catch(() => {});
	};

	const className = cn(
		"flex items-start gap-3 px-4 py-3 hover:bg-accent",
		unread && "bg-muted/40",
	);

	// an Issue subject opens by the Issue, even when the Conversation it sits in is not readable
	const issueId =
		item.issueId ?? (item.subjectKind === "issue" ? item.subjectId : null);
	if (item.projectId && issueId)
		return (
			<Link
				to="/projects/$projectId/issues/$issueId"
				params={{ projectId: item.projectId, issueId }}
				hash={item.reason === "question" ? "issue-question" : undefined}
				className={className}
				onClick={markRead}
			>
				{body}
			</Link>
		);
	if (item.conversationId)
		return (
			<Link
				to="/c/$conversationId"
				params={{ conversationId: item.conversationId }}
				className={className}
				onClick={markRead}
			>
				{body}
			</Link>
		);
	return <div className={className}>{body}</div>;
}
