import { useForm, useSelector } from "@tanstack/react-form";
import {
	BotIcon,
	ChevronDownIcon,
	PlusIcon,
	UsersIcon,
	XIcon,
} from "lucide-react";
import { type ReactNode, useState } from "react";
import { z } from "zod";
import { MarkdownEditor } from "#/components/MarkdownEditor";
import { Alert, AlertDescription } from "#/components/ui/alert";
import { Avatar, AvatarFallback } from "#/components/ui/avatar";
import { Button } from "#/components/ui/button";
import { Checkbox } from "#/components/ui/checkbox";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "#/components/ui/collapsible";
import {
	Command,
	CommandEmpty,
	CommandInput,
	CommandItem,
	CommandList,
} from "#/components/ui/command";
import {
	DropdownMenu,
	DropdownMenuCheckboxItem,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuTrigger,
} from "#/components/ui/dropdown-menu";
import {
	Field,
	FieldContent,
	FieldDescription,
	FieldError,
	FieldGroup,
	FieldLabel,
	FieldLegend,
	FieldSet,
} from "#/components/ui/field";
import { Input } from "#/components/ui/input";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "#/components/ui/popover";
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/components/ui/select";
import { Separator } from "#/components/ui/separator";
import { Spinner } from "#/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "#/components/ui/toggle-group";
import { api, ok } from "#/lib/api";
import { type FormError, formErrorMessage } from "#/lib/form-errors";
import { fieldErrorKeys } from "#/lib/issue-editor";
import {
	dueDateParam,
	fieldMissing,
	fieldTypeLabels,
	type IssueListSummary,
	type IssuePriority,
	type IssueTemplate,
	type IssueType,
	issueErrorText,
	issueFieldParams,
	memberLabel,
	NO_LEAD,
	NO_TEMPLATE,
	priorityLabels,
	type TypeField,
	type TypeFields,
	templateFormPrefill,
	typeLabel,
	type WorkspaceMember,
	type WorkspaceStatus,
} from "#/lib/issues";
import { cn } from "#/lib/utils";
import { m } from "#/paraglide/messages";

/** The inputs of one Issue Type's custom Fields, shared by creation and the detail rail. */
export function IssueFieldInputs({
	fields,
	values,
	members,
	disabled,
	compact,
	errors,
	onChange,
}: {
	fields: TypeField[];
	values: Record<string, unknown>;
	members: WorkspaceMember[];
	disabled?: boolean;
	/** Compact horizontal property rows for the detail rail and Create issue modal instead of stacked fields with type hints. */
	compact?: boolean;
	/** Inline validation messages by Field key. */
	errors?: Record<string, string>;
	onChange: (key: string, value: unknown) => void;
}) {
	if (!fields.length)
		return compact ? null : (
			<FieldDescription>{m.issue_custom_fields_none()}</FieldDescription>
		);
	return (
		<FieldGroup className={compact ? "gap-2" : "gap-3"}>
			{fields.map((field) => {
				const id = `issue-field-${field.id}`;
				return (
					<IssueField
						key={field.id}
						id={id}
						labelId={`${id}-label`}
						field={field}
						value={values[field.key]}
						error={errors?.[field.key]}
						members={members}
						disabled={disabled}
						compact={compact}
						onChange={(value) => onChange(field.key, value)}
					/>
				);
			})}
		</FieldGroup>
	);
}

function IssueField({
	field,
	id,
	labelId,
	value,
	error,
	members,
	disabled,
	compact,
	onChange,
}: {
	field: TypeField;
	id: string;
	labelId: string;
	value: unknown;
	error?: string;
	members: WorkspaceMember[];
	disabled?: boolean;
	compact?: boolean;
	onChange: (value: unknown) => void;
}) {
	if (field.type === "checkbox")
		return (
			<Field
				orientation="horizontal"
				data-invalid={error ? true : undefined}
				data-disabled={disabled || undefined}
				className={compact ? "gap-2" : undefined}
			>
				<FieldContent>
					<FieldLabel
						id={labelId}
						htmlFor={id}
						className={
							compact ? "w-16 flex-none! text-muted-foreground" : undefined
						}
					>
						{field.name}
						{field.required && <span className="text-destructive"> *</span>}
					</FieldLabel>
					{!compact && (
						<FieldDescription>{fieldTypeLabels[field.type]()}</FieldDescription>
					)}
					{error && (
						<FieldError className={compact ? "text-xs" : undefined}>
							{error}
						</FieldError>
					)}
				</FieldContent>
				<FieldInput
					id={id}
					field={field}
					value={value}
					members={members}
					disabled={disabled}
					compact={compact}
					invalid={Boolean(error)}
					onChange={onChange}
				/>
			</Field>
		);
	if (compact)
		return (
			<Field
				data-invalid={error ? true : undefined}
				data-disabled={disabled || undefined}
				className="gap-1"
			>
				<div className="flex items-center gap-2">
					<FieldLabel
						id={labelId}
						htmlFor={field.type === "multi_select" ? undefined : id}
						className="w-16 shrink-0 flex-none! text-muted-foreground"
					>
						{field.name}
						{field.required && <span className="text-destructive"> *</span>}
					</FieldLabel>
					<FieldInput
						id={id}
						field={field}
						value={value}
						members={members}
						disabled={disabled}
						compact
						invalid={Boolean(error)}
						onChange={onChange}
					/>
				</div>
				{error && (
					<FieldError className="pl-[4.5rem] text-xs">{error}</FieldError>
				)}
			</Field>
		);
	return (
		<Field
			data-invalid={error ? true : undefined}
			data-disabled={disabled || undefined}
			className="gap-1.5"
		>
			<FieldLabel
				id={labelId}
				htmlFor={field.type === "multi_select" ? undefined : id}
			>
				{field.name}
				{field.required && <span className="text-destructive"> *</span>}
			</FieldLabel>
			<FieldDescription>{fieldTypeLabels[field.type]()}</FieldDescription>
			<FieldInput
				id={id}
				field={field}
				value={value}
				members={members}
				disabled={disabled}
				invalid={Boolean(error)}
				onChange={onChange}
			/>
			{error && <FieldError>{error}</FieldError>}
		</Field>
	);
}

