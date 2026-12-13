import { createFileRoute, getRouteApi } from "@tanstack/react-router";
import { ConsolePage } from "#/components/ConsolePage";
import { LibraryFiles } from "#/components/LibraryFiles";
import { m } from "#/paraglide/messages";

export const Route = createFileRoute("/_app/library")({
	component: LibraryPage,
});

const app = getRouteApi("/_app");

/** The User's Library: every File they uploaded or an Agent attached, or a Project's they take part in, searched, filtered, previewed, downloaded and deleted. */
function LibraryPage() {
	const { projects } = app.useLoaderData();
	return (
		<div className="flex-1 overflow-y-auto px-4 py-6 md:px-10 md:py-10">
			<ConsolePage title={m.library_page()} description={m.library_page_hint()}>
				<LibraryFiles projects={projects} />
			</ConsolePage>
		</div>
	);
}
