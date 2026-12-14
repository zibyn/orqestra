import { Link } from "@tanstack/react-router";
import { InboxIcon, Loader2Icon, UsersIcon } from "lucide-react";
import { Badge } from "#/components/ui/badge";
import { Button } from "#/components/ui/button";
import {
	groupMyWork,
	type MyWorkCounts,
	type MyWorkItem,
	type MyWorkParticipant,
	type MyWorkTab,
	myWorkTabs,
} from "#/lib/collaboration";
import { threadTime } from "#/lib/threads";
import { cn } from "#/lib/utils";
import { m } from "#/paraglide/messages";
import { getLocale } from "#/paraglide/runtime";

const emptyHints: Record<MyWorkTab, () => string> = {
	leading: m.my_work_empty_leading,
	participating: m.my_work_empty_participating,
	created: m.my_work_empty_created,
	sponsored: m.my_work_empty_sponsored,
};

/** The Issues the User leads, takes part in, created or a sponsored Agent works on, newest activity first. */
export function MyWorkView({
	items,
	counts,
	tab,
	onTab,
	hasMore,
	loadingMore,
	loadError,
	onLoadMore,
}: {
	items: MyWorkItem[];
	counts: MyWorkCounts;
	tab: MyWorkTab;
	onTab: (tab: MyWorkTab) => void;
	hasMore: boolean;
	loadingMore: boolean;
	loadError: string;
	onLoadMore: () => void;
}) {
	const locale = getLocale();
	const groups = groupMyWork(items);
	const visible = groups[tab];

	return (
		<div className="flex-1 overflow-y-auto px-4 py-6 md:px-10 md:py-10">
			<div className="mx-auto flex w-full max-w-4xl flex-col gap-6">
				<header className="flex flex-col gap-1">
					<h1 className="text-2xl font-semibold tracking-tight">
						{m.my_work_page()}
					</h1>
					<p className="text-sm text-muted-foreground">{m.my_work_hint()}</p>
				</header>

				<div
					role="tablist"
					aria-label={m.my_work_tabs()}
					className="flex flex-wrap items-center gap-1 border-b"
				>
					{myWorkTabs.map((item) => {
						const active = item.value === tab;
						return (
							<button
								key={item.value}
								type="button"
								role="tab"
								aria-selected={active}
								className={cn(
									"-mb-px flex items-center gap-1.5 border-b-2 px-3 py-2 text-sm transition-colors",
									active
										? "border-foreground font-medium text-foreground"
										: "border-transparent text-muted-foreground hover:text-foreground",
								)}
								onClick={() => onTab(item.value)}
							>
								{item.label()}
								<span className="rounded-full bg-muted px-1.5 text-xs tabular-nums text-muted-foreground">
									{counts[item.value]}
								</span>
							</button>
						);
					})}
				</div>

				{visible.length ? (
					<ul className="flex flex-col divide-y rounded-xl border">
						{visible.map((item) => (
							<li key={`${item.kind}:${item.id}`}>
								<MyWorkRow item={item} locale={locale} />
							</li>
						))}
					</ul>
				) : counts[tab] === 0 ? (
					<div className="flex flex-col items-center gap-2 rounded-xl border border-dashed py-12 text-center">
						<InboxIcon className="size-8 text-muted-foreground" />
						<p className="text-lg font-medium">{m.my_work_empty_title()}</p>
						<p className="max-w-md text-sm text-muted-foreground">
							{emptyHints[tab]()}
						</p>
					</div>
				) : null}

				{hasMore && (
					<div className="flex flex-col items-center gap-2">
						<Button
							variant="outline"
							disabled={loadingMore}
							onClick={onLoadMore}
						>
							{loadingMore && (
								<Loader2Icon
									data-icon="inline-start"
									className="animate-spin"
								/>
							)}
							{m.my_work_load_more()}
						</Button>
						{loadError && (
							<p className="text-sm text-destructive">{loadError}</p>
						)}
					</div>
				)}
			</div>
		</div>
	);
}

/** One My Work row: its Project, title, Status, Participants and last activity. */
function MyWorkRow({ item, locale }: { item: MyWorkItem; locale: string }) {
	const activity = threadTime(item.updatedAt, locale);
	return (
		<Link
			to="/projects/$projectId/issues/$issueId"
			params={{ projectId: item.projectId, issueId: item.id }}
			className="flex flex-col gap-2 px-4 py-3 hover:bg-accent"
		>
			<div className="flex flex-wrap items-center gap-2">
				<Badge variant="outline">{item.projectName}</Badge>
				<span className="min-w-0 flex-1 truncate font-medium">
					{item.title}
				</span>
				<span className="text-xs text-muted-foreground">{activity}</span>
			</div>
			<div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
				<Badge variant="secondary">{item.status.name}</Badge>
				<Participants participants={item.participants ?? []} />
			</div>
		</Link>
	);
}

/** The Actors an Issue names, as small chips. */
function Participants({ participants }: { participants: MyWorkParticipant[] }) {
	if (!participants.length) return null;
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
