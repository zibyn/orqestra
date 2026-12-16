import { useForm, useSelector } from "@tanstack/react-form";
import { useRouter } from "@tanstack/react-router";
import {
	ArrowDownIcon,
	ArrowUpIcon,
	GripVerticalIcon,
	MoreHorizontalIcon,
	PencilIcon,
	PlusIcon,
	Trash2Icon,
	XIcon,
} from "lucide-react";
import { useState } from "react";
import { z } from "zod";
import { TypeMark } from "#/components/IssueCard";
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
import {
	Empty,
	EmptyDescription,
	EmptyHeader,
	EmptyTitle,
} from "#/components/ui/empty";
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
import { RadioGroup, RadioGroupItem } from "#/components/ui/radio-group";
import { Separator } from "#/components/ui/separator";
import { Switch } from "#/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "#/components/ui/tabs";
import { api, ok } from "#/lib/api";
import {
	type FormError,
	type FormErrors,
	formErrorMessage,
} from "#/lib/form-errors";
import {
	type FieldDefinition,
	fieldTypeLabels,
	type IssueType,
	issueErrorText,
	type TypeField,
	type TypeFields,
	throwEdenError,
} from "#/lib/issues";
import { cn } from "#/lib/utils";
import { m } from "#/paraglide/messages";

const issueTypeSchema = z.object({
	name: z.string().trim().min(1, m.issue_error_required()),
	icon: z.string(),
	color: z.string(),
});

const attachFieldSchema = z.object({
	fieldId: z.string().min(1, m.issue_error_required()),
	required: z.boolean(),
});

const issueTypeFieldNames = new Set(["name", "icon", "color"]);
const attachFieldFieldNames = new Set(["fieldId"]);

/** A failed Issue Type or attachment save as form errors, with known fields keyed by the form's fields. */
function issueFormErrors(
	error: unknown,
	fieldNames: ReadonlySet<string>,
): FormErrors {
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
		if (fieldNames.has(field)) fields[field] = fieldError;
		else form = fieldError;
	}
	return form ? { form, fields } : { fields };
}

