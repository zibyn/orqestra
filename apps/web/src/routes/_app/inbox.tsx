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
		// each row links to its Issue; the titles make the list readable
		const titles: Record<string, string> = {};
		const issueByConversation: Record<string, string> = {};
		const projectIds = [
			...new Set(
				inbox.items.flatMap((item) => (item.projectId ? [item.projectId] : [])),
			),
		];
		await Promise.all(
			projectIds.map(async (projectId) => {
				// an Issue comment's hidden Conversation names its Issue, which the row links to
				const issues = await api()
					.api.projects({ id: projectId })
					.issues.get({ query: { limit: 100 } });
				for (const issue of issues.data?.issues ?? [])
					titles[`issue:${issue.id}`] = issue.title;
			}),
		);
		for (const item of inbox.items)
			if (item.conversationId && item.issueId)
				issueByConversation[item.conversationId] = item.issueId;
		return {
			items: (inbox.items as unknown as AttentionItem[]).filter(
				// old Threads have no page any more
				(item) =>
					item.subjectKind !== "thread" &&
					String(item.reason) !== "thread_invite",
			),
			projects: projects.map((project) => ({
				id: project.id,
				name: project.name,
			})),
			titles,
			issueByConversation,
		};
	},
	component: InboxPage,
});

function InboxPage() {
	const { items, projects, titles, issueByConversation } =
		Route.useLoaderData();
	const search = Route.useSearch();
	const navigate = Route.useNavigate();
	return (
		<InboxView
			items={items}
			projects={projects}
			titles={titles}
			issueByConversation={issueByConversation}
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
