import { Link, useRouter } from "@tanstack/react-router";
import { CheckCheckIcon, InboxIcon, RefreshCwIcon } from "lucide-react";
import { useState } from "react";
import { Badge } from "#/components/ui/badge";
import { Button } from "#/components/ui/button";
import {
	Empty,
	EmptyDescription,
	EmptyHeader,
	EmptyMedia,
	EmptyTitle,
} from "#/components/ui/empty";
import {
	Item,
	ItemContent,
	ItemDescription,
	ItemGroup,
	ItemTitle,
} from "#/components/ui/item";
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/components/ui/select";
import { Spinner } from "#/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "#/components/ui/toggle-group";
import { useTimeZone } from "#/hooks/use-time-zone";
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
								<Spinner data-icon="inline-start" />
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
					<ItemGroup className="divide-y rounded-xl border">
						{visible.map((item) => (
							<InboxRow
								key={item.id}
								item={item}
								projectName={
									item.projectId ? projectNames.get(item.projectId) : undefined
								}
								title={inboxTitle(item, titles)}
								locale={locale}
							/>
						))}
					</ItemGroup>
				) : (
					<Empty className="border">
						<EmptyHeader>
							<EmptyMedia variant="icon">
								<InboxIcon />
							</EmptyMedia>
							<EmptyTitle>{empty.title}</EmptyTitle>
							<EmptyDescription>{empty.hint}</EmptyDescription>
						</EmptyHeader>
					</Empty>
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
	const timeZone = useTimeZone();
	const unread = !item.readAt;
	const body = (
		<>
			<span
				className={cn(
					"mt-1.5 size-2 shrink-0 rounded-full",
					unread ? "bg-foreground" : "bg-transparent",
				)}
			/>
			<ItemContent className="min-w-0 gap-1">
				<ItemTitle className="flex-wrap">
					{attentionReasonLabels[item.reason]()}
					<Badge variant="outline" title={item.actorId}>
						{item.actorKind === "agent"
							? m.inbox_actor_agent()
							: item.actorKind === "user"
								? m.inbox_actor_user()
								: m.inbox_actor_system()}
					</Badge>
				</ItemTitle>
				<ItemDescription className="truncate">
					{title ?? m.untitled_conversation()}
					{projectName ? ` · ${projectName}` : ""}
				</ItemDescription>
			</ItemContent>
			<time className="shrink-0 text-xs text-muted-foreground">
				{threadTime(item.createdAt, locale, timeZone)}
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

	const className = cn("items-start hover:bg-accent", unread && "bg-muted/40");

	// an Issue subject opens by the Issue, even when the Conversation it sits in is not readable
	const issueId =
		item.issueId ?? (item.subjectKind === "issue" ? item.subjectId : null);
	if (item.projectId && issueId)
		return (
			<Item
				render={
					<Link
						to="/projects/$projectId/issues/$issueId"
						params={{ projectId: item.projectId, issueId }}
						hash={item.reason === "question" ? "issue-question" : undefined}
						onClick={markRead}
					/>
				}
				className={className}
			>
				{body}
			</Item>
		);
	if (item.conversationId)
		return (
			<Item
				render={
					<Link
						to="/c/$conversationId"
						params={{ conversationId: item.conversationId }}
						onClick={markRead}
					/>
				}
				className={className}
			>
				{body}
			</Item>
		);
	return <Item className={className}>{body}</Item>;
}
