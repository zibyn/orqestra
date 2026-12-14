import { useRouter } from "@tanstack/react-router";
import {
	ArrowDownIcon,
	ArrowUpIcon,
	CircleCheckIcon,
	CircleIcon,
	CircleXIcon,
	GripVerticalIcon,
	MoreHorizontalIcon,
	PencilIcon,
	PlusIcon,
	Trash2Icon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Badge } from "#/components/ui/badge";
import { Button } from "#/components/ui/button";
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
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "#/components/ui/dropdown-menu";
import { Field, FieldError, FieldLabel } from "#/components/ui/field";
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
	type ProjectStatus,
	type StatusType,
	statusTypeLabels,
	throwEdenError,
} from "#/lib/issues";
import { cn } from "#/lib/utils";
import { m } from "#/paraglide/messages";

const types = Object.keys(statusTypeLabels) as StatusType[];

/** The Status type glyph: todo ring, active half-filled circle, done check, canceled x. */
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
				<svg
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					strokeWidth="2"
					strokeLinecap="round"
					strokeLinejoin="round"
					className="size-4"
					aria-hidden="true"
				>
					<circle cx="12" cy="12" r="9" />
					<path d="M12 3a9 9 0 0 1 0 18z" fill="currentColor" stroke="none" />
				</svg>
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

/** A Project's Statuses in position order: create, rename inline, edit, reorder and delete them. */
export function ProjectStatuses({
	projectId,
	statuses,
	canWrite,
	readOnlyNotice,
}: {
	projectId: string;
	statuses: ProjectStatus[];
	canWrite: boolean;
	readOnlyNotice?: string;
}) {
	const router = useRouter();
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const [createOpen, setCreateOpen] = useState(false);
	const [editTarget, setEditTarget] = useState<ProjectStatus | null>(null);
	const [deleteTarget, setDeleteTarget] = useState<ProjectStatus | null>(null);
	const [deleting, setDeleting] = useState(false);
	const [draggingId, setDraggingId] = useState<string | null>(null);
	const [dragOverId, setDragOverId] = useState<string | null>(null);
	const ordered = [...statuses].sort((a, b) => a.position - b.position);

	async function applyOrder(orderedStatuses: ProjectStatus[]) {
		setBusy(true);
		setError("");
		try {
			throwEdenError(
				await Promise.all(
					orderedStatuses.map((status, next) =>
						status.position === next
							? null
							: api()
									.api.projects({ id: projectId })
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
					.api.projects({ id: projectId })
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
		<section className="flex flex-col gap-4">
			<div className="flex flex-wrap items-start justify-between gap-3">
				<div className="min-w-0">
					<h2 className="text-base font-medium">{m.status_tab()}</h2>
					<p className="pt-1 text-sm text-muted-foreground">
						{m.status_hint()}
					</p>
				</div>
				{canWrite && (
					<Button type="button" onClick={() => setCreateOpen(true)}>
						<PlusIcon data-icon="inline-start" />
						{m.status_new()}
					</Button>
				)}
			</div>
			{readOnlyNotice && (
				<p className="rounded-lg border border-dashed px-3 py-2 text-sm text-muted-foreground">
					{readOnlyNotice}
				</p>
			)}
			{error && (
				<p role="alert" className="text-sm text-destructive">
					{error}
				</p>
			)}

			<ul className="flex flex-col divide-y rounded-xl border">
				{ordered.length === 0 && (
					<li className="px-4 py-6 text-center text-sm text-muted-foreground">
						{m.status_empty()}
					</li>
				)}
				{ordered.map((status, index) => (
					<StatusRow
						key={status.id}
						projectId={projectId}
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
							const draggedId = event.dataTransfer.getData("text/status-id");
							const from = ordered.findIndex((row) => row.id === draggedId);
							if (from >= 0) moveStatus(from, index);
							setDraggingId(null);
							setDragOverId(null);
						}}
					/>
				))}
			</ul>

			{canWrite && (
				<StatusFormDialog
					projectId={projectId}
					open={createOpen}
					onOpenChange={setCreateOpen}
				/>
			)}

			{canWrite && editTarget && (
				<StatusFormDialog
					key={editTarget.id}
					projectId={projectId}
					status={editTarget}
					open
					onOpenChange={(open) => {
						if (!open) setEditTarget(null);
					}}
				/>
			)}

			{canWrite && deleteTarget && (
				<Dialog
					open
					onOpenChange={(open) => {
						if (!open && !deleting) setDeleteTarget(null);
					}}
				>
					<DialogContent>
						<DialogHeader>
							<DialogTitle>{m.status_delete()}</DialogTitle>
							<DialogDescription>
								{m.status_delete_confirm({ name: deleteTarget.name })}
							</DialogDescription>
						</DialogHeader>
						<DialogFooter>
							<Button
								type="button"
								variant="outline"
								disabled={deleting}
								onClick={() => setDeleteTarget(null)}
							>
								{m.cancel()}
							</Button>
							<Button
								type="button"
								variant="destructive"
								disabled={deleting}
								onClick={() => void confirmDelete()}
							>
								{m.delete()}
							</Button>
						</DialogFooter>
					</DialogContent>
				</Dialog>
			)}
		</section>
	);
}

/** One compact Status row: drag handle, type icon, inline name, type pill and row menu. */
function StatusRow({
	projectId,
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
	projectId: string;
	status: ProjectStatus;
	canWrite: boolean;
	busy: boolean;
	first: boolean;
	last: boolean;
	dragging: boolean;
	dragOver: boolean;
	onMove: (delta: number) => void;
	onEdit: (status: ProjectStatus) => void;
	onDelete: (status: ProjectStatus) => void;
	onDragStart: () => void;
	onDragEnd: () => void;
	onDragOver: (event: React.DragEvent<HTMLLIElement>) => void;
	onDrop: (event: React.DragEvent<HTMLLIElement>) => void;
}) {
	const router = useRouter();
	const [name, setName] = useState(status.name);
	const [inlineError, setInlineError] = useState("");
	const [saving, setSaving] = useState(false);
	const savingRef = useRef(false);
	const skipBlurRef = useRef(false);

	useEffect(() => {
		setName(status.name);
	}, [status.name]);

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
					.api.projects({ id: projectId })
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
				<div className="flex min-w-0 flex-1 flex-col">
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
						<p role="alert" className="px-1.5 text-xs text-destructive">
							{inlineError}
						</p>
					)}
				</div>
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
						<DropdownMenuSeparator />
						<DropdownMenuItem
							variant="destructive"
							disabled={disabled}
							onClick={() => onDelete(status)}
						>
							<Trash2Icon />
							{m.status_delete()}
						</DropdownMenuItem>
					</DropdownMenuContent>
				</DropdownMenu>
			)}
		</li>
	);
}

