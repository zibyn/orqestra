import { Link } from "@tanstack/react-router";
import { BotIcon, InboxIcon, UsersIcon } from "lucide-react";
import { Alert, AlertDescription } from "#/components/ui/alert";
import { Avatar, AvatarFallback } from "#/components/ui/avatar";
import { Badge } from "#/components/ui/badge";
import { Button } from "#/components/ui/button";
import {
	Empty,
	EmptyDescription,
	EmptyHeader,
	EmptyMedia,
	EmptyTitle,
} from "#/components/ui/empty";
import { Item, ItemGroup } from "#/components/ui/item";
import { Spinner } from "#/components/ui/spinner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "#/components/ui/tabs";
import { useTimeZone } from "#/hooks/use-time-zone";
import {
	groupMyWork,
	isMyWorkTab,
	type MyWorkCounts,
	type MyWorkItem,
	type MyWorkParticipant,
	type MyWorkTab,
	myWorkTabs,
} from "#/lib/collaboration";
import { threadTime } from "#/lib/threads";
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

				<Tabs
					value={tab}
					onValueChange={(value) => {
						if (isMyWorkTab(value)) onTab(value);
					}}
					className="gap-6"
				>
					<TabsList
						variant="line"
						aria-label={m.my_work_tabs()}
						className="w-full justify-start"
					>
						{myWorkTabs.map((item) => (
							<TabsTrigger key={item.value} value={item.value}>
								{item.label()}
								<Badge variant="secondary" className="tabular-nums">
									{counts[item.value]}
								</Badge>
							</TabsTrigger>
						))}
					</TabsList>

					<TabsContent value={tab} className="flex flex-col gap-6">
						{visible.length ? (
							<ItemGroup className="divide-y rounded-xl border">
								{visible.map((item) => (
									<MyWorkRow
										key={`${item.kind}:${item.id}`}
										item={item}
										locale={locale}
									/>
								))}
							</ItemGroup>
						) : counts[tab] === 0 ? (
							<Empty className="border">
								<EmptyHeader>
									<EmptyMedia variant="icon">
										<InboxIcon />
									</EmptyMedia>
									<EmptyTitle>{m.my_work_empty_title()}</EmptyTitle>
									<EmptyDescription>{emptyHints[tab]()}</EmptyDescription>
								</EmptyHeader>
							</Empty>
						) : null}

						{hasMore && (
							<div className="flex flex-col items-center gap-2">
								<Button
									variant="outline"
									disabled={loadingMore}
									onClick={onLoadMore}
								>
									{loadingMore && <Spinner data-icon="inline-start" />}
									{m.my_work_load_more()}
								</Button>
								{loadError && (
									<Alert variant="destructive" className="w-full max-w-md">
										<AlertDescription>{loadError}</AlertDescription>
									</Alert>
								)}
							</div>
						)}
					</TabsContent>
				</Tabs>
			</div>
		</div>
	);
}

/** One My Work row: its Project, title, Status, Participants and last activity. */
function MyWorkRow({ item, locale }: { item: MyWorkItem; locale: string }) {
	const timeZone = useTimeZone();
	const activity = threadTime(item.updatedAt, locale, timeZone);
	return (
		<Item
			render={
				<Link
					to="/projects/$projectId/issues/$issueId"
					params={{ projectId: item.projectId, issueId: item.id }}
				/>
			}
			className="flex-col items-stretch gap-2 hover:bg-accent"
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
		</Item>
	);
}

/** The Actors an Issue names, as small chips. */
function Participants({ participants }: { participants: MyWorkParticipant[] }) {
	if (!participants.length) return null;
	const shown = participants.slice(0, 3);
	return (
		<span className="flex items-center gap-1">
			<UsersIcon className="size-3.5" />
			{shown.map((participant) => {
				const name =
					participant.name ?? participant.email ?? participant.actorId;
				return (
					<Avatar
						key={`${participant.actorKind}:${participant.actorId}`}
						size="sm"
						title={name}
					>
						<AvatarFallback>
							{participant.actorKind === "agent" ? (
								<BotIcon />
							) : (
								name.charAt(0).toUpperCase()
							)}
						</AvatarFallback>
					</Avatar>
				);
			})}
			{participants.length > shown.length && (
				<span>+{participants.length - shown.length}</span>
			)}
		</span>
	);
}
