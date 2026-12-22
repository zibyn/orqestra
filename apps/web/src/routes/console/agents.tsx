import {
	type AgentDefinitionInput,
	slugify,
	toolRef,
} from "@orqestra/agents/shared";
import type { SaveErrors } from "@orqestra/api";
import { mcpServerOf, mcpToolRef, toolName } from "@orqestra/tools/shared";
import { useForm, useSelector } from "@tanstack/react-form";
import { createFileRoute, useRouter } from "@tanstack/react-router";
import { PlusIcon, TriangleAlertIcon } from "lucide-react";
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
	const { agents, availableTools, availableSkills } = Route.useLoaderData();
	const sheet = useSheet<Listed | undefined>();

	return (
		<ConsolePage
			title={m.console_agents()}
			description={m.console_agents_hint()}
			action={
				<Button onClick={() => sheet.show(undefined)}>
					<PlusIcon data-icon="inline-start" />
					{m.new_agent()}
				</Button>
			}
		>
			<ItemList>
				{agents.map((agent) => (
					<AgentItem
						key={agent.id}
						agent={agent}
						availableTools={availableTools}
						availableSkills={availableSkills}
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
	availableSkills,
	onEdit,
}: {
	agent: Listed;
	availableTools: Data["availableTools"];
	availableSkills: Data["availableSkills"];
	onEdit: () => void;
}) {
	const router = useRouter();
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const [confirming, setConfirming] = useState(false);
	const def = agent.definition;
	// no `tools` means every available one, so only named Tools can be missing
	const missingTools = (def.tools ?? []).filter(
		(t) => !availableTools.includes(t),
	);

	const issues = [
		...missingTools.map((tool) => {
			const server = mcpServerOf(tool);
			return server
				? m.mcp_server_unavailable({ server })
				: m.tool_unavailable({ tool });
		}),
		...(def.skills ?? [])
			.filter((skill) => !availableSkills.includes(skill))
			.map((skill) => m.skill_unavailable({ skill })),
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

const empty: AgentDefinitionInput = {
	name: "",
	description: "",
	instructions: "",
	pickable: true,
	default: false,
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
		tools: z.union([z.array(toolRef), z.undefined()]),
		skills: z.union([z.array(z.string()), z.undefined()]),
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
	const { mcpServers, skills, availableSkills, availableTools, models } =
		Route.useLoaderData();
	const initial = agent?.definition ?? empty;
	const [idEdited, setIdEdited] = useState(false);
	const [preview, setPreview] = useState(false);
	const form = useForm({
		defaultValues: {
			id: agent?.id ?? "",
			name: initial.name,
			description: initial.description,
			instructions: initial.instructions,
			tools: initial.tools,
			skills: initial.skills,
			model: initial.model,
			thinking: initial.thinking,
			pickable: initial.pickable ?? true,
			default: initial.default ?? false,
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
	const toggle = <T,>(list: T[] | undefined, item: T, on: boolean) => {
		const next = on
			? [...(list ?? []), item]
			: (list ?? []).filter((x) => x !== item);
		return next.length ? next : undefined;
	};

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
					<form.Field name="tools">
						{(field) => {
							const isInvalid =
								field.state.meta.isTouched && !field.state.meta.isValid;
							const listedTools = field.state.value ?? [];
							return (
								<>
									<SwitchField
										id={fieldId("all-tools")}
										label={m.agent_all_tools()}
										hint={m.agent_all_tools_hint()}
										errors={
											field.state.value === undefined
												? field.state.meta.errors
												: undefined
										}
										invalid={
											field.state.value === undefined ? isInvalid : undefined
										}
										checked={field.state.value === undefined}
										onChange={(all) =>
											field.handleChange(all ? undefined : availableTools)
										}
									/>
									{field.state.value !== undefined && (
										<Toggles
											label={m.agent_tools()}
											errors={field.state.meta.errors}
											invalid={isInvalid}
											items={[
												...toolName.options.map((t) => ({
													value: t,
													label: t,
												})),
												...mcpServers.map((s) => ({
													value: mcpToolRef(s.id),
													label: m.mcp_server_tool({ name: s.name }),
												})),
											]}
											checked={listedTools}
											onToggle={(tool, on) =>
												field.handleChange(
													on
														? [...listedTools, tool]
														: listedTools.filter((t) => t !== tool),
												)
											}
											idPrefix={fieldId("tool")}
										/>
									)}
								</>
							);
						}}
					</form.Field>
					<form.Field name="skills">
						{(field) => {
							const isInvalid =
								field.state.meta.isTouched && !field.state.meta.isValid;
							const selected = field.state.value ?? [];
							// a Skill deleted meanwhile stays listed, so the Admin can see and drop it
							const skillChoices = [
								...skills,
								...selected.filter((name) => !skills.includes(name)),
							];
							return (
								<Toggles
									label={m.agent_skills()}
									hint={m.agent_skills_hint()}
									errors={field.state.meta.errors}
									invalid={isInvalid}
									items={skillChoices.map((name) => ({
										value: name,
										label: availableSkills.includes(name)
											? name
											: m.skill_unavailable_label({ name }),
									}))}
									checked={selected}
									onToggle={(name, on) =>
										field.handleChange(toggle(selected, name, on))
									}
									idPrefix={fieldId("skill")}
								/>
							);
						}}
					</form.Field>
				</FieldSet>
				<FieldSeparator />
				<FieldSet>
					<FieldLegend>{m.agent_delegation()}</FieldLegend>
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
												{ value: INHERIT, label: m.agent_model_inherit() },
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

function Toggles<T extends string>({
	label,
	hint,
	errors,
	invalid,
	items,
	checked,
	onToggle,
	idPrefix,
}: {
	label: string;
	hint?: string;
	errors?: Array<{ message?: string } | undefined>;
	invalid?: boolean;
	items: { value: T; label: string }[];
	checked: readonly T[];
	onToggle: (value: T, on: boolean) => void;
	idPrefix: string;
}) {
	return (
		<FieldSet className="gap-3">
			<FieldLegend variant="label" className="mb-0">
				{label}
			</FieldLegend>
			{hint && <FieldDescription>{hint}</FieldDescription>}
			{items.length > 0 && (
				<div className="grid max-h-72 gap-3 overflow-y-auto rounded-lg border p-3 @md:grid-cols-2 @xl:grid-cols-3">
					{items.map((item) => (
						<Field
							key={item.value}
							orientation="horizontal"
							data-invalid={invalid || undefined}
						>
							<Switch
								id={`${idPrefix}-${item.value}`}
								checked={checked.includes(item.value)}
								onCheckedChange={(on) => onToggle(item.value, on)}
								aria-invalid={invalid || undefined}
							/>
							<FieldLabel
								htmlFor={`${idPrefix}-${item.value}`}
								className="font-normal"
							>
								{item.label}
							</FieldLabel>
						</Field>
					))}
				</div>
			)}
			{errors && errors.length > 0 && (
				<Field data-invalid={invalid || undefined}>
					<FieldError errors={errors} />
				</Field>
			)}
		</FieldSet>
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
