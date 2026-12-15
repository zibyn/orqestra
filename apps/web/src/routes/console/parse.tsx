import { isMineruNet, MINERU_URL } from "@orqestra/integrations/shared";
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
import { Switch } from "#/components/ui/switch";
import { api, ok } from "#/lib/api";
import { formErrorMessage, formErrors } from "#/lib/form-errors";
import { errorText, saved } from "#/lib/save-errors";
import { m } from "#/paraglide/messages";

const saveDocumentParser = (
	parser: Parameters<
		ReturnType<typeof api>["api"]["document-parser"]["post"]
	>[0],
) => saved(api().api["document-parser"].post(parser));

export const Route = createFileRoute("/console/parse")({
	loader: async () => (await ok(api().api["document-parser"].get())).parser,
	component: DocumentParser,
});

type ParserTestResult = NonNullable<
	Awaited<ReturnType<typeof saveDocumentParser>>["test"]
>;

const httpUrl = (value: string) => {
	try {
		const url = new URL(value.trim());
		return url.protocol === "http:" || url.protocol === "https:";
	} catch {
		return false;
	}
};

const positiveInteger = (value: string) =>
	value === "" || (Number.isInteger(Number(value)) && Number(value) >= 1);

/** The one Document Parser (MinerU) with its write-only key. */
function DocumentParser() {
	const existing = Route.useLoaderData();
	const router = useRouter();
	const [deleting, setDeleting] = useState(false);
	const [confirmingDelete, setConfirmingDelete] = useState(false);
	const [test, setTest] = useState<ParserTestResult>();
	const form = useForm({
		defaultValues: {
			enabled: existing?.enabled ?? true,
			url: existing?.url ?? MINERU_URL,
			apiKey: "",
			requestsPerMinute: existing?.requestsPerMinute?.toString() ?? "",
			burst: existing?.burst?.toString() ?? "",
		},
		validators: {
			onSubmit: z
				.object({
					enabled: z.boolean(),
					url: z.string().superRefine((value, ctx) => {
						if (!value.trim())
							ctx.addIssue({ code: "custom", message: m.save_required() });
						else if (!httpUrl(value))
							ctx.addIssue({ code: "custom", message: m.task_error_invalid() });
					}),
					apiKey: z.string(),
					requestsPerMinute: z.string().superRefine((value, ctx) => {
						if (!positiveInteger(value))
							ctx.addIssue({ code: "custom", message: m.task_error_invalid() });
					}),
					burst: z.string().superRefine((value, ctx) => {
						if (!positiveInteger(value))
							ctx.addIssue({ code: "custom", message: m.task_error_invalid() });
					}),
				})
				.superRefine((value, ctx) => {
					if (
						isMineruNet(value.url) &&
						!existing?.keyReadable &&
						!value.apiKey.trim()
					)
						ctx.addIssue({
							code: "custom",
							path: ["apiKey"],
							message: m.api_key_required(),
						});
				}),
		},
		onSubmit: async ({ value, formApi }) => {
			setTest(undefined);
			let result: Awaited<ReturnType<typeof saveDocumentParser>>;
			try {
				result = await saveDocumentParser({
					enabled: value.enabled,
					url: value.url,
					apiKey: value.apiKey,
					requestsPerMinute:
						value.requestsPerMinute === ""
							? null
							: Number(value.requestsPerMinute),
					burst: value.burst === "" ? null : Number(value.burst),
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
			formApi.setFieldValue("apiKey", "");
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
			await ok(api().api["document-parser"].delete());
			form.setFieldValue("apiKey", "");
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
			title={m.document_parser()}
			description={m.document_parser_hint()}
		>
			<Card>
				<CardHeader>
					<CardTitle className="flex items-center gap-2">
						{existing ? m.mineru() : m.add_document_parser()}
						{existing && (
							<Badge variant="outline" className="font-mono">
								{existing.url}
							</Badge>
						)}
					</CardTitle>
					<CardDescription className="sr-only">
						{m.document_parser_hint()}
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
					{existing?.keyReadable === false && (
						<Alert variant="destructive">
							<TriangleAlertIcon />
							<AlertDescription>
								{m.document_parser_key_unreadable()}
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
							<form.Field name="enabled">
								{(field) => (
									<Field orientation="horizontal">
										<Switch
											id="parser-enabled"
											checked={field.state.value}
											onCheckedChange={(checked) => field.handleChange(checked)}
										/>
										<FieldLabel htmlFor="parser-enabled">
											{m.document_parser_enabled()}
										</FieldLabel>
									</Field>
								)}
							</form.Field>
							<div className="grid gap-5 md:grid-cols-2">
								<form.Field name="url">
									{(field) => {
										const isInvalid =
											field.state.meta.isTouched && !field.state.meta.isValid;
										return (
											<Field data-invalid={isInvalid || undefined}>
												<FieldLabel htmlFor="parser-url">
													{m.document_parser_url()}
												</FieldLabel>
												<Input
													id="parser-url"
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
												<FieldDescription>
													{m.document_parser_url_hint()}
												</FieldDescription>
												<FieldError errors={field.state.meta.errors} />
											</Field>
										);
									}}
								</form.Field>
								<form.Field name="requestsPerMinute">
									{(field) => {
										const isInvalid =
											field.state.meta.isTouched && !field.state.meta.isValid;
										return (
											<Field data-invalid={isInvalid || undefined}>
												<FieldLabel htmlFor="parser-rpm">
													{m.requests_per_minute()}
												</FieldLabel>
												<Input
													id="parser-rpm"
													name={field.name}
													type="number"
													aria-invalid={isInvalid || undefined}
													value={field.state.value}
													onBlur={field.handleBlur}
													onChange={(e) =>
														field.handleChange(e.currentTarget.value)
													}
												/>
												<FieldDescription>
													{m.requests_per_minute_hint()}
												</FieldDescription>
												<FieldError errors={field.state.meta.errors} />
											</Field>
										);
									}}
								</form.Field>
								<form.Field name="burst">
									{(field) => {
										const isInvalid =
											field.state.meta.isTouched && !field.state.meta.isValid;
										return (
											<Field data-invalid={isInvalid || undefined}>
												<FieldLabel htmlFor="parser-burst">
													{m.burst()}
												</FieldLabel>
												<Input
													id="parser-burst"
													name={field.name}
													type="number"
													aria-invalid={isInvalid || undefined}
													value={field.state.value}
													onBlur={field.handleBlur}
													onChange={(e) =>
														field.handleChange(e.currentTarget.value)
													}
												/>
												<FieldDescription>{m.burst_hint()}</FieldDescription>
												<FieldError errors={field.state.meta.errors} />
											</Field>
										);
									}}
								</form.Field>
								<form.Field name="apiKey">
									{(field) => {
										const isInvalid =
											field.state.meta.isTouched && !field.state.meta.isValid;
										return (
											<Field data-invalid={isInvalid || undefined}>
												<FieldLabel htmlFor="parser-key">
													{m.api_key()}
												</FieldLabel>
												<Input
													id="parser-key"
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
														existing?.keyReadable ? m.api_key_set() : undefined
													}
												/>
												<FieldDescription>
													{m.document_parser_key_hint()}
												</FieldDescription>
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
								{existing ? m.save() : m.add_document_parser()}
							</Button>
							{test && <ParserTestOutcome result={test} />}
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
							{m.delete_document_parser_confirm()}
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

/** Whether a just-saved Document Parser answered, or why connecting to it failed. */
function ParserTestOutcome({ result }: { result: ParserTestResult }) {
	if (result.ok)
		return (
			<Alert>
				<CheckCircle2Icon />
				<AlertDescription>{m.document_parser_test_ok()}</AlertDescription>
			</Alert>
		);
	const message = {
		auth: m.document_parser_test_auth,
		unreachable: m.document_parser_test_unreachable,
		timeout: m.document_parser_test_timeout,
		failed: m.document_parser_test_failed,
	}[result.reason];
	return (
		<Alert variant="destructive">
			<TriangleAlertIcon />
			<AlertDescription>{message({ detail: result.detail })}</AlertDescription>
		</Alert>
	);
}
