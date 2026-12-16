import { useForm, useSelector } from "@tanstack/react-form";
import { useRouter } from "@tanstack/react-router";
import {
	MoreHorizontalIcon,
	PencilIcon,
	PlusIcon,
	Trash2Icon,
	XIcon,
} from "lucide-react";
import { useRef, useState } from "react";
import { z } from "zod";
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
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "#/components/ui/dropdown-menu";
import { Empty, EmptyHeader, EmptyTitle } from "#/components/ui/empty";
import {
	Field,
	FieldDescription,
	FieldError,
	FieldGroup,
	FieldLabel,
} from "#/components/ui/field";
import { Input } from "#/components/ui/input";
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/components/ui/select";
import { api } from "#/lib/api";
import { optionsToRows, rowsToOptions } from "#/lib/field-options";
import {
	type FormError,
	type FormErrors,
	formErrorMessage,
} from "#/lib/form-errors";
import {
	type FieldDefinition,
	type FieldOption,
	type FieldType,
	fieldTypeLabels,
	issueErrorText,
	throwEdenError,
} from "#/lib/issues";
import { m } from "#/paraglide/messages";

const fieldTypes = Object.keys(fieldTypeLabels) as FieldType[];
const selectTypes: FieldType[] = ["select", "multi_select"];

type OptionDraft = {
	key: number;
	id?: string;
	label: string;
	color: string;
};

const fieldDialogSchema = (editing: boolean) =>
	z
		.object({
			name: z.string().trim().min(1, m.issue_error_required()),
			key: z.string(),
			type: z.enum(fieldTypes as [FieldType, ...FieldType[]]),
			options: z.array(
				z.object({
					key: z.number(),
					id: z.string().optional(),
					label: z.string(),
					color: z.string(),
				}),
			),
		})
		.superRefine((value, ctx) => {
			if (!editing && !value.key.trim())
				ctx.addIssue({
					code: "custom",
					path: ["key"],
					message: m.issue_error_required(),
				});
			if (
				selectTypes.includes(value.type) &&
				value.options.some((row) => !row.label.trim())
			)
				ctx.addIssue({
					code: "custom",
					path: ["options"],
					message: m.field_option_label_required(),
				});
		});

const fieldDialogFieldNames = new Set(["name", "key", "type", "options"]);

/** A failed Field save as form errors, with known fields keyed by the form's fields. */
function fieldDialogFormErrors(error: unknown): FormErrors {
	const errors = (
		error as { value?: { errors?: Record<string, unknown> } } | null
	)?.value?.errors;
	if (!errors || !Object.keys(errors).length)
		return { form: { message: issueErrorText(error) }, fields: {} };
	const fields: Record<string, FormError> = {};
	let form: FormError | undefined;
	for (const [field, value] of Object.entries(errors)) {
		const fieldError = {
			message: issueErrorText({ value: { errors: { [field]: value } } }),
		};
		if (fieldDialogFieldNames.has(field)) fields[field] = fieldError;
		else form = fieldError;
	}
	return form ? { form, fields } : { fields };
}

