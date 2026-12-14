import { createFileRoute } from "@tanstack/react-router";
import { MyWorkView } from "#/components/MyWork";
import { api, ok } from "#/lib/api";
import type { MyWorkItem } from "#/lib/collaboration";

export const Route = createFileRoute("/_app/my-work")({
	loader: async () => {
		const work = await ok(api().api["my-work"].get({ query: { limit: 100 } }));
		// the api types a merged My Work row as a loose record; it is an Issue row
		return { items: work.items as unknown as MyWorkItem[] };
	},
	component: MyWorkPage,
});

function MyWorkPage() {
	const { items } = Route.useLoaderData();
	return <MyWorkView items={items} />;
}
