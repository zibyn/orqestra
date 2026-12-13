import { createFileRoute } from "@tanstack/react-router";
import { MyWorkView } from "#/components/MyWork";
import { api, ok } from "#/lib/api";
import type { MyWorkItem } from "#/lib/collaboration";

export const Route = createFileRoute("/_app/my-work")({
	loader: async () => {
		const work = await ok(api().api["my-work"].get({ query: { limit: 100 } }));
		// the api types a merged My Work row as a loose record; it is a Thread or an Issue row
		const items = work.items as unknown as MyWorkItem[];
		// an Issue row carries no Participants, so read them from each Issue's detail
		const withParticipants = await Promise.all(
			items.map(async (item) => {
				if (item.kind !== "issue") return item;
				const detail = await api()
					.api.projects({ id: item.projectId })
					.issues({ issueId: item.id })
					.get();
				return detail.data
					? { ...item, participants: detail.data.participants }
					: item;
			}),
		);
		return { items: withParticipants };
	},
	component: MyWorkPage,
});

function MyWorkPage() {
	const { items } = Route.useLoaderData();
	return <MyWorkView items={items} />;
}
