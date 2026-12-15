import { useForm, useSelector } from "@tanstack/react-form";
import { createFileRoute, useRouter } from "@tanstack/react-router";
import { BoxesIcon, PlusIcon, TriangleAlertIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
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
	Field,
	FieldDescription,
	FieldError,
	FieldGroup,
	FieldLabel,
	FieldLegend,
	FieldSet,
} from "#/components/ui/field";
import { Input } from "#/components/ui/input";
import { Spinner } from "#/components/ui/spinner";
import { Switch } from "#/components/ui/switch";
import { api, ok } from "#/lib/api";
import { formErrorMessage, formErrors } from "#/lib/form-errors";
import { errorText, saved } from "#/lib/save-errors";
import { m } from "#/paraglide/messages";

const getProviders = () => ok(api().api.providers.get());

export const Route = createFileRoute("/console/providers")({
	loader: getProviders,
	component: Providers,
});

type Data = Awaited<ReturnType<typeof getProviders>>;
type CatalogProvider = Data["catalog"][number];
type Configured = Data["configured"][number];

function Providers() {
	const { catalog, configured } = Route.useLoaderData();
	const router = useRouter();
	// a Provider id to edit, or undefined to add one
	const sheet = useSheet<string | undefined>();
	const [busy, setBusy] = useState<string>();
	const [error, setError] = useState("");
	const [confirming, setConfirming] = useState<string>();
	const unconfigured = catalog.filter(
		(c) => !configured.some((p) => p.id === c.id),
	);
	const editing = configured.find((p) => p.id === sheet.item);
	const editingCatalog = catalog.find((c) => c.id === sheet.item);

	async function remove(id: string) {
		setBusy(id);
		try {
			await ok(api().api.providers({ id }).delete());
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
			title={m.providers()}
			description={m.providers_hint()}
			action={
				unconfigured.length > 0 && (
					<Button onClick={() => sheet.show(undefined)}>
						<PlusIcon data-icon="inline-start" />
						{m.add_provider()}
					</Button>
				)
			}
		>
			<ItemList
				empty={{
					icon: BoxesIcon,
					title: m.no_providers_title(),
					hint: m.no_providers(),
				}}
			>
				{configured.map((p) => {
					const known = catalog.find((c) => c.id === p.id);
					return (
						<Item
							key={p.id}
							title={
								<>
									{known?.name ?? p.id}
									<Badge variant="outline" className="font-mono">
										{p.id}
									</Badge>
								</>
							}
							description={`${m.models()}: ${p.enabledModels.length}`}
							actions={
								<>
									{known && (
										<Button
											size="sm"
											variant="outline"
											onClick={() => sheet.show(p.id)}
										>
											{m.edit()}
										</Button>
									)}
									<DeleteButton
										busy={busy === p.id}
										disabled={!!busy}
										onClick={() => setConfirming(p.id)}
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
							{!known && (
								<Alert variant="destructive">
									<TriangleAlertIcon />
									<AlertDescription>
										{m.provider_not_in_catalog()}
									</AlertDescription>
								</Alert>
							)}
						</Item>
					);
				})}
			</ItemList>
			{error && (
				<Alert variant="destructive">
					<AlertDescription>{error}</AlertDescription>
				</Alert>
			)}
			<FormSheet
				open={sheet.open}
				onClose={sheet.close}
				title={editingCatalog?.name ?? m.add_provider()}
				description={<span className="sr-only">{m.providers_hint()}</span>}
			>
				{editing && editingCatalog ? (
					<ProviderForm
						key={editing.id}
						choices={[editingCatalog]}
						existing={editing}
						onSaved={sheet.close}
					>
						<ModelToggles provider={editing} catalog={editingCatalog} />
					</ProviderForm>
				) : (
					unconfigured.length > 0 && (
						// once added, the sheet goes on to its Models
						<ProviderForm choices={unconfigured} onSaved={sheet.show} />
					)
				)}
			</FormSheet>
			<AlertDialog
				open={confirming !== undefined}
				onOpenChange={(open) => {
					if (!open) setConfirming(undefined);
				}}
			>
				{confirming !== undefined && (
					<AlertDialogContent>
						<AlertDialogHeader>
							<AlertDialogTitle>{m.delete()}</AlertDialogTitle>
							<AlertDialogDescription>
								{m.delete_provider_confirm()}
							</AlertDialogDescription>
						</AlertDialogHeader>
						<AlertDialogFooter>
							<AlertDialogCancel>{m.cancel()}</AlertDialogCancel>
							<AlertDialogAction
								variant="destructive"
								onClick={() => {
									const id = confirming;
									setConfirming(undefined);
									void remove(id);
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

/** The Catalog's Models of `provider`, each switched on or off as soon as it is toggled. */
function ModelToggles({
	provider,
	catalog,
}: {
	provider: Configured;
	catalog: CatalogProvider;
}) {
	const router = useRouter();
	const [busy, setBusy] = useState<string>();
	const [error, setError] = useState("");
	const act = async (id: string, request: () => Promise<unknown>) => {
		setBusy(id);
		try {
			await request();
			setError("");
			await router.invalidate();
		} catch (e) {
			setError(errorText(e));
		} finally {
			setBusy(undefined);
		}
	};

	return (
		<FieldSet>
			<FieldLegend variant="label">{m.models()}</FieldLegend>
			<div className="flex flex-col gap-3 rounded-lg border p-3">
				{catalog.models.map((model) => {
					const id = `${provider.id}/${model.id}`;
					const enabled = provider.enabledModels.find((e) => e.id === model.id);
					return (
						<div key={model.id} className="flex flex-col gap-1">
							<Field orientation="horizontal">
								<Switch
									id={id}
									checked={!!enabled}
									disabled={busy === id}
									onCheckedChange={(enabled) =>
										act(id, () =>
											ok(
												api().api.providers.models.put({
													providerId: provider.id,
													modelId: model.id,
													enabled,
												}),
											),
										)
									}
								/>
								<FieldLabel htmlFor={id} className="font-normal">
									{model.name}
									<span className="font-mono text-xs text-muted-foreground">
										{model.id}
									</span>
								</FieldLabel>
								{enabled?.default && <Badge>{m.default_marker()}</Badge>}
								{enabled && !enabled.default && (
									<Button
										type="button"
										size="sm"
										variant="ghost"
										className="ml-auto"
										disabled={busy === id}
										onClick={() =>
											act(id, () =>
												ok(
													api().api.providers.models.default.put({
														providerId: provider.id,
														modelId: model.id,
													}),
												),
											)
										}
									>
										{m.set_default_model()}
									</Button>
								)}
							</Field>
							{enabled?.cost && (
								<ModelPrice
									providerId={provider.id}
									modelId={model.id}
									cost={enabled.cost}
									custom={enabled.source === "custom"}
								/>
							)}
						</div>
					);
				})}
			</div>
			{error && (
				<Alert variant="destructive">
					<AlertDescription>{error}</AlertDescription>
				</Alert>
			)}
		</FieldSet>
	);
}

type Cost = NonNullable<Configured["enabledModels"][number]["cost"]>;
const costFields = [
	["input", m.price_input],
	["output", m.price_output],
	["cacheRead", m.price_cache_read],
	["cacheWrite", m.price_cache_write],
] as const;

const priceFieldSchema = z.string().superRefine((value, ctx) => {
	if (!value.trim()) {
		ctx.addIssue({ code: "custom", message: m.save_required() });
		return;
	}
	const n = Number(value);
	if (!Number.isFinite(n) || n < 0)
		ctx.addIssue({ code: "custom", message: m.field_error_invalid() });
});

/** An enabled Model's price in force and where it comes from; the Admin sets their own or goes back to the Catalog's. */
function ModelPrice({
	providerId,
	modelId,
	cost,
	custom,
}: {
	providerId: string;
	modelId: string;
	cost: Cost;
	custom: boolean;
}) {
	const [editing, setEditing] = useState(false);
	return (
		<div className="flex flex-col gap-1 pl-11 text-xs">
			<div className="flex flex-wrap items-center gap-2 text-muted-foreground">
				<span>{m.model_price(cost)}</span>
				<Badge variant={custom ? "default" : "outline"}>
					{custom ? m.model_price_custom() : m.model_price_catalog()}
				</Badge>
				{!editing && (
					<Button
						type="button"
						size="sm"
						variant="ghost"
						onClick={() => setEditing(true)}
					>
						{m.set_model_price()}
					</Button>
				)}
			</div>
			{editing && (
				<ModelPriceForm
					providerId={providerId}
					modelId={modelId}
					cost={cost}
					custom={custom}
					onDone={() => setEditing(false)}
				/>
			)}
		</div>
	);
}

/** The price editor: four non-negative numbers saved together; clearing goes back to the Catalog's. */
function ModelPriceForm({
	providerId,
	modelId,
	cost,
	custom,
	onDone,
}: {
	providerId: string;
	modelId: string;
	cost: Cost;
	custom: boolean;
	onDone: () => void;
}) {
	const router = useRouter();
	const [clearing, setClearing] = useState(false);
	const form = useForm({
		defaultValues: {
			input: String(cost.input),
			output: String(cost.output),
			cacheRead: String(cost.cacheRead),
			cacheWrite: String(cost.cacheWrite),
		},
		validators: {
			onSubmit: z.object({
				input: priceFieldSchema,
				output: priceFieldSchema,
				cacheRead: priceFieldSchema,
				cacheWrite: priceFieldSchema,
			}),
		},
		onSubmit: async ({ value }) => {
			await put({
				input: +value.input,
				output: +value.output,
				cacheRead: +value.cacheRead,
				cacheWrite: +value.cacheWrite,
			});
		},
	});
	const isSubmitting = useSelector(form.store, (state) => state.isSubmitting);
	const formError = useSelector(form.store, (state) =>
		formErrorMessage(state.errorMap.onSubmit),
	);
	const busy = isSubmitting || clearing;

	async function put(next: Cost | null) {
		try {
			const result = await saved(
				api().api.providers.models.price.put({
					providerId,
					modelId,
					cost: next,
				}),
			);
			if (Object.keys(result.errors).length) {
				const mapped = formErrors(result.errors);
				const modelError = mapped.fields.modelId;
				if (modelError) {
					delete mapped.fields.modelId;
					form.setErrorMap({
						onSubmit: { ...mapped, form: mapped.form ?? modelError },
					});
				} else {
					form.setErrorMap({ onSubmit: mapped });
				}
				return;
			}
		} catch (e) {
			form.setErrorMap({
				onSubmit: { form: { message: errorText(e) }, fields: {} },
			});
			return;
		}
		await router.invalidate();
		onDone();
	}

	async function clear() {
		setClearing(true);
		try {
			await put(null);
		} finally {
			setClearing(false);
		}
	}

	return (
		<form
			onSubmit={(e) => {
				e.preventDefault();
				if (!busy) void form.handleSubmit();
			}}
		>
			<FieldSet className="w-full gap-2">
				<FieldDescription>{m.model_price_hint()}</FieldDescription>
				<div className="grid grid-cols-2 gap-2">
					{costFields.map(([key, label]) => (
						<form.Field key={key} name={key}>
							{(field) => {
								const isInvalid =
									field.state.meta.isTouched && !field.state.meta.isValid;
								return (
									<Field data-invalid={isInvalid}>
										<FieldLabel htmlFor={`${providerId}/${modelId}/${key}`}>
											{label()}
										</FieldLabel>
										<Input
											id={`${providerId}/${modelId}/${key}`}
											name={field.name}
											type="number"
											step="any"
											value={field.state.value}
											onBlur={field.handleBlur}
											onChange={(e) =>
												field.handleChange(e.currentTarget.value)
											}
											aria-invalid={isInvalid}
										/>
										<FieldError errors={field.state.meta.errors} />
									</Field>
								);
							}}
						</form.Field>
					))}
				</div>
				{formError && (
					<Alert variant="destructive">
						<AlertDescription>{formError}</AlertDescription>
					</Alert>
				)}
				<div className="flex justify-end gap-2">
					{custom && (
						<Button
							type="button"
							size="sm"
							variant="outline"
							disabled={busy}
							onClick={() => void clear()}
						>
							{m.clear_model_price()}
						</Button>
					)}
					<Button
						type="button"
						size="sm"
						variant="outline"
						disabled={busy}
						onClick={onDone}
					>
						{m.cancel()}
					</Button>
					<Button type="submit" size="sm" disabled={busy}>
						{m.save()}
					</Button>
				</div>
			</FieldSet>
		</form>
	);
}

const providerUrl = z.url({ protocol: /^https?$/ });

function providerSchema(existing?: Configured) {
	return z.object({
		id: z.string().superRefine((value, ctx) => {
			if (!value.trim())
				ctx.addIssue({ code: "custom", message: m.save_required() });
		}),
		apiKey: z.string().superRefine((value, ctx) => {
			if (!existing?.keyReadable && !value.trim())
				ctx.addIssue({ code: "custom", message: m.api_key_required() });
		}),
		baseUrl: z.string().superRefine((value, ctx) => {
			if (!value.trim()) {
				ctx.addIssue({ code: "custom", message: m.save_required() });
				return;
			}
			if (!providerUrl.safeParse(value).success)
				ctx.addIssue({ code: "custom", message: m.field_error_invalid() });
		}),
		modelId: z.union([z.string(), z.undefined()]),
	});
}

/** Adds a Provider (pick it from `choices`) or edits `existing`; the API key is write-only. `children` go below the fields, outside the form. */
function ProviderForm({
	choices,
	existing,
	onSaved,
	children,
}: {
	choices: CatalogProvider[];
	existing?: Configured;
	onSaved: (id: string) => void;
	children?: ReactNode;
}) {
	const router = useRouter();
	const [result, setResult] = useState<{ ok: boolean; text: string }>();
	const [testing, setTesting] = useState(false);
	const form = useForm({
		defaultValues: {
			id: choices[0].id,
			apiKey: "",
			baseUrl: existing?.baseUrl ?? choices[0].baseUrl,
			modelId: (existing?.enabledModels[0]?.id ?? choices[0].models[0]?.id) as
				| string
				| undefined,
		},
		validators: { onSubmit: providerSchema(existing) },
		onSubmit: async ({ value, formApi }) => {
			try {
				const result = await saved(
					api().api.providers.post({
						id: value.id,
						apiKey: value.apiKey,
						baseUrl: value.baseUrl,
					}),
				);
				if (Object.keys(result.errors).length) {
					const mapped = formErrors(result.errors);
					const idError = existing ? mapped.fields.id : undefined;
					if (idError) {
						delete mapped.fields.id;
						formApi.setErrorMap({
							onSubmit: { ...mapped, form: mapped.form ?? idError },
						});
					} else {
						formApi.setErrorMap({ onSubmit: mapped });
					}
					return;
				}
			} catch (e) {
				formApi.setErrorMap({
					onSubmit: { form: { message: errorText(e) }, fields: {} },
				});
				return;
			}
			await router.invalidate();
			onSaved(value.id);
		},
	});
	const isSubmitting = useSelector(form.store, (state) => state.isSubmitting);
	const formError = useSelector(form.store, (state) =>
		formErrorMessage(state.errorMap.onSubmit),
	);
	const providerId = useSelector(form.store, (state) => state.values.id);
	const modelId = useSelector(form.store, (state) => state.values.modelId);
	const catalog = choices.find((c) => c.id === providerId) ?? choices[0];
	const fieldId = (name: string) => `${providerId}-${name}`;

	async function test() {
		if (testing) return;
		const value = form.state.values;
		if (!value.apiKey && !existing?.keyReadable) {
			setResult({ ok: false, text: m.api_key_required() });
			return;
		}
		if (!value.modelId) return;
		setTesting(true);
		try {
			const { error } = await ok(
				api().api.providers.test.post({
					id: value.id,
					apiKey: value.apiKey,
					baseUrl: value.baseUrl,
					modelId: value.modelId,
				}),
			);
			setResult(
				error
					? { ok: false, text: error }
					: { ok: true, text: m.test_connection_ok() },
			);
		} catch (e) {
			setResult({ ok: false, text: errorText(e) });
		} finally {
			setTesting(false);
		}
	}

	return (
		<SheetForm
			onSubmit={() => {
				if (!isSubmitting) void form.handleSubmit();
			}}
			busy={isSubmitting}
			submitLabel={existing ? m.save() : m.add_provider()}
			after={children}
			extra={
				<Button
					type="button"
					variant="outline"
					disabled={isSubmitting || testing || !modelId}
					onClick={() => void test()}
				>
					{testing && <Spinner data-icon="inline-start" />}
					{m.test_connection()}
				</Button>
			}
		>
			<FieldGroup className="gap-5">
				{!existing && (
					<form.Field name="id">
						{(field) => {
							const isInvalid =
								field.state.meta.isTouched && !field.state.meta.isValid;
							const error = isInvalid
								? field.state.meta.errors
										.map((e) => formErrorMessage(e))
										.filter(Boolean)
										.join(" ")
								: undefined;
							return (
								<Picker
									label={m.provider()}
									value={field.state.value}
									onChange={(id) => {
										field.handleChange(id);
										const next = choices.find((c) => c.id === id);
										form.setFieldValue("baseUrl", next?.baseUrl ?? "");
										form.setFieldValue("modelId", next?.models[0]?.id);
										setResult(undefined);
									}}
									items={choices.map((c) => ({ value: c.id, label: c.name }))}
									error={error}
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
							<Field data-invalid={isInvalid}>
								<FieldLabel htmlFor={fieldId("key")}>{m.api_key()}</FieldLabel>
								<Input
									id={fieldId("key")}
									name={field.name}
									type="password"
									autoComplete="off"
									value={field.state.value}
									onBlur={field.handleBlur}
									onChange={(e) => field.handleChange(e.currentTarget.value)}
									placeholder={existing?.keyReadable ? m.api_key_set() : ""}
									aria-invalid={isInvalid}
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
							<Field data-invalid={isInvalid}>
								<FieldLabel htmlFor={fieldId("url")}>{m.base_url()}</FieldLabel>
								<Input
									id={fieldId("url")}
									name={field.name}
									type="text"
									inputMode="url"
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
				{modelId && (
					<form.Field name="modelId">
						{(field) => {
							const isInvalid =
								field.state.meta.isTouched && !field.state.meta.isValid;
							const error = isInvalid
								? field.state.meta.errors
										.map((e) => formErrorMessage(e))
										.filter(Boolean)
										.join(" ")
								: undefined;
							return (
								<Picker
									label={m.test_model()}
									value={field.state.value ?? ""}
									onChange={(v) => field.handleChange(v)}
									items={catalog.models.map((x) => ({
										value: x.id,
										label: x.name,
									}))}
									error={error}
								/>
							);
						}}
					</form.Field>
				)}
				{result &&
					(result.ok ? (
						<Alert>
							<AlertDescription>{result.text}</AlertDescription>
						</Alert>
					) : (
						<Alert variant="destructive">
							<AlertDescription>{result.text}</AlertDescription>
						</Alert>
					))}
				{formError && (
					<Alert variant="destructive">
						<AlertDescription>{formError}</AlertDescription>
					</Alert>
				)}
			</FieldGroup>
		</SheetForm>
	);
}
