import { createFileRoute, Outlet } from "@tanstack/react-router";
import { AppSidebar } from "#/components/AppSidebar";
import { CommandMenuProvider } from "#/components/CommandMenu";
import { RouteError, RoutePending } from "#/components/RouteState";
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
		const [conversations, projects, tasks, agents, models, attention] =
			await Promise.all([
				ok(api().api.conversations.get()),
				ok(api().api.projects.get()),
				ok(api().api["scheduled-tasks"].get()),
				ok(api().api["agent-options"].get()),
				ok(api().api["model-options"].get()),
				// the sidebar marks how much Attention waits; the Inbox itself pages its rows
				ok(api().api.inbox.get({ query: { unread: true, limit: 100 } })),
			]);
		return {
			conversations,
			projects,
			tasks,
			agents,
			models,
			attention: attention.items.length,
		};
	},
	pendingComponent: RoutePending,
	errorComponent: RouteError,
	component: AppLayout,
});

function AppLayout() {
	const { user } = Route.useRouteContext();
	const { conversations, projects, tasks, attention } = Route.useLoaderData();
	return (
		<CommandMenuProvider projects={projects}>
			<SidebarProvider>
				<AppSidebar
					user={user}
					conversations={conversations}
					projects={projects}
					tasks={tasks}
					attention={attention}
				/>
				<SidebarInset className="h-svh overflow-hidden md:h-[calc(100svh-1rem)]">
					<header className="flex h-12 shrink-0 items-center px-2">
						<SidebarTrigger aria-label={m.toggle_sidebar()} />
					</header>
					<Outlet />
				</SidebarInset>
			</SidebarProvider>
		</CommandMenuProvider>
	);
}
