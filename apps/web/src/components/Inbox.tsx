import { useRouter } from "@tanstack/react-router";
import { CheckCheckIcon, InboxIcon, RefreshCwIcon } from "lucide-react";
import { useState } from "react";
import { WorkRow } from "#/components/MyWork";
import { PageFrame } from "#/components/PageFrame";
import { Alert, AlertDescription } from "#/components/ui/alert";
import { Button } from "#/components/ui/button";
import {
	Empty,
	EmptyDescription,
	EmptyHeader,
	EmptyMedia,
	EmptyTitle,
} from "#/components/ui/empty";
import { ItemGroup, ItemSeparator } from "#/components/ui/item";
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
import { api } from "#/lib/api";
import {
	type AttentionReason,
	attentionReasonLabels,
	type WorkItem,
} from "#/lib/collaboration";
import { m } from "#/paraglide/messages";

export type InboxFilter = {
	workspaceId?: string;
	reason?: AttentionReason;
	unread?: boolean;
};

export type InboxGroup = "priority" | "other";

const all = "all";

/** The User's Attention and work, newest first, with server-side filters and paging. */
export function InboxView({
	items,
	workspaces,
	filter,
	group,
	onGroup,
	onFilter,
	hasMore,
	loadingMore,
	loadError,
	onLoadMore,
}: {
	items: WorkItem[];
	workspaces: { id: string; name: string }[];
	filter: InboxFilter;
	group: InboxGroup;
	onGroup: (group: InboxGroup) => void;
	onFilter: (filter: InboxFilter) => void;
	hasMore: boolean;
	loadingMore: boolean;
	loadError: string;
	onLoadMore: () => void;
}) {
	const router = useRouter();
	const [busy, setBusy] = useState(false);
	const empty =
		group === "priority"
			? {
					title: m.inbox_empty_priority_title(),
					hint: m.inbox_empty_priority_hint(),
				}
			: {
					title: m.inbox_empty_other_title(),
					hint: m.inbox_empty_other_hint(),
				};

	async function markAllRead() {
		setBusy(true);
		try {
			await api().api.inbox["read-all"].post({
				query: {
					workspaceId: filter.workspaceId,
					reason: filter.reason,
				},
			});
			await router.invalidate();
		} finally {
			setBusy(false);
		}
	}

	return (
		<PageFrame
			title={m.inbox_page()}
			description={m.inbox_hint()}
			actions={
				<>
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
						disabled={busy || !items.some((item) => item.unread)}
						onClick={() => void markAllRead()}
					>
						{busy ? (
							<Spinner data-icon="inline-start" />
						) : (
							<CheckCheckIcon data-icon="inline-start" />
						)}
						{m.inbox_mark_all_read()}
					</Button>
				</>
			}
		>
			<div className="flex flex-wrap items-center gap-2">
				<ToggleGroup
					variant="outline"
					size="sm"
					spacing={0}
					aria-label={m.inbox_group_label()}
					value={[group]}
					onValueChange={([value]) => {
						if (value === "priority" || value === "other") onGroup(value);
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
						{ value: all, label: m.inbox_filter_all_workspaces() },
						...workspaces.map((workspace) => ({
							value: workspace.id,
							label: workspace.name,
						})),
					]}
					value={filter.workspaceId ?? all}
					onValueChange={(value) =>
						onFilter({
							...filter,
							workspaceId: value === all ? undefined : (value ?? undefined),
						})
					}
				>
					<SelectTrigger
						className="w-52"
						aria-label={m.inbox_filter_workspace()}
					>
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						<SelectGroup>
							<SelectItem value={all}>
								{m.inbox_filter_all_workspaces()}
							</SelectItem>
							{workspaces.map((workspace) => (
								<SelectItem key={workspace.id} value={workspace.id}>
									{workspace.name}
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
					<SelectTrigger className="w-48" aria-label={m.inbox_filter_reason()}>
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
					<ToggleGroupItem value="all">{m.inbox_filter_all()}</ToggleGroupItem>
					<ToggleGroupItem value="unread">
						{m.inbox_filter_unread()}
					</ToggleGroupItem>
				</ToggleGroup>
			</div>

			{items.length ? (
				<ItemGroup className="gap-0 divide-y rounded-xl border">
					{items.map((item, index) => (
						<InboxRow
							key={`${item.kind}:${item.id}`}
							item={item}
							first={index === 0}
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

			{hasMore && (
				<div className="flex flex-col items-center gap-2">
					<Button variant="outline" disabled={loadingMore} onClick={onLoadMore}>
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
		</PageFrame>
	);
}

/** One Inbox row; opening its exact Question, delivery or execution marks its Attention read. */
function InboxRow({ item, first }: { item: WorkItem; first: boolean }) {
	const router = useRouter();
	const markRead = () => {
		if (!item.unread || !item.attentionId) return;
		void api()
			.api.inbox({ id: item.attentionId })
			.read.post()
			.then(() => router.invalidate())
			.catch(() => {});
	};
	return (
		<>
			{!first && <ItemSeparator className="my-0" />}
			<WorkRow item={item} onOpen={markRead} />
		</>
	);
}
