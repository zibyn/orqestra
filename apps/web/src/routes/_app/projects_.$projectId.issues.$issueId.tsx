import { createFileRoute, getRouteApi, notFound } from "@tanstack/react-router";
import { useEffect } from "react";
import { useCommandMenu } from "#/components/CommandMenu";
import { IssueDetailView } from "#/components/IssueDetail";
import { api, ok } from "#/lib/api";
import {
	filterIssues,
	groupIssues,
	orderIssues,
	parseIssueView,
} from "#/lib/project-view";

export const Route = createFileRoute(
	"/_app/projects_/$projectId/issues/$issueId",
)({
	// the parent layout already loads the Project, Statuses, Types and Members; only the detail is ours
	loader: async ({ params }) => {
		const issue = await api()
			.api.projects({ id: params.projectId })
			.issues({ issueId: params.issueId })
			.get();
		if (issue.error) {
			if ((issue.error as { status?: number }).status === 404) throw notFound();
			throw issue.error;
		}
		if (!issue.data) throw notFound();
		const comments = await ok(
			api()
				.api.projects({ id: params.projectId })
				.issues({ issueId: params.issueId })
				.comments.get({ query: { limit: 100 } }),
		);
		return { detail: issue.data, comments };
	},
	component: IssuePage,
});

const app = getRouteApi("/_app");
const projectRoute = getRouteApi("/_app/projects_/$projectId");

function IssuePage() {
	const { detail, comments } = Route.useLoaderData();
	const { project, issues, statuses, members, types, typeFields } =
		projectRoute.useLoaderData();
	const search = projectRoute.useSearch();
	const { user } = app.useRouteContext();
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
	// j/k and the previous/next controls walk the order the list or board shows
	const issueOrder =
		issueView.view === "board"
			? [...statuses]
					.sort((a, b) => a.position - b.position)
					.flatMap((status) =>
						ordered
							.filter((issue) => issue.statusId === status.id)
							.map((issue) => issue.id),
					)
			: groupIssues(ordered, issueView.group, { statuses, members }).flatMap(
					(group) => group.issues.map((issue) => issue.id),
				);
	return (
		<div className="absolute inset-0 flex flex-col bg-background">
			<IssueDetailView
				key={detail.issue.id}
				project={project}
				detail={detail}
				members={members}
				comments={comments}
				issueOrder={issueOrder}
				currentUserId={user.id}
				canWrite={project.state === "active" && project.myRole !== "viewer"}
				statuses={statuses}
				types={types}
				typeFields={typeFields}
			/>
		</div>
	);
}
