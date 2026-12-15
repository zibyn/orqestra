import {
	BotIcon,
	ChevronDownIcon,
	PlusIcon,
	UsersIcon,
	XIcon,
} from "lucide-react";
import { type ReactNode, useState } from "react";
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
	type ProjectMember,
	type ProjectStatus,
	priorityLabels,
	type TypeField,
	type TypeFields,
	templateFormPrefill,
	typeLabel,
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
	members: ProjectMember[];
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
				const labelId = `${id}-label`;
				const error = errors?.[field.key];
				if (field.type === "checkbox")
					return (
						<Field
							key={field.id}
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
										compact
											? "w-16 flex-none! text-muted-foreground"
											: undefined
									}
								>
									{field.name}
									{field.required && (
										<span className="text-destructive"> *</span>
									)}
								</FieldLabel>
								{!compact && (
									<FieldDescription>
										{fieldTypeLabels[field.type]()}
									</FieldDescription>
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
								value={values[field.key]}
								members={members}
								disabled={disabled}
								compact={compact}
								onChange={(value) => onChange(field.key, value)}
							/>
						</Field>
					);
				if (compact)
					return (
						<Field
							key={field.id}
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
									{field.required && (
										<span className="text-destructive"> *</span>
									)}
								</FieldLabel>
								<FieldInput
									id={id}
									field={field}
									value={values[field.key]}
									members={members}
									disabled={disabled}
									compact
									onChange={(value) => onChange(field.key, value)}
								/>
							</div>
							{error && (
								<FieldError className="pl-[4.5rem] text-xs">{error}</FieldError>
							)}
						</Field>
					);
				return (
					<Field
						key={field.id}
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
							value={values[field.key]}
							members={members}
							disabled={disabled}
							onChange={(value) => onChange(field.key, value)}
						/>
						{error && <FieldError>{error}</FieldError>}
					</Field>
				);
			})}
		</FieldGroup>
	);
}

function FieldInput({
	id,
	field,
	value,
	members,
	disabled,
	compact,
	onChange,
}: {
	id: string;
	field: TypeField;
	value: unknown;
	members: ProjectMember[];
	disabled?: boolean;
	compact?: boolean;
	onChange: (value: unknown) => void;
}) {
	if (field.type === "checkbox")
		return (
			<Checkbox
				id={id}
				checked={value === true}
				disabled={disabled}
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
			className={compact ? "h-8 min-w-0 flex-1" : undefined}
			value={value === undefined || value === null ? "" : String(value)}
			onChange={(event) => onChange(event.currentTarget.value)}
		/>
	);
}

function defaultStatusId(statuses: ProjectStatus[]) {
	return (
		statuses.find((status) => status.type === "todo")?.id ??
		statuses[0]?.id ??
		""
	);
}

const memberKey = (member: ProjectMember) =>
	`${member.actorKind}:${member.actorId}`;

function memberInitial(member: ProjectMember) {
	return memberLabel(member).trim().charAt(0).toUpperCase() || "?";
}

const pillTriggerClass =
	"h-7 gap-1 rounded-full border-input px-2.5 py-0 text-xs shadow-none data-[size=sm]:h-7";
const pillLabelClass = "text-muted-foreground";

export type IssueChoice = Pick<IssueListSummary, "id" | "number" | "title">;

