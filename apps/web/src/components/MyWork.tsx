import { Link } from "@tanstack/react-router";
import { InboxIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Alert, AlertDescription } from "#/components/ui/alert";
import { Badge } from "#/components/ui/badge";
import { Button } from "#/components/ui/button";
import {
	Empty,
	EmptyHeader,
	EmptyMedia,
	EmptyTitle,
} from "#/components/ui/empty";
import {
	Item,
	ItemContent,
	ItemDescription,
	ItemGroup,
	ItemSeparator,
	ItemTitle,
} from "#/components/ui/item";
import { Spinner } from "#/components/ui/spinner";
import { useTimeZone } from "#/hooks/use-time-zone";
import {
	type WorkCategory,
	type WorkKind,
	WORK_CATEGORIES,
} from "@orqestra/conversations/shared";
import { api, ok } from "#/lib/api";
import { type WorkItem, workQuery } from "#/lib/collaboration";
import { useCursorSections } from "#/lib/cursor-pages";
import { threadTime } from "#/lib/threads";
import { cn } from "#/lib/utils";
import { m } from "#/paraglide/messages";
import { getLocale } from "#/paraglide/runtime";

export type WorkSectionPage = {
	category: WorkCategory;
	items: WorkItem[];
	next?: string;
};

/** Loads the Workbench's three server-filtered, cursor-paged sections from the shared Work query. */
export async function loadWorkSections(
	options: {
		workspaceId?: string;
		scope?: "mine" | "workspace";
		limit?: number;
	} = {},
): Promise<WorkSectionPage[]> {
	return Promise.all(
		WORK_CATEGORIES.map(async (category) => {
			const page = await ok(
				api().api.work.get({
					query: workQuery({
						category,
						scope: options.scope,
						workspaceId: options.workspaceId,
						limit: options.limit ?? 20,
					}),
				}),
			);
			return { category, items: page.items, next: page.next };
		}),
	);
}

const workKindLabels: Record<
	WorkKind,
	(item: Pick<WorkItem, "reviewedAt">) => string
> = {
	question: () => m.work_kind_question(),
	run_failed: () => m.attention_run_failed(),
	delivery: (item) =>
		item.reviewedAt ? m.work_kind_delivery() : m.work_kind_review(),
	execution: () => m.work_kind_execution(),
	mention: () => m.attention_mention(),
	reply: () => m.attention_reply(),
	assigned: () => m.attention_assigned(),
	draft: () => m.work_kind_draft(),
};

/** What a work row says happened or waits for, from the API's kind and review state. */
export function workKindLabel(item: Pick<WorkItem, "kind" | "reviewedAt">) {
	return workKindLabels[item.kind](item);
}

/** One shared Work row: the exact Issue link, its executor or actor, state and time. */
export function WorkRow({
	item,
	onOpen,
}: {
	item: WorkItem;
	onOpen?: () => void;
}) {
	const locale = getLocale();
	const timeZone = useTimeZone();
	const actor =
		item.agentName ?? item.actorName ?? item.agentId ?? item.actorId ?? "";
	const failure =
		item.kind === "run_failed" && item.failure
			? item.failure === "spending_limit"
				? m.run_failed_spending_limit()
				: m.run_failed()
			: "";
	const className = "items-start px-4 py-3 hover:bg-accent";
	const content = (
		<>
			<span
				aria-hidden="true"
				className={cn(
					"mt-1.5 size-2 shrink-0 rounded-full",
					item.unread ? "bg-foreground" : "bg-transparent",
				)}
			/>
			<ItemContent className="min-w-0 gap-1">
				<ItemTitle className="flex-wrap items-baseline gap-x-1.5">
					{actor && <span className="font-medium">{actor}</span>}
					<span className="text-muted-foreground">{workKindLabel(item)}</span>
					{item.workspaceState === "archived" && (
						<Badge variant="secondary">{m.workspace_archived()}</Badge>
					)}
				</ItemTitle>
				<ItemDescription className="truncate">
					{item.issueNumber !== null && item.issueTitle !== null && (
						<>
							<span className="tabular-nums text-muted-foreground">
								#{item.issueNumber}
							</span>{" "}
							{item.issueTitle}
							<span className="text-muted-foreground"> · </span>
						</>
					)}
					<span className="text-muted-foreground">{item.workspaceName}</span>
				</ItemDescription>
				{failure && <span className="text-xs text-destructive">{failure}</span>}
				{item.kind === "draft" && (
					<span className="text-xs text-muted-foreground">
						{m.work_draft_hint()}
					</span>
				)}
			</ItemContent>
			<time className="shrink-0 text-xs text-muted-foreground">
				{threadTime(item.updatedAt, locale, timeZone)}
			</time>
		</>
	);
	if (item.issueId)
		return (
			<Item
				render={
					<Link
						to="/workspaces/$workspaceId/issues/$issueId"
						params={{ workspaceId: item.workspaceId, issueId: item.issueId }}
						hash={item.hash}
						onClick={onOpen}
					/>
				}
				className={className}
			>
				{content}
			</Item>
		);
	if (item.conversationId)
		return (
			<Item
				render={
					<Link
						to="/c/$conversationId"
						params={{ conversationId: item.conversationId }}
						onClick={onOpen}
					/>
				}
				className={className}
			>
				{content}
			</Item>
		);
	return <Item className={className}>{content}</Item>;
}

