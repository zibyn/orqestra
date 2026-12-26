import {
	copyPolicy,
	slugify,
	type ToolPolicy,
	toolPolicy as toolPolicySchema,
} from "@orqestra/agents/shared";
import type { SaveErrors } from "@orqestra/api";
import { mcpToolRef, toolName } from "@orqestra/tools/shared";
import { useForm, useSelector } from "@tanstack/react-form";
import { createFileRoute, useRouter } from "@tanstack/react-router";
import { ChevronRightIcon, PlusIcon, TriangleAlertIcon } from "lucide-react";
import { useState } from "react";
import { z } from "zod";
import { MessageResponse } from "#/components/ai-elements/message";
import { levelLabels } from "#/components/Composer";
import {
	ConsolePage,
	DeleteButton,
	FormSheet,
	Item,
	ItemList,
	SheetForm,
	useSheet,
} from "#/components/ConsolePage";
import { Picker } from "#/components/Picker";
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
import { Checkbox } from "#/components/ui/checkbox";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "#/components/ui/collapsible";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "#/components/ui/dialog";
import {
	Field,
	FieldContent,
	FieldDescription,
	FieldError,
	FieldGroup,
	FieldLabel,
	FieldLegend,
	FieldSeparator,
	FieldSet,
} from "#/components/ui/field";
import { Input } from "#/components/ui/input";
import { Switch } from "#/components/ui/switch";
import { Textarea } from "#/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "#/components/ui/toggle-group";
import {
	explicitToolGroupSelection,
	setToolPolicyGroup,
	type ToolPolicyChoice,
	type ToolPolicyGroup,
	toolGroupSummary,
} from "#/lib/agent-config";
import { api, ok } from "#/lib/api";
import { formErrorMessage, formErrors } from "#/lib/form-errors";
import { errorText, saved } from "#/lib/save-errors";
import { m } from "#/paraglide/messages";

const listAgents = async () => {
	const [listed, options] = await Promise.all([
		ok(api().api.agents.get()),
		ok(api().api["model-options"].get()),
	]);
	// the enabled Models a template may run on as a Subagent
	return { ...listed, models: options.models };
};

export const Route = createFileRoute("/console/agents")({
	loader: listAgents,
	component: Agents,
});

type Data = Awaited<ReturnType<typeof listAgents>>;
type Listed = Data["agents"][number];

function Agents() {
	const { agents, availableTools, platformSkills } = Route.useLoaderData();
	const sheet = useSheet<Listed | undefined>();
	const needsPersonal = agents.some((agent) => !agent.toolPolicy?.personal);

	return (
		<ConsolePage
			title={m.console_agents()}
			description={m.console_agents_hint()}
			action={
				<div className="flex flex-wrap gap-2">
					{needsPersonal && <EnablePersonalDialog agents={agents} />}
					<Button onClick={() => sheet.show(undefined)}>
						<PlusIcon data-icon="inline-start" />
						{m.new_agent()}
					</Button>
				</div>
			}
		>
			<ItemList>
				{agents.map((agent) => (
					<AgentItem
						key={agent.id}
						agent={agent}
						availableTools={availableTools}
						platformSkills={platformSkills}
						onEdit={() => sheet.show(agent)}
					/>
				))}
			</ItemList>
			<FormSheet
				open={sheet.open}
				onClose={sheet.close}
				className="data-[side=right]:sm:max-w-2xl"
				title={sheet.item?.definition.name ?? m.new_agent()}
				description={m.console_agents_hint()}
			>
				<AgentForm agent={sheet.item} onDone={sheet.close} />
			</FormSheet>
		</ConsolePage>
	);
}