function FieldInput({
	id,
	field,
	value,
	members,
	disabled,
	compact,
	invalid,
	onChange,
}: {
	id: string;
	field: TypeField;
	value: unknown;
	members: WorkspaceMember[];
	disabled?: boolean;
	compact?: boolean;
	invalid?: boolean;
	onChange: (value: unknown) => void;
}) {
	if (field.type === "checkbox")
		return (
			<Checkbox
				id={id}
				checked={value === true}
				disabled={disabled}
				aria-invalid={invalid || undefined}
				onCheckedChange={(checked) => onChange(checked === true)}
			/>
		);
	if (field.type === "select")
		return (
			<Select
				items={field.options.map((option) => ({
					value: option.id,
					label: option.label,
				}))}
				value={typeof value === "string" && value ? value : null}
				onValueChange={(next) => onChange(next ?? "")}
			>
				<SelectTrigger
					id={id}
					disabled={disabled}
					aria-invalid={invalid || undefined}
					size={compact ? "sm" : "default"}
					className={compact ? "min-w-0 flex-1" : undefined}
				>
					<SelectValue placeholder={m.field_type_select()} />
				</SelectTrigger>
				<SelectContent>
					<SelectGroup>
						{field.options.map((option) => (
							<SelectItem key={option.id} value={option.id}>
								{option.label}
							</SelectItem>
						))}
					</SelectGroup>
				</SelectContent>
			</Select>
		);
	if (field.type === "multi_select") {
		const picked = Array.isArray(value) ? (value as string[]) : [];
		return (
			<ToggleGroup
				multiple
				aria-labelledby={`${id}-label`}
				aria-invalid={invalid || undefined}
				variant="outline"
				size="sm"
				spacing={compact ? 1 : 2}
				value={picked}
				disabled={disabled}
				onValueChange={(next) => onChange(next)}
				className={cn("flex-wrap", compact && "min-w-0 flex-1")}
			>
				{field.options.map((option) => (
					<ToggleGroupItem key={option.id} value={option.id} size="sm">
						{option.label}
					</ToggleGroupItem>
				))}
			</ToggleGroup>
		);
	}
	if (field.type === "person")
		return (
			<Select
				items={members.map((member) => ({
					value: `${member.actorKind}:${member.actorId}`,
					label: memberLabel(member),
				}))}
				value={typeof value === "string" && value ? value : null}
				onValueChange={(next) => onChange(next ?? "")}
			>
				<SelectTrigger
					id={id}
					disabled={disabled}
					aria-invalid={invalid || undefined}
					size={compact ? "sm" : "default"}
					className={compact ? "min-w-0 flex-1" : undefined}
				>
					<SelectValue placeholder={m.field_type_person()} />
				</SelectTrigger>
				<SelectContent>
					<SelectGroup>
						{members.map((member) => (
							<SelectItem
								key={`${member.actorKind}:${member.actorId}`}
								value={`${member.actorKind}:${member.actorId}`}
							>
								{memberLabel(member)}
							</SelectItem>
						))}
					</SelectGroup>
				</SelectContent>
			</Select>
		);
	if (field.type === "date")
		return (
			<Input
				id={id}
				type="date"
				disabled={disabled}
				aria-invalid={invalid || undefined}
				className={compact ? "h-8 min-w-0 flex-1" : undefined}
				value={typeof value === "string" ? value : ""}
				onChange={(event) => onChange(event.currentTarget.value)}
			/>
		);
	return (
		<Input
			id={id}
			type={
				field.type === "number"
					? "number"
					: field.type === "url"
						? "url"
						: "text"
			}
			disabled={disabled}
			aria-invalid={invalid || undefined}
			className={compact ? "h-8 min-w-0 flex-1" : undefined}
			value={value === undefined || value === null ? "" : String(value)}
			onChange={(event) => onChange(event.currentTarget.value)}
		/>
	);
}

