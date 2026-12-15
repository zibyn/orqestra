import type { SaveErrors } from "@orqestra/api";
import type { UserSpendingLimit } from "@orqestra/conversations/shared";
import { useForm, useSelector } from "@tanstack/react-form";
import { createFileRoute, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { z } from "zod";
import { ConsolePage } from "#/components/ConsolePage";
import { Alert, AlertDescription } from "#/components/ui/alert";
import { Button } from "#/components/ui/button";
import { Field, FieldError } from "#/components/ui/field";
import { Input } from "#/components/ui/input";
import { Label } from "#/components/ui/label";
import { RadioGroup, RadioGroupItem } from "#/components/ui/radio-group";
import { Spinner } from "#/components/ui/spinner";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "#/components/ui/table";
import { useTimeZone } from "#/hooks/use-time-zone";
import { api, ok } from "#/lib/api";
import { formErrorMessage, formErrors } from "#/lib/form-errors";
import { errorText, saved } from "#/lib/save-errors";
import { m } from "#/paraglide/messages";
import { getLocale } from "#/paraglide/runtime";

export const Route = createFileRoute("/console/users")({
	loader: async () => (await ok(api().api.users.get())).users,
	component: UsersPage,
});

const settingText = (s: UserSpendingLimit) =>
	s.mode === "default"
		? m.user_spending_default()
		: s.mode === "unlimited"
			? m.user_spending_unlimited()
			: m.user_spending_limited({ usd: s.usd.toLocaleString(getLocale()) });

/** The Users who have used Orqestra; the Admin viewing is one of them, so the list is never empty. */
function UsersPage() {
	const users = Route.useLoaderData();
	const [editing, setEditing] = useState<string>();
	const locale = getLocale();
	const timeZone = useTimeZone();
	return (
		<ConsolePage title={m.users()} description={m.users_hint()}>
			<div className="rounded-xl border">
				<Table>
					<TableHeader>
						<TableRow>
							<TableHead>{m.user_name()}</TableHead>
							<TableHead>{m.user_email()}</TableHead>
							<TableHead>{m.user_last_active()}</TableHead>
							<TableHead className="text-right">{m.user_spent()}</TableHead>
							<TableHead>{m.user_spending_limit()}</TableHead>
						</TableRow>
					</TableHeader>
					<TableBody>
						{users.map((u) => (
							<TableRow key={u.id}>
								<TableCell className="font-medium">{u.name}</TableCell>
								<TableCell className="text-muted-foreground">
									{u.email ?? "—"}
								</TableCell>
								<TableCell>
									{new Date(u.lastActiveAt).toLocaleString(locale, {
										timeZone,
									})}
								</TableCell>
								<TableCell className="text-right">
									{u.spent.toLocaleString(locale, {
										style: "currency",
										currency: "USD",
										maximumFractionDigits: 4,
									})}
								</TableCell>
								<TableCell>
									{editing === u.id ? (
										<SpendingLimitEditor
											userId={u.id}
											stored={u.spendingLimit}
											onDone={() => setEditing(undefined)}
										/>
									) : (
										<div className="flex items-center gap-2">
											{settingText(u.spendingLimit)}
											<Button
												variant="ghost"
												size="sm"
												onClick={() => setEditing(u.id)}
											>
												{m.edit()}
											</Button>
										</div>
									)}
								</TableCell>
							</TableRow>
						))}
					</TableBody>
				</Table>
			</div>
		</ConsolePage>
	);
}

/** A User's own Spending Limit: follow the default, unlimited, or so many dollars, the amount asked for only then. */
function SpendingLimitEditor({
	userId,
	stored,
	onDone,
}: {
	userId: string;
	stored: UserSpendingLimit;
	onDone: () => void;
}) {
	const router = useRouter();
	const form = useForm({
		defaultValues: {
			mode: stored.mode,
			usd: stored.mode === "limited" ? String(stored.usd) : "",
		},
		validators: {
			onSubmit: z
				.object({
					mode: z.enum(["default", "unlimited", "limited"]),
					usd: z.string(),
				})
				.superRefine((value, ctx) => {
					if (value.mode !== "limited") return;
					if (!value.usd.trim())
						ctx.addIssue({
							code: "custom",
							path: ["usd"],
							message: m.save_required(),
						});
					else if (!Number.isFinite(Number(value.usd)) || Number(value.usd) < 0)
						ctx.addIssue({
							code: "custom",
							path: ["usd"],
							message: m.task_error_invalid(),
						});
				}),
		},
		onSubmit: async ({ value, formApi }) => {
			// an empty amount goes as none, for the api to refuse rather than read as $0
			const body = (
				value.mode === "limited"
					? {
							mode: value.mode,
							usd: value.usd.trim() ? Number(value.usd) : undefined,
						}
					: { mode: value.mode }
			) as UserSpendingLimit;
			let errors: SaveErrors;
			try {
				const result = await saved(
					api().api.users({ id: userId })["spending-limit"].put(body),
				);
				errors = result.errors;
			} catch (e) {
				formApi.setErrorMap({
					onSubmit: { form: { message: errorText(e) }, fields: {} },
				});
				return;
			}
			if (Object.keys(errors).length) {
				formApi.setErrorMap({ onSubmit: formErrors(errors) });
				return;
			}
			await router.invalidate();
			onDone();
		},
	});
	const isSubmitting = useSelector(form.store, (state) => state.isSubmitting);
	const formError = useSelector(form.store, (state) =>
		formErrorMessage(state.errorMap.onSubmit),
	);

	return (
		<form
			noValidate
			className="flex flex-col gap-2"
			onSubmit={(e) => {
				e.preventDefault();
				if (!isSubmitting) void form.handleSubmit();
			}}
		>
			<form.Field name="mode">
				{(modeField) => {
					const modeInvalid =
						modeField.state.meta.isTouched && !modeField.state.meta.isValid;
					return (
						<form.Field name="usd">
							{(usdField) => {
								const limited = modeField.state.value === "limited";
								const usdInvalid =
									limited &&
									usdField.state.meta.isTouched &&
									!usdField.state.meta.isValid;
								const invalid = modeInvalid || usdInvalid;
								return (
									<Field data-invalid={invalid || undefined}>
										<RadioGroup
											aria-label={m.user_spending_limit()}
											aria-invalid={invalid || undefined}
											className="flex flex-wrap gap-4"
											value={modeField.state.value}
											onValueChange={(v) =>
												modeField.handleChange(
													v as typeof modeField.state.value,
												)
											}
										>
											<Label className="font-normal">
												<RadioGroupItem value="default" />
												{m.user_spending_default()}
											</Label>
											<Label className="font-normal">
												<RadioGroupItem value="unlimited" />
												{m.user_spending_unlimited()}
											</Label>
											<Label className="font-normal">
												<RadioGroupItem value="limited" />
												{m.user_spending_limited_option()}
											</Label>
										</RadioGroup>
										{limited && (
											<Input
												type="number"
												aria-label={m.limit_spending_usd()}
												placeholder={m.limit_spending_usd()}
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
												...(limited ? usdField.state.meta.errors : []),
											]}
										/>
									</Field>
								);
							}}
						</form.Field>
					);
				}}
			</form.Field>
			{formError && (
				<Alert variant="destructive">
					<AlertDescription>{formError}</AlertDescription>
				</Alert>
			)}
			<div className="flex gap-2">
				<Button type="submit" size="sm" disabled={isSubmitting}>
					{isSubmitting && <Spinner data-icon="inline-start" />}
					{m.save()}
				</Button>
				<Button type="button" variant="ghost" size="sm" onClick={onDone}>
					{m.cancel()}
				</Button>
			</div>
		</form>
	);
}
