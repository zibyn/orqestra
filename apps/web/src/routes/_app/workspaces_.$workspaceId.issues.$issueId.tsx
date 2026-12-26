import { createFileRoute, getRouteApi, notFound } from "@tanstack/react-router";
import { useEffect } from "react";
import { useCommandMenu } from "#/components/CommandMenu";
import { IssueDetailView } from "#/components/IssueDetail";
import { api, ok } from "#/lib/api";
import { resolveWorkspaceTab } from "#/lib/workspace-tabs";
import {
	filterIssues,
	groupIssues,
	orderIssues,
	parseIssueView,
} from "#/lib/workspace-view";

export const Route = createFileRoute(
	"/_app/workspaces_/$workspaceId/issues/$issueId",
)({
	// the parent layout already loads the Workspace, Issues and Members; only the detail is ours
	loader: async ({ params }) => {
		const issueApi = api()
			.api.workspaces({ id: params.workspaceId })
			.issues({ issueId: params.issueId });
		const issueCall = issueApi.get();
		const commentsCall = issueApi.comments.get({ query: { limit: 100 } });
		// if the Issue 404s below, the sibling is never awaited; network failures must not go unhandled
		void commentsCall.catch(() => {});
		const issue = await issueCall;
		if (issue.error) {
			if ((issue.error as { status?: number }).status === 404) throw notFound();
			throw issue.error;
		}
		if (!issue.data) throw notFound();
		const comments = await ok(commentsCall);
		return { detail: issue.data, comments };
	},
	component: IssuePage,
});

const app = getRouteApi("/_app");
const workspaceRoute = getRouteApi("/_app/workspaces_/$workspaceId");

function IssuePage() {
	const { detail, comments } = Route.useLoaderData();
	const { workspace, issues, panelIssues, members } =
		workspaceRoute.useLoaderData();
	const search = workspaceRoute.useSearch();
	const panelMode = resolveWorkspaceTab(search) === "overview";
	const { user } = app.useRouteContext();
	const canWrite =
		workspace.state === "active" && workspace.myRole !== "viewer";
	// the command menu acts on the Issue the overlay shows
	const { setOpenIssueId } = useCommandMenu();
	useEffect(() => {
		setOpenIssueId(detail.issue.id);
		return () => setOpenIssueId(null);
	}, [setOpenIssueId, detail.issue.id]);
	const issueView = parseIssueView(search);
	const myAgentIds = members
		.filter(
			(member) =>
				member.actorKind === "agent" && member.sponsorUserId === user.id,
		)
		.map((member) => member.actorId);
	const ordered = orderIssues(
		filterIssues(issues, issueView, { currentUserId: user.id, myAgentIds }),
		issueView.order,
	);
	// j/k and the previous/next controls walk the order the list shows
	const issueOrder = panelMode
		? (() => {
				const ids = panelIssues.issues.map((issue) => issue.id);
				return ids.includes(detail.issue.id) ? ids : [detail.issue.id, ...ids];
			})()
		: groupIssues(ordered, issueView.group, { members }).flatMap((group) =>
				group.issues.map((issue) => issue.id),
			);
	const view = (
		<IssueDetailView
			key={detail.issue.id}
			workspace={workspace}
			detail={detail}
			members={members}
			comments={comments}
			issueOrder={issueOrder}
			currentUserId={user.id}
			canWrite={canWrite}
			embedded={panelMode}
		/>
	);
	if (panelMode) return view;
	return (
		<div className="absolute inset-0 flex flex-col bg-background">{view}</div>
	);
}
