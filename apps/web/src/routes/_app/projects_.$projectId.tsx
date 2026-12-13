import {
	createFileRoute,
	getRouteApi,
	Link,
	notFound,
	useNavigate,
	useRouter,
} from "@tanstack/react-router";
import { Composer } from "#/components/Composer";
import { Badge } from "#/components/ui/badge";
import { api, ok } from "#/lib/api";
import { uploadFiles } from "#/lib/uploads";
import { m } from "#/paraglide/messages";

export const Route = createFileRoute("/_app/projects_/$projectId")({
	loader: async ({ params }) => {
		const [project, conversations] = await Promise.all([
			api().api.projects({ id: params.projectId }).get(),
			api().api.projects({ id: params.projectId }).conversations.get(),
		]);
		// not a Collaborator, or no such Project
		if (project.error?.status === 404 || conversations.error?.status === 404)
			throw notFound();
		if (project.error) throw project.error;
		if (conversations.error) throw conversations.error;
		return { project: project.data, conversations: conversations.data };
	},
	component: ProjectView,
});

const app = getRouteApi("/_app");

function ProjectView() {
	const { project, conversations } = Route.useLoaderData();
	const { agents } = app.useLoaderData();
	const agentId = (
		agents.find((a) => a.pickable && a.default) ??
		agents.find((a) => a.pickable)
	)?.id;
	const navigate = useNavigate();
	const router = useRouter();

	return (
		<div className="mx-auto flex min-h-0 w-full max-w-3xl flex-1 flex-col overflow-y-auto px-4 py-8">
			<div className="flex items-center gap-3 pb-2">
				<h1 className="text-2xl font-semibold">{project.name}</h1>
				{project.state !== "active" && (
					<Badge variant="outline">{project.state}</Badge>
				)}
			</div>
			{project.description && (
				<p className="pb-4 text-sm text-muted-foreground">
					{project.description}
				</p>
			)}
			{!!conversations.length && (
				<div className="pb-6">
					<h2 className="pb-2 text-sm font-medium text-muted-foreground">
						{m.conversations()}
					</h2>
					<ul className="flex flex-col divide-y rounded-lg border">
						{conversations.map((c) => (
							<li key={c.id}>
								<Link
									to="/c/$conversationId"
									params={{ conversationId: c.id }}
									className="block px-4 py-3 hover:bg-accent"
								>
									{c.title ?? m.untitled_conversation()}
								</Link>
							</li>
						))}
					</ul>
				</div>
			)}
			{agentId ? (
				<div className="mt-auto">
					<p className="pb-2 text-sm text-muted-foreground">
						{m.project_start_hint()}
					</p>
					<Composer
						agents={agents.filter((a) => a.pickable)}
						agentId={agentId}
						running={false}
						onStop={() => {}}
						onSend={async ({ files, ...input }) => {
							// attachments need a Conversation to be uploaded into, started in the Project
							let conversationId: string | undefined;
							if (files.length)
								({ id: conversationId } = await ok(
									api().api.conversations.post({
										agentId,
										incognito: false,
										projectId: project.id,
									}),
								));
							const attachments = conversationId
								? await uploadFiles(conversationId, files)
								: [];
							const { conversationId: id } = await ok(
								api().api.messages.post({
									...input,
									agentId,
									projectId: project.id,
									conversationId,
									attachments,
								}),
							);
							await router.invalidate();
							await navigate({
								to: "/c/$conversationId",
								params: { conversationId: id },
							});
						}}
					/>
				</div>
			) : (
				<p className="text-sm text-muted-foreground">{m.agent_offline()}</p>
			)}
		</div>
	);
}
