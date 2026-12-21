import { Link } from "@tanstack/react-router";
import { BotIcon, FileTextIcon, FolderIcon } from "lucide-react";
import { AgentStatusBadge } from "#/components/AgentStatusBadge";
import { MarkdownPreview } from "#/components/MarkdownEditor";
import { WorkbenchView, type WorkSectionPage } from "#/components/MyWork";
import { Badge } from "#/components/ui/badge";
import { Button } from "#/components/ui/button";
import {
	Card,
	CardAction,
	CardContent,
	CardHeader,
	CardTitle,
} from "#/components/ui/card";
import { Empty, EmptyHeader, EmptyTitle } from "#/components/ui/empty";
import { Item, ItemContent, ItemGroup } from "#/components/ui/item";
import type { AgentRunStatus } from "#/lib/agents";
import { memberLabel } from "#/lib/issues";
import { roleLabels } from "#/lib/labels";
import type { WorkspaceMember } from "#/lib/threads";
import { m } from "#/paraglide/messages";

/**
 * The Workspace home: its work (needs me, in progress, recent deliveries), materials (Brief and files)
 * and Agents. Member roles and permissions stay in Settings.
 */
export function WorkspaceOverview({
	workspace,
	work,
	members,
	agentStatuses,
}: {
	workspace: { id: string; brief: string };
	work: WorkSectionPage[];
	members: WorkspaceMember[];
	agentStatuses: Record<string, AgentRunStatus>;
}) {
	const userMembers = members.filter((member) => member.actorKind === "user");
	const agentMembers = members.filter((member) => member.actorKind === "agent");
	const sponsorName = (id: string) => {
		const member = userMembers.find((row) => row.actorId === id);
		return member ? memberLabel(member) : id;
	};
	const agentStatusOf = (member: WorkspaceMember) =>
		agentStatuses[member.actorId] ?? "idle";

	return (
		<div className="flex flex-col gap-8">
			<section className="flex flex-col gap-3">
				<h2 className="text-base font-medium">{m.workspace_overview_work()}</h2>
				<WorkbenchView
					initial={work}
					workspaceId={workspace.id}
					scope="workspace"
				/>
			</section>

			<div className="grid gap-6 lg:grid-cols-2">
				<Card size="sm">
					<CardHeader>
						<CardTitle>{m.workspace_overview_materials()}</CardTitle>
						<CardAction>
							<Link
								to="/workspaces/$workspaceId"
								params={{ workspaceId: workspace.id }}
								search={{ tab: "context", context: "brief" }}
								className="text-xs text-muted-foreground hover:text-foreground"
							>
								{m.workspace_overview_open_brief()}
							</Link>
						</CardAction>
					</CardHeader>
					<CardContent className="flex flex-col gap-4">
						{workspace.brief.trim() ? (
							<div className="max-h-56 overflow-hidden">
								<MarkdownPreview value={workspace.brief} />
							</div>
						) : (
							<Empty className="p-4">
								<EmptyHeader>
									<EmptyTitle className="text-sm font-normal text-muted-foreground">
										{m.workspace_brief_empty()}
									</EmptyTitle>
								</EmptyHeader>
							</Empty>
						)}
						<div className="flex flex-wrap gap-2">
							<Button
								variant="outline"
								size="sm"
								nativeButton={false}
								render={
									<Link
										to="/workspaces/$workspaceId"
										params={{ workspaceId: workspace.id }}
										search={{ tab: "context", context: "brief" }}
									/>
								}
							>
								<FileTextIcon data-icon="inline-start" />
								{m.workspace_overview_view_brief()}
							</Button>
							<Button
								variant="outline"
								size="sm"
								nativeButton={false}
								render={
									<Link
										to="/workspaces/$workspaceId"
										params={{ workspaceId: workspace.id }}
										search={{ tab: "context", context: "files" }}
									/>
								}
							>
								<FolderIcon data-icon="inline-start" />
								{m.workspace_overview_view_files()}
							</Button>
						</div>
					</CardContent>
				</Card>

				<Card size="sm">
					<CardHeader>
						<CardTitle>{m.workspace_overview_agents()}</CardTitle>
						<CardAction>
							<Link
								to="/workspaces/$workspaceId"
								params={{ workspaceId: workspace.id }}
								search={{ tab: "settings", section: "members" }}
								className="text-xs text-muted-foreground hover:text-foreground"
							>
								{m.workspace_overview_manage_members()}
							</Link>
						</CardAction>
					</CardHeader>
					<CardContent>
						{agentMembers.length ? (
							<ItemGroup className="gap-2.5">
								{agentMembers.map((member) => (
									<Item
										key={`${member.actorKind}:${member.actorId}`}
										size="xs"
										className="items-start p-0"
									>
										<span className="flex size-7 shrink-0 items-center justify-center rounded-full border bg-muted">
											<BotIcon className="size-3.5" />
										</span>
										<ItemContent className="min-w-0 flex-1">
											<div className="flex flex-wrap items-center gap-1">
												<span className="truncate text-sm font-medium">
													{memberLabel(member)}
												</span>
												<Badge variant="outline">
													{roleLabels[member.role]()}
												</Badge>
												<AgentStatusBadge
													status={agentStatusOf(member)}
													title={m.issue_agent_status_title()}
												/>
											</div>
											{member.sponsorUserId && (
												<p className="truncate text-xs text-muted-foreground">
													{m.member_sponsor_of({
														name: sponsorName(member.sponsorUserId),
													})}
												</p>
											)}
										</ItemContent>
									</Item>
								))}
							</ItemGroup>
						) : (
							<Empty className="p-4">
								<EmptyHeader>
									<EmptyTitle className="text-sm font-normal text-muted-foreground">
										{m.workspace_overview_agent_empty()}
									</EmptyTitle>
								</EmptyHeader>
							</Empty>
						)}
					</CardContent>
				</Card>
			</div>
		</div>
	);
}
