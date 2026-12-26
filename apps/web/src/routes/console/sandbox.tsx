import { useForm, useSelector } from "@tanstack/react-form";
import { createFileRoute, useRouter } from "@tanstack/react-router";
import { CheckCircle2Icon, TriangleAlertIcon } from "lucide-react";
import { useState } from "react";
import { z } from "zod";
import { ConsolePage } from "#/components/ConsolePage";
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
	Field,
	FieldDescription,
	FieldError,
	FieldGroup,
	FieldLabel,
} from "#/components/ui/field";
import { Input } from "#/components/ui/input";
import { Spinner } from "#/components/ui/spinner";
import { api, ok } from "#/lib/api";
import { formErrorMessage, formErrors } from "#/lib/form-errors";
import { errorText, saved } from "#/lib/save-errors";
import { m } from "#/paraglide/messages";

const saveSandboxProvider = (
	provider: Parameters<
		ReturnType<typeof api>["api"]["sandbox-provider"]["post"]
	>[0],
) => saved(api().api["sandbox-provider"].post(provider));

export const Route = createFileRoute("/console/sandbox")({
	loader: async () => (await ok(api().api["sandbox-provider"].get())).provider,
	component: SandboxProvider,
});

type SandboxTestResult = NonNullable<
	Awaited<ReturnType<typeof saveSandboxProvider>>["test"]
>;

const GiB = 1024 ** 3;

const httpUrl = (value: string) => {
	try {
		const url = new URL(value.trim());
		return url.protocol === "http:" || url.protocol === "https:";
	} catch {
		return false;
	}
};

