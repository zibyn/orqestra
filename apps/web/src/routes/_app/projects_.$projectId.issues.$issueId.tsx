import {
	createFileRoute,
	getRouteApi,
	notFound,
	useRouter,
} from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useCommandMenu } from "#/components/CommandMenu";
import { IssueDetailView } from "#/components/IssueDetail";
import { NewIssueDialog } from "#/components/NewIssueDialog";
import { api, ok } from "#/lib/api";
import {
	filterIssues,
	groupIssues,
	orderIssues,
	resolveIssueView,
} from "#/lib/project-view";

export const Route = createFileRoute(
	"/_app/projects_/$projectId/issues/$issueId",
)({
	// the parent layout already loads the Project, Statuses, Types and Members; only the detail is ours
	loader: async ({ params }) => {
		const issueApi = api()
			.api.projects({ id: params.projectId })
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
const projectRoute = getRouteApi("/_app/projects_/$projectId");

function IssuePage() {
	const { detail, comments } = Route.useLoaderData();
	const {
		project,
		issues,
		statuses,
		members,
		types,
		typeFields,
		views,
		templates,
	} = projectRoute.useLoaderData();
	const search = projectRoute.useSearch();
	const { user } = app.useRouteContext();
	const router = useRouter();
	const [addingSubIssue, setAddingSubIssue] = useState(false);
	const canWrite = project.state === "active" && project.myRole !== "viewer";
	// the command menu acts on the Issue the overlay shows
	const { setOpenIssueId } = useCommandMenu();
	useEffect(() => {
		setOpenIssueId(detail.issue.id);
		return () => setOpenIssueId(null);
	}, [setOpenIssueId, detail.issue.id]);
	const issueView = resolveIssueView(search, views, user.id);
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
				issues={issues}
				comments={comments}
				issueOrder={issueOrder}
				currentUserId={user.id}
				canWrite={canWrite}
				statuses={statuses}
				types={types}
				typeFields={typeFields}
				onAddSubIssue={() => setAddingSubIssue(true)}
			/>
			<NewIssueDialog
				open={canWrite && addingSubIssue}
				onOpenChange={setAddingSubIssue}
				projectId={project.id}
				types={types}
				statuses={statuses}
				typeFields={typeFields}
				members={members}
				issues={issues}
				currentUserId={user.id}
				templates={templates}
				initialParent={{
					id: detail.issue.id,
					number: detail.issue.number,
					title: detail.issue.title,
					typeId: detail.issue.typeId,
					priority: detail.issue.priority,
				}}
				stayOpenOnCreate
				onCreated={() => {
					void router.invalidate();
				}}
			/>
		</div>
	);
}
