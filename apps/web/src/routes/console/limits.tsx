import type { SaveErrors } from "@orqestra/api";
import { useForm, useSelector } from "@tanstack/react-form";
import { createFileRoute, useRouter } from "@tanstack/react-router";
import { CheckCircle2Icon } from "lucide-react";
import { useState } from "react";
import { z } from "zod";
import { ConsolePage } from "#/components/ConsolePage";
import { Picker } from "#/components/Picker";
import { Alert, AlertDescription } from "#/components/ui/alert";
import { Button } from "#/components/ui/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "#/components/ui/card";
import {
	Field,
	FieldError,
	FieldGroup,
	FieldLabel,
} from "#/components/ui/field";
import { Input } from "#/components/ui/input";
import { Label } from "#/components/ui/label";
import { RadioGroup, RadioGroupItem } from "#/components/ui/radio-group";
import { Spinner } from "#/components/ui/spinner";
import { api, ok } from "#/lib/api";
import { formErrorMessage, formErrors } from "#/lib/form-errors";
import { errorText, saved } from "#/lib/save-errors";
import { m } from "#/paraglide/messages";

const load = async () => (await ok(api().api.limits.get())).limits;

export const Route = createFileRoute("/console/limits")({
	loader: load,
	component: LimitsPage,
});

type Limits = Awaited<ReturnType<typeof load>>;
type LimitKey = Exclude<keyof Limits, "spendingLimit" | "resetTimeZone">;
type FormValues = { [K in LimitKey]: string } & {
	spendingLimit: { mode: "unlimited" | "limited"; usd: string };
	resetTimeZone: string;
};

// durations are stored in seconds and edited in minutes
const fields: {
	key: LimitKey;
	label: () => string;
	minutes?: boolean;
	max?: number;
}[] = [
	{
		key: "maxScheduledTasksPerUser",
		label: m.limit_max_scheduled_tasks_per_user,
	},
	{
		key: "minFiringInterval",
		label: m.limit_min_firing_interval,
		minutes: true,
	},
	{
		key: "timerRingsPerUserMessage",
		label: m.limit_timer_rings_per_user_message,
	},
	{ key: "unattendedMaxSteps", label: m.limit_unattended_max_steps },
	{
		key: "unattendedMaxDuration",
		label: m.limit_unattended_max_duration,
		minutes: true,
	},
	{ key: "maxSubagentDepth", label: m.limit_max_subagent_depth, max: 3 },
	{
		key: "maxWorkspacesPerUser",
		label: m.limit_max_workspaces_per_user,
	},
	{
		key: "maxCollaboratorsPerWorkspace",
		label: m.limit_max_collaborators_per_workspace,
	},
	{
		key: "maxIssuesPerWorkspace",
		label: m.limit_max_issues_per_workspace,
		max: 100_000,
	},
	{
		key: "backgroundCallMaxDuration",
		label: m.limit_background_call_max_duration,
		minutes: true,
		max: 30 * 24 * 60,
	},
	{
		key: "compactionReserveTokens",
		label: m.limit_compaction_reserve_tokens,
	},
	{
		key: "compactionKeepRecentTokens",
		label: m.limit_compaction_keep_recent_tokens,
	},
];

function initialValues(stored: Limits): FormValues {
	return {
		...Object.fromEntries(
			fields.map((f) => [
				f.key,
				String(f.minutes ? stored[f.key] / 60 : stored[f.key]),
			]),
		),
		spendingLimit: {
			mode: stored.spendingLimit.mode,
			usd:
				stored.spendingLimit.mode === "limited"
					? String(stored.spendingLimit.usd)
					: "",
		},
		resetTimeZone: stored.resetTimeZone,
	} as FormValues;
}

