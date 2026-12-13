import { BotIcon, PlusIcon } from "lucide-react";
import { useState } from "react";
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
import { Switch } from "#/components/ui/switch";
import { Textarea } from "#/components/ui/textarea";
import { api, ok } from "#/lib/api";
import {
	dueDateParam,
	fieldMissing,
	fieldParam,
	fieldTypeLabels,
	type IssuePriority,
	type IssueType,
	issueErrorText,
	memberLabel,
	type ProjectMember,
	type ProjectStatus,
	priorityLabels,
	type TypeField,
	type TypeFields,
	typeLabel,
} from "#/lib/issues";
import { m } from "#/paraglide/messages";

/** The inputs of one Issue Type's custom Fields, shared by creation and the detail editor. */
export function IssueFieldInputs({
	fields,
	values,
	members,
	disabled,
	onChange,
}: {
	fields: TypeField[];
	values: Record<string, unknown>;
	members: ProjectMember[];
	disabled?: boolean;
	onChange: (key: string, value: unknown) => void;
}) {
	if (!fields.length)
		return (
			<p className="text-sm text-muted-foreground">
				{m.issue_custom_fields_none()}
			</p>
		);
	return (
		<div className="flex flex-col gap-3">
			{fields.map((field) => (
				<div key={field.id} className="flex flex-col gap-1.5">
					<span className="text-sm font-medium">
						{field.name}
						{field.required && <span className="text-destructive"> *</span>}
						<span className="pl-2 text-xs font-normal text-muted-foreground">
							{fieldTypeLabels[field.type]()}
						</span>
					</span>
					<FieldInput
						field={field}
						value={values[field.key]}
						members={members}
						disabled={disabled}
						onChange={(value) => onChange(field.key, value)}
					/>
				</div>
			))}
		</div>
	);
}

function FieldInput({
	field,
	value,
	members,
	disabled,
	onChange,
}: {
	field: TypeField;
	value: unknown;
	members: ProjectMember[];
	disabled?: boolean;
	onChange: (value: unknown) => void;
}) {
	if (field.type === "checkbox")
		return (
			<span className="flex items-center gap-2 text-sm">
				<Switch
					aria-label={field.name}
					checked={value === true}
					disabled={disabled}
					onCheckedChange={(checked) => onChange(checked)}
				/>
				<span>{field.name}</span>
			</span>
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
				<SelectTrigger disabled={disabled} aria-label={field.name}>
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
			<div className="flex flex-wrap gap-2">
				{field.options.map((option) => {
					const on = picked.includes(option.id);
					return (
						<Button
							key={option.id}
							type="button"
							size="sm"
							variant={on ? "default" : "outline"}
							disabled={disabled}
							onClick={() =>
								onChange(
									on
										? picked.filter((id) => id !== option.id)
										: [...picked, option.id],
								)
							}
						>
							{option.label}
						</Button>
					);
				})}
			</div>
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
				<SelectTrigger disabled={disabled} aria-label={field.name}>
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
				type="date"
				aria-label={field.name}
				disabled={disabled}
				value={typeof value === "string" ? value : ""}
				onChange={(event) => onChange(event.currentTarget.value)}
			/>
		);
	return (
		<Input
			type={
				field.type === "number"
					? "number"
					: field.type === "url"
						? "url"
						: "text"
			}
			aria-label={field.name}
			disabled={disabled}
			value={value === undefined || value === null ? "" : String(value)}
			onChange={(event) => onChange(event.currentTarget.value)}
		/>
	);
}

/** The values of the shown Fields as the api takes them, omitting empty optional ones. */
export function issueFieldParams(
	fields: TypeField[],
	values: Record<string, unknown>,
) {
	const params: Record<string, unknown> = {};
	for (const field of fields) {
		const value = values[field.key];
		if (fieldMissing(field.type, value)) {
			if (field.required) continue;
			if (field.type !== "checkbox") continue;
		}
		params[field.key] = fieldParam(field.type, value);
	}
	return params;
}

function defaultStatusId(statuses: ProjectStatus[]) {
	return (
		statuses.find((status) => status.type === "todo")?.id ??
		statuses[0]?.id ??
		""
	);
}

