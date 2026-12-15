import { useForm, useSelector } from "@tanstack/react-form";
import { useQuery } from "@tanstack/react-query";
import { getRouteApi, Link, useRouter } from "@tanstack/react-router";
import {
	CheckCircle2Icon,
	CircleHelpIcon,
	PauseCircleIcon,
	SkipForwardIcon,
	XCircleIcon,
} from "lucide-react";
import { type ComponentType, useState } from "react";
import { z } from "zod";
import {
	type AgentOption,
	levelLabels,
	pickModel,
} from "#/components/Composer";
import { Item, ItemList, SheetForm } from "#/components/ConsolePage";
import { Picker } from "#/components/Picker";
import { UnreadMark } from "#/components/UnreadMark";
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
import { Button } from "#/components/ui/button";
import { Empty, EmptyHeader, EmptyTitle } from "#/components/ui/empty";
import {
	Field,
	FieldDescription,
	FieldError,
	FieldGroup,
	FieldLabel,
	FieldTitle,
} from "#/components/ui/field";
import { Input } from "#/components/ui/input";
import { Separator } from "#/components/ui/separator";
import { Skeleton } from "#/components/ui/skeleton";
import { Spinner } from "#/components/ui/spinner";
import { Switch } from "#/components/ui/switch";
import { Textarea } from "#/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "#/components/ui/toggle-group";
import { ok } from "#/lib/api";
import { formErrorMessage } from "#/lib/form-errors";
import { fromWallClock, useCron, wallClock } from "#/lib/next-firing";
import {
	inUnits,
	type Outcome,
	type Schedule,
	type Task,
	type TaskDraft,
	taskError,
	tasksApi,
	UNITS,
	when,
} from "#/lib/tasks";
import { m } from "#/paraglide/messages";
import { getLocale } from "#/paraglide/runtime";

type OutcomeIcon = ComponentType<{ className?: string }>;

export const OUTCOMES: Record<
	Outcome,
	{ icon: OutcomeIcon; label: () => string; className: string }
> = {
	running: {
		icon: Spinner,
		label: m.firing_running,
		className: "size-4 text-signal",
	},
	completed: {
		icon: CheckCircle2Icon,
		label: m.firing_completed,
		className: "size-4 text-foreground",
	},
	partial: {
		icon: PauseCircleIcon,
		label: m.firing_partial,
		className: "size-4 text-muted-foreground",
	},
	question: {
		icon: CircleHelpIcon,
		label: m.firing_question,
		className: "size-4 text-muted-foreground",
	},
	skipped: {
		icon: SkipForwardIcon,
		label: m.firing_skipped,
		className: "size-4 text-muted-foreground",
	},
	failed: {
		icon: XCircleIcon,
		label: m.firing_failed,
		className: "size-4 text-destructive",
	},
};

const REASONS: Record<string, () => string> = {
	previous_running: m.firing_previous_running,
	agent_unavailable: m.firing_agent_unavailable,
	model_disabled: m.firing_model_disabled,
	spending_limit: m.firing_spending_limit,
};

const scheduleKinds = ["once", "every", "cron"] as const;

