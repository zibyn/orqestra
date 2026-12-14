import { createFileRoute } from "@tanstack/react-router";
import { MyWorkView } from "#/components/MyWork";
import { api, ok } from "#/lib/api";
import {
	isMyWorkTab,
	type MyWorkItem,
	type MyWorkTab,
} from "#/lib/collaboration";

type MyWorkSearch = {
	tab?: MyWorkTab;
	projectId?: string;
};

export const Route = createFileRoute("/_app/my-work")({
	validateSearch: (search): MyWorkSearch => ({
		tab: isMyWorkTab(search.tab) ? search.tab : undefined,
		projectId:
			typeof search.projectId === "string" && search.projectId
				? search.projectId
				: undefined,
	}),
	loaderDeps: ({ search: { projectId } }) => ({ projectId }),
	loader: async ({ deps }) => {
		const work = await ok(
			api().api["my-work"].get({
				query: {
					limit: 100,
					...(deps.projectId ? { projectId: deps.projectId } : {}),
				},
			}),
		);
		// the api types a merged My Work row as a loose record; it is an Issue row
		return { items: work.items as unknown as MyWorkItem[] };
	},
	component: MyWorkPage,
});

function MyWorkPage() {
	const { items } = Route.useLoaderData();
	const search = Route.useSearch();
	const navigate = Route.useNavigate();
	const tab = search.tab ?? "leading";
	return (
		<MyWorkView
			items={items}
			tab={tab}
			onTab={(next) =>
				void navigate({
					search: { ...search, tab: next },
					replace: true,
				})
			}
		/>
	);
}
