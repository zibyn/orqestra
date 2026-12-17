import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { MyWorkView } from "#/components/MyWork";
import { api, ok } from "#/lib/api";
import {
	isMyWorkTab,
	type MyWorkCounts,
	type MyWorkItem,
	type MyWorkTab,
} from "#/lib/collaboration";
import { m } from "#/paraglide/messages";

type MyWorkSearch = {
	tab?: MyWorkTab;
	workspaceId?: string;
};

type MyWorkLoad = {
	base: Awaited<ReturnType<typeof Route.useLoaderData>>;
	items: MyWorkItem[];
	next?: string;
	loading: boolean;
	error: string;
};

export const Route = createFileRoute("/_app/my-work")({
	validateSearch: (search): MyWorkSearch => ({
		tab: isMyWorkTab(search.tab) ? search.tab : undefined,
		workspaceId:
			typeof search.workspaceId === "string" && search.workspaceId
				? search.workspaceId
				: undefined,
	}),
	loaderDeps: ({ search: { workspaceId } }) => ({ workspaceId }),
	loader: async ({ deps }) => {
		const work = await ok(
			api().api["my-work"].get({
				query: {
					limit: 100,
					...(deps.workspaceId ? { workspaceId: deps.workspaceId } : {}),
				},
			}),
		);
		// the api types a merged My Work row as a loose record; it is an Issue row
		return {
			items: work.items as unknown as MyWorkItem[],
			next: work.next,
			counts: work.counts as unknown as MyWorkCounts,
		};
	},
	component: MyWorkPage,
});

function MyWorkPage() {
	const data = Route.useLoaderData();
	const search = Route.useSearch();
	const navigate = Route.useNavigate();
	const tab = search.tab ?? "participating";
	const [more, setMore] = useState<MyWorkLoad | null>(null);
	const active = more && more.base === data ? more : null;
	const items = active ? [...data.items, ...active.items] : data.items;
	const next = active ? active.next : data.next;

	const loadMore = async () => {
		if (!next || active?.loading) return;
		const base = data;
		const cursor = next;
		const loaded = active?.items ?? [];
		setMore({
			base,
			items: loaded,
			next: cursor,
			loading: true,
			error: "",
		});
		try {
			const page = await ok(
				api().api["my-work"].get({
					query: {
						limit: 100,
						cursor,
						...(search.workspaceId ? { workspaceId: search.workspaceId } : {}),
					},
				}),
			);
			setMore((current) =>
				current?.base === base
					? {
							base,
							items: [
								...current.items,
								...(page.items as unknown as MyWorkItem[]),
							],
							next: page.next,
							loading: false,
							error: "",
						}
					: current,
			);
		} catch {
			setMore((current) =>
				current?.base === base
					? {
							...current,
							loading: false,
							error: m.my_work_load_failed(),
						}
					: current,
			);
		}
	};

	return (
		<MyWorkView
			items={items}
			counts={data.counts}
			tab={tab}
			onTab={(nextTab) =>
				void navigate({
					search: { ...search, tab: nextTab },
					replace: true,
				})
			}
			hasMore={!!next}
			loadingMore={active?.loading ?? false}
			loadError={active?.error ?? ""}
			onLoadMore={() => void loadMore()}
		/>
	);
}
