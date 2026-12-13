import { Link, useNavigate } from "@tanstack/react-router";
import {
	BotIcon,
	EyeIcon,
	EyeOffIcon,
	LinkIcon,
	PlusIcon,
	SearchIcon,
	UsersIcon,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Badge } from "#/components/ui/badge";
import { Button } from "#/components/ui/button";
import { Field, FieldLabel } from "#/components/ui/field";
import { Input } from "#/components/ui/input";
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/components/ui/select";
import { ToggleGroup, ToggleGroupItem } from "#/components/ui/toggle-group";
import { api, ok } from "#/lib/api";
import { errorText } from "#/lib/save-errors";
import {
	type IssueSummary,
	memberName,
	type ProjectMember,
	type ThreadItem,
	threadTime,
} from "#/lib/threads";
import { m } from "#/paraglide/messages";
import { getLocale } from "#/paraglide/runtime";

type Filter = "all" | "mine" | "agents" | "unread" | "issues";

const filters: { value: Filter; label: () => string }[] = [
	{ value: "all", label: m.thread_filter_all },
	{ value: "mine", label: m.thread_filter_mine },
	{ value: "agents", label: m.thread_filter_my_agents },
	{ value: "unread", label: m.thread_filter_unread },
	{ value: "issues", label: m.thread_filter_issues },
];

/** A Thread's Participants as small avatars; a project Thread has none and reads by every Member. */
function Participants({
	thread,
	members,
}: {
	thread: ThreadItem;
	members: ProjectMember[];
}) {
	const shown = thread.participants.slice(0, 3);
	return (
		<span className="flex items-center gap-1 text-xs text-muted-foreground">
			{shown.length ? (
				shown.map((participant) => (
					<span
						key={`${participant.actorKind}:${participant.actorId}`}
						className="flex size-5 items-center justify-center rounded-full border bg-muted text-[10px] font-medium uppercase"
						title={memberName(
							members,
							participant.actorKind,
							participant.actorId,
						)}
					>
						{participant.actorKind === "agent"
							? "A"
							: memberName(
									members,
									participant.actorKind,
									participant.actorId,
								).charAt(0)}
					</span>
				))
			) : (
				<>
					<UsersIcon className="size-3.5" />
					{m.thread_all_members()}
				</>
			)}
		</span>
	);
}

/** One row of the Threads list: its title, Actors, visibility, Issue, unread count and last activity. */
export function ThreadCard({
	projectId,
	thread,
	members,
}: {
	projectId: string;
	thread: ThreadItem;
	members: ProjectMember[];
}) {
	const locale = getLocale();
	const activity = threadTime(thread.lastMessageAt ?? thread.updatedAt, locale);
	return (
		<Link
			to="/projects/$projectId/threads/$threadId"
			params={{ projectId, threadId: thread.id }}
			className="flex flex-col gap-2 px-4 py-3 hover:bg-accent"
		>
			<div className="flex items-start gap-2">
				<span className="min-w-0 flex-1 truncate font-medium">
					{thread.title ?? m.thread_untitled()}
				</span>
				{thread.unreadCount > 0 && (
					<Badge variant="default">{thread.unreadCount}</Badge>
				)}
			</div>
			<div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
				<Badge variant="outline">
					{thread.visibility === "private" ? <EyeOffIcon /> : <EyeIcon />}
					{thread.visibility === "private"
						? m.visibility_private()
						: m.visibility_project()}
				</Badge>
				{thread.agent && (
					<Badge variant="secondary">
						<BotIcon />
						{thread.agent.name}
					</Badge>
				)}
				{thread.issue && (
					<Badge variant="outline">
						<LinkIcon />
						{thread.issue.title}
					</Badge>
				)}
				<Participants thread={thread} members={members} />
				<span className="ml-auto">{activity}</span>
			</div>
		</Link>
	);
}

/**
 * A Project's Threads with their filters and search, and the composer that creates one: title, visibility, an
 * optional Agent, optional Participants for a private Thread and an optional Issue.
 */
