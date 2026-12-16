import { useForm, useSelector } from "@tanstack/react-form";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import {
	ChevronDownIcon,
	ChevronUpIcon,
	MoreHorizontalIcon,
	PencilIcon,
	PlusIcon,
	StarIcon,
	Trash2Icon,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { z } from "zod";
import { FieldsSettings } from "#/components/FieldsSettings";
import { IssueFieldInputs } from "#/components/IssueForm";
import { IssueTypesSettings } from "#/components/IssueTypesSettings";
import { MarkdownEditor } from "#/components/MarkdownEditor";
import { Alert, AlertDescription } from "#/components/ui/alert";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "#/components/ui/alert-dialog";
import { Badge } from "#/components/ui/badge";
import { Button } from "#/components/ui/button";
import {
	Card,
	CardAction,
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
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "#/components/ui/dropdown-menu";
import { Empty, EmptyHeader, EmptyTitle } from "#/components/ui/empty";
import {
	Field,
	FieldDescription,
	FieldError,
	FieldGroup,
	FieldLabel,
	FieldLegend,
	FieldSet,
} from "#/components/ui/field";
import { Input } from "#/components/ui/input";
import {
	Item,
	ItemActions,
	ItemContent,
	ItemGroup,
	ItemTitle,
} from "#/components/ui/item";
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/components/ui/select";
import { Skeleton } from "#/components/ui/skeleton";
import {
	Table,
	TableBody,
	TableCell,
	TableFooter,
	TableHead,
	TableHeader,
	TableRow,
} from "#/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "#/components/ui/tabs";
import { Textarea } from "#/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "#/components/ui/toggle-group";
import { WorkspaceMembers } from "#/components/WorkspaceMembers";
import { WorkspaceStatuses } from "#/components/WorkspaceStatuses";
import {
	agentRunModes,
	type WorkspaceAgentConfig,
	type WorkspaceAgentRunMode,
	workspaceAgentConfigInput,
} from "#/lib/agent-config";
import { api, ok } from "#/lib/api";
import { type FormErrors, formErrorMessage } from "#/lib/form-errors";
import {
	type FieldDefinition,
	type IssuePriority,
	type IssueTemplate,
	type IssueType,
	issueErrorText,
	issueFieldParams,
	memberLabel,
	priorityLabels,
	type TypeField,
	type TypeFields,
	templateFieldInputValues,
	typeLabel,
	type WorkspaceMember,
	type WorkspaceStatus,
} from "#/lib/issues";
import { errorText } from "#/lib/save-errors";
import { type UsagePreset, usageRange } from "#/lib/usage";
import { useDebouncedSave } from "#/lib/use-debounced-save";
import { cn } from "#/lib/utils";
import type { WorkspaceViewConfig } from "#/lib/workspace-view";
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

type SettingsWorkspace = {
	id: string;
	name: string;
	description: string | null;
	brief: string;
	myRole: WorkspaceMember["role"];
	state: "active" | "archived" | "deleting";
};

/** The Agent options the app layout loads, narrowed to what the Members section reads. */
type AgentOption = {
	id: string;
	name: string;
	pickable: boolean;
};

const sectionLabels: Record<SettingsSection, () => string> = {
	general: m.workspace_settings_general,
	members: m.workspace_settings_members,
	agents: m.workspace_settings_agents,
	statuses: m.workspace_settings_statuses,
	types: m.workspace_settings_types,
	fields: m.workspace_settings_fields,
	views: m.workspace_settings_views,
	templates: m.workspace_settings_templates,
	usage: m.workspace_settings_usage,
	danger: m.workspace_settings_danger,
};

export type WorkspaceViewRecord = {
	id: string;
	name: string;
	scope: "shared" | "personal";
	ownerUserId: string | null;
	isDefault: boolean;
	position: number;
	config: WorkspaceViewConfig;
};

const navGroups: {
	id: string;
	label: () => string;
	sections: SettingsSection[];
}[] = [
	{
		id: "workspace",
		label: m.settings_group_workspace,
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
 * A Workspace's administration in settings: a grouped left nav beside one section pane. Sections are
 * driven by `?tab=settings&section=<section>`; General, Members, Agents, Statuses, Issue Types,
 * Fields, Views, Templates, Usage, and the Owner-only Archive and delete page.
 */
export function WorkspaceSettings({
	workspace,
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
	workspace: SettingsWorkspace;
	section?: SettingsSection;
	canWrite: boolean;
	agents: AgentOption[];
	agentConfigs: Record<string, WorkspaceAgentConfig>;
	currentUserId: string;
	members: WorkspaceMember[];
	statuses: WorkspaceStatus[];
	types: IssueType[];
	fields: FieldDefinition[];
	typeFields: TypeFields;
	views: WorkspaceViewRecord[];
	templates: IssueTemplate[];
}) {
	const navigate = useNavigate();
	const owner = workspace.myRole === "owner";
	const archived = workspace.state !== "active";
	const dangerAvailable = owner && workspace.state !== "deleting";
	const activeSection: SettingsSection =
		section && (section !== "danger" || dangerAvailable) ? section : "general";

	// a non-Owner deep link to the Owner-only page lands on General
	useEffect(() => {
		if (section !== "danger" || dangerAvailable) return;
		void navigate({
			to: "/workspaces/$workspaceId",
			params: { workspaceId: workspace.id },
			search: (prev) => ({ ...prev, tab: "settings", section: "general" }),
			replace: true,
		});
	}, [section, dangerAvailable, navigate, workspace.id]);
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
			to: "/workspaces/$workspaceId",
			params: { workspaceId: workspace.id },
			search: (prev) => ({ ...prev, tab: "settings", section: next }),
		});
	}

	return (
		<div className="flex w-full flex-col gap-4">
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
										to="/workspaces/$workspaceId"
										params={{ workspaceId: workspace.id }}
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
						<WorkspaceGeneral workspace={workspace} canWrite={canWrite} />
					)}

					{activeSection === "members" && (
						<WorkspaceMembers
							workspaceId={workspace.id}
							members={members}
							agents={agents}
							currentUserId={currentUserId}
							isOwner={owner}
							canWrite={canWrite}
							readOnlyNotice={
								archived
									? m.workspace_archived_read_only()
									: workspace.myRole !== "owner"
										? m.member_read_only()
										: undefined
							}
						/>
					)}

					{activeSection === "agents" && (
						<WorkspaceAgentsSettings
							workspaceId={workspace.id}
							brief={workspace.brief}
							members={members}
							configs={agentConfigs}
							canWrite={canWrite}
							readOnlyNotice={
								archived
									? m.workspace_archived_read_only()
									: workspace.myRole === "viewer"
										? m.workspace_agents_read_only()
										: undefined
							}
						/>
					)}

					{activeSection === "statuses" && (
						<WorkspaceStatuses
							workspaceId={workspace.id}
							statuses={statuses}
							canWrite={canWrite}
							readOnlyNotice={
								archived
									? m.workspace_archived_read_only()
									: workspace.myRole === "viewer"
										? m.status_read_only()
										: undefined
							}
						/>
					)}

					{activeSection === "types" && (
						<IssueTypesSettings
							workspaceId={workspace.id}
							types={types}
							fields={fields}
							typeFields={typeFields}
							canWrite={canWrite}
							readOnlyNotice={
								archived
									? m.workspace_archived_read_only()
									: workspace.myRole === "viewer"
										? m.issue_type_read_only()
										: undefined
							}
						/>
					)}

					{activeSection === "fields" && (
						<FieldsSettings
							workspaceId={workspace.id}
							fields={fields}
							canWrite={canWrite}
							readOnlyNotice={
								archived
									? m.workspace_archived_read_only()
									: workspace.myRole === "viewer"
										? m.field_read_only()
										: undefined
							}
						/>
					)}

					{activeSection === "views" && (
						<WorkspaceViewsSettings
							workspaceId={workspace.id}
							views={views}
							canWrite={canWrite}
							readOnlyNotice={
								archived
									? m.workspace_archived_read_only()
									: workspace.myRole === "viewer"
										? m.workspace_settings_views_read_only()
										: undefined
							}
						/>
					)}

					{activeSection === "templates" && (
						<WorkspaceTemplatesSettings
							workspaceId={workspace.id}
							templates={templates}
							types={types}
							statuses={statuses}
							fields={fields}
							typeFields={typeFields}
							members={members}
							canWrite={canWrite}
							readOnlyNotice={
								archived
									? m.workspace_archived_read_only()
									: workspace.myRole === "viewer"
										? m.workspace_settings_templates_read_only()
										: undefined
							}
						/>
					)}

					{activeSection === "usage" && (
						<WorkspaceUsage workspaceId={workspace.id} />
					)}

					{activeSection === "danger" && dangerAvailable && (
						<WorkspaceDanger workspace={workspace} />
					)}
				</main>
			</div>
		</div>
	);
}