/** A searchable picker over the Project's loaded Issues. */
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
	projectId,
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
	projectId: string;
	types: IssueType[];
	statuses: ProjectStatus[];
	typeFields: TypeFields;
	members: ProjectMember[];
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
	const [typeId, setTypeId] = useState(
		initialParent?.typeId ?? initialType?.id ?? "",
	);
	const [title, setTitle] = useState("");
	const [body, setBody] = useState("");
	const [statusId, setStatusId] = useState(defaultStatusId(statuses));
	const [priority, setPriority] = useState<IssuePriority>(
		initialParent?.priority ?? "normal",
	);
	const [due, setDue] = useState("");
	const [parentId, setParentId] = useState<string | null>(
		initialParent?.id ?? null,
	);
	const [leadUserId, setLeadUserId] = useState<string | null>(null);
	const [typeTouched, setTypeTouched] = useState(false);
	const [priorityTouched, setPriorityTouched] = useState(false);
	const [templateId, setTemplateId] = useState<string | null>(null);
	const [participantKeys, setParticipantKeys] = useState<string[]>([]);
	const [values, setValues] = useState<Record<string, unknown>>({});
	const [titleError, setTitleError] = useState("");
	const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState("");

	const fields = typeFields[typeId] ?? [];
	const selectedParent = parentId
		? (issues.find((issue) => issue.id === parentId) ??
			(initialParent?.id === parentId ? initialParent : undefined))
		: undefined;
	const requiredFields = fields.filter((field) => field.required);
	const optionalFields = fields.filter((field) => !field.required);
	const others = members.filter(
		(member) =>
			!(member.actorKind === "user" && member.actorId === currentUserId),
	);
	const userMembers = members.filter((member) => member.actorKind === "user");

	function changeField(key: string, value: unknown) {
		setValues((current) => ({ ...current, [key]: value }));
		setFieldErrors((current) => {
			if (!current[key]) return current;
			const next = { ...current };
			delete next[key];
			return next;
		});
	}

	function toggleParticipant(key: string, picked: boolean) {
		setParticipantKeys((current) =>
			picked ? [...current, key] : current.filter((item) => item !== key),
		);
	}

	function resetForm() {
		setTypeId(initialParent?.typeId ?? initialType?.id ?? "");
		setTitle("");
		setBody("");
		setStatusId(defaultStatusId(statuses));
		setPriority(initialParent?.priority ?? "normal");
		setDue("");
		setParentId(initialParent?.id ?? null);
		setLeadUserId(null);
		setTypeTouched(false);
		setPriorityTouched(false);
		setTemplateId(null);
		setParticipantKeys([]);
		setValues({});
		setTitleError("");
		setFieldErrors({});
		setError("");
	}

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
		setTemplateId(prefill.templateId);
		setTypeId(prefill.typeId);
		setStatusId(prefill.statusId);
		setPriority(prefill.priority);
		setBody(prefill.body);
		setValues(prefill.values);
		setTypeTouched(
			prefill.templateId !== null && template?.typeId === prefill.typeId,
		);
		setPriorityTouched(
			prefill.templateId !== null && template?.priority === prefill.priority,
		);
		setFieldErrors({});
		setError("");
	}

	function chooseParent(nextParentId: string) {
		const parent =
			issues.find((issue) => issue.id === nextParentId) ??
			(initialParent?.id === nextParentId ? initialParent : undefined);
		setParentId(nextParentId);
		if (!parent) return;
		if (!typeTouched) {
			setTypeId(parent.typeId);
			setValues({});
			setFieldErrors({});
		}
		if (!priorityTouched) setPriority(parent.priority);
	}

	async function create(event: React.FormEvent) {
		event.preventDefault();
		if (saving) return;
		const titleMissing = !title.trim();
		const missing = requiredFields.filter((field) =>
			fieldMissing(field.type, values[field.key]),
		);
		if (titleMissing || missing.length > 0) {
			setTitleError(titleMissing ? m.issue_title_required() : "");
			setFieldErrors(
				Object.fromEntries(
					missing.map((field) => [field.key, m.field_error_required()]),
				),
			);
			setError("");
			const target = document.getElementById(
				titleMissing ? "new-issue-title" : `issue-field-${missing[0].id}`,
			);
			target?.focus();
			return;
		}
		setSaving(true);
		setError("");
		try {
			const created = await ok(
				api()
					.api.projects({ id: projectId })
					.issues.post({
						typeId: typeId || undefined,
						title: title.trim(),
						body: body || undefined,
						statusId: statusId || undefined,
						priority,
						parentId: parentId ?? undefined,
						dueAt: due ? dueDateParam(due) : undefined,
						participantIds: participantKeys.map((key) => {
							const [actorKind, ...id] = key.split(":");
							return {
								actorKind: actorKind as "user" | "agent",
								actorId: id.join(":"),
							};
						}),
						leadUserId: leadUserId ?? undefined,
						fields: fields.length
							? issueFieldParams(fields, values)
							: undefined,
					}),
			);
			if (stayOpenOnCreate) {
				resetForm();
				onCreated(created.issue.id);
				requestAnimationFrame(() =>
					document.getElementById("new-issue-title")?.focus(),
				);
			} else {
				onCreated(created.issue.id);
			}
		} catch (e) {
			setError(issueErrorText(e));
		} finally {
			setSaving(false);
		}
	}

	function submitOnModifierEnter(event: React.KeyboardEvent<HTMLFormElement>) {
		if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
			event.preventDefault();
			event.currentTarget.requestSubmit();
		}
	}

	return (
		<form
			onSubmit={create}
			onKeyDown={submitOnModifierEnter}
			className="flex flex-col"
		>
			<FieldGroup className="gap-3">
				{orderedTemplates.length > 0 && (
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
							value={templateId ?? NO_TEMPLATE}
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

				<Field data-invalid={titleError ? true : undefined} className="gap-1">
					<FieldLabel htmlFor="new-issue-title" className="sr-only">
						{m.issue_title()}
					</FieldLabel>
					<Input
						id="new-issue-title"
						value={title}
						maxLength={200}
						placeholder={m.issue_title()}
						aria-invalid={titleError ? true : undefined}
						className="h-auto rounded-none border-0 bg-transparent px-0 py-0 text-xl font-semibold tracking-tight shadow-none focus-visible:border-transparent focus-visible:ring-0 aria-invalid:border-transparent aria-invalid:ring-0 md:text-xl"
						onChange={(event) => {
							setTitle(event.currentTarget.value);
							if (titleError) setTitleError("");
						}}
					/>
					{titleError && <FieldError>{titleError}</FieldError>}
				</Field>

				<Field className="gap-1">
					<FieldLabel htmlFor="new-issue-body" className="sr-only">
						{m.issue_body()}
					</FieldLabel>
					<MarkdownEditor
						id="new-issue-body"
						value={body}
						placeholder={m.issue_body_placeholder()}
						ariaLabel={m.issue_body()}
						rows={4}
						onChange={(value) => setBody(value)}
					/>
				</Field>

				<FieldSet className="m-0 flex flex-row flex-wrap items-center gap-1.5 border-0 p-0">
					<FieldLegend variant="label" className="sr-only">
						{m.issue_properties()}
					</FieldLegend>
					<Select
						items={types.map((type) => ({
							value: type.id,
							label: typeLabel(type),
						}))}
						value={typeId || null}
						onValueChange={(value) => {
							if (!value) return;
							setTypeId(value);
							setTypeTouched(true);
							setValues({});
							setFieldErrors({});
						}}
					>
						<SelectTrigger
							aria-label={m.issue_type()}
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

					<Select
						items={statuses.map((status) => ({
							value: status.id,
							label: status.name,
						}))}
						value={statusId || null}
						onValueChange={(value) => value && setStatusId(value)}
					>
						<SelectTrigger
							aria-label={m.issue_status()}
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

					<Select
						items={(Object.keys(priorityLabels) as IssuePriority[]).map(
							(value) => ({ value, label: priorityLabels[value]() }),
						)}
						value={priority}
						onValueChange={(value) => {
							if (!value) return;
							setPriority(value as IssuePriority);
							setPriorityTouched(true);
						}}
					>
						<SelectTrigger
							aria-label={m.issue_priority()}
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

					<Select
						items={[
							{ value: NO_LEAD, label: m.issue_lead_none() },
							...userMembers.map((member) => ({
								value: member.actorId,
								label: memberLabel(member),
							})),
						]}
						value={leadUserId ?? NO_LEAD}
						onValueChange={(value) => {
							if (!value) return;
							setLeadUserId(value === NO_LEAD ? null : value);
						}}
					>
						<SelectTrigger
							aria-label={m.issue_lead()}
							size="sm"
							className={pillTriggerClass}
						>
							<span className={pillLabelClass}>{m.issue_lead()}</span>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectGroup>
								<SelectItem value={NO_LEAD}>{m.issue_lead_none()}</SelectItem>
								{userMembers.map((member) => (
									<SelectItem key={member.actorId} value={member.actorId}>
										{memberLabel(member)}
									</SelectItem>
								))}
							</SelectGroup>
						</SelectContent>
					</Select>

					<Field orientation="horizontal" className="w-auto gap-1.5">
						<FieldLabel
							htmlFor="new-issue-due"
							className="flex-none! text-xs text-muted-foreground"
						>
							{m.issue_due()}
						</FieldLabel>
						<Input
							id="new-issue-due"
							type="date"
							aria-label={m.issue_due()}
							value={due}
							onChange={(event) => setDue(event.currentTarget.value)}
							className="h-7 w-36 px-2 text-xs"
						/>
					</Field>

					{participantKeys.map((key) => {
						const member = others.find((item) => memberKey(item) === key);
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
									onClick={() => toggleParticipant(key, false)}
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
							<span className={pillLabelClass}>{m.issue_participants()}</span>
							{participantKeys.length > 0 && (
								<span className="tabular-nums">{participantKeys.length}</span>
							)}
						</DropdownMenuTrigger>
						<DropdownMenuContent align="start" className="min-w-56">
							<DropdownMenuGroup>
								<DropdownMenuLabel>{m.issue_participants()}</DropdownMenuLabel>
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
													toggleParticipant(key, checked === true)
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

					{parentId && selectedParent ? (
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
										<span className={pillLabelClass}>{m.issue_parent()}</span>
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
								onClick={() => setParentId(null)}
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
					)}
				</FieldSet>

				{(requiredFields.length > 0 || optionalFields.length > 0) && (
					<FieldGroup className="gap-2">
						{requiredFields.length > 0 && (
							<IssueFieldInputs
								compact
								fields={requiredFields}
								values={values}
								members={members}
								errors={fieldErrors}
								onChange={changeField}
							/>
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
								<CollapsibleContent className="pt-2">
									<IssueFieldInputs
										compact
										fields={optionalFields}
										values={values}
										members={members}
										errors={fieldErrors}
										onChange={changeField}
									/>
								</CollapsibleContent>
							</Collapsible>
						)}
					</FieldGroup>
				)}

				<Separator />
				<div className="flex flex-wrap items-center gap-3">
					{error && (
						<Alert variant="destructive" className="mr-auto w-auto px-3 py-2">
							<AlertDescription>{error}</AlertDescription>
						</Alert>
					)}
					<span className="ml-auto text-xs text-muted-foreground">
						{m.issue_create_hint()}
					</span>
					<Button type="submit" size="sm" disabled={saving || !types.length}>
						{saving ? (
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
