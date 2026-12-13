import { createFileRoute, getRouteApi, notFound } from "@tanstack/react-router";
import { IssueDetailView } from "#/components/IssueDetail";
import { api, ok } from "#/lib/api";
import type { IssueAttachment, TypeFields } from "#/lib/issues";
import { messageAttachments } from "#/lib/threads";

export const Route = createFileRoute(
	"/_app/projects_/$projectId_/issues/$issueId",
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
		const [statuses, types, members, threads] = await Promise.all([
			ok(api().api.projects({ id: params.projectId }).statuses.get()),
			ok(api().api.projects({ id: params.projectId })["issue-types"].get()),
			ok(api().api.projects({ id: params.projectId }).members.get()),
			ok(
				api()
					.api.projects({ id: params.projectId })
					.threads.get({ query: { limit: 100 } }),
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
		// the Attachments come from the messages of the linked Threads; a private Thread the reader cannot see is skipped
		const threadViews = await Promise.all(
			issue.data.threads.map((thread) =>
				api()
					.api.projects({ id: params.projectId })
					.threads({ threadId: thread.id })
					.get(),
			),
		);
		const seen = new Set<string>();
		const attachments: IssueAttachment[] = [];
		for (const view of threadViews) {
			if (!view.data) continue;
			const threadId = view.data.id;
			for (const row of view.data.messages)
				for (const file of messageAttachments(row.message)) {
					const key = `${threadId}:${file.path}`;
					if (seen.has(key)) continue;
					seen.add(key);
					attachments.push({ ...file, threadId });
				}
		}
		return {
			project: project.data,
			detail: issue.data,
			statuses,
			types,
			typeFields,
			members,
			threads: threads.items,
			attachments,
		};
	},
	component: IssuePage,
});

const app = getRouteApi("/_app");

function IssuePage() {
	const {
		project,
		detail,
		statuses,
		types,
		typeFields,
		members,
		threads,
		attachments,
	} = Route.useLoaderData();
	const { user } = app.useRouteContext();
	return (
		<IssueDetailView
			project={project}
			detail={detail}
			statuses={statuses}
			types={types}
			typeFields={typeFields}
			members={members}
			threads={threads}
			attachments={attachments}
			currentUserId={user.id}
			canWrite={project.state === "active" && project.myRole !== "viewer"}
		/>
	);
}
