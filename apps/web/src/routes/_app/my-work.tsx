import { createFileRoute, redirect } from "@tanstack/react-router";

type MyWorkSearch = {
	compose?: boolean;
	workspaceId?: string;
};

// My Work was merged into the one Workbench at /; old links forward with their query.
export const Route = createFileRoute("/_app/my-work")({
	validateSearch: (search: Record<string, unknown>): MyWorkSearch => ({
		compose:
			search.compose === true || search.compose === "true" ? true : undefined,
		workspaceId:
			typeof search.workspaceId === "string" && search.workspaceId
				? search.workspaceId
				: undefined,
	}),
	beforeLoad: () => {
		throw redirect({ to: "/", search: true });
	},
});