const sectionMeta: Record<
	WorkCategory,
	{ title: () => string; empty: () => string }
> = {
	needs_me: {
		title: m.workbench_needs_me,
		empty: m.workbench_needs_me_empty,
	},
	in_progress: {
		title: m.workbench_in_progress,
		empty: m.workbench_in_progress_empty,
	},
	delivery: {
		title: m.workbench_recent_delivery,
		empty: m.workbench_delivery_empty,
	},
};

/**
 * The Workbench: needs me, in progress and recent deliveries, each paged from the server instead of
 * filtering a first page locally.
 */
export function WorkbenchView({
	initial,
	workspaceId,
	scope = "mine",
}: {
	initial: WorkSectionPage[];
	workspaceId?: string;
	scope?: "mine" | "workspace";
}) {
	const { page, loadMore } = useCursorSections<
		WorkSectionPage[],
		WorkCategory,
		WorkItem
	>({
		base: initial,
		loadPage: async (category, cursor) => {
			const page = await ok(
				api().api.work.get({
					query: workQuery({
						category,
						scope,
						workspaceId,
						cursor,
						limit: 20,
					}),
				}),
			);
			return { items: page.items, next: page.next };
		},
		errorText: m.my_work_load_failed(),
	});

	return (
		<div className="flex flex-col gap-8">
			{WORK_CATEGORIES.map((category) => {
				const section = sectionMeta[category];
				const basePage = initial.find((page) => page.category === category);
				const more = page(category);
				const items = [...(basePage?.items ?? []), ...(more?.items ?? [])];
				const next = more ? more.next : basePage?.next;
				return (
					<section key={category} className="flex flex-col gap-2">
						<h2 className="text-base font-medium">{section.title()}</h2>
						{items.length ? (
							<ItemGroup className="gap-0 rounded-xl border">
								{items.map((item, index) => (
									<ItemBlock key={`${item.kind}:${item.id}`} index={index}>
										<WorkRow item={item} />
									</ItemBlock>
								))}
							</ItemGroup>
						) : (
							<Empty className="border">
								<EmptyHeader>
									<EmptyMedia variant="icon">
										<InboxIcon />
									</EmptyMedia>
									<EmptyTitle>{section.empty()}</EmptyTitle>
								</EmptyHeader>
							</Empty>
						)}
						{next && (
							<div className="flex flex-col items-center gap-2">
								<Button
									variant="outline"
									size="sm"
									disabled={more?.loading ?? false}
									onClick={() => loadMore(category, next)}
								>
									{more?.loading && <Spinner data-icon="inline-start" />}
									{m.my_work_load_more()}
								</Button>
								{more?.error && (
									<Alert variant="destructive" className="w-full max-w-md">
										<AlertDescription>{more.error}</AlertDescription>
									</Alert>
								)}
							</div>
						)}
					</section>
				);
			})}
		</div>
	);
}

function ItemBlock({
	index,
	children,
}: {
	index: number;
	children: ReactNode;
}) {
	return (
		<>
			{index > 0 && <ItemSeparator className="my-0" />}
			{children}
		</>
	);
}