function taskSchema() {
	return z
		.object({
			name: z
				.string()
				.refine((value) => value.trim().length > 0, m.save_required()),
			prompt: z
				.string()
				.refine((value) => value.trim().length > 0, m.save_required()),
			agentId: z.string().min(1, m.save_required()),
			model: z.string().min(1, m.save_required()),
			thinking: z.string().min(1, m.save_required()),
			kind: z.enum(scheduleKinds),
			at: z.string(),
			n: z.string(),
			unit: z.string(),
			expr: z.string(),
			ends: z.string(),
			timeZone: z.string().min(1, m.save_required()),
			incognito: z.boolean(),
			alert: z.boolean(),
			enabled: z.boolean(),
		})
		.superRefine((value, ctx) => {
			if (value.kind === "once") {
				if (!value.at.trim())
					ctx.addIssue({
						code: "custom",
						path: ["at"],
						message: m.save_required(),
					});
				else if (
					!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value.at) ||
					Number.isNaN(new Date(value.at).getTime())
				)
					ctx.addIssue({
						code: "custom",
						path: ["at"],
						message: m.task_error_invalid(),
					});
			}
			if (value.kind === "every") {
				const n = Number(value.n);
				if (!value.n.trim())
					ctx.addIssue({
						code: "custom",
						path: ["n"],
						message: m.save_required(),
					});
				else if (!Number.isInteger(n) || n < 1)
					ctx.addIssue({
						code: "custom",
						path: ["n"],
						message: m.task_error_invalid(),
					});
				if (!UNITS.some((unit) => unit.value === value.unit))
					ctx.addIssue({
						code: "custom",
						path: ["unit"],
						message: m.task_error_invalid(),
					});
			}
			if (value.kind === "cron" && !value.expr.trim())
				ctx.addIssue({
					code: "custom",
					path: ["expr"],
					message: m.save_required(),
				});
			if (
				value.ends &&
				(!/^\d{4}-\d{2}-\d{2}$/.test(value.ends) ||
					Number.isNaN(new Date(`${value.ends}T00:00`).getTime()))
			)
				ctx.addIssue({
					code: "custom",
					path: ["ends"],
					message: m.task_error_invalid(),
				});
		});
}

function pickerError(errors: unknown[], isInvalid: boolean) {
	return isInvalid
		? errors
				.map((error) => formErrorMessage(error))
				.filter(Boolean)
				.join(" ")
		: undefined;
}

const app = getRouteApi("/_app");

