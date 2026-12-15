import { slugify } from "@orqestra/agents/shared";
import { useForm, useSelector } from "@tanstack/react-form";
import { createFileRoute, useRouter } from "@tanstack/react-router";
import {
	CheckCircle2Icon,
	ChevronDownIcon,
	CopyIcon,
	PlugIcon,
	PlusIcon,
	TriangleAlertIcon,
	UsersIcon,
	XIcon,
} from "lucide-react";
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
import { Alert, AlertDescription, AlertTitle } from "#/components/ui/alert";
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
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "#/components/ui/collapsible";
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
import { Switch } from "#/components/ui/switch";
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
import { cn } from "#/lib/utils";
import { m } from "#/paraglide/messages";
import { getLocale } from "#/paraglide/runtime";

const getMcpServers = () => ok(api().api["mcp-servers"].get());
const saveMcpServer = (
	server: Parameters<ReturnType<typeof api>["api"]["mcp-servers"]["post"]>[0],
) => saved(api().api["mcp-servers"].post(server));

export const Route = createFileRoute("/console/mcp")({
	loader: async () => {
		const [servers, callback] = await Promise.all([
			getMcpServers(),
			ok(api().api["mcp-servers"]["callback-url"].get()),
		]);
		return { servers, callbackUrl: callback.url };
	},
	component: McpServers,
});

type McpServer = Awaited<ReturnType<typeof getMcpServers>>[number];
type McpTestResult = NonNullable<
	Awaited<ReturnType<typeof saveMcpServer>>["test"]
>;

