import { Link } from "@tanstack/react-router";
import {
	BotIcon,
	EyeOffIcon,
	InboxIcon,
	LinkIcon,
	UsersIcon,
} from "lucide-react";
import { useState } from "react";
import { Badge } from "#/components/ui/badge";
import { ToggleGroup, ToggleGroupItem } from "#/components/ui/toggle-group";
import type { MyWorkItem, MyWorkParticipant } from "#/lib/collaboration";
import { threadTime } from "#/lib/threads";
import { m } from "#/paraglide/messages";
import { getLocale } from "#/paraglide/runtime";

type Tab = "issues" | "threads" | "agent_threads";

const tabs: { value: Tab; label: () => string }[] = [
	{ value: "issues", label: m.my_work_tab_issues },
	{ value: "threads", label: m.my_work_tab_threads },
	{ value: "agent_threads", label: m.my_work_tab_agent_threads },
];

/** The Issues and Threads the User takes part in, and the Threads of the Agents they sponsor. */
export function MyWorkView({ items }: { items: MyWorkItem[] }) {
	const [tab, setTab] = useState<Tab>("issues");
	const locale = getLocale();
	const visible = items.filter((item) =>
		tab === "issues"
			? item.kind === "issue"
			: tab === "threads"
				? item.kind === "thread"
				: item.kind === "agent_thread",
	);

	return (
		<div className="flex-1 overflow-y-auto px-4 py-6 md:px-10 md:py-10">
			<div className="mx-auto flex w-full max-w-4xl flex-col gap-6">
				<header className="flex flex-col gap-1">
					<h1 className="text-2xl font-semibold tracking-tight">
						{m.my_work_page()}
					</h1>
					<p className="text-sm text-muted-foreground">{m.my_work_hint()}</p>
				</header>

				<ToggleGroup
					variant="outline"
					spacing={0}
					value={[tab]}
					onValueChange={([value]) => value && setTab(value as Tab)}
				>
					{tabs.map((item) => (
						<ToggleGroupItem key={item.value} value={item.value}>
							{item.label()}
						</ToggleGroupItem>
					))}
				</ToggleGroup>

				{visible.length ? (
					<ul className="flex flex-col divide-y rounded-xl border">
						{visible.map((item) => (
							<li key={`${item.kind}:${item.id}`}>
								<MyWorkRow item={item} locale={locale} />
							</li>
						))}
					</ul>
				) : (
					<div className="flex flex-col items-center gap-2 rounded-xl border border-dashed py-12 text-center">
						<InboxIcon className="size-8 text-muted-foreground" />
						<p className="text-lg font-medium">{m.my_work_empty_title()}</p>
						<p className="max-w-md text-sm text-muted-foreground">
							{m.my_work_empty_hint()}
						</p>
					</div>
				)}
			</div>
		</div>
	);
}

/** One My Work row: its Project, title, Status or visibility, Participants and last activity. */
function MyWorkRow({ item, locale }: { item: MyWorkItem; locale: string }) {
	const activity = threadTime(
		item.kind === "issue"
			? item.updatedAt
			: (item.lastMessageAt ?? item.updatedAt),
		locale,
	);
	const body = (
		<>
			<div className="flex flex-wrap items-center gap-2">
				<Badge variant="outline">{item.projectName}</Badge>
				<span className="min-w-0 flex-1 truncate font-medium">
					{item.kind === "issue"
						? item.title
						: (item.title ?? m.thread_untitled())}
				</span>
				<span className="text-xs text-muted-foreground">{activity}</span>
			</div>
			<div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
				{item.kind === "issue" ? (
					<Badge variant="secondary">{item.status.name}</Badge>
				) : (
					<Badge variant="outline">
						{item.visibility === "private" ? <EyeOffIcon /> : null}
						{item.visibility === "private"
							? m.visibility_private()
							: m.visibility_project()}
					</Badge>
				)}
				{item.kind === "agent_thread" && (
					<Badge variant="secondary">
						<BotIcon />
						{m.my_work_agent_thread_badge()}
					</Badge>
				)}
				{item.kind !== "issue" && item.agent && (
					<Badge variant="outline">
						<BotIcon />
						{item.agent.name}
					</Badge>
				)}
				{item.kind !== "issue" && item.issue && (
					<Badge variant="outline">
						<LinkIcon />
						{item.issue.title}
					</Badge>
				)}
				{item.kind !== "issue" && (item.unreadCount ?? 0) > 0 && (
					<Badge variant="default">{item.unreadCount}</Badge>
				)}
				<Participants
					participants={item.participants ?? []}
					allMembers={item.kind !== "issue" && item.visibility === "project"}
				/>
			</div>
		</>
	);
	const className = "flex flex-col gap-2 px-4 py-3 hover:bg-accent";
	if (item.kind === "issue")
		return (
			<Link
				to="/projects/$projectId/issues/$issueId"
				params={{ projectId: item.projectId, issueId: item.id }}
				className={className}
			>
				{body}
			</Link>
		);
	return (
		<Link
			to="/projects/$projectId/threads/$threadId"
			params={{ projectId: item.projectId, threadId: item.id }}
			className={className}
		>
			{body}
		</Link>
	);
}

/** The Actors a row names, as small chips; a project Thread has none and reads by every Member. */
function Participants({
	participants,
	allMembers,
}: {
	participants: MyWorkParticipant[];
	allMembers: boolean;
}) {
	if (!participants.length)
		return allMembers ? (
			<span className="flex items-center gap-1">
				<UsersIcon className="size-3.5" />
				{m.thread_all_members()}
			</span>
		) : null;
	const shown = participants.slice(0, 3);
	return (
		<span className="flex items-center gap-1">
			<UsersIcon className="size-3.5" />
			{shown.map((participant) => (
				<span
					key={`${participant.actorKind}:${participant.actorId}`}
					className="flex size-5 items-center justify-center rounded-full border bg-muted text-[10px] font-medium uppercase"
					title={participant.name ?? participant.email ?? participant.actorId}
				>
					{participant.actorKind === "agent"
						? "A"
						: (participant.name ?? participant.email ?? participant.actorId)
								.charAt(0)
								.toUpperCase()}
				</span>
			))}
			{participants.length > shown.length && (
				<span>+{participants.length - shown.length}</span>
			)}
		</span>
	);
}