function AgentItem({
	agent,
	availableTools,
	platformSkills,
	onEdit,
}: {
	agent: Listed;
	availableTools: Data["availableTools"];
	platformSkills: Data["platformSkills"];
	onEdit: () => void;
}) {
	const router = useRouter();
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const [confirming, setConfirming] = useState(false);
	const def = agent.definition;
	const policy = agent.toolPolicy;
	const skillName = (id: string) =>
		platformSkills.find((skill) => skill.id === id)?.name ?? id;
	const issues = [
		...(agent.missingSkills ?? []).map((skill) =>
			m.skill_unavailable({ skill }),
		),
		...(policy && Array.isArray(policy.builtin) ? policy.builtin : [])
			.filter((tool) => !availableTools.includes(tool))
			.map((tool) => m.tool_unavailable({ tool })),
		...(policy && Array.isArray(policy.mcp) ? policy.mcp : [])
			.filter((id) => !availableTools.includes(mcpToolRef(id)))
			.map((server) => m.mcp_server_unavailable({ server })),
		...(policy && Array.isArray(policy.skills) ? policy.skills : [])
			.filter((id) => !platformSkills.some((s) => s.id === id && s.available))
			.map((id) => m.skill_unavailable({ skill: skillName(id) })),
	];

	async function remove() {
		setBusy(true);
		try {
			await ok(api().api.agents({ id: agent.id }).delete());
			await router.invalidate();
		} catch (e) {
			setError(errorText(e));
		} finally {
			setBusy(false);
		}
	}

	return (
		<Item
			title={
				<>
					{def.name}
					<Badge variant="outline" className="font-mono">
						{agent.id}
					</Badge>
					{def.default && <Badge>{m.default_marker()}</Badge>}
					{!def.pickable && (
						<Badge variant="secondary">{m.agent_template_only()}</Badge>
					)}
				</>
			}
			description={def.description}
			actions={
				<>
					<Button size="sm" variant="outline" onClick={onEdit}>
						{m.edit()}
					</Button>
					{!def.default && (
						<DeleteButton busy={busy} onClick={() => setConfirming(true)} />
					)}
				</>
			}
		>
			{issues.length > 0 && (
				<Alert variant="destructive">
					<TriangleAlertIcon />
					<AlertDescription>
						<ul className="flex flex-col gap-1">
							{issues.map((issue) => (
								<li key={issue}>{issue}</li>
							))}
						</ul>
					</AlertDescription>
				</Alert>
			)}
			{error && (
				<Alert variant="destructive">
					<AlertDescription>{error}</AlertDescription>
				</Alert>
			)}
			<AlertDialog open={confirming} onOpenChange={setConfirming}>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>{m.delete()}</AlertDialogTitle>
						<AlertDialogDescription>
							{m.delete_agent_confirm()}
						</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel>{m.cancel()}</AlertDialogCancel>
						<AlertDialogAction
							variant="destructive"
							onClick={() => {
								setConfirming(false);
								void remove();
							}}
						>
							{m.delete()}
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</Item>
	);
}

const defaultToolPolicy: ToolPolicy = {
	builtin: "all",
	mcp: "all",
	skills: [],
	personal: false,
};

/** The Picker value for "as its parent": a Subagent runs on its parent's Model or level. */
const INHERIT = "inherit";

function agentFormErrors(errors: SaveErrors) {
	const own: SaveErrors = {};
	for (const [key, error] of Object.entries(errors)) {
		const field = key.split(".")[0];
		if (!(field in own)) own[field] = error;
	}
	return formErrors(own);
}

function agentSchema() {
	const required = (value: string, ctx: z.RefinementCtx) => {
		if (!value.trim())
			ctx.addIssue({ code: "custom", message: m.save_required() });
	};
	return z.object({
		id: z.string().superRefine((value, ctx) => {
			if (!value) ctx.addIssue({ code: "custom", message: m.save_required() });
			else if (!/^[a-z0-9][a-z0-9-]*$/.test(value))
				ctx.addIssue({ code: "custom", message: m.save_id_invalid() });
		}),
		name: z.string().superRefine(required),
		description: z.string().superRefine(required),
		instructions: z.string(),
		toolPolicy: toolPolicySchema,
		model: z.union([z.string(), z.undefined()]),
		thinking: z.union([
			z.enum(["off", "minimal", "low", "medium", "high", "xhigh", "max"]),
			z.undefined(),
		]),
		pickable: z.boolean(),
		default: z.boolean(),
	});
}

