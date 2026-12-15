import { Link } from "@tanstack/react-router";
import { BotIcon, LockIcon } from "lucide-react";
import { Badge } from "#/components/ui/badge";
import {
	Breadcrumb,
	BreadcrumbItem,
	BreadcrumbLink,
	BreadcrumbList,
	BreadcrumbSeparator,
} from "#/components/ui/breadcrumb";
import { m } from "#/paraglide/messages";

/** The Project a private Project Conversation belongs to, with its title, Agent and private-only marker. */
export function ProjectConversationContextBar({
	project,
	title,
	agentName,
}: {
	project: { id: string; name: string };
	/** The Conversation's generated or renamed title; null before it has one. */
	title: string | null;
	/** The Agent's name, or its id when the loader has no definition for it. */
	agentName: string;
}) {
	return (
		<section
			aria-label={m.project_conversation_context()}
			className="shrink-0 border-b bg-background"
		>
			<div className="mx-auto flex w-full max-w-3xl flex-col gap-1.5 px-4 py-3">
				<div className="flex flex-wrap items-center gap-x-2 gap-y-1">
					<Breadcrumb className="min-w-0">
						<BreadcrumbList className="flex-nowrap">
							<BreadcrumbItem className="shrink-0">
								<BreadcrumbLink render={<Link to="/projects" />}>
									{m.projects()}
								</BreadcrumbLink>
							</BreadcrumbItem>
							<BreadcrumbSeparator />
							<BreadcrumbItem className="min-w-0">
								<BreadcrumbLink
									className="block truncate"
									render={
										<Link
											to="/projects/$projectId"
											params={{ projectId: project.id }}
										/>
									}
								>
									{project.name}
								</BreadcrumbLink>
							</BreadcrumbItem>
						</BreadcrumbList>
					</Breadcrumb>
					<Badge variant="outline" className="shrink-0">
						<LockIcon />
						{m.project_conversation_private()}
					</Badge>
				</div>
				<div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
					<h1 className="min-w-0 truncate text-base font-semibold">
						{title || m.untitled_conversation()}
					</h1>
					{agentName && (
						<span className="flex min-w-0 items-center gap-1 text-sm text-muted-foreground">
							<BotIcon className="size-4 shrink-0" aria-hidden />
							<span className="truncate">{agentName}</span>
						</span>
					)}
				</div>
				<p className="text-xs text-muted-foreground">
					{m.project_conversation_private_hint()}
				</p>
			</div>
		</section>
	);
}
