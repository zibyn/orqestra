import { Link } from "@tanstack/react-router";
import { BotIcon, FileTextIcon } from "lucide-react";
import { Fragment } from "react";
import { AgentStatusBadge } from "#/components/AgentStatusBadge";
import { MarkdownPreview } from "#/components/MarkdownEditor";
import { Avatar, AvatarFallback } from "#/components/ui/avatar";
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
import {
	Item,
	ItemContent,
	ItemGroup,
	ItemSeparator,
} from "#/components/ui/item";
import {
	activityKindLabel,
	activitySubjectTitle,
} from "#/components/WorkspaceActivity";
import { useTimeZone } from "#/hooks/use-time-zone";
import type { AgentRunStatus } from "#/lib/agents";
import { memberLabel, statusTypeLabels } from "#/lib/issues";
import { roleLabels } from "#/lib/labels";
import {
	type ActivityEvent,
	type IssueSummary,
	memberName,
	threadTime,
	type WorkspaceMember,
} from "#/lib/threads";
import { m } from "#/paraglide/messages";
import { getLocale } from "#/paraglide/runtime";

export type WorkspaceIssueStats = {
	total: number;
	todo: number;
	active: number;
	done: number;
	canceled: number;
};

/**
 * The Workspace's Overview: the Brief summary, exact Issue counts, Members and Agents, and recent Activity.
 */
export function WorkspaceOverview({
	workspace,
	issueStats,
	members,
	activity,
	issues,
	agentStatuses,
}: {
	workspace: { id: string; brief: string };
	issueStats: WorkspaceIssueStats;
	members: WorkspaceMember[];
	activity: ActivityEvent[];
	issues: IssueSummary[];
	agentStatuses: Record<string, AgentRunStatus>;
}) {
	const locale = getLocale();
	const timeZone = useTimeZone();
	const recentActivity = activity.slice(0, 5);
	const userMembers = members.filter((member) => member.actorKind === "user");
	const sponsorName = (id: string) => {
		const member = userMembers.find((row) => row.actorId === id);
		return member ? memberLabel(member) : id;
	};
	const agentStatusOf = (member: WorkspaceMember) =>
		agentStatuses[member.actorId] ?? "idle";

	return (
		<div className="flex flex-col gap-6">
			<div className="flex flex-wrap items-center gap-2">
				<Button
					variant="outline"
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
					{m.workspace_overview_open_brief()}
				</Button>
			</div>

			<div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
				<div className="flex min-w-0 flex-col gap-6">
					<section className="flex flex-col gap-2">
						<div className="flex items-center justify-between gap-2">
							<h2 className="text-base font-medium">
								{m.workspace_overview_activity()}
							</h2>
							<Link
								to="/workspaces/$workspaceId"
								params={{ workspaceId: workspace.id }}
								search={{ tab: "activity" }}
								className="text-xs text-muted-foreground hover:text-foreground"
							>
								{m.workspace_overview_view_all_activity()}
							</Link>
						</div>
						{recentActivity.length ? (
							<ItemGroup className="gap-0 rounded-xl border">
								{recentActivity.map((event, index) => (
									<Fragment key={event.id}>
										{index > 0 && <ItemSeparator className="my-0" />}
										<Item size="sm" className="flex-wrap">
											<span className="font-medium">
												{event.actorKind === "system"
													? m.activity_system()
													: memberName(members, event.actorKind, event.actorId)}
											</span>
											{activityKindLabel(event.kind)}
											<Badge variant="outline">
												{activitySubjectTitle(event, members, issues)}
											</Badge>
											<span className="ml-auto text-xs text-muted-foreground">
												{threadTime(event.createdAt, locale, timeZone)}
											</span>
										</Item>
									</Fragment>
								))}
							</ItemGroup>
						) : (
							<Empty className="border">
								<EmptyHeader>
									<EmptyTitle>{m.activity_empty()}</EmptyTitle>
								</EmptyHeader>
							</Empty>
						)}
					</section>
				</div>

				<aside className="flex min-w-0 flex-col gap-4">
					<Card size="sm">
						<CardHeader>
							<CardTitle>{m.workspace_brief()}</CardTitle>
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
						<CardContent>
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
						</CardContent>
					</Card>

					<Card size="sm">
						<CardHeader>
							<CardTitle>{m.workspace_overview_progress()}</CardTitle>
						</CardHeader>
						<CardContent>
							<dl className="grid grid-cols-2 gap-2">
								{(
									[
										["todo", issueStats.todo],
										["active", issueStats.active],
										["done", issueStats.done],
										["canceled", issueStats.canceled],
									] as const
								).map(([type, count]) => (
									<div key={type} className="rounded-lg border px-3 py-2">
										<dt className="text-xs text-muted-foreground">
											{statusTypeLabels[type]()}
										</dt>
										<dd className="text-lg font-semibold tabular-nums">
											{count}
										</dd>
									</div>
								))}
							</dl>
							<p className="text-xs text-muted-foreground">
								{m.workspace_overview_total_issues({ count: issueStats.total })}
							</p>
						</CardContent>
					</Card>

					<Card size="sm">
						<CardHeader>
							<CardTitle>{m.workspace_overview_members()}</CardTitle>
						</CardHeader>
						<CardContent>
							<ItemGroup className="gap-2.5">
								{members.map((member) => (
									<Item
										key={`${member.actorKind}:${member.actorId}`}
										size="xs"
										className="items-start p-0"
									>
										{member.actorKind === "agent" ? (
											<span className="flex size-7 shrink-0 items-center justify-center rounded-full border bg-muted">
												<BotIcon className="size-3.5" />
											</span>
										) : (
											<Avatar className="size-7">
												<AvatarFallback className="text-[11px] font-medium uppercase">
													{memberLabel(member).charAt(0)}
												</AvatarFallback>
											</Avatar>
										)}
										<ItemContent className="min-w-0 flex-1">
											<div className="flex flex-wrap items-center gap-1">
												<span className="truncate text-sm font-medium">
													{memberLabel(member)}
												</span>
												<Badge variant="outline">
													{roleLabels[member.role]()}
												</Badge>
												{member.actorKind === "agent" && (
													<>
														<Badge variant="secondary">
															<BotIcon />
															{m.member_agent_badge()}
														</Badge>
														<AgentStatusBadge
															status={agentStatusOf(member)}
															title={m.issue_agent_status_title()}
														/>
													</>
												)}
											</div>
											{member.actorKind === "agent" && member.sponsorUserId && (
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
						</CardContent>
					</Card>
				</aside>
			</div>
		</div>
	);
}
