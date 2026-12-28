import { useQuery } from "@tanstack/react-query";
import {
	createFileRoute,
	getRouteApi,
	Link,
	useNavigate,
	useRouter,
} from "@tanstack/react-router";
import { useRef, useState } from "react";
import { Composer } from "#/components/Composer";
import {
	loadWorkSections,
	WorkbenchView,
	type WorkSectionPage,
} from "#/components/MyWork";
import { PageFrame } from "#/components/PageFrame";
import { Switch } from "#/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "#/components/ui/toggle-group";
import { api, ok } from "#/lib/api";
import { uploadFiles } from "#/lib/uploads";
import { m } from "#/paraglide/messages";

type HomeSearch = {
	/** The personal new-conversation entry stays reachable from the Workbench. */
	compose?: boolean;
	workspaceId?: string;
};

type HomeData = {
	compose: boolean;
	sections: WorkSectionPage[];
};

export const Route = createFileRoute("/_app/")({
	validateSearch: (search: Record<string, unknown>): HomeSearch => ({
		compose:
			search.compose === true || search.compose === "true" ? true : undefined,
		workspaceId:
			typeof search.workspaceId === "string" && search.workspaceId
				? search.workspaceId
				: undefined,
	}),
	loaderDeps: ({ search: { compose, workspaceId } }) => ({
		compose: compose ?? false,
		workspaceId,
	}),
	loader: async ({ deps }): Promise<HomeData> =>
		deps.compose
			? { compose: true, sections: [] }
			: {
					compose: false,
					sections: await loadWorkSections({ workspaceId: deps.workspaceId }),
				},
	component: HomePage,
});

const app = getRouteApi("/_app");

function HomePage() {
	const data = Route.useLoaderData();
	const search = Route.useSearch();
	if (data.compose) return <NewConversation />;
	return (
		<PageFrame title={m.workbench_page()} description={m.workbench_hint()}>
			<WorkbenchView initial={data.sections} workspaceId={search.workspaceId} />
		</PageFrame>
	);
}

function NewConversation() {
	const agents = app.useLoaderData().agents.filter((a) => a.pickable);
	const { user } = app.useRouteContext();
	const [agentId, setAgentId] = useState(
		() => (agents.find((a) => a.default) ?? agents[0])?.id,
	);
	const [incognito, setIncognito] = useState(false);
	const started = useRef<{ agentId: string; incognito: boolean; id: string }>(
		undefined,
	);
	const navigate = useNavigate();
	const router = useRouter();
	const referenceOptions = useQuery({
		queryKey: ["reference-options"],
		queryFn: () => ok(api().api["reference-options"].get()),
	});

	return (
		// the greeting and the Composer are one block, centred a little above the middle;
		// my-auto keeps it centred while letting a short viewport (a touch keyboard) scroll instead of clip
		<div className="flex min-h-0 flex-1 flex-col overflow-y-auto pb-[12svh]">
			<div className="my-auto w-full">
				<div className="flex flex-col items-center gap-3 px-4 pb-8 text-center">
					<h1 className="text-3xl font-semibold sm:text-4xl">
						{m.empty_title()}
					</h1>
					{!agentId && (
						<p className="text-sm text-muted-foreground">
							{user.admin ? (
								<Link to="/console/providers" className="text-link underline">
									{m.no_models_admin()}
								</Link>
							) : (
								m.no_models_member()
							)}
						</p>
					)}
					{agents.length > 1 && agentId && (
						// an Agent is the whole Conversation's, so it is picked here, not by each message's Model and thinking
						<div className="flex max-w-2xl flex-col items-center gap-2">
							<ToggleGroup
								variant="outline"
								aria-label={m.agent()}
								className="flex-wrap justify-center"
								value={[agentId]}
								// pressing the picked one again would unpick it; one is always picked
								onValueChange={([id]) => id && setAgentId(id)}
							>
								{agents.map((a) => (
									<ToggleGroupItem key={a.id} value={a.id}>
										{a.name}
									</ToggleGroupItem>
								))}
							</ToggleGroup>
							<p className="text-sm text-muted-foreground">
								{agents.find((a) => a.id === agentId)?.description}
							</p>
						</div>
					)}
					{agentId && (
						// chosen here only: a started Conversation keeps it
						<div className="flex items-center gap-2 text-sm text-muted-foreground">
							<Switch
								id="incognito"
								checked={incognito}
								onCheckedChange={setIncognito}
							/>
							<label htmlFor="incognito">
								{m.incognito()}
								{incognito && ` · ${m.incognito_hint()}`}
							</label>
						</div>
					)}
				</div>
				{agentId && (
					<Composer
						agents={agents}
						agentId={agentId}
						incognito={incognito}
						references={referenceOptions.data}
						running={false}
						onStop={() => {}}
						onSend={async ({ files, ...input }) => {
							// attachments go with a Conversation started for them; a failed upload reuses it
							let conversationId =
								started.current?.agentId === agentId &&
								started.current.incognito === incognito
									? started.current.id
									: undefined;
							if (files.length && !conversationId) {
								({ id: conversationId } = await ok(
									api().api.conversations.post({ agentId, incognito }),
								));
								started.current = { agentId, incognito, id: conversationId };
							}
							const attachments = conversationId
								? await uploadFiles(conversationId, files)
								: [];
							const { conversationId: id } = await ok(
								api().api.messages.post({
									...input,
									agentId,
									conversationId,
									attachments,
									incognito,
								}),
							);
							await router.invalidate();
							await navigate({
								to: "/c/$conversationId",
								params: { conversationId: id },
							});
						}}
					/>
				)}
			</div>
		</div>
	);
}