function limitsSchema() {
	const shape: Record<string, z.ZodType> = {};
	for (const f of fields) {
		shape[f.key] = z.string().superRefine((raw, ctx) => {
			if (!raw.trim()) {
				ctx.addIssue({ code: "custom", message: m.save_required() });
				return;
			}
			const value = Number(raw);
			if (
				!Number.isFinite(value) ||
				!Number.isInteger(value) ||
				value < 1 ||
				(f.max !== undefined && value > f.max)
			)
				ctx.addIssue({ code: "custom", message: m.task_error_invalid() });
		});
	}
	shape.spendingLimit = z
		.object({
			mode: z.enum(["unlimited", "limited"]),
			usd: z.string(),
		})
		.superRefine((value, ctx) => {
			if (value.mode !== "limited") return;
			if (!value.usd.trim()) {
				ctx.addIssue({
					code: "custom",
					path: ["usd"],
					message: m.save_required(),
				});
				return;
			}
			const usd = Number(value.usd);
			if (!Number.isFinite(usd) || usd < 0)
				ctx.addIssue({
					code: "custom",
					path: ["usd"],
					message: m.task_error_invalid(),
				});
		});
	shape.resetTimeZone = z.string().superRefine((value, ctx) => {
		if (!value.trim())
			ctx.addIssue({ code: "custom", message: m.save_required() });
	});
	return z.object(shape) as unknown as z.ZodType<FormValues, FormValues>;
}

function limitsPayload(value: FormValues): Limits {
	return {
		...Object.fromEntries(
			fields.map((f) => [
				f.key,
				Math.round(Number(value[f.key]) * (f.minutes ? 60 : 1)),
			]),
		),
		// an empty amount goes as none, for the api to refuse rather than read as $0
		spendingLimit:
			value.spendingLimit.mode === "limited"
				? {
						mode: "limited",
						usd: value.spendingLimit.usd.trim()
							? Number(value.spendingLimit.usd)
							: undefined,
					}
				: { mode: "unlimited" },
		resetTimeZone: value.resetTimeZone,
	} as unknown as Limits;
}

function limitsFormErrors(errors: SaveErrors) {
	const mapped = formErrors(errors);
	if (mapped.fields.spendingLimit) {
		mapped.fields["spendingLimit.mode"] = mapped.fields.spendingLimit;
		delete mapped.fields.spendingLimit;
	}
	return mapped;
}