export function ThreadsList({
	projectId,
	threads,
	members,
	issues,
	currentUserId,
	myAgentIds,
	canWrite,
	newOpen,
	onNewOpen,
}: {
	projectId: string;
	threads: ThreadItem[];
	members: ProjectMember[];
	issues: IssueSummary[];
	currentUserId: string;
	myAgentIds: string[];
	canWrite: boolean;
	newOpen: boolean;
	onNewOpen: (open: boolean) => void;
}) {
	const navigate = useNavigate();
	const [filter, setFilter] = useState<Filter>("all");
	// the Threads the server counts as the caller's, loaded when that filter is first picked
	const [myThreadIds, setMyThreadIds] = useState<string[] | null>(null);
	const [search, setSearch] = useState("");
	const [title, setTitle] = useState("");
	const [visibility, setVisibility] = useState<"project" | "private">(
		"project",
	);
	const [agentId, setAgentId] = useState("none");
	const [issueId, setIssueId] = useState("none");
	const [participantIds, setParticipantIds] = useState<string[]>([]);
	const [creating, setCreating] = useState(false);
	const [createError, setCreateError] = useState("");

	const agentMembers = members.filter((member) => member.actorKind === "agent");
	const userMembers = members.filter(
		(member) => member.actorKind === "user" && member.actorId !== currentUserId,
	);

	// "My threads" is the server's `involving` set: created, written in, or a private Thread's participant
	useEffect(() => {
		if (filter !== "mine") return;
		let live = true;
		ok(
			api()
				.api.projects({ id: projectId })
				.threads.get({ query: { involving: true, limit: 100 } }),
		).then(
			(page) => live && setMyThreadIds(page.items.map((thread) => thread.id)),
			() => live && setMyThreadIds([]),
		);
		return () => {
			live = false;
		};
	}, [filter, projectId]);

	const visible = useMemo(() => {
		const q = search.trim().toLowerCase();
		return threads.filter((thread) => {
			if (q && !(thread.title ?? "").toLowerCase().includes(q)) return false;
			if (filter === "mine") return (myThreadIds ?? []).includes(thread.id);
			if (filter === "agents")
				return !!thread.agentId && myAgentIds.includes(thread.agentId);
			if (filter === "unread") return thread.unreadCount > 0;
			if (filter === "issues") return !!thread.issueId;
			return true;
		});
	}, [threads, search, filter, myAgentIds, myThreadIds]);

	async function create(event: React.FormEvent) {
		event.preventDefault();
		if (creating) return;
		setCreating(true);
		setCreateError("");
		try {
			const created = await ok(
				api()
					.api.projects({ id: projectId })
					.threads.post({
						title: title.trim() || undefined,
						visibility,
						agentId: agentId === "none" ? undefined : agentId,
						issueId: issueId === "none" ? undefined : issueId,
						participantIds:
							visibility === "private" && participantIds.length
								? participantIds
								: undefined,
					}),
			);
			await navigate({
				to: "/projects/$projectId/threads/$threadId",
				params: { projectId, threadId: created.id },
			});
		} catch (error) {
			setCreateError(errorText(error));
		} finally {
			setCreating(false);
		}
	}

	return (
		<section className="flex flex-col gap-4">
			<div className="flex flex-wrap items-center gap-2">
				<ToggleGroup
					variant="outline"
					size="sm"
					spacing={0}
					value={[filter]}
					onValueChange={([value]) => value && setFilter(value as Filter)}
				>
					{filters.map((item) => (
						<ToggleGroupItem key={item.value} value={item.value}>
							{item.label()}
						</ToggleGroupItem>
					))}
				</ToggleGroup>
				<div className="ml-auto flex min-w-48 items-center gap-2 rounded-md border px-2">
					<SearchIcon className="size-4 text-muted-foreground" />
					<Input
						type="search"
						className="border-0 px-0 shadow-none focus-visible:ring-0"
						aria-label={m.thread_search()}
						placeholder={m.thread_search()}
						value={search}
						onChange={(event) => setSearch(event.currentTarget.value)}
					/>
				</div>
				{canWrite && (
					<Button onClick={() => onNewOpen(!newOpen)}>
						<PlusIcon data-icon="inline-start" />
						{m.thread_new()}
					</Button>
				)}
			</div>

			{canWrite && newOpen && (
				<form
					onSubmit={create}
					className="flex flex-col gap-3 rounded-xl border p-4"
				>
					<h2 className="font-medium">{m.thread_new()}</h2>
					<Field>
						<FieldLabel htmlFor="thread-title">{m.thread_title()}</FieldLabel>
						<Input
							id="thread-title"
							value={title}
							maxLength={200}
							placeholder={m.thread_title_placeholder()}
							onChange={(event) => setTitle(event.currentTarget.value)}
						/>
					</Field>
					<div className="flex flex-wrap items-end gap-3">
						<Field>
							<FieldLabel>{m.thread_visibility()}</FieldLabel>
							<ToggleGroup
								variant="outline"
								spacing={0}
								value={[visibility]}
								onValueChange={([value]) =>
									value && setVisibility(value as "project" | "private")
								}
							>
								<ToggleGroupItem value="project">
									{m.visibility_project()}
								</ToggleGroupItem>
								<ToggleGroupItem value="private">
									{m.visibility_private()}
								</ToggleGroupItem>
							</ToggleGroup>
						</Field>
						<Field className="min-w-44">
							<FieldLabel>{m.thread_agent()}</FieldLabel>
							<Select
								items={[
									{ value: "none", label: m.thread_agent_none() },
									...agentMembers.map((member) => ({
										value: member.actorId,
										label: member.name ?? member.actorId,
									})),
								]}
								value={agentId}
								onValueChange={(value) => setAgentId(value ?? "none")}
							>
								<SelectTrigger aria-label={m.thread_agent()}>
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									<SelectGroup>
										<SelectItem value="none">
											{m.thread_agent_none()}
										</SelectItem>
										{agentMembers.map((member) => (
											<SelectItem key={member.actorId} value={member.actorId}>
												{member.name ?? member.actorId}
											</SelectItem>
										))}
									</SelectGroup>
								</SelectContent>
							</Select>
						</Field>
						<Field className="min-w-44">
							<FieldLabel>{m.thread_issue()}</FieldLabel>
							<Select
								items={[
									{ value: "none", label: m.thread_issue_none() },
									...issues.map((issue) => ({
										value: issue.id,
										label: issue.title,
									})),
								]}
								value={issueId}
								onValueChange={(value) => setIssueId(value ?? "none")}
							>
								<SelectTrigger aria-label={m.thread_issue()}>
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									<SelectGroup>
										<SelectItem value="none">
											{m.thread_issue_none()}
										</SelectItem>
										{issues.map((issue) => (
											<SelectItem key={issue.id} value={issue.id}>
												{issue.title}
											</SelectItem>
										))}
									</SelectGroup>
								</SelectContent>
							</Select>
						</Field>
					</div>
					{visibility === "private" && (
						<Field>
							<FieldLabel>{m.thread_participants()}</FieldLabel>
							<div className="flex flex-wrap gap-2">
								{userMembers.length === 0 && (
									<p className="text-sm text-muted-foreground">
										{m.thread_participants_none()}
									</p>
								)}
								{userMembers.map((member) => {
									const picked = participantIds.includes(member.actorId);
									return (
										<Button
											key={member.actorId}
											type="button"
											size="sm"
											variant={picked ? "default" : "outline"}
											onClick={() =>
												setParticipantIds(
													picked
														? participantIds.filter(
																(id) => id !== member.actorId,
															)
														: [...participantIds, member.actorId],
												)
											}
										>
											{member.name ?? member.email ?? member.actorId}
										</Button>
									);
								})}
							</div>
						</Field>
					)}
					<div className="flex items-center gap-3">
						<Button type="submit" disabled={creating}>
							{m.thread_create()}
						</Button>
						<Button
							type="button"
							variant="ghost"
							onClick={() => onNewOpen(false)}
						>
							{m.cancel()}
						</Button>
						{createError && (
							<p className="text-sm text-destructive">{createError}</p>
						)}
					</div>
				</form>
			)}

			{visible.length ? (
				<ul className="flex flex-col divide-y rounded-xl border">
					{visible.map((thread) => (
						<li key={thread.id}>
							<ThreadCard
								projectId={projectId}
								thread={thread}
								members={members}
							/>
						</li>
					))}
				</ul>
			) : (
				<div className="rounded-xl border border-dashed px-4 py-10 text-center">
					<p className="font-medium">
						{threads.length ? m.thread_no_match() : m.thread_empty()}
					</p>
					<p className="text-sm text-muted-foreground">
						{threads.length ? "" : m.thread_empty_hint()}
					</p>
				</div>
			)}
		</section>
	);
}