function defaultStatusId(statuses: WorkspaceStatus[]) {
	return (
		statuses.find((status) => status.type === "todo")?.id ??
		statuses[0]?.id ??
		""
	);
}

const memberKey = (member: WorkspaceMember) =>
	`${member.actorKind}:${member.actorId}`;

function memberInitial(member: WorkspaceMember) {
	return memberLabel(member).trim().charAt(0).toUpperCase() || "?";
}

const pillTriggerClass =
	"h-7 gap-1 rounded-full border-input px-2.5 py-0 text-xs shadow-none data-[size=sm]:h-7";
const pillLabelClass = "text-muted-foreground";

/** A Field's internal form slot: the server-assigned id is path-safe for TanStack Form. */
const fieldSlot = (field: TypeField) => field.id;

/** Stored Field values keyed by Field key, translated to internal form slots. */
function slotFormValues(
	fields: TypeField[],
	values: Record<string, unknown>,
): Record<string, unknown> {
	const slots: Record<string, unknown> = {};
	for (const field of fields)
		if (Object.hasOwn(values, field.key))
			slots[fieldSlot(field)] = values[field.key];
	return slots;
}

/** Internal form slot values, translated back to the Field keys the api takes. */
function keyedFieldValues(
	fields: TypeField[],
	slots: Record<string, unknown>,
): Record<string, unknown> {
	const values: Record<string, unknown> = {};
	for (const field of fields)
		if (Object.hasOwn(slots, fieldSlot(field)))
			values[field.key] = slots[fieldSlot(field)];
	return values;
}

/** The form rules: a trimmed title, a Type and Status, a date or empty due date, and required custom Fields of the picked Type. */
function issueSchema(typeFields: TypeFields) {
	return z
		.object({
			title: z
				.string()
				.trim()
				.min(1, m.issue_title_required())
				.max(200, m.issue_error_too_long()),
			body: z.string(),
			typeId: z.string().min(1, m.issue_error_required()),
			statusId: z.string().min(1, m.issue_error_required()),
			priority: z.enum(["low", "normal", "high", "urgent"]),
			due: z.string().refine((value) => {
				if (!value) return true;
				if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
				const date = new Date(`${value}T00:00:00Z`);
				return (
					!Number.isNaN(date.getTime()) &&
					date.toISOString().slice(0, 10) === value
				);
			}, m.issue_error_invalid_due_at()),
			parentId: z.string().nullable(),
			leadUserId: z.string().nullable(),
			templateId: z.string().nullable(),
			participantKeys: z.array(z.string()),
			values: z.record(z.string(), z.unknown()),
		})
		.superRefine((value, ctx) => {
			for (const field of typeFields[value.typeId] ?? []) {
				const fieldValue = value.values[fieldSlot(field)];
				if (
					field.type === "multi_select" &&
					fieldValue !== undefined &&
					fieldValue !== null &&
					!Array.isArray(fieldValue)
				) {
					ctx.addIssue({
						code: "custom",
						path: ["values", fieldSlot(field)],
						message: m.field_error_invalid(),
					});
					continue;
				}
				if (field.required && fieldMissing(field.type, fieldValue))
					ctx.addIssue({
						code: "custom",
						path: ["values", fieldSlot(field)],
						message: m.field_error_required(),
					});
			}
		});
}

/** The validation messages of a form Field as one text, or undefined when it has none. */
function fieldErrorText(errors: readonly unknown[]) {
	const messages = errors
		.map(formErrorMessage)
		.filter((message): message is string => Boolean(message));
	return messages.length ? messages.join(" ") : undefined;
}

export type IssueChoice = Pick<IssueListSummary, "id" | "number" | "title">;