/** Creates (from a draft, if given) or edits a task, its Firings listed below; the server checks it again. */
export function TaskForm({
	task,
	draft,
	agents,
	onSaved,
}: {
	task?: Task;
	draft?: TaskDraft;
	agents: AgentOption[];
	onSaved: () => void;
}) {
	const router = useRouter();
	const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
	const { models: options } = app.useLoaderData();
	const [initial] = useState(() => {
		const d = task ?? draft;
		const s = d?.schedule;
		const zone = task?.timeZone ?? browserZone;
		const model = pickModel(options, d?.model);
		const every = inUnits(s?.kind === "every" ? s.seconds : 86400);
		return {
			name: d?.name ?? "",
			prompt: d?.prompt ?? "",
			agentId: d?.agentId ?? agents[0]?.id ?? "",
			model: model?.ref ?? "",
			thinking: (d?.thinking && model?.thinking.allowed.includes(d.thinking)
				? d.thinking
				: (model?.thinking.default ?? "")) as string,
			// times are entered on the clocks of the task's time zone
			timeZone: zone,
			kind: s?.kind ?? ("cron" as const),
			at: wallClock(
				s?.kind === "once" ? new Date(s.at) : new Date(Date.now() + 3600_000),
				zone,
			),
			n: String(every.n),
			unit: every.unit.value,
			expr: s?.kind === "cron" ? s.expr : "0 9 * * 1-5",
			ends: d?.endsAt ? wallClock(new Date(d.endsAt), zone).slice(0, 10) : "",
			incognito: d?.incognito ?? false,
			alert: task?.alertOnComplete ?? true,
			enabled: !task || task.state === "active",
		};
	});
	const form = useForm({
		defaultValues: initial,
		validators: { onSubmit: taskSchema() },
		onSubmit: async ({ value, formApi }) => {
			const agent =
				agents.find((candidate) => candidate.id === value.agentId) ?? agents[0];
			const model = pickModel(options, value.model);
			const thinking =
				model?.thinking.allowed.find((level) => level === value.thinking) ??
				model?.thinking.default;
			if (!agent || !model || !thinking) return;
			const body = {
				name: value.name,
				prompt: value.prompt,
				agentId: agent.id,
				model: model.ref,
				thinking,
				schedule:
					value.kind === "once"
						? {
								kind: value.kind,
								at: fromWallClock(value.at, value.timeZone).toISOString(),
							}
						: value.kind === "every"
							? {
									kind: value.kind,
									seconds: Number(value.n) * Number(value.unit),
								}
							: { kind: value.kind, expr: value.expr },
				// the end of that day, in the task's time zone
				endsAt:
					value.kind !== "once" && value.ends
						? new Date(
								fromWallClock(`${value.ends}T23:59`, value.timeZone).getTime() +
									59_000,
							).toISOString()
						: null,
				timeZone: value.timeZone,
				incognito: value.incognito,
				alertOnComplete: value.alert,
				enabled: value.enabled,
			};
			try {
				await ok(
					task ? tasksApi()({ id: task.id }).put(body) : tasksApi().post(body),
				);
			} catch (e) {
				formApi.setErrorMap({
					onSubmit: { form: { message: taskError(e) }, fields: {} },
				});
				return;
			}
			await router.invalidate();
			onSaved();
		},
	});
	const isSubmitting = useSelector(form.store, (state) => state.isSubmitting);
	const formError = useSelector(form.store, (state) =>
		formErrorMessage(state.errorMap.onSubmit),
	);
	const kind = useSelector(form.store, (state) => state.values.kind);
	const timeZone = useSelector(form.store, (state) => state.values.timeZone);
	const expr = useSelector(form.store, (state) => state.values.expr);
	const agentId = useSelector(form.store, (state) => state.values.agentId);
	const modelRef = useSelector(form.store, (state) => state.values.model);
	const agent = agents.find((a) => a.id === agentId) ?? agents[0];
	const model = pickModel(options, modelRef);
	const [deleting, setDeleting] = useState(false);
	const [deleteBusy, setDeleteBusy] = useState(false);
	const busy = isSubmitting || deleteBusy;

	const cron = useCron();
	const described = cron?.describe(expr, getLocale());
	const upcoming = cron
		? cron
				.next(expr, timeZone, 3, new Date())
				.map((t) => when(t))
				.join(", ")
		: "";
	const zones = [
		...new Set([
			timeZone,
			browserZone,
			"UTC",
			...Intl.supportedValuesOf("timeZone"),
		]),
	];

	async function remove() {
		if (!task || deleteBusy) return;
		setDeleteBusy(true);
		try {
			await ok(tasksApi()({ id: task.id }).delete());
			setDeleting(false);
			await router.invalidate();
			onSaved();
		} catch (e) {
			setDeleting(false);
			form.setErrorMap({
				onSubmit: { form: { message: taskError(e) }, fields: {} },
			});
		} finally {
			setDeleteBusy(false);
		}
	}

	return (
		<>
			<SheetForm
				onSubmit={() => {
					if (!busy) void form.handleSubmit();
				}}
				busy={busy}
				submitLabel={m.save()}
				extra={
					task && (
						<Button
							type="button"
							variant="destructive"
							disabled={busy}
							onClick={() => setDeleting(true)}
						>
							{m.delete()}
						</Button>
					)
				}
			>
				<FieldGroup className="gap-5">
					<form.Field name="name">
						{(field) => {
							const isInvalid =
								field.state.meta.isTouched && !field.state.meta.isValid;
							return (
								<Field data-invalid={isInvalid}>
									<FieldLabel htmlFor="task-name">{m.task_name()}</FieldLabel>
									<Input
										id="task-name"
										name={field.name}
										required
										maxLength={100}
										value={field.state.value}
										onBlur={field.handleBlur}
										onChange={(e) => field.handleChange(e.currentTarget.value)}
										aria-invalid={isInvalid}
									/>
									<FieldError errors={field.state.meta.errors} />
								</Field>
							);
						}}
					</form.Field>
					<form.Field name="prompt">
						{(field) => {
							const isInvalid =
								field.state.meta.isTouched && !field.state.meta.isValid;
							return (
								<Field data-invalid={isInvalid}>
									<FieldLabel htmlFor="task-prompt">
										{m.task_prompt()}
									</FieldLabel>
									<Textarea
										id="task-prompt"
										name={field.name}
										required
										className="min-h-28"
										value={field.state.value}
										onBlur={field.handleBlur}
										onChange={(e) => field.handleChange(e.currentTarget.value)}
										aria-invalid={isInvalid}
									/>
									<FieldError errors={field.state.meta.errors} />
								</Field>
							);
						}}
					</form.Field>
					<div className="flex flex-wrap gap-4">
						{agent && (
							<form.Field name="agentId">
								{(field) => {
									const isInvalid =
										field.state.meta.isTouched && !field.state.meta.isValid;
									return (
										<Picker
											label={m.agent()}
											value={agent.id}
											onChange={(next) => field.handleChange(next)}
											items={agents.map((a) => ({
												value: a.id,
												label: a.name,
											}))}
											error={pickerError(field.state.meta.errors, isInvalid)}
										/>
									);
								}}
							</form.Field>
						)}
						{agent && model && (
							<form.Field name="model">
								{(field) => {
									const isInvalid =
										field.state.meta.isTouched && !field.state.meta.isValid;
									return (
										<Picker
											label={m.task_model()}
											value={pickModel(options, field.state.value)?.ref ?? ""}
											onChange={(next) => {
												field.handleChange(next);
												const nextModel = pickModel(options, next);
												const picked = form.getFieldValue("thinking");
												if (
													nextModel &&
													!nextModel.thinking.allowed.some(
														(level) => level === picked,
													)
												)
													form.setFieldValue(
														"thinking",
														nextModel.thinking.default,
													);
											}}
											items={options.models.map((x) => ({
												value: x.ref,
												label: x.name,
											}))}
											error={pickerError(field.state.meta.errors, isInvalid)}
										/>
									);
								}}
							</form.Field>
						)}
						{model && model.thinking.allowed.length > 1 && (
							<form.Field name="thinking">
								{(field) => {
									const isInvalid =
										field.state.meta.isTouched && !field.state.meta.isValid;
									return (
										<Picker
											label={m.task_thinking()}
											value={field.state.value}
											onChange={(next) => field.handleChange(next)}
											items={model.thinking.allowed.map((l) => ({
												value: l,
												label: levelLabels[l](),
											}))}
											error={pickerError(field.state.meta.errors, isInvalid)}
										/>
									);
								}}
							</form.Field>
						)}
					</div>
					<div className="flex flex-col gap-3">
						<Field>
							<FieldTitle id="task-schedule">{m.task_schedule()}</FieldTitle>
							<form.Field name="kind">
								{(field) => (
									<ToggleGroup
										aria-labelledby="task-schedule"
										variant="outline"
										spacing={0}
										className="w-full"
										value={[field.state.value]}
										// a pressed kind stays pressed: a schedule always has one
										onValueChange={([k]) =>
											k && field.handleChange(k as Schedule["kind"])
										}
									>
										{scheduleKinds.map((k) => (
											<ToggleGroupItem key={k} value={k} className="flex-1">
												{{
													once: m.task_once,
													every: m.task_every,
													cron: m.task_cron,
												}[k]()}
											</ToggleGroupItem>
										))}
									</ToggleGroup>
								)}
							</form.Field>
						</Field>
						{kind === "once" && (
							<form.Field name="at">
								{(field) => {
									const isInvalid =
										field.state.meta.isTouched && !field.state.meta.isValid;
									return (
										<Field data-invalid={isInvalid}>
											<Input
												type="datetime-local"
												aria-label={m.task_once()}
												aria-invalid={isInvalid}
												required
												value={field.state.value}
												onBlur={field.handleBlur}
												onChange={(e) =>
													field.handleChange(e.currentTarget.value)
												}
											/>
											<FieldError errors={field.state.meta.errors} />
										</Field>
									);
								}}
							</form.Field>
						)}
						{kind === "every" && (
							<div className="flex items-end gap-2">
								<form.Field name="n">
									{(field) => {
										const isInvalid =
											field.state.meta.isTouched && !field.state.meta.isValid;
										return (
											<Field data-invalid={isInvalid} className="w-24">
												<Input
													type="number"
													aria-label={m.task_every()}
													aria-invalid={isInvalid}
													min={1}
													required
													className="w-24"
													value={field.state.value}
													onBlur={field.handleBlur}
													onChange={(e) =>
														field.handleChange(e.currentTarget.value)
													}
												/>
												<FieldError errors={field.state.meta.errors} />
											</Field>
										);
									}}
								</form.Field>
								<form.Field name="unit">
									{(field) => {
										const isInvalid =
											field.state.meta.isTouched && !field.state.meta.isValid;
										return (
											<Picker
												label={m.task_unit()}
												value={field.state.value}
												onChange={(next) => field.handleChange(next)}
												items={UNITS.map((u) => ({
													value: u.value,
													label: u.label(),
												}))}
												error={pickerError(field.state.meta.errors, isInvalid)}
											/>
										);
									}}
								</form.Field>
							</div>
						)}
						{kind === "cron" && (
							<form.Field name="expr">
								{(field) => {
									const isInvalid =
										field.state.meta.isTouched && !field.state.meta.isValid;
									return (
										<Field data-invalid={isInvalid}>
											<Input
												aria-label={m.task_cron()}
												aria-invalid={isInvalid}
												className="font-mono"
												required
												value={field.state.value}
												onBlur={field.handleBlur}
												onChange={(e) =>
													field.handleChange(e.currentTarget.value)
												}
											/>
											<FieldError errors={field.state.meta.errors} />
											<FieldDescription className="text-xs">
												{!cron
													? m.task_summary_cron({ expr })
													: described && upcoming
														? `${described} · ${m.task_cron_next({ times: upcoming })}`
														: m.task_error_invalid()}
											</FieldDescription>
										</Field>
									);
								}}
							</form.Field>
						)}
						{kind !== "once" && (
							<form.Field name="ends">
								{(field) => {
									const isInvalid =
										field.state.meta.isTouched && !field.state.meta.isValid;
									return (
										<Field orientation="horizontal" data-invalid={isInvalid}>
											<FieldLabel htmlFor="task-ends">
												{m.task_ends()}
											</FieldLabel>
											<Input
												id="task-ends"
												aria-invalid={isInvalid}
												type="date"
												className="w-44"
												value={field.state.value}
												onBlur={field.handleBlur}
												onChange={(e) =>
													field.handleChange(e.currentTarget.value)
												}
											/>
											<FieldError errors={field.state.meta.errors} />
										</Field>
									);
								}}
							</form.Field>
						)}
					</div>
					<form.Field name="timeZone">
						{(field) => {
							const isInvalid =
								field.state.meta.isTouched && !field.state.meta.isValid;
							return (
								<Picker
									label={m.task_time_zone()}
									value={field.state.value}
									onChange={(next) => field.handleChange(next)}
									items={zones.map((z) => ({ value: z, label: z }))}
									error={pickerError(field.state.meta.errors, isInvalid)}
								/>
							);
						}}
					</form.Field>
					<div className="flex flex-col gap-3">
						<form.Field name="incognito">
							{(field) => (
								<Field orientation="horizontal">
									<Switch
										id="task-incognito"
										checked={field.state.value}
										onCheckedChange={(checked) => field.handleChange(checked)}
									/>
									<FieldLabel htmlFor="task-incognito">
										{m.task_incognito()}
									</FieldLabel>
								</Field>
							)}
						</form.Field>
						<form.Field name="alert">
							{(field) => (
								<Field orientation="horizontal">
									<Switch
										id="task-alert"
										checked={field.state.value}
										onCheckedChange={(checked) => field.handleChange(checked)}
									/>
									<FieldLabel htmlFor="task-alert">{m.task_alert()}</FieldLabel>
								</Field>
							)}
						</form.Field>
						<form.Field name="enabled">
							{(field) => (
								<Field orientation="horizontal">
									<Switch
										id="task-enabled"
										checked={field.state.value}
										onCheckedChange={(checked) => field.handleChange(checked)}
									/>
									<FieldLabel htmlFor="task-enabled">
										{m.task_enabled()}
									</FieldLabel>
								</Field>
							)}
						</form.Field>
					</div>
					{formError && (
						<Alert variant="destructive">
							<AlertDescription>{formError}</AlertDescription>
						</Alert>
					)}
				</FieldGroup>
				{task && <History id={task.id} />}
			</SheetForm>
			{task && (
				<AlertDialog
					open={deleting}
					onOpenChange={(open) => {
						if (!open && !deleteBusy) setDeleting(false);
					}}
				>
					<AlertDialogContent>
						<AlertDialogHeader>
							<AlertDialogTitle>{m.delete()}</AlertDialogTitle>
							<AlertDialogDescription>
								{m.task_delete_confirm()}
							</AlertDialogDescription>
						</AlertDialogHeader>
						<AlertDialogFooter>
							<AlertDialogCancel disabled={deleteBusy}>
								{m.cancel()}
							</AlertDialogCancel>
							<AlertDialogAction
								variant="destructive"
								disabled={deleteBusy}
								onClick={() => void remove()}
							>
								{deleteBusy && <Spinner data-icon="inline-start" />}
								{deleteBusy ? m.settings_saving() : m.delete()}
							</AlertDialogAction>
						</AlertDialogFooter>
					</AlertDialogContent>
				</AlertDialog>
			)}
		</>
	);
}

