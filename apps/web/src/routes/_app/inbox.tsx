import { createFileRoute, getRouteApi } from "@tanstack/react-router";
import { InboxView } from "#/components/Inbox";
import { api, ok } from "#/lib/api";
import {
	type AttentionItem,
	type AttentionReason,
	isAttentionReason,
} from "#/lib/collaboration";

type InboxSearch = {
	workspaceId?: string;
	reason?: AttentionReason;
	unread?: boolean;
};

export const Route = createFileRoute("/_app/inbox")({
	validateSearch: (search): InboxSearch => ({
		workspaceId:
			typeof search.workspaceId === "string" ? search.workspaceId : undefined,
		reason: isAttentionReason(search.reason) ? search.reason : undefined,
		unread: search.unread === true ? true : undefined,
	}),
	loaderDeps: ({ search: { workspaceId, reason, unread } }) => ({
		workspaceId,
		reason,
		unread,
	}),
	loader: async ({ deps }) => {
		const inbox = await ok(
			api().api.inbox.get({
				query: {
					workspaceId: deps.workspaceId,
					reason: deps.reason,
					unread: deps.unread ? true : undefined,
					limit: 100,
				},
			}),
		);
		return { items: inbox.items as unknown as AttentionItem[] };
	},
	component: InboxPage,
});

const app = getRouteApi("/_app");

function InboxPage() {
	const { items } = Route.useLoaderData();
	const { workspaces } = app.useLoaderData();
	const search = Route.useSearch();
	const navigate = Route.useNavigate();
	return (
		<InboxView
			items={items}
			workspaces={workspaces.map((workspace) => ({
				id: workspace.id,
				name: workspace.name,
			}))}
			filter={search}
			onFilter={(filter) =>
				void navigate({
					search: {
						workspaceId: filter.workspaceId,
						reason: filter.reason,
						unread: filter.unread,
					},
					replace: true,
				})
			}
		/>
	);
}
