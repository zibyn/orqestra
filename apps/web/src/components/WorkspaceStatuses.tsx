import { useForm, useSelector } from "@tanstack/react-form";
import { useRouter } from "@tanstack/react-router";
import {
	ArrowDownIcon,
	ArrowUpIcon,
	CircleCheckIcon,
	CircleIcon,
	CircleXIcon,
	ContrastIcon,
	GripVerticalIcon,
	MoreHorizontalIcon,
	PencilIcon,
	PlusIcon,
	Trash2Icon,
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
import { statusErrorText } from "#/lib/collaboration";
import {
	type FormError,
	type FormErrors,
	formErrorMessage,
} from "#/lib/form-errors";
import {
	type StatusType,
	statusTypeLabels,
	throwEdenError,
	type WorkspaceStatus,
} from "#/lib/issues";
import { cn } from "#/lib/utils";
import { m } from "#/paraglide/messages";

const types = Object.keys(statusTypeLabels) as StatusType[];

/** The Status type glyph: todo ring, active half-filled circle (ContrastIcon), done check, canceled x. */
function StatusTypeIcon({ type }: { type: StatusType }) {
	const label = statusTypeLabels[type]();
	return (
		<span
			role="img"
			aria-label={label}
			title={label}
			className="inline-flex shrink-0 text-muted-foreground"
		>
			{type === "todo" && <CircleIcon className="size-4" aria-hidden="true" />}
			{type === "active" && (
				<ContrastIcon className="size-4" aria-hidden="true" />
			)}
			{type === "done" && (
				<CircleCheckIcon className="size-4" aria-hidden="true" />
			)}
			{type === "canceled" && (
				<CircleXIcon className="size-4" aria-hidden="true" />
			)}
		</span>
	);
}

/** A Workspace's Statuses in position order: create, rename inline, edit, reorder and delete them. */
export function WorkspaceStatuses({
	workspaceId,
	statuses,
	canWrite,
	readOnlyNotice,
}: {
	workspaceId: string;
	statuses: WorkspaceStatus[];
	canWrite: boolean;
	readOnlyNotice?: string;
}) {
	const router = useRouter();
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const [createOpen, setCreateOpen] = useState(false);
	const [editTarget, setEditTarget] = useState<WorkspaceStatus | null>(null);
	const [deleteTarget, setDeleteTarget] = useState<WorkspaceStatus | null>(
		null,
	);
	const [deleting, setDeleting] = useState(false);
	const [draggingId, setDraggingId] = useState<string | null>(null);
	const [dragOverId, setDragOverId] = useState<string | null>(null);
	const ordered = [...statuses].sort((a, b) => a.position - b.position);

	async function applyOrder(orderedStatuses: WorkspaceStatus[]) {
		setBusy(true);
		setError("");
		try {
			throwEdenError(
				await Promise.all(
					orderedStatuses.map((status, next) =>
						status.position === next
							? null
							: api()
									.api.workspaces({ id: workspaceId })
									.statuses({ statusId: status.id })
									.patch({ position: next }),
					),
				),
			);
			await router.invalidate();
		} catch (e) {
			setError(statusErrorText(e));
			await router.invalidate();
		} finally {
			setBusy(false);
		}
	}

	function moveStatus(from: number, to: number) {
		if (busy) return;
		if (from === to || to < 0 || to >= ordered.length) return;
		const next = [...ordered];
		const [picked] = next.splice(from, 1);
		next.splice(to, 0, picked);
		void applyOrder(next);
	}

	async function confirmDelete() {
		if (!deleteTarget || deleting) return;
		setDeleting(true);
		setError("");
		try {
			throwEdenError(
				await api()
					.api.workspaces({ id: workspaceId })
					.statuses({ statusId: deleteTarget.id })
					.delete(),
			);
			setDeleteTarget(null);
			await router.invalidate();
		} catch (e) {
			setError(statusErrorText(e));
			setDeleteTarget(null);
		} finally {
			setDeleting(false);
		}
	}

	return (
		<Card>
			<CardHeader>
				<CardTitle>{m.status_tab()}</CardTitle>
				<CardDescription>{m.status_hint()}</CardDescription>
				{canWrite && (
					<CardAction>
						<Button type="button" onClick={() => setCreateOpen(true)}>
							<PlusIcon data-icon="inline-start" />
							{m.status_new()}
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
							<EmptyTitle>{m.status_empty()}</EmptyTitle>
						</EmptyHeader>
					</Empty>
				) : (
					<ul className="flex flex-col divide-y rounded-xl border">
						{ordered.map((status, index) => (
							<StatusRow
								key={status.id}
								workspaceId={workspaceId}
								status={status}
								canWrite={canWrite}
								busy={busy}
								first={index === 0}
								last={index === ordered.length - 1}
								dragging={draggingId === status.id}
								dragOver={dragOverId === status.id}
								onMove={(delta) => moveStatus(index, index + delta)}
								onEdit={setEditTarget}
								onDelete={setDeleteTarget}
								onDragStart={() => setDraggingId(status.id)}
								onDragEnd={() => {
									setDraggingId(null);
									setDragOverId(null);
								}}
								onDragOver={(event) => {
									if (!canWrite) return;
									event.preventDefault();
									event.dataTransfer.dropEffect = "move";
									if (draggingId && draggingId !== status.id)
										setDragOverId(status.id);
								}}
								onDrop={(event) => {
									if (!canWrite) return;
									event.preventDefault();
									const draggedId =
										event.dataTransfer.getData("text/status-id");
									const from = ordered.findIndex((row) => row.id === draggedId);
									if (from >= 0) moveStatus(from, index);
									setDraggingId(null);
									setDragOverId(null);
								}}
							/>
						))}
					</ul>
				)}
			</CardContent>

			{canWrite && createOpen && (
				<StatusFormDialog
					workspaceId={workspaceId}
					open
					onOpenChange={(open) => {
						if (!open) setCreateOpen(false);
					}}
				/>
			)}

			{canWrite && editTarget && (
				<StatusFormDialog
					key={editTarget.id}
					workspaceId={workspaceId}
					status={editTarget}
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
						if (!open && !deleting) setDeleteTarget(null);
					}}
				>
					<AlertDialogContent>
						<AlertDialogHeader>
							<AlertDialogTitle>{m.status_delete()}</AlertDialogTitle>
							<AlertDialogDescription>
								{m.status_delete_confirm({ name: deleteTarget.name })}
							</AlertDialogDescription>
						</AlertDialogHeader>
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

/** One compact Status row: drag handle, type icon, inline name, type pill and row menu. */
function StatusRow({
	workspaceId,
	status,
	canWrite,
	busy,
	first,
	last,
	dragging,
	dragOver,
	onMove,
	onEdit,
	onDelete,
	onDragStart,
	onDragEnd,
	onDragOver,
	onDrop,
}: {
	workspaceId: string;
	status: WorkspaceStatus;
	canWrite: boolean;
	busy: boolean;
	first: boolean;
	last: boolean;
	dragging: boolean;
	dragOver: boolean;
	onMove: (delta: number) => void;
	onEdit: (status: WorkspaceStatus) => void;
	onDelete: (status: WorkspaceStatus) => void;
	onDragStart: () => void;
	onDragEnd: () => void;
	onDragOver: (event: React.DragEvent<HTMLLIElement>) => void;
	onDrop: (event: React.DragEvent<HTMLLIElement>) => void;
}) {
	const router = useRouter();
	const [name, setName] = useState(status.name);
	const [previousStatusName, setPreviousStatusName] = useState(status.name);
	const [inlineError, setInlineError] = useState("");
	const [saving, setSaving] = useState(false);
	const savingRef = useRef(false);
	const skipBlurRef = useRef(false);

	// a reloaded Status name replaces the inline draft, but typing stays local
	if (status.name !== previousStatusName) {
		setPreviousStatusName(status.name);
		setName(status.name);
	}

	async function commitRename() {
		if (!canWrite || busy || savingRef.current) return;
		const trimmed = name.trim();
		if (trimmed === status.name) {
			setName(status.name);
			setInlineError("");
			return;
		}
		if (!trimmed) {
			setInlineError(m.status_error_required());
			return;
		}
		savingRef.current = true;
		setSaving(true);
		setInlineError("");
		try {
			throwEdenError(
				await api()
					.api.workspaces({ id: workspaceId })
					.statuses({ statusId: status.id })
					.patch({ name: trimmed }),
			);
			setName(trimmed);
			await router.invalidate();
		} catch (e) {
			setInlineError(statusErrorText(e));
		} finally {
			savingRef.current = false;
			setSaving(false);
		}
	}

	function handleBlur() {
		if (skipBlurRef.current) {
			skipBlurRef.current = false;
			return;
		}
		void commitRename();
	}

	function handleKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
		if (event.key === "Enter") {
			event.preventDefault();
			event.currentTarget.blur();
		} else if (event.key === "Escape") {
			event.preventDefault();
			skipBlurRef.current = true;
			setName(status.name);
			setInlineError("");
			event.currentTarget.blur();
		}
	}

	const disabled = busy || saving;

	return (
		<li
			className={cn(
				"flex flex-wrap items-center gap-2 px-3 py-2 transition-colors",
				dragging && "opacity-50",
				dragOver && "bg-muted/60",
			)}
			onDragOver={canWrite ? onDragOver : undefined}
			onDrop={canWrite ? onDrop : undefined}
		>
			{canWrite && (
				<span
					role="img"
					aria-label={m.status_drag_handle()}
					title={m.status_drag_handle()}
					draggable={!disabled}
					onDragStart={(event) => {
						event.dataTransfer.setData("text/status-id", status.id);
						event.dataTransfer.effectAllowed = "move";
						onDragStart();
					}}
					onDragEnd={onDragEnd}
					className={cn(
						"flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground active:cursor-grabbing",
						disabled ? "cursor-default opacity-50" : "cursor-grab",
					)}
				>
					<GripVerticalIcon className="size-4" aria-hidden="true" />
				</span>
			)}
			<StatusTypeIcon type={status.type} />
			{canWrite ? (
				<Field
					data-invalid={inlineError ? true : undefined}
					data-disabled={disabled || undefined}
					className="min-w-0 flex-1 gap-1"
				>
					<Input
						aria-label={m.status_name()}
						aria-invalid={inlineError ? true : undefined}
						value={name}
						maxLength={50}
						disabled={busy}
						readOnly={saving}
						className="h-8 border-transparent bg-transparent px-1.5 py-0.5 font-medium shadow-none hover:border-input focus-visible:border-ring"
						onChange={(event) => {
							setName(event.currentTarget.value);
							if (inlineError) setInlineError("");
						}}
						onBlur={handleBlur}
						onKeyDown={handleKeyDown}
					/>
					{inlineError && (
						<FieldError className="px-1.5 text-xs">{inlineError}</FieldError>
					)}
				</Field>
			) : (
				<span className="min-w-0 flex-1 truncate font-medium">
					{status.name}
				</span>
			)}
			<Badge variant="outline">{statusTypeLabels[status.type]()}</Badge>
			{canWrite && (
				<DropdownMenu>
					<DropdownMenuTrigger
						render={
							<Button
								type="button"
								variant="ghost"
								size="icon-sm"
								aria-label={m.status_actions()}
								disabled={disabled}
							/>
						}
					>
						<MoreHorizontalIcon />
					</DropdownMenuTrigger>
					<DropdownMenuContent align="end">
						<DropdownMenuGroup>
							<DropdownMenuItem
								disabled={disabled}
								onClick={() => onEdit(status)}
							>
								<PencilIcon />
								{m.edit()}
							</DropdownMenuItem>
							<DropdownMenuItem
								disabled={disabled || first}
								onClick={() => onMove(-1)}
							>
								<ArrowUpIcon />
								{m.status_move_up()}
							</DropdownMenuItem>
							<DropdownMenuItem
								disabled={disabled || last}
								onClick={() => onMove(1)}
							>
								<ArrowDownIcon />
								{m.status_move_down()}
							</DropdownMenuItem>
						</DropdownMenuGroup>
						<DropdownMenuSeparator />
						<DropdownMenuGroup>
							<DropdownMenuItem
								variant="destructive"
								disabled={disabled}
								onClick={() => onDelete(status)}
							>
								<Trash2Icon />
								{m.status_delete()}
							</DropdownMenuItem>
						</DropdownMenuGroup>
					</DropdownMenuContent>
				</DropdownMenu>
			)}
		</li>
	);
}

const statusSchema = z.object({
	name: z
		.string()
		.trim()
		.min(1, m.status_error_required())
		.max(50, m.status_error_too_long()),
	type: z.enum(types as [StatusType, ...StatusType[]]),
});

const statusFieldNames = new Set(["name", "type"]);

/** A failed Status save as form errors, with known fields keyed by the form's fields. */
function statusFormErrors(error: unknown): FormErrors {
	const errors = (
		error as { value?: { errors?: Record<string, unknown> } } | null
	)?.value?.errors;
	if (!errors || !Object.keys(errors).length)
		return { form: { message: statusErrorText(error) }, fields: {} };
	const fields: Record<string, FormError> = {};
	let form: FormError | undefined;
	for (const [field, value] of Object.entries(errors)) {
		const fieldError = {
			message: statusErrorText({ value: { errors: { [field]: value } } }),
		};
		if (statusFieldNames.has(field)) fields[field] = fieldError;
		else form = fieldError;
	}
	return form ? { form, fields } : { fields };
}

/** The New status and Edit status dialog: a name and a Status type. */
function StatusFormDialog({
	workspaceId,
	status,
	open,
	onOpenChange,
}: {
	workspaceId: string;
	status?: WorkspaceStatus;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}) {
	const router = useRouter();
	const inputId = status ? `edit-status-name-${status.id}` : "new-status-name";
	const form = useForm({
		defaultValues: {
			name: status?.name ?? "",
			type: status?.type ?? "todo",
		},
		validators: { onSubmit: statusSchema },
		onSubmit: async ({ value, formApi }) => {
			try {
				if (status) {
					throwEdenError(
						await api()
							.api.workspaces({ id: workspaceId })
							.statuses({ statusId: status.id })
							.patch({ name: value.name.trim(), type: value.type }),
					);
				} else {
					throwEdenError(
						await api()
							.api.workspaces({ id: workspaceId })
							.statuses.post({ name: value.name.trim(), type: value.type }),
					);
				}
			} catch (e) {
				formApi.setErrorMap({ onSubmit: statusFormErrors(e) });
				return;
			}
			await router.invalidate();
			onOpenChange(false);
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
						{status ? m.status_edit_title() : m.status_new()}
					</DialogTitle>
					<DialogDescription>
						{status ? m.status_edit_hint() : m.status_add_hint()}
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
										<FieldLabel htmlFor={inputId}>{m.status_name()}</FieldLabel>
										<Input
											id={inputId}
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
						<form.Field name="type">
							{(field) => {
								const isInvalid =
									field.state.meta.isTouched && !field.state.meta.isValid;
								return (
									<Field
										data-invalid={isInvalid}
										data-disabled={isSubmitting || undefined}
									>
										<FieldLabel htmlFor={`${inputId}-type`}>
											{m.status_type()}
										</FieldLabel>
										<Select
											items={types.map((value) => ({
												value,
												label: statusTypeLabels[value](),
											}))}
											value={field.state.value}
											disabled={isSubmitting}
											onValueChange={(value) =>
												value && field.handleChange(value as StatusType)
											}
										>
											<SelectTrigger
												id={`${inputId}-type`}
												aria-label={m.status_type()}
												aria-invalid={isInvalid}
											>
												<SelectValue />
											</SelectTrigger>
											<SelectContent>
												<SelectGroup>
													{types.map((value) => (
														<SelectItem key={value} value={value}>
															{statusTypeLabels[value]()}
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
							{status ? m.save() : m.status_create()}
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}
