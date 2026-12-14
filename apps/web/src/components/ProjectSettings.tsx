import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import { ChevronLeftIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { IssueTypeFieldsSettings } from "#/components/IssueTypeFieldsSettings";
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
import type {
	FieldDefinition,
	IssueType,
	ProjectMember,
	ProjectStatus,
	TypeFields,
} from "#/lib/issues";
import { errorText } from "#/lib/save-errors";
import { type UsagePreset, usageRange } from "#/lib/usage";
import { m } from "#/paraglide/messages";
import { getLocale } from "#/paraglide/runtime";

export const settingsSections = [
	"general",
	"brief",
	"members",
	"statuses",
	"types",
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
	brief: m.project_settings_brief,
	members: m.project_settings_members,
	statuses: m.project_settings_statuses,
	types: m.project_settings_types,
	usage: m.project_settings_usage,
	danger: m.project_settings_danger,
};

/**
 * A Project's administration, opened from its header: general details, the Brief, Members, Statuses,
 * Issue Types and Fields, Usage, and the archive/delete actions. Not one of the content tabs.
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
	const owner = project.myRole === "owner";
	const archived = project.state !== "active";

	// an old ?tab=members or ?tab=statuses link lands on that section
	useEffect(() => {
		if (!section) return;
		document
			.getElementById(`settings-${section}`)
			?.scrollIntoView({ block: "start" });
	}, [section]);

	return (
		<div className="mx-auto flex w-full max-w-4xl flex-col gap-6">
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

			<nav aria-label={m.project_settings()} className="flex flex-wrap gap-1">
				{settingsSections
					.filter(
						(value) =>
							value !== "danger" || (owner && project.state !== "deleting"),
					)
					.map((value) => (
						<a
							key={value}
							href={`#settings-${value}`}
							className="rounded-md px-2 py-1 text-sm text-muted-foreground hover:bg-accent hover:text-foreground"
						>
							{sectionLabels[value]()}
						</a>
					))}
			</nav>

			<section id="settings-general" className="scroll-mt-4">
				<ProjectDetails project={project} canWrite={canWrite} />
			</section>

			<section id="settings-brief" className="scroll-mt-4">
				<ProjectBrief project={project} canWrite={canWrite} />
			</section>

			<section id="settings-members" className="scroll-mt-4">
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
			</section>

			<section id="settings-statuses" className="scroll-mt-4">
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
			</section>

			<section id="settings-types" className="scroll-mt-4">
				<Card>
					<CardContent>
						<IssueTypeFieldsSettings
							projectId={project.id}
							types={types}
							fields={fields}
							typeFields={typeFields}
							canWrite={canWrite}
						/>
					</CardContent>
				</Card>
			</section>

			<section id="settings-usage" className="scroll-mt-4">
				<ProjectUsage projectId={project.id} />
			</section>

			{owner && project.state !== "deleting" && (
				<ProjectDanger project={project} />
			)}
		</div>
	);
}

/** The Project's name and description, editable by an Owner or Editor while it is active. */
function ProjectDetails({
	project,
	canWrite,
}: {
	project: SettingsProject;
	canWrite: boolean;
}) {
	const router = useRouter();
	const [name, setName] = useState(project.name);
	const [description, setDescription] = useState(project.description ?? "");
	const [saving, setSaving] = useState(false);
	const [status, setStatus] = useState<"saved" | "failed">();

	async function save(event: React.FormEvent) {
		event.preventDefault();
		if (saving || !name.trim()) return;
		setSaving(true);
		setStatus(undefined);
		try {
			const { error } = await api()
				.api.projects({ id: project.id })
				.patch({ name: name.trim(), description });
			setStatus(error ? "failed" : "saved");
			if (!error) await router.invalidate();
		} finally {
			setSaving(false);
		}
	}

	return (
		<Card>
			<CardHeader>
				<CardTitle>{m.project_settings_general()}</CardTitle>
				<CardDescription>{m.settings_hint()}</CardDescription>
			</CardHeader>
			<CardContent>
				{canWrite ? (
					<form onSubmit={save} className="flex flex-col gap-3">
						<Field>
							<FieldLabel htmlFor="settings-project-name">
								{m.settings_name()}
							</FieldLabel>
							<Input
								id="settings-project-name"
								value={name}
								maxLength={100}
								onChange={(event) => {
									setName(event.currentTarget.value);
									setStatus(undefined);
								}}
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
								onChange={(event) => {
									setDescription(event.currentTarget.value);
									setStatus(undefined);
								}}
							/>
						</Field>
						<div className="flex items-center gap-3">
							<Button
								type="submit"
								disabled={
									saving ||
									!name.trim() ||
									(name.trim() === project.name &&
										description === (project.description ?? ""))
								}
							>
								{m.settings_save()}
							</Button>
							{status === "saved" && (
								<p className="text-sm text-muted-foreground">
									{m.settings_saved()}
								</p>
							)}
							{status === "failed" && (
								<p className="text-sm text-destructive">
									{m.settings_failed()}
								</p>
							)}
						</div>
					</form>
				) : (
					<div className="flex flex-col gap-1 text-sm">
						<p className="font-medium">{project.name}</p>
						{project.description && (
							<p className="text-muted-foreground">{project.description}</p>
						)}
					</div>
				)}
			</CardContent>
		</Card>
	);
}

/** The shared Brief every Run reads, editable by an Owner or Editor while the Project is active. */
function ProjectBrief({
	project,
	canWrite,
}: {
	project: SettingsProject;
	canWrite: boolean;
}) {
	const router = useRouter();
	const [brief, setBrief] = useState(project.brief);
	const [saving, setSaving] = useState(false);
	const [status, setStatus] = useState<"saved" | "failed">();

	async function save(event: React.FormEvent) {
		event.preventDefault();
		if (saving) return;
		setSaving(true);
		setStatus(undefined);
		try {
			const { error } = await api()
				.api.projects({ id: project.id })
				.patch({ brief });
			setStatus(error ? "failed" : "saved");
			if (!error) await router.invalidate();
		} finally {
			setSaving(false);
		}
	}

	return (
		<Card>
			<CardHeader>
				<CardTitle>{m.project_brief()}</CardTitle>
			</CardHeader>
			<CardContent>
				{canWrite ? (
					<form onSubmit={save} className="flex flex-col gap-3">
						<Textarea
							id="project-brief"
							aria-label={m.project_brief()}
							value={brief}
							maxLength={20_000}
							rows={10}
							placeholder={m.project_brief_placeholder()}
							onChange={(event) => {
								setBrief(event.currentTarget.value);
								setStatus(undefined);
							}}
						/>
						<div className="flex items-center gap-3">
							<Button
								type="submit"
								disabled={saving || brief === project.brief}
							>
								{m.project_brief_save()}
							</Button>
							{status === "saved" && (
								<p className="text-sm text-muted-foreground">
									{m.project_brief_saved()}
								</p>
							)}
							{status === "failed" && (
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
				<p className="text-xs text-muted-foreground">
					{m.project_brief_hint()}
				</p>
			</CardContent>
		</Card>
	);
}

/** Archive, unarchive and permanently delete the Project; Owner only. */
function ProjectDanger({ project }: { project: SettingsProject }) {
	const router = useRouter();
	const navigate = useNavigate();
	const [deleteName, setDeleteName] = useState("");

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
		<Card id="settings-danger" className="scroll-mt-4 ring-destructive/40">
			<CardHeader>
				<CardTitle className="text-muted-foreground">
					{m.project_settings_danger()}
				</CardTitle>
			</CardHeader>
			<CardContent>
				{project.state === "active" ? (
					<Button variant="outline" onClick={archive}>
						{m.project_archive()}
					</Button>
				) : (
					<>
						<Button variant="outline" onClick={unarchive}>
							{m.project_unarchive()}
						</Button>
						<div className="flex flex-col gap-3">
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
									onChange={(event) => setDeleteName(event.currentTarget.value)}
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
			</CardContent>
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
