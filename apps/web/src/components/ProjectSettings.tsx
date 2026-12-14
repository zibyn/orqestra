import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import {
	ChevronDownIcon,
	ChevronLeftIcon,
	ChevronUpIcon,
	PencilIcon,
	PlusIcon,
	StarIcon,
	Trash2Icon,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { FieldsSettings } from "#/components/FieldsSettings";
import { IssueFieldInputs } from "#/components/IssueForm";
import { IssueTypesSettings } from "#/components/IssueTypesSettings";
import { MarkdownEditor } from "#/components/MarkdownEditor";
import { ProjectMembers } from "#/components/ProjectMembers";
import { ProjectStatuses } from "#/components/ProjectStatuses";
import { Badge } from "#/components/ui/badge";
import { Button } from "#/components/ui/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "#/components/ui/card";
import { Checkbox } from "#/components/ui/checkbox";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "#/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "#/components/ui/field";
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
import {
	agentRunModes,
	type ProjectAgentConfig,
	type ProjectAgentRunMode,
} from "#/lib/agent-config";
import { api, ok } from "#/lib/api";
import {
	type FieldDefinition,
	type IssuePriority,
	type IssueTemplate,
	type IssueType,
	issueErrorText,
	issueFieldParams,
	memberLabel,
	type ProjectMember,
	type ProjectStatus,
	priorityLabels,
	type TypeField,
	type TypeFields,
	templateFieldInputValues,
	typeLabel,
} from "#/lib/issues";
import type { ProjectViewConfig } from "#/lib/project-view";
import { errorText } from "#/lib/save-errors";
import { type UsagePreset, usageRange } from "#/lib/usage";
import { useDebouncedSave } from "#/lib/use-debounced-save";
import { cn } from "#/lib/utils";
import { m } from "#/paraglide/messages";
import { getLocale } from "#/paraglide/runtime";

export const settingsSections = [
	"general",
	"members",
	"agents",
	"statuses",
	"types",
	"fields",
	"views",
	"templates",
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

/** The Agent options the app layout loads, narrowed to what the Agents settings reads. */
type AgentOption = {
	id: string;
	name: string;
	description: string;
	instructions: string;
	pickable: boolean;
	skills: { name: string; description: string }[];
	allowedSkills: string[];
	tools: string[];
	mcpServers: string[];
};

const sectionLabels: Record<SettingsSection, () => string> = {
	general: m.project_settings_general,
	members: m.project_settings_members,
	agents: m.project_settings_agents,
	statuses: m.project_settings_statuses,
	types: m.project_settings_types,
	fields: m.project_settings_fields,
	views: m.project_settings_views,
	templates: m.project_settings_templates,
	usage: m.project_settings_usage,
	danger: m.project_settings_danger,
};

export type ProjectViewRecord = {
	id: string;
	name: string;
	scope: "shared" | "personal";
	ownerUserId: string | null;
	isDefault: boolean;
	position: number;
	config: ProjectViewConfig;
};

const navGroups: {
	id: string;
	label: () => string;
	sections: SettingsSection[];
}[] = [
	{
		id: "project",
		label: m.settings_group_project,
		sections: [
			"general",
			"members",
			"agents",
			"statuses",
			"types",
			"fields",
			"views",
			"templates",
			"usage",
		],
	},
	{
		id: "danger",
		label: m.settings_group_danger,
		sections: ["danger"],
	},
];

/**
 * A Project's administration in settings: a grouped left nav beside one section pane. Sections are
 * driven by `?tab=settings&section=<section>`; General, Members, Agents, Statuses, Issue Types,
 * Fields, Views, Templates, Usage, and the Owner-only Archive and delete page.
 */
export function ProjectSettings({
	project,
	section,
	canWrite,
	agents,
	agentConfigs,
	currentUserId,
	members,
	statuses,
	types,
	fields,
	typeFields,
	views,
	templates,
}: {
	project: SettingsProject;
	section?: SettingsSection;
	canWrite: boolean;
	agents: AgentOption[];
	agentConfigs: Record<string, ProjectAgentConfig>;
	currentUserId: string;
	members: ProjectMember[];
	statuses: ProjectStatus[];
	types: IssueType[];
	fields: FieldDefinition[];
	typeFields: TypeFields;
	views: ProjectViewRecord[];
	templates: IssueTemplate[];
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
					nativeButton={false}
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

					{activeSection === "agents" && (
						<Card>
							<CardContent>
								<ProjectAgentsSettings
									projectId={project.id}
									brief={project.brief}
									members={members}
									agents={agents}
									configs={agentConfigs}
									canWrite={canWrite}
									readOnlyNotice={
										archived
											? m.project_archived_read_only()
											: project.myRole === "viewer"
												? m.project_agents_read_only()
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

					{activeSection === "views" && (
						<Card>
							<CardContent>
								<ProjectViewsSettings
									projectId={project.id}
									views={views}
									canWrite={canWrite}
									readOnlyNotice={
										archived
											? m.project_archived_read_only()
											: project.myRole === "viewer"
												? m.project_settings_views_read_only()
												: undefined
									}
								/>
							</CardContent>
						</Card>
					)}

					{activeSection === "templates" && (
						<Card>
							<CardContent>
								<ProjectTemplatesSettings
									projectId={project.id}
									templates={templates}
									types={types}
									statuses={statuses}
									fields={fields}
									typeFields={typeFields}
									members={members}
									canWrite={canWrite}
									readOnlyNotice={
										archived
											? m.project_archived_read_only()
											: project.myRole === "viewer"
												? m.project_settings_templates_read_only()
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

const agentRoleLabels: Record<ProjectMember["role"], () => string> = {
	owner: m.project_role_owner,
	editor: m.project_role_editor,
	viewer: m.project_role_viewer,
};

const runModeLabels: Record<ProjectAgentRunMode, () => string> = {
	plan_first: m.project_agents_run_mode_plan_first,
	ask_sensitive: m.project_agents_run_mode_ask_sensitive,
	auto_until_review: m.project_agents_run_mode_auto_until_review,
};

const runModeDescriptions: Record<ProjectAgentRunMode, () => string> = {
	plan_first: m.project_agents_run_mode_plan_first_desc,
	ask_sensitive: m.project_agents_run_mode_ask_sensitive_desc,
	auto_until_review: m.project_agents_run_mode_auto_until_review_desc,
};

/** Settings → Agents: the Project's Agent Members, their config editor and an effective-context preview. */
function ProjectAgentsSettings({
	projectId,
	brief,
	members,
	agents,
	configs,
	canWrite,
	readOnlyNotice,
}: {
	projectId: string;
	brief: string;
	members: ProjectMember[];
	agents: AgentOption[];
	configs: Record<string, ProjectAgentConfig>;
	canWrite: boolean;
	readOnlyNotice?: string;
}) {
	const agentMembers = members.filter((member) => member.actorKind === "agent");
	const users = members.filter((member) => member.actorKind === "user");
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const selected =
		agentMembers.find((member) => member.actorId === selectedId) ??
		agentMembers[0];
	const sponsorName = (id: string | null) => {
		if (!id) return "";
		const sponsor = users.find((member) => member.actorId === id);
		return sponsor ? memberLabel(sponsor) : id;
	};
	return (
		<section className="flex flex-col gap-4">
			<div className="min-w-0">
				<h2 className="text-base font-medium">{m.project_settings_agents()}</h2>
				<p className="pt-1 text-sm text-muted-foreground">
					{m.project_agents_hint()}
				</p>
			</div>
			{readOnlyNotice && (
				<p className="rounded-lg border border-dashed px-3 py-2 text-sm text-muted-foreground">
					{readOnlyNotice}
				</p>
			)}
			{agentMembers.length === 0 ? (
				<p className="rounded-xl border border-dashed px-4 py-10 text-center text-sm text-muted-foreground">
					{m.project_agents_empty()}
				</p>
			) : (
				<div className="grid gap-4 md:grid-cols-[13rem_minmax(0,1fr)]">
					<ul
						aria-label={m.project_agents_list_label()}
						className="flex flex-col divide-y rounded-xl border md:self-start"
					>
						{agentMembers.map((member) => {
							const active = selected?.actorId === member.actorId;
							const config = configs[member.actorId];
							return (
								<li key={member.actorId}>
									<button
										type="button"
										aria-pressed={active}
										onClick={() => setSelectedId(member.actorId)}
										className={cn(
											"flex w-full flex-col gap-1 px-3 py-2.5 text-left transition-colors",
											active ? "bg-muted" : "hover:bg-accent",
										)}
									>
										<span className="flex items-center justify-between gap-2">
											<span className="truncate font-medium">
												{memberLabel(member)}
											</span>
											<Badge variant="outline">
												{agentRoleLabels[member.role]()}
											</Badge>
										</span>
										{member.sponsorUserId && (
											<span className="truncate text-xs text-muted-foreground">
												{m.project_agents_sponsor({
													name: sponsorName(member.sponsorUserId),
												})}
											</span>
										)}
										<Badge
											variant={config?.configured ? "secondary" : "outline"}
											className="w-fit"
										>
											{config?.configured
												? m.project_agents_configured()
												: m.project_agents_not_configured()}
										</Badge>
									</button>
								</li>
							);
						})}
					</ul>
					{selected && (
						<AgentConfigEditor
							key={selected.actorId}
							projectId={projectId}
							member={selected}
							config={configs[selected.actorId]}
							agent={agents.find((option) => option.id === selected.actorId)}
							brief={brief}
							canWrite={canWrite}
						/>
					)}
				</div>
			)}
		</section>
	);
}

/** One Agent Member's config form plus the read-only preview of the context its next Run receives. */
function AgentConfigEditor({
	projectId,
	member,
	config,
	agent,
	brief,
	canWrite,
}: {
	projectId: string;
	member: ProjectMember;
	config?: ProjectAgentConfig;
	agent?: AgentOption;
	brief: string;
	canWrite: boolean;
}) {
	const router = useRouter();
	const initial = config ?? {
		projectId,
		agentId: member.actorId,
		guidance: "",
		runMode: "ask_sensitive" as ProjectAgentRunMode,
		allowedSkillIds: null,
		configured: false,
		updatedByUserId: null,
		updatedAt: null,
	};
	const [guidance, setGuidance] = useState(initial.guidance);
	const [runMode, setRunMode] = useState<ProjectAgentRunMode>(initial.runMode);
	const [inherit, setInherit] = useState(initial.allowedSkillIds === null);
	const [selectedSkills, setSelectedSkills] = useState<string[]>(
		initial.allowedSkillIds ?? [],
	);
	const [status, setStatus] = useState<"idle" | "saving" | "saved" | "failed">(
		"idle",
	);
	const [error, setError] = useState("");
	const parentSkills = agent?.allowedSkills ?? [];
	const skillDescriptions = new Map(
		(agent?.skills ?? []).map((skill) => [skill.name, skill.description]),
	);
	const toolNames = agent?.tools ?? [];
	const connectionNames = agent?.mcpServers ?? [];

	function touch() {
		setStatus("idle");
		setError("");
	}

	function chooseSkills() {
		setInherit(false);
		setSelectedSkills((current) =>
			current.length ? current : [...parentSkills],
		);
		touch();
	}

	function toggleSkill(name: string, checked: boolean) {
		setSelectedSkills((current) =>
			checked
				? [...new Set([...current, name])]
				: current.filter((skill) => skill !== name),
		);
		touch();
	}

	async function save() {
		if (!canWrite || status === "saving") return;
		setStatus("saving");
		setError("");
		try {
			await ok(
				api()
					.api.projects({ id: projectId })
					.agents({ agentId: member.actorId })
					.config.put({
						guidance,
						runMode,
						allowedSkillIds: inherit
							? null
							: parentSkills.filter((name) => selectedSkills.includes(name)),
					}),
			);
			setStatus("saved");
			await router.invalidate();
		} catch (e) {
			setStatus("failed");
			setError(issueErrorText(e));
		}
	}

	return (
		<div className="flex min-w-0 flex-col gap-5">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div className="flex min-w-0 flex-col gap-1">
					<h3 className="truncate text-base font-medium">
						{memberLabel(member)}
					</h3>
					<div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
						<Badge variant="outline">{agentRoleLabels[member.role]()}</Badge>
						{member.description && <span>{member.description}</span>}
					</div>
				</div>
			</div>

			<Field>
				<FieldLabel htmlFor={`agent-guidance-${member.actorId}`}>
					{m.project_agents_guidance()}
				</FieldLabel>
				<MarkdownEditor
					id={`agent-guidance-${member.actorId}`}
					ariaLabel={m.project_agents_guidance()}
					value={guidance}
					onChange={(value) => {
						setGuidance(value);
						touch();
					}}
					placeholder={m.project_agents_guidance_placeholder()}
					maxLength={20_000}
					rows={8}
					readOnly={!canWrite}
					disabled={!canWrite || status === "saving"}
				/>
				<FieldDescription>{m.project_agents_guidance_hint()}</FieldDescription>
			</Field>

			<Field>
				<FieldLabel htmlFor={`agent-run-mode-${member.actorId}`}>
					{m.project_agents_run_mode()}
				</FieldLabel>
				<Select
					items={agentRunModes.map((value) => ({
						value,
						label: runModeLabels[value](),
					}))}
					value={runMode}
					disabled={!canWrite || status === "saving"}
					onValueChange={(value) => {
						if (!value) return;
						setRunMode(value as ProjectAgentRunMode);
						touch();
					}}
				>
					<SelectTrigger
						id={`agent-run-mode-${member.actorId}`}
						className="w-full max-w-md"
						aria-label={m.project_agents_run_mode()}
					>
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						<SelectGroup>
							{agentRunModes.map((value) => (
								<SelectItem key={value} value={value}>
									{runModeLabels[value]()}
								</SelectItem>
							))}
						</SelectGroup>
					</SelectContent>
				</Select>
				<FieldDescription>{m.project_agents_run_mode_hint()}</FieldDescription>
				<p className="text-xs text-muted-foreground">
					{runModeDescriptions[runMode]()}
				</p>
			</Field>

			<Field>
				<FieldLabel>{m.project_agents_skills()}</FieldLabel>
				<FieldDescription>{m.project_agents_skills_hint()}</FieldDescription>
				{parentSkills.length === 0 ? (
					<p className="text-sm text-muted-foreground">
						{m.project_agents_skills_none()}
					</p>
				) : inherit ? (
					<div className="flex flex-wrap items-center gap-2">
						<span className="text-sm">{m.project_agents_skills_inherit()}</span>
						<span className="text-xs text-muted-foreground">
							{m.project_agents_skills_inherit_detail({
								count: parentSkills.length,
							})}
						</span>
						{canWrite && (
							<Button
								type="button"
								variant="outline"
								size="sm"
								onClick={chooseSkills}
							>
								{m.project_agents_skills_custom()}
							</Button>
						)}
					</div>
				) : (
					<div className="flex flex-col gap-3">
						<div className="flex flex-wrap gap-3">
							{parentSkills.map((name) => (
								<div key={name} className="flex items-start gap-2 text-sm">
									<Checkbox
										checked={selectedSkills.includes(name)}
										disabled={!canWrite || status === "saving"}
										aria-label={name}
										onCheckedChange={(checked) => toggleSkill(name, checked)}
									/>
									<span className="flex flex-col">
										<span>{name}</span>
										{skillDescriptions.get(name) && (
											<span className="text-xs text-muted-foreground">
												{skillDescriptions.get(name)}
											</span>
										)}
									</span>
								</div>
							))}
						</div>
						{canWrite && (
							<Button
								type="button"
								variant="outline"
								size="sm"
								className="w-fit"
								onClick={() => {
									setInherit(true);
									touch();
								}}
							>
								{m.project_agents_skills_restore()}
							</Button>
						)}
					</div>
				)}
			</Field>

			{error && (
				<p role="alert" className="text-sm text-destructive">
					{error}
				</p>
			)}
			{canWrite && (
				<div className="flex flex-wrap items-center gap-3">
					<Button
						type="button"
						disabled={status === "saving"}
						onClick={() => void save()}
					>
						{m.project_agents_save()}
					</Button>
					<span
						role="status"
						aria-live="polite"
						className="text-xs text-muted-foreground"
					>
						{status === "saving"
							? m.settings_saving()
							: status === "saved"
								? m.project_agents_saved()
								: m.project_agents_save_hint()}
					</span>
				</div>
			)}

			<div className="flex flex-col gap-3 rounded-xl border bg-muted/30 p-4">
				<div>
					<h3 className="text-sm font-medium">{m.project_agents_preview()}</h3>
					<p className="text-xs text-muted-foreground">
						{m.project_agents_preview_hint()}
					</p>
				</div>
				<dl className="flex flex-col gap-3">
					<PreviewBlock
						label={m.project_agents_preview_instructions()}
						text={agent?.instructions ?? ""}
					/>
					<PreviewBlock label={m.project_agents_preview_brief()} text={brief} />
					<PreviewBlock
						label={m.project_agents_preview_guidance()}
						text={guidance}
					/>
					<PreviewList
						label={m.project_agents_preview_tools()}
						names={toolNames}
					/>
					<PreviewList
						label={m.project_agents_preview_connections()}
						names={connectionNames}
					/>
				</dl>
			</div>
		</div>
	);
}

function PreviewBlock({ label, text }: { label: string; text: string }) {
	return (
		<div className="flex flex-col gap-1">
			<dt className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
				{label}
			</dt>
			<dd className="max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-md border bg-background px-2.5 py-2 text-xs text-muted-foreground">
				{text.trim() ? text : "—"}
			</dd>
		</div>
	);
}

function PreviewList({ label, names }: { label: string; names: string[] }) {
	return (
		<div className="flex flex-col gap-1">
			<dt className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
				{label}
			</dt>
			<dd className="flex flex-wrap gap-1.5">
				{names.length ? (
					names.map((name) => (
						<Badge key={name} variant="outline">
							{name}
						</Badge>
					))
				) : (
					<span className="text-xs text-muted-foreground">—</span>
				)}
			</dd>
		</div>
	);
}

type GeneralDraft = { name: string; description: string };

const sameGeneralDraft = (a: GeneralDraft, b: GeneralDraft) =>
	a.name === b.name && a.description === b.description;

const generalDraftPatch = (draft: GeneralDraft): GeneralDraft => ({
	name: draft.name.trim(),
	description: draft.description,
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
	const server = useMemo(
		() => ({ name: project.name, description: project.description ?? "" }),
		[project.name, project.description],
	);
	const {
		value: draft,
		change,
		status,
		flush,
	} = useDebouncedSave({
		server,
		canWrite,
		normalize: generalDraftPatch,
		equal: sameGeneralDraft,
		save: async (patch) => {
			const { error } = await api()
				.api.projects({ id: project.id })
				.patch(patch);
			if (error) return false;
			await router.invalidate();
			return true;
		},
	});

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
								value={draft.name}
								maxLength={100}
								className="h-auto border-transparent px-2 py-1.5 text-base font-medium shadow-none hover:border-input focus-visible:border-ring"
								onChange={(event) =>
									change((current) => ({
										...current,
										name: event.currentTarget.value,
									}))
								}
								onBlur={flush}
							/>
						</Field>
						<Field>
							<FieldLabel htmlFor="settings-project-description">
								{m.settings_description()}
							</FieldLabel>
							<Textarea
								id="settings-project-description"
								value={draft.description}
								maxLength={500}
								rows={3}
								className="border-transparent px-2 py-1.5 shadow-none hover:border-input focus-visible:border-ring"
								onChange={(event) =>
									change((current) => ({
										...current,
										description: event.currentTarget.value,
									}))
								}
								onBlur={flush}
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
										onClick={flush}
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

/** Settings → Views: the Project's shared views, with rename, reorder, delete and default for writers. */
function ProjectViewsSettings({
	projectId,
	views,
	canWrite,
	readOnlyNotice,
}: {
	projectId: string;
	views: ProjectViewRecord[];
	canWrite: boolean;
	readOnlyNotice?: string;
}) {
	const router = useRouter();
	const shared = useMemo(
		() =>
			views
				.filter((view) => view.scope === "shared")
				.sort((a, b) => a.position - b.position),
		[views],
	);
	const [dialog, setDialog] = useState<{
		kind: "rename" | "delete";
		view: ProjectViewRecord;
	} | null>(null);
	const [name, setName] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const [listError, setListError] = useState("");

	function closeDialog() {
		if (busy) return;
		setDialog(null);
		setError("");
	}

	async function setDefault(item: ProjectViewRecord) {
		if (!canWrite || busy) return;
		setBusy(true);
		setListError("");
		try {
			await ok(
				api()
					.api.projects({ id: projectId })
					.views({ viewId: item.id })
					.patch({ isDefault: !item.isDefault }),
			);
			await router.invalidate();
		} catch (e) {
			setListError(issueErrorText(e));
		} finally {
			setBusy(false);
		}
	}

	async function move(index: number, delta: -1 | 1) {
		const item = shared[index];
		const neighbor = shared[index + delta];
		if (!canWrite || busy || !item || !neighbor) return;
		setBusy(true);
		setListError("");
		try {
			let itemPosition = neighbor.position;
			let neighborPosition = item.position;
			if (itemPosition === neighborPosition) {
				itemPosition = index + delta;
				neighborPosition = index;
			}
			await ok(
				api()
					.api.projects({ id: projectId })
					.views({ viewId: item.id })
					.patch({ position: itemPosition }),
			);
			await ok(
				api()
					.api.projects({ id: projectId })
					.views({ viewId: neighbor.id })
					.patch({ position: neighborPosition }),
			);
			await router.invalidate();
		} catch (e) {
			setListError(issueErrorText(e));
		} finally {
			setBusy(false);
		}
	}

	async function submit() {
		if (!dialog || busy) return;
		setBusy(true);
		setError("");
		try {
			if (dialog.kind === "rename") {
				await ok(
					api()
						.api.projects({ id: projectId })
						.views({ viewId: dialog.view.id })
						.patch({ name }),
				);
			} else {
				await ok(
					api()
						.api.projects({ id: projectId })
						.views({ viewId: dialog.view.id })
						.delete(),
				);
			}
			setBusy(false);
			setDialog(null);
			await router.invalidate();
		} catch (e) {
			setBusy(false);
			setError(issueErrorText(e));
		}
	}

	return (
		<section className="flex flex-col gap-4">
			<div className="min-w-0">
				<h2 className="text-base font-medium">{m.project_settings_views()}</h2>
				<p className="pt-1 text-sm text-muted-foreground">
					{m.project_settings_views_hint()}
				</p>
			</div>
			{readOnlyNotice && (
				<p className="rounded-lg border border-dashed px-3 py-2 text-sm text-muted-foreground">
					{readOnlyNotice}
				</p>
			)}
			{listError && (
				<p role="alert" className="text-sm text-destructive">
					{listError}
				</p>
			)}
			{shared.length === 0 ? (
				<p className="rounded-xl border border-dashed px-4 py-10 text-center text-sm text-muted-foreground">
					{m.project_settings_views_empty()}
				</p>
			) : (
				<ul
					aria-label={m.project_settings_views()}
					className="flex flex-col divide-y rounded-xl border"
				>
					{shared.map((item, index) => (
						<li
							key={item.id}
							className="flex flex-wrap items-center gap-2 px-3 py-2"
						>
							<span className="flex min-w-0 flex-1 items-center gap-1.5 text-sm">
								<span className="truncate font-medium">{item.name}</span>
								{item.isDefault && (
									<Badge variant="secondary" className="gap-1">
										<StarIcon aria-hidden className="size-3 fill-current" />
										{m.project_view_default_badge()}
									</Badge>
								)}
							</span>
							{canWrite && (
								<div className="flex items-center gap-0.5">
									<Button
										type="button"
										variant="ghost"
										size="icon-xs"
										disabled={busy || index === 0}
										aria-label={m.project_settings_views_move_up({
											name: item.name,
										})}
										onClick={() => void move(index, -1)}
									>
										<ChevronUpIcon />
									</Button>
									<Button
										type="button"
										variant="ghost"
										size="icon-xs"
										disabled={busy || index === shared.length - 1}
										aria-label={m.project_settings_views_move_down({
											name: item.name,
										})}
										onClick={() => void move(index, 1)}
									>
										<ChevronDownIcon />
									</Button>
									<Button
										type="button"
										variant="ghost"
										size="icon-xs"
										disabled={busy}
										aria-label={
											item.isDefault
												? m.project_settings_views_unset_default({
														name: item.name,
													})
												: m.project_settings_views_set_default({
														name: item.name,
													})
										}
										onClick={() => void setDefault(item)}
									>
										<StarIcon
											className={item.isDefault ? "fill-current" : undefined}
										/>
									</Button>
									<Button
										type="button"
										variant="ghost"
										size="icon-xs"
										disabled={busy}
										aria-label={m.project_settings_views_rename({
											name: item.name,
										})}
										onClick={() => {
											setName(item.name);
											setError("");
											setDialog({ kind: "rename", view: item });
										}}
									>
										<PencilIcon />
									</Button>
									<Button
										type="button"
										variant="ghost"
										size="icon-xs"
										disabled={busy}
										aria-label={m.project_settings_views_delete({
											name: item.name,
										})}
										onClick={() => {
											setError("");
											setDialog({ kind: "delete", view: item });
										}}
									>
										<Trash2Icon />
									</Button>
								</div>
							)}
						</li>
					))}
				</ul>
			)}

			<Dialog
				open={dialog !== null}
				onOpenChange={(open) => {
					if (!open) closeDialog();
				}}
			>
				<DialogContent>
					<DialogHeader>
						<DialogTitle>
							{dialog?.kind === "rename"
								? m.project_view_rename_title()
								: m.project_view_delete_title()}
						</DialogTitle>
						{dialog?.kind === "delete" && (
							<DialogDescription>
								{m.project_view_delete_confirm({ name: dialog.view.name })}
							</DialogDescription>
						)}
					</DialogHeader>
					{dialog?.kind === "rename" && (
						<Field>
							<FieldLabel htmlFor="settings-view-rename">
								{m.project_view_name()}
							</FieldLabel>
							<Input
								id="settings-view-rename"
								value={name}
								maxLength={60}
								onChange={(event) => setName(event.currentTarget.value)}
							/>
						</Field>
					)}
					{error && (
						<p role="alert" className="text-sm text-destructive">
							{error}
						</p>
					)}
					<DialogFooter>
						<Button variant="outline" disabled={busy} onClick={closeDialog}>
							{m.cancel()}
						</Button>
						<Button
							variant={dialog?.kind === "delete" ? "destructive" : "default"}
							disabled={busy}
							onClick={() => void submit()}
						>
							{dialog?.kind === "delete" ? m.delete() : m.save()}
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</section>
	);
}

const NO_TEMPLATE_VALUE = "__none__";

function templateDialogFields(
	typeId: string,
	fields: FieldDefinition[],
	typeFields: TypeFields,
): TypeField[] {
	if (!typeId)
		return fields.map((field) => ({
			id: field.id,
			key: field.key,
			name: field.name,
			type: field.type,
			options: field.options,
			required: false,
			position: 0,
		}));
	return [...(typeFields[typeId] ?? [])]
		.sort((a, b) => a.position - b.position)
		.map((field) => ({ ...field, required: false }));
}

/** Settings → Templates: reusable prefill templates with create, edit, reorder and delete for writers. */
function ProjectTemplatesSettings({
	projectId,
	templates,
	types,
	statuses,
	fields,
	typeFields,
	members,
	canWrite,
	readOnlyNotice,
}: {
	projectId: string;
	templates: IssueTemplate[];
	types: IssueType[];
	statuses: ProjectStatus[];
	fields: FieldDefinition[];
	typeFields: TypeFields;
	members: ProjectMember[];
	canWrite: boolean;
	readOnlyNotice?: string;
}) {
	const router = useRouter();
	const ordered = useMemo(
		() => [...templates].sort((a, b) => a.position - b.position),
		[templates],
	);
	const [createOpen, setCreateOpen] = useState(false);
	const [editTarget, setEditTarget] = useState<IssueTemplate | null>(null);
	const [deleteTarget, setDeleteTarget] = useState<IssueTemplate | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const [deleting, setDeleting] = useState(false);
	const [deleteError, setDeleteError] = useState("");

	async function move(index: number, delta: -1 | 1) {
		const item = ordered[index];
		const neighbor = ordered[index + delta];
		if (!canWrite || busy || !item || !neighbor) return;
		setBusy(true);
		setError("");
		try {
			let itemPosition = neighbor.position;
			let neighborPosition = item.position;
			if (itemPosition === neighborPosition) {
				itemPosition = index + delta;
				neighborPosition = index;
			}
			await ok(
				api()
					.api.projects({ id: projectId })
					["issue-templates"]({ templateId: item.id })
					.patch({ position: itemPosition }),
			);
			await ok(
				api()
					.api.projects({ id: projectId })
					["issue-templates"]({ templateId: neighbor.id })
					.patch({ position: neighborPosition }),
			);
			await router.invalidate();
		} catch (e) {
			setError(issueErrorText(e));
		} finally {
			setBusy(false);
		}
	}

	async function confirmDelete() {
		if (!deleteTarget || deleting) return;
		setDeleting(true);
		setDeleteError("");
		try {
			await ok(
				api()
					.api.projects({ id: projectId })
					["issue-templates"]({ templateId: deleteTarget.id })
					.delete(),
			);
			setDeleting(false);
			setDeleteTarget(null);
			await router.invalidate();
		} catch (e) {
			setDeleting(false);
			setDeleteError(issueErrorText(e));
		}
	}

	return (
		<section className="flex flex-col gap-4">
			<div className="flex flex-wrap items-start justify-between gap-3">
				<div className="min-w-0">
					<h2 className="text-base font-medium">
						{m.project_settings_templates()}
					</h2>
					<p className="pt-1 text-sm text-muted-foreground">
						{m.project_settings_templates_hint()}
					</p>
				</div>
				{canWrite && (
					<Button type="button" onClick={() => setCreateOpen(true)}>
						<PlusIcon data-icon="inline-start" />
						{m.project_settings_templates_new()}
					</Button>
				)}
			</div>
			{readOnlyNotice && (
				<p className="rounded-lg border border-dashed px-3 py-2 text-sm text-muted-foreground">
					{readOnlyNotice}
				</p>
			)}
			{error && (
				<p role="alert" className="text-sm text-destructive">
					{error}
				</p>
			)}
			<div className="overflow-x-auto rounded-xl border">
				<Table>
					<TableHeader>
						<TableRow>
							<TableHead>{m.project_template_name()}</TableHead>
							<TableHead>{m.project_template_type()}</TableHead>
							<TableHead>{m.project_template_status()}</TableHead>
							<TableHead>{m.project_template_priority()}</TableHead>
							<TableHead>{m.project_template_position()}</TableHead>
							{canWrite && <TableHead className="w-0" />}
						</TableRow>
					</TableHeader>
					<TableBody>
						{ordered.length === 0 ? (
							<TableRow>
								<TableCell
									colSpan={canWrite ? 6 : 5}
									className="text-center text-muted-foreground"
								>
									{m.project_settings_templates_empty()}
								</TableCell>
							</TableRow>
						) : (
							ordered.map((item, index) => {
								const type = types.find((value) => value.id === item.typeId);
								const status = statuses.find(
									(value) => value.id === item.statusId,
								);
								return (
									<TableRow key={item.id}>
										<TableCell className="font-medium">{item.name}</TableCell>
										<TableCell>{type ? typeLabel(type) : m.none()}</TableCell>
										<TableCell>{status ? status.name : m.none()}</TableCell>
										<TableCell>
											{item.priority
												? priorityLabels[item.priority]()
												: m.none()}
										</TableCell>
										<TableCell className="tabular-nums">
											{item.position}
										</TableCell>
										{canWrite && (
											<TableCell className="text-right">
												<div className="inline-flex items-center gap-0.5">
													<Button
														type="button"
														variant="ghost"
														size="icon-xs"
														disabled={busy || index === 0}
														aria-label={m.project_settings_templates_move_up({
															name: item.name,
														})}
														onClick={() => void move(index, -1)}
													>
														<ChevronUpIcon />
													</Button>
													<Button
														type="button"
														variant="ghost"
														size="icon-xs"
														disabled={busy || index === ordered.length - 1}
														aria-label={m.project_settings_templates_move_down({
															name: item.name,
														})}
														onClick={() => void move(index, 1)}
													>
														<ChevronDownIcon />
													</Button>
													<Button
														type="button"
														variant="ghost"
														size="icon-xs"
														disabled={busy}
														aria-label={m.project_settings_templates_edit_name({
															name: item.name,
														})}
														onClick={() => setEditTarget(item)}
													>
														<PencilIcon />
													</Button>
													<Button
														type="button"
														variant="ghost"
														size="icon-xs"
														disabled={busy}
														aria-label={m.project_settings_templates_delete_name(
															{
																name: item.name,
															},
														)}
														onClick={() => {
															setDeleteError("");
															setDeleteTarget(item);
														}}
													>
														<Trash2Icon />
													</Button>
												</div>
											</TableCell>
										)}
									</TableRow>
								);
							})
						)}
					</TableBody>
				</Table>
			</div>

			{canWrite && createOpen && (
				<TemplateDialog
					projectId={projectId}
					open
					types={types}
					statuses={statuses}
					fields={fields}
					typeFields={typeFields}
					members={members}
					onOpenChange={(open) => {
						if (!open) setCreateOpen(false);
					}}
				/>
			)}
			{canWrite && editTarget && (
				<TemplateDialog
					key={editTarget.id}
					projectId={projectId}
					template={editTarget}
					open
					types={types}
					statuses={statuses}
					fields={fields}
					typeFields={typeFields}
					members={members}
					onOpenChange={(open) => {
						if (!open) setEditTarget(null);
					}}
				/>
			)}

			<Dialog
				open={deleteTarget !== null}
				onOpenChange={(open) => {
					if (!open && !deleting) {
						setDeleteTarget(null);
						setDeleteError("");
					}
				}}
			>
				<DialogContent>
					<DialogHeader>
						<DialogTitle>{m.project_settings_templates_delete()}</DialogTitle>
						<DialogDescription>
							{deleteTarget &&
								m.project_settings_templates_delete_confirm({
									name: deleteTarget.name,
								})}
						</DialogDescription>
					</DialogHeader>
					{deleteError && (
						<p role="alert" className="text-sm text-destructive">
							{deleteError}
						</p>
					)}
					<DialogFooter>
						<Button
							type="button"
							variant="outline"
							disabled={deleting}
							onClick={() => {
								setDeleteTarget(null);
								setDeleteError("");
							}}
						>
							{m.cancel()}
						</Button>
						<Button
							type="button"
							variant="destructive"
							disabled={deleting}
							onClick={() => void confirmDelete()}
						>
							{m.delete()}
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</section>
	);
}

/** The New and Edit Issue Template dialog: defaults for Type, Status, priority, Fields, body and order. */
function TemplateDialog({
	projectId,
	template,
	open,
	types,
	statuses,
	fields,
	typeFields,
	members,
	onOpenChange,
}: {
	projectId: string;
	template?: IssueTemplate;
	open: boolean;
	types: IssueType[];
	statuses: ProjectStatus[];
	fields: FieldDefinition[];
	typeFields: TypeFields;
	members: ProjectMember[];
	onOpenChange: (open: boolean) => void;
}) {
	const router = useRouter();
	const initialTypeId = template?.typeId ?? "";
	const [name, setName] = useState(template?.name ?? "");
	const [typeId, setTypeId] = useState(initialTypeId);
	const [statusId, setStatusId] = useState(template?.statusId ?? "");
	const [priority, setPriority] = useState<IssuePriority | "">(
		template?.priority ?? "",
	);
	const [position, setPosition] = useState(
		template ? String(template.position) : "",
	);
	const [body, setBody] = useState(template?.body ?? "");
	const [values, setValues] = useState<Record<string, unknown>>(() =>
		templateFieldInputValues(
			template?.fieldValues ?? {},
			templateDialogFields(initialTypeId, fields, typeFields),
		),
	);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const fieldsForTemplate = templateDialogFields(typeId, fields, typeFields);
	const orderedTypes = [...types].sort((a, b) => a.position - b.position);
	const orderedStatuses = [...statuses].sort((a, b) => a.position - b.position);

	function close() {
		if (busy) return;
		onOpenChange(false);
	}

	async function submit(event: React.FormEvent) {
		event.preventDefault();
		if (busy) return;
		const trimmedName = name.trim();
		if (!trimmedName) {
			setError(m.issue_error_required());
			return;
		}
		if (trimmedName.length > 60) {
			setError(m.issue_error_too_long());
			return;
		}
		const positionNumber =
			position.trim() === "" ? undefined : Number(position);
		if (
			positionNumber !== undefined &&
			(!Number.isInteger(positionNumber) || positionNumber < 0)
		) {
			setError(m.project_view_error_invalid_position());
			return;
		}
		if (body.length > 20_000) {
			setError(m.issue_error_too_long());
			return;
		}
		setBusy(true);
		setError("");
		const payload = {
			name: trimmedName,
			typeId: typeId || null,
			statusId: statusId || null,
			priority: priority || null,
			fieldValues: issueFieldParams(fieldsForTemplate, values),
			body,
			...(positionNumber === undefined ? {} : { position: positionNumber }),
		};
		try {
			if (template)
				await ok(
					api()
						.api.projects({ id: projectId })
						["issue-templates"]({ templateId: template.id })
						.patch(payload),
				);
			else
				await ok(
					api()
						.api.projects({ id: projectId })
						["issue-templates"].post(payload),
				);
			setBusy(false);
			onOpenChange(false);
			await router.invalidate();
		} catch (e) {
			setBusy(false);
			setError(issueErrorText(e));
		}
	}

	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				if (!next) close();
			}}
		>
			<DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
				<DialogHeader>
					<DialogTitle>
						{template
							? m.project_template_edit_title()
							: m.project_template_new_title()}
					</DialogTitle>
				</DialogHeader>
				<form onSubmit={submit} className="flex flex-col gap-4">
					<Field>
						<FieldLabel htmlFor="template-name">
							{m.project_template_name()}
						</FieldLabel>
						<Input
							id="template-name"
							value={name}
							maxLength={60}
							placeholder={m.project_template_name_placeholder()}
							onChange={(event) => {
								setName(event.currentTarget.value);
								if (error) setError("");
							}}
						/>
					</Field>
					<div className="grid gap-3 sm:grid-cols-2">
						<Field>
							<FieldLabel htmlFor="template-type">
								{m.project_template_type()}
							</FieldLabel>
							<Select
								items={[
									{ value: NO_TEMPLATE_VALUE, label: m.none() },
									...orderedTypes.map((type) => ({
										value: type.id,
										label: typeLabel(type),
									})),
								]}
								value={typeId || NO_TEMPLATE_VALUE}
								onValueChange={(value) => {
									setTypeId(!value || value === NO_TEMPLATE_VALUE ? "" : value);
								}}
							>
								<SelectTrigger id="template-type">
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									<SelectGroup>
										<SelectItem value={NO_TEMPLATE_VALUE}>
											{m.none()}
										</SelectItem>
										{orderedTypes.map((type) => (
											<SelectItem key={type.id} value={type.id}>
												{typeLabel(type)}
											</SelectItem>
										))}
									</SelectGroup>
								</SelectContent>
							</Select>
						</Field>
						<Field>
							<FieldLabel htmlFor="template-status">
								{m.project_template_status()}
							</FieldLabel>
							<Select
								items={[
									{ value: NO_TEMPLATE_VALUE, label: m.none() },
									...orderedStatuses.map((status) => ({
										value: status.id,
										label: status.name,
									})),
								]}
								value={statusId || NO_TEMPLATE_VALUE}
								onValueChange={(value) =>
									setStatusId(
										!value || value === NO_TEMPLATE_VALUE ? "" : value,
									)
								}
							>
								<SelectTrigger id="template-status">
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									<SelectGroup>
										<SelectItem value={NO_TEMPLATE_VALUE}>
											{m.none()}
										</SelectItem>
										{orderedStatuses.map((status) => (
											<SelectItem key={status.id} value={status.id}>
												{status.name}
											</SelectItem>
										))}
									</SelectGroup>
								</SelectContent>
							</Select>
						</Field>
						<Field>
							<FieldLabel htmlFor="template-priority">
								{m.project_template_priority()}
							</FieldLabel>
							<Select
								items={[
									{ value: NO_TEMPLATE_VALUE, label: m.none() },
									...(Object.keys(priorityLabels) as IssuePriority[]).map(
										(value) => ({
											value,
											label: priorityLabels[value](),
										}),
									),
								]}
								value={priority || NO_TEMPLATE_VALUE}
								onValueChange={(value) =>
									setPriority(
										!value || value === NO_TEMPLATE_VALUE
											? ""
											: (value as IssuePriority),
									)
								}
							>
								<SelectTrigger id="template-priority">
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									<SelectGroup>
										<SelectItem value={NO_TEMPLATE_VALUE}>
											{m.none()}
										</SelectItem>
										{(Object.keys(priorityLabels) as IssuePriority[]).map(
											(value) => (
												<SelectItem key={value} value={value}>
													{priorityLabels[value]()}
												</SelectItem>
											),
										)}
									</SelectGroup>
								</SelectContent>
							</Select>
						</Field>
						<Field>
							<FieldLabel htmlFor="template-position">
								{m.project_template_position()}
							</FieldLabel>
							<Input
								id="template-position"
								type="number"
								min={0}
								step={1}
								value={position}
								onChange={(event) => setPosition(event.currentTarget.value)}
							/>
							<FieldDescription>
								{m.project_template_position_hint()}
							</FieldDescription>
						</Field>
					</div>
					<Field>
						<FieldLabel>{m.project_template_fields()}</FieldLabel>
						<FieldDescription>
							{m.project_template_fields_hint()}
						</FieldDescription>
						{fieldsForTemplate.length === 0 ? (
							<p className="text-sm text-muted-foreground">
								{m.issue_custom_fields_none()}
							</p>
						) : (
							<IssueFieldInputs
								compact
								fields={fieldsForTemplate}
								values={values}
								members={members}
								onChange={(key, value) =>
									setValues((current) => ({ ...current, [key]: value }))
								}
							/>
						)}
					</Field>
					<Field>
						<FieldLabel htmlFor="template-body">
							{m.project_template_body()}
						</FieldLabel>
						<MarkdownEditor
							id="template-body"
							value={body}
							ariaLabel={m.project_template_body()}
							placeholder={m.issue_body_placeholder()}
							maxLength={20_000}
							rows={6}
							onChange={setBody}
						/>
					</Field>
					{error && (
						<p role="alert" className="text-sm text-destructive">
							{error}
						</p>
					)}
					<DialogFooter>
						<Button
							type="button"
							variant="outline"
							disabled={busy}
							onClick={close}
						>
							{m.cancel()}
						</Button>
						<Button type="submit" disabled={busy}>
							{m.save()}
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}
