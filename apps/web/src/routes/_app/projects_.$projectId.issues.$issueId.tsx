import { createFileRoute, getRouteApi, notFound } from "@tanstack/react-router";
import { IssueDetailView } from "#/components/IssueDetail";
import { api, ok } from "#/lib/api";
import type { TypeFields } from "#/lib/issues";

export const Route = createFileRoute(
	"/_app/projects_/$projectId/issues/$issueId",
)({
	loader: async ({ params }) => {
		const project = await api().api.projects({ id: params.projectId }).get();
		if (project.error) {
			if (project.error.status === 404) throw notFound();
			throw project.error;
		}
		const issue = await api()
			.api.projects({ id: params.projectId })
			.issues({ issueId: params.issueId })
			.get();
		if (issue.error) {
			if ((issue.error as { status?: number }).status === 404) throw notFound();
			throw issue.error;
		}
		if (!project.data || !issue.data) throw notFound();
		const [statuses, types, members, comments] = await Promise.all([
			ok(api().api.projects({ id: params.projectId }).statuses.get()),
			ok(api().api.projects({ id: params.projectId })["issue-types"].get()),
			ok(api().api.projects({ id: params.projectId }).members.get()),
			ok(
				api()
					.api.projects({ id: params.projectId })
					.issues({ issueId: params.issueId })
					.comments.get({ query: { limit: 100 } }),
			),
		]);
		const typeFieldLists = await Promise.all(
			types.map((type) =>
				ok(
					api()
						.api.projects({ id: params.projectId })
						["issue-types"]({ typeId: type.id })
						.fields.get(),
				),
			),
		);
		const typeFields: TypeFields = Object.fromEntries(
			types.map((type, index) => [type.id, typeFieldLists[index]]),
		);
		return {
			project: project.data,
			detail: issue.data,
			statuses,
			types,
			typeFields,
			members,
			comments,
		};
	},
	component: IssuePage,
});

const app = getRouteApi("/_app");

function IssuePage() {
	const { project, detail, statuses, types, typeFields, members, comments } =
		Route.useLoaderData();
	const { user } = app.useRouteContext();
	return (
		<div className="absolute inset-0 flex flex-col bg-background">
			<IssueDetailView
				project={project}
				detail={detail}
				statuses={statuses}
				types={types}
				typeFields={typeFields}
				members={members}
				comments={comments}
				currentUserId={user.id}
				canWrite={project.state === "active" && project.myRole !== "viewer"}
			/>
		</div>
	);
}
