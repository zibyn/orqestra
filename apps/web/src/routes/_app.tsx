import { createFileRoute, Outlet } from "@tanstack/react-router";
import { AppBreadcrumbs } from "#/components/AppBreadcrumbs";
import { AppSidebar } from "#/components/AppSidebar";
import { CommandMenuProvider } from "#/components/CommandMenu";
import { RouteError } from "#/components/RouteState";
import { Separator } from "#/components/ui/separator";
import {
	SidebarInset,
	SidebarProvider,
	SidebarTrigger,
} from "#/components/ui/sidebar";
import { api, ok } from "#/lib/api";
import { signIn } from "#/lib/instance";
import { m } from "#/paraglide/messages";

// Signed-in two-column shell: Conversation sidebar on the left, the current view on the right
export const Route = createFileRoute("/_app")({
	beforeLoad: ({ context, location }) => {
		if (!context.user) throw signIn(location.href);
		return { user: context.user };
	},
	loader: async () => {
		const [conversations, workspaces, agents, models, attention] =
			await Promise.all([
				ok(api().api.conversations.get()),
				ok(api().api.workspaces.get()),
				ok(api().api["agent-options"].get()),
				ok(api().api["model-options"].get()),
				// the sidebar marks how much Attention waits; the Inbox itself pages its rows
				ok(api().api.inbox.get({ query: { unread: true, limit: 100 } })),
			]);
		return {
			conversations,
			workspaces,
			agents,
			models,
			attention: attention.items.length,
		};
	},
	errorComponent: RouteError,
	component: AppLayout,
});

function AppLayout() {
	const { user } = Route.useRouteContext();
	const { conversations, workspaces, attention } = Route.useLoaderData();
	return (
		<CommandMenuProvider workspaces={workspaces}>
			<SidebarProvider>
				<AppSidebar
					user={user}
					conversations={conversations}
					workspaces={workspaces}
					attention={attention}
				/>
				<SidebarInset className="h-svh overflow-hidden md:h-[calc(100svh-1rem)]">
					<header className="flex h-12 shrink-0 items-center gap-2 border-b px-3">
						<SidebarTrigger className="-ml-1" aria-label={m.toggle_sidebar()} />
						<Separator
							orientation="vertical"
							className="mr-1 data-vertical:h-4 data-vertical:self-center"
						/>
						<AppBreadcrumbs />
					</header>
					<Outlet />
				</SidebarInset>
			</SidebarProvider>
		</CommandMenuProvider>
	);
}