/** Creates an Agent, or edits `agent`; its id is fixed once created. */
function AgentForm({ agent, onDone }: { agent?: Listed; onDone: () => void }) {
	const router = useRouter();
	const { mcpServers, platformSkills, availableTools, models } =
		Route.useLoaderData();
	const initial = agent?.definition;
	const [idEdited, setIdEdited] = useState(false);
	const [preview, setPreview] = useState(false);
	const [subagentOpen, setSubagentOpen] = useState(false);
	const form = useForm({
		defaultValues: {
			id: agent?.id ?? "",
			name: initial?.name ?? "",
			description: initial?.description ?? "",
			instructions: initial?.instructions ?? "",
			toolPolicy: agent?.toolPolicy
				? copyPolicy(agent.toolPolicy)
				: defaultToolPolicy,
			model: initial?.model,
			thinking: initial?.thinking,
			pickable: initial?.pickable ?? true,
			default: initial?.default ?? false,
		},
		validators: { onSubmit: agentSchema() },
		onSubmit: async ({ value, formApi }) => {
			const { id, ...definition } = value;
			try {
				const result = await saved(
					api().api.agents.post({ id, create: !agent, definition }),
				);
				if (Object.keys(result.errors).length) {
					formApi.setErrorMap({ onSubmit: agentFormErrors(result.errors) });
					return;
				}
			} catch (e) {
				formApi.setErrorMap({
					onSubmit: { form: { message: errorText(e) }, fields: {} },
				});
				return;
			}
			await router.invalidate();
			onDone();
		},
	});
	const isSubmitting = useSelector(form.store, (state) => state.isSubmitting);
	const formError = useSelector(form.store, (state) =>
		formErrorMessage(state.errorMap.onSubmit),
	);
	const modelValue = useSelector(form.store, (state) => state.values.model);
	const fieldId = (name: string) => `${agent?.id ?? "new"}-${name}`;

	// a Model disabled or deleted meanwhile stays listed, so the Admin can see and change it
	const modelChoices = [
		{ value: INHERIT, label: m.agent_model_inherit() },
		...models.map((x) => ({ value: x.ref, label: x.name })),
		...(modelValue && !models.some((x) => x.ref === modelValue)
			? [
					{
						value: modelValue,
						label: m.agent_model_unavailable({ model: modelValue }),
					},
				]
			: []),
	];
	const subagentModel = models.find((x) => x.ref === modelValue);
	const builtinChoices: ToolPolicyChoice[] = toolName.options.map((name) => ({
		id: name,
		name,
		available: availableTools.includes(name),
	}));
	const mcpChoices: ToolPolicyChoice[] = mcpServers.map((server) => ({
		id: server.id,
		name: server.name,
		available: availableTools.includes(mcpToolRef(server.id)),
	}));
	const skillChoices: ToolPolicyChoice[] = platformSkills.map((skill) => ({
		id: skill.id,
		name: skill.name,
		available: skill.available,
	}));

	return (
		<SheetForm
			onSubmit={() => {
				if (!isSubmitting) void form.handleSubmit();
			}}
			busy={isSubmitting}
			submitLabel={m.save()}
		>
			<FieldGroup className="gap-6">
				<FieldSet>
					<FieldLegend>{m.agent_basics()}</FieldLegend>
					<div className="grid gap-6 @md:grid-cols-2">
						<form.Field name="name">
							{(field) => {
								const isInvalid =
									field.state.meta.isTouched && !field.state.meta.isValid;
								return (
									<Field data-invalid={isInvalid}>
										<FieldLabel htmlFor={fieldId("name")}>
											{m.agent_name()}
										</FieldLabel>
										<Input
											id={fieldId("name")}
											name={field.name}
											value={field.state.value}
											onBlur={field.handleBlur}
											onChange={(e) => {
												field.handleChange(e.currentTarget.value);
												if (!agent && !idEdited)
													form.setFieldValue(
														"id",
														slugify(e.currentTarget.value),
													);
											}}
											aria-invalid={isInvalid}
										/>
										<FieldError errors={field.state.meta.errors} />
									</Field>
								);
							}}
						</form.Field>
						<form.Field name="id">
							{(field) => {
								const isInvalid =
									field.state.meta.isTouched && !field.state.meta.isValid;
								return (
									<Field data-invalid={isInvalid}>
										<FieldLabel htmlFor={fieldId("id")}>
											{m.agent_id()}
										</FieldLabel>
										<Input
											id={fieldId("id")}
											name={field.name}
											disabled={!!agent}
											value={field.state.value}
											onBlur={field.handleBlur}
											onChange={(e) => {
												field.handleChange(e.currentTarget.value);
												setIdEdited(true);
											}}
											aria-invalid={isInvalid}
										/>
										<FieldError errors={field.state.meta.errors} />
									</Field>
								);
							}}
						</form.Field>
					</div>
					<form.Field name="description">
						{(field) => {
							const isInvalid =
								field.state.meta.isTouched && !field.state.meta.isValid;
							return (
								<Field data-invalid={isInvalid}>
									<FieldLabel htmlFor={fieldId("description")}>
										{m.agent_description()}
									</FieldLabel>
									<Textarea
										id={fieldId("description")}
										name={field.name}
										placeholder={m.agent_description_placeholder()}
										value={field.state.value}
										onBlur={field.handleBlur}
										onChange={(e) => field.handleChange(e.currentTarget.value)}
										aria-invalid={isInvalid}
									/>
									<FieldDescription>
										{m.agent_description_hint()}
									</FieldDescription>
									<FieldError errors={field.state.meta.errors} />
								</Field>
							);
						}}
					</form.Field>
					<form.Field name="instructions">
						{(field) => {
							const isInvalid =
								field.state.meta.isTouched && !field.state.meta.isValid;
							return (
								<Field data-invalid={isInvalid}>
									<div className="flex items-center justify-between">
										<FieldLabel htmlFor={fieldId("instructions")}>
											{m.agent_instructions()}
										</FieldLabel>
										<ToggleGroup
											variant="outline"
											size="sm"
											spacing={0}
											value={[preview ? "preview" : "edit"]}
											onValueChange={([next]) => {
												if (next === "edit" || next === "preview")
													setPreview(next === "preview");
											}}
										>
											<ToggleGroupItem value="edit">{m.edit()}</ToggleGroupItem>
											<ToggleGroupItem value="preview">
												{m.preview()}
											</ToggleGroupItem>
										</ToggleGroup>
									</div>
									{preview ? (
										<div className="min-h-16 rounded-md border px-2.5 py-2">
											<MessageResponse>{field.state.value}</MessageResponse>
										</div>
									) : (
										<Textarea
											id={fieldId("instructions")}
											name={field.name}
											className="min-h-48 font-mono"
											placeholder={m.agent_instructions_placeholder()}
											value={field.state.value}
											onBlur={field.handleBlur}
											onChange={(e) =>
												field.handleChange(e.currentTarget.value)
											}
											aria-invalid={isInvalid}
										/>
									)}
									<FieldError errors={field.state.meta.errors} />
								</Field>
							);
						}}
					</form.Field>
				</FieldSet>
				<FieldSeparator />
				<FieldSet>
					<FieldLegend>{m.agent_capabilities()}</FieldLegend>
					<form.Field name="toolPolicy">
						{(field) => {
							const isInvalid =
								field.state.meta.isTouched && !field.state.meta.isValid;
							const policy = field.state.value;
							const updateGroup = (
								group: ToolPolicyGroup,
								value: "all" | string[],
							) => field.handleChange(setToolPolicyGroup(policy, group, value));
							return (
								<FieldGroup className="gap-6">
									<PolicyGroup
										idPrefix={fieldId("builtin")}
										label={m.agent_builtin_tools()}
										hint={m.agent_builtin_tools_hint()}
										choices={builtinChoices}
										value={policy.builtin}
										onChange={(value) => updateGroup("builtin", value)}
									/>
									<PolicyGroup
										idPrefix={fieldId("mcp")}
										label={m.agent_mcp_servers()}
										hint={m.agent_mcp_servers_hint()}
										choices={mcpChoices}
										value={policy.mcp}
										onChange={(value) => updateGroup("mcp", value)}
									/>
									<PolicyGroup
										idPrefix={fieldId("skills")}
										label={m.agent_platform_skills()}
										hint={m.agent_platform_skills_hint()}
										choices={skillChoices}
										value={policy.skills}
										onChange={(value) => updateGroup("skills", value)}
									/>
									<SwitchField
										id={fieldId("personal")}
										label={m.agent_personal()}
										hint={m.agent_personal_hint()}
										checked={policy.personal}
										onChange={(personal) =>
											field.handleChange({ ...policy, personal })
										}
									/>
									<ToolPolicySummary
										policy={policy}
										builtin={builtinChoices}
										mcp={mcpChoices}
										skills={skillChoices}
									/>
									{field.state.meta.errors.length > 0 && (
										<Field data-invalid={isInvalid || undefined}>
											<FieldError errors={field.state.meta.errors} />
										</Field>
									)}
								</FieldGroup>
							);
						}}
					</form.Field>
				</FieldSet>
				<FieldSeparator />
				<FieldSet>
					<FieldLegend>{m.agent_availability()}</FieldLegend>
					<form.Field name="pickable">
						{(field) => {
							const isInvalid =
								field.state.meta.isTouched && !field.state.meta.isValid;
							return (
								<SwitchField
									id={fieldId("pickable")}
									label={m.agent_pickable()}
									hint={m.agent_pickable_hint()}
									errors={field.state.meta.errors}
									invalid={isInvalid}
									checked={field.state.value}
									onChange={(pickable) => field.handleChange(pickable)}
								/>
							);
						}}
					</form.Field>
					<form.Field name="default">
						{(field) => {
							const isInvalid =
								field.state.meta.isTouched && !field.state.meta.isValid;
							return (
								<SwitchField
									id={fieldId("default")}
									label={m.agent_default()}
									errors={field.state.meta.errors}
									invalid={isInvalid}
									checked={field.state.value}
									onChange={(on) => field.handleChange(on)}
								/>
							);
						}}
					</form.Field>
					<Collapsible open={subagentOpen} onOpenChange={setSubagentOpen}>
						<div className="flex flex-col gap-1">
							<CollapsibleTrigger className="flex w-fit items-center gap-1.5 rounded-md text-sm font-medium outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50">
								<ChevronRightIcon
									className={
										subagentOpen
											? "size-4 rotate-90 transition-transform"
											: "size-4 transition-transform"
									}
								/>
								{m.agent_delegation()}
							</CollapsibleTrigger>
							<FieldDescription>{m.agent_delegation_hint()}</FieldDescription>
						</div>
						<CollapsibleContent className="pt-3">
							<div className="flex flex-wrap gap-4">
								<form.Field name="model">
									{(field) => {
										const isInvalid =
											field.state.meta.isTouched && !field.state.meta.isValid;
										const error = isInvalid
											? field.state.meta.errors
													.map((e) => formErrorMessage(e))
													.filter(Boolean)
													.join(" ")
											: undefined;
										return (
											<Picker
												label={m.agent_model()}
												hint={m.agent_model_hint()}
												error={error}
												value={field.state.value ?? INHERIT}
												onChange={(v) => {
													// a level one Model offers may not be another's
													field.handleChange(v === INHERIT ? undefined : v);
													form.setFieldValue("thinking", undefined);
												}}
												items={modelChoices}
											/>
										);
									}}
								</form.Field>
								{subagentModel && subagentModel.thinking.allowed.length > 1 && (
									<form.Field name="thinking">
										{(field) => {
											const isInvalid =
												field.state.meta.isTouched && !field.state.meta.isValid;
											const error = isInvalid
												? field.state.meta.errors
														.map((e) => formErrorMessage(e))
														.filter(Boolean)
														.join(" ")
												: undefined;
											return (
												<Picker
													label={m.agent_thinking()}
													error={error}
													value={field.state.value ?? INHERIT}
													onChange={(v) =>
														field.handleChange(
															v === INHERIT
																? undefined
																: (v as (typeof subagentModel.thinking.allowed)[number]),
														)
													}
													items={[
														{
															value: INHERIT,
															label: m.agent_model_inherit(),
														},
														...subagentModel.thinking.allowed.map((l) => ({
															value: l,
															label: levelLabels[l](),
														})),
													]}
												/>
											);
										}}
									</form.Field>
								)}
							</div>
						</CollapsibleContent>
					</Collapsible>
				</FieldSet>
				{formError && (
					<Alert variant="destructive">
						<AlertDescription>{formError}</AlertDescription>
					</Alert>
				)}
			</FieldGroup>
		</SheetForm>
	);
}

