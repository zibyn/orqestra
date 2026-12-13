import { useRouter } from "@tanstack/react-router";
import {
	ArrowDownIcon,
	ArrowUpIcon,
	PlusIcon,
	Trash2Icon,
	XIcon,
} from "lucide-react";
import { useState } from "react";
import { Badge } from "#/components/ui/badge";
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
import { api } from "#/lib/api";
import {
	type FieldDefinition,
	type FieldType,
	fieldTypeLabels,
	type IssueType,
	issueErrorText,
	optionsText,
	parseOptions,
	type TypeField,
	type TypeFields,
	throwEdenError,
} from "#/lib/issues";
import { m } from "#/paraglide/messages";

const fieldTypes = Object.keys(fieldTypeLabels) as FieldType[];
const selectTypes: FieldType[] = ["select", "multi_select"];
const optionsFor = (type: FieldType, text: string) =>
	selectTypes.includes(type) ? parseOptions(text) : [];

/** The Settings tab's Issue Types and Fields: create, restyle, reorder, delete and attach. */
export function IssueTypeFieldsSettings({
	projectId,
	types,
	fields,
	typeFields,
	canWrite,
}: {
	projectId: string;
	types: IssueType[];
	fields: FieldDefinition[];
	typeFields: TypeFields;
	canWrite: boolean;
}) {
	const router = useRouter();
	const [name, setName] = useState("");
	const [icon, setIcon] = useState("");
	const [color, setColor] = useState("#64748b");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");

	async function act(action: () => Promise<unknown>) {
		setBusy(true);
		setError("");
		try {
			throwEdenError(await action());
			await router.invalidate();
		} catch (e) {
			setError(issueErrorText(e));
		} finally {
			setBusy(false);
		}
	}

	async function createType(event: React.FormEvent) {
		event.preventDefault();
		if (!name.trim() || busy) return;
		await act(() =>
			api()
				.api.projects({ id: projectId })
				["issue-types"].post({
					name: name.trim(),
					icon: icon.trim() || null,
					color: color || null,
				}),
		);
		setName("");
		setIcon("");
	}

	async function moveType(index: number, delta: number) {
		const target = index + delta;
		if (target < 0 || target >= types.length) return;
		const ordered = [...types];
		[ordered[index], ordered[target]] = [ordered[target], ordered[index]];
		await act(() =>
			Promise.all(
				ordered.map((type, position) =>
					type.position === position
						? null
						: api()
								.api.projects({ id: projectId })
								["issue-types"]({ typeId: type.id })
								.patch({ position }),
				),
			),
		);
	}

	return (
		<section className="flex flex-col gap-6">
			<div>
				<h2 className="text-sm font-medium">{m.issue_type_settings()}</h2>
				<p className="pt-1 text-sm text-muted-foreground">
					{m.issue_type_settings_hint()}
				</p>
				<p className="pt-1 text-xs text-muted-foreground">
					{m.field_controlled_hint()} {m.field_hidden_note()}
				</p>
			</div>

			<div className="flex flex-col gap-3">
				{types.length === 0 && (
					<p className="text-sm text-muted-foreground">{m.issue_type_none()}</p>
				)}
				{types.map((type, index) => (
					<TypeRow
						key={type.id}
						projectId={projectId}
						type={type}
						fields={fields}
						attached={typeFields[type.id] ?? []}
						canWrite={canWrite}
						first={index === 0}
						last={index === types.length - 1}
						onMove={(delta) => void moveType(index, delta)}
					/>
				))}
				{canWrite && (
					<form
						onSubmit={createType}
						className="flex flex-wrap items-end gap-2 rounded-xl border border-dashed p-3"
					>
						<Field className="min-w-44 flex-1">
							<FieldLabel htmlFor="new-type-name">
								{m.issue_type_name()}
							</FieldLabel>
							<Input
								id="new-type-name"
								value={name}
								maxLength={50}
								onChange={(event) => setName(event.currentTarget.value)}
							/>
						</Field>
						<Field className="w-20">
							<FieldLabel htmlFor="new-type-icon">
								{m.issue_type_icon()}
							</FieldLabel>
							<Input
								id="new-type-icon"
								value={icon}
								maxLength={8}
								placeholder="🐞"
								onChange={(event) => setIcon(event.currentTarget.value)}
							/>
						</Field>
						<Field className="w-20">
							<FieldLabel htmlFor="new-type-color">
								{m.issue_type_color()}
							</FieldLabel>
							<Input
								id="new-type-color"
								type="color"
								value={color}
								onChange={(event) => setColor(event.currentTarget.value)}
							/>
						</Field>
						<Button
							type="submit"
							variant="outline"
							disabled={busy || !name.trim()}
						>
							<PlusIcon data-icon="inline-start" />
							{m.issue_type_new()}
						</Button>
						{error && <p className="text-sm text-destructive">{error}</p>}
					</form>
				)}
			</div>

			<div className="flex flex-col gap-3">
				<h2 className="text-sm font-medium text-muted-foreground">
					{m.issue_custom_fields()}
				</h2>
				{fields.length === 0 && (
					<p className="text-sm text-muted-foreground">{m.field_none()}</p>
				)}
				{fields.map((field) => (
					<FieldRow
						key={field.id}
						projectId={projectId}
						field={field}
						canWrite={canWrite}
					/>
				))}
				{canWrite && <CreateField projectId={projectId} />}
			</div>
		</section>
	);
}