/** The composer that creates an Issue: its Type, built-in fields, Participants and the Type's custom Fields. */
export function IssueForm({
	projectId,
	threadId,
	initialTitle,
	types,
	statuses,
	typeFields,
	members,
	currentUserId,
	onCreated,
	onCancel,
}: {
	projectId: string;
	threadId?: string;
	initialTitle?: string;
	types: IssueType[];
	statuses: ProjectStatus[];
	typeFields: TypeFields;
	members: ProjectMember[];
	currentUserId: string;
	onCreated: (issueId: string) => void;
	onCancel?: () => void;
}) {
	const initialType =
		types.find((type) => type.isDefault) ?? types[0] ?? undefined;
	const [typeId, setTypeId] = useState(initialType?.id ?? "");
	const [title, setTitle] = useState(initialTitle ?? "");
	const [body, setBody] = useState("");
	const [statusId, setStatusId] = useState(defaultStatusId(statuses));
	const [priority, setPriority] = useState<IssuePriority>("normal");
	const [due, setDue] = useState("");
	const [participantKeys, setParticipantKeys] = useState<string[]>([]);
	const [values, setValues] = useState<Record<string, unknown>>({});
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState("");

	const fields = typeFields[typeId] ?? [];
	const others = members.filter(
		(member) =>
			!(member.actorKind === "user" && member.actorId === currentUserId),
	);

	async function create(event: React.FormEvent) {
		event.preventDefault();
		if (saving) return;
		if (!title.trim()) {
			setError(m.issue_title_required());
			return;
		}
		const missing = fields.find(
			(field) => field.required && fieldMissing(field.type, values[field.key]),
		);
		if (missing) {
			setError(m.field_error_required());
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
						dueAt: due ? dueDateParam(due) : undefined,
						participantIds: participantKeys.map((key) => {
							const [actorKind, ...id] = key.split(":");
							return {
								actorKind: actorKind as "user" | "agent",
								actorId: id.join(":"),
							};
						}),
						fields: fields.length
							? issueFieldParams(fields, values)
							: undefined,
						threadId,
					}),
			);
			onCreated(created.issue.id);
		} catch (e) {
			setError(issueErrorText(e));
		} finally {
			setSaving(false);
		}
	}

	return (
		<form
			onSubmit={create}
			className="flex flex-col gap-3 rounded-xl border p-4"
		>
			<h2 className="font-medium">
				{threadId ? m.issue_thread_create() : m.issue_new()}
			</h2>
			{threadId && (
				<p className="text-sm text-muted-foreground">
					{m.issue_thread_create_hint()}
				</p>
			)}
			<div className="flex flex-wrap gap-3">
				<Field className="min-w-44">
					<FieldLabel>{m.issue_type()}</FieldLabel>
					<Select
						items={types.map((type) => ({
							value: type.id,
							label: typeLabel(type),
						}))}
						value={typeId || null}
						onValueChange={(value) => value && setTypeId(value)}
					>
						<SelectTrigger aria-label={m.issue_type()}>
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
				</Field>
				<Field className="min-w-44">
					<FieldLabel>{m.issue_status()}</FieldLabel>
					<Select
						items={statuses.map((status) => ({
							value: status.id,
							label: status.name,
						}))}
						value={statusId || null}
						onValueChange={(value) => value && setStatusId(value)}
					>
						<SelectTrigger aria-label={m.issue_status()}>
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
				</Field>
			</div>
			<Field>
				<FieldLabel htmlFor="new-issue-title">{m.issue_title()}</FieldLabel>
				<Input
					id="new-issue-title"
					value={title}
					maxLength={200}
					onChange={(event) => setTitle(event.currentTarget.value)}
				/>
			</Field>
			<Field>
				<FieldLabel htmlFor="new-issue-body">{m.issue_body()}</FieldLabel>
				<Textarea
					id="new-issue-body"
					value={body}
					rows={4}
					placeholder={m.issue_body_placeholder()}
					onChange={(event) => setBody(event.currentTarget.value)}
				/>
			</Field>
			<div className="flex flex-wrap gap-3">
				<Field className="min-w-32">
					<FieldLabel>{m.issue_priority()}</FieldLabel>
					<Select
						items={(Object.keys(priorityLabels) as IssuePriority[]).map(
							(value) => ({ value, label: priorityLabels[value]() }),
						)}
						value={priority}
						onValueChange={(value) =>
							value && setPriority(value as IssuePriority)
						}
					>
						<SelectTrigger aria-label={m.issue_priority()}>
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
				</Field>
				<Field className="min-w-44">
					<FieldLabel htmlFor="new-issue-due">{m.issue_due()}</FieldLabel>
					<Input
						id="new-issue-due"
						type="date"
						value={due}
						onChange={(event) => setDue(event.currentTarget.value)}
					/>
				</Field>
			</div>
			<Field>
				<FieldLabel>{m.issue_participants()}</FieldLabel>
				<div className="flex flex-wrap gap-2">
					{others.length === 0 && (
						<p className="text-sm text-muted-foreground">
							{m.issue_participants_none()}
						</p>
					)}
					{others.map((member) => {
						const key = `${member.actorKind}:${member.actorId}`;
						const picked = participantKeys.includes(key);
						return (
							<Button
								key={key}
								type="button"
								size="sm"
								variant={picked ? "default" : "outline"}
								onClick={() =>
									setParticipantKeys(
										picked
											? participantKeys.filter((item) => item !== key)
											: [...participantKeys, key],
									)
								}
							>
								{member.actorKind === "agent" && <BotIcon />}
								{memberLabel(member)}
							</Button>
						);
					})}
				</div>
			</Field>
			{fields.length > 0 && (
				<div className="flex flex-col gap-3 rounded-lg border p-3">
					<h3 className="text-sm font-medium">{m.issue_custom_fields()}</h3>
					<IssueFieldInputs
						fields={fields}
						values={values}
						members={members}
						onChange={(key, value) =>
							setValues((current) => ({ ...current, [key]: value }))
						}
					/>
				</div>
			)}
			<div className="flex items-center gap-3">
				<Button type="submit" disabled={saving || !types.length}>
					<PlusIcon data-icon="inline-start" />
					{m.issue_create()}
				</Button>
				{onCancel && (
					<Button type="button" variant="ghost" onClick={onCancel}>
						{m.cancel()}
					</Button>
				)}
				{error && <p className="text-sm text-destructive">{error}</p>}
			</div>
		</form>
	);
}
