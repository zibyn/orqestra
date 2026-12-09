import { slugify } from "@orqestra/agents/shared";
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
import { api, ok } from "#/lib/api";
import { errorText, saved, saveErrorTexts } from "#/lib/save-errors";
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
										onClick={() => {
											if (confirm(m.delete_mcp_server_confirm()))
												void act(`delete-${s.id}`, () =>
													ok(api().api["mcp-servers"]({ id: s.id }).delete()),
												);
										}}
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
			<FieldError>{error}</FieldError>
			<FormSheet
				open={sheet.open}
				onClose={sheet.close}
				title={sheet.item?.name ?? m.add_mcp_server()}
			>
				<McpServerForm
					existing={sheet.item}
					onSaved={(id, result) => {
						setTested(result && { id, result });
						sheet.close();
					}}
				/>
			</FormSheet>
		</ConsolePage>
	);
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
	const [name, setName] = useState(existing?.name ?? "");
	const [id, setId] = useState(existing?.id ?? "");
	const [idEdited, setIdEdited] = useState(false);
	const [url, setUrl] = useState(existing?.url ?? "");
	const [requestsPerMinute, setRequestsPerMinute] = useState(
		existing?.requestsPerMinute?.toString() ?? "",
	);
	const [burst, setBurst] = useState(existing?.burst?.toString() ?? "");
	const [headers, setHeaders] = useState(
		() => existing?.headers.map((h) => ({ name: h.name, value: "" })) ?? [],
	);
	const [clientId, setClientId] = useState(existing?.oauthClientId ?? "");
	const [clientSecret, setClientSecret] = useState("");
	const [git, setGit] = useState(
		existing?.git ?? { host: "", username: "", tokenEnv: "" },
	);
	// all three or none
	const gitSet = !!(git.host || git.username || git.tokenEnv);
	const [advancedOpen, setAdvancedOpen] = useState(
		!!existing?.oauthClientId || !!existing?.headers.length || !!existing?.git,
	);
	const [busy, setBusy] = useState(false);
	const [errors, setErrors] = useState<Record<string, string>>({});
	const fieldId = (field: string) => `mcp-${existing?.id ?? "new"}-${field}`;
	const setHeader = (i: number, fields: Partial<(typeof headers)[number]>) =>
		setHeaders(headers.map((h, j) => (j === i ? { ...h, ...fields } : h)));

	async function save() {
		setBusy(true);
		try {
			const result = await saveMcpServer({
				id,
				create: !existing,
				name,
				url,
				enabled: existing?.enabled ?? true,
				oauthClientId: clientId,
				oauthClientSecret: clientSecret,
				headers,
				git: gitSet ? git : null,
				requestsPerMinute:
					requestsPerMinute === "" ? null : Number(requestsPerMinute),
				burst: burst === "" ? null : Number(burst),
			});
			setErrors(saveErrorTexts(result.errors));
			if (result.errors.id || result.errors.headers || result.errors.git)
				setAdvancedOpen(true);
			if (!Object.keys(result.errors).length) {
				await router.invalidate();
				onSaved(id, result.test);
			}
		} catch (e) {
			setErrors({ "": errorText(e) });
		} finally {
			setBusy(false);
		}
	}

	return (
		<SheetForm
			onSubmit={() => void save()}
			busy={busy}
			submitLabel={existing ? m.save() : m.add_mcp_server()}
		>
			<FieldGroup className="gap-5">
				<Field>
					<FieldLabel htmlFor={fieldId("name")}>
						{m.mcp_server_name()}
					</FieldLabel>
					<Input
						id={fieldId("name")}
						required
						value={name}
						onChange={(e) => {
							setName(e.target.value);
							if (!existing && !idEdited) setId(slugify(e.target.value));
						}}
					/>
				</Field>
				<Field>
					<FieldLabel htmlFor={fieldId("url")}>{m.mcp_server_url()}</FieldLabel>
					<Input
						id={fieldId("url")}
						type="url"
						required
						pattern="https?://.*"
						value={url}
						onChange={(e) => setUrl(e.target.value)}
					/>
					<FieldDescription>{m.mcp_auth_detected_hint()}</FieldDescription>
				</Field>
				<Field>
					<FieldLabel htmlFor={fieldId("rpm")}>
						{m.requests_per_minute()}
					</FieldLabel>
					<Input
						id={fieldId("rpm")}
						type="number"
						min={1}
						value={requestsPerMinute}
						onChange={(e) => setRequestsPerMinute(e.target.value)}
					/>
					<FieldDescription>{m.requests_per_minute_hint()}</FieldDescription>
				</Field>
				<Field>
					<FieldLabel htmlFor={fieldId("burst")}>{m.burst()}</FieldLabel>
					<Input
						id={fieldId("burst")}
						type="number"
						min={1}
						value={burst}
						onChange={(e) => setBurst(e.target.value)}
					/>
					<FieldDescription>{m.burst_hint()}</FieldDescription>
				</Field>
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
					<CollapsibleTrigger className="flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
						<ChevronDownIcon
							className={`size-4 transition-transform ${advancedOpen ? "" : "-rotate-90"}`}
						/>
						{m.mcp_advanced()}
					</CollapsibleTrigger>
					<CollapsibleContent className="flex flex-col gap-5 pt-4">
						<Field data-invalid={!!errors.id || undefined}>
							<FieldLabel htmlFor={fieldId("id")}>
								{m.mcp_server_id()}
							</FieldLabel>
							<Input
								id={fieldId("id")}
								required
								disabled={!!existing}
								className="font-mono"
								aria-invalid={!!errors.id || undefined}
								pattern="[a-z0-9][a-z0-9\-]*"
								value={id}
								onChange={(e) => {
									setId(e.target.value);
									setIdEdited(true);
								}}
							/>
							{!existing && (
								<FieldDescription>{m.mcp_server_id_hint()}</FieldDescription>
							)}
							<FieldError>{errors.id}</FieldError>
						</Field>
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
							<Field>
								<FieldLabel htmlFor={fieldId("client-id")}>
									{m.mcp_oauth_client_id()}
								</FieldLabel>
								<Input
									id={fieldId("client-id")}
									className="font-mono"
									value={clientId}
									onChange={(e) => setClientId(e.target.value)}
								/>
							</Field>
							<Field>
								<FieldLabel htmlFor={fieldId("client-secret")}>
									{m.mcp_oauth_client_secret()}
								</FieldLabel>
								<Input
									id={fieldId("client-secret")}
									type="password"
									autoComplete="off"
									placeholder={
										existing?.oauthClientSecret?.readable
											? m.mcp_oauth_client_secret_set()
											: undefined
									}
									value={clientSecret}
									onChange={(e) => setClientSecret(e.target.value)}
								/>
							</Field>
						</FieldSet>
						<FieldSet className="gap-3">
							<FieldLegend variant="label">{m.mcp_git_host()}</FieldLegend>
							<FieldDescription>{m.mcp_git_host_hint()}</FieldDescription>
							{(
								[
									[
										"host",
										m.mcp_git_host_name(),
										"github.com",
										"[a-z0-9]([a-z0-9.\\-]*[a-z0-9])?(:[0-9]{1,5})?",
									],
									[
										"username",
										m.mcp_git_username(),
										"x-access-token",
										"[A-Za-z0-9._\\-]+",
									],
									[
										"tokenEnv",
										m.mcp_git_token_env(),
										"GH_TOKEN",
										// as the api checks it: none orrery or git's config uses
										"(?!(LD_|ORRERY_|GIT_CONFIG_)|(PATH|HOME)$)[A-Z_][A-Z0-9_]*",
									],
								] as const
							).map(([field, label, placeholder, pattern]) => (
								<Field key={field}>
									<FieldLabel htmlFor={fieldId(`git-${field}`)}>
										{label}
									</FieldLabel>
									<Input
										id={fieldId(`git-${field}`)}
										className="font-mono"
										required={gitSet}
										pattern={pattern}
										placeholder={placeholder}
										value={git[field]}
										onChange={(e) =>
											setGit({ ...git, [field]: e.target.value })
										}
									/>
								</Field>
							))}
							<FieldError>{errors.git}</FieldError>
						</FieldSet>
						<FieldSet className="gap-3">
							<FieldLegend variant="label">{m.mcp_headers()}</FieldLegend>
							<FieldDescription>{m.mcp_headers_shared_hint()}</FieldDescription>
							{existing && (
								<FieldDescription>{m.mcp_headers_hint()}</FieldDescription>
							)}
							{headers.map((h, i) => {
								const stored = existing?.headers.find((s) => s.name === h.name);
								return (
									// biome-ignore lint/suspicious/noArrayIndexKey: rows have no id until saved
									<div key={i} className="flex items-center gap-2">
										<Input
											aria-label={m.header_name()}
											placeholder={m.header_name()}
											className="w-40 font-mono"
											required
											value={h.name}
											onChange={(e) => setHeader(i, { name: e.target.value })}
										/>
										<Input
											aria-label={m.header_value()}
											type="password"
											autoComplete="off"
											className="flex-1"
											required={!stored?.readable}
											placeholder={
												stored?.readable
													? m.header_value_set()
													: m.header_value()
											}
											value={h.value}
											onChange={(e) => setHeader(i, { value: e.target.value })}
										/>
										<Button
											type="button"
											size="icon-sm"
											variant="ghost"
											aria-label={m.remove()}
											onClick={() =>
												setHeaders(headers.filter((_, j) => j !== i))
											}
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
									setHeaders([...headers, { name: "", value: "" }])
								}
							>
								<PlusIcon data-icon="inline-start" />
								{m.add_header()}
							</Button>
							<FieldError>{errors.headers}</FieldError>
						</FieldSet>
					</CollapsibleContent>
				</Collapsible>
				<FieldError>{errors[""]}</FieldError>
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
	return (
		<Collapsible open={open} onOpenChange={setOpen}>
			<CollapsibleTrigger className="flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
				<ChevronDownIcon
					className={`size-4 transition-transform ${open ? "" : "-rotate-90"}`}
				/>
				<UsersIcon className="size-4" />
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
									{new Date(c.connectedAt).toLocaleString(getLocale())}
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
