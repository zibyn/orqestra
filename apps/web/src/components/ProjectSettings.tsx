import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import { ChevronLeftIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { FieldsSettings } from "#/components/FieldsSettings";
import { IssueTypesSettings } from "#/components/IssueTypesSettings";
import { ProjectMembers } from "#/components/ProjectMembers";
import { ProjectStatuses } from "#/components/ProjectStatuses";
import { Button } from "#/components/ui/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "#/components/ui/card";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "#/components/ui/dialog";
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
import type {
	FieldDefinition,
	IssueType,
	ProjectMember,
	ProjectStatus,
	TypeFields,
} from "#/lib/issues";
import { errorText } from "#/lib/save-errors";
import { type UsagePreset, usageRange } from "#/lib/usage";
import { cn } from "#/lib/utils";
import { m } from "#/paraglide/messages";
import { getLocale } from "#/paraglide/runtime";

export const settingsSections = [
	"general",
	"members",
	"statuses",
	"types",
	"fields",
	"usage",
	"danger",
] as const;

export type SettingsSection = (typeof settingsSections)[number];

type SettingsProject = {
	id: string;
	name: string;
	description: string | null;
	brief: string;
	myRole: ProjectMember["role"];
	state: "active" | "archived" | "deleting";
};

const sectionLabels: Record<SettingsSection, () => string> = {
	general: m.project_settings_general,
	members: m.project_settings_members,
	statuses: m.project_settings_statuses,
	types: m.project_settings_types,
	fields: m.project_settings_fields,
	usage: m.project_settings_usage,
	danger: m.project_settings_danger,
};

const navGroups: {
	id: string;
	label: () => string;
	sections: SettingsSection[];
}[] = [
	{
		id: "project",
		label: m.settings_group_project,
		sections: ["general", "members", "statuses", "types", "fields", "usage"],
	},
	{
		id: "danger",
		label: m.settings_group_danger,
		sections: ["danger"],
	},
];

/**
 * A Project's administration in settings: a grouped left nav beside one section pane. Sections are
 * driven by `?tab=settings&section=<section>`; General, Members, Statuses, Issue Types, Usage, and
 * the Owner-only Archive and delete page.
 */
export function ProjectSettings({
	project,
	section,
	canWrite,
	agents,
	currentUserId,
	members,
	statuses,
	types,
	fields,
	typeFields,
}: {
	project: SettingsProject;
	section?: SettingsSection;
	canWrite: boolean;
	agents: { id: string; name: string; pickable: boolean }[];
	currentUserId: string;
	members: ProjectMember[];
	statuses: ProjectStatus[];
	types: IssueType[];
	fields: FieldDefinition[];
	typeFields: TypeFields;
}) {
	const navigate = useNavigate();
	const owner = project.myRole === "owner";
	const archived = project.state !== "active";
	const dangerAvailable = owner && project.state !== "deleting";
	const activeSection: SettingsSection =
		section && (section !== "danger" || dangerAvailable) ? section : "general";

	// a non-Owner deep link to the Owner-only page lands on General
	useEffect(() => {
		if (section !== "danger" || dangerAvailable) return;
		void navigate({
			to: "/projects/$projectId",
			params: { projectId: project.id },
			search: (prev) => ({ ...prev, tab: "settings", section: "general" }),
			replace: true,
		});
	}, [section, dangerAvailable, navigate, project.id]);
	const visibleGroups = navGroups
		.map((group) => ({
			...group,
			sections: group.sections.filter(
				(value) => value !== "danger" || dangerAvailable,
			),
		}))
		.filter((group) => group.sections.length > 0);
	const visibleSections = visibleGroups.flatMap((group) => group.sections);

	function selectSection(next: SettingsSection) {
		void navigate({
			to: "/projects/$projectId",
			params: { projectId: project.id },
			search: (prev) => ({ ...prev, tab: "settings", section: next }),
		});
	}

	return (
		<div className="mx-auto flex w-full max-w-5xl flex-col gap-6">
			<div className="flex flex-wrap items-center justify-between gap-3">
				<Button
					variant="ghost"
					size="sm"
					render={
						<Link
							to="/projects/$projectId"
							params={{ projectId: project.id }}
							search={{ tab: "issues" }}
						/>
					}
				>
					<ChevronLeftIcon data-icon="inline-start" />
					{m.project_back()}
				</Button>
				<h2 className="text-xl font-semibold">{m.project_settings()}</h2>
			</div>

			<div className="flex flex-col gap-4 md:grid md:grid-cols-[13rem_minmax(0,1fr)] md:gap-8">
				<nav
					aria-label={m.settings_nav()}
					className="hidden flex-col gap-5 md:flex"
				>
					{visibleGroups.map((group) => (
						<div key={group.id} className="flex flex-col gap-1">
							<h3 className="px-2 pb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">
								{group.label()}
							</h3>
							{group.sections.map((value) => {
								const active = activeSection === value;
								return (
									<Link
										key={value}
										to="/projects/$projectId"
										params={{ projectId: project.id }}
										search={(prev) => ({
											...prev,
											tab: "settings",
											section: value,
										})}
										aria-current={active ? "page" : undefined}
										className={cn(
											"rounded-md px-2 py-1.5 text-sm transition-colors",
											active
												? "bg-muted font-medium text-foreground"
												: "text-muted-foreground hover:bg-accent hover:text-foreground",
										)}
									>
										{sectionLabels[value]()}
									</Link>
								);
							})}
						</div>
					))}
				</nav>

				<div className="md:hidden">
					<Select
						items={visibleSections.map((value) => ({
							value,
							label: sectionLabels[value](),
						}))}
						value={activeSection}
						onValueChange={(value) => {
							if (value) selectSection(value as SettingsSection);
						}}
					>
						<SelectTrigger className="w-full" aria-label={m.settings_nav()}>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectGroup>
								{visibleSections.map((value) => (
									<SelectItem key={value} value={value}>
										{sectionLabels[value]()}
									</SelectItem>
								))}
							</SelectGroup>
						</SelectContent>
					</Select>
				</div>

				<main className="min-w-0">
					{activeSection === "general" && (
						<ProjectGeneral project={project} canWrite={canWrite} />
					)}

					{activeSection === "members" && (
						<Card>
							<CardContent>
								<ProjectMembers
									projectId={project.id}
									members={members}
									agents={agents}
									currentUserId={currentUserId}
									isOwner={owner}
									canWrite={canWrite}
									readOnlyNotice={
										archived
											? m.project_archived_read_only()
											: project.myRole !== "owner"
												? m.member_read_only()
												: undefined
									}
								/>
							</CardContent>
						</Card>
					)}

					{activeSection === "statuses" && (
						<Card>
							<CardContent>
								<ProjectStatuses
									projectId={project.id}
									statuses={statuses}
									canWrite={canWrite}
									readOnlyNotice={
										archived
											? m.project_archived_read_only()
											: project.myRole === "viewer"
												? m.status_read_only()
												: undefined
									}
								/>
							</CardContent>
						</Card>
					)}

					{activeSection === "types" && (
						<Card>
							<CardContent>
								<IssueTypesSettings
									projectId={project.id}
									types={types}
									fields={fields}
									typeFields={typeFields}
									canWrite={canWrite}
									readOnlyNotice={
										archived
											? m.project_archived_read_only()
											: project.myRole === "viewer"
												? m.issue_type_read_only()
												: undefined
									}
								/>
							</CardContent>
						</Card>
					)}

					{activeSection === "fields" && (
						<Card>
							<CardContent>
								<FieldsSettings
									projectId={project.id}
									fields={fields}
									canWrite={canWrite}
									readOnlyNotice={
										archived
											? m.project_archived_read_only()
											: project.myRole === "viewer"
												? m.field_read_only()
												: undefined
									}
								/>
							</CardContent>
						</Card>
					)}

					{activeSection === "usage" && <ProjectUsage projectId={project.id} />}

					{activeSection === "danger" && dangerAvailable && (
						<ProjectDanger project={project} />
					)}
				</main>
			</div>
		</div>
	);
}

type GeneralDraft = { name: string; description: string };

const generalDraft = (project: SettingsProject): GeneralDraft => ({
	name: project.name,
	description: project.description ?? "",
});

/** The Project's name and description, display-first inline fields that autosave. */
function ProjectGeneral({
	project,
	canWrite,
}: {
	project: SettingsProject;
	canWrite: boolean;
}) {
	const router = useRouter();
	const [name, setName] = useState(project.name);
	const [description, setDescription] = useState(project.description ?? "");
	const [status, setStatus] = useState<"saving" | "saved" | "failed">();
	const draftRef = useRef<GeneralDraft>(generalDraft(project));
	const savedRef = useRef<GeneralDraft>(generalDraft(project));
	const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const savingRef = useRef(false);

	function clearTimer() {
		if (timerRef.current) {
			clearTimeout(timerRef.current);
			timerRef.current = null;
		}
	}

	function scheduleSave() {
		clearTimer();
		timerRef.current = setTimeout(() => {
			timerRef.current = null;
			void save();
		}, 800);
	}

	// adopt server changes while there is no unsaved draft
	useEffect(() => {
		const next = { name: project.name, description: project.description ?? "" };
		if (
			draftRef.current.name === savedRef.current.name &&
			draftRef.current.description === savedRef.current.description
		) {
			savedRef.current = next;
			draftRef.current = next;
			setName(next.name);
			setDescription(next.description);
		}
	}, [project.name, project.description]);

	useEffect(
		() => () => {
			if (timerRef.current) clearTimeout(timerRef.current);
		},
		[],
	);

	async function save() {
		if (!canWrite || savingRef.current) return;
		const draft = draftRef.current;
		const patch = { name: draft.name.trim(), description: draft.description };
		if (
			patch.name === savedRef.current.name &&
			patch.description === savedRef.current.description
		)
			return;
		clearTimer();
		savingRef.current = true;
		setStatus("saving");
		let saved = false;
		try {
			const { error } = await api()
				.api.projects({ id: project.id })
				.patch(patch);
			if (error) {
				setStatus("failed");
			} else {
				savedRef.current = patch;
				saved = true;
				if (
					draftRef.current.name.trim() === patch.name &&
					draftRef.current.description === patch.description
				) {
					draftRef.current = patch;
					setName(patch.name);
					setDescription(patch.description);
				}
				setStatus("saved");
				await router.invalidate();
			}
		} catch {
			setStatus("failed");
		} finally {
			savingRef.current = false;
			if (
				saved &&
				(draftRef.current.name.trim() !== savedRef.current.name ||
					draftRef.current.description !== savedRef.current.description)
			)
				scheduleSave();
		}
	}

	function edit(next: GeneralDraft) {
		draftRef.current = next;
		setName(next.name);
		setDescription(next.description);
		setStatus((current) => (current === "saving" ? current : undefined));
		scheduleSave();
	}

	function blur() {
		clearTimer();
		void save();
	}

	function retry() {
		clearTimer();
		void save();
	}

	return (
		<Card>
			<CardHeader>
				<CardTitle>{m.project_settings_general()}</CardTitle>
				<CardDescription>{m.settings_hint()}</CardDescription>
			</CardHeader>
			<CardContent>
				{canWrite ? (
					<div className="flex flex-col gap-5">
						<Field>
							<FieldLabel htmlFor="settings-project-name">
								{m.settings_name()}
							</FieldLabel>
							<Input
								id="settings-project-name"
								value={name}
								maxLength={100}
								className="h-auto border-transparent px-2 py-1.5 text-base font-medium shadow-none hover:border-input focus-visible:border-ring"
								onChange={(event) =>
									edit({ ...draftRef.current, name: event.currentTarget.value })
								}
								onBlur={blur}
							/>
						</Field>
						<Field>
							<FieldLabel htmlFor="settings-project-description">
								{m.settings_description()}
							</FieldLabel>
							<Textarea
								id="settings-project-description"
								value={description}
								maxLength={500}
								rows={3}
								className="border-transparent px-2 py-1.5 shadow-none hover:border-input focus-visible:border-ring"
								onChange={(event) =>
									edit({
										...draftRef.current,
										description: event.currentTarget.value,
									})
								}
								onBlur={blur}
							/>
						</Field>
						<div
							role="status"
							aria-live="polite"
							className="flex min-h-7 items-center gap-2 text-sm"
						>
							{status === "saving" && (
								<span className="text-muted-foreground">
									{m.settings_saving()}
								</span>
							)}
							{status === "saved" && (
								<span className="text-muted-foreground">
									{m.settings_saved()}
								</span>
							)}
							{status === "failed" && (
								<>
									<span className="text-destructive">
										{m.settings_failed()}
									</span>
									<Button
										type="button"
										variant="outline"
										size="sm"
										onClick={retry}
									>
										{m.settings_retry()}
									</Button>
								</>
							)}
						</div>
					</div>
				) : (
					<div className="flex flex-col gap-4">
						<div className="flex flex-col gap-1">
							<p className="text-sm font-medium text-muted-foreground">
								{m.settings_name()}
							</p>
							<p className="font-medium">{project.name}</p>
						</div>
						<div className="flex flex-col gap-1">
							<p className="text-sm font-medium text-muted-foreground">
								{m.settings_description()}
							</p>
							{project.description ? (
								<p className="whitespace-pre-wrap text-sm text-muted-foreground">
									{project.description}
								</p>
							) : (
								<p className="text-sm text-muted-foreground">—</p>
							)}
						</div>
					</div>
				)}
			</CardContent>
		</Card>
	);
}

/** Archive, unarchive and permanently delete the Project; Owner only, confirmed in dialogs. */
function ProjectDanger({ project }: { project: SettingsProject }) {
	const router = useRouter();
	const navigate = useNavigate();
	const [dialog, setDialog] = useState<"archive" | "unarchive" | "delete">();
	const [deleteName, setDeleteName] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");

	function close() {
		if (busy) return;
		setDialog(undefined);
		setDeleteName("");
		setError("");
	}

	async function archive() {
		if (busy) return;
		setBusy(true);
		setError("");
		try {
			await ok(api().api.projects({ id: project.id }).archive.post());
			setDialog(undefined);
			await router.invalidate();
		} catch (e) {
			setError(errorText(e));
		} finally {
			setBusy(false);
		}
	}

	async function unarchive() {
		if (busy) return;
		setBusy(true);
		setError("");
		try {
			await ok(api().api.projects({ id: project.id }).unarchive.post());
			setDialog(undefined);
			await router.invalidate();
		} catch (e) {
			setError(errorText(e));
		} finally {
			setBusy(false);
		}
	}

	async function destroy() {
		if (busy || deleteName !== project.name) return;
		setBusy(true);
		setError("");
		try {
			await ok(api().api.projects({ id: project.id }).delete());
			setDialog(undefined);
			await router.invalidate();
			await navigate({ to: "/projects" });
		} catch (e) {
			setError(errorText(e));
		} finally {
			setBusy(false);
		}
	}

	return (
		<Card className="ring-destructive/40">
			<CardHeader>
				<CardTitle className="text-muted-foreground">
					{m.project_settings_danger()}
				</CardTitle>
			</CardHeader>
			<CardContent className="flex flex-col gap-4">
				{project.state === "active" ? (
					<Button
						variant="outline"
						onClick={() => {
							setError("");
							setDialog("archive");
						}}
					>
						{m.project_archive()}
					</Button>
				) : (
					<>
						<Button
							variant="outline"
							onClick={() => {
								setError("");
								setDialog("unarchive");
							}}
						>
							{m.project_unarchive()}
						</Button>
						<div className="flex flex-col items-start gap-3 rounded-lg border border-destructive/30 p-4">
							<p className="text-sm text-muted-foreground">
								{m.project_delete_hint()}
							</p>
							<Button
								variant="destructive"
								onClick={() => {
									setError("");
									setDeleteName("");
									setDialog("delete");
								}}
							>
								{m.project_delete()}
							</Button>
						</div>
					</>
				)}
				{error && dialog === undefined && (
					<p className="text-sm text-destructive">{error}</p>
				)}
			</CardContent>

			<Dialog
				open={dialog === "archive"}
				onOpenChange={(open) => {
					if (!open) close();
				}}
			>
				<DialogContent>
					<DialogHeader>
						<DialogTitle>{m.project_archive()}</DialogTitle>
						<DialogDescription>
							{m.project_archive_confirm({ name: project.name })}
						</DialogDescription>
					</DialogHeader>
					{error && <p className="text-sm text-destructive">{error}</p>}
					<DialogFooter>
						<Button variant="outline" disabled={busy} onClick={close}>
							{m.cancel()}
						</Button>
						<Button disabled={busy} onClick={() => void archive()}>
							{m.project_archive_confirm_action()}
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>

			<Dialog
				open={dialog === "unarchive"}
				onOpenChange={(open) => {
					if (!open) close();
				}}
			>
				<DialogContent>
					<DialogHeader>
						<DialogTitle>{m.project_unarchive()}</DialogTitle>
						<DialogDescription>
							{m.project_unarchive_confirm({ name: project.name })}
						</DialogDescription>
					</DialogHeader>
					{error && <p className="text-sm text-destructive">{error}</p>}
					<DialogFooter>
						<Button variant="outline" disabled={busy} onClick={close}>
							{m.cancel()}
						</Button>
						<Button disabled={busy} onClick={() => void unarchive()}>
							{m.project_unarchive_confirm_action()}
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>

			<Dialog
				open={dialog === "delete"}
				onOpenChange={(open) => {
					if (!open) close();
				}}
			>
				<DialogContent>
					<DialogHeader>
						<DialogTitle>{m.project_delete()}</DialogTitle>
						<DialogDescription>{m.project_delete_hint()}</DialogDescription>
					</DialogHeader>
					<Field>
						<FieldLabel htmlFor="delete-project-name">
							{m.project_delete_confirm_label()}
						</FieldLabel>
						<Input
							id="delete-project-name"
							value={deleteName}
							autoComplete="off"
							disabled={busy}
							onChange={(event) => setDeleteName(event.currentTarget.value)}
						/>
					</Field>
					{error && <p className="text-sm text-destructive">{error}</p>}
					<DialogFooter>
						<Button variant="outline" disabled={busy} onClick={close}>
							{m.cancel()}
						</Button>
						<Button
							variant="destructive"
							disabled={busy || deleteName !== project.name}
							onClick={() => void destroy()}
						>
							{m.project_delete_confirm_action()}
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</Card>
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
		<Card>
			<CardHeader>
				<CardTitle className="text-muted-foreground">
					{m.project_usage()}
				</CardTitle>
				<CardDescription>{m.project_usage_hint()}</CardDescription>
			</CardHeader>
			<CardContent>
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
								<TableHead className="text-right">
									{m.usage_requests()}
								</TableHead>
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
			</CardContent>
		</Card>
	);
}
