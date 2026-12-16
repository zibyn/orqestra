import { useForm, useSelector } from "@tanstack/react-form";
import { createFileRoute, notFound, useRouter } from "@tanstack/react-router";
import { CheckCircle2Icon, TriangleAlertIcon } from "lucide-react";
import type { ChangeEvent } from "react";
import { z } from "zod";
import { ConsolePage } from "#/components/ConsolePage";
import { IntegrationSetup, translated } from "#/components/IntegrationSetup";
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
import { Textarea } from "#/components/ui/textarea";
import { api } from "#/lib/api";
import { formErrorMessage, formErrors } from "#/lib/form-errors";
import { errorText, saved } from "#/lib/save-errors";
import { m } from "#/paraglide/messages";

// An Integration whose app installs by the credentials it gave the Admin (Feishu, WeCom, GitHub, email); Linear has its own page
export const Route = createFileRoute("/console/$kind")({
	// where the api sends the Admin back from an Integration's setup callback (GitHub's Setup URL)
	validateSearch: (search): { error?: string } =>
		typeof search.error === "string" ? { error: search.error } : {},
	loader: async ({ params }) => {
		const { data, error } = await api()
			.api({ kind: params.kind })
			.credentials.get();
		// no Integration of that kind, or one installed by OAuth
		if (error?.status === 404) throw notFound();
		if (error) throw error;
		return data;
	},
	component: Integration,
});

const setupErrors: Record<string, () => string> = {
	setup_invalid: m.integration_setup_invalid,
	setup_credentials_missing: m.integration_setup_credentials_missing,
	setup_failed: m.integration_setup_failed,
};

/**
 * Orqestra's app in an Integration: how to set it up there, what the Admin enters, secrets write-only, the workspace they connect to,
 * and whether it is enabled.
 */
function Integration() {
	const { kind } = Route.useParams();
	const { name, fields, installation, enabled, accounts, setup } =
		Route.useLoaderData();
	const search = Route.useSearch();
	const router = useRouter();
	const form = useForm({
		defaultValues: Object.fromEntries(
			fields.map((f) => [f.name, f.value]),
		) as Record<string, string>,
		validators: {
			onSubmit: z.record(z.string(), z.string()).superRefine((values, ctx) => {
				for (const f of fields) {
					if (f.optional || (f.secret && f.readable)) continue;
					if (!(values[f.name] ?? "").trim())
						ctx.addIssue({
							code: "custom",
							path: [f.name],
							message: f.secret ? m.secret_required() : m.save_required(),
						});
				}
			}),
		},
		onSubmit: async ({ value, formApi }) => {
			try {
				const result = await saved(api().api({ kind }).credentials.put(value));
				if (Object.keys(result.errors).length) {
					formApi.setErrorMap({ onSubmit: formErrors(result.errors) });
					return;
				}
				// secrets go in only: the next save keeps them unless typed again
				for (const f of fields) if (f.secret) formApi.setFieldValue(f.name, "");
				await router.invalidate();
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
	const workspace = installation?.workspace;

	return (
		<ConsolePage title={name} description={m.integration_hint({ name })}>
			<IntegrationSetup
				kind={kind}
				setup={setup}
				enabled={enabled}
				accounts={accounts}
			>
				{workspace && (
					<Alert>
						<CheckCircle2Icon />
						<AlertDescription>
							{m.linear_connected({ workspace })}
						</AlertDescription>
					</Alert>
				)}
				{search.error && (
					<Alert variant="destructive">
						<TriangleAlertIcon />
						<AlertDescription>
							{(setupErrors[search.error] ?? m.integration_setup_failed)()}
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
						<div className="grid gap-5 md:grid-cols-2">
							{fields.map((f) => {
								const key = `integration_field_${kind}_${f.name}`;
								const hint = f.hint && translated(`${key}_hint`, f.hint);
								return (
									<form.Field key={f.name} name={f.name}>
										{(field) => {
											const isInvalid =
												field.state.meta.isTouched && !field.state.meta.isValid;
											const placeholder =
												f.secret && f.readable
													? m.mcp_oauth_client_secret_set()
													: f.optional
														? m.integration_optional()
														: undefined;
											const shared = {
												id: `${kind}-${f.name}`,
												name: field.name,
												autoComplete: "off",
												"aria-invalid": isInvalid || undefined,
												value: field.state.value,
												onBlur: field.handleBlur,
												onChange: (
													e: ChangeEvent<
														HTMLInputElement | HTMLTextAreaElement
													>,
												) => field.handleChange(e.currentTarget.value),
												placeholder,
											};
											return (
												<Field data-invalid={isInvalid || undefined}>
													<FieldLabel htmlFor={`${kind}-${f.name}`}>
														{translated(key, f.label)}
													</FieldLabel>
													{f.multiline ? (
														<Textarea
															{...shared}
															rows={5}
															spellCheck={false}
															className="font-mono text-xs"
														/>
													) : (
														<Input
															{...shared}
															type={f.secret ? "password" : "text"}
															className={f.secret ? undefined : "font-mono"}
														/>
													)}
													{hint && <FieldDescription>{hint}</FieldDescription>}
													<FieldError errors={field.state.meta.errors} />
												</Field>
											);
										}}
									</form.Field>
								);
							})}
						</div>
						<Button
							type="submit"
							className="self-start"
							variant={workspace ? "outline" : "default"}
							disabled={isSubmitting}
						>
							{isSubmitting && <Spinner data-icon="inline-start" />}
							{m.integration_save()}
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