/** A searchable picker over the Workspace's loaded Issues. */
export function IssuePicker({
	issues,
	excludeId,
	value,
	onSelect,
	triggerContent,
	triggerLabel,
	triggerClassName,
	triggerVariant = "outline",
	align = "start",
	className,
}: {
	issues: IssueChoice[];
	excludeId?: string;
	value: string | null;
	onSelect: (issueId: string) => void;
	triggerContent: ReactNode;
	triggerLabel: string;
	triggerClassName?: string;
	triggerVariant?: "outline" | "ghost";
	align?: "start" | "end";
	className?: string;
}) {
	const [open, setOpen] = useState(false);
	const [query, setQuery] = useState("");
	const needle = query.trim().toLowerCase();
	const options = issues
		.filter((issue) => issue.id !== excludeId)
		.filter(
			(issue) =>
				!needle ||
				`#${issue.number} ${issue.title}`.toLowerCase().includes(needle),
		)
		.sort((a, b) => a.number - b.number);

	function select(issueId: string) {
		onSelect(issueId);
		setOpen(false);
		setQuery("");
	}

	return (
		<div className={className}>
			<Popover
				open={open}
				onOpenChange={(next) => {
					setOpen(next);
					if (next) setQuery("");
				}}
			>
				<PopoverTrigger
					render={
						<Button
							type="button"
							variant={triggerVariant}
							size="sm"
							aria-label={triggerLabel}
							className={triggerClassName}
						/>
					}
				>
					{triggerContent}
				</PopoverTrigger>
				<PopoverContent
					align={align}
					sideOffset={4}
					className="w-72 max-w-[min(20rem,calc(100vw-2rem))] gap-0 p-0"
				>
					<Command shouldFilter={false} label={triggerLabel}>
						<CommandInput
							autoFocus
							aria-label={m.issue_parent_search()}
							placeholder={m.issue_parent_search()}
							value={query}
							onValueChange={setQuery}
						/>
						<CommandList>
							<CommandEmpty>{m.issue_parent_none()}</CommandEmpty>
							{options.map((issue) => (
								<CommandItem
									key={issue.id}
									value={`#${issue.number} ${issue.title}`}
									data-checked={issue.id === value || undefined}
									className={cn(issue.id === value && "bg-muted")}
									onSelect={() => select(issue.id)}
								>
									<span className="shrink-0 text-muted-foreground tabular-nums">
										#{issue.number}
									</span>
									<span className="truncate">{issue.title}</span>
								</CommandItem>
							))}
						</CommandList>
						<p className="px-3 pb-2 text-[11px] text-muted-foreground">
							{m.issue_parent_picker_hint()}
						</p>
					</Command>
				</PopoverContent>
			</Popover>
		</div>
	);
}

export type InitialIssueParent = {
	id: string;
	number: number;
	title: string;
	typeId: string;
	priority: IssuePriority;
};

