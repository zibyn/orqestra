import { createFileRoute, getRouteApi, notFound } from "@tanstack/react-router";
import { ThreadView } from "#/components/ThreadView";
import { api, ok } from "#/lib/api";
import type { TypeFields } from "#/lib/issues";
import type { ThreadDetail } from "#/lib/threads";

export const Route = createFileRoute(
	"/_app/projects_/$projectId_/threads/$threadId",
)({
	loader: async ({ params }) => {
		const project = await api().api.projects({ id: params.projectId }).get();
		const thread = await api()
			.api.projects({ id: params.projectId })
			.threads({ threadId: params.threadId })
			.get();
		// a non-Participant of a private Thread, or no such Project or Thread
		if (project.error) {
			if (project.error.status === 404) throw notFound();
			throw project.error;
		}
		if (thread.error) {
			const status = (thread.error as { status?: number }).status;
			if (status === 404) throw notFound();
			throw thread.error;
		}
		if (!project.data || !thread.data) throw notFound();
		const [members, issues, statuses, types] = await Promise.all([
			ok(api().api.projects({ id: params.projectId }).members.get()),
			ok(
				api()
					.api.projects({ id: params.projectId })
					.issues.get({ query: { limit: 100 } }),
			),
			ok(api().api.projects({ id: params.projectId }).statuses.get()),
			ok(api().api.projects({ id: params.projectId })["issue-types"].get()),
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
			// the Thread carries its own creator, status and awaitingReply
			thread: thread.data as unknown as ThreadDetail,
			members,
			issues: issues.issues,
			statuses,
			types,
			typeFields,
		};
	},
	component: ThreadPage,
});

const app = getRouteApi("/_app");

function ThreadPage() {
	const { project, thread, members, issues, statuses, types, typeFields } =
		Route.useLoaderData();
	const { user } = app.useRouteContext();
	return (
		<ThreadView
			project={project}
			thread={thread}
			members={members}
			issues={issues}
			statuses={statuses}
			types={types}
			typeFields={typeFields}
			currentUserId={user.id}
		/>
	);
}
