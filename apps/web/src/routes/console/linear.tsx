import { createFileRoute, useRouter } from "@tanstack/react-router";
import { CheckCircle2Icon, Loader2Icon, TriangleAlertIcon } from "lucide-react";
import { useState } from "react";
import { ConsolePage } from "#/components/ConsolePage";
import { CopyField } from "#/components/CopyField";
import { Alert, AlertDescription } from "#/components/ui/alert";
import { Button } from "#/components/ui/button";
import { Card, CardContent } from "#/components/ui/card";
import {
	Field,
	FieldContent,
	FieldDescription,
	FieldError,
	FieldGroup,
	FieldLabel,
} from "#/components/ui/field";
import { Input } from "#/components/ui/input";
import { Switch } from "#/components/ui/switch";
import { api, ok } from "#/lib/api";
import { errorText, saved, saveErrorTexts } from "#/lib/save-errors";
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

/**
 * Orqestra's Linear app: whether it is enabled and how many Users linked an account, its credentials, write-only secrets, and the
 * workspace it is installed in.
 */
function Linear() {
	const { installation, enabled, accounts, callbackUrl, webhookUrl } =
		Route.useLoaderData();
	const search = Route.useSearch();
	const router = useRouter();
	const [clientId, setClientId] = useState(installation?.clientId ?? "");
	const [clientSecret, setClientSecret] = useState("");
	const [webhookSecret, setWebhookSecret] = useState("");
	const [busy, setBusy] = useState(false);
	const [errors, setErrors] = useState<Record<string, string>>({});
	const workspace = installation?.workspace;

	async function install() {
		setBusy(true);
		try {
			const result = await saved(
				api()
					.api({ kind: "linear" })
					.post({ clientId, clientSecret, webhookSecret }),
			);
			setErrors(saveErrorTexts(result.errors));
			// on to Linear's authorization page, which sends the Admin back here
			if (result.url) return location.assign(result.url);
		} catch (e) {
			setErrors({ "": errorText(e) });
		}
		setBusy(false);
	}

	async function enable(on: boolean) {
		setBusy(true);
		try {
			await ok(api().api({ kind: "linear" }).enabled.put({ enabled: on }));
			setErrors({});
			await router.invalidate();
		} catch (e) {
			setErrors({ "": errorText(e) });
		} finally {
			setBusy(false);
		}
	}

	return (
		<ConsolePage title={m.linear()} description={m.linear_hint()}>
			<Card>
				<CardContent className="flex flex-col gap-5">
					<Field orientation="horizontal">
						<FieldContent>
							<FieldLabel htmlFor="linear-enabled">
								{m.integration_enabled()}
							</FieldLabel>
							<FieldDescription>
								{m.integration_linked_users({ count: accounts })} ·{" "}
								{m.integration_enabled_hint()}
							</FieldDescription>
						</FieldContent>
						<Switch
							id="linear-enabled"
							checked={enabled}
							disabled={busy}
							onCheckedChange={(on) => void enable(on)}
						/>
					</Field>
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
						onSubmit={(e) => {
							e.preventDefault();
							void install();
						}}
					>
						<FieldGroup className="gap-5">
							<CopyField
								id="linear-callback"
								label={m.mcp_oauth_callback()}
								value={callbackUrl}
							/>
							<CopyField
								id="linear-webhook"
								label={m.linear_webhook_url()}
								value={webhookUrl}
								hint={m.linear_webhook_url_hint()}
							/>
							<Field>
								<FieldLabel htmlFor="linear-client-id">
									{m.mcp_oauth_client_id()}
								</FieldLabel>
								<Input
									id="linear-client-id"
									required
									className="font-mono"
									value={clientId}
									onChange={(e) => setClientId(e.target.value)}
								/>
							</Field>
							<div className="grid gap-5 md:grid-cols-2">
								<Field data-invalid={!!errors.clientSecret || undefined}>
									<FieldLabel htmlFor="linear-client-secret">
										{m.mcp_oauth_client_secret()}
									</FieldLabel>
									<Input
										id="linear-client-secret"
										type="password"
										autoComplete="off"
										required={!installation?.clientSecretReadable}
										aria-invalid={!!errors.clientSecret || undefined}
										value={clientSecret}
										onChange={(e) => setClientSecret(e.target.value)}
										placeholder={
											installation?.clientSecretReadable
												? m.mcp_oauth_client_secret_set()
												: undefined
										}
									/>
									<FieldError>{errors.clientSecret}</FieldError>
								</Field>
								<Field data-invalid={!!errors.webhookSecret || undefined}>
									<FieldLabel htmlFor="linear-webhook-secret">
										{m.linear_webhook_secret()}
									</FieldLabel>
									<Input
										id="linear-webhook-secret"
										type="password"
										autoComplete="off"
										required={!installation?.webhookSecretReadable}
										aria-invalid={!!errors.webhookSecret || undefined}
										value={webhookSecret}
										onChange={(e) => setWebhookSecret(e.target.value)}
										placeholder={
											installation?.webhookSecretReadable
												? m.mcp_oauth_client_secret_set()
												: undefined
										}
									/>
									<FieldDescription>
										{m.linear_webhook_secret_hint()}
									</FieldDescription>
									<FieldError>{errors.webhookSecret}</FieldError>
								</Field>
							</div>
							<Button
								type="submit"
								className="self-start"
								variant={
									workspace && !installation?.needsReinstall
										? "outline"
										: "default"
								}
								disabled={busy}
							>
								{busy && (
									<Loader2Icon
										data-icon="inline-start"
										className="animate-spin"
									/>
								)}
								{workspace ? m.linear_reinstall() : m.linear_install()}
							</Button>
							<FieldError>{errors[""]}</FieldError>
						</FieldGroup>
					</form>
				</CardContent>
			</Card>
		</ConsolePage>
	);
}
