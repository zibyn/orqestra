import { useForm, useSelector } from "@tanstack/react-form";
import { createFileRoute } from "@tanstack/react-router";
import { CheckCircle2Icon, TriangleAlertIcon } from "lucide-react";
import { z } from "zod";
import { ConsolePage } from "#/components/ConsolePage";
import { IntegrationSetup } from "#/components/IntegrationSetup";
import { Alert, AlertDescription } from "#/components/ui/alert";
import { Button } from "#/components/ui/button";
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

export const Route = createFileRoute("/console/linear")({
	// where the api's callback sends the Admin back from Linear
	validateSearch: (search): { error?: string } =>
		typeof search.error === "string" ? { error: search.error } : {},
	loader: () => ok(api().api({ kind: "linear" }).get()),
	component: Linear,
});

const callbackErrors: Record<string, () => string> = {
	state_invalid: m.linear_state_invalid,
	denied: m.linear_denied,
	failed: m.linear_failed,
};

function linearSchema(clientSecretSet: boolean, webhookSecretSet: boolean) {
	return z.object({
		clientId: z.string().superRefine((value, ctx) => {
			if (!value.trim())
				ctx.addIssue({ code: "custom", message: m.save_required() });
		}),
		clientSecret: z.string().superRefine((value, ctx) => {
			if (!clientSecretSet && !value.trim())
				ctx.addIssue({ code: "custom", message: m.secret_required() });
		}),
		webhookSecret: z.string().superRefine((value, ctx) => {
			if (!webhookSecretSet && !value.trim())
				ctx.addIssue({ code: "custom", message: m.secret_required() });
		}),
	});
}

/**
 * Orqestra's Linear app: how to create it in Linear, its credentials, write-only secrets, the workspace it is installed in, and whether
 * it is enabled.
 */
function Linear() {
	const { installation, enabled, accounts, setup } = Route.useLoaderData();
	const search = Route.useSearch();
	const workspace = installation?.workspace;
	const form = useForm({
		defaultValues: {
			clientId: installation?.clientId ?? "",
			clientSecret: "",
			webhookSecret: "",
		},
		validators: {
			onSubmit: linearSchema(
				!!installation?.clientSecretReadable,
				!!installation?.webhookSecretReadable,
			),
		},
		onSubmit: async ({ value, formApi }) => {
			try {
				const result = await saved(api().api({ kind: "linear" }).post(value));
				if (Object.keys(result.errors).length) {
					formApi.setErrorMap({ onSubmit: formErrors(result.errors) });
					return;
				}
				// on to Linear's authorization page, which sends the Admin back here
				if (result.url) location.assign(result.url);
			} catch (e) {
				formApi.setErrorMap({
					onSubmit: { form: { message: errorText(e) }, fields: {} },
				});
			}
		},
	});
	const isSubmitting = useSelector(form.store, (state) => state.isSubmitting);
	const formError = useSelector(form.store, (state) =>
		formErrorMessage(state.errorMap.onSubmit),
	);

	return (
		<ConsolePage title={m.linear()} description={m.linear_hint()}>
			<IntegrationSetup
				kind="linear"
				setup={setup}
				enabled={enabled}
				accounts={accounts}
			>
				{workspace &&
					(installation?.needsReinstall ? (
						<Alert variant="destructive">
							<TriangleAlertIcon />
							<AlertDescription>
								{m.linear_needs_reinstall({ workspace })}
							</AlertDescription>
						</Alert>
					) : (
						<Alert>
							<CheckCircle2Icon />
							<AlertDescription>
								{m.linear_connected({ workspace })}
							</AlertDescription>
						</Alert>
					))}
				{search.error && (
					<Alert variant="destructive">
						<TriangleAlertIcon />
						<AlertDescription>
							{(callbackErrors[search.error] ?? m.linear_failed)()}
						</AlertDescription>
					</Alert>
				)}
				<form
					noValidate
					onSubmit={(e) => {
						e.preventDefault();
						if (!isSubmitting) void form.handleSubmit();
					}}
				>
					<FieldGroup className="gap-5">
						<form.Field name="clientId">
							{(field) => {
								const isInvalid =
									field.state.meta.isTouched && !field.state.meta.isValid;
								return (
									<Field data-invalid={isInvalid || undefined}>
										<FieldLabel htmlFor="linear-client-id">
											{m.mcp_oauth_client_id()}
										</FieldLabel>
										<Input
											id="linear-client-id"
											name={field.name}
											className="font-mono"
											value={field.state.value}
											onBlur={field.handleBlur}
											onChange={(e) =>
												field.handleChange(e.currentTarget.value)
											}
											aria-invalid={isInvalid || undefined}
										/>
										<FieldError errors={field.state.meta.errors} />
									</Field>
								);
							}}
						</form.Field>
						<div className="grid gap-5 md:grid-cols-2">
							<form.Field name="clientSecret">
								{(field) => {
									const isInvalid =
										field.state.meta.isTouched && !field.state.meta.isValid;
									return (
										<Field data-invalid={isInvalid || undefined}>
											<FieldLabel htmlFor="linear-client-secret">
												{m.mcp_oauth_client_secret()}
											</FieldLabel>
											<Input
												id="linear-client-secret"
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
													installation?.clientSecretReadable
														? m.mcp_oauth_client_secret_set()
														: undefined
												}
											/>
											<FieldError errors={field.state.meta.errors} />
										</Field>
									);
								}}
							</form.Field>
							<form.Field name="webhookSecret">
								{(field) => {
									const isInvalid =
										field.state.meta.isTouched && !field.state.meta.isValid;
									return (
										<Field data-invalid={isInvalid || undefined}>
											<FieldLabel htmlFor="linear-webhook-secret">
												{m.linear_webhook_secret()}
											</FieldLabel>
											<Input
												id="linear-webhook-secret"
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
													installation?.webhookSecretReadable
														? m.mcp_oauth_client_secret_set()
														: undefined
												}
											/>
											<FieldDescription>
												{m.linear_webhook_secret_hint()}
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
							variant={
								workspace && !installation?.needsReinstall
									? "outline"
									: "default"
							}
							disabled={isSubmitting}
						>
							{isSubmitting && <Spinner data-icon="inline-start" />}
							{workspace ? m.linear_reinstall() : m.linear_install()}
						</Button>
						{formError && (
							<Alert variant="destructive">
								<AlertDescription>{formError}</AlertDescription>
							</Alert>
						)}
					</FieldGroup>
				</form>
			</IntegrationSetup>
		</ConsolePage>
	);
}