/** The one Sandbox Provider (orrery) with its write-only API Token. */
function SandboxProvider() {
	const existing = Route.useLoaderData();
	const router = useRouter();
	const [deleting, setDeleting] = useState(false);
	const [confirmingDelete, setConfirmingDelete] = useState(false);
	const [test, setTest] = useState<SandboxTestResult>();
	const form = useForm({
		defaultValues: {
			url: existing?.url ?? "",
			token: "",
			template: existing?.template ?? "",
			scriptTemplate: existing?.scriptTemplate ?? "",
			cpu: String(existing?.cpu ?? 2),
			memory: String((existing?.memory ?? 2 * GiB) / GiB),
		},
		validators: {
			onSubmit: z.object({
				url: z.string().superRefine((value, ctx) => {
					if (!value.trim())
						ctx.addIssue({ code: "custom", message: m.save_required() });
					else if (!httpUrl(value))
						ctx.addIssue({ code: "custom", message: m.task_error_invalid() });
				}),
				token: z.string().superRefine((value, ctx) => {
					if (!existing?.tokenReadable && !value.trim())
						ctx.addIssue({
							code: "custom",
							message: m.sandbox_token_required(),
						});
				}),
				template: z.string(),
				scriptTemplate: z.string(),
				cpu: z.string().superRefine((value, ctx) => {
					if (!value.trim())
						ctx.addIssue({ code: "custom", message: m.save_required() });
					else if (!Number.isFinite(Number(value)) || Number(value) < 0.1)
						ctx.addIssue({ code: "custom", message: m.task_error_invalid() });
				}),
				memory: z.string().superRefine((value, ctx) => {
					if (!value.trim())
						ctx.addIssue({ code: "custom", message: m.save_required() });
					else if (!Number.isFinite(Number(value)) || Number(value) < 0.25)
						ctx.addIssue({ code: "custom", message: m.task_error_invalid() });
				}),
			}),
		},
		onSubmit: async ({ value, formApi }) => {
			setTest(undefined);
			let result: Awaited<ReturnType<typeof saveSandboxProvider>>;
			try {
				result = await saveSandboxProvider({
					url: value.url,
					token: value.token,
					template: value.template,
					scriptTemplate: value.scriptTemplate,
					cpu: Number(value.cpu),
					memory: Math.round(Number(value.memory) * GiB),
				});
			} catch (e) {
				formApi.setErrorMap({
					onSubmit: { form: { message: errorText(e) }, fields: {} },
				});
				return;
			}
			setTest(result.test);
			if (Object.keys(result.errors).length) {
				formApi.setErrorMap({ onSubmit: formErrors(result.errors) });
				await router.invalidate();
				return;
			}
			formApi.setFieldValue("token", "");
			await router.invalidate();
		},
	});
	const isSubmitting = useSelector(form.store, (state) => state.isSubmitting);
	const formError = useSelector(form.store, (state) =>
		formErrorMessage(state.errorMap.onSubmit),
	);

	async function remove() {
		setDeleting(true);
		setTest(undefined);
		try {
			await ok(api().api["sandbox-provider"].delete());
			form.setFieldValue("token", "");
			form.setErrorMap({ onSubmit: { fields: {} } });
			await router.invalidate();
		} catch (e) {
			form.setErrorMap({
				onSubmit: { form: { message: errorText(e) }, fields: {} },
			});
		} finally {
			setDeleting(false);
		}
	}

	const pending = isSubmitting || deleting;

	return (
		<ConsolePage
			title={m.sandbox_provider()}
			description={m.sandbox_provider_hint()}
		>
			<Card>
				<CardHeader>
					<CardTitle className="flex items-center gap-2">
						{existing ? m.orrery() : m.add_sandbox_provider()}
						{existing && (
							<Badge variant="outline" className="font-mono">
								{existing.url}
							</Badge>
						)}
					</CardTitle>
					<CardDescription className="sr-only">
						{m.sandbox_provider_hint()}
					</CardDescription>
					{existing && (
						<CardAction>
							<Button
								size="sm"
								variant="destructive"
								disabled={pending}
								onClick={() => setConfirmingDelete(true)}
							>
								{deleting && <Spinner data-icon="inline-start" />}
								{m.delete()}
							</Button>
						</CardAction>
					)}
				</CardHeader>
				<CardContent className="gap-5">
					{existing && !existing.tokenReadable && (
						<Alert variant="destructive">
							<TriangleAlertIcon />
							<AlertDescription>
								{m.sandbox_token_unreadable()}
							</AlertDescription>
						</Alert>
					)}
					<form
						noValidate
						onSubmit={(e) => {
							e.preventDefault();
							if (!pending) void form.handleSubmit();
						}}
					>
						<FieldGroup className="gap-5">
							<div className="grid gap-5 md:grid-cols-2">
								<form.Field name="url">
									{(field) => {
										const isInvalid =
											field.state.meta.isTouched && !field.state.meta.isValid;
										return (
											<Field data-invalid={isInvalid || undefined}>
												<FieldLabel htmlFor="sandbox-url">
													{m.sandbox_url()}
												</FieldLabel>
												<Input
													id="sandbox-url"
													name={field.name}
													type="text"
													inputMode="url"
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
								<form.Field name="token">
									{(field) => {
										const isInvalid =
											field.state.meta.isTouched && !field.state.meta.isValid;
										return (
											<Field data-invalid={isInvalid || undefined}>
												<FieldLabel htmlFor="sandbox-token">
													{m.sandbox_token()}
												</FieldLabel>
												<Input
													id="sandbox-token"
													name={field.name}
													type="password"
													autoComplete="off"
													aria-invalid={isInvalid || undefined}
													value={field.state.value}
													onBlur={field.handleBlur}
													onChange={(e) =>
														field.handleChange(e.currentTarget.value)
													}
													placeholder={
														existing?.tokenReadable ? m.api_key_set() : "orr_…"
													}
												/>
												<FieldError errors={field.state.meta.errors} />
											</Field>
										);
									}}
								</form.Field>
							</div>
							<form.Field name="template">
								{(field) => (
									<Field>
										<FieldLabel htmlFor="sandbox-template">
											{m.sandbox_template()}
										</FieldLabel>
										<Input
											id="sandbox-template"
											name={field.name}
											value={field.state.value}
											onBlur={field.handleBlur}
											onChange={(e) =>
												field.handleChange(e.currentTarget.value)
											}
											placeholder={m.sandbox_template_default()}
										/>
										<FieldDescription>
											{m.sandbox_template_hint()}
										</FieldDescription>
									</Field>
								)}
							</form.Field>
							<form.Field name="scriptTemplate">
								{(field) => (
									<Field>
										<FieldLabel htmlFor="sandbox-script-template">
											{m.sandbox_script_template()}
										</FieldLabel>
										<Input
											id="sandbox-script-template"
											name={field.name}
											value={field.state.value}
											onBlur={field.handleBlur}
											onChange={(e) =>
												field.handleChange(e.currentTarget.value)
											}
										/>
										<FieldDescription>
											{m.sandbox_script_template_hint()}
										</FieldDescription>
									</Field>
								)}
							</form.Field>
							<div className="grid gap-5 md:grid-cols-2">
								<form.Field name="cpu">
									{(field) => {
										const isInvalid =
											field.state.meta.isTouched && !field.state.meta.isValid;
										return (
											<Field data-invalid={isInvalid || undefined}>
												<FieldLabel htmlFor="sandbox-cpu">
													{m.sandbox_cpu()}
												</FieldLabel>
												<Input
													id="sandbox-cpu"
													name={field.name}
													type="number"
													step={0.1}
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
								<form.Field name="memory">
									{(field) => {
										const isInvalid =
											field.state.meta.isTouched && !field.state.meta.isValid;
										return (
											<Field data-invalid={isInvalid || undefined}>
												<FieldLabel htmlFor="sandbox-memory">
													{m.sandbox_memory()}
												</FieldLabel>
												<Input
													id="sandbox-memory"
													name={field.name}
													type="number"
													step={0.25}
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
							</div>
							<Button
								type="submit"
								className="self-start"
								variant={existing ? "outline" : "default"}
								disabled={pending}
							>
								{isSubmitting && <Spinner data-icon="inline-start" />}
								{existing ? m.save() : m.add_sandbox_provider()}
							</Button>
							{test && <SandboxTestOutcome result={test} />}
							{formError && (
								<Alert variant="destructive">
									<AlertDescription>{formError}</AlertDescription>
								</Alert>
							)}
						</FieldGroup>
					</form>
				</CardContent>
			</Card>
			<AlertDialog open={confirmingDelete} onOpenChange={setConfirmingDelete}>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>{m.delete()}</AlertDialogTitle>
						<AlertDialogDescription>
							{m.delete_sandbox_provider_confirm()}
						</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel>{m.cancel()}</AlertDialogCancel>
						<AlertDialogAction
							variant="destructive"
							onClick={() => {
								setConfirmingDelete(false);
								void remove();
							}}
						>
							{m.delete()}
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</ConsolePage>
	);
}

/** Whether a just-saved Sandbox Provider answered, or why connecting to it failed. */
function SandboxTestOutcome({ result }: { result: SandboxTestResult }) {
	if (result.ok)
		return (
			<Alert>
				<CheckCircle2Icon />
				<AlertDescription>{m.sandbox_test_ok()}</AlertDescription>
			</Alert>
		);
	const message = {
		auth: m.sandbox_test_auth,
		unreachable: m.sandbox_test_unreachable,
		timeout: m.sandbox_test_timeout,
		failed: m.sandbox_test_failed,
	}[result.reason];
	return (
		<Alert variant="destructive">
			<TriangleAlertIcon />
			<AlertDescription>{message({ detail: result.detail })}</AlertDescription>
		</Alert>
	);
}
