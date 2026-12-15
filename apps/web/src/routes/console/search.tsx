import {
	type SearchProviderId,
	searchProviders,
} from "@orqestra/integrations/shared";
import { searchToolNames } from "@orqestra/tools/shared";
import { useForm, useSelector } from "@tanstack/react-form";
import { createFileRoute, useRouter } from "@tanstack/react-router";
import { PlusIcon, SearchIcon, TriangleAlertIcon } from "lucide-react";
import { useState } from "react";
import { z } from "zod";
import {
	ConsolePage,
	DeleteButton,
	FormSheet,
	Item,
	ItemList,
	SheetForm,
	useSheet,
} from "#/components/ConsolePage";
import { Picker } from "#/components/Picker";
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
import { api, ok } from "#/lib/api";
import { formErrorMessage, formErrors } from "#/lib/form-errors";
import { errorText, saved } from "#/lib/save-errors";
import { m } from "#/paraglide/messages";

const getSearchProviders = () => ok(api().api["search-providers"].get());

export const Route = createFileRoute("/console/search")({
	loader: getSearchProviders,
	component: SearchProviders,
});

type SearchConfigured = Awaited<
	ReturnType<typeof getSearchProviders>
>["configured"][number];

const searchProviderName = (id: string) =>
	searchProviders.find((p) => p.id === id)?.name ?? id;

const NONE = "none";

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

/** Search Providers with their write-only keys, and which one serves each Tool. */
function SearchProviders() {
	const data = Route.useLoaderData();
	const router = useRouter();
	const [busy, setBusy] = useState<string>();
	const [error, setError] = useState("");
	const [confirming, setConfirming] = useState<SearchConfigured>();
	// a configured Search Provider to edit, or undefined to add one
	const sheet = useSheet<SearchConfigured | undefined>();
	const unconfigured = searchProviders.filter(
		(p) => !data.configured.some((c) => c.id === p.id),
	);

	async function act(key: string, action: () => Promise<unknown>) {
		setBusy(key);
		try {
			await action();
			setError("");
			await router.invalidate();
		} catch (e) {
			setError(errorText(e));
		} finally {
			setBusy(undefined);
		}
	}

	return (
		<ConsolePage
			title={m.search_providers()}
			description={m.search_providers_hint()}
			action={
				unconfigured.length > 0 && (
					<Button onClick={() => sheet.show(undefined)}>
						<PlusIcon data-icon="inline-start" />
						{m.add_search_provider()}
					</Button>
				)
			}
		>
			<Card>
				<CardHeader>
					<CardTitle>{m.tools()}</CardTitle>
					<CardDescription className="sr-only">
						{m.search_providers_hint()}
					</CardDescription>
				</CardHeader>
				<CardContent>
					<div className="grid gap-5 md:grid-cols-2">
						{searchToolNames.map((tool) => (
							<Picker
								key={tool}
								label={m.tool_served_by({ tool })}
								error={
									data.available.includes(tool)
										? undefined
										: m.tool_unavailable({ tool })
								}
								value={data.servedBy[tool] ?? NONE}
								onChange={(v) =>
									act(`tool-${tool}`, () =>
										ok(
											api().api["search-providers"].tools.put({
												tool,
												provider: v === NONE ? null : (v as SearchProviderId),
											}),
										),
									)
								}
								items={[
									{ value: NONE, label: m.none() },
									...data.configured.map((c) => ({
										value: c.id,
										label: searchProviderName(c.id),
									})),
								]}
							/>
						))}
					</div>
				</CardContent>
			</Card>
			<ItemList
				empty={{
					icon: SearchIcon,
					title: m.no_search_providers_title(),
					hint: m.no_search_providers(),
				}}
			>
				{data.configured.map((p) => (
					<Item
						key={p.id}
						title={
							<>
								{searchProviderName(p.id)}
								<Badge variant="outline" className="font-mono">
									{p.id}
								</Badge>
							</>
						}
						description={<span className="font-mono text-xs">{p.baseUrl}</span>}
						actions={
							<>
								<Button
									size="sm"
									variant="outline"
									onClick={() => sheet.show(p)}
								>
									{m.edit()}
								</Button>
								<DeleteButton
									busy={busy === `delete-${p.id}`}
									disabled={!!busy}
									onClick={() => setConfirming(p)}
								/>
							</>
						}
					>
						{!p.keyReadable && (
							<Alert variant="destructive">
								<TriangleAlertIcon />
								<AlertDescription>
									{m.provider_key_unreadable()}
								</AlertDescription>
							</Alert>
						)}
					</Item>
				))}
			</ItemList>
			{error && (
				<Alert variant="destructive">
					<AlertDescription>{error}</AlertDescription>
				</Alert>
			)}
			<FormSheet
				open={sheet.open}
				onClose={sheet.close}
				title={
					sheet.item
						? searchProviderName(sheet.item.id)
						: m.add_search_provider()
				}
				description={
					<span className="sr-only">{m.search_providers_hint()}</span>
				}
			>
				<SearchProviderForm
					existing={sheet.item}
					choices={unconfigured}
					onSaved={sheet.close}
				/>
			</FormSheet>
			<AlertDialog
				open={!!confirming}
				onOpenChange={(open) => {
					if (!open) setConfirming(undefined);
				}}
			>
				{confirming && (
					<AlertDialogContent>
						<AlertDialogHeader>
							<AlertDialogTitle>{m.delete()}</AlertDialogTitle>
							<AlertDialogDescription>
								{m.delete_search_provider_confirm()}
							</AlertDialogDescription>
						</AlertDialogHeader>
						<AlertDialogFooter>
							<AlertDialogCancel>{m.cancel()}</AlertDialogCancel>
							<AlertDialogAction
								variant="destructive"
								onClick={() => {
									const provider = confirming;
									setConfirming(undefined);
									void act(`delete-${provider.id}`, () =>
										ok(
											api()
												.api["search-providers"]({ id: provider.id })
												.delete(),
										),
									);
								}}
							>
								{m.delete()}
							</AlertDialogAction>
						</AlertDialogFooter>
					</AlertDialogContent>
				)}
			</AlertDialog>
		</ConsolePage>
	);
}