function PolicyGroup({
	idPrefix,
	label,
	hint,
	choices,
	value,
	onChange,
}: {
	idPrefix: string;
	label: string;
	hint?: string;
	choices: ToolPolicyChoice[];
	value: "all" | string[];
	onChange: (value: "all" | string[]) => void;
}) {
	const [lastExplicit, setLastExplicit] = useState<string[] | undefined>(
		Array.isArray(value) ? [...value] : undefined,
	);
	const all = value === "all";
	const selected = all ? [] : value;
	const choicesWithMissing = [
		...choices,
		...selected
			.filter((id) => !choices.some((choice) => choice.id === id))
			.map((id) => ({ id, name: id, available: false })),
	];
	const choiceLabel = (choice: ToolPolicyChoice) =>
		choice.available
			? choice.name
			: m.agent_option_unavailable({ name: choice.name });
	const setSelected = (next: string[]) => {
		setLastExplicit(next);
		onChange(next);
	};
	return (
		<FieldSet className="gap-3">
			<FieldLegend variant="label" className="mb-0">
				{label}
			</FieldLegend>
			{hint && <FieldDescription>{hint}</FieldDescription>}
			<SwitchField
				id={`${idPrefix}-all`}
				label={m.agent_group_all()}
				hint={m.agent_group_all_hint()}
				checked={all}
				onChange={(on) =>
					onChange(
						on
							? "all"
							: explicitToolGroupSelection(lastExplicit, choicesWithMissing),
					)
				}
			/>
			{!all &&
				(choicesWithMissing.length > 0 ? (
					<div className="grid max-h-72 gap-3 overflow-y-auto rounded-lg border p-3 @md:grid-cols-2 @xl:grid-cols-3">
						{choicesWithMissing.map((choice) => {
							const inputId = `${idPrefix}-${choice.id}`;
							return (
								<Field key={choice.id} orientation="horizontal">
									<Switch
										id={inputId}
										checked={selected.includes(choice.id)}
										onCheckedChange={(on) =>
											setSelected(
												on
													? [...new Set([...selected, choice.id])]
													: selected.filter((id) => id !== choice.id),
											)
										}
									/>
									<FieldLabel htmlFor={inputId} className="font-normal">
										{choiceLabel(choice)}
									</FieldLabel>
								</Field>
							);
						})}
					</div>
				) : (
					<p className="text-sm text-muted-foreground">
						{m.agent_group_no_items()}
					</p>
				))}
		</FieldSet>
	);
}