/** The instance's Limits, read by the next Run. */
function LimitsPage() {
	const stored = Route.useLoaderData();
	const router = useRouter();
	const [done, setDone] = useState(false);
	const form = useForm({
		defaultValues: initialValues(stored),
		validators: { onSubmit: limitsSchema() },
		onSubmit: async ({ value, formApi }) => {
			setDone(false);
			let errors: SaveErrors;
			try {
				const result = await saved(api().api.limits.put(limitsPayload(value)));
				errors = result.errors;
			} catch (e) {
				formApi.setErrorMap({
					onSubmit: { form: { message: errorText(e) }, fields: {} },
				});
				return;
			}
			if (Object.keys(errors).length) {
				formApi.setErrorMap({ onSubmit: limitsFormErrors(errors) });
			} else {
				formApi.setErrorMap({ onSubmit: { fields: {} } });
				setDone(true);
			}
			await router.invalidate();
		},
	});
	const isSubmitting = useSelector(form.store, (state) => state.isSubmitting);
	const formError = useSelector(form.store, (state) =>
		formErrorMessage(state.errorMap.onSubmit),
	);
	const zone = useSelector(form.store, (state) => state.values.resetTimeZone);
	const zones = [
		...new Set([zone, "UTC", ...Intl.supportedValuesOf("timeZone")]),
	];

	return (
		<ConsolePage title={m.limits()} description={m.limits_hint()}>
			<Card>
				<CardHeader>
					<CardTitle className="sr-only">{m.limits()}</CardTitle>
					<CardDescription className="sr-only">
						{m.limits_hint()}
					</CardDescription>
				</CardHeader>
				<CardContent>
					<form
						noValidate
						onSubmit={(e) => {
							e.preventDefault();
							if (!isSubmitting) void form.handleSubmit();
						}}
					>
						<FieldGroup className="gap-5">
							<div className="grid gap-5 md:grid-cols-2">
								{fields.map((f) => (
									<form.Field key={f.key} name={f.key}>
										{(field) => {
											const isInvalid =
												field.state.meta.isTouched && !field.state.meta.isValid;
											return (
												<Field data-invalid={isInvalid || undefined}>
													<FieldLabel htmlFor={`limit-${f.key}`}>
														{f.label()}
													</FieldLabel>
													<Input
														id={`limit-${f.key}`}
														name={field.name}
														type="number"
														min={1}
														max={f.max}
														step={1}
														aria-invalid={isInvalid || undefined}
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
								))}
							</div>
							<div className="grid gap-5 md:grid-cols-2">
								<form.Field name="spendingLimit.mode">
									{(modeField) => {
										const modeInvalid =
											modeField.state.meta.isTouched &&
											!modeField.state.meta.isValid;
										return (
											<form.Field name="spendingLimit.usd">
												{(usdField) => {
													const limited = modeField.state.value === "limited";
													const usdInvalid =
														limited &&
														usdField.state.meta.isTouched &&
														!usdField.state.meta.isValid;
													const invalid = modeInvalid || usdInvalid;
													return (
														<Field data-invalid={invalid || undefined}>
															<FieldLabel id="limit-spending">
																{m.limit_spending_limit()}
															</FieldLabel>
															<RadioGroup
																aria-labelledby="limit-spending"
																aria-invalid={invalid || undefined}
																className="flex flex-wrap gap-4"
																value={modeField.state.value}
																onValueChange={(mode) =>
																	modeField.handleChange(
																		mode as typeof modeField.state.value,
																	)
																}
															>
																<Label className="font-normal">
																	<RadioGroupItem value="unlimited" />
																	{m.limit_spending_unlimited()}
																</Label>
																<Label className="font-normal">
																	<RadioGroupItem value="limited" />
																	{m.limit_spending_limited()}
																</Label>
															</RadioGroup>
															{limited && (
																<Input
																	type="number"
																	aria-label={m.limit_spending_usd()}
																	placeholder={m.limit_spending_usd()}
																	min={0}
																	step="any"
																	aria-invalid={usdInvalid || undefined}
																	value={usdField.state.value}
																	onBlur={usdField.handleBlur}
																	onChange={(e) =>
																		usdField.handleChange(e.currentTarget.value)
																	}
																/>
															)}
															<FieldError
																errors={[
																	...modeField.state.meta.errors,
																	...(limited
																		? usdField.state.meta.errors
																		: []),
																]}
															/>
														</Field>
													);
												}}
											</form.Field>
										);
									}}
								</form.Field>
								<form.Field name="resetTimeZone">
									{(field) => {
										const error = field.state.meta.errors
											.map((e) => formErrorMessage(e))
											.filter(Boolean)
											.join(" ");
										return (
											<Picker
												label={m.limit_reset_time_zone()}
												error={error || undefined}
												value={field.state.value}
												onChange={(value) => field.handleChange(value)}
												items={zones.map((z) => ({ value: z, label: z }))}
											/>
										);
									}}
								</form.Field>
							</div>
							<Button
								type="submit"
								className="self-start"
								disabled={isSubmitting}
							>
								{isSubmitting && <Spinner data-icon="inline-start" />}
								{m.save()}
							</Button>
							{done && (
								<Alert>
									<CheckCircle2Icon />
									<AlertDescription>{m.limits_saved()}</AlertDescription>
								</Alert>
							)}
							{formError && (
								<Alert variant="destructive">
									<AlertDescription>{formError}</AlertDescription>
								</Alert>
							)}
						</FieldGroup>
					</form>
				</CardContent>
			</Card>
		</ConsolePage>
	);
}