/** A Workspace request's field errors as form errors, with the Issue error messages. */
function workspaceFormErrors(
	error: unknown,
	fields: Record<string, string>,
): FormErrors {
	const errors = (
		error as { value?: { errors?: Record<string, unknown> } } | null
	)?.value?.errors;
	const mapped: FormErrors = { fields: {} };
	if (errors && typeof errors === "object") {
		for (const [field, value] of Object.entries(errors)) {
			const target = fields[field];
			const message = {
				message: issueErrorText({ value: { errors: { [field]: value } } }),
			};
			if (target) mapped.fields[target] = message;
			else if (!mapped.form) mapped.form = message;
		}
	}
	if (!mapped.form && !Object.keys(mapped.fields).length)
		mapped.form = { message: issueErrorText(error) };
	return mapped;
}

const agentRoleLabels: Record<WorkspaceMember["role"], () => string> = {
	owner: m.workspace_role_owner,
	editor: m.workspace_role_editor,
	viewer: m.workspace_role_viewer,
};

const runModeLabels: Record<WorkspaceAgentRunMode, () => string> = {
	plan_first: m.workspace_agents_run_mode_plan_first,
	ask_sensitive: m.workspace_agents_run_mode_ask_sensitive,
	auto_until_review: m.workspace_agents_run_mode_auto_until_review,
};

const runModeDescriptions: Record<WorkspaceAgentRunMode, () => string> = {
	plan_first: m.workspace_agents_run_mode_plan_first_desc,
	ask_sensitive: m.workspace_agents_run_mode_ask_sensitive_desc,
	auto_until_review: m.workspace_agents_run_mode_auto_until_review_desc,
};

/** Settings → Agents: the Workspace's Agent Members, their config editor and an effective-context preview. */
function WorkspaceAgentsSettings({
	workspaceId,
	brief,
	members,
	configs,
	canWrite,
	readOnlyNotice,
}: {
	workspaceId: string;
	brief: string;
	members: WorkspaceMember[];
	configs: Record<string, WorkspaceAgentConfig>;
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
		<Card>
			<CardHeader>
				<CardTitle>{m.workspace_settings_agents()}</CardTitle>
				<CardDescription>{m.workspace_agents_hint()}</CardDescription>
			</CardHeader>
			<CardContent className="flex flex-col gap-4">
				{readOnlyNotice && (
					<Alert>
						<AlertDescription>{readOnlyNotice}</AlertDescription>
					</Alert>
				)}
				{agentMembers.length === 0 ? (
					<Empty className="border">
						<EmptyHeader>
							<EmptyTitle>{m.workspace_agents_empty()}</EmptyTitle>
						</EmptyHeader>
					</Empty>
				) : (
					<Tabs
						orientation="vertical"
						value={selected?.actorId ?? null}
						onValueChange={(value) => {
							if (typeof value === "string") setSelectedId(value);
						}}
						className="grid gap-4 md:grid-cols-[13rem_minmax(0,1fr)]"
					>
						<TabsList
							variant="line"
							aria-label={m.workspace_agents_list_label()}
							className="w-full items-stretch gap-0 md:self-start"
						>
							{agentMembers.map((member) => {
								const config = configs[member.actorId];
								return (
									<TabsTrigger
										key={member.actorId}
										value={member.actorId}
										className="h-auto flex-col items-start justify-start gap-1 rounded-md px-3 py-2.5 text-left whitespace-normal data-active:bg-muted"
									>
										<span className="flex w-full items-center justify-between gap-2">
											<span className="truncate font-medium">
												{memberLabel(member)}
											</span>
											<Badge variant="outline">
												{agentRoleLabels[member.role]()}
											</Badge>
										</span>
										{member.sponsorUserId && (
											<span className="truncate text-xs text-muted-foreground">
												{m.workspace_agents_sponsor({
													name: sponsorName(member.sponsorUserId),
												})}
											</span>
										)}
										<Badge
											variant={config?.configured ? "secondary" : "outline"}
											className="w-fit"
										>
											{config?.configured
												? m.workspace_agents_configured()
												: m.workspace_agents_not_configured()}
										</Badge>
									</TabsTrigger>
								);
							})}
						</TabsList>
						{selected && (
							<TabsContent value={selected.actorId} className="min-w-0">
								<AgentConfigEditor
									key={selected.actorId}
									workspaceId={workspaceId}
									member={selected}
									config={configs[selected.actorId]}
									brief={brief}
									canWrite={canWrite}
								/>
							</TabsContent>
						)}
					</Tabs>
				)}
			</CardContent>
		</Card>
	);
}

