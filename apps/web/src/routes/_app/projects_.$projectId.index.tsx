import { createFileRoute } from "@tanstack/react-router";

// the Project layout renders the content; the index route only makes it a parent
export const Route = createFileRoute("/_app/projects_/$projectId/")({
	component: () => null,
});
