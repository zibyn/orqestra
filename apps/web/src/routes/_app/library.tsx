import { createFileRoute, getRouteApi } from "@tanstack/react-router";
import { LibraryFiles } from "#/components/LibraryFiles";
import { PageFrame } from "#/components/PageFrame";
import { m } from "#/paraglide/messages";

export const Route = createFileRoute("/_app/library")({
	component: LibraryPage,
});

const app = getRouteApi("/_app");

/** The User's Library: every File they uploaded or an Agent attached, or a Workspace's they take part in, searched, filtered, previewed, downloaded and deleted. */
function LibraryPage() {
	const { workspaces } = app.useLoaderData();
	return (
		<PageFrame title={m.library_page()} description={m.library_page_hint()}>
			<LibraryFiles workspaces={workspaces} />
		</PageFrame>
	);
}
