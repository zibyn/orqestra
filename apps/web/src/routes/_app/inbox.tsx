import type { AttentionReason } from "@orqestra/conversations/shared";
import { createFileRoute, getRouteApi } from "@tanstack/react-router";
import { useState } from "react";
import { InboxView } from "#/components/Inbox";
import { api, ok } from "#/lib/api";
import { isAttentionReason, type WorkItem } from "#/lib/collaboration";
import { m } from "#/paraglide/messages";

type InboxGroup = "priority" | "other";

type InboxSearch = {
	workspaceId?: string;
	reason?: AttentionReason;
	unread?: boolean;
	inboxGroup?: InboxGroup;
};

const isInboxGroup = (value: unknown): value is InboxGroup =>
	value === "priority" || value === "other";

export const Route = createFileRoute("/_app/inbox")({
	validateSearch: (search): InboxSearch => ({
		workspaceId:
			typeof search.workspaceId === "string" ? search.workspaceId : undefined,
		reason: isAttentionReason(search.reason) ? search.reason : undefined,
		unread: search.unread === true ? true : undefined,
		inboxGroup: isInboxGroup(search.inboxGroup) ? search.inboxGroup : undefined,
	}),
	loaderDeps: ({ search: { workspaceId, reason, unread, inboxGroup } }) => ({
		workspaceId,
		reason,
		unread,
		group: inboxGroup ?? "priority",
	}),
	loader: async ({ deps }) => {
		const work = await ok(
			api().api.work.get({
				query: {
					workspaceId: deps.workspaceId,
					reason: deps.reason,
					unread: deps.unread ? true : undefined,
					group: deps.group,
					limit: 50,
				},
			}),
		);
		return {
			items: work.items as unknown as WorkItem[],
			next: work.next as string | undefined,
		};
	},
	component: InboxPage,
});

const app = getRouteApi("/_app");

function InboxPage() {
	const data = Route.useLoaderData();
	const { workspaces } = app.useLoaderData();
	const search = Route.useSearch();
	const navigate = Route.useNavigate();
	const [more, setMore] = useState<{
		base: typeof data;
		items: WorkItem[];
		next?: string;
		loading: boolean;
		error: string;
	} | null>(null);
	const active = more && more.base === data ? more : null;
	const items = active ? [...data.items, ...active.items] : data.items;
	const next = active ? active.next : data.next;

	const loadMore = async () => {
		if (!next || active?.loading) return;
		const base = data;
		const cursor = next;
		const loaded = active?.items ?? [];
		setMore({
			base,
			items: loaded,
			next: cursor,
			loading: true,
			error: "",
		});
		try {
			const page = await ok(
				api().api.work.get({
					query: {
						workspaceId: search.workspaceId,
						reason: search.reason,
						unread: search.unread ? true : undefined,
						group: search.inboxGroup ?? "priority",
						cursor,
						limit: 50,
					},
				}),
			);
			setMore((current) =>
				current?.base === base
					? {
							base,
							items: [
								...current.items,
								...(page.items as unknown as WorkItem[]),
							],
							next: page.next as string | undefined,
							loading: false,
							error: "",
						}
					: current,
			);
		} catch {
			setMore((current) =>
				current?.base === base
					? {
							...current,
							loading: false,
							error: m.my_work_load_failed(),
						}
					: current,
			);
		}
	};

	return (
		<InboxView
			items={items}
			workspaces={workspaces.map((workspace) => ({
				id: workspace.id,
				name: workspace.name,
			}))}
			filter={search}
			group={search.inboxGroup ?? "priority"}
			onGroup={(inboxGroup) =>
				void navigate({
					search: {
						...search,
						inboxGroup: inboxGroup === "priority" ? undefined : inboxGroup,
					},
					replace: true,
				})
			}
			onFilter={(filter) =>
				void navigate({
					search: {
						...search,
						workspaceId: filter.workspaceId,
						reason: filter.reason,
						unread: filter.unread,
					},
					replace: true,
				})
			}
			hasMore={!!next}
			loadingMore={active?.loading ?? false}
			loadError={active?.error ?? ""}
			onLoadMore={() => void loadMore()}
		/>
	);
}