/** MCP Servers with their write-only header values. */
function McpServers() {
	const { servers } = Route.useLoaderData();
	const router = useRouter();
	const sheet = useSheet<McpServer | undefined>();
	const [busy, setBusy] = useState<string>();
	const [error, setError] = useState("");
	// the connection test of the server saved last, shown under its row
	const [tested, setTested] = useState<{ id: string; result: McpTestResult }>();
	const [confirming, setConfirming] = useState<string>();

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
			title={m.mcp_servers()}
			description={m.mcp_servers_hint()}
			action={
				<Button onClick={() => sheet.show(undefined)}>
					<PlusIcon data-icon="inline-start" />
					{m.add_mcp_server()}
				</Button>
			}
		>
			<ItemList
				empty={{
					icon: PlugIcon,
					title: m.no_mcp_servers_title(),
					hint: m.no_mcp_servers(),
				}}
			>
				{servers.map((s) => (
					<Item
						key={s.id}
						title={
							<>
								{s.name}
								<Badge variant="outline" className="font-mono">
									{s.id}
								</Badge>
								{s.auth === "oauth" && (
									<Badge variant="secondary">{m.mcp_auth_oauth()}</Badge>
								)}
								{s.integration && (
									<Badge variant="secondary">
										{m.mcp_managed({ integration: s.name })}
									</Badge>
								)}
							</>
						}
						description={<span className="font-mono text-xs">{s.url}</span>}
						actions={
							// an Integration keeps it: its console page sets it up
							!s.integration && (
								<>
									<Switch
										aria-label={m.mcp_server_enabled()}
										checked={s.enabled}
										disabled={!!busy}
										onCheckedChange={(enabled) =>
											act(`enable-${s.id}`, () =>
												ok(
													api().api["mcp-servers"].enabled.put({
														id: s.id,
														enabled,
													}),
												),
											)
										}
									/>
									<Button
										size="sm"
										variant="outline"
										onClick={() => sheet.show(s)}
									>
										{m.edit()}
									</Button>
									<DeleteButton
										busy={busy === `delete-${s.id}`}
										disabled={!!busy}
										onClick={() => setConfirming(s.id)}
									/>
								</>
							)
						}
					>
						{s.integration && (
							<p className="text-xs text-muted-foreground">
								{m.mcp_managed_hint({ integration: s.name })}
							</p>
						)}
						{s.headers.some((h) => !h.readable) && (
							<Alert variant="destructive">
								<TriangleAlertIcon />
								<AlertDescription>{m.mcp_header_unreadable()}</AlertDescription>
							</Alert>
						)}
						{s.oauthClientSecret?.readable === false && (
							<Alert variant="destructive">
								<TriangleAlertIcon />
								<AlertDescription>
									{m.mcp_oauth_client_secret_unreadable()}
								</AlertDescription>
							</Alert>
						)}
						{tested?.id === s.id && <McpTestOutcome result={tested.result} />}
						{!!s.connections?.length && (
							<ConnectedUsers connections={s.connections} />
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
				title={sheet.item?.name ?? m.add_mcp_server()}
				description={<span className="sr-only">{m.mcp_servers_hint()}</span>}
			>
				<McpServerForm
					existing={sheet.item}
					onSaved={(id, result) => {
						setTested(result && { id, result });
						sheet.close();
					}}
				/>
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
								{m.delete_mcp_server_confirm()}
							</AlertDialogDescription>
						</AlertDialogHeader>
						<AlertDialogFooter>
							<AlertDialogCancel>{m.cancel()}</AlertDialogCancel>
							<AlertDialogAction
								variant="destructive"
								onClick={() => {
									const id = confirming;
									setConfirming(undefined);
									void act(`delete-${id}`, () =>
										ok(api().api["mcp-servers"]({ id }).delete()),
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

type HeaderDraft = { name: string; value: string };
type GitDraft = { host: string; username: string; tokenEnv: string };

const hostPattern = /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:[0-9]{1,5})?$/;
const usernamePattern = /^[A-Za-z0-9._-]+$/;
// as the api checks it: none orrery or git's config uses
const tokenEnvPattern =
	/^(?!(LD_|ORRERY_|GIT_CONFIG_)|(PATH|HOME)$)[A-Z_][A-Z0-9_]*$/;
const mcpIdPattern = /^[a-z0-9][a-z0-9-]*$/;

function mcpSchema(existing?: McpServer) {
	const positiveInt = (value: string, ctx: z.RefinementCtx) => {
		if (value === "") return;
		const n = Number(value);
		if (!Number.isInteger(n) || n < 1)
			ctx.addIssue({ code: "custom", message: m.field_error_invalid() });
	};
	return z.object({
		name: z.string().superRefine((value, ctx) => {
			if (!value.trim())
				ctx.addIssue({ code: "custom", message: m.save_required() });
		}),
		id: z.string().superRefine((value, ctx) => {
			if (!value) ctx.addIssue({ code: "custom", message: m.save_required() });
			else if (!mcpIdPattern.test(value))
				ctx.addIssue({ code: "custom", message: m.save_id_invalid() });
		}),
		url: z.string().superRefine((value, ctx) => {
			if (!value.trim()) {
				ctx.addIssue({ code: "custom", message: m.save_required() });
				return;
			}
			if (
				!/^https?:\/\//.test(value) ||
				!z.url({ protocol: /^https?$/ }).safeParse(value).success
			)
				ctx.addIssue({ code: "custom", message: m.field_error_invalid() });
		}),
		requestsPerMinute: z.string().superRefine(positiveInt),
		burst: z.string().superRefine(positiveInt),
		headers: z
			.array(z.object({ name: z.string(), value: z.string() }))
			.superRefine((headers, ctx) => {
				headers.forEach((header, index) => {
					if (!header.name.trim())
						ctx.addIssue({
							code: "custom",
							message: m.save_required(),
							path: [index, "name"],
						});
					const stored = existing?.headers.find((h) => h.name === header.name);
					if (!header.value && !stored?.readable)
						ctx.addIssue({
							code: "custom",
							message: m.save_required(),
							path: [index, "value"],
						});
				});
			}),
		clientId: z.string(),
		clientSecret: z.string(),
		git: z
			.object({
				host: z.string(),
				username: z.string(),
				tokenEnv: z.string(),
			})
			.superRefine((git, ctx) => {
				if (!(git.host || git.username || git.tokenEnv)) return;
				if (!git.host)
					ctx.addIssue({
						code: "custom",
						message: m.save_required(),
						path: ["host"],
					});
				else if (!hostPattern.test(git.host))
					ctx.addIssue({
						code: "custom",
						message: m.field_error_invalid(),
						path: ["host"],
					});
				if (!git.username)
					ctx.addIssue({
						code: "custom",
						message: m.save_required(),
						path: ["username"],
					});
				else if (!usernamePattern.test(git.username))
					ctx.addIssue({
						code: "custom",
						message: m.field_error_invalid(),
						path: ["username"],
					});
				if (!git.tokenEnv)
					ctx.addIssue({
						code: "custom",
						message: m.save_required(),
						path: ["tokenEnv"],
					});
				else if (!tokenEnvPattern.test(git.tokenEnv))
					ctx.addIssue({
						code: "custom",
						message: m.field_error_invalid(),
						path: ["tokenEnv"],
					});
			}),
	});
}

/** Adds an MCP Server or edits `existing`; a blank header value keeps the stored one. */
function McpServerForm({
	existing,
	onSaved,
}: {
	existing?: McpServer;
	onSaved: (id: string, test?: McpTestResult) => void;
}) {
	const { callbackUrl } = Route.useLoaderData();
	const router = useRouter();
	const [idEdited, setIdEdited] = useState(false);
	const [advancedOpen, setAdvancedOpen] = useState(
		!!existing?.oauthClientId || !!existing?.headers.length || !!existing?.git,
	);
	const form = useForm({
		defaultValues: {
			name: existing?.name ?? "",
			id: existing?.id ?? "",
			url: existing?.url ?? "",
			requestsPerMinute: existing?.requestsPerMinute?.toString() ?? "",
			burst: existing?.burst?.toString() ?? "",
			headers: (existing?.headers ?? []).map((h) => ({
				name: h.name,
				value: "",
			})) as HeaderDraft[],
			clientId: existing?.oauthClientId ?? "",
			clientSecret: "",
			git: (existing?.git
				? { ...existing.git }
				: { host: "", username: "", tokenEnv: "" }) as GitDraft,
		},
		validators: { onSubmit: mcpSchema(existing) },
		onSubmit: async ({ value, formApi }) => {
			const gitSet = !!(
				value.git.host ||
				value.git.username ||
				value.git.tokenEnv
			);
			try {
				const result = await saveMcpServer({
					id: value.id,
					create: !existing,
					name: value.name,
					url: value.url,
					enabled: existing?.enabled ?? true,
					oauthClientId: value.clientId,
					oauthClientSecret: value.clientSecret,
					headers: value.headers,
					git: gitSet ? value.git : null,
					requestsPerMinute:
						value.requestsPerMinute === ""
							? null
							: Number(value.requestsPerMinute),
					burst: value.burst === "" ? null : Number(value.burst),
				});
				if (Object.keys(result.errors).length) {
					if (result.errors.id || result.errors.headers || result.errors.git)
						setAdvancedOpen(true);
					formApi.setErrorMap({ onSubmit: formErrors(result.errors) });
					return;
				}
				await router.invalidate();
				onSaved(value.id, result.test);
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
	const name = useSelector(form.store, (state) => state.values.name);
	const id = useSelector(form.store, (state) => state.values.id);
	const fieldId = (field: string) => `mcp-${existing?.id ?? "new"}-${field}`;

	return (
		<SheetForm
			onSubmit={() => {
				if (!isSubmitting) void form.handleSubmit();
			}}
			busy={isSubmitting}
			submitLabel={existing ? m.save() : m.add_mcp_server()}
		>
			<FieldGroup className="gap-5">
				<form.Field name="name">
					{(field) => {
						const isInvalid =
							field.state.meta.isTouched && !field.state.meta.isValid;
						return (
							<Field data-invalid={isInvalid}>
								<FieldLabel htmlFor={fieldId("name")}>
									{m.mcp_server_name()}
								</FieldLabel>
								<Input
									id={fieldId("name")}
									name={field.name}
									value={field.state.value}
									onBlur={field.handleBlur}
									onChange={(e) => {
										field.handleChange(e.currentTarget.value);
										if (!existing && !idEdited)
											form.setFieldValue("id", slugify(e.currentTarget.value));
									}}
									aria-invalid={isInvalid}
								/>
								<FieldError errors={field.state.meta.errors} />
							</Field>
						);
					}}
				</form.Field>
				<form.Field name="url">
					{(field) => {
						const isInvalid =
							field.state.meta.isTouched && !field.state.meta.isValid;
						return (
							<Field data-invalid={isInvalid}>
								<FieldLabel htmlFor={fieldId("url")}>
									{m.mcp_server_url()}
								</FieldLabel>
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
								<FieldDescription>
									{m.mcp_auth_detected_hint()}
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
							<Field data-invalid={isInvalid}>
								<FieldLabel htmlFor={fieldId("rpm")}>
									{m.requests_per_minute()}
								</FieldLabel>
								<Input
									id={fieldId("rpm")}
									name={field.name}
									type="number"
									value={field.state.value}
									onBlur={field.handleBlur}
									onChange={(e) => field.handleChange(e.currentTarget.value)}
									aria-invalid={isInvalid}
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
							<Field data-invalid={isInvalid}>
								<FieldLabel htmlFor={fieldId("burst")}>{m.burst()}</FieldLabel>
								<Input
									id={fieldId("burst")}
									name={field.name}
									type="number"
									value={field.state.value}
									onBlur={field.handleBlur}
									onChange={(e) => field.handleChange(e.currentTarget.value)}
									aria-invalid={isInvalid}
								/>
								<FieldDescription>{m.burst_hint()}</FieldDescription>
								<FieldError errors={field.state.meta.errors} />
							</Field>
						);
					}}
				</form.Field>
				{/* only a per-User OAuth server has Connections to lose */}
				{existing?.auth === "oauth" && (
					<Alert>
						<AlertDescription>{m.mcp_auth_change_warning()}</AlertDescription>
					</Alert>
				)}
				{/* open while the name gives no id, which must then be typed */}
				<Collapsible
					open={advancedOpen || (!existing && !!name && !id)}
					onOpenChange={setAdvancedOpen}
				>
					<CollapsibleTrigger className="flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground [&_svg]:size-4">
						<ChevronDownIcon
							className={cn(
								"transition-transform",
								!advancedOpen && "-rotate-90",
							)}
						/>
						{m.mcp_advanced()}
					</CollapsibleTrigger>
					<CollapsibleContent keepMounted className="flex flex-col gap-5 pt-4">
						<form.Field name="id">
							{(field) => {
								const isInvalid =
									field.state.meta.isTouched && !field.state.meta.isValid;
								return (
									<Field data-invalid={isInvalid}>
										<FieldLabel htmlFor={fieldId("id")}>
											{m.mcp_server_id()}
										</FieldLabel>
										<Input
											id={fieldId("id")}
											name={field.name}
											disabled={!!existing}
											className="font-mono"
											value={field.state.value}
											onBlur={field.handleBlur}
											onChange={(e) => {
												field.handleChange(e.currentTarget.value);
												setIdEdited(true);
											}}
											aria-invalid={isInvalid}
										/>
										{!existing && (
											<FieldDescription>
												{m.mcp_server_id_hint()}
											</FieldDescription>
										)}
										<FieldError errors={field.state.meta.errors} />
									</Field>
								);
							}}
						</form.Field>
						<FieldSet className="gap-3">
							<FieldLegend variant="label">{m.mcp_oauth_client()}</FieldLegend>
							<FieldDescription>{m.mcp_oauth_client_hint()}</FieldDescription>
							<Field>
								<FieldLabel htmlFor={fieldId("callback")}>
									{m.mcp_oauth_callback()}
								</FieldLabel>
								<div className="flex gap-2">
									<Input
										id={fieldId("callback")}
										readOnly
										className="font-mono"
										value={callbackUrl}
									/>
									<Button
										type="button"
										size="icon"
										variant="outline"
										aria-label={m.copy()}
										onClick={() =>
											navigator.clipboard.writeText(callbackUrl).catch(() => {})
										}
									>
										<CopyIcon />
									</Button>
								</div>
							</Field>
							<form.Field name="clientId">
								{(field) => {
									const isInvalid =
										field.state.meta.isTouched && !field.state.meta.isValid;
									return (
										<Field data-invalid={isInvalid}>
											<FieldLabel htmlFor={fieldId("client-id")}>
												{m.mcp_oauth_client_id()}
											</FieldLabel>
											<Input
												id={fieldId("client-id")}
												name={field.name}
												className="font-mono"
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
							<form.Field name="clientSecret">
								{(field) => {
									const isInvalid =
										field.state.meta.isTouched && !field.state.meta.isValid;
									return (
										<Field data-invalid={isInvalid}>
											<FieldLabel htmlFor={fieldId("client-secret")}>
												{m.mcp_oauth_client_secret()}
											</FieldLabel>
											<Input
												id={fieldId("client-secret")}
												name={field.name}
												type="password"
												autoComplete="off"
												placeholder={
													existing?.oauthClientSecret?.readable
														? m.mcp_oauth_client_secret_set()
														: undefined
												}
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
						</FieldSet>
						<FieldSet className="gap-3">
							<FieldLegend variant="label">{m.mcp_git_host()}</FieldLegend>
							<FieldDescription>{m.mcp_git_host_hint()}</FieldDescription>
							<form.Field name="git">
								{(gitField) => {
									const gitInvalid =
										gitField.state.meta.isTouched &&
										!gitField.state.meta.isValid;
									return (
										<>
											{(
												[
													["host", m.mcp_git_host_name(), "github.com"],
													["username", m.mcp_git_username(), "x-access-token"],
													["tokenEnv", m.mcp_git_token_env(), "GH_TOKEN"],
												] as const
											).map(([key, label, placeholder]) => (
												<form.Field key={key} name={`git.${key}`}>
													{(field) => {
														const isInvalid =
															field.state.meta.isTouched &&
															!field.state.meta.isValid;
														return (
															<Field data-invalid={isInvalid}>
																<FieldLabel htmlFor={fieldId(`git-${key}`)}>
																	{label}
																</FieldLabel>
																<Input
																	id={fieldId(`git-${key}`)}
																	name={field.name}
																	className="font-mono"
																	placeholder={placeholder}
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
											{gitField.state.meta.errors.length > 0 && (
												<Field data-invalid={gitInvalid || undefined}>
													<FieldError errors={gitField.state.meta.errors} />
												</Field>
											)}
										</>
									);
								}}
							</form.Field>
						</FieldSet>
						<FieldSet className="gap-3">
							<FieldLegend variant="label">{m.mcp_headers()}</FieldLegend>
							<FieldDescription>{m.mcp_headers_shared_hint()}</FieldDescription>
							{existing && (
								<FieldDescription>{m.mcp_headers_hint()}</FieldDescription>
							)}
							<form.Field name="headers">
								{(headersField) => (
									<>
										{headersField.state.value.map((h, i) => {
											const stored = existing?.headers.find(
												(s) => s.name === h.name,
											);
											return (
												// biome-ignore lint/suspicious/noArrayIndexKey: rows have no id until saved
												<div key={i} className="flex items-start gap-2">
													<form.Field name={`headers[${i}].name`}>
														{(field) => {
															const isInvalid =
																field.state.meta.isTouched &&
																!field.state.meta.isValid;
															return (
																<Field
																	data-invalid={isInvalid}
																	className="w-40"
																>
																	<Input
																		aria-label={m.header_name()}
																		placeholder={m.header_name()}
																		className="font-mono"
																		value={field.state.value}
																		onBlur={field.handleBlur}
																		onChange={(e) =>
																			field.handleChange(e.currentTarget.value)
																		}
																		aria-invalid={isInvalid}
																	/>
																	<FieldError
																		errors={field.state.meta.errors}
																	/>
																</Field>
															);
														}}
													</form.Field>
													<form.Field name={`headers[${i}].value`}>
														{(field) => {
															const isInvalid =
																field.state.meta.isTouched &&
																!field.state.meta.isValid;
															return (
																<Field
																	data-invalid={isInvalid}
																	className="flex-1"
																>
																	<Input
																		aria-label={m.header_value()}
																		type="password"
																		autoComplete="off"
																		placeholder={
																			stored?.readable
																				? m.header_value_set()
																				: m.header_value()
																		}
																		value={field.state.value}
																		onBlur={field.handleBlur}
																		onChange={(e) =>
																			field.handleChange(e.currentTarget.value)
																		}
																		aria-invalid={isInvalid}
																	/>
																	<FieldError
																		errors={field.state.meta.errors}
																	/>
																</Field>
															);
														}}
													</form.Field>
													<Button
														type="button"
														size="icon-sm"
														variant="ghost"
														aria-label={m.remove()}
														onClick={() => headersField.removeValue(i)}
													>
														<XIcon />
													</Button>
												</div>
											);
										})}
										<Button
											type="button"
											size="sm"
											variant="outline"
											className="self-start"
											onClick={() =>
												headersField.pushValue({ name: "", value: "" })
											}
										>
											<PlusIcon data-icon="inline-start" />
											{m.add_header()}
										</Button>
										{headersField.state.meta.errors.length > 0 && (
											<Field data-invalid>
												<FieldError errors={headersField.state.meta.errors} />
											</Field>
										)}
									</>
								)}
							</form.Field>
						</FieldSet>
					</CollapsibleContent>
				</Collapsible>
				{formError && (
					<Alert variant="destructive">
						<AlertDescription>{formError}</AlertDescription>
					</Alert>
				)}
			</FieldGroup>
		</SheetForm>
	);
}

/** The Tools a just-saved MCP Server offers, or why connecting to it failed. */
/** 「N 个 User 已连接」: who relies on a per-User OAuth MCP Server; never their tokens, and no disconnecting them. */
function ConnectedUsers({
	connections,
}: {
	connections: NonNullable<McpServer["connections"]>;
}) {
	const [open, setOpen] = useState(false);
	const timeZone = useTimeZone();
	return (
		<Collapsible open={open} onOpenChange={setOpen}>
			<CollapsibleTrigger className="flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground [&_svg]:size-4">
				<ChevronDownIcon
					className={cn("transition-transform", !open && "-rotate-90")}
				/>
				<UsersIcon />
				{m.mcp_connected_users({ count: connections.length })}
			</CollapsibleTrigger>
			<CollapsibleContent className="flex flex-col gap-2 pt-2">
				<Table>
					<TableHeader>
						<TableRow>
							<TableHead>{m.mcp_connected_user()}</TableHead>
							<TableHead>{m.mcp_connected_at()}</TableHead>
							<TableHead>{m.mcp_connection_status()}</TableHead>
						</TableRow>
					</TableHeader>
					<TableBody>
						{connections.map((c) => (
							<TableRow key={`${c.name} ${c.connectedAt}`}>
								<TableCell>{c.name}</TableCell>
								<TableCell className="text-muted-foreground">
									{new Date(c.connectedAt).toLocaleString(getLocale(), {
										timeZone,
									})}
								</TableCell>
								<TableCell>
									{c.status === "connected" ? (
										<Badge variant="outline">{m.connection_connected()}</Badge>
									) : (
										<Badge variant="destructive">
											{m.connection_needs_reconnect()}
										</Badge>
									)}
								</TableCell>
							</TableRow>
						))}
					</TableBody>
				</Table>
				<p className="text-xs text-muted-foreground">
					{m.mcp_connected_users_hint()}
				</p>
			</CollapsibleContent>
		</Collapsible>
	);
}

function McpTestOutcome({ result }: { result: McpTestResult }) {
	if (!result.ok) {
		const message = result.step
			? {
					resource_metadata: m.mcp_test_oauth_resource_metadata,
					authorization_server_metadata:
						m.mcp_test_oauth_authorization_server_metadata,
					pkce: m.mcp_test_oauth_pkce,
				}[result.step]
			: {
					auth: m.mcp_test_auth,
					unreachable: m.mcp_test_unreachable,
					timeout: m.mcp_test_timeout,
					failed: m.mcp_test_failed,
				}[result.reason];
		return (
			<Alert variant="destructive">
				<TriangleAlertIcon />
				<AlertDescription>
					{message({ detail: result.detail })}
				</AlertDescription>
			</Alert>
		);
	}
	if ("authorizationServer" in result)
		return (
			<Alert>
				<CheckCircle2Icon />
				<AlertTitle>
					{m.mcp_test_oauth_ok({ issuer: result.authorizationServer })}
				</AlertTitle>
				<AlertDescription>{m.mcp_test_oauth_ok_hint()}</AlertDescription>
			</Alert>
		);
	return (
		<Alert>
			<CheckCircle2Icon />
			<AlertTitle>
				{result.tools.length ? m.mcp_test_ok() : m.mcp_test_no_tools()}
			</AlertTitle>
			{result.tools.length > 0 && (
				<AlertDescription>
					<ul className="flex flex-col gap-1">
						{result.tools.map((t) => (
							<li key={t.name}>
								<span className="font-mono text-foreground">{t.name}</span>
								{t.description && <span> {t.description}</span>}
							</li>
						))}
					</ul>
				</AlertDescription>
			)}
		</Alert>
	);
}
