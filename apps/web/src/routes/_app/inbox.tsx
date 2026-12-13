import { createFileRoute } from "@tanstack/react-router";
import { InboxView } from "#/components/Inbox";
import { api, ok } from "#/lib/api";
import {
	type AttentionItem,
	type AttentionReason,
	isAttentionReason,
} from "#/lib/collaboration";

type InboxSearch = {
	projectId?: string;
	reason?: AttentionReason;
	unread?: boolean;
};

export const Route = createFileRoute("/_app/inbox")({
	validateSearch: (search): InboxSearch => ({
		projectId:
			typeof search.projectId === "string" ? search.projectId : undefined,
		reason: isAttentionReason(search.reason) ? search.reason : undefined,
		unread: search.unread === true ? true : undefined,
	}),
	loaderDeps: ({ search: { projectId, reason, unread } }) => ({
		projectId,
		reason,
		unread,
	}),
	loader: async ({ deps }) => {
		const inbox = await ok(
			api().api.inbox.get({
				query: {
					projectId: deps.projectId,
					reason: deps.reason,
					unread: deps.unread ? true : undefined,
					limit: 100,
				},
			}),
		);
		const projects = await ok(api().api.projects.get());
		// each row links to its Thread or Issue; the titles make the list readable
		const titles: Record<string, string> = {};
		const projectIds = [
			...new Set(
				inbox.items.flatMap((item) => (item.projectId ? [item.projectId] : [])),
			),
		];
		await Promise.all(
			projectIds.map(async (projectId) => {
				const [threads, issues] = await Promise.all([
					api()
						.api.projects({ id: projectId })
						.threads.get({ query: { limit: 100 } }),
					api()
						.api.projects({ id: projectId })
						.issues.get({ query: { limit: 100 } }),
				]);
				for (const thread of threads.data?.items ?? [])
					titles[`thread:${thread.id}`] = thread.title ?? "";
				for (const issue of issues.data?.issues ?? [])
					titles[`issue:${issue.id}`] = issue.title;
			}),
		);
		return {
			items: inbox.items as AttentionItem[],
			projects: projects.map((project) => ({
				id: project.id,
				name: project.name,
			})),
			titles,
		};
	},
	component: InboxPage,
});

function InboxPage() {
	const { items, projects, titles } = Route.useLoaderData();
	const search = Route.useSearch();
	const navigate = Route.useNavigate();
	return (
		<InboxView
			items={items}
			projects={projects}
			titles={titles}
			filter={search}
			onFilter={(filter) =>
				void navigate({
					search: {
						projectId: filter.projectId,
						reason: filter.reason,
						unread: filter.unread,
					},
					replace: true,
				})
			}
		/>
	);
}