/** The New status and Edit status dialog: a name and a Status type. */
function StatusFormDialog({
	projectId,
	status,
	open,
	onOpenChange,
}: {
	projectId: string;
	status?: ProjectStatus;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}) {
	const router = useRouter();
	const [name, setName] = useState(status?.name ?? "");
	const [type, setType] = useState<StatusType>(status?.type ?? "todo");
	const [nameError, setNameError] = useState("");
	const [error, setError] = useState("");
	const [busy, setBusy] = useState(false);
	const inputId = status ? `edit-status-name-${status.id}` : "new-status-name";

	useEffect(() => {
		if (!open) return;
		setName(status?.name ?? "");
		setType(status?.type ?? "todo");
		setNameError("");
		setError("");
	}, [open, status?.name, status?.type]);

	function reset() {
		setName(status?.name ?? "");
		setType(status?.type ?? "todo");
		setNameError("");
		setError("");
	}

	function close() {
		if (busy) return;
		reset();
		onOpenChange(false);
	}

	async function submit(event: React.FormEvent) {
		event.preventDefault();
		if (busy) return;
		const trimmed = name.trim();
		if (!trimmed) {
			setNameError(m.status_error_required());
			return;
		}
		setNameError("");
		setError("");
		setBusy(true);
		try {
			if (status) {
				throwEdenError(
					await api()
						.api.projects({ id: projectId })
						.statuses({ statusId: status.id })
						.patch({ name: trimmed, type }),
				);
			} else {
				throwEdenError(
					await api()
						.api.projects({ id: projectId })
						.statuses.post({ name: trimmed, type }),
				);
			}
			await router.invalidate();
			reset();
			onOpenChange(false);
		} catch (e) {
			setError(statusErrorText(e));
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
			<DialogContent>
				<DialogHeader>
					<DialogTitle>
						{status ? m.status_edit_title() : m.status_new()}
					</DialogTitle>
					<DialogDescription>
						{status ? m.status_edit_hint() : m.status_add_hint()}
					</DialogDescription>
				</DialogHeader>
				<form onSubmit={submit} className="flex flex-col gap-4">
					<Field>
						<FieldLabel htmlFor={inputId}>{m.status_name()}</FieldLabel>
						<Input
							id={inputId}
							value={name}
							maxLength={50}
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
					<Field>
						<FieldLabel>{m.status_type()}</FieldLabel>
						<Select
							items={types.map((value) => ({
								value,
								label: statusTypeLabels[value](),
							}))}
							value={type}
							disabled={busy}
							onValueChange={(value) => value && setType(value as StatusType)}
						>
							<SelectTrigger aria-label={m.status_type()}>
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
					</Field>
					{error && <FieldError>{error}</FieldError>}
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
							{status ? m.save() : m.status_create()}
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}
