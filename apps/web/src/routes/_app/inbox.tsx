import type { AttentionReason } from "@orqestra/conversations/shared";
import { createFileRoute, getRouteApi } from "@tanstack/react-router";
import { InboxView } from "#/components/Inbox";
import { api, ok } from "#/lib/api";
import {
	type InboxGroup,
	isAttentionReason,
	isInboxGroup,
	workQuery,
} from "#/lib/collaboration";
import { useCursorPages } from "#/lib/cursor-pages";
import { m } from "#/paraglide/messages";

type InboxSearch = {
	workspaceId?: string;
	reason?: AttentionReason;
	unread?: boolean;
	inboxGroup?: InboxGroup;
};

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
				query: workQuery({
					workspaceId: deps.workspaceId,
					reason: deps.reason,
					unread: deps.unread,
					group: deps.group,
					limit: 50,
				}),
			}),
		);
		return { items: work.items, next: work.next };
	},
	component: InboxPage,
});

const app = getRouteApi("/_app");

function InboxPage() {
	const data = Route.useLoaderData();
	const { workspaces } = app.useLoaderData();
	const search = Route.useSearch();
	const navigate = Route.useNavigate();
	const { items, next, loading, error, loadMore } = useCursorPages({
		base: data,
		items: data.items,
		next: data.next,
		loadPage: async (cursor) => {
			const page = await ok(
				api().api.work.get({
					query: workQuery({
						workspaceId: search.workspaceId,
						reason: search.reason,
						unread: search.unread,
						group: search.inboxGroup ?? "priority",
						cursor,
						limit: 50,
					}),
				}),
			);
			return { items: page.items, next: page.next };
		},
		errorText: m.my_work_load_failed(),
	});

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
			loadingMore={loading}
			loadError={error}
			onLoadMore={loadMore}
		/>
	);
}
