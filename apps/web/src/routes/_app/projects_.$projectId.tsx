import {
	createFileRoute,
	getRouteApi,
	notFound,
	useNavigate,
	useRouter,
} from "@tanstack/react-router";
import { BotIcon, ClipboardListIcon, PlusIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { LibraryFiles } from "#/components/LibraryFiles";
import { ProjectActivity } from "#/components/ProjectActivity";
import { ThreadsList } from "#/components/ThreadsList";
import { Badge } from "#/components/ui/badge";
import { Button } from "#/components/ui/button";
import { Field, FieldLabel } from "#/components/ui/field";
import { Input } from "#/components/ui/input";
import {
	Table,
	TableBody,
	TableCell,
	TableFooter,
	TableHead,
	TableHeader,
	TableRow,
} from "#/components/ui/table";
import { Textarea } from "#/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "#/components/ui/toggle-group";
import { api, ok } from "#/lib/api";
import { errorText } from "#/lib/save-errors";
import type { ProjectMember } from "#/lib/threads";
import { type UsagePreset, usageRange } from "#/lib/usage";
import { m } from "#/paraglide/messages";
import { getLocale } from "#/paraglide/runtime";

export const Route = createFileRoute("/_app/projects_/$projectId")({
	loader: async ({ params }) => {
		const project = await api().api.projects({ id: params.projectId }).get();
		// not a Member, or no such Project
		if (project.error) {
			if (project.error.status === 404) throw notFound();
			throw project.error;
		}
		if (!project.data) throw notFound();
		const threads = await ok(
			api()
				.api.projects({ id: params.projectId })
				.threads.get({ query: { limit: 100 } }),
		);
		const [members, issues, activity] = await Promise.all([
			ok(api().api.projects({ id: params.projectId }).members.get()),
			ok(
				api()
					.api.projects({ id: params.projectId })
					.issues.get({ query: { limit: 100 } }),
			),
			ok(
				api()
					.api.projects({ id: params.projectId })
					.activity.get({ query: { limit: 100 } }),
			),
		]);
		return {
			project: project.data,
			threads: threads.items,
			members,
			issues: issues.issues,
			activity: activity.events,
		};
	},
	component: ProjectView,
});

const app = getRouteApi("/_app");

type Tab = "threads" | "issues" | "activity" | "files" | "members" | "settings";

const tabs: { value: Tab; label: () => string }[] = [
	{ value: "threads", label: m.project_tab_threads },
	{ value: "issues", label: m.project_tab_issues },
	{ value: "activity", label: m.project_tab_activity },
	{ value: "files", label: m.project_tab_files },
	{ value: "members", label: m.project_tab_members },
	{ value: "settings", label: m.project_tab_settings },
];

const roleLabels = {
	owner: m.project_role_owner,
	editor: m.project_role_editor,
	viewer: m.project_role_viewer,
};

function ProjectView() {
	const { project, threads, members, issues, activity } = Route.useLoaderData();
	const { user } = app.useRouteContext();
	const navigate = useNavigate();
	const router = useRouter();
	const [tab, setTab] = useState<Tab>("threads");
	const [newThread, setNewThread] = useState(false);
	const [brief, setBrief] = useState(project.brief);
	const [savingBrief, setSavingBrief] = useState(false);
	const [briefStatus, setBriefStatus] = useState<"saved" | "failed">();
	const [deleteName, setDeleteName] = useState("");

	const canWrite = project.state === "active" && project.myRole !== "viewer";
	const owner = project.myRole === "owner";
	const myAgentIds = members
		.filter(
			(member) =>
				member.actorKind === "agent" && member.sponsorUserId === user.id,
		)
		.map((member) => member.actorId);
	const myThreadIds = activity
		.filter(
			(event) =>
				event.kind === "thread_created" &&
				event.actorKind === "user" &&
				event.actorId === user.id,
		)
		.map((event) => event.subjectId);

	async function saveBrief(event: React.FormEvent) {
		event.preventDefault();
		if (savingBrief) return;
		setSavingBrief(true);
		setBriefStatus(undefined);
		try {
			const { error } = await api()
				.api.projects({ id: project.id })
				.patch({ brief });
			setBriefStatus(error ? "failed" : "saved");
			if (!error) await router.invalidate();
		} finally {
			setSavingBrief(false);
		}
	}

	async function archive() {
		if (!window.confirm(m.project_archive_confirm({ name: project.name })))
			return;
		await ok(api().api.projects({ id: project.id }).archive.post());
		await router.invalidate();
	}

	async function unarchive() {
		await ok(api().api.projects({ id: project.id }).unarchive.post());
		await router.invalidate();
	}

	async function destroy() {
		if (deleteName !== project.name) return;
		await ok(api().api.projects({ id: project.id }).delete());
		await router.invalidate();
		await navigate({ to: "/projects" });
	}

	return (
		<div className="mx-auto flex min-h-0 w-full max-w-4xl flex-1 flex-col overflow-y-auto px-4 py-8">
			<div className="flex flex-wrap items-center gap-3 pb-2">
				<h1 className="text-2xl font-semibold">{project.name}</h1>
				<Badge variant="outline">{roleLabels[project.myRole]()}</Badge>
				{project.state !== "active" && (
					<Badge variant="outline">{project.state}</Badge>
				)}
				<div className="ml-auto flex items-center gap-2">
					{canWrite && (
						<Button
							onClick={() => {
								setTab("threads");
								setNewThread(true);
							}}
						>
							<PlusIcon data-icon="inline-start" />
							{m.thread_new()}
						</Button>
					)}
					{canWrite && (
						<Button variant="outline" onClick={() => setTab("issues")}>
							<ClipboardListIcon data-icon="inline-start" />
							{m.issue_new()}
						</Button>
					)}
				</div>
			</div>
			{project.description && (
				<p className="pb-3 text-sm text-muted-foreground">
					{project.description}
				</p>
			)}
			<div className="pb-6">
				<ToggleGroup
					variant="outline"
					spacing={0}
					value={[tab]}
					onValueChange={([value]) => value && setTab(value as Tab)}
				>
					{tabs.map((item) => (
						<ToggleGroupItem key={item.value} value={item.value}>
							{item.label()}
						</ToggleGroupItem>
					))}
				</ToggleGroup>
			</div>

			{tab === "threads" && (
				<ThreadsList
					projectId={project.id}
					threads={threads}
					members={members}
					issues={issues}
					currentUserId={user.id}
					myAgentIds={myAgentIds}
					myThreadIds={myThreadIds}
					canWrite={canWrite}
					newOpen={newThread}
					onNewOpen={setNewThread}
				/>
			)}

			{tab === "issues" && (
				<section className="rounded-xl border border-dashed px-6 py-12 text-center">
					<ClipboardListIcon className="mx-auto mb-3 size-8 text-muted-foreground" />
					<h2 className="font-medium">{m.project_tab_issues()}</h2>
					<p className="mx-auto max-w-md text-sm text-muted-foreground">
						{m.project_tab_issues_placeholder()}
					</p>
				</section>
			)}

			{tab === "activity" && (
				<ProjectActivity
					events={activity}
					members={members}
					threads={threads}
					issues={issues}
				/>
			)}

			{tab === "files" && (
				<section className="flex flex-col gap-3">
					<div>
						<h2 className="text-sm font-medium text-muted-foreground">
							{m.project_files()}
						</h2>
						<p className="text-sm text-muted-foreground">
							{m.project_files_hint()}
						</p>
					</div>
					<LibraryFiles projectId={project.id} canDelete={canWrite} />
				</section>
			)}

			{tab === "members" && <Members members={members} />}

			{tab === "settings" && (
				<section className="flex flex-col gap-6">
					<div className="rounded-lg border p-4">
						<h2 className="pb-2 text-sm font-medium">{m.project_brief()}</h2>
						{canWrite ? (
							<form onSubmit={saveBrief} className="flex flex-col gap-3">
								<Textarea
									id="project-brief"
									aria-label={m.project_brief()}
									value={brief}
									maxLength={20_000}
									rows={10}
									placeholder={m.project_brief_placeholder()}
									onChange={(event) => {
										setBrief(event.currentTarget.value);
										setBriefStatus(undefined);
									}}
								/>
								<div className="flex items-center gap-3">
									<Button
										type="submit"
										disabled={savingBrief || brief === project.brief}
									>
										{m.project_brief_save()}
									</Button>
									{briefStatus === "saved" && (
										<p className="text-sm text-muted-foreground">
											{m.project_brief_saved()}
										</p>
									)}
									{briefStatus === "failed" && (
										<p className="text-sm text-destructive">
											{m.project_brief_failed()}
										</p>
									)}
								</div>
							</form>
						) : (
							<p className="whitespace-pre-wrap text-sm">
								{project.brief || m.project_brief_empty()}
							</p>
						)}
						<p className="pt-2 text-xs text-muted-foreground">
							{m.project_brief_hint()}
						</p>
					</div>

					<ProjectUsage projectId={project.id} />

					{owner && project.state !== "deleting" && (
						<div className="flex flex-col gap-3">
							<h2 className="text-sm font-medium text-muted-foreground">
								{m.project_settings()}
							</h2>
							{project.state === "active" ? (
								<Button variant="outline" onClick={archive}>
									{m.project_archive()}
								</Button>
							) : (
								<>
									<Button variant="outline" onClick={unarchive}>
										{m.project_unarchive()}
									</Button>
									<div className="flex flex-col gap-3 rounded-lg border border-destructive/40 p-4">
										<p className="text-sm text-muted-foreground">
											{m.project_delete_hint()}
										</p>
										<Field>
											<FieldLabel htmlFor="delete-project-name">
												{m.project_delete_confirm_label()}
											</FieldLabel>
											<Input
												id="delete-project-name"
												value={deleteName}
												onChange={(event) =>
													setDeleteName(event.currentTarget.value)
												}
											/>
										</Field>
										<Button
											variant="destructive"
											disabled={deleteName !== project.name}
											onClick={destroy}
										>
											{m.project_delete()}
										</Button>
									</div>
								</>
							)}
						</div>
					)}
				</section>
			)}

			{project.state !== "active" ? (
				<p className="mt-auto pt-6 text-center text-sm text-muted-foreground">
					{m.project_archived_read_only()}
				</p>
			) : project.myRole === "viewer" ? (
				<p className="mt-auto pt-6 text-center text-sm text-muted-foreground">
					{m.project_viewer_read_only()}
				</p>
			) : null}
		</div>
	);
}

/** The Project's Members of both kinds, read-only until the Members work lands. */
function Members({ members }: { members: ProjectMember[] }) {
	const name = (member: ProjectMember) =>
		member.name ?? member.email ?? member.actorId;
	return (
		<section className="flex flex-col gap-3">
			<ul className="flex flex-col divide-y rounded-xl border">
				{members.map((member) => (
					<li
						key={`${member.actorKind}:${member.actorId}`}
						className="flex items-center gap-3 px-4 py-3"
					>
						<span className="flex size-8 shrink-0 items-center justify-center rounded-full border bg-muted text-sm font-medium uppercase">
							{member.actorKind === "agent" ? (
								<BotIcon className="size-4" />
							) : (
								name(member).charAt(0)
							)}
						</span>
						<div className="min-w-0 flex-1">
							<p className="truncate font-medium">{name(member)}</p>
							<p className="truncate text-xs text-muted-foreground">
								{member.description ?? member.email ?? member.actorId}
							</p>
							{member.actorKind === "agent" && member.sponsorUserId && (
								<p className="truncate text-xs text-muted-foreground">
									{member.sponsorUserId}
								</p>
							)}
						</div>
						{member.actorKind === "agent" && (
							<Badge variant="secondary">
								<BotIcon />
								{m.thread_agent_badge()}
							</Badge>
						)}
						<Badge variant="outline">{roleLabels[member.role]()}</Badge>
					</li>
				))}
			</ul>
			<p className="text-sm text-muted-foreground">
				{m.project_tab_members_placeholder()}
			</p>
		</section>
	);
}

const usagePresets: Record<UsagePreset | "custom", () => string> = {
	today: m.usage_today,
	"7d": m.usage_7d,
	"30d": m.usage_30d,
	month: m.usage_month,
	custom: m.usage_custom,
};

const fetchProjectUsage = (id: string, range: { from: string; to: string }) =>
	ok(
		api()
			.api.projects({ id })
			.usage.get({ query: { ...range, group: "user" } }),
	);
type ProjectUsageData = Awaited<ReturnType<typeof fetchProjectUsage>>;

/** The Project's Usage over a range, by the Member who ran each request, read-only. */
function ProjectUsage({ projectId }: { projectId: string }) {
	const [preset, setPreset] = useState<UsagePreset | "custom">("month");
	const [custom, setCustom] = useState({ from: "", to: "" });
	const [data, setData] = useState<ProjectUsageData>();
	const [error, setError] = useState("");

	// fetched in the browser, whose time zone draws the days
	useEffect(() => {
		if (preset === "custom" && !(custom.from && custom.to)) return;
		let current = true;
		fetchProjectUsage(
			projectId,
			usageRange(preset === "custom" ? custom : preset),
		).then(
			(result) => {
				if (!current) return;
				setData(result);
				setError("");
			},
			(e) => current && setError(errorText(e)),
		);
		return () => {
			current = false;
		};
	}, [projectId, preset, custom]);

	const locale = getLocale();
	const number = (n: number) => n.toLocaleString(locale);
	const usd = (n: number) =>
		n.toLocaleString(locale, {
			style: "currency",
			currency: "USD",
			maximumFractionDigits: 4,
		});

	return (
		<section className="flex flex-col gap-3">
			<div>
				<h2 className="text-sm font-medium text-muted-foreground">
					{m.project_usage()}
				</h2>
				<p className="text-sm text-muted-foreground">
					{m.project_usage_hint()}
				</p>
			</div>
			<div className="flex flex-wrap items-center gap-3">
				<ToggleGroup
					variant="outline"
					spacing={0}
					value={[preset]}
					onValueChange={([p]) => p && setPreset(p as typeof preset)}
				>
					{(Object.keys(usagePresets) as (keyof typeof usagePresets)[]).map(
						(p) => (
							<ToggleGroupItem key={p} value={p}>
								{usagePresets[p]()}
							</ToggleGroupItem>
						),
					)}
				</ToggleGroup>
				{preset === "custom" && (
					<div className="flex items-center gap-2">
						<Input
							type="date"
							aria-label={m.usage_from()}
							value={custom.from}
							onChange={(event) =>
								setCustom({ ...custom, from: event.currentTarget.value })
							}
						/>
						<span>–</span>
						<Input
							type="date"
							aria-label={m.usage_to()}
							value={custom.to}
							onChange={(event) =>
								setCustom({ ...custom, to: event.currentTarget.value })
							}
						/>
					</div>
				)}
			</div>
			{error && <p className="text-sm text-destructive">{error}</p>}
			<div className="overflow-x-auto rounded-xl border">
				<Table>
					<TableHeader>
						<TableRow>
							<TableHead>{m.usage_user()}</TableHead>
							<TableHead className="text-right">{m.usage_requests()}</TableHead>
							<TableHead className="text-right">{m.usage_input()}</TableHead>
							<TableHead className="text-right">{m.usage_output()}</TableHead>
							<TableHead className="text-right">
								{m.usage_cache_read()}
							</TableHead>
							<TableHead className="text-right">
								{m.usage_cache_write()}
							</TableHead>
							<TableHead className="text-right">{m.usage_cost()}</TableHead>
						</TableRow>
					</TableHeader>
					<TableBody>
						{data?.rows.length === 0 && (
							<TableRow>
								<TableCell
									colSpan={7}
									className="text-center text-muted-foreground"
								>
									{m.usage_none()}
								</TableCell>
							</TableRow>
						)}
						{data?.rows.map((row) => (
							<TableRow key={row.key ?? ""}>
								<TableCell className="font-medium">{row.name}</TableCell>
								<TableCell className="text-right">
									{number(row.requests)}
								</TableCell>
								<TableCell className="text-right">
									{number(row.inputTokens)}
								</TableCell>
								<TableCell className="text-right">
									{number(row.outputTokens)}
								</TableCell>
								<TableCell className="text-right">
									{number(row.cacheReadTokens)}
								</TableCell>
								<TableCell className="text-right">
									{number(row.cacheWriteTokens)}
								</TableCell>
								<TableCell className="text-right">{usd(row.cost)}</TableCell>
							</TableRow>
						))}
					</TableBody>
					{data && data.rows.length > 0 && (
						<TableFooter>
							<TableRow>
								<TableCell className="font-medium">
									{m.project_usage_total()}
								</TableCell>
								<TableCell className="text-right">
									{number(data.totals.requests)}
								</TableCell>
								<TableCell className="text-right">
									{number(data.totals.inputTokens)}
								</TableCell>
								<TableCell className="text-right">
									{number(data.totals.outputTokens)}
								</TableCell>
								<TableCell className="text-right">
									{number(data.totals.cacheReadTokens)}
								</TableCell>
								<TableCell className="text-right">
									{number(data.totals.cacheWriteTokens)}
								</TableCell>
								<TableCell className="text-right">
									{usd(data.totals.cost)}
								</TableCell>
							</TableRow>
						</TableFooter>
					)}
				</Table>
			</div>
		</section>
	);
}