/** The Settings tab's Issue Types: a Type list beside the selected Type and its attached Fields. */
export function IssueTypesSettings({
	workspaceId,
	types,
	fields,
	typeFields,
	canWrite,
	readOnlyNotice,
}: {
	workspaceId: string;
	types: IssueType[];
	fields: FieldDefinition[];
	typeFields: TypeFields;
	canWrite: boolean;
	readOnlyNotice?: string;
}) {
	const router = useRouter();
	const ordered = [...types].sort((a, b) => a.position - b.position);
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const selected =
		ordered.find((type) => type.id === selectedId) ??
		ordered.find((type) => type.isDefault) ??
		ordered[0] ??
		null;
	const attached = selected
		? [...(typeFields[selected.id] ?? [])].sort(
				(a, b) => a.position - b.position,
			)
		: [];
	const attachable = fields.filter(
		(field) => !attached.some((item) => item.id === field.id),
	);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const [createOpen, setCreateOpen] = useState(false);
	const [editTarget, setEditTarget] = useState<IssueType | null>(null);
	const [deleteTarget, setDeleteTarget] = useState<IssueType | null>(null);
	const [deleting, setDeleting] = useState(false);
	const [deleteError, setDeleteError] = useState("");
	const [addOpen, setAddOpen] = useState(false);

	async function act(action: () => Promise<unknown>) {
		setBusy(true);
		setError("");
		try {
			throwEdenError(await action());
			await router.invalidate();
		} catch (e) {
			setError(issueErrorText(e));
			await router.invalidate();
		} finally {
			setBusy(false);
		}
	}

	function selectType(typeId: string) {
		setSelectedId(typeId);
		setAddOpen(false);
		setError("");
	}

	async function moveType(index: number, delta: number) {
		const target = index + delta;
		if (target < 0 || target >= ordered.length || busy) return;
		const next = [...ordered];
		[next[index], next[target]] = [next[target], next[index]];
		await act(() =>
			Promise.all(
				next.map((type, position) =>
					type.position === position
						? null
						: api()
								.api.workspaces({ id: workspaceId })
								["issue-types"]({ typeId: type.id })
								.patch({ position }),
				),
			),
		);
	}

	async function makeDefault(type: IssueType) {
		await act(() =>
			api()
				.api.workspaces({ id: workspaceId })
				["issue-types"]({ typeId: type.id })
				.patch({ isDefault: true }),
		);
	}

	async function toggleRequired(field: TypeField, required: boolean) {
		if (!selected) return;
		await act(() =>
			api()
				.api.workspaces({ id: workspaceId })
				["issue-types"]({ typeId: selected.id })
				.fields.post({
					fieldId: field.id,
					required,
					position: field.position,
				}),
		);
	}

	async function detachField(field: TypeField) {
		if (!selected) return;
		await act(() =>
			api()
				.api.workspaces({ id: workspaceId })
				["issue-types"]({ typeId: selected.id })
				.fields({ fieldId: field.id })
				.delete(),
		);
	}

	async function moveField(from: number, to: number) {
		if (!selected || busy || from === to || to < 0 || to >= attached.length)
			return;
		const next = [...attached];
		const [picked] = next.splice(from, 1);
		next.splice(to, 0, picked);
		await act(() =>
			Promise.all(
				next.map((item, position) =>
					item.position === position
						? null
						: api()
								.api.workspaces({ id: workspaceId })
								["issue-types"]({ typeId: selected.id })
								.fields.post({
									fieldId: item.id,
									required: item.required,
									position,
								}),
				),
			),
		);
	}

	async function confirmDelete() {
		if (!deleteTarget || deleting) return;
		setDeleting(true);
		setDeleteError("");
		try {
			throwEdenError(
				await api()
					.api.workspaces({ id: workspaceId })
					["issue-types"]({ typeId: deleteTarget.id })
					.delete(),
			);
			if (selectedId === deleteTarget.id) setSelectedId(null);
			setDeleteTarget(null);
			await router.invalidate();
		} catch (e) {
			setDeleteError(issueErrorText(e));
		} finally {
			setDeleting(false);
		}
	}

	const selectedIndex = selected
		? ordered.findIndex((type) => type.id === selected.id)
		: -1;

	return (
		<Card>
			<CardHeader>
				<CardTitle>{m.issue_type_settings()}</CardTitle>
				<CardDescription>{m.issue_type_settings_hint()}</CardDescription>
				{canWrite && (
					<CardAction>
						<Button type="button" onClick={() => setCreateOpen(true)}>
							<PlusIcon data-icon="inline-start" />
							{m.issue_type_new()}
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
							<EmptyTitle>{m.issue_type_none()}</EmptyTitle>
						</EmptyHeader>
					</Empty>
				) : (
					<Tabs
						orientation="vertical"
						value={selected?.id ?? null}
						onValueChange={(value) => {
							if (typeof value === "string") selectType(value);
						}}
						className="grid gap-4 md:grid-cols-[minmax(11rem,14rem)_minmax(0,1fr)]"
					>
						<TabsList
							variant="line"
							aria-label={m.issue_type_settings()}
							className="w-full items-stretch gap-0 md:self-start"
						>
							{ordered.map((type) => (
								<TabsTrigger
									key={type.id}
									value={type.id}
									className="h-auto flex-row items-center justify-start gap-2 rounded-md px-3 py-2 text-left whitespace-normal data-active:bg-muted"
								>
									<TypeMark type={type} />
									<span className="min-w-0 flex-1 truncate">{type.name}</span>
									{type.isDefault && (
										<Badge variant="outline">{m.issue_type_default()}</Badge>
									)}
								</TabsTrigger>
							))}
						</TabsList>

						{selected && (
							<TabsContent value={selected.id} className="min-w-0">
								<IssueTypeDetail
									key={selected.id}
									type={selected}
									attached={attached}
									canWrite={canWrite}
									busy={busy}
									first={selectedIndex <= 0}
									last={selectedIndex === ordered.length - 1}
									onEdit={() => setEditTarget(selected)}
									onDelete={() => {
										setDeleteError("");
										setDeleteTarget(selected);
									}}
									onMove={(delta) => void moveType(selectedIndex, delta)}
									onMakeDefault={() => void makeDefault(selected)}
									onAddField={() => setAddOpen(true)}
									onToggleRequired={(field, required) =>
										void toggleRequired(field, required)
									}
									onRemoveField={(field) => void detachField(field)}
									onMoveField={(from, to) => void moveField(from, to)}
								/>
							</TabsContent>
						)}
					</Tabs>
				)}
			</CardContent>

			{canWrite && createOpen && (
				<IssueTypeDialog
					workspaceId={workspaceId}
					open
					onOpenChange={(open) => {
						if (!open) setCreateOpen(false);
					}}
					onCreated={(typeId) => {
						setSelectedId(typeId);
						setCreateOpen(false);
					}}
				/>
			)}

			{canWrite && editTarget && (
				<IssueTypeDialog
					key={editTarget.id}
					workspaceId={workspaceId}
					type={editTarget}
					open
					onOpenChange={(open) => {
						if (!open) setEditTarget(null);
					}}
				/>
			)}

			{canWrite && selected && addOpen && (
				<AttachFieldDialog
					workspaceId={workspaceId}
					typeId={selected.id}
					fields={attachable}
					attachedCount={attached.length}
					open
					onOpenChange={(open) => {
						if (!open) setAddOpen(false);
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
							<AlertDialogTitle>{m.issue_type_delete()}</AlertDialogTitle>
							<AlertDialogDescription>
								{m.issue_type_delete_confirm({ name: deleteTarget.name })}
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

/** One selected Issue Type: its identity and actions, then its attached Fields in order. */
function IssueTypeDetail({
	type,
	attached,
	canWrite,
	busy,
	first,
	last,
	onEdit,
	onDelete,
	onMove,
	onMakeDefault,
	onAddField,
	onToggleRequired,
	onRemoveField,
	onMoveField,
}: {
	type: IssueType;
	attached: TypeField[];
	canWrite: boolean;
	busy: boolean;
	first: boolean;
	last: boolean;
	onEdit: () => void;
	onDelete: () => void;
	onMove: (delta: number) => void;
	onMakeDefault: () => void;
	onAddField: () => void;
	onToggleRequired: (field: TypeField, required: boolean) => void;
	onRemoveField: (field: TypeField) => void;
	onMoveField: (from: number, to: number) => void;
}) {
	const [draggingId, setDraggingId] = useState<string | null>(null);
	const [dragOverId, setDragOverId] = useState<string | null>(null);

	return (
		<Card>
			<CardHeader>
				<div className="flex min-w-0 items-center gap-3">
					<TypeMark type={type} />
					<CardTitle className="min-w-0 truncate">{type.name}</CardTitle>
				</div>
				<CardDescription className="flex flex-wrap items-center gap-2">
					{type.isDefault && (
						<Badge variant="outline">{m.issue_type_default()}</Badge>
					)}
					{type.icon && (
						<span className="rounded bg-muted px-1.5 py-0.5">{type.icon}</span>
					)}
					{type.color && (
						<span className="inline-flex items-center gap-1">
							<span
								className="size-3 rounded-full border"
								style={{ backgroundColor: type.color }}
							/>
							{type.color}
						</span>
					)}
				</CardDescription>
				{canWrite && (
					<CardAction>
						<DropdownMenu>
							<DropdownMenuTrigger
								render={
									<Button
										type="button"
										variant="ghost"
										size="icon-sm"
										aria-label={`${m.admin_workspaces_actions()} ${type.name}`}
										disabled={busy}
									/>
								}
							>
								<MoreHorizontalIcon />
							</DropdownMenuTrigger>
							<DropdownMenuContent align="end">
								<DropdownMenuGroup>
									<DropdownMenuItem disabled={busy} onClick={onEdit}>
										<PencilIcon />
										{m.edit()}
									</DropdownMenuItem>
									{!type.isDefault && (
										<DropdownMenuItem disabled={busy} onClick={onMakeDefault}>
											{m.issue_type_make_default()}
										</DropdownMenuItem>
									)}
									<DropdownMenuItem
										disabled={busy || first}
										onClick={() => onMove(-1)}
									>
										<ArrowUpIcon />
										{m.issue_type_move_up()}
									</DropdownMenuItem>
									<DropdownMenuItem
										disabled={busy || last}
										onClick={() => onMove(1)}
									>
										<ArrowDownIcon />
										{m.issue_type_move_down()}
									</DropdownMenuItem>
								</DropdownMenuGroup>
								<DropdownMenuSeparator />
								<DropdownMenuGroup>
									<DropdownMenuItem
										variant="destructive"
										disabled={busy}
										onClick={onDelete}
									>
										<Trash2Icon />
										{m.issue_type_delete()}
									</DropdownMenuItem>
								</DropdownMenuGroup>
							</DropdownMenuContent>
						</DropdownMenu>
					</CardAction>
				)}
			</CardHeader>
			<CardContent className="flex flex-col gap-3">
				<Separator />
				<div className="flex flex-col gap-2">
					<div className="flex flex-wrap items-center justify-between gap-2">
						<span className="text-xs font-medium text-muted-foreground">
							{m.issue_type_fields()}
						</span>
						{canWrite && (
							<Button
								type="button"
								variant="outline"
								size="sm"
								disabled={busy}
								onClick={onAddField}
							>
								<PlusIcon data-icon="inline-start" />
								{m.issue_type_field_add()}
							</Button>
						)}
					</div>
					{attached.length === 0 ? (
						<Empty className="border p-6">
							<EmptyHeader>
								<EmptyDescription>
									{m.issue_type_fields_none()}
								</EmptyDescription>
							</EmptyHeader>
						</Empty>
					) : (
						<ul className="flex flex-col divide-y rounded-lg border">
							{attached.map((field, index) => {
								const dragging = draggingId === field.id;
								const dragOver = dragOverId === field.id;
								return (
									<li
										key={field.id}
										className={cn(
											"flex flex-wrap items-center gap-2 px-2 py-1.5 transition-colors",
											dragging && "opacity-50",
											dragOver && "bg-muted/60",
										)}
										onDragOver={
											canWrite
												? (event) => {
														if (busy) return;
														event.preventDefault();
														event.dataTransfer.dropEffect = "move";
														if (draggingId && draggingId !== field.id)
															setDragOverId(field.id);
													}
												: undefined
										}
										onDrop={
											canWrite
												? (event) => {
														if (busy) return;
														event.preventDefault();
														const draggedId =
															event.dataTransfer.getData("text/type-field-id");
														const from = attached.findIndex(
															(item) => item.id === draggedId,
														);
														const to = attached.findIndex(
															(item) => item.id === field.id,
														);
														if (from >= 0 && to >= 0) onMoveField(from, to);
														setDraggingId(null);
														setDragOverId(null);
													}
												: undefined
										}
									>
										{canWrite && (
											<span
												role="img"
												aria-label={m.issue_type_field_drag()}
												title={m.issue_type_field_drag()}
												draggable={!busy}
												onDragStart={(event) => {
													event.dataTransfer.setData(
														"text/type-field-id",
														field.id,
													);
													event.dataTransfer.effectAllowed = "move";
													setDraggingId(field.id);
												}}
												onDragEnd={() => {
													setDraggingId(null);
													setDragOverId(null);
												}}
												className={cn(
													"flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground active:cursor-grabbing",
													busy ? "cursor-default opacity-50" : "cursor-grab",
												)}
											>
												<GripVerticalIcon
													className="size-4"
													aria-hidden="true"
												/>
											</span>
										)}
										<span className="min-w-0 flex-1 truncate text-sm font-medium">
											{field.name}
										</span>
										<Badge variant="ghost">
											{fieldTypeLabels[field.type]()}
										</Badge>
										{canWrite ? (
											<>
												<Field
													orientation="horizontal"
													data-disabled={busy || undefined}
													className="w-auto gap-1.5"
												>
													<Switch
														id={`issue-type-field-required-${field.id}`}
														size="sm"
														checked={field.required}
														disabled={busy}
														onCheckedChange={(checked) =>
															onToggleRequired(field, checked)
														}
													/>
													<FieldLabel
														htmlFor={`issue-type-field-required-${field.id}`}
														className="text-xs font-normal text-muted-foreground"
													>
														{m.issue_type_field_required()}
													</FieldLabel>
												</Field>
												<DropdownMenu>
													<DropdownMenuTrigger
														render={
															<Button
																type="button"
																variant="ghost"
																size="icon-sm"
																aria-label={`${m.issue_type_field_actions()} ${field.name}`}
																disabled={busy}
															/>
														}
													>
														<MoreHorizontalIcon />
													</DropdownMenuTrigger>
													<DropdownMenuContent align="end">
														<DropdownMenuGroup>
															<DropdownMenuItem
																disabled={busy || index === 0}
																onClick={() => onMoveField(index, index - 1)}
															>
																<ArrowUpIcon />
																{m.issue_type_move_up()}
															</DropdownMenuItem>
															<DropdownMenuItem
																disabled={busy || index === attached.length - 1}
																onClick={() => onMoveField(index, index + 1)}
															>
																<ArrowDownIcon />
																{m.issue_type_move_down()}
															</DropdownMenuItem>
														</DropdownMenuGroup>
													</DropdownMenuContent>
												</DropdownMenu>
												<Button
													type="button"
													variant="ghost"
													size="icon-sm"
													aria-label={`${m.issue_type_field_detach()} ${field.name}`}
													disabled={busy}
													onClick={() => onRemoveField(field)}
												>
													<XIcon />
												</Button>
											</>
										) : (
											field.required && (
												<Badge variant="outline">
													{m.issue_type_field_required()}
												</Badge>
											)
										)}
									</li>
								);
							})}
						</ul>
					)}
				</div>
			</CardContent>
		</Card>
	);
}

/** The New and Edit Issue Type dialog: name, icon and color. */
function IssueTypeDialog({
	workspaceId,
	type,
	open,
	onOpenChange,
	onCreated,
}: {
	workspaceId: string;
	type?: IssueType;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	onCreated?: (typeId: string) => void;
}) {
	const router = useRouter();
	const nameId = type ? `edit-type-${type.id}-name` : "new-type-name";
	const iconId = type ? `edit-type-${type.id}-icon` : "new-type-icon";
	const colorId = type ? `edit-type-${type.id}-color` : "new-type-color";
	const form = useForm({
		defaultValues: {
			name: type?.name ?? "",
			icon: type?.icon ?? "",
			color: type?.color ?? "#64748b",
		},
		validators: { onSubmit: issueTypeSchema },
		onSubmit: async ({ value, formApi }) => {
			try {
				if (type) {
					throwEdenError(
						await api()
							.api.workspaces({ id: workspaceId })
							["issue-types"]({ typeId: type.id })
							.patch({
								name: value.name.trim(),
								icon: value.icon.trim() || null,
								color: value.color || null,
							}),
					);
					await router.invalidate();
					onOpenChange(false);
				} else {
					const created = await ok(
						api()
							.api.workspaces({ id: workspaceId })
							["issue-types"].post({
								name: value.name.trim(),
								icon: value.icon.trim() || null,
								color: value.color || null,
							}),
					);
					await router.invalidate();
					onCreated?.(created.id);
					onOpenChange(false);
				}
			} catch (e) {
				formApi.setErrorMap({
					onSubmit: issueFormErrors(e, issueTypeFieldNames),
				});
			}
		},
	});
	const isSubmitting = useSelector(form.store, (state) => state.isSubmitting);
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
			<DialogContent>
				<DialogHeader>
					<DialogTitle>
						{type ? m.issue_type_edit_title() : m.issue_type_new()}
					</DialogTitle>
					<DialogDescription>
						{type ? m.issue_type_edit_hint() : m.issue_type_new_hint()}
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
							{(field) => {
								const isInvalid =
									field.state.meta.isTouched && !field.state.meta.isValid;
								return (
									<Field
										data-invalid={isInvalid}
										data-disabled={isSubmitting || undefined}
									>
										<FieldLabel htmlFor={nameId}>
											{m.issue_type_name()}
										</FieldLabel>
										<Input
											id={nameId}
											name={field.name}
											value={field.state.value}
											maxLength={50}
											disabled={isSubmitting}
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
						</form.Field>
						<div className="flex flex-wrap gap-3">
							<form.Field name="icon">
								{(field) => {
									const isInvalid =
										field.state.meta.isTouched && !field.state.meta.isValid;
									return (
										<Field
											className="w-28"
											data-invalid={isInvalid}
											data-disabled={isSubmitting || undefined}
										>
											<FieldLabel htmlFor={iconId}>
												{m.issue_type_icon()}
											</FieldLabel>
											<Input
												id={iconId}
												name={field.name}
												value={field.state.value}
												maxLength={8}
												placeholder="🐞"
												disabled={isSubmitting}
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
							</form.Field>
							<form.Field name="color">
								{(field) => {
									const isInvalid =
										field.state.meta.isTouched && !field.state.meta.isValid;
									return (
										<Field
											className="w-28"
											data-invalid={isInvalid}
											data-disabled={isSubmitting || undefined}
										>
											<FieldLabel htmlFor={colorId}>
												{m.issue_type_color()}
											</FieldLabel>
											<Input
												id={colorId}
												name={field.name}
												type="color"
												value={field.state.value}
												disabled={isSubmitting}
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
							</form.Field>
						</div>
						<FieldDescription>{m.issue_type_icon_hint()}</FieldDescription>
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
							{type ? m.save() : m.issue_type_create()}
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}

/** The Add field dialog: pick an unattached Field Definition and optionally require it. */
function AttachFieldDialog({
	workspaceId,
	typeId,
	fields,
	attachedCount,
	open,
	onOpenChange,
}: {
	workspaceId: string;
	typeId: string;
	fields: FieldDefinition[];
	attachedCount: number;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}) {
	const router = useRouter();
	const form = useForm({
		defaultValues: { fieldId: "", required: false },
		validators: { onSubmit: attachFieldSchema },
		onSubmit: async ({ value, formApi }) => {
			try {
				throwEdenError(
					await api()
						.api.workspaces({ id: workspaceId })
						["issue-types"]({ typeId })
						.fields.post({
							fieldId: value.fieldId,
							required: value.required,
							position: attachedCount,
						}),
				);
			} catch (e) {
				formApi.setErrorMap({
					onSubmit: issueFormErrors(e, attachFieldFieldNames),
				});
				return;
			}
			await router.invalidate();
			onOpenChange(false);
		},
	});
	const isSubmitting = useSelector(form.store, (state) => state.isSubmitting);
	const fieldId = useSelector(form.store, (state) => state.values.fieldId);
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
			<DialogContent>
				<DialogHeader>
					<DialogTitle>{m.issue_type_field_add()}</DialogTitle>
					<DialogDescription>{m.issue_type_field_add_hint()}</DialogDescription>
				</DialogHeader>
				<FieldGroup className="gap-4">
					{fields.length === 0 ? (
						<Empty className="border p-6">
							<EmptyHeader>
								<EmptyDescription>
									{m.issue_type_field_none_unattached()}
								</EmptyDescription>
							</EmptyHeader>
						</Empty>
					) : (
						<>
							<FieldSet className="gap-2">
								<FieldLegend variant="label">{m.field_settings()}</FieldLegend>
								<form.Field name="fieldId">
									{(fieldState) => {
										const isInvalid =
											fieldState.state.meta.isTouched &&
											!fieldState.state.meta.isValid;
										return (
											<Field data-invalid={isInvalid} className="gap-2">
												<RadioGroup
													aria-label={m.issue_type_field_add()}
													aria-invalid={isInvalid}
													value={fieldState.state.value || null}
													disabled={isSubmitting}
													onValueChange={(value) =>
														fieldState.handleChange(
															typeof value === "string" ? value : "",
														)
													}
													className="max-h-64 gap-1 overflow-y-auto rounded-lg border p-2"
												>
													{fields.map((field) => {
														const id = `attach-field-${field.id}`;
														return (
															<Field
																key={field.id}
																orientation="horizontal"
																data-disabled={isSubmitting || undefined}
																className="gap-2"
															>
																<RadioGroupItem
																	id={id}
																	value={field.id}
																	disabled={isSubmitting}
																/>
																<FieldLabel
																	htmlFor={id}
																	className="min-w-0 flex-1 justify-between gap-2 font-normal"
																>
																	<span className="min-w-0 flex-1 truncate">
																		{field.name}
																	</span>
																	<span className="flex shrink-0 items-center gap-1">
																		<Badge variant="outline">{field.key}</Badge>
																		<Badge variant="ghost">
																			{fieldTypeLabels[field.type]()}
																		</Badge>
																	</span>
																</FieldLabel>
															</Field>
														);
													})}
												</RadioGroup>
												<FieldError errors={fieldState.state.meta.errors} />
											</Field>
										);
									}}
								</form.Field>
							</FieldSet>
							<form.Field name="required">
								{(field) => (
									<Field
										orientation="horizontal"
										data-disabled={isSubmitting || undefined}
										className="w-auto gap-2"
									>
										<Switch
											id="attach-field-required"
											size="sm"
											checked={field.state.value}
											disabled={isSubmitting}
											onCheckedChange={(checked) => field.handleChange(checked)}
										/>
										<FieldLabel
											htmlFor="attach-field-required"
											className="font-normal"
										>
											{m.issue_type_field_required()}
										</FieldLabel>
									</Field>
								)}
							</form.Field>
						</>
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
					<Button
						type="button"
						disabled={isSubmitting || !fieldId}
						onClick={() => {
							if (!isSubmitting) void form.handleSubmit();
						}}
					>
						{m.issue_type_field_add()}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