/** The Settings tab's Fields: Field Definitions with create/edit dialogs and delete confirmation. */
export function FieldsSettings({
	workspaceId,
	fields,
	canWrite,
	readOnlyNotice,
}: {
	workspaceId: string;
	fields: FieldDefinition[];
	canWrite: boolean;
	readOnlyNotice?: string;
}) {
	const router = useRouter();
	const [createOpen, setCreateOpen] = useState(false);
	const [editTarget, setEditTarget] = useState<FieldDefinition | null>(null);
	const [deleteTarget, setDeleteTarget] = useState<FieldDefinition | null>(
		null,
	);
	const [deleting, setDeleting] = useState(false);
	const [deleteError, setDeleteError] = useState("");

	async function confirmDelete() {
		if (!deleteTarget || deleting) return;
		setDeleting(true);
		setDeleteError("");
		try {
			throwEdenError(
				await api()
					.api.workspaces({ id: workspaceId })
					.fields({ fieldId: deleteTarget.id })
					.delete(),
			);
			setDeleteTarget(null);
			await router.invalidate();
		} catch (e) {
			setDeleteError(issueErrorText(e));
		} finally {
			setDeleting(false);
		}
	}

	return (
		<Card>
			<CardHeader>
				<CardTitle>{m.field_settings()}</CardTitle>
				<CardDescription className="flex flex-col gap-1">
					<span>{m.field_controlled_hint()}</span>
					<span className="text-xs">{m.field_hidden_note()}</span>
				</CardDescription>
				{canWrite && (
					<CardAction>
						<Button type="button" onClick={() => setCreateOpen(true)}>
							<PlusIcon data-icon="inline-start" />
							{m.field_new()}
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

				{fields.length === 0 ? (
					<Empty className="border">
						<EmptyHeader>
							<EmptyTitle>{m.field_none()}</EmptyTitle>
						</EmptyHeader>
					</Empty>
				) : (
					<ul className="flex flex-col divide-y rounded-xl border">
						{fields.map((field) => (
							<li
								key={field.id}
								className="flex flex-wrap items-center gap-2 px-3 py-2"
							>
								<span className="min-w-0 flex-1 truncate text-sm font-medium">
									{field.name}
								</span>
								<Badge variant="outline">{field.key}</Badge>
								<Badge variant="ghost">{fieldTypeLabels[field.type]()}</Badge>
								{selectTypes.includes(field.type) && (
									<span className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
										<span className="shrink-0">
											{m.field_options_count({
												count: field.options.length,
											})}
										</span>
										{field.options.length > 0 && (
											<span className="truncate">
												·{" "}
												{field.options
													.slice(0, 3)
													.map((option) => option.label)
													.join(" · ")}
												{field.options.length > 3 ? " …" : ""}
											</span>
										)}
									</span>
								)}
								{canWrite && (
									<DropdownMenu>
										<DropdownMenuTrigger
											render={
												<Button
													type="button"
													variant="ghost"
													size="icon-sm"
													aria-label={`${m.field_actions()} ${field.name}`}
												/>
											}
										>
											<MoreHorizontalIcon />
										</DropdownMenuTrigger>
										<DropdownMenuContent align="end">
											<DropdownMenuGroup>
												<DropdownMenuItem onClick={() => setEditTarget(field)}>
													<PencilIcon />
													{m.edit()}
												</DropdownMenuItem>
											</DropdownMenuGroup>
											<DropdownMenuSeparator />
											<DropdownMenuGroup>
												<DropdownMenuItem
													variant="destructive"
													onClick={() => {
														setDeleteError("");
														setDeleteTarget(field);
													}}
												>
													<Trash2Icon />
													{m.field_delete()}
												</DropdownMenuItem>
											</DropdownMenuGroup>
										</DropdownMenuContent>
									</DropdownMenu>
								)}
							</li>
						))}
					</ul>
				)}
			</CardContent>

			{canWrite && createOpen && (
				<FieldDialog
					workspaceId={workspaceId}
					open
					onOpenChange={(open) => {
						if (!open) setCreateOpen(false);
					}}
				/>
			)}

			{canWrite && editTarget && (
				<FieldDialog
					key={editTarget.id}
					workspaceId={workspaceId}
					field={editTarget}
					open
					onOpenChange={(open) => {
						if (!open) setEditTarget(null);
					}}
				/>
			)}

			{canWrite && deleteTarget && (
				<AlertDialog
					open
					onOpenChange={(open) => {
						if (!open && !deleting) {
							setDeleteTarget(null);
							setDeleteError("");
						}
					}}
				>
					<AlertDialogContent>
						<AlertDialogHeader>
							<AlertDialogTitle>{m.field_delete()}</AlertDialogTitle>
							<AlertDialogDescription>
								{m.field_delete_confirm({ name: deleteTarget.name })}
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
			)}
		</Card>
	);
}

/** The New and Edit Field dialog, with the option-row editor for select and multi select Fields. */
function FieldDialog({
	workspaceId,
	field,
	open,
	onOpenChange,
}: {
	workspaceId: string;
	field?: FieldDefinition;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}) {
	const router = useRouter();
	const nextKeyRef = useRef(field?.options.length ?? 0);
	const nameId = field ? `edit-field-${field.id}-name` : "new-field-name";
	const keyId = field ? `edit-field-${field.id}-key` : "new-field-key";
	const form = useForm({
		defaultValues: {
			name: field?.name ?? "",
			key: field?.key ?? "",
			type: field?.type ?? ("text" as FieldType),
			options: optionsToRows(field?.options ?? []).map(
				(row, index) =>
					({
						key: index + 1,
						id: row.id,
						label: row.label,
						color: row.color ?? "",
					}) as OptionDraft,
			),
		},
		validators: { onSubmit: fieldDialogSchema(!!field) },
		onSubmit: async ({ value, formApi }) => {
			const trimmedName = value.name.trim();
			const options: FieldOption[] = selectTypes.includes(value.type)
				? rowsToOptions(
						value.options.map((row) => ({
							id: row.id,
							label: row.label,
							color: row.color || undefined,
						})),
					)
				: [];
			try {
				if (field) {
					throwEdenError(
						await api()
							.api.workspaces({ id: workspaceId })
							.fields({ fieldId: field.id })
							.patch({
								name: trimmedName,
								type: value.type,
								options,
							}),
					);
				} else {
					throwEdenError(
						await api().api.workspaces({ id: workspaceId }).fields.post({
							key: value.key.trim(),
							name: trimmedName,
							type: value.type,
							options,
						}),
					);
				}
			} catch (e) {
				formApi.setErrorMap({ onSubmit: fieldDialogFormErrors(e) });
				return;
			}
			await router.invalidate();
			onOpenChange(false);
		},
	});
	const isSubmitting = useSelector(form.store, (state) => state.isSubmitting);
	const type = useSelector(form.store, (state) => state.values.type);
	const error = useSelector(form.store, (state) =>
		formErrorMessage(state.errorMap.onSubmit),
	);

	function close() {
		if (isSubmitting) return;
		onOpenChange(false);
	}

	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				if (next) onOpenChange(true);
				else close();
			}}
		>
			<DialogContent className="sm:max-w-lg">
				<DialogHeader>
					<DialogTitle>
						{field ? m.field_edit_title() : m.field_new()}
					</DialogTitle>
					<DialogDescription>
						{field ? m.field_edit_hint() : m.field_new_hint()}
					</DialogDescription>
				</DialogHeader>
				<form
					onSubmit={(event) => {
						event.preventDefault();
						if (!isSubmitting) void form.handleSubmit();
					}}
					className="flex flex-col gap-4"
				>
					<FieldGroup className="gap-4">
						<form.Field name="name">
							{(fieldState) => {
								const isInvalid =
									fieldState.state.meta.isTouched &&
									!fieldState.state.meta.isValid;
								return (
									<Field
										data-invalid={isInvalid}
										data-disabled={isSubmitting || undefined}
									>
										<FieldLabel htmlFor={nameId}>{m.field_name()}</FieldLabel>
										<Input
											id={nameId}
											name={fieldState.name}
											value={fieldState.state.value}
											maxLength={80}
											disabled={isSubmitting}
											aria-invalid={isInvalid}
											onBlur={fieldState.handleBlur}
											onChange={(event) =>
												fieldState.handleChange(event.currentTarget.value)
											}
										/>
										<FieldError errors={fieldState.state.meta.errors} />
									</Field>
								);
							}}
						</form.Field>
						<form.Field name="key">
							{(fieldState) => {
								const isInvalid =
									fieldState.state.meta.isTouched &&
									!fieldState.state.meta.isValid;
								return (
									<Field
										data-invalid={isInvalid}
										data-disabled={isSubmitting || !!field || undefined}
									>
										<FieldLabel htmlFor={keyId}>{m.field_key()}</FieldLabel>
										<Input
											id={keyId}
											name={fieldState.name}
											value={fieldState.state.value}
											maxLength={40}
											disabled={isSubmitting || !!field}
											aria-invalid={isInvalid}
											onBlur={fieldState.handleBlur}
											onChange={(event) =>
												fieldState.handleChange(event.currentTarget.value)
											}
										/>
										<FieldDescription>{m.field_key_hint()}</FieldDescription>
										<FieldError errors={fieldState.state.meta.errors} />
									</Field>
								);
							}}
						</form.Field>
						<form.Field name="type">
							{(fieldState) => {
								const isInvalid =
									fieldState.state.meta.isTouched &&
									!fieldState.state.meta.isValid;
								return (
									<Field
										data-invalid={isInvalid}
										data-disabled={isSubmitting || undefined}
									>
										<FieldLabel htmlFor={`${nameId}-type`}>
											{m.field_type()}
										</FieldLabel>
										<Select
											items={fieldTypes.map((value) => ({
												value,
												label: fieldTypeLabels[value](),
											}))}
											value={fieldState.state.value}
											disabled={isSubmitting}
											onValueChange={(value) => {
												if (!value) return;
												fieldState.handleChange(value as FieldType);
											}}
										>
											<SelectTrigger
												id={`${nameId}-type`}
												aria-label={m.field_type()}
												aria-invalid={isInvalid}
											>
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
										<FieldError errors={fieldState.state.meta.errors} />
									</Field>
								);
							}}
						</form.Field>
						{selectTypes.includes(type) && (
							<form.Field name="options">
								{(optionsField) => {
									const rows = optionsField.state.value;
									const isInvalid =
										optionsField.state.meta.isTouched &&
										!optionsField.state.meta.isValid;
									const updateRow = (
										rowKey: number,
										patch: Partial<Pick<OptionDraft, "label" | "color">>,
									) => {
										optionsField.handleChange(
											rows.map((row) =>
												row.key === rowKey ? { ...row, ...patch } : row,
											),
										);
									};
									const addRow = () => {
										optionsField.handleChange([
											...rows,
											{ key: ++nextKeyRef.current, label: "", color: "" },
										]);
									};
									const removeRow = (rowKey: number) => {
										optionsField.handleChange(
											rows.filter((row) => row.key !== rowKey),
										);
									};
									return (
										<Field
											data-invalid={isInvalid}
											data-disabled={isSubmitting || undefined}
										>
											<div className="flex items-center justify-between gap-2">
												<FieldLabel>{m.field_options()}</FieldLabel>
												<Button
													type="button"
													variant="outline"
													size="sm"
													disabled={isSubmitting}
													onClick={addRow}
												>
													<PlusIcon data-icon="inline-start" />
													{m.field_option_add()}
												</Button>
											</div>
											<div className="flex flex-col gap-2">
												{rows.length === 0 && (
													<FieldDescription>
														{m.field_options_none()}
													</FieldDescription>
												)}
												{rows.map((row, index) => (
													<div
														key={row.key}
														className="flex items-center gap-2"
													>
														<Input
															type="color"
															aria-label={`${m.field_option_color()} ${index + 1}`}
															title={m.field_option_color()}
															value={row.color || "#64748b"}
															disabled={isSubmitting}
															className="h-8 w-10 shrink-0 cursor-pointer p-1"
															onChange={(event) =>
																updateRow(row.key, {
																	color: event.currentTarget.value,
																})
															}
														/>
														{row.color && (
															<Button
																type="button"
																variant="ghost"
																size="icon-sm"
																aria-label={`${m.field_option_color_clear()} ${index + 1}`}
																disabled={isSubmitting}
																onClick={() =>
																	updateRow(row.key, { color: "" })
																}
															>
																<XIcon />
															</Button>
														)}
														<Input
															aria-label={`${m.field_option_label()} ${index + 1}`}
															placeholder={m.field_option_label()}
															value={row.label}
															maxLength={80}
															disabled={isSubmitting}
															aria-invalid={
																isInvalid && !row.label.trim()
																	? true
																	: undefined
															}
															onChange={(event) =>
																updateRow(row.key, {
																	label: event.currentTarget.value,
																})
															}
														/>
														<Button
															type="button"
															variant="ghost"
															size="icon-sm"
															aria-label={`${m.field_option_remove()} ${index + 1}`}
															disabled={isSubmitting}
															onClick={() => removeRow(row.key)}
														>
															<Trash2Icon />
														</Button>
													</div>
												))}
											</div>
											<FieldDescription>
												{m.field_options_hint()}
											</FieldDescription>
											<FieldError errors={optionsField.state.meta.errors} />
										</Field>
									);
								}}
							</form.Field>
						)}
					</FieldGroup>
					{error && (
						<Alert variant="destructive">
							<AlertDescription>{error}</AlertDescription>
						</Alert>
					)}
					<DialogFooter>
						<Button
							type="button"
							variant="outline"
							disabled={isSubmitting}
							onClick={close}
						>
							{m.cancel()}
						</Button>
						<Button type="submit" disabled={isSubmitting}>
							{field ? m.save() : m.field_create()}
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}