/** One Agent Member's config form plus the read-only preview of the context its next Run receives. */
function AgentConfigEditor({
	workspaceId,
	member,
	config,
	brief,
	canWrite,
}: {
	workspaceId: string;
	member: WorkspaceMember;
	config?: WorkspaceAgentConfig;
	brief: string;
	canWrite: boolean;
}) {
	const router = useRouter();
	const initial = config ?? {
		workspaceId,
		agentId: member.actorId,
		guidance: "",
		runMode: "ask_sensitive" as WorkspaceAgentRunMode,
		allowedSkillIds: null,
		configured: false,
		updatedByUserId: null,
		updatedAt: null,
		definition: null,
	};
	const definition = config?.definition ?? null;
	const parentSkills = definition?.allowedSkills ?? [];
	const skillDescriptions = new Map(
		(definition?.skills ?? []).map((skill) => [skill.name, skill.description]),
	);
	const toolNames = definition?.tools ?? [];
	const connectionNames = definition?.mcpServers ?? [];
	const [status, setStatus] = useState<"idle" | "saving" | "saved" | "failed">(
		"idle",
	);
	const fieldsDisabled = !canWrite || status === "saving";
	const form = useForm({
		defaultValues: {
			guidance: initial.guidance,
			runMode: initial.runMode,
			inherit: initial.allowedSkillIds === null,
			selectedSkills: initial.allowedSkillIds ?? [],
		},
		validators: {
			onSubmit: z.object({
				guidance: z
					.string()
					.refine((value) => value.length <= 20_000, m.issue_error_too_long()),
				runMode: z.enum(agentRunModes, {
					error: m.workspace_agents_error_run_mode(),
				}),
				inherit: z.boolean(),
				selectedSkills: z.array(z.string()),
			}),
		},
		onSubmit: async ({ value, formApi }) => {
			if (!canWrite) return;
			setStatus("saving");
			try {
				await ok(
					api()
						.api.workspaces({ id: workspaceId })
						.agents({ agentId: member.actorId })
						.config.put(workspaceAgentConfigInput(value, definition)),
				);
			} catch (e) {
				formApi.setErrorMap({
					onSubmit: workspaceFormErrors(e, {
						guidance: "guidance",
						runMode: "runMode",
						allowedSkillIds: "selectedSkills",
					}),
				});
				setStatus("failed");
				return;
			}
			setStatus("saved");
			await router.invalidate();
		},
	});
	const guidance = useSelector(form.store, (state) => state.values.guidance);
	const formError = useSelector(form.store, (state) =>
		formErrorMessage(state.errorMap.onSubmit),
	);

	function touch() {
		setStatus("idle");
		form.setErrorMap({ onSubmit: { fields: {} } });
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

			<form
				noValidate
				onSubmit={(event) => {
					event.preventDefault();
					if (status === "saving") return;
					void form.handleSubmit();
				}}
				className="flex flex-col gap-5"
			>
				<FieldGroup className="gap-5">
					<form.Field name="guidance">
						{(field) => {
							const isInvalid =
								field.state.meta.isTouched && !field.state.meta.isValid;
							return (
								<Field
									data-invalid={isInvalid || undefined}
									data-disabled={fieldsDisabled || undefined}
								>
									<FieldLabel htmlFor={`agent-guidance-${member.actorId}`}>
										{m.workspace_agents_guidance()}
									</FieldLabel>
									<MarkdownEditor
										id={`agent-guidance-${member.actorId}`}
										ariaLabel={m.workspace_agents_guidance()}
										value={field.state.value}
										onChange={(value) => {
											field.handleChange(value);
											touch();
										}}
										onBlur={field.handleBlur}
										ariaInvalid={isInvalid}
										placeholder={m.workspace_agents_guidance_placeholder()}
										maxLength={20_000}
										rows={8}
										readOnly={!canWrite}
										disabled={fieldsDisabled}
									/>
									<FieldDescription>
										{m.workspace_agents_guidance_hint()}
									</FieldDescription>
									<FieldError errors={field.state.meta.errors} />
								</Field>
							);
						}}
					</form.Field>

					<form.Field name="runMode">
						{(field) => {
							const isInvalid =
								field.state.meta.isTouched && !field.state.meta.isValid;
							return (
								<Field
									data-invalid={isInvalid || undefined}
									data-disabled={fieldsDisabled || undefined}
								>
									<FieldLabel htmlFor={`agent-run-mode-${member.actorId}`}>
										{m.workspace_agents_run_mode()}
									</FieldLabel>
									<Select
										items={agentRunModes.map((value) => ({
											value,
											label: runModeLabels[value](),
										}))}
										value={field.state.value}
										disabled={fieldsDisabled}
										onValueChange={(value) => {
											if (!value) return;
											field.handleChange(value as WorkspaceAgentRunMode);
											touch();
										}}
									>
										<SelectTrigger
											id={`agent-run-mode-${member.actorId}`}
											className="w-full max-w-md"
											aria-label={m.workspace_agents_run_mode()}
											aria-invalid={isInvalid}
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
									<FieldDescription>
										{m.workspace_agents_run_mode_hint()}
									</FieldDescription>
									<p className="text-xs text-muted-foreground">
										{runModeDescriptions[field.state.value]()}
									</p>
									<FieldError errors={field.state.meta.errors} />
								</Field>
							);
						}}
					</form.Field>

					<FieldSet>
						<FieldLegend variant="label">
							{m.workspace_agents_skills()}
						</FieldLegend>
						<FieldDescription>
							{m.workspace_agents_skills_hint()}
						</FieldDescription>
						{!definition ? (
							<p className="text-sm text-muted-foreground">
								{m.workspace_agents_skills_unavailable()}
							</p>
						) : parentSkills.length === 0 ? (
							<p className="text-sm text-muted-foreground">
								{m.workspace_agents_skills_none()}
							</p>
						) : (
							<form.Field name="selectedSkills">
								{(skillsField) => {
									const isInvalid =
										skillsField.state.meta.isTouched &&
										!skillsField.state.meta.isValid;
									return (
										<>
											<form.Field name="inherit">
												{(inheritField) =>
													inheritField.state.value ? (
														<div className="flex flex-wrap items-center gap-2">
															<span className="text-sm">
																{m.workspace_agents_skills_inherit()}
															</span>
															<span className="text-xs text-muted-foreground">
																{m.workspace_agents_skills_inherit_detail({
																	count: parentSkills.length,
																})}
															</span>
															{canWrite && (
																<Button
																	type="button"
																	variant="outline"
																	size="sm"
																	onClick={() => {
																		inheritField.handleChange(false);
																		if (!skillsField.state.value.length)
																			skillsField.handleChange([
																				...parentSkills,
																			]);
																		touch();
																	}}
																>
																	{m.workspace_agents_skills_custom()}
																</Button>
															)}
														</div>
													) : (
														<div className="flex flex-col gap-3">
															<FieldGroup className="gap-3">
																{parentSkills.map((name) => {
																	const description =
																		skillDescriptions.get(name);
																	const checkboxId = `agent-skill-${member.actorId}-${name.replace(/[^a-zA-Z0-9_-]/g, "-")}`;
																	return (
																		<Field
																			key={name}
																			orientation="horizontal"
																			data-disabled={
																				fieldsDisabled || undefined
																			}
																		>
																			<Checkbox
																				id={checkboxId}
																				checked={skillsField.state.value.includes(
																					name,
																				)}
																				disabled={fieldsDisabled}
																				onCheckedChange={(checked) => {
																					skillsField.handleChange(
																						checked
																							? [
																									...new Set([
																										...skillsField.state.value,
																										name,
																									]),
																								]
																							: skillsField.state.value.filter(
																									(skill) => skill !== name,
																								),
																					);
																					touch();
																				}}
																			/>
																			<FieldLabel
																				htmlFor={checkboxId}
																				className="flex-col items-start gap-0.5 font-normal"
																			>
																				<span>{name}</span>
																				{description && (
																					<span className="text-xs font-normal text-muted-foreground">
																						{description}
																					</span>
																				)}
																			</FieldLabel>
																		</Field>
																	);
																})}
															</FieldGroup>
															{canWrite && (
																<Button
																	type="button"
																	variant="outline"
																	size="sm"
																	className="w-fit"
																	onClick={() => {
																		inheritField.handleChange(true);
																		touch();
																	}}
																>
																	{m.workspace_agents_skills_restore()}
																</Button>
															)}
														</div>
													)
												}
											</form.Field>
											<Field data-invalid={isInvalid || undefined}>
												<FieldError errors={skillsField.state.meta.errors} />
											</Field>
										</>
									);
								}}
							</form.Field>
						)}
					</FieldSet>
				</FieldGroup>

				{formError && (
					<Alert variant="destructive">
						<AlertDescription>{formError}</AlertDescription>
					</Alert>
				)}
				{canWrite && (
					<div className="flex flex-wrap items-center gap-3">
						<Button type="submit" disabled={status === "saving"}>
							{m.workspace_agents_save()}
						</Button>
						<span
							role="status"
							aria-live="polite"
							className="text-xs text-muted-foreground"
						>
							{status === "saving"
								? m.settings_saving()
								: status === "saved"
									? m.workspace_agents_saved()
									: m.workspace_agents_save_hint()}
						</span>
					</div>
				)}
			</form>

			<Card size="sm">
				<CardHeader>
					<CardTitle>{m.workspace_agents_preview()}</CardTitle>
					<CardDescription>{m.workspace_agents_preview_hint()}</CardDescription>
				</CardHeader>
				<CardContent>
					<dl className="flex flex-col gap-3">
						<PreviewBlock
							label={m.workspace_agents_preview_instructions()}
							text={definition?.instructions ?? ""}
						/>
						<PreviewBlock
							label={m.workspace_agents_preview_brief()}
							text={brief}
						/>
						<PreviewBlock
							label={m.workspace_agents_preview_guidance()}
							text={guidance}
						/>
						<PreviewList
							label={m.workspace_agents_preview_tools()}
							names={toolNames}
						/>
						<PreviewList
							label={m.workspace_agents_preview_connections()}
							names={connectionNames}
						/>
					</dl>
				</CardContent>
			</Card>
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

/** The Workspace's name and description, display-first inline fields that autosave. */
function WorkspaceGeneral({
	workspace,
	canWrite,
}: {
	workspace: SettingsWorkspace;
	canWrite: boolean;
}) {
	const router = useRouter();
	const server = useMemo(
		() => ({ name: workspace.name, description: workspace.description ?? "" }),
		[workspace.name, workspace.description],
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
				.api.workspaces({ id: workspace.id })
				.patch(patch);
			if (error) return false;
			await router.invalidate();
			return true;
		},
	});

	return (
		<Card>
			<CardHeader>
				<CardTitle>{m.workspace_settings_general()}</CardTitle>
				<CardDescription>{m.settings_hint()}</CardDescription>
			</CardHeader>
			<CardContent>
				{canWrite ? (
					<FieldGroup className="gap-5">
						<Field>
							<FieldLabel htmlFor="settings-workspace-name">
								{m.settings_name()}
							</FieldLabel>
							<Input
								id="settings-workspace-name"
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
							<FieldLabel htmlFor="settings-workspace-description">
								{m.settings_description()}
							</FieldLabel>
							<Textarea
								id="settings-workspace-description"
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
								<Alert variant="destructive" className="w-full">
									<AlertDescription className="flex flex-wrap items-center gap-2">
										{m.settings_failed()}
										<Button
											type="button"
											variant="outline"
											size="sm"
											onClick={flush}
										>
											{m.settings_retry()}
										</Button>
									</AlertDescription>
								</Alert>
							)}
						</div>
					</FieldGroup>
				) : (
					<div className="flex flex-col gap-4">
						<div className="flex flex-col gap-1">
							<p className="text-sm font-medium text-muted-foreground">
								{m.settings_name()}
							</p>
							<p className="font-medium">{workspace.name}</p>
						</div>
						<div className="flex flex-col gap-1">
							<p className="text-sm font-medium text-muted-foreground">
								{m.settings_description()}
							</p>
							{workspace.description ? (
								<p className="whitespace-pre-wrap text-sm text-muted-foreground">
									{workspace.description}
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

/** Archive, unarchive and permanently delete the Workspace; Owner only, confirmed in dialogs. */
function WorkspaceDanger({ workspace }: { workspace: SettingsWorkspace }) {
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
			await ok(api().api.workspaces({ id: workspace.id }).archive.post());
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
			await ok(api().api.workspaces({ id: workspace.id }).unarchive.post());
			setDialog(undefined);
			await router.invalidate();
		} catch (e) {
			setError(errorText(e));
		} finally {
			setBusy(false);
		}
	}

	async function destroy() {
		if (busy || deleteName !== workspace.name) return;
		setBusy(true);
		setError("");
		try {
			await ok(api().api.workspaces({ id: workspace.id }).delete());
			setDialog(undefined);
			await router.invalidate();
			await navigate({ to: "/workspaces" });
		} catch (e) {
			setError(errorText(e));
		} finally {
			setBusy(false);
		}
	}

	return (
		<Card>
			<CardHeader>
				<CardTitle>{m.workspace_settings_danger()}</CardTitle>
				<CardDescription>{m.settings_group_danger()}</CardDescription>
			</CardHeader>
			<CardContent className="flex flex-col gap-4">
				{workspace.state === "active" ? (
					<Button
						variant="outline"
						onClick={() => {
							setError("");
							setDialog("archive");
						}}
					>
						{m.workspace_archive()}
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
							{m.workspace_unarchive()}
						</Button>
						<Alert variant="destructive">
							<AlertDescription className="flex flex-col items-start gap-3">
								<p>{m.workspace_delete_hint()}</p>
								<Button
									variant="destructive"
									onClick={() => {
										setError("");
										setDeleteName("");
										setDialog("delete");
									}}
								>
									{m.workspace_delete()}
								</Button>
							</AlertDescription>
						</Alert>
					</>
				)}
				{error && dialog === undefined && (
					<Alert variant="destructive">
						<AlertDescription>{error}</AlertDescription>
					</Alert>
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
						<DialogTitle>{m.workspace_archive()}</DialogTitle>
						<DialogDescription>
							{m.workspace_archive_confirm({ name: workspace.name })}
						</DialogDescription>
					</DialogHeader>
					{error && (
						<Alert variant="destructive">
							<AlertDescription>{error}</AlertDescription>
						</Alert>
					)}
					<DialogFooter>
						<Button variant="outline" disabled={busy} onClick={close}>
							{m.cancel()}
						</Button>
						<Button disabled={busy} onClick={() => void archive()}>
							{m.workspace_archive_confirm_action()}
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
						<DialogTitle>{m.workspace_unarchive()}</DialogTitle>
						<DialogDescription>
							{m.workspace_unarchive_confirm({ name: workspace.name })}
						</DialogDescription>
					</DialogHeader>
					{error && (
						<Alert variant="destructive">
							<AlertDescription>{error}</AlertDescription>
						</Alert>
					)}
					<DialogFooter>
						<Button variant="outline" disabled={busy} onClick={close}>
							{m.cancel()}
						</Button>
						<Button disabled={busy} onClick={() => void unarchive()}>
							{m.workspace_unarchive_confirm_action()}
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>

			<AlertDialog
				open={dialog === "delete"}
				onOpenChange={(open) => {
					if (!open) close();
				}}
			>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>{m.workspace_delete()}</AlertDialogTitle>
						<AlertDialogDescription>
							{m.workspace_delete_hint()}
						</AlertDialogDescription>
					</AlertDialogHeader>
					<FieldGroup>
						<Field
							data-invalid={error ? true : undefined}
							data-disabled={busy || undefined}
						>
							<FieldLabel htmlFor="delete-workspace-name">
								{m.workspace_delete_confirm_label()}
							</FieldLabel>
							<Input
								id="delete-workspace-name"
								value={deleteName}
								autoComplete="off"
								disabled={busy}
								aria-invalid={error ? true : undefined}
								onChange={(event) => setDeleteName(event.currentTarget.value)}
							/>
						</Field>
					</FieldGroup>
					{error && (
						<Alert variant="destructive">
							<AlertDescription>{error}</AlertDescription>
						</Alert>
					)}
					<AlertDialogFooter>
						<AlertDialogCancel disabled={busy}>{m.cancel()}</AlertDialogCancel>
						<AlertDialogAction
							variant="destructive"
							disabled={busy || deleteName !== workspace.name}
							onClick={() => void destroy()}
						>
							{m.workspace_delete_confirm_action()}
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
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

const fetchWorkspaceUsage = (
	id: string,
	range: { from: string; to: string },
	signal: AbortSignal,
) =>
	ok(
		api()
			.api.workspaces({ id })
			.usage.get({ query: { ...range, group: "user" }, fetch: { signal } }),
	);

/** The Workspace's Usage over a range, by the Member who ran each request, read-only. */
function WorkspaceUsage({ workspaceId }: { workspaceId: string }) {
	const [preset, setPreset] = useState<UsagePreset | "custom">("month");
	const [custom, setCustom] = useState({ from: "", to: "" });
	const range = preset === "custom" ? custom : preset;
	const enabled = preset !== "custom" || !!(custom.from && custom.to);
	// fetched in the browser, whose time zone draws the days
	const usage = useQuery({
		queryKey: ["workspace-usage", workspaceId, preset, range],
		enabled,
		placeholderData: keepPreviousData,
		retry: false,
		queryFn: ({ signal }) =>
			fetchWorkspaceUsage(workspaceId, usageRange(range), signal),
	});
	const data = usage.data;
	const error = usage.error ? errorText(usage.error) : "";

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
				<CardTitle>{m.workspace_usage()}</CardTitle>
				<CardDescription>{m.workspace_usage_hint()}</CardDescription>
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
				{error && (
					<Alert variant="destructive">
						<AlertDescription>{error}</AlertDescription>
					</Alert>
				)}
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
							{usage.isPending && enabled ? (
								[0, 1, 2].map((row) => (
									<TableRow key={row} aria-hidden="true">
										<TableCell>
											<Skeleton className="h-4 w-32" />
										</TableCell>
										{[
											"requests",
											"input",
											"output",
											"cache-read",
											"cache-write",
											"cost",
										].map((column) => (
											<TableCell key={column} className="text-right">
												<Skeleton className="ms-auto h-4 w-12" />
											</TableCell>
										))}
									</TableRow>
								))
							) : (
								<>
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
											<TableCell className="text-right">
												{usd(row.cost)}
											</TableCell>
										</TableRow>
									))}
								</>
							)}
						</TableBody>
						{data && data.rows.length > 0 && (
							<TableFooter>
								<TableRow>
									<TableCell className="font-medium">
										{m.workspace_usage_total()}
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

/** Settings → Views: the Workspace's shared views, with rename, reorder, delete and default for writers. */
function WorkspaceViewsSettings({
	workspaceId,
	views,
	canWrite,
	readOnlyNotice,
}: {
	workspaceId: string;
	views: WorkspaceViewRecord[];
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
	const [renameTarget, setRenameTarget] = useState<WorkspaceViewRecord | null>(
		null,
	);
	const [deleteTarget, setDeleteTarget] = useState<WorkspaceViewRecord | null>(
		null,
	);
	const [busy, setBusy] = useState(false);
	const [deleteError, setDeleteError] = useState("");
	const [listError, setListError] = useState("");
	const renameForm = useForm({
		defaultValues: { name: "" },
		validators: {
			onSubmit: z.object({
				name: z
					.string()
					.refine((value) => value.trim().length > 0, m.issue_error_required())
					.refine(
						(value) => value.trim().length <= 60,
						m.issue_error_too_long(),
					),
			}),
		},
		onSubmit: async ({ value, formApi }) => {
			if (!renameTarget || busy) return;
			const viewId = renameTarget.id;
			setBusy(true);
			try {
				await ok(
					api()
						.api.workspaces({ id: workspaceId })
						.views({ viewId })
						.patch({ name: value.name }),
				);
			} catch (e) {
				formApi.setErrorMap({
					onSubmit: workspaceFormErrors(e, { name: "name" }),
				});
				setBusy(false);
				return;
			}
			setBusy(false);
			setRenameTarget(null);
			await router.invalidate();
		},
	});
	const renameError = useSelector(renameForm.store, (state) =>
		formErrorMessage(state.errorMap.onSubmit),
	);

	function closeRename() {
		if (busy) return;
		setRenameTarget(null);
	}

	function closeDelete() {
		if (busy) return;
		setDeleteTarget(null);
		setDeleteError("");
	}

	async function setDefault(item: WorkspaceViewRecord) {
		if (!canWrite || busy) return;
		setBusy(true);
		setListError("");
		try {
			await ok(
				api()
					.api.workspaces({ id: workspaceId })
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
					.api.workspaces({ id: workspaceId })
					.views({ viewId: item.id })
					.patch({ position: itemPosition }),
			);
			await ok(
				api()
					.api.workspaces({ id: workspaceId })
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

	async function deleteView() {
		if (!deleteTarget || busy) return;
		setBusy(true);
		setDeleteError("");
		try {
			await ok(
				api()
					.api.workspaces({ id: workspaceId })
					.views({ viewId: deleteTarget.id })
					.delete(),
			);
			setBusy(false);
			setDeleteTarget(null);
			await router.invalidate();
		} catch (e) {
			setBusy(false);
			setDeleteError(issueErrorText(e));
		}
	}

	return (
		<Card>
			<CardHeader>
				<CardTitle>{m.workspace_settings_views()}</CardTitle>
				<CardDescription>{m.workspace_settings_views_hint()}</CardDescription>
			</CardHeader>
			<CardContent className="flex flex-col gap-4">
				{readOnlyNotice && (
					<Alert>
						<AlertDescription>{readOnlyNotice}</AlertDescription>
					</Alert>
				)}
				{listError && (
					<Alert variant="destructive">
						<AlertDescription>{listError}</AlertDescription>
					</Alert>
				)}
				{shared.length === 0 ? (
					<Empty className="border">
						<EmptyHeader>
							<EmptyTitle>{m.workspace_settings_views_empty()}</EmptyTitle>
						</EmptyHeader>
					</Empty>
				) : (
					<ItemGroup
						aria-label={m.workspace_settings_views()}
						className="gap-2"
					>
						{shared.map((item, index) => (
							<Item key={item.id} variant="outline" size="sm">
								<ItemContent>
									<ItemTitle className="max-w-full min-w-0">
										<span className="truncate">{item.name}</span>
										{item.isDefault && (
											<Badge variant="secondary">
												<StarIcon aria-hidden className="fill-current" />
												{m.workspace_view_default_badge()}
											</Badge>
										)}
									</ItemTitle>
								</ItemContent>
								{canWrite && (
									<ItemActions>
										<DropdownMenu>
											<DropdownMenuTrigger
												render={
													<Button
														type="button"
														variant="ghost"
														size="icon-sm"
														disabled={busy}
														aria-label={m.workspace_view_manage({
															name: item.name,
														})}
													/>
												}
											>
												<MoreHorizontalIcon />
											</DropdownMenuTrigger>
											<DropdownMenuContent align="end">
												<DropdownMenuGroup>
													<DropdownMenuItem
														disabled={busy || index === 0}
														onClick={() => void move(index, -1)}
													>
														<ChevronUpIcon />
														{m.workspace_settings_views_move_up({
															name: item.name,
														})}
													</DropdownMenuItem>
													<DropdownMenuItem
														disabled={busy || index === shared.length - 1}
														onClick={() => void move(index, 1)}
													>
														<ChevronDownIcon />
														{m.workspace_settings_views_move_down({
															name: item.name,
														})}
													</DropdownMenuItem>
													<DropdownMenuItem
														disabled={busy}
														onClick={() => void setDefault(item)}
													>
														<StarIcon
															className={
																item.isDefault ? "fill-current" : undefined
															}
														/>
														{item.isDefault
															? m.workspace_settings_views_unset_default({
																	name: item.name,
																})
															: m.workspace_settings_views_set_default({
																	name: item.name,
																})}
													</DropdownMenuItem>
													<DropdownMenuItem
														disabled={busy}
														onClick={() => {
															renameForm.reset({ name: item.name });
															setRenameTarget(item);
														}}
													>
														<PencilIcon />
														{m.workspace_settings_views_rename({
															name: item.name,
														})}
													</DropdownMenuItem>
													<DropdownMenuItem
														variant="destructive"
														disabled={busy}
														onClick={() => {
															setDeleteError("");
															setDeleteTarget(item);
														}}
													>
														<Trash2Icon />
														{m.workspace_settings_views_delete({
															name: item.name,
														})}
													</DropdownMenuItem>
												</DropdownMenuGroup>
											</DropdownMenuContent>
										</DropdownMenu>
									</ItemActions>
								)}
							</Item>
						))}
					</ItemGroup>
				)}
			</CardContent>

			<Dialog
				open={renameTarget !== null}
				onOpenChange={(open) => {
					if (!open) closeRename();
				}}
			>
				<DialogContent>
					<DialogHeader>
						<DialogTitle>{m.workspace_view_rename_title()}</DialogTitle>
						<DialogDescription className="sr-only">
							{renameTarget
								? m.workspace_settings_views_rename({ name: renameTarget.name })
								: ""}
						</DialogDescription>
					</DialogHeader>
					<form
						noValidate
						onSubmit={(event) => {
							event.preventDefault();
							if (busy) return;
							void renameForm.handleSubmit();
						}}
						className="flex flex-col gap-4"
					>
						<FieldGroup>
							<renameForm.Field name="name">
								{(field) => {
									const isInvalid =
										field.state.meta.isTouched && !field.state.meta.isValid;
									return (
										<Field
											data-invalid={isInvalid || undefined}
											data-disabled={busy || undefined}
										>
											<FieldLabel htmlFor="settings-view-rename">
												{m.workspace_view_name()}
											</FieldLabel>
											<Input
												id="settings-view-rename"
												name={field.name}
												value={field.state.value}
												maxLength={60}
												disabled={busy}
												aria-invalid={isInvalid}
												onBlur={field.handleBlur}
												onChange={(event) =>
													field.handleChange(event.currentTarget.value)
												}
											/>
											<FieldError errors={field.state.meta.errors} />
										</Field>
									);
								}}
							</renameForm.Field>
						</FieldGroup>
						{renameError && (
							<Alert variant="destructive">
								<AlertDescription>{renameError}</AlertDescription>
							</Alert>
						)}
						<DialogFooter>
							<Button
								type="button"
								variant="outline"
								disabled={busy}
								onClick={closeRename}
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

			<AlertDialog
				open={deleteTarget !== null}
				onOpenChange={(open) => {
					if (!open) closeDelete();
				}}
			>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>
							{m.workspace_view_delete_title()}
						</AlertDialogTitle>
						<AlertDialogDescription>
							{deleteTarget
								? m.workspace_view_delete_confirm({ name: deleteTarget.name })
								: ""}
						</AlertDialogDescription>
					</AlertDialogHeader>
					{deleteError && (
						<Alert variant="destructive">
							<AlertDescription>{deleteError}</AlertDescription>
						</Alert>
					)}
					<AlertDialogFooter>
						<AlertDialogCancel disabled={busy}>{m.cancel()}</AlertDialogCancel>
						<AlertDialogAction
							variant="destructive"
							disabled={busy}
							onClick={() => void deleteView()}
						>
							{m.delete()}
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</Card>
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
function WorkspaceTemplatesSettings({
	workspaceId,
	templates,
	types,
	statuses,
	fields,
	typeFields,
	members,
	canWrite,
	readOnlyNotice,
}: {
	workspaceId: string;
	templates: IssueTemplate[];
	types: IssueType[];
	statuses: WorkspaceStatus[];
	fields: FieldDefinition[];
	typeFields: TypeFields;
	members: WorkspaceMember[];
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
					.api.workspaces({ id: workspaceId })
					["issue-templates"]({ templateId: item.id })
					.patch({ position: itemPosition }),
			);
			await ok(
				api()
					.api.workspaces({ id: workspaceId })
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
					.api.workspaces({ id: workspaceId })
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
		<Card>
			<CardHeader>
				<CardTitle>{m.workspace_settings_templates()}</CardTitle>
				<CardDescription>
					{m.workspace_settings_templates_hint()}
				</CardDescription>
				{canWrite && (
					<CardAction>
						<Button type="button" onClick={() => setCreateOpen(true)}>
							<PlusIcon data-icon="inline-start" />
							{m.workspace_settings_templates_new()}
						</Button>
					</CardAction>
				)}
			</CardHeader>
			<CardContent className="flex flex-col gap-4">
				{readOnlyNotice && (
					<Alert>
						<AlertDescription>{readOnlyNotice}</AlertDescription>
					</Alert>
				)}
				{error && (
					<Alert variant="destructive">
						<AlertDescription>{error}</AlertDescription>
					</Alert>
				)}
				{ordered.length === 0 ? (
					<Empty className="border">
						<EmptyHeader>
							<EmptyTitle>{m.workspace_settings_templates_empty()}</EmptyTitle>
						</EmptyHeader>
					</Empty>
				) : (
					<div className="overflow-x-auto rounded-xl border">
						<Table>
							<TableHeader>
								<TableRow>
									<TableHead>{m.workspace_template_name()}</TableHead>
									<TableHead>{m.workspace_template_type()}</TableHead>
									<TableHead>{m.workspace_template_status()}</TableHead>
									<TableHead>{m.workspace_template_priority()}</TableHead>
									<TableHead>{m.workspace_template_position()}</TableHead>
									{canWrite && <TableHead className="w-0" />}
								</TableRow>
							</TableHeader>
							<TableBody>
								{ordered.map((item, index) => {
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
													<DropdownMenu>
														<DropdownMenuTrigger
															render={
																<Button
																	type="button"
																	variant="ghost"
																	size="icon-sm"
																	disabled={busy}
																	aria-label={`${m.admin_workspaces_actions()} ${item.name}`}
																/>
															}
														>
															<MoreHorizontalIcon />
														</DropdownMenuTrigger>
														<DropdownMenuContent align="end">
															<DropdownMenuGroup>
																<DropdownMenuItem
																	disabled={busy || index === 0}
																	onClick={() => void move(index, -1)}
																>
																	<ChevronUpIcon />
																	{m.workspace_settings_templates_move_up({
																		name: item.name,
																	})}
																</DropdownMenuItem>
																<DropdownMenuItem
																	disabled={
																		busy || index === ordered.length - 1
																	}
																	onClick={() => void move(index, 1)}
																>
																	<ChevronDownIcon />
																	{m.workspace_settings_templates_move_down({
																		name: item.name,
																	})}
																</DropdownMenuItem>
																<DropdownMenuItem
																	disabled={busy}
																	onClick={() => setEditTarget(item)}
																>
																	<PencilIcon />
																	{m.workspace_settings_templates_edit_name({
																		name: item.name,
																	})}
																</DropdownMenuItem>
																<DropdownMenuItem
																	variant="destructive"
																	disabled={busy}
																	onClick={() => {
																		setDeleteError("");
																		setDeleteTarget(item);
																	}}
																>
																	<Trash2Icon />
																	{m.workspace_settings_templates_delete_name({
																		name: item.name,
																	})}
																</DropdownMenuItem>
															</DropdownMenuGroup>
														</DropdownMenuContent>
													</DropdownMenu>
												</TableCell>
											)}
										</TableRow>
									);
								})}
							</TableBody>
						</Table>
					</div>
				)}
			</CardContent>

			{canWrite && createOpen && (
				<TemplateDialog
					workspaceId={workspaceId}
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
					workspaceId={workspaceId}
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

			<AlertDialog
				open={deleteTarget !== null}
				onOpenChange={(open) => {
					if (!open && !deleting) {
						setDeleteTarget(null);
						setDeleteError("");
					}
				}}
			>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>
							{m.workspace_settings_templates_delete()}
						</AlertDialogTitle>
						<AlertDialogDescription>
							{deleteTarget &&
								m.workspace_settings_templates_delete_confirm({
									name: deleteTarget.name,
								})}
						</AlertDialogDescription>
					</AlertDialogHeader>
					{deleteError && (
						<Alert variant="destructive">
							<AlertDescription>{deleteError}</AlertDescription>
						</Alert>
					)}
					<AlertDialogFooter>
						<AlertDialogCancel disabled={deleting}>
							{m.cancel()}
						</AlertDialogCancel>
						<AlertDialogAction
							type="button"
							variant="destructive"
							disabled={deleting}
							onClick={() => void confirmDelete()}
						>
							{m.delete()}
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</Card>
	);
}

/** The New and Edit Issue Template dialog: defaults for Type, Status, priority, Fields, body and order. */
function TemplateDialog({
	workspaceId,
	template,
	open,
	types,
	statuses,
	fields,
	typeFields,
	members,
	onOpenChange,
}: {
	workspaceId: string;
	template?: IssueTemplate;
	open: boolean;
	types: IssueType[];
	statuses: WorkspaceStatus[];
	fields: FieldDefinition[];
	typeFields: TypeFields;
	members: WorkspaceMember[];
	onOpenChange: (open: boolean) => void;
}) {
	const router = useRouter();
	const initialTypeId = template?.typeId ?? "";
	const form = useForm({
		defaultValues: {
			name: template?.name ?? "",
			typeId: initialTypeId,
			statusId: template?.statusId ?? "",
			priority: (template?.priority ?? "") as IssuePriority | "",
			position: template ? String(template.position) : "",
			body: template?.body ?? "",
			fieldValues: templateFieldInputValues(
				template?.fieldValues ?? {},
				templateDialogFields(initialTypeId, fields, typeFields),
			),
		},
		validators: {
			onSubmit: z.object({
				name: z
					.string()
					.refine((value) => value.trim().length > 0, m.issue_error_required())
					.refine(
						(value) => value.trim().length <= 60,
						m.issue_error_too_long(),
					),
				typeId: z.string(),
				statusId: z.string(),
				priority: z.union([
					z.enum(["low", "normal", "high", "urgent"]),
					z.literal(""),
				]),
				position: z
					.string()
					.refine(
						(value) =>
							value.trim() === "" ||
							(Number.isInteger(Number(value)) && Number(value) >= 0),
						m.workspace_view_error_invalid_position(),
					),
				body: z
					.string()
					.refine((value) => value.length <= 20_000, m.issue_error_too_long()),
				fieldValues: z.record(z.string(), z.unknown()),
			}),
		},
		onSubmit: async ({ value, formApi }) => {
			const positionNumber =
				value.position.trim() === "" ? undefined : Number(value.position);
			const payload = {
				name: value.name.trim(),
				typeId: value.typeId || null,
				statusId: value.statusId || null,
				priority: value.priority || null,
				fieldValues: issueFieldParams(
					templateDialogFields(value.typeId, fields, typeFields),
					value.fieldValues,
				),
				body: value.body,
				...(positionNumber === undefined ? {} : { position: positionNumber }),
			};
			try {
				if (template)
					await ok(
						api()
							.api.workspaces({ id: workspaceId })
							["issue-templates"]({ templateId: template.id })
							.patch(payload),
					);
				else
					await ok(
						api()
							.api.workspaces({ id: workspaceId })
							["issue-templates"].post(payload),
					);
			} catch (e) {
				formApi.setErrorMap({
					onSubmit: workspaceFormErrors(e, {
						name: "name",
						typeId: "typeId",
						statusId: "statusId",
						priority: "priority",
						position: "position",
						body: "body",
						fieldValues: "fieldValues",
					}),
				});
				return;
			}
			onOpenChange(false);
			await router.invalidate();
		},
	});
	const typeId = useSelector(form.store, (state) => state.values.typeId);
	const busy = useSelector(form.store, (state) => state.isSubmitting);
	const formError = useSelector(form.store, (state) =>
		formErrorMessage(state.errorMap.onSubmit),
	);
	const fieldsForTemplate = templateDialogFields(typeId, fields, typeFields);
	const orderedTypes = [...types].sort((a, b) => a.position - b.position);
	const orderedStatuses = [...statuses].sort((a, b) => a.position - b.position);

	function close() {
		if (busy) return;
		onOpenChange(false);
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
							? m.workspace_template_edit_title()
							: m.workspace_template_new_title()}
					</DialogTitle>
					<DialogDescription className="sr-only">
						{m.workspace_settings_templates_hint()}
					</DialogDescription>
				</DialogHeader>
				<form
					noValidate
					onSubmit={(event) => {
						event.preventDefault();
						if (busy) return;
						void form.handleSubmit();
					}}
					className="flex flex-col gap-4"
				>
					<FieldGroup className="gap-4">
						<form.Field name="name">
							{(field) => {
								const isInvalid =
									field.state.meta.isTouched && !field.state.meta.isValid;
								return (
									<Field
										data-invalid={isInvalid || undefined}
										data-disabled={busy || undefined}
									>
										<FieldLabel htmlFor="template-name">
											{m.workspace_template_name()}
										</FieldLabel>
										<Input
											id="template-name"
											name={field.name}
											value={field.state.value}
											maxLength={60}
											disabled={busy}
											aria-invalid={isInvalid}
											placeholder={m.workspace_template_name_placeholder()}
											onBlur={field.handleBlur}
											onChange={(event) =>
												field.handleChange(event.currentTarget.value)
											}
										/>
										<FieldError errors={field.state.meta.errors} />
									</Field>
								);
							}}
						</form.Field>
						<div className="grid gap-3 sm:grid-cols-2">
							<form.Field name="typeId">
								{(field) => {
									const isInvalid =
										field.state.meta.isTouched && !field.state.meta.isValid;
									return (
										<Field
											data-invalid={isInvalid || undefined}
											data-disabled={busy || undefined}
										>
											<FieldLabel htmlFor="template-type">
												{m.workspace_template_type()}
											</FieldLabel>
											<Select
												items={[
													{ value: NO_TEMPLATE_VALUE, label: m.none() },
													...orderedTypes.map((type) => ({
														value: type.id,
														label: typeLabel(type),
													})),
												]}
												value={field.state.value || NO_TEMPLATE_VALUE}
												disabled={busy}
												onValueChange={(value) =>
													field.handleChange(
														!value || value === NO_TEMPLATE_VALUE ? "" : value,
													)
												}
											>
												<SelectTrigger
													id="template-type"
													aria-invalid={isInvalid}
												>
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
											<FieldError errors={field.state.meta.errors} />
										</Field>
									);
								}}
							</form.Field>
							<form.Field name="statusId">
								{(field) => {
									const isInvalid =
										field.state.meta.isTouched && !field.state.meta.isValid;
									return (
										<Field
											data-invalid={isInvalid || undefined}
											data-disabled={busy || undefined}
										>
											<FieldLabel htmlFor="template-status">
												{m.workspace_template_status()}
											</FieldLabel>
											<Select
												items={[
													{ value: NO_TEMPLATE_VALUE, label: m.none() },
													...orderedStatuses.map((status) => ({
														value: status.id,
														label: status.name,
													})),
												]}
												value={field.state.value || NO_TEMPLATE_VALUE}
												disabled={busy}
												onValueChange={(value) =>
													field.handleChange(
														!value || value === NO_TEMPLATE_VALUE ? "" : value,
													)
												}
											>
												<SelectTrigger
													id="template-status"
													aria-invalid={isInvalid}
												>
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
											<FieldError errors={field.state.meta.errors} />
										</Field>
									);
								}}
							</form.Field>
							<form.Field name="priority">
								{(field) => {
									const isInvalid =
										field.state.meta.isTouched && !field.state.meta.isValid;
									return (
										<Field
											data-invalid={isInvalid || undefined}
											data-disabled={busy || undefined}
										>
											<FieldLabel htmlFor="template-priority">
												{m.workspace_template_priority()}
											</FieldLabel>
											<Select
												items={[
													{ value: NO_TEMPLATE_VALUE, label: m.none() },
													...(
														Object.keys(priorityLabels) as IssuePriority[]
													).map((value) => ({
														value,
														label: priorityLabels[value](),
													})),
												]}
												value={field.state.value || NO_TEMPLATE_VALUE}
												disabled={busy}
												onValueChange={(value) =>
													field.handleChange(
														!value || value === NO_TEMPLATE_VALUE
															? ""
															: (value as IssuePriority),
													)
												}
											>
												<SelectTrigger
													id="template-priority"
													aria-invalid={isInvalid}
												>
													<SelectValue />
												</SelectTrigger>
												<SelectContent>
													<SelectGroup>
														<SelectItem value={NO_TEMPLATE_VALUE}>
															{m.none()}
														</SelectItem>
														{(
															Object.keys(priorityLabels) as IssuePriority[]
														).map((value) => (
															<SelectItem key={value} value={value}>
																{priorityLabels[value]()}
															</SelectItem>
														))}
													</SelectGroup>
												</SelectContent>
											</Select>
											<FieldError errors={field.state.meta.errors} />
										</Field>
									);
								}}
							</form.Field>
							<form.Field name="position">
								{(field) => {
									const isInvalid =
										field.state.meta.isTouched && !field.state.meta.isValid;
									return (
										<Field
											data-invalid={isInvalid || undefined}
											data-disabled={busy || undefined}
										>
											<FieldLabel htmlFor="template-position">
												{m.workspace_template_position()}
											</FieldLabel>
											<Input
												id="template-position"
												name={field.name}
												type="number"
												step={1}
												value={field.state.value}
												disabled={busy}
												aria-invalid={isInvalid}
												onBlur={field.handleBlur}
												onChange={(event) =>
													field.handleChange(event.currentTarget.value)
												}
											/>
											<FieldDescription>
												{m.workspace_template_position_hint()}
											</FieldDescription>
											<FieldError errors={field.state.meta.errors} />
										</Field>
									);
								}}
							</form.Field>
						</div>
						<form.Field name="fieldValues">
							{(field) => {
								const isInvalid =
									field.state.meta.isTouched && !field.state.meta.isValid;
								return (
									<Field
										data-invalid={isInvalid || undefined}
										data-disabled={busy || undefined}
									>
										<FieldLabel>{m.workspace_template_fields()}</FieldLabel>
										<FieldDescription>
											{m.workspace_template_fields_hint()}
										</FieldDescription>
										{fieldsForTemplate.length === 0 ? (
											<p className="text-sm text-muted-foreground">
												{m.issue_custom_fields_none()}
											</p>
										) : (
											<IssueFieldInputs
												compact
												fields={fieldsForTemplate}
												values={field.state.value}
												members={members}
												disabled={busy}
												onChange={(key, value) =>
													field.handleChange({
														...field.state.value,
														[key]: value,
													})
												}
											/>
										)}
										<FieldError errors={field.state.meta.errors} />
									</Field>
								);
							}}
						</form.Field>
						<form.Field name="body">
							{(field) => {
								const isInvalid =
									field.state.meta.isTouched && !field.state.meta.isValid;
								return (
									<Field
										data-invalid={isInvalid || undefined}
										data-disabled={busy || undefined}
									>
										<FieldLabel htmlFor="template-body">
											{m.workspace_template_body()}
										</FieldLabel>
										<MarkdownEditor
											id="template-body"
											value={field.state.value}
											ariaLabel={m.workspace_template_body()}
											ariaInvalid={isInvalid}
											placeholder={m.issue_body_placeholder()}
											maxLength={20_000}
											rows={6}
											disabled={busy}
											onBlur={field.handleBlur}
											onChange={(value) => field.handleChange(value)}
										/>
										<FieldError errors={field.state.meta.errors} />
									</Field>
								);
							}}
						</form.Field>
					</FieldGroup>
					{formError && (
						<Alert variant="destructive">
							<AlertDescription>{formError}</AlertDescription>
						</Alert>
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
