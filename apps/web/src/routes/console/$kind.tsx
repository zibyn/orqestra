import { createFileRoute, notFound, useRouter } from "@tanstack/react-router";
import { CheckCircle2Icon, Loader2Icon } from "lucide-react";
import { useState } from "react";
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
import { api } from "#/lib/api";
import { errorText, saved, saveErrorTexts } from "#/lib/save-errors";
import { m } from "#/paraglide/messages";

// An Integration whose app installs by the credentials it gave the Admin (Feishu, WeCom, GitHub, email); Linear has its own page
export const Route = createFileRoute("/console/$kind")({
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

/**
 * Orqestra's app in an Integration: how to set it up there, what the Admin enters, secrets write-only, the workspace they connect to,
 * and whether it is enabled.
 */
function Integration() {
	const { kind } = Route.useParams();
	const { name, fields, installation, enabled, accounts, setup } =
		Route.useLoaderData();
	const router = useRouter();
	const [values, setValues] = useState<Record<string, string>>(() =>
		Object.fromEntries(fields.map((f) => [f.name, f.value])),
	);
	const [busy, setBusy] = useState(false);
	const [errors, setErrors] = useState<Record<string, string>>({});
	const workspace = installation?.workspace;

	async function save() {
		setBusy(true);
		try {
			const result = await saved(api().api({ kind }).credentials.put(values));
			setErrors(saveErrorTexts(result.errors));
			if (!Object.keys(result.errors).length) {
				// secrets go in only: the next save keeps them unless typed again
				setValues((v) =>
					Object.fromEntries(
						fields.map((f) => [f.name, f.secret ? "" : (v[f.name] ?? "")]),
					),
				);
				await router.invalidate();
			}
		} catch (e) {
			setErrors({ "": errorText(e) });
		} finally {
			setBusy(false);
		}
	}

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
				<form
					onSubmit={(e) => {
						e.preventDefault();
						void save();
					}}
				>
					<FieldGroup className="gap-5">
						<div className="grid gap-5 md:grid-cols-2">
							{fields.map((f) => {
								const key = `integration_field_${kind}_${f.name}`;
								const hint = f.hint && translated(`${key}_hint`, f.hint);
								return (
									<Field
										key={f.name}
										data-invalid={!!errors[f.name] || undefined}
									>
										<FieldLabel htmlFor={`${kind}-${f.name}`}>
											{translated(key, f.label)}
										</FieldLabel>
										<Input
											id={`${kind}-${f.name}`}
											type={f.secret ? "password" : "text"}
											autoComplete="off"
											className={f.secret ? undefined : "font-mono"}
											required={!f.optional && !(f.secret && f.readable)}
											aria-invalid={!!errors[f.name] || undefined}
											value={values[f.name] ?? ""}
											onChange={(e) =>
												setValues((v) => ({ ...v, [f.name]: e.target.value }))
											}
											placeholder={
												f.secret && f.readable
													? m.mcp_oauth_client_secret_set()
													: f.optional
														? m.integration_optional()
														: undefined
											}
										/>
										{hint && <FieldDescription>{hint}</FieldDescription>}
										<FieldError>{errors[f.name]}</FieldError>
									</Field>
								);
							})}
						</div>
						<Button
							type="submit"
							className="self-start"
							variant={workspace ? "outline" : "default"}
							disabled={busy}
						>
							{busy && (
								<Loader2Icon
									data-icon="inline-start"
									className="animate-spin"
								/>
							)}
							{m.integration_save()}
						</Button>
						<FieldError>{errors[""]}</FieldError>
					</FieldGroup>
				</form>
			</IntegrationSetup>
		</ConsolePage>
	);
}
