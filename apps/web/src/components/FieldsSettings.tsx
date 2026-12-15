import { useRouter } from "@tanstack/react-router";
import {
	MoreHorizontalIcon,
	PencilIcon,
	PlusIcon,
	Trash2Icon,
	XIcon,
} from "lucide-react";
import { useRef, useState } from "react";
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

/** The Settings tab's Fields: Field Definitions with create/edit dialogs and delete confirmation. */
export function FieldsSettings({
	projectId,
	fields,
	canWrite,
	readOnlyNotice,
}: {
	projectId: string;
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
					.api.projects({ id: projectId })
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
					projectId={projectId}
					open
					onOpenChange={(open) => {
						if (!open) setCreateOpen(false);
					}}
				/>
			)}

			{canWrite && editTarget && (
				<FieldDialog
					key={editTarget.id}
					projectId={projectId}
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
	projectId,
	field,
	open,
	onOpenChange,
}: {
	projectId: string;
	field?: FieldDefinition;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}) {
	const router = useRouter();
	const [name, setName] = useState(field?.name ?? "");
	const [key, setKey] = useState(field?.key ?? "");
	const [type, setType] = useState<FieldType>(field?.type ?? "text");
	const nextKeyRef = useRef(field?.options.length ?? 0);
	const [rows, setRows] = useState<OptionDraft[]>(() =>
		optionsToRows(field?.options ?? []).map((row, index) => ({
			key: index + 1,
			id: row.id,
			label: row.label,
			color: row.color ?? "",
		})),
	);
	const [nameError, setNameError] = useState("");
	const [keyError, setKeyError] = useState("");
	const [optionsError, setOptionsError] = useState("");
	const [error, setError] = useState("");
	const [busy, setBusy] = useState(false);
	const nameId = field ? `edit-field-${field.id}-name` : "new-field-name";
	const keyId = field ? `edit-field-${field.id}-key` : "new-field-key";

	function close() {
		if (busy) return;
		onOpenChange(false);
	}

	function updateRow(
		rowKey: number,
		patch: Partial<Pick<OptionDraft, "label" | "color">>,
	) {
		setRows((current) =>
			current.map((row) => (row.key === rowKey ? { ...row, ...patch } : row)),
		);
		setOptionsError("");
		if (error) setError("");
	}

	function addRow() {
		setRows((current) => [
			...current,
			{ key: ++nextKeyRef.current, label: "", color: "" },
		]);
		setOptionsError("");
	}

	function removeRow(rowKey: number) {
		setRows((current) => current.filter((row) => row.key !== rowKey));
		setOptionsError("");
	}

	async function submit(event: React.FormEvent) {
		event.preventDefault();
		if (busy) return;
		const trimmedName = name.trim();
		const trimmedKey = key.trim();
		let invalid = false;
		if (!trimmedName) {
			setNameError(m.issue_error_required());
			invalid = true;
		} else setNameError("");
		if (!field && !trimmedKey) {
			setKeyError(m.issue_error_required());
			invalid = true;
		} else setKeyError("");

		let options: FieldOption[] = [];
		if (selectTypes.includes(type)) {
			if (rows.some((row) => !row.label.trim())) {
				setOptionsError(m.field_option_label_required());
				invalid = true;
			} else {
				setOptionsError("");
				options = rowsToOptions(
					rows.map((row) => ({
						id: row.id,
						label: row.label,
						color: row.color || undefined,
					})),
				);
			}
		} else {
			setOptionsError("");
		}
		if (invalid) return;

		setError("");
		setBusy(true);
		try {
			if (field) {
				throwEdenError(
					await api()
						.api.projects({ id: projectId })
						.fields({ fieldId: field.id })
						.patch({
							name: trimmedName,
							type,
							options,
						}),
				);
			} else {
				throwEdenError(
					await api().api.projects({ id: projectId }).fields.post({
						key: trimmedKey,
						name: trimmedName,
						type,
						options,
					}),
				);
			}
			await router.invalidate();
			onOpenChange(false);
		} catch (e) {
			setError(issueErrorText(e));
		} finally {
			setBusy(false);
		}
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
				<form onSubmit={submit} className="flex flex-col gap-4">
					<FieldGroup className="gap-4">
						<Field
							data-invalid={nameError ? true : undefined}
							data-disabled={busy || undefined}
						>
							<FieldLabel htmlFor={nameId}>{m.field_name()}</FieldLabel>
							<Input
								id={nameId}
								value={name}
								maxLength={80}
								disabled={busy}
								aria-invalid={nameError ? true : undefined}
								onChange={(event) => {
									setName(event.currentTarget.value);
									if (nameError) setNameError("");
									if (error) setError("");
								}}
							/>
							{nameError && <FieldError>{nameError}</FieldError>}
						</Field>
						<Field
							data-invalid={keyError ? true : undefined}
							data-disabled={busy || !!field || undefined}
						>
							<FieldLabel htmlFor={keyId}>{m.field_key()}</FieldLabel>
							<Input
								id={keyId}
								value={key}
								maxLength={40}
								disabled={busy || !!field}
								aria-invalid={keyError ? true : undefined}
								onChange={(event) => {
									setKey(event.currentTarget.value);
									if (keyError) setKeyError("");
									if (error) setError("");
								}}
							/>
							<FieldDescription>{m.field_key_hint()}</FieldDescription>
							{keyError && <FieldError>{keyError}</FieldError>}
						</Field>
						<Field data-disabled={busy || undefined}>
							<FieldLabel htmlFor={`${nameId}-type`}>
								{m.field_type()}
							</FieldLabel>
							<Select
								items={fieldTypes.map((value) => ({
									value,
									label: fieldTypeLabels[value](),
								}))}
								value={type}
								disabled={busy}
								onValueChange={(value) => {
									if (!value) return;
									setType(value as FieldType);
									setOptionsError("");
									if (error) setError("");
								}}
							>
								<SelectTrigger
									id={`${nameId}-type`}
									aria-label={m.field_type()}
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
						</Field>
						{selectTypes.includes(type) && (
							<Field
								data-invalid={optionsError ? true : undefined}
								data-disabled={busy || undefined}
							>
								<div className="flex items-center justify-between gap-2">
									<FieldLabel>{m.field_options()}</FieldLabel>
									<Button
										type="button"
										variant="outline"
										size="sm"
										disabled={busy}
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
										<div key={row.key} className="flex items-center gap-2">
											<Input
												type="color"
												aria-label={`${m.field_option_color()} ${index + 1}`}
												title={m.field_option_color()}
												value={row.color || "#64748b"}
												disabled={busy}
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
													disabled={busy}
													onClick={() => updateRow(row.key, { color: "" })}
												>
													<XIcon />
												</Button>
											)}
											<Input
												aria-label={`${m.field_option_label()} ${index + 1}`}
												placeholder={m.field_option_label()}
												value={row.label}
												maxLength={80}
												disabled={busy}
												aria-invalid={
													optionsError && !row.label.trim() ? true : undefined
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
												disabled={busy}
												onClick={() => removeRow(row.key)}
											>
												<Trash2Icon />
											</Button>
										</div>
									))}
								</div>
								<FieldDescription>{m.field_options_hint()}</FieldDescription>
								{optionsError && <FieldError>{optionsError}</FieldError>}
							</Field>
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
							disabled={busy}
							onClick={close}
						>
							{m.cancel()}
						</Button>
						<Button type="submit" disabled={busy}>
							{field ? m.save() : m.field_create()}
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}