/** One Issue Type: its name, icon, color, order and default, and the Fields it shows. */
function TypeRow({
	projectId,
	type,
	fields,
	attached,
	canWrite,
	first,
	last,
	onMove,
}: {
	projectId: string;
	type: IssueType;
	fields: FieldDefinition[];
	attached: TypeField[];
	canWrite: boolean;
	first: boolean;
	last: boolean;
	onMove: (delta: number) => void;
}) {
	const router = useRouter();
	const [name, setName] = useState(type.name);
	const [icon, setIcon] = useState(type.icon ?? "");
	const [color, setColor] = useState(type.color ?? "#64748b");
	const [fieldId, setFieldId] = useState("");
	const [required, setRequired] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");

	async function act(action: () => Promise<unknown>) {
		setBusy(true);
		setError("");
		try {
			throwEdenError(await action());
			await router.invalidate();
		} catch (e) {
			setError(issueErrorText(e));
		} finally {
			setBusy(false);
		}
	}

	const attachable = fields.filter(
		(field) => !attached.some((item) => item.id === field.id),
	);

	return (
		<div className="flex flex-col gap-3 rounded-xl border p-3">
			<div className="flex flex-wrap items-end gap-2">
				<Field className="w-20">
					<FieldLabel htmlFor={`type-icon-${type.id}`}>
						{m.issue_type_icon()}
					</FieldLabel>
					<Input
						id={`type-icon-${type.id}`}
						value={icon}
						maxLength={8}
						disabled={!canWrite}
						onChange={(event) => setIcon(event.currentTarget.value)}
					/>
				</Field>
				<Field className="w-20">
					<FieldLabel htmlFor={`type-color-${type.id}`}>
						{m.issue_type_color()}
					</FieldLabel>
					<Input
						id={`type-color-${type.id}`}
						type="color"
						value={color}
						disabled={!canWrite}
						onChange={(event) => setColor(event.currentTarget.value)}
					/>
				</Field>
				<Field className="min-w-44 flex-1">
					<FieldLabel htmlFor={`type-name-${type.id}`}>
						{m.issue_type_name()}
					</FieldLabel>
					<Input
						id={`type-name-${type.id}`}
						value={name}
						maxLength={50}
						disabled={!canWrite}
						onChange={(event) => setName(event.currentTarget.value)}
					/>
				</Field>
				{type.isDefault && (
					<Badge variant="outline">{m.issue_type_default()}</Badge>
				)}
				{canWrite && (
					<>
						<Button
							type="button"
							variant="outline"
							size="sm"
							disabled={
								busy ||
								(name === type.name &&
									icon === (type.icon ?? "") &&
									color === (type.color ?? "#64748b"))
							}
							onClick={() =>
								void act(() =>
									api()
										.api.projects({ id: projectId })
										["issue-types"]({ typeId: type.id })
										.patch({
											name: name.trim(),
											icon: icon.trim() || null,
											color: color || null,
										}),
								)
							}
						>
							{m.save()}
						</Button>
						{!type.isDefault && (
							<Button
								type="button"
								variant="outline"
								size="sm"
								disabled={busy}
								onClick={() =>
									void act(() =>
										api()
											.api.projects({ id: projectId })
											["issue-types"]({ typeId: type.id })
											.patch({ isDefault: true }),
									)
								}
							>
								{m.issue_type_make_default()}
							</Button>
						)}
						<Button
							type="button"
							variant="ghost"
							size="sm"
							aria-label={m.issue_type_move_up()}
							disabled={busy || first}
							onClick={() => onMove(-1)}
						>
							<ArrowUpIcon />
						</Button>
						<Button
							type="button"
							variant="ghost"
							size="sm"
							aria-label={m.issue_type_move_down()}
							disabled={busy || last}
							onClick={() => onMove(1)}
						>
							<ArrowDownIcon />
						</Button>
						<Button
							type="button"
							variant="ghost"
							size="sm"
							aria-label={m.issue_type_delete()}
							disabled={busy}
							onClick={() => {
								if (
									!window.confirm(
										m.issue_type_delete_confirm({ name: type.name }),
									)
								)
									return;
								void act(() =>
									api()
										.api.projects({ id: projectId })
										["issue-types"]({ typeId: type.id })
										.delete(),
								);
							}}
						>
							<Trash2Icon />
						</Button>
					</>
				)}
			</div>

			<div className="flex flex-col gap-2 border-t pt-2">
				<span className="text-xs font-medium text-muted-foreground">
					{m.issue_type_fields()}
				</span>
				{attached.length === 0 && (
					<p className="text-xs text-muted-foreground">
						{m.issue_type_fields_none()}
					</p>
				)}
				{attached.map((field, index) => (
					<div
						key={field.id}
						className="flex flex-wrap items-center gap-2 text-sm"
					>
						<span className="font-medium">{field.name}</span>
						<Badge variant="ghost">{fieldTypeLabels[field.type]()}</Badge>
						{canWrite && (
							<>
								<span className="flex items-center gap-1.5 text-xs">
									<Switch
										aria-label={m.issue_type_field_required()}
										size="sm"
										checked={field.required}
										onCheckedChange={(checked) =>
											void act(() =>
												api()
													.api.projects({ id: projectId })
													["issue-types"]({ typeId: type.id })
													.fields.post({
														fieldId: field.id,
														required: checked,
														position: field.position,
													}),
											)
										}
									/>
									{m.issue_type_field_required()}
								</span>
								<Button
									type="button"
									variant="ghost"
									size="sm"
									aria-label={m.issue_type_move_up()}
									disabled={busy || index === 0}
									onClick={() => {
										const ordered = [...attached];
										[ordered[index - 1], ordered[index]] = [
											ordered[index],
											ordered[index - 1],
										];
										void act(() =>
											Promise.all(
												ordered.map((item, position) =>
													api()
														.api.projects({ id: projectId })
														["issue-types"]({ typeId: type.id })
														.fields.post({
															fieldId: item.id,
															required: item.required,
															position,
														}),
												),
											),
										);
									}}
								>
									<ArrowUpIcon />
								</Button>
								<Button
									type="button"
									variant="ghost"
									size="sm"
									aria-label={m.issue_type_move_down()}
									disabled={busy || index === attached.length - 1}
									onClick={() => {
										const ordered = [...attached];
										[ordered[index + 1], ordered[index]] = [
											ordered[index],
											ordered[index + 1],
										];
										void act(() =>
											Promise.all(
												ordered.map((item, position) =>
													api()
														.api.projects({ id: projectId })
														["issue-types"]({ typeId: type.id })
														.fields.post({
															fieldId: item.id,
															required: item.required,
															position,
														}),
												),
											),
										);
									}}
								>
									<ArrowDownIcon />
								</Button>
								<Button
									type="button"
									variant="ghost"
									size="sm"
									disabled={busy}
									aria-label={m.issue_type_field_detach()}
									onClick={() =>
										void act(() =>
											api()
												.api.projects({ id: projectId })
												["issue-types"]({ typeId: type.id })
												.fields({ fieldId: field.id })
												.delete(),
										)
									}
								>
									<XIcon />
								</Button>
							</>
						)}
					</div>
				))}
				{canWrite && attachable.length > 0 && (
					<div className="flex flex-wrap items-end gap-2">
						<Field className="min-w-44">
							<FieldLabel>{m.issue_type_field_add()}</FieldLabel>
							<Select
								items={attachable.map((field) => ({
									value: field.id,
									label: field.name,
								}))}
								value={fieldId || null}
								onValueChange={(value) => setFieldId(value ?? "")}
							>
								<SelectTrigger aria-label={m.issue_type_field_add()}>
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									<SelectGroup>
										{attachable.map((field) => (
											<SelectItem key={field.id} value={field.id}>
												{field.name}
											</SelectItem>
										))}
									</SelectGroup>
								</SelectContent>
							</Select>
						</Field>
						<span className="flex items-center gap-1.5 pb-2 text-xs">
							<Switch
								aria-label={m.issue_type_field_required()}
								size="sm"
								checked={required}
								onCheckedChange={setRequired}
							/>
							{m.issue_type_field_required()}
						</span>
						<Button
							type="button"
							variant="outline"
							size="sm"
							disabled={!fieldId || busy}
							onClick={() => {
								const id = fieldId;
								setFieldId("");
								void act(() =>
									api()
										.api.projects({ id: projectId })
										["issue-types"]({ typeId: type.id })
										.fields.post({
											fieldId: id,
											required,
											position: attached.length,
										}),
								);
							}}
						>
							{m.issue_type_field_add()}
						</Button>
					</div>
				)}
			</div>
			{error && <p className="text-sm text-destructive">{error}</p>}
		</div>
	);
}