/** A task's Firings, newest first: when, how it went, and its Conversation or why there is none. */
function History({ id }: { id: string }) {
	const { data, isPending } = useQuery({
		queryKey: ["task", id],
		queryFn: () => ok(tasksApi()({ id }).get()),
	});
	return (
		<>
			<Separator className="mt-8" />
			<section className="flex flex-col gap-3 pt-4">
				<h2 className="font-medium">{m.task_history()}</h2>
				{isPending && (
					<div className="flex flex-col gap-2">
						<Skeleton className="h-5 w-full" />
						<Skeleton className="h-5 w-2/3" />
					</div>
				)}
				{data && !data.firings.length && (
					<Empty className="border p-4">
						<EmptyHeader>
							<EmptyTitle className="text-sm font-normal text-muted-foreground">
								{m.task_no_firings()}
							</EmptyTitle>
						</EmptyHeader>
					</Empty>
				)}
				{!!data?.firings.length && (
					<ItemList>
						{data.firings.map((f) => {
							const { icon: Icon, label, className } = OUTCOMES[f.outcome];
							return (
								<Item
									key={f.id}
									title={
										<>
											<span title={label()}>
												<Icon className={className} />
												<span className="sr-only">{label()}</span>
											</span>
											{f.conversationId ? (
												<Link
													to="/c/$conversationId"
													params={{ conversationId: f.conversationId }}
													className="text-link underline"
												>
													{f.title ?? m.untitled_conversation()}
												</Link>
											) : (
												<span className="text-muted-foreground">
													{(f.reason && REASONS[f.reason]?.()) || label()}
												</span>
											)}
											<UnreadMark unread={!!f.unread} awaitingReply={false} />
										</>
									}
									description={when(f.firedAt)}
								/>
							);
						})}
					</ItemList>
				)}
			</section>
		</>
	);
}