/** Adds a Search Provider picked from `choices`, or edits `existing`; the API key is write-only. */
function SearchProviderForm({
	existing,
	choices,
	onSaved,
}: {
	existing?: SearchConfigured;
	choices: (typeof searchProviders)[number][];
	onSaved: () => void;
}) {
	const router = useRouter();
	const form = useForm({
		defaultValues: {
			id: (existing?.id ?? choices[0]?.id ?? "") as string,
			apiKey: "",
			baseUrl:
				existing?.baseUrl ??
				searchProviders.find((p) => p.id === (existing?.id ?? choices[0]?.id))
					?.baseUrl ??
				"",
			requestsPerMinute: existing?.requestsPerMinute?.toString() ?? "",
			burst: existing?.burst?.toString() ?? "",
		},
		validators: {
			onSubmit: z.object({
				id: z.string().superRefine((value, ctx) => {
					if (!value.trim())
						ctx.addIssue({ code: "custom", message: m.save_required() });
				}),
				apiKey: z.string().superRefine((value, ctx) => {
					if (!existing?.keyReadable && !value.trim())
						ctx.addIssue({
							code: "custom",
							message: m.api_key_required(),
						});
				}),
				baseUrl: z.string().superRefine((value, ctx) => {
					if (!value.trim())
						ctx.addIssue({ code: "custom", message: m.save_required() });
					else if (!httpUrl(value))
						ctx.addIssue({ code: "custom", message: m.task_error_invalid() });
				}),
				requestsPerMinute: z.string().superRefine((value, ctx) => {
					if (!positiveInteger(value))
						ctx.addIssue({ code: "custom", message: m.task_error_invalid() });
				}),
				burst: z.string().superRefine((value, ctx) => {
					if (!positiveInteger(value))
						ctx.addIssue({ code: "custom", message: m.task_error_invalid() });
				}),
			}),
		},
		onSubmit: async ({ value, formApi }) => {
			try {
				const result = await saved(
					api().api["search-providers"].post({
						id: value.id as SearchProviderId,
						apiKey: value.apiKey,
						baseUrl: value.baseUrl,
						requestsPerMinute:
							value.requestsPerMinute === ""
								? null
								: Number(value.requestsPerMinute),
						burst: value.burst === "" ? null : Number(value.burst),
					}),
				);
				if (Object.keys(result.errors).length) {
					formApi.setErrorMap({ onSubmit: formErrors(result.errors) });
					return;
				}
			} catch (e) {
				formApi.setErrorMap({
					onSubmit: { form: { message: errorText(e) }, fields: {} },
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
	const id = useSelector(form.store, (state) => state.values.id);
	if (!id) return null;

	return (
		<SheetForm
			onSubmit={() => {
				if (!isSubmitting) void form.handleSubmit();
			}}
			busy={isSubmitting}
			submitLabel={existing ? m.save() : m.add_search_provider()}
		>
			<FieldGroup className="gap-5">
				{!existing && (
					<form.Field name="id">
						{(field) => {
							const error = field.state.meta.errors
								.map((e) => formErrorMessage(e))
								.filter(Boolean)
								.join(" ");
							return (
								<Picker
									label={m.search_provider()}
									value={field.state.value}
									onChange={(v) => {
										field.handleChange(v);
										form.setFieldValue(
											"baseUrl",
											searchProviders.find((p) => p.id === v)?.baseUrl ?? "",
										);
									}}
									items={choices.map((p) => ({ value: p.id, label: p.name }))}
									error={error || undefined}
								/>
							);
						}}
					</form.Field>
				)}
				<form.Field name="apiKey">
					{(field) => {
						const isInvalid =
							field.state.meta.isTouched && !field.state.meta.isValid;
						return (
							<Field data-invalid={isInvalid || undefined}>
								<FieldLabel htmlFor={`search-${id}-key`}>
									{m.api_key()}
								</FieldLabel>
								<Input
									id={`search-${id}-key`}
									name={field.name}
									type="password"
									autoComplete="off"
									aria-invalid={isInvalid || undefined}
									value={field.state.value}
									onBlur={field.handleBlur}
									onChange={(e) => field.handleChange(e.currentTarget.value)}
									placeholder={existing?.keyReadable ? m.api_key_set() : ""}
								/>
								<FieldError errors={field.state.meta.errors} />
							</Field>
						);
					}}
				</form.Field>
				<form.Field name="baseUrl">
					{(field) => {
						const isInvalid =
							field.state.meta.isTouched && !field.state.meta.isValid;
						return (
							<Field data-invalid={isInvalid || undefined}>
								<FieldLabel htmlFor={`search-${id}-url`}>
									{m.base_url()}
								</FieldLabel>
								<Input
									id={`search-${id}-url`}
									name={field.name}
									type="text"
									inputMode="url"
									aria-invalid={isInvalid || undefined}
									value={field.state.value}
									onBlur={field.handleBlur}
									onChange={(e) => field.handleChange(e.currentTarget.value)}
								/>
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
								<FieldLabel htmlFor={`search-${id}-rpm`}>
									{m.requests_per_minute()}
								</FieldLabel>
								<Input
									id={`search-${id}-rpm`}
									name={field.name}
									type="number"
									aria-invalid={isInvalid || undefined}
									value={field.state.value}
									onBlur={field.handleBlur}
									onChange={(e) => field.handleChange(e.currentTarget.value)}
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
								<FieldLabel htmlFor={`search-${id}-burst`}>
									{m.burst()}
								</FieldLabel>
								<Input
									id={`search-${id}-burst`}
									name={field.name}
									type="number"
									aria-invalid={isInvalid || undefined}
									value={field.state.value}
									onBlur={field.handleBlur}
									onChange={(e) => field.handleChange(e.currentTarget.value)}
								/>
								<FieldDescription>{m.burst_hint()}</FieldDescription>
								<FieldError errors={field.state.meta.errors} />
							</Field>
						);
					}}
				</form.Field>
				{formError && (
					<Alert variant="destructive">
						<AlertDescription>{formError}</AlertDescription>
					</Alert>
				)}
			</FieldGroup>
		</SheetForm>
	);
}
