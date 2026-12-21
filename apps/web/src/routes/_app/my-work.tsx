import { createFileRoute } from "@tanstack/react-router";
import { loadWorkSections, WorkbenchView } from "#/components/MyWork";
import { PageFrame } from "#/components/PageFrame";
import { m } from "#/paraglide/messages";

type MyWorkSearch = {
	workspaceId?: string;
};

export const Route = createFileRoute("/_app/my-work")({
	validateSearch: (search): MyWorkSearch => ({
		workspaceId:
			typeof search.workspaceId === "string" && search.workspaceId
				? search.workspaceId
				: undefined,
	}),
	loaderDeps: ({ search: { workspaceId } }) => ({ workspaceId }),
	loader: async ({ deps }) => ({
		sections: await loadWorkSections({ workspaceId: deps.workspaceId }),
	}),
	component: MyWorkPage,
});

function MyWorkPage() {
	const data = Route.useLoaderData();
	const search = Route.useSearch();
	return (
		<PageFrame title={m.my_work_page()} description={m.my_work_hint()}>
			<WorkbenchView initial={data.sections} workspaceId={search.workspaceId} />
		</PageFrame>
	);
}
