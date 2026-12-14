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
import { TypeMark } from "#/components/IssueCard";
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
	DropdownMenuTrigger,
} from "#/components/ui/dropdown-menu";
import { Field, FieldError, FieldLabel } from "#/components/ui/field";
import { Input } from "#/components/ui/input";
import { Switch } from "#/components/ui/switch";
import { api, ok } from "#/lib/api";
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

/** The Settings tab's Issue Types: a Type list beside the selected Type and its attached Fields. */
export function IssueTypesSettings({
	projectId,
	types,
	fields,
	typeFields,
	canWrite,
	readOnlyNotice,
}: {
	projectId: string;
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
								.api.projects({ id: projectId })
								["issue-types"]({ typeId: type.id })
								.patch({ position }),
				),
			),
		);
	}

	async function makeDefault(type: IssueType) {
		await act(() =>
			api()
				.api.projects({ id: projectId })
				["issue-types"]({ typeId: type.id })
				.patch({ isDefault: true }),
		);
	}

	async function toggleRequired(field: TypeField, required: boolean) {
		if (!selected) return;
		await act(() =>
			api()
				.api.projects({ id: projectId })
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
				.api.projects({ id: projectId })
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
								.api.projects({ id: projectId })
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
					.api.projects({ id: projectId })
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
		<section className="flex flex-col gap-4">
			<div className="flex flex-wrap items-start justify-between gap-3">
				<div className="min-w-0">
					<h2 className="text-base font-medium">{m.issue_type_settings()}</h2>
					<p className="pt-1 text-sm text-muted-foreground">
						{m.issue_type_settings_hint()}
					</p>
				</div>
				{canWrite && (
					<Button type="button" onClick={() => setCreateOpen(true)}>
						<PlusIcon data-icon="inline-start" />
						{m.issue_type_new()}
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

			{ordered.length === 0 ? (
				<p className="text-sm text-muted-foreground">{m.issue_type_none()}</p>
			) : (
				<div className="grid gap-4 md:grid-cols-[minmax(11rem,14rem)_minmax(0,1fr)]">
					<nav aria-label={m.issue_type_settings()}>
						<ul className="flex flex-col divide-y rounded-xl border">
							{ordered.map((type) => {
								const active = selected?.id === type.id;
								return (
									<li key={type.id}>
										<button
											type="button"
											aria-current={active ? "true" : undefined}
											onClick={() => selectType(type.id)}
											className={cn(
												"flex w-full items-center gap-2 px-3 py-2 text-left text-sm transition-colors hover:bg-muted",
												active && "bg-muted font-medium",
											)}
										>
											<TypeMark type={type} />
											<span className="min-w-0 flex-1 truncate">
												{type.name}
											</span>
											{type.isDefault && (
												<Badge variant="outline">
													{m.issue_type_default()}
												</Badge>
											)}
										</button>
									</li>
								);
							})}
						</ul>
					</nav>

					{selected && (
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
					)}
				</div>
			)}

			{canWrite && createOpen && (
				<IssueTypeDialog
					projectId={projectId}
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
					projectId={projectId}
					type={editTarget}
					open
					onOpenChange={(open) => {
						if (!open) setEditTarget(null);
					}}
				/>
			)}

			{canWrite && selected && addOpen && (
				<AttachFieldDialog
					projectId={projectId}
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
				<Dialog
					open
					onOpenChange={(open) => {
						if (!open && !deleting) {
							setDeleteTarget(null);
							setDeleteError("");
						}
					}}
				>
					<DialogContent>
						<DialogHeader>
							<DialogTitle>{m.issue_type_delete()}</DialogTitle>
							<DialogDescription>
								{m.issue_type_delete_confirm({ name: deleteTarget.name })}
							</DialogDescription>
						</DialogHeader>
						{deleteError && <FieldError>{deleteError}</FieldError>}
						<DialogFooter>
							<Button
								type="button"
								variant="outline"
								disabled={deleting}
								onClick={() => {
									setDeleteTarget(null);
									setDeleteError("");
								}}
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
		<div className="flex min-w-0 flex-col gap-4 rounded-xl border p-4">
			<div className="flex flex-wrap items-start justify-between gap-3">
				<div className="flex min-w-0 items-center gap-3">
					<TypeMark type={type} />
					<div className="min-w-0">
						<h3 className="truncate text-base font-medium">{type.name}</h3>
						<div className="flex flex-wrap items-center gap-2 pt-0.5 text-xs text-muted-foreground">
							{type.isDefault && (
								<Badge variant="outline">{m.issue_type_default()}</Badge>
							)}
							{type.icon && (
								<span className="rounded bg-muted px-1.5 py-0.5">
									{type.icon}
								</span>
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
						</div>
					</div>
				</div>
				{canWrite && (
					<div className="flex flex-wrap items-center gap-1">
						<Button
							type="button"
							variant="outline"
							size="sm"
							disabled={busy}
							onClick={onEdit}
						>
							<PencilIcon data-icon="inline-start" />
							{m.edit()}
						</Button>
						{!type.isDefault && (
							<Button
								type="button"
								variant="outline"
								size="sm"
								disabled={busy}
								onClick={onMakeDefault}
							>
								{m.issue_type_make_default()}
							</Button>
						)}
						<Button
							type="button"
							variant="ghost"
							size="icon-sm"
							aria-label={m.issue_type_move_up()}
							disabled={busy || first}
							onClick={() => onMove(-1)}
						>
							<ArrowUpIcon />
						</Button>
						<Button
							type="button"
							variant="ghost"
							size="icon-sm"
							aria-label={m.issue_type_move_down()}
							disabled={busy || last}
							onClick={() => onMove(1)}
						>
							<ArrowDownIcon />
						</Button>
						<Button
							type="button"
							variant="ghost"
							size="icon-sm"
							aria-label={m.issue_type_delete()}
							disabled={busy}
							onClick={onDelete}
						>
							<Trash2Icon />
						</Button>
					</div>
				)}
			</div>

			<div className="flex flex-col gap-2 border-t pt-3">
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
					<p className="text-sm text-muted-foreground">
						{m.issue_type_fields_none()}
					</p>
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
											<GripVerticalIcon className="size-4" aria-hidden="true" />
										</span>
									)}
									<span className="min-w-0 flex-1 truncate text-sm font-medium">
										{field.name}
									</span>
									<Badge variant="ghost">{fieldTypeLabels[field.type]()}</Badge>
									{canWrite ? (
										<>
											<span className="flex items-center gap-1.5 text-xs text-muted-foreground">
												<Switch
													aria-label={`${m.issue_type_field_required()} ${field.name}`}
													size="sm"
													checked={field.required}
													disabled={busy}
													onCheckedChange={(checked) =>
														onToggleRequired(field, checked)
													}
												/>
												{m.issue_type_field_required()}
											</span>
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
		</div>
	);
}

/** The New and Edit Issue Type dialog: name, icon and color. */
function IssueTypeDialog({
	projectId,
	type,
	open,
	onOpenChange,
	onCreated,
}: {
	projectId: string;
	type?: IssueType;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	onCreated?: (typeId: string) => void;
}) {
	const router = useRouter();
	const [name, setName] = useState(type?.name ?? "");
	const [icon, setIcon] = useState(type?.icon ?? "");
	const [color, setColor] = useState(type?.color ?? "#64748b");
	const [nameError, setNameError] = useState("");
	const [error, setError] = useState("");
	const [busy, setBusy] = useState(false);
	const nameId = type ? `edit-type-${type.id}-name` : "new-type-name";
	const iconId = type ? `edit-type-${type.id}-icon` : "new-type-icon";
	const colorId = type ? `edit-type-${type.id}-color` : "new-type-color";

	function close() {
		if (busy) return;
		onOpenChange(false);
	}

	async function submit(event: React.FormEvent) {
		event.preventDefault();
		if (busy) return;
		const trimmed = name.trim();
		if (!trimmed) {
			setNameError(m.issue_error_required());
			return;
		}
		setNameError("");
		setError("");
		setBusy(true);
		try {
			if (type) {
				throwEdenError(
					await api()
						.api.projects({ id: projectId })
						["issue-types"]({ typeId: type.id })
						.patch({
							name: trimmed,
							icon: icon.trim() || null,
							color: color || null,
						}),
				);
				await router.invalidate();
				onOpenChange(false);
			} else {
				const created = await ok(
					api()
						.api.projects({ id: projectId })
						["issue-types"].post({
							name: trimmed,
							icon: icon.trim() || null,
							color: color || null,
						}),
				);
				await router.invalidate();
				onCreated?.(created.id);
				onOpenChange(false);
			}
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
			<DialogContent>
				<DialogHeader>
					<DialogTitle>
						{type ? m.issue_type_edit_title() : m.issue_type_new()}
					</DialogTitle>
					<DialogDescription>
						{type ? m.issue_type_edit_hint() : m.issue_type_new_hint()}
					</DialogDescription>
				</DialogHeader>
				<form onSubmit={submit} className="flex flex-col gap-4">
					<Field>
						<FieldLabel htmlFor={nameId}>{m.issue_type_name()}</FieldLabel>
						<Input
							id={nameId}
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
					<div className="flex flex-wrap gap-3">
						<Field className="w-28">
							<FieldLabel htmlFor={iconId}>{m.issue_type_icon()}</FieldLabel>
							<Input
								id={iconId}
								value={icon}
								maxLength={8}
								placeholder="🐞"
								disabled={busy}
								onChange={(event) => {
									setIcon(event.currentTarget.value);
									if (error) setError("");
								}}
							/>
						</Field>
						<Field className="w-28">
							<FieldLabel htmlFor={colorId}>{m.issue_type_color()}</FieldLabel>
							<Input
								id={colorId}
								type="color"
								value={color}
								disabled={busy}
								onChange={(event) => {
									setColor(event.currentTarget.value);
									if (error) setError("");
								}}
							/>
						</Field>
					</div>
					<p className="text-xs text-muted-foreground">
						{m.issue_type_icon_hint()}
					</p>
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
	projectId,
	typeId,
	fields,
	attachedCount,
	open,
	onOpenChange,
}: {
	projectId: string;
	typeId: string;
	fields: FieldDefinition[];
	attachedCount: number;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}) {
	const router = useRouter();
	const [fieldId, setFieldId] = useState("");
	const [required, setRequired] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");

	function close() {
		if (busy) return;
		onOpenChange(false);
	}

	async function submit() {
		if (busy || !fieldId) return;
		setBusy(true);
		setError("");
		try {
			throwEdenError(
				await api()
					.api.projects({ id: projectId })
					["issue-types"]({ typeId })
					.fields.post({
						fieldId,
						required,
						position: attachedCount,
					}),
			);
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
			<DialogContent>
				<DialogHeader>
					<DialogTitle>{m.issue_type_field_add()}</DialogTitle>
					<DialogDescription>{m.issue_type_field_add_hint()}</DialogDescription>
				</DialogHeader>
				{fields.length === 0 ? (
					<p className="text-sm text-muted-foreground">
						{m.issue_type_field_none_unattached()}
					</p>
				) : (
					<>
						<ul className="flex max-h-64 flex-col divide-y overflow-y-auto rounded-lg border">
							{fields.map((field) => (
								<li key={field.id}>
									<button
										type="button"
										aria-pressed={fieldId === field.id}
										disabled={busy}
										onClick={() => {
											setFieldId(field.id);
											if (error) setError("");
										}}
										className={cn(
											"flex w-full items-center gap-2 px-3 py-2 text-left text-sm transition-colors hover:bg-muted",
											fieldId === field.id && "bg-muted font-medium",
										)}
									>
										<span className="min-w-0 flex-1 truncate">
											{field.name}
										</span>
										<Badge variant="outline">{field.key}</Badge>
										<Badge variant="ghost">
											{fieldTypeLabels[field.type]()}
										</Badge>
									</button>
								</li>
							))}
						</ul>
						<span className="flex items-center gap-2 text-sm">
							<Switch
								aria-label={m.issue_type_field_required()}
								size="sm"
								checked={required}
								disabled={busy}
								onCheckedChange={setRequired}
							/>
							{m.issue_type_field_required()}
						</span>
					</>
				)}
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
					<Button
						type="button"
						disabled={busy || !fieldId}
						onClick={() => void submit()}
					>
						{m.issue_type_field_add()}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