function ToolPolicySummary({
	policy,
	builtin,
	mcp,
	skills,
}: {
	policy: ToolPolicy;
	builtin: ToolPolicyChoice[];
	mcp: ToolPolicyChoice[];
	skills: ToolPolicyChoice[];
}) {
	const groups = [
		{
			label: m.agent_builtin_tools(),
			summary: toolGroupSummary(policy.builtin, builtin),
		},
		{
			label: m.agent_mcp_servers(),
			summary: toolGroupSummary(policy.mcp, mcp),
		},
		{
			label: m.agent_platform_skills(),
			summary: toolGroupSummary(policy.skills, skills),
		},
	];
	return (
		<div className="flex flex-col gap-2 rounded-lg border bg-muted/30 p-3">
			<span className="text-sm font-medium">{m.agent_scope_summary()}</span>
			<div className="grid gap-1.5 text-sm sm:grid-cols-[minmax(0,10rem)_1fr]">
				{groups.map(({ label, summary }) => (
					<div key={label} className="contents">
						<span className="text-muted-foreground">{label}</span>
						<span>
							{summary.all ? (
								m.agent_summary_all({ count: summary.count })
							) : summary.count === 0 ? (
								m.agent_summary_none()
							) : (
								<>
									{m.agent_summary_selected({
										count: summary.count,
										names: summary.selected
											.map((choice) =>
												choice.available
													? choice.name
													: m.agent_option_unavailable({ name: choice.name }),
											)
											.join(", "),
									})}
									{summary.unavailable.length > 0 &&
										` · ${m.agent_summary_unavailable({ count: summary.unavailable.length })}`}
								</>
							)}
						</span>
					</div>
				))}
				<div className="contents">
					<span className="text-muted-foreground">{m.agent_personal()}</span>
					<span>
						{policy.personal
							? m.agent_summary_personal_allowed()
							: m.agent_summary_personal_denied()}
					</span>
				</div>
			</div>
		</div>
	);
}