/** One Field Definition: rename it, change its type or options, delete it. */
function FieldRow({
	projectId,
	field,
	canWrite,
}: {
	projectId: string;
	field: FieldDefinition;
	canWrite: boolean;
}) {
	const router = useRouter();
	const [name, setName] = useState(field.name);
	const [type, setType] = useState<FieldType>(field.type);
	const [options, setOptions] = useState(optionsText(field.options));
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");

	async function act(action: () => Promise<unknown>) {
		setBusy(true);
		setError("");
		try {
			throwEdenError(await action());
			await router.invalidate();
		} catch (e) {
			setError(issueErrorText(e));
		} finally {
			setBusy(false);
		}
	}

	return (
		<div className="flex flex-col gap-2 rounded-xl border p-3">
			<div className="flex flex-wrap items-end gap-2">
				<Field className="min-w-36">
					<FieldLabel htmlFor={`field-name-${field.id}`}>
						{m.field_name()}
					</FieldLabel>
					<Input
						id={`field-name-${field.id}`}
						value={name}
						maxLength={80}
						disabled={!canWrite}
						onChange={(event) => setName(event.currentTarget.value)}
					/>
				</Field>
				<Field className="min-w-28">
					<FieldLabel>{m.field_type()}</FieldLabel>
					<Select
						items={fieldTypes.map((value) => ({
							value,
							label: fieldTypeLabels[value](),
						}))}
						value={type}
						onValueChange={(value) => value && setType(value as FieldType)}
					>
						<SelectTrigger disabled={!canWrite} aria-label={m.field_type()}>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectGroup>
								{fieldTypes.map((value) => (
									<SelectItem key={value} value={value}>
										{fieldTypeLabels[value]()}
									</SelectItem>
								))}
							</SelectGroup>
						</SelectContent>
					</Select>
				</Field>
				<Badge variant="outline">{field.key}</Badge>
				{canWrite && (
					<>
						<Button
							type="button"
							variant="outline"
							size="sm"
							disabled={
								busy ||
								(name === field.name &&
									type === field.type &&
									options === optionsText(field.options))
							}
							onClick={() =>
								void act(() =>
									api()
										.api.projects({ id: projectId })
										.fields({ fieldId: field.id })
										.patch({
											name: name.trim(),
											type,
											options: optionsFor(type, options),
										}),
								)
							}
						>
							{m.field_save()}
						</Button>
						<Button
							type="button"
							variant="ghost"
							size="sm"
							aria-label={m.field_delete()}
							disabled={busy}
							onClick={() => {
								if (
									!window.confirm(m.field_delete_confirm({ name: field.name }))
								)
									return;
								void act(() =>
									api()
										.api.projects({ id: projectId })
										.fields({ fieldId: field.id })
										.delete(),
								);
							}}
						>
							<Trash2Icon />
						</Button>
					</>
				)}
			</div>
			{selectTypes.includes(type) && (
				<Field>
					<FieldLabel htmlFor={`field-options-${field.id}`}>
						{m.field_options()}
					</FieldLabel>
					<Textarea
						id={`field-options-${field.id}`}
						value={options}
						rows={Math.max(2, options.split("\n").length)}
						disabled={!canWrite}
						placeholder={"high|High\nlow|Low"}
						onChange={(event) => setOptions(event.currentTarget.value)}
					/>
					<p className="text-xs text-muted-foreground">
						{m.field_options_hint()}
					</p>
				</Field>
			)}
			{error && <p className="text-sm text-destructive">{error}</p>}
		</div>
	);
}

