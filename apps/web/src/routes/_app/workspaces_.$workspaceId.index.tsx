import { createFileRoute } from "@tanstack/react-router";

// the Workspace layout renders the content; the index route only makes it a parent
export const Route = createFileRoute("/_app/workspaces_/$workspaceId/")({
	component: () => null,
});