/** The compact Create issue composer: borderless title, Markdown description, property pills, Fields and footer. */
export function IssueForm({
	workspaceId,
	types,
	statuses,
	typeFields,
	members,
	issues,
	currentUserId,
	templates = [],
	initialParent,
	stayOpenOnCreate = false,
	onCreated,
}: {
	workspaceId: string;
	types: IssueType[];
	statuses: WorkspaceStatus[];
	typeFields: TypeFields;
	members: WorkspaceMember[];
	issues: IssueListSummary[];
	currentUserId: string;
	templates?: IssueTemplate[];
	initialParent?: InitialIssueParent;
	/** Keep the composer open and reset it after creating, for adding several sub-issues in a row. */
	stayOpenOnCreate?: boolean;
	onCreated: (issueId: string) => void;
}) {
	const initialType =
		types.find((type) => type.isDefault) ?? types[0] ?? undefined;
	const [typeTouched, setTypeTouched] = useState(false);
	const [priorityTouched, setPriorityTouched] = useState(false);
	const form = useForm({
		defaultValues: {
			title: "",
			body: "",
			typeId: initialParent?.typeId ?? initialType?.id ?? "",
			statusId: defaultStatusId(statuses),
			priority: (initialParent?.priority ?? "normal") as IssuePriority,
			due: "",
			parentId: initialParent?.id ?? (null as string | null),
			leadUserId: null as string | null,
			templateId: null as string | null,
			participantKeys: [] as string[],
			values: {} as Record<string, unknown>,
		},
		validators: { onSubmit: issueSchema(typeFields) },
		onSubmit: async ({ value, formApi }) => {
			const typeFieldsForType = typeFields[value.typeId] ?? [];
			try {
				const created = await ok(
					api()
						.api.workspaces({ id: workspaceId })
						.issues.post({
							typeId: value.typeId || undefined,
							title: value.title.trim(),
							body: value.body || undefined,
							statusId: value.statusId || undefined,
							priority: value.priority,
							parentId: value.parentId ?? undefined,
							dueAt: value.due ? dueDateParam(value.due) : undefined,
							participantIds: value.participantKeys.map((key) => {
								const [actorKind, ...id] = key.split(":");
								return {
									actorKind: actorKind as "user" | "agent",
									actorId: id.join(":"),
								};
							}),
							leadUserId: value.leadUserId ?? undefined,
							fields: typeFieldsForType.length
								? issueFieldParams(
										typeFieldsForType,
										keyedFieldValues(typeFieldsForType, value.values),
									)
								: undefined,
						}),
				);
				if (stayOpenOnCreate) {
					formApi.reset();
					setTypeTouched(false);
					setPriorityTouched(false);
					onCreated(created.issue.id);
					requestAnimationFrame(() =>
						document.getElementById("new-issue-title")?.focus(),
					);
				} else {
					onCreated(created.issue.id);
				}
			} catch (e) {
				const message = issueErrorText(e);
				const fieldErrors: Record<string, FormError> = {};
				for (const key of fieldErrorKeys(e)) {
					if (key === "title") fieldErrors.title = { message };
					else if (key === "dueAt") fieldErrors.due = { message };
					else if (
						key === "typeId" ||
						key === "statusId" ||
						key === "leadUserId" ||
						key === "parentId"
					)
						fieldErrors[key] = { message };
					else {
						const field = typeFieldsForType.find((item) => item.key === key);
						if (field) fieldErrors[`values.${fieldSlot(field)}`] = { message };
					}
				}
				formApi.setErrorMap({
					onSubmit: { form: { message }, fields: fieldErrors },
				});
			}
		},
		onSubmitInvalid: ({ formApi }) => {
			const values = formApi.state.values;
			const titleMissing = !values.title.trim();
			const missing = (typeFields[values.typeId] ?? []).filter(
				(field) =>
					field.required &&
					fieldMissing(field.type, values.values[fieldSlot(field)]),
			);
			const target = titleMissing
				? "new-issue-title"
				: missing.length
					? `issue-field-${missing[0].id}`
					: undefined;
			if (target) document.getElementById(target)?.focus();
		},
	});
	const isSubmitting = useSelector(form.store, (state) => state.isSubmitting);
	const formError = useSelector(form.store, (state) =>
		formErrorMessage(state.errorMap.onSubmit),
	);
	const typeId = useSelector(form.store, (state) => state.values.typeId);

	const fields = typeFields[typeId] ?? [];
	const requiredFields = fields.filter((field) => field.required);
	const optionalFields = fields.filter((field) => !field.required);
	const others = members.filter(
		(member) =>
			!(member.actorKind === "user" && member.actorId === currentUserId),
	);
	const userMembers = members.filter((member) => member.actorKind === "user");

	const orderedTemplates = [...templates].sort(
		(a, b) => a.position - b.position,
	);

	function chooseTemplate(id: string) {
		const template =
			id === NO_TEMPLATE ? null : templates.find((item) => item.id === id);
		if (id !== NO_TEMPLATE && !template) return;
		const defaultTypeId = initialParent?.typeId ?? initialType?.id ?? "";
		const defaultPriority = initialParent?.priority ?? "normal";
		const prefill = templateFormPrefill(template ?? null, {
			defaultTypeId,
			defaultStatusId: defaultStatusId(statuses),
			defaultPriority,
			types,
			statuses,
			typeFields,
		});
		form.setFieldValue("templateId", prefill.templateId);
		form.setFieldValue("typeId", prefill.typeId);
		form.setFieldValue("statusId", prefill.statusId);
		form.setFieldValue("priority", prefill.priority);
		form.setFieldValue("body", prefill.body);
		form.setFieldValue(
			"values",
			slotFormValues(typeFields[prefill.typeId] ?? [], prefill.values),
		);
		setTypeTouched(
			prefill.templateId !== null && template?.typeId === prefill.typeId,
		);
		setPriorityTouched(
			prefill.templateId !== null && template?.priority === prefill.priority,
		);
		form.setErrorMap({ onSubmit: { fields: {} } });
	}

	function chooseParent(nextParentId: string) {
		const parent =
			issues.find((issue) => issue.id === nextParentId) ??
			(initialParent?.id === nextParentId ? initialParent : undefined);
		form.setFieldValue("parentId", nextParentId);
		if (!parent) return;
		if (!typeTouched) {
			form.setFieldValue("typeId", parent.typeId);
			form.setFieldValue("values", {});
			form.setErrorMap({ onSubmit: { fields: {} } });
		}
		if (!priorityTouched) form.setFieldValue("priority", parent.priority);
	}

	function submitOnModifierEnter(event: React.KeyboardEvent<HTMLFormElement>) {
		if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
			event.preventDefault();
			event.currentTarget.requestSubmit();
		}
	}

	function issueFieldInput(field: TypeField) {
		const id = `issue-field-${field.id}`;
		return (
			<form.Field
				key={field.id}
				name={`values.${fieldSlot(field)}` as `values.${string}`}
			>
				{(formField) => {
					const isInvalid =
						formField.state.meta.isTouched && !formField.state.meta.isValid;
					return (
						<IssueField
							compact
							field={field}
							id={id}
							labelId={`${id}-label`}
							value={formField.state.value}
							error={
								isInvalid
									? fieldErrorText(formField.state.meta.errors)
									: undefined
							}
							members={members}
							onChange={(value) => formField.handleChange(value)}
						/>
					);
				}}
			</form.Field>
		);
	}

	return (
		<form
			onSubmit={(event) => {
				event.preventDefault();
				if (!form.state.isSubmitting) void form.handleSubmit();
			}}
			onKeyDown={submitOnModifierEnter}
			className="flex flex-col"
		>
			<FieldGroup className="gap-3">
				{orderedTemplates.length > 0 && (
					<form.Field name="templateId">
						{(formField) => (
							<div className="flex items-center gap-2">
								<span className="text-xs text-muted-foreground">
									{m.issue_template_start()}
								</span>
								<Select
									items={[
										{ value: NO_TEMPLATE, label: m.issue_template_none() },
										...orderedTemplates.map((template) => ({
											value: template.id,
											label: template.name,
										})),
									]}
									value={formField.state.value ?? NO_TEMPLATE}
									onValueChange={(value) => {
										if (value) chooseTemplate(value);
									}}
								>
									<SelectTrigger
										aria-label={m.issue_template_start()}
										size="sm"
										className="h-7 min-w-0 max-w-64 text-xs"
									>
										<SelectValue />
									</SelectTrigger>
									<SelectContent>
										<SelectGroup>
											<SelectItem value={NO_TEMPLATE}>
												{m.issue_template_none()}
											</SelectItem>
											{orderedTemplates.map((template) => (
												<SelectItem key={template.id} value={template.id}>
													{template.name}
												</SelectItem>
											))}
										</SelectGroup>
									</SelectContent>
								</Select>
							</div>
						)}
					</form.Field>
				)}

				<form.Field name="title">
					{(formField) => {
						const isInvalid =
							formField.state.meta.isTouched && !formField.state.meta.isValid;
						return (
							<Field data-invalid={isInvalid} className="gap-1">
								<FieldLabel htmlFor="new-issue-title" className="sr-only">
									{m.issue_title()}
								</FieldLabel>
								<Input
									id="new-issue-title"
									name={formField.name}
									value={formField.state.value}
									maxLength={200}
									placeholder={m.issue_title()}
									aria-invalid={isInvalid}
									className="h-auto rounded-none border-0 bg-transparent px-0 py-0 text-xl font-semibold tracking-tight shadow-none focus-visible:border-transparent focus-visible:ring-0 aria-invalid:border-transparent aria-invalid:ring-0 md:text-xl"
									onBlur={formField.handleBlur}
									onChange={(event) =>
										formField.handleChange(event.currentTarget.value)
									}
								/>
								<FieldError errors={formField.state.meta.errors} />
							</Field>
						);
					}}
				</form.Field>

				<form.Field name="body">
					{(formField) => (
						<Field className="gap-1">
							<FieldLabel htmlFor="new-issue-body" className="sr-only">
								{m.issue_body()}
							</FieldLabel>
							<MarkdownEditor
								id="new-issue-body"
								value={formField.state.value}
								placeholder={m.issue_body_placeholder()}
								ariaLabel={m.issue_body()}
								rows={4}
								onChange={(value) => formField.handleChange(value)}
							/>
						</Field>
					)}
				</form.Field>

				<FieldSet className="m-0 flex flex-row flex-wrap items-center gap-1.5 border-0 p-0">
					<FieldLegend variant="label" className="sr-only">
						{m.issue_properties()}
					</FieldLegend>
					<form.Field name="typeId">
						{(formField) => {
							const isInvalid =
								formField.state.meta.isTouched && !formField.state.meta.isValid;
							return (
								<Select
									items={types.map((type) => ({
										value: type.id,
										label: typeLabel(type),
									}))}
									value={formField.state.value || null}
									onValueChange={(value) => {
										if (!value) return;
										formField.handleChange(value);
										setTypeTouched(true);
										form.setFieldValue("values", {});
										form.setErrorMap({ onSubmit: { fields: {} } });
									}}
								>
									<SelectTrigger
										aria-label={m.issue_type()}
										aria-invalid={isInvalid}
										size="sm"
										className={pillTriggerClass}
									>
										<span className={pillLabelClass}>{m.issue_type()}</span>
										<SelectValue />
									</SelectTrigger>
									<SelectContent>
										<SelectGroup>
											{types.map((type) => (
												<SelectItem key={type.id} value={type.id}>
													{typeLabel(type)}
												</SelectItem>
											))}
										</SelectGroup>
									</SelectContent>
								</Select>
							);
						}}
					</form.Field>

					<form.Field name="statusId">
						{(formField) => {
							const isInvalid =
								formField.state.meta.isTouched && !formField.state.meta.isValid;
							return (
								<Select
									items={statuses.map((status) => ({
										value: status.id,
										label: status.name,
									}))}
									value={formField.state.value || null}
									onValueChange={(value) => {
										if (value) formField.handleChange(value);
									}}
								>
									<SelectTrigger
										aria-label={m.issue_status()}
										aria-invalid={isInvalid}
										size="sm"
										className={pillTriggerClass}
									>
										<span className={pillLabelClass}>{m.issue_status()}</span>
										<SelectValue />
									</SelectTrigger>
									<SelectContent>
										<SelectGroup>
											{statuses.map((status) => (
												<SelectItem key={status.id} value={status.id}>
													{status.name}
												</SelectItem>
											))}
										</SelectGroup>
									</SelectContent>
								</Select>
							);
						}}
					</form.Field>

					<form.Field name="priority">
						{(formField) => {
							const isInvalid =
								formField.state.meta.isTouched && !formField.state.meta.isValid;
							return (
								<Select
									items={(Object.keys(priorityLabels) as IssuePriority[]).map(
										(value) => ({ value, label: priorityLabels[value]() }),
									)}
									value={formField.state.value}
									onValueChange={(value) => {
										if (!value) return;
										formField.handleChange(value as IssuePriority);
										setPriorityTouched(true);
									}}
								>
									<SelectTrigger
										aria-label={m.issue_priority()}
										aria-invalid={isInvalid}
										size="sm"
										className={pillTriggerClass}
									>
										<span className={pillLabelClass}>{m.issue_priority()}</span>
										<SelectValue />
									</SelectTrigger>
									<SelectContent>
										<SelectGroup>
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
							);
						}}
					</form.Field>

					<form.Field name="leadUserId">
						{(formField) => {
							const isInvalid =
								formField.state.meta.isTouched && !formField.state.meta.isValid;
							return (
								<Select
									items={[
										{ value: NO_LEAD, label: m.issue_lead_none() },
										...userMembers.map((member) => ({
											value: member.actorId,
											label: memberLabel(member),
										})),
									]}
									value={formField.state.value ?? NO_LEAD}
									onValueChange={(value) => {
										if (!value) return;
										formField.handleChange(value === NO_LEAD ? null : value);
									}}
								>
									<SelectTrigger
										aria-label={m.issue_lead()}
										aria-invalid={isInvalid}
										size="sm"
										className={pillTriggerClass}
									>
										<span className={pillLabelClass}>{m.issue_lead()}</span>
										<SelectValue />
									</SelectTrigger>
									<SelectContent>
										<SelectGroup>
											<SelectItem value={NO_LEAD}>
												{m.issue_lead_none()}
											</SelectItem>
											{userMembers.map((member) => (
												<SelectItem key={member.actorId} value={member.actorId}>
													{memberLabel(member)}
												</SelectItem>
											))}
										</SelectGroup>
									</SelectContent>
								</Select>
							);
						}}
					</form.Field>

					<form.Field name="due">
						{(formField) => {
							const isInvalid =
								formField.state.meta.isTouched && !formField.state.meta.isValid;
							return (
								<Field
									orientation="horizontal"
									data-invalid={isInvalid || undefined}
									className="w-auto flex-wrap gap-1.5"
								>
									<FieldLabel
										htmlFor="new-issue-due"
										className="flex-none! text-xs text-muted-foreground"
									>
										{m.issue_due()}
									</FieldLabel>
									<Input
										id="new-issue-due"
										name={formField.name}
										type="date"
										aria-label={m.issue_due()}
										aria-invalid={isInvalid}
										value={formField.state.value}
										onBlur={formField.handleBlur}
										onChange={(event) =>
											formField.handleChange(event.currentTarget.value)
										}
										className="h-7 w-36 px-2 text-xs"
									/>
									<FieldError
										errors={formField.state.meta.errors}
										className="basis-full text-xs"
									/>
								</Field>
							);
						}}
					</form.Field>

					<form.Field name="participantKeys">
						{(formField) => {
							const participantKeys = formField.state.value;
							return (
								<>
									{participantKeys.map((key) => {
										const member = others.find(
											(item) => memberKey(item) === key,
										);
										if (!member) return null;
										const name = memberLabel(member);
										return (
											<span
												key={key}
												className="inline-flex h-7 items-center gap-1 rounded-full border border-border bg-background pl-1 pr-1.5 text-xs"
											>
												<Avatar className="size-5">
													<AvatarFallback className="text-[10px]">
														{member.actorKind === "agent" ? (
															<BotIcon className="size-3" />
														) : (
															memberInitial(member)
														)}
													</AvatarFallback>
												</Avatar>
												<span className="max-w-32 truncate">{name}</span>
												<Button
													type="button"
													variant="ghost"
													size="icon-xs"
													className="rounded-full text-muted-foreground hover:text-foreground"
													aria-label={m.issue_participants_remove({ name })}
													onClick={() =>
														formField.handleChange(
															participantKeys.filter((item) => item !== key),
														)
													}
												>
													<XIcon />
												</Button>
											</span>
										);
									})}

									<DropdownMenu>
										<DropdownMenuTrigger
											render={
												<Button
													type="button"
													variant="outline"
													size="sm"
													aria-label={m.issue_participants()}
													className="h-7 gap-1 rounded-full px-2.5 text-xs font-normal shadow-xs"
												/>
											}
										>
											<UsersIcon data-icon="inline-start" />
											<span className={pillLabelClass}>
												{m.issue_participants()}
											</span>
											{participantKeys.length > 0 && (
												<span className="tabular-nums">
													{participantKeys.length}
												</span>
											)}
										</DropdownMenuTrigger>
										<DropdownMenuContent align="start" className="min-w-56">
											<DropdownMenuGroup>
												<DropdownMenuLabel>
													{m.issue_participants()}
												</DropdownMenuLabel>
												{others.length === 0 ? (
													<DropdownMenuItem disabled>
														{m.issue_participants_none()}
													</DropdownMenuItem>
												) : (
													others.map((member) => {
														const key = memberKey(member);
														return (
															<DropdownMenuCheckboxItem
																key={key}
																checked={participantKeys.includes(key)}
																closeOnClick={false}
																onCheckedChange={(checked) =>
																	formField.handleChange(
																		checked === true
																			? [...participantKeys, key]
																			: participantKeys.filter(
																					(item) => item !== key,
																				),
																	)
																}
															>
																{member.actorKind === "agent" && <BotIcon />}
																{memberLabel(member)}
															</DropdownMenuCheckboxItem>
														);
													})
												)}
											</DropdownMenuGroup>
										</DropdownMenuContent>
									</DropdownMenu>
								</>
							);
						}}
					</form.Field>

					<form.Field name="parentId">
						{(formField) => {
							const parentId = formField.state.value;
							const selectedParent = parentId
								? (issues.find((issue) => issue.id === parentId) ??
									(initialParent?.id === parentId ? initialParent : undefined))
								: undefined;
							return parentId && selectedParent ? (
								<span className="inline-flex h-7 items-center gap-1 rounded-full border border-input bg-background pl-2.5 pr-1 text-xs shadow-xs">
									<IssuePicker
										issues={issues}
										value={parentId}
										onSelect={chooseParent}
										triggerLabel={m.issue_parent_change()}
										triggerVariant="ghost"
										triggerClassName="h-6 gap-1 rounded-full px-0 text-xs font-normal shadow-none hover:bg-transparent"
										triggerContent={
											<>
												<span className={pillLabelClass}>
													{m.issue_parent()}
												</span>
												<span className="max-w-40 truncate">
													#{selectedParent.number} {selectedParent.title}
												</span>
											</>
										}
									/>
									<Button
										type="button"
										variant="ghost"
										size="icon-xs"
										className="rounded-full text-muted-foreground hover:text-foreground"
										aria-label={m.issue_parent_clear()}
										onClick={() => formField.handleChange(null)}
									>
										<XIcon />
									</Button>
								</span>
							) : (
								<IssuePicker
									issues={issues}
									value={null}
									onSelect={chooseParent}
									triggerLabel={m.issue_parent_add()}
									triggerVariant="outline"
									triggerClassName="h-7 gap-1 rounded-full px-2.5 text-xs font-normal shadow-xs"
									triggerContent={
										<span className={pillLabelClass}>{m.issue_parent()}</span>
									}
								/>
							);
						}}
					</form.Field>
				</FieldSet>

				{(requiredFields.length > 0 || optionalFields.length > 0) && (
					<FieldGroup className="gap-2">
						{requiredFields.length > 0 && (
							<FieldGroup className="gap-2">
								{requiredFields.map(issueFieldInput)}
							</FieldGroup>
						)}
						{optionalFields.length > 0 && (
							<Collapsible key={typeId}>
								<CollapsibleTrigger
									render={
										<Button
											type="button"
											variant="ghost"
											size="sm"
											className="group h-7 w-fit gap-1 px-2 text-xs text-muted-foreground"
										/>
									}
								>
									<ChevronDownIcon
										data-icon="inline-start"
										className="transition-transform group-data-[panel-open]:rotate-180"
									/>
									{m.issue_more_fields()}
								</CollapsibleTrigger>
								<CollapsibleContent className="pt-2" keepMounted>
									<FieldGroup className="gap-2">
										{optionalFields.map(issueFieldInput)}
									</FieldGroup>
								</CollapsibleContent>
							</Collapsible>
						)}
					</FieldGroup>
				)}

				<Separator />
				<div className="flex flex-wrap items-center gap-3">
					{formError && (
						<Alert variant="destructive" className="mr-auto w-auto px-3 py-2">
							<AlertDescription>{formError}</AlertDescription>
						</Alert>
					)}
					<span className="ml-auto text-xs text-muted-foreground">
						{m.issue_create_hint()}
					</span>
					<Button
						type="submit"
						size="sm"
						disabled={isSubmitting || !types.length}
					>
						{isSubmitting ? (
							<Spinner data-icon="inline-start" />
						) : (
							<PlusIcon data-icon="inline-start" />
						)}
						{m.issue_create()}
					</Button>
				</div>
			</FieldGroup>
		</form>
	);
}