/** The form that defines a new Field. */
function CreateField({ projectId }: { projectId: string }) {
	const router = useRouter();
	const [key, setKey] = useState("");
	const [name, setName] = useState("");
	const [type, setType] = useState<FieldType>("text");
	const [options, setOptions] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");

	async function create(event: React.FormEvent) {
		event.preventDefault();
		if (busy || !key.trim() || !name.trim()) return;
		setBusy(true);
		setError("");
		try {
			throwEdenError(
				await api()
					.api.projects({ id: projectId })
					.fields.post({
						key: key.trim(),
						name: name.trim(),
						type,
						options: optionsFor(type, options),
					}),
			);
			setKey("");
			setName("");
			setOptions("");
			await router.invalidate();
		} catch (e) {
			setError(issueErrorText(e));
		} finally {
			setBusy(false);
		}
	}

	return (
		<form
			onSubmit={create}
			className="flex flex-col gap-2 rounded-xl border border-dashed p-3"
		>
			<div className="flex flex-wrap items-end gap-2">
				<Field className="min-w-28">
					<FieldLabel htmlFor="new-field-key">{m.field_key()}</FieldLabel>
					<Input
						id="new-field-key"
						value={key}
						maxLength={40}
						onChange={(event) => setKey(event.currentTarget.value)}
					/>
				</Field>
				<Field className="min-w-36">
					<FieldLabel htmlFor="new-field-name">{m.field_name()}</FieldLabel>
					<Input
						id="new-field-name"
						value={name}
						maxLength={80}
						onChange={(event) => setName(event.currentTarget.value)}
					/>
				</Field>
				<Field className="min-w-28">
					<FieldLabel>{m.field_type()}</FieldLabel>
					<Select
						items={fieldTypes.map((value) => ({
							value,
							label: fieldTypeLabels[value](),
						}))}
						value={type}
						onValueChange={(value) => value && setType(value as FieldType)}
					>
						<SelectTrigger aria-label={m.field_type()}>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectGroup>
								{fieldTypes.map((value) => (
									<SelectItem key={value} value={value}>
										{fieldTypeLabels[value]()}
									</SelectItem>
								))}
							</SelectGroup>
						</SelectContent>
					</Select>
				</Field>
				<Button
					type="submit"
					variant="outline"
					disabled={busy || !key.trim() || !name.trim()}
				>
					<PlusIcon data-icon="inline-start" />
					{m.field_new()}
				</Button>
			</div>
			<p className="text-xs text-muted-foreground">{m.field_key_hint()}</p>
			{selectTypes.includes(type) && (
				<Field>
					<FieldLabel htmlFor="new-field-options">
						{m.field_options()}
					</FieldLabel>
					<Textarea
						id="new-field-options"
						value={options}
						rows={3}
						placeholder={"high|High\nlow|Low"}
						onChange={(event) => setOptions(event.currentTarget.value)}
					/>
					<p className="text-xs text-muted-foreground">
						{m.field_options_hint()}
					</p>
				</Field>
			)}
			{error && <p className="text-sm text-destructive">{error}</p>}
		</form>
	);
}