function EnablePersonalDialog({ agents }: { agents: Listed[] }) {
	const router = useRouter();
	const [open, setOpen] = useState(false);
	const [selected, setSelected] = useState<string[]>([]);
	const [busy, setBusy] = useState(false);
	const [failed, setFailed] = useState<{ id: string; code: string }[]>([]);
	const [error, setError] = useState("");

	function show() {
		setSelected(
			agents
				.filter((agent) => !agent.toolPolicy?.personal)
				.map((agent) => agent.id),
		);
		setFailed([]);
		setError("");
		setOpen(true);
	}

	async function submit() {
		setBusy(true);
		setError("");
		try {
			const result = await ok(
				api().api.agents.personal.post({ ids: selected }),
			);
			setFailed(result.failed);
			await router.invalidate();
			if (!result.failed.length) setOpen(false);
		} catch (e) {
			setError(errorText(e));
		} finally {
			setBusy(false);
		}
	}

	const reason = (code: string) =>
		code === "not_found"
			? m.agent_personal_failed_not_found()
			: m.agent_personal_failed_invalid();

	return (
		<>
			<Button variant="outline" onClick={show}>
				{m.agent_personal_bulk_action()}
			</Button>
			<Dialog
				open={open}
				onOpenChange={(next) => {
					if (!busy) setOpen(next);
				}}
			>
				<DialogContent className="sm:max-w-lg">
					<DialogHeader>
						<DialogTitle>{m.agent_personal_bulk_title()}</DialogTitle>
						<DialogDescription>
							{m.agent_personal_bulk_description()}
						</DialogDescription>
					</DialogHeader>
					<FieldSet>
						<FieldLegend variant="label">
							{m.agent_personal_bulk_select()}
						</FieldLegend>
						<FieldGroup className="gap-3">
							{agents.map((agent) => {
								const checkboxId = `personal-${agent.id}`;
								return (
									<Field
										key={agent.id}
										orientation="horizontal"
										data-disabled={busy || undefined}
									>
										<Checkbox
											id={checkboxId}
											checked={selected.includes(agent.id)}
											disabled={busy}
											onCheckedChange={(checked) =>
												setSelected(
													checked
														? [...new Set([...selected, agent.id])]
														: selected.filter((id) => id !== agent.id),
												)
											}
										/>
										<FieldLabel
											htmlFor={checkboxId}
											className="flex-col items-start gap-0.5 font-normal"
										>
											<span>
												{agent.definition.name}{" "}
												<span className="font-mono text-xs text-muted-foreground">
													{agent.id}
												</span>
											</span>
											{agent.toolPolicy?.personal && (
												<span className="text-xs text-muted-foreground">
													{m.agent_summary_personal_allowed()}
												</span>
											)}
										</FieldLabel>
									</Field>
								);
							})}
						</FieldGroup>
					</FieldSet>
					{failed.length > 0 && (
						<Alert variant="destructive">
							<AlertDescription>
								<p>{m.agent_personal_bulk_failed()}</p>
								<ul className="flex flex-col gap-1">
									{failed.map((failure) => (
										<li key={failure.id}>
											{m.agent_personal_failed_item({
												id: failure.id,
												reason: reason(failure.code),
											})}
										</li>
									))}
								</ul>
							</AlertDescription>
						</Alert>
					)}
					{error && (
						<Alert variant="destructive">
							<AlertDescription>{error}</AlertDescription>
						</Alert>
					)}
					<DialogFooter>
						<Button
							type="button"
							variant="outline"
							disabled={busy}
							onClick={() => setOpen(false)}
						>
							{m.cancel()}
						</Button>
						<Button
							type="button"
							disabled={busy || selected.length === 0}
							onClick={() => void submit()}
						>
							{m.agent_personal_bulk_submit()}
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</>
	);
}

function SwitchField({
	id,
	label,
	hint,
	errors,
	invalid,
	checked,
	onChange,
}: {
	id: string;
	label: string;
	hint?: string;
	errors?: Array<{ message?: string } | undefined>;
	invalid?: boolean;
	checked: boolean;
	onChange: (on: boolean) => void;
}) {
	return (
		<Field orientation="horizontal" data-invalid={invalid || undefined}>
			<FieldContent>
				<FieldLabel htmlFor={id}>{label}</FieldLabel>
				{hint && <FieldDescription>{hint}</FieldDescription>}
				<FieldError errors={errors} />
			</FieldContent>
			<Switch
				id={id}
				checked={checked}
				onCheckedChange={onChange}
				aria-invalid={invalid || undefined}
			/>
		</Field>
	);
}
