import { useRouter } from "@tanstack/react-router";
import { ArrowDownIcon, ArrowUpIcon, PlusIcon, Trash2Icon } from "lucide-react";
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
import { api } from "#/lib/api";
import { statusErrorText } from "#/lib/collaboration";
import {
	type ProjectStatus,
	type StatusType,
	statusTypeLabels,
	throwEdenError,
} from "#/lib/issues";
import { m } from "#/paraglide/messages";

const types = Object.keys(statusTypeLabels) as StatusType[];

/** A Project's Statuses in position order: add, rename, retype, reorder and delete them. */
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
	const [name, setName] = useState("");
	const [type, setType] = useState<StatusType>("todo");
	const [position, setPosition] = useState(String(statuses.length));

	async function act(action: () => Promise<unknown>) {
		setBusy(true);
		setError("");
		try {
			throwEdenError(await action());
			await router.invalidate();
		} catch (e) {
			setError(statusErrorText(e));
		} finally {
			setBusy(false);
		}
	}

	async function create(event: React.FormEvent) {
		event.preventDefault();
		if (!name.trim() || busy) return;
		await act(() =>
			api()
				.api.projects({ id: projectId })
				.statuses.post({
					name: name.trim(),
					type,
					position: position === "" ? undefined : Number(position),
				}),
		);
		setName("");
		setPosition(String(statuses.length + 1));
	}

	async function move(index: number, delta: number) {
		const target = index + delta;
		if (target < 0 || target >= statuses.length) return;
		const ordered = [...statuses];
		[ordered[index], ordered[target]] = [ordered[target], ordered[index]];
		await act(() =>
			Promise.all(
				ordered.map((status, next) =>
					status.position === next
						? null
						: api()
								.api.projects({ id: projectId })
								.statuses({ statusId: status.id })
								.patch({ position: next }),
				),
			),
		);
	}

	return (
		<section className="flex flex-col gap-4">
			<div>
				<h2 className="text-sm font-medium text-muted-foreground">
					{m.status_tab()}
				</h2>
				<p className="pt-1 text-sm text-muted-foreground">{m.status_hint()}</p>
			</div>
			{readOnlyNotice && (
				<p className="rounded-lg border border-dashed px-3 py-2 text-sm text-muted-foreground">
					{readOnlyNotice}
				</p>
			)}
			{error && <p className="text-sm text-destructive">{error}</p>}

			<div className="flex flex-col gap-2">
				{statuses.length === 0 && (
					<p className="text-sm text-muted-foreground">{m.status_empty()}</p>
				)}
				{statuses.map((status, index) => (
					<StatusRow
						key={status.id}
						projectId={projectId}
						status={status}
						canWrite={canWrite}
						busy={busy}
						first={index === 0}
						last={index === statuses.length - 1}
						onMove={(delta) => void move(index, delta)}
						onError={setError}
					/>
				))}
			</div>

			{canWrite && (
				<form
					onSubmit={create}
					className="flex flex-wrap items-end gap-2 rounded-xl border border-dashed p-3"
				>
					<Field className="min-w-44 flex-1">
						<FieldLabel htmlFor="new-status-name">{m.status_name()}</FieldLabel>
						<Input
							id="new-status-name"
							value={name}
							maxLength={50}
							onChange={(event) => setName(event.currentTarget.value)}
						/>
					</Field>
					<Field className="w-36">
						<FieldLabel>{m.status_type()}</FieldLabel>
						<Select
							items={types.map((value) => ({
								value,
								label: statusTypeLabels[value](),
							}))}
							value={type}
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
					<Field className="w-24">
						<FieldLabel htmlFor="new-status-position">
							{m.status_position()}
						</FieldLabel>
						<Input
							id="new-status-position"
							type="number"
							min={0}
							value={position}
							onChange={(event) => setPosition(event.currentTarget.value)}
						/>
					</Field>
					<Button
						type="submit"
						variant="outline"
						disabled={busy || !name.trim()}
					>
						<PlusIcon data-icon="inline-start" />
						{m.status_add()}
					</Button>
				</form>
			)}
		</section>
	);
}

/** One Status: its name, type, position and delete. */
function StatusRow({
	projectId,
	status,
	canWrite,
	busy,
	first,
	last,
	onMove,
	onError,
}: {
	projectId: string;
	status: ProjectStatus;
	canWrite: boolean;
	busy: boolean;
	first: boolean;
	last: boolean;
	onMove: (delta: number) => void;
	onError: (error: string) => void;
}) {
	const router = useRouter();
	const [name, setName] = useState(status.name);
	const [type, setType] = useState<StatusType>(status.type);
	const [saving, setSaving] = useState(false);

	async function act(action: () => Promise<unknown>) {
		setSaving(true);
		onError("");
		try {
			throwEdenError(await action());
			await router.invalidate();
		} catch (e) {
			onError(statusErrorText(e));
		} finally {
			setSaving(false);
		}
	}

	const disabled = busy || saving;

	return (
		<div className="flex flex-wrap items-end gap-2 rounded-xl border p-3">
			<Field className="min-w-44 flex-1">
				<FieldLabel htmlFor={`status-name-${status.id}`}>
					{m.status_name()}
				</FieldLabel>
				<Input
					id={`status-name-${status.id}`}
					value={name}
					maxLength={50}
					disabled={!canWrite}
					onChange={(event) => setName(event.currentTarget.value)}
				/>
			</Field>
			<Field className="w-36">
				<FieldLabel>{m.status_type()}</FieldLabel>
				<Select
					items={types.map((value) => ({
						value,
						label: statusTypeLabels[value](),
					}))}
					value={type}
					onValueChange={(value) => value && setType(value as StatusType)}
				>
					<SelectTrigger disabled={!canWrite} aria-label={m.status_type()}>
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
			{canWrite && (
				<>
					<Button
						type="button"
						variant="outline"
						size="sm"
						disabled={
							disabled || (name.trim() === status.name && type === status.type)
						}
						onClick={() =>
							void act(() =>
								api()
									.api.projects({ id: projectId })
									.statuses({ statusId: status.id })
									.patch({ name: name.trim(), type }),
							)
						}
					>
						{m.status_save()}
					</Button>
					<Button
						type="button"
						variant="ghost"
						size="sm"
						aria-label={m.status_move_up()}
						disabled={disabled || first}
						onClick={() => onMove(-1)}
					>
						<ArrowUpIcon />
					</Button>
					<Button
						type="button"
						variant="ghost"
						size="sm"
						aria-label={m.status_move_down()}
						disabled={disabled || last}
						onClick={() => onMove(1)}
					>
						<ArrowDownIcon />
					</Button>
					<Button
						type="button"
						variant="ghost"
						size="sm"
						aria-label={m.status_delete()}
						disabled={disabled}
						onClick={() => {
							if (
								!window.confirm(m.status_delete_confirm({ name: status.name }))
							)
								return;
							// an in-use or last Status stays put; the api's error explains why
							void act(() =>
								api()
									.api.projects({ id: projectId })
									.statuses({ statusId: status.id })
									.delete(),
							);
						}}
					>
						<Trash2Icon />
					</Button>
				</>
			)}
		</div>
	);
}
