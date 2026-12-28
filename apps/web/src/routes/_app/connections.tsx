import type { SaveErrors } from "@orqestra/api";
import { useQueryClient } from "@tanstack/react-query";
import {
	createFileRoute,
	getRouteApi,
	Link,
	useRouter,
} from "@tanstack/react-router";
import {
	BookOpenIcon,
	CheckCircle2Icon,
	CircleDashedIcon,
	ExternalLinkIcon,
	LinkIcon,
	PlugIcon,
	PlusIcon,
	TriangleAlertIcon,
	UploadIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
	DeleteButton,
	FormSheet,
	Item,
	ItemList,
} from "#/components/ConsolePage";
import {
	type McpCheckResult,
	type McpFormClient,
	McpServerForm,
	PersonalMcpConnectionBadge,
	PersonalMcpOperations,
	type PersonalMcpServer,
	PersonalMcpStatusBadge,
} from "#/components/McpForms";
import { PageFrame } from "#/components/PageFrame";
import { Picker } from "#/components/Picker";
import {
	NewSkillForm,
	SkillEditor,
	type SkillFormClient,
} from "#/components/SkillForms";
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
import { Spinner } from "#/components/ui/spinner";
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
import { personalSkillReadiness } from "#/lib/personal-skill-readiness";
import {
	errorText,
	firstError,
	isRevokeFailed,
	saved,
} from "#/lib/save-errors";
import { clearToolsReturn, readToolsReturn } from "#/lib/tools-return";
import { m } from "#/paraglide/messages";
import { getLocale } from "#/paraglide/runtime";

/** Whom a private link the app sent links, as the User confirms it; `invalid` once it is expired or forged. */
const linkInfo = async (link: string) => {
	const { data } = await api().api.integrations.link.get({ query: { link } });
	return data ?? { invalid: true as const };
};

const getConnections = async (link?: string) => {
	const [
		rows,
		integrations,
		pending,
		personalSkills,
		platformSkills,
		personalMcpServers,
		platformMcpServers,
	] = await Promise.all([
		ok(api().api.connections.get()),
		ok(api().api.integrations.get()),
		link ? linkInfo(link) : undefined,
		ok(api().api["personal-skills"].get()),
		ok(api().api["personal-skills"].platform.get()),
		ok(api().api["personal-mcp-servers"].get()),
		ok(api().api["personal-mcp-servers"].platform.get()),
	]);
	// an Integration's own MCP Server is on that Integration's row, not again among the MCP Servers
	const managed = new Set<string>(
		integrations.flatMap((i) => (i.mcp ? [i.mcp] : [])),
	);
	return {
		// one disabled is not the User's to connect, nor to see
		rows: rows.filter((r) => !r.disabled && !managed.has(r.id)),
		integrations: integrations
			.filter((i) => i.enabled && i.workspace)
			.map((i) => ({
				...i,
				connection: rows.find((r) => r.id === i.mcp) ?? null,
			})),
		pending,
		personalSkills,
		platformSkills,
		personalMcpServers,
		platformMcpServers,
	};
};

type Search = {
	connected?: string;
	linked?: string;
	error?: string;
	/** A private link the app sent, opened here: linked only once the User confirms it, since a mail's link scanner opens it first. */
	link?: string;
	/** The Conversation the User came from, to return with its draft intact. */
	conversationId?: string;
};

export const Route = createFileRoute("/_app/connections")({
	// where the authorization popup lands, from the api's callback
	validateSearch: (search): Search => ({
		...(typeof search.connected === "string" && {
			connected: search.connected,
		}),
		...(typeof search.linked === "string" && { linked: search.linked }),
		...(typeof search.error === "string" && { error: search.error }),
		...(typeof search.link === "string" && { link: search.link }),
		...(typeof search.conversationId === "string" && {
			conversationId: search.conversationId,
		}),
	}),
	loaderDeps: ({ search }) => ({ link: search.link }),
	loader: ({ deps }) => getConnections(deps.link),
	component: ConnectionsPage,
});

/** The popup's message to the Connections page that opened it. */
const MESSAGE = "orqestra-connection";

const callbackErrors: Record<string, () => string> = {
	state_invalid: () => m.connections_state_invalid(),
	issuer_mismatch: () => m.connections_issuer_mismatch(),
	denied: () => m.connections_denied(),
	failed: () => m.connections_failed(),
};
const callbackText = (error: string) =>
	(callbackErrors[error] ?? callbackErrors.failed)();

/** An Integration's key in `busy`, apart from any MCP Server's id. */
const integrationKey = (kind: string) => `\0${kind}`;
const kindOf = (key: string) =>
	key.startsWith("\0") ? key.slice(1) : undefined;

type Status = "connected" | "needs_reconnect" | "none";

/**
 * An Integration's row: its account, and for one with its own MCP Server the Connection that links it, which must both be there to be
 * connected; either alone needs reconnecting.
 */
const integrationStatus = (i: {
	mcp: string | null;
	account: object | null;
	connection: { status: Status } | null;
}): Status => {
	if (!i.mcp) return i.account ? "connected" : "none";
	const connected = i.connection?.status === "connected";
	if (i.account && connected) return "connected";
	return i.account || (i.connection && i.connection.status !== "none")
		? "needs_reconnect"
		: "none";
};

function StatusBadge({ status }: { status: Status }) {
	if (status === "connected")
		return (
			<Badge variant="outline">
				<CheckCircle2Icon />
				{m.connection_connected()}
			</Badge>
		);
	if (status === "needs_reconnect")
		return (
			<Badge variant="destructive">
				<TriangleAlertIcon />
				{m.connection_needs_reconnect()}
			</Badge>
		);
	return (
		<Badge variant="secondary">
			<CircleDashedIcon />
			{m.connection_none()}
		</Badge>
	);
}

const app = getRouteApi("/_app");

/**
 * 「连接」: one row per enabled Integration whose app is installed, with the signed-in User's account in it, linked by connecting its
 * own MCP Server (which brings its Tools, and for GitHub git), by authorizing as themselves, or by a link the app sends them, which is
 * confirmed here, and the Agent they pick for the work they hand in through it; then every other enabled per-User OAuth MCP Server,
 * with the User's own Connection to it.
 */
function ConnectionsPage() {
	const {
		rows,
		integrations,
		pending,
		personalSkills,
		platformSkills,
		personalMcpServers,
		platformMcpServers,
	} = Route.useLoaderData();
	const { agents: allAgents } = app.useLoaderData();
	const agents = allAgents.filter((a) => a.pickable);
	// what handles their work when they picked none, or theirs is no longer pickable
	const defaultAgent = agents.find((a) => a.default)?.id ?? "";
	const search = Route.useSearch();
	const navigate = Route.useNavigate();
	const router = useRouter();
	const queryClient = useQueryClient();
	const timeZone = useTimeZone();
	const [busy, setBusy] = useState<string>();
	const [error, setError] = useState("");
	const [disconnectTarget, setDisconnectTarget] = useState<{
		target: string;
		description: string;
	} | null>(null);
	const [confirmingDisconnect, setConfirmingDisconnect] = useState(false);

	const [linking, setLinking] = useState(false);
	const [linkedTo, setLinkedTo] = useState("");
	const [returnTarget, setReturnTarget] = useState<
		{ conversationId?: string; new?: boolean } | undefined
	>();
	const skillInput = useRef<HTMLInputElement>(null);
	const [skillBusy, setSkillBusy] = useState<string>();
	const [skillSheet, setSkillSheet] = useState<
		{ kind: "new" } | { kind: "files" | "versions"; name: string }
	>();
	const [pendingUpload, setPendingUpload] = useState<{
		file: File;
		name: string;
	}>();
	const [skillConfirm, setSkillConfirm] = useState<
		| { kind: "delete"; name: string }
		| { kind: "rollback"; name: string; versionId: number; number: number }
	>();
	const [mcpBusy, setMcpBusy] = useState<string>();
	const [mcpSheet, setMcpSheet] = useState<
		{ kind: "new" } | { kind: "edit"; server: PersonalMcpServer }
	>();
	const [mcpDelete, setMcpDelete] = useState<PersonalMcpServer>();
	const personalSkillsApi = () => api().api["personal-skills"];
	const personalMcpApi = () => api().api["personal-mcp-servers"];
	const mcpFormClient: McpFormClient = {
		async check(body) {
			const { data, error } = await personalMcpApi().check.post(body);
			if (error?.status === 422 || error?.status === 429)
				return error.value as { errors: SaveErrors };
			if (error) throw error;
			return data as unknown as McpCheckResult;
		},
		async create(body) {
			return (await saved(personalMcpApi().post(body))) as unknown as {
				errors: SaveErrors;
				server?: PersonalMcpServer;
			};
		},
		async update(id, body) {
			return (await saved(personalMcpApi()({ id }).put(body))) as unknown as {
				errors: SaveErrors;
				server?: PersonalMcpServer;
			};
		},
	};
	const skillFormClient: SkillFormClient = {
		create: (name, description) =>
			saved(personalSkillsApi()({ name }).put({ description })),
		files: (versionId) =>
			ok(personalSkillsApi().versions({ id: versionId }).files.get()),
		edit: (name, base, files) =>
			saved(personalSkillsApi()({ name }).versions.post({ base, files })),
	};

	useEffect(() => {
		setReturnTarget(
			search.conversationId
				? { conversationId: search.conversationId }
				: readToolsReturn(),
		);
	}, [search.conversationId]);

	async function refreshTools() {
		await router.invalidate();
		await queryClient.invalidateQueries({ queryKey: ["tool-preview"] });
	}

	async function actSkill(key: string, action: () => Promise<unknown>) {
		setSkillBusy(key);
		try {
			await action();
			setError("");
			await refreshTools();
		} catch (e) {
			setError(errorText(e));
		} finally {
			setSkillBusy(undefined);
		}
	}

	const selectMcpOperations = (
		server: PersonalMcpServer,
		operations: string[],
	) =>
		actMcp(`mcp-ops-${server.id}`, () =>
			ok(personalMcpApi()({ id: server.id }).operations.put({ operations })),
		);

	async function actMcp(key: string, action: () => Promise<unknown>) {
		setMcpBusy(key);
		try {
			await action();
			setError("");
			await refreshTools();
		} catch (e) {
			setError(errorText(e));
			// a delete or check may have applied locally although the service did not confirm revocation
			if (isRevokeFailed(e)) await refreshTools();
		} finally {
			setMcpBusy(undefined);
		}
	}

	async function uploadPersonalSkill(file: File, replace: boolean) {
		setSkillBusy("skill-upload");
		try {
			const response = await fetch(`/api/personal-skills?replace=${replace}`, {
				method: "POST",
				body: file,
			});
			const value: { errors: SaveErrors; name?: string } =
				await response.json();
			if (!response.ok && response.status !== 422)
				throw { status: response.status, value };
			if (value.errors.name?.code === "skill_exists") {
				setPendingUpload({ file, name: value.name ?? "" });
				return;
			}
			const failed = firstError(value);
			if (failed) throw new Error(failed);
			setPendingUpload(undefined);
			setError("");
			await refreshTools();
		} catch (e) {
			setError(errorText(e));
		} finally {
			setSkillBusy(undefined);
		}
	}

	const askDisconnect = (target: string, description: string) => {
		setDisconnectTarget({ target, description });
		setConfirmingDisconnect(true);
	};

	async function confirmLink(link: string, integration: string) {
		setLinking(true);
		try {
			await ok(api().api.integrations.link.post({ link }));
			setError("");
			setLinkedTo(integration);
			await navigate({ search: {}, replace: true });
		} catch (e) {
			setError(errorText(e));
		} finally {
			setLinking(false);
		}
	}

	useEffect(() => {
		if (!search.connected && !search.linked && !search.error) return;
		// in the popup: tell the page that opened it, and go
		if (window.opener && window.opener !== window) {
			window.opener.postMessage(
				{ type: MESSAGE, error: search.error },
				location.origin,
			);
			window.close();
			return;
		}
		// no popup (it was blocked, so this tab went): say how it went here
		setError(search.error ? callbackText(search.error) : "");
		void navigate({ search: {}, replace: true });
	}, [search, navigate]);

	useEffect(() => {
		const refresh = () => {
			void router.invalidate({
				filter: (match) => match.routeId === "/_app/connections",
			});
			// a conversation's Tool preview follows the User's Connections
			void queryClient.invalidateQueries({ queryKey: ["tool-preview"] });
		};
		const heard = (e: MessageEvent) => {
			if (e.origin !== location.origin || e.data?.type !== MESSAGE) return;
			setError(e.data.error ? callbackText(e.data.error) : "");
			refresh();
		};
		// a popup whose opener the authorization server cut off (COOP) cannot tell us: look again when the User is back
		const back = () => refresh();
		window.addEventListener("message", heard);
		window.addEventListener("focus", back);
		return () => {
			window.removeEventListener("message", heard);
			window.removeEventListener("focus", back);
		};
	}, [router, queryClient]);

	async function connect(serverId: string) {
		// opened before the request, while the click still allows a popup
		const popup = window.open("", MESSAGE, "popup,width=600,height=720");
		setBusy(serverId);
		try {
			const kind = kindOf(serverId);
			const { url } = kind
				? await ok(api().api({ kind }).account.post())
				: await ok(api().api.connections({ serverId }).post());
			setError("");
			if (popup) popup.location.href = url;
			else location.href = url;
		} catch (e) {
			popup?.close();
			setError(errorText(e));
		} finally {
			setBusy(undefined);
		}
	}

	async function disconnect(serverId: string) {
		setBusy(serverId);
		try {
			const kind = kindOf(serverId);
			if (kind) await ok(api().api({ kind }).account.delete());
			else await ok(api().api.connections({ serverId }).delete());
			setError("");
			await router.invalidate();
			await queryClient.invalidateQueries({ queryKey: ["tool-preview"] });
		} catch (e) {
			// a personal Connection may be gone locally although the service did not confirm revocation
			const code = (
				e as {
					value?: { errors?: { serverId?: { code?: string } } };
				}
			)?.value?.errors?.serverId?.code;
			setError(
				code === "revoke_failed" ? m.connections_revoke_failed() : errorText(e),
			);
			await router.invalidate();
			await queryClient.invalidateQueries({ queryKey: ["tool-preview"] });
		} finally {
			setBusy(undefined);
		}
	}

	async function pickAgent(kind: string, agentId: string) {
		setBusy(integrationKey(kind));
		try {
			// the default picked is none picked: their work follows the default Agent wherever it moves
			await ok(
				api()
					.api({ kind })
					.account.put({
						agentId: agentId === defaultAgent ? null : agentId,
					}),
			);
			setError("");
			await router.invalidate();
		} catch (e) {
			setError(errorText(e));
		} finally {
			setBusy(undefined);
		}
	}

	const date = (d: Date | string) =>
		new Date(d).toLocaleDateString(getLocale(), { timeZone });
	const list = (names: string[]) =>
		new Intl.ListFormat(getLocale(), { type: "conjunction" }).format(names);

	const shownSkill = personalSkills.find(
		(s) =>
			s.name === (skillSheet?.kind !== "new" ? skillSheet?.name : undefined),
	);
	const sandboxNotReady = personalSkills.some(
		(s) => personalSkillReadiness(s).sandboxNotReady,
	);

	return (
		<PageFrame
			title={m.connections_page()}
			description={m.connections_page_hint()}
			actions={
				<>
					{returnTarget && (
						<Button
							variant="outline"
							nativeButton={false}
							render={
								returnTarget.conversationId ? (
									<Link
										to="/c/$conversationId"
										params={{ conversationId: returnTarget.conversationId }}
										onClick={clearToolsReturn}
									/>
								) : (
									<Link
										to="/"
										search={{ compose: true }}
										onClick={clearToolsReturn}
									/>
								)
							}
						>
							{returnTarget.conversationId
								? m.connections_return_to_conversation()
								: m.connections_return_to_new()}
						</Button>
					)}
					<input
						ref={skillInput}
						type="file"
						accept=".zip,application/zip"
						className="hidden"
						aria-label={m.upload_skill()}
						onChange={(e) => {
							const file = e.target.files?.[0];
							e.target.value = "";
							if (file) void uploadPersonalSkill(file, false);
						}}
					/>
					<Button
						variant="outline"
						disabled={!!skillBusy}
						onClick={() => skillInput.current?.click()}
					>
						{skillBusy === "skill-upload" ? (
							<Spinner data-icon="inline-start" />
						) : (
							<UploadIcon data-icon="inline-start" />
						)}
						{m.upload_skill()}
					</Button>
					<Button
						disabled={!!skillBusy}
						onClick={() => setSkillSheet({ kind: "new" })}
					>
						<PlusIcon data-icon="inline-start" />
						{m.new_skill()}
					</Button>
					<Button
						disabled={!!mcpBusy}
						onClick={() => setMcpSheet({ kind: "new" })}
					>
						<PlugIcon data-icon="inline-start" />
						{m.connections_mcp_add()}
					</Button>
				</>
			}
		>
			{error && (
				<Alert variant="destructive">
					<AlertDescription>{error}</AlertDescription>
				</Alert>
			)}
			{linkedTo && (
				<Alert>
					<CheckCircle2Icon />
					<AlertDescription>
						{m.connections_link_done({ integration: linkedTo })}
					</AlertDescription>
				</Alert>
			)}
			{search.link &&
				pending &&
				("invalid" in pending ? (
					<Alert variant="destructive">
						<TriangleAlertIcon />
						<AlertDescription>{m.link_invalid()}</AlertDescription>
					</Alert>
				) : (
					<Alert>
						<LinkIcon />
						<AlertDescription className="flex flex-col gap-3">
							{m.connections_link_confirm({
								integration: pending.integration,
								name: pending.name,
							})}
							<span className="flex gap-2">
								<Button
									size="sm"
									disabled={linking}
									onClick={() =>
										void confirmLink(search.link ?? "", pending.integration)
									}
								>
									{m.connections_link_button()}
								</Button>
								<Button
									size="sm"
									variant="ghost"
									disabled={linking}
									onClick={() => void navigate({ search: {}, replace: true })}
								>
									{m.cancel()}
								</Button>
							</span>
						</AlertDescription>
					</Alert>
				))}
			<div className="flex flex-col gap-2">
				<h2 className="font-semibold text-sm">
					{m.connections_skills_section()}
				</h2>
				{sandboxNotReady && (
					<Alert>
						<TriangleAlertIcon />
						<AlertDescription>
							{m.connections_skill_sandbox_not_ready()}
						</AlertDescription>
					</Alert>
				)}
				<ItemList
					empty={{
						icon: BookOpenIcon,
						title: m.no_skills_title(),
						hint: m.no_skills(),
					}}
				>
					{personalSkills.map((s) => {
						const current = s.versions.find((v) => v.id === s.currentVersionId);
						const readiness = personalSkillReadiness(s, current);
						return (
							<Item
								key={s.id}
								title={
									<>
										<span className="font-mono">{s.name}</span>
										<Badge variant="outline" className="font-mono">
											v{current?.number ?? "?"}
										</Badge>
										<Badge variant="secondary">
											{m.connections_skill_source_personal()}
										</Badge>
										<Badge variant="outline">
											{s.enabled
												? m.connections_skill_status_enabled()
												: m.connections_skill_status_disabled()}
										</Badge>
										<Badge variant="outline">
											{s.invocation === "manual"
												? m.connections_skill_invocation_manual()
												: m.tool_preview_auto()}
										</Badge>
										{current?.hasScripts && (
											<Badge variant="outline">
												{s.scriptsEnabled
													? m.connections_skill_scripts_enabled()
													: m.connections_skill_scripts_disabled()}
											</Badge>
										)}
									</>
								}
								description={
									<>
										<span>{s.description}</span>
										{s.invocationLocked && (
											<span className="mt-1 block text-muted-foreground text-xs">
												{m.connections_skill_locked_by_version({
													name: s.name,
												})}
											</span>
										)}
										{readiness.scriptsUnavailable && (
											<span className="mt-1 block text-warning text-xs">
												{m.connections_skill_scripts_unavailable()}
											</span>
										)}
									</>
								}
								actions={
									<>
										<Switch
											aria-label={m.connections_skill_auto_load()}
											checked={s.invocation === "automatic"}
											disabled={!!skillBusy || s.invocationLocked}
											onCheckedChange={(allow) =>
												actSkill(`skill-invocation-${s.name}`, () =>
													ok(
														personalSkillsApi()({
															name: s.name,
														}).invocation.put({
															invocation: allow ? "automatic" : "manual",
														}),
													),
												)
											}
										/>
										{current?.hasScripts && (
											<Switch
												aria-label={m.connections_skill_scripts_toggle()}
												checked={s.scriptsEnabled}
												disabled={!!skillBusy || readiness.scriptsUnavailable}
												onCheckedChange={(scripts) =>
													actSkill(`skill-scripts-${s.name}`, () =>
														ok(
															personalSkillsApi()({ name: s.name }).scripts.put(
																{
																	scripts,
																},
															),
														),
													)
												}
											/>
										)}
										<Switch
											aria-label={m.skill_enabled()}
											checked={s.enabled}
											disabled={!!skillBusy}
											onCheckedChange={(enabled) =>
												actSkill(`skill-enable-${s.name}`, () =>
													ok(
														personalSkillsApi()({ name: s.name }).enabled.put({
															enabled,
														}),
													),
												)
											}
										/>
										<Button
											size="sm"
											variant="ghost"
											disabled={!!skillBusy}
											onClick={() =>
												setSkillSheet({ kind: "versions", name: s.name })
											}
										>
											{m.skill_versions()}
										</Button>
										<Button
											size="sm"
											variant="outline"
											disabled={s.currentVersionId === null || !!skillBusy}
											onClick={() =>
												setSkillSheet({ kind: "files", name: s.name })
											}
										>
											{m.edit_skill_files()}
										</Button>
										<DeleteButton
											busy={skillBusy === `skill-delete-${s.name}`}
											disabled={!!skillBusy}
											onClick={() =>
												setSkillConfirm({ kind: "delete", name: s.name })
											}
										/>
									</>
								}
							/>
						);
					})}
				</ItemList>
			</div>
			<div className="flex flex-col gap-2">
				<h2 className="font-semibold text-sm">{m.connections_mcp_section()}</h2>
				<ItemList
					empty={{
						icon: PlugIcon,
						title: m.connections_mcp_empty_title(),
						hint: m.connections_mcp_empty_hint(),
					}}
				>
					{personalMcpServers.map((server) => (
						<Item
							key={server.id}
							title={
								<>
									<span>{server.name}</span>
									<Badge variant="secondary">
										{m.connections_skill_source_personal()}
									</Badge>
									<Badge variant="outline">
										{server.enabled
											? m.connections_skill_status_enabled()
											: m.connections_skill_status_disabled()}
									</Badge>
									<PersonalMcpStatusBadge
										status={server.status}
										tools={server.tools.length}
									/>
									{server.auth === "oauth" && (
										<PersonalMcpConnectionBadge
											status={server.connection.status}
										/>
									)}
									{server.operations.every(
										(operation) => !operation.selected,
									) && (
										<Badge variant="outline">
											{m.connections_mcp_selected_none()}
										</Badge>
									)}
									{server.operations.some((operation) => operation.selected) &&
										!server.operations.some(
											(operation) => operation.state === "automatic",
										) && (
											<Badge variant="outline">
												{m.connections_mcp_auto_off()}
											</Badge>
										)}
								</>
							}
							description={
								<>
									<span className="font-mono">{server.url}</span>
									{server.checkedAt && (
										<span className="mt-1 block text-muted-foreground text-xs">
											{m.connections_mcp_checked({
												date: date(server.checkedAt),
											})}
										</span>
									)}
									{server.auth === "oauth" &&
										server.connection.status === "needs_reconnect" && (
											<span className="mt-1 block text-muted-foreground text-xs">
												{m.connections_reconnect_hint({
													server: server.name,
												})}
											</span>
										)}
									{server.detail && (
										<span className="mt-1 block text-muted-foreground text-xs">
											{server.detail}
										</span>
									)}
								</>
							}
							actions={
								<>
									<Switch
										aria-label={m.connections_mcp_enabled()}
										checked={server.enabled}
										disabled={!!mcpBusy}
										onCheckedChange={(enabled) =>
											actMcp(`mcp-enabled-${server.id}`, () =>
												ok(
													personalMcpApi()({ id: server.id }).enabled.put({
														enabled,
													}),
												),
											)
										}
									/>
									{server.auth === "oauth" &&
										server.connection.status !== "connected" && (
											<Button
												size="sm"
												disabled={!!busy || !server.enabled}
												onClick={() => void connect(server.id)}
											>
												<ExternalLinkIcon data-icon="inline-start" />
												{server.connection.status === "needs_reconnect"
													? m.connections_reconnect()
													: m.connections_connect()}
											</Button>
										)}
									{server.auth === "oauth" &&
										server.connection.status !== "none" && (
											<Button
												size="sm"
												variant="ghost"
												disabled={!!busy}
												onClick={() =>
													askDisconnect(
														server.id,
														m.connections_mcp_disconnect_confirm({
															name: server.name,
														}),
													)
												}
											>
												{m.connections_disconnect()}
											</Button>
										)}
									<Button
										size="sm"
										variant="outline"
										disabled={!!mcpBusy || !server.enabled}
										onClick={() =>
											actMcp(`mcp-check-${server.id}`, () =>
												ok(personalMcpApi()({ id: server.id }).check.post()),
											)
										}
									>
										{m.connections_mcp_recheck()}
									</Button>
									<Button
										size="sm"
										variant="outline"
										disabled={!!mcpBusy}
										onClick={() => setMcpSheet({ kind: "edit", server })}
									>
										{m.connections_mcp_edit()}
									</Button>
									<DeleteButton
										busy={mcpBusy === `mcp-delete-${server.id}`}
										disabled={!!mcpBusy}
										onClick={() => setMcpDelete(server)}
									/>
								</>
							}
						>
							{server.operations.length > 0 && (
								<div className="rounded-md border p-2">
									<p className="mb-1 font-medium text-muted-foreground text-xs">
										{m.connections_mcp_tools_heading()}
									</p>
									<PersonalMcpOperations
										server={server}
										busy={mcpBusy === `mcp-ops-${server.id}`}
										onSelect={(operations) =>
											void selectMcpOperations(server, operations)
										}
									/>
								</div>
							)}
							{server.status === "connected" && server.tools.length === 0 && (
								<p className="text-muted-foreground text-xs">
									{m.connections_mcp_no_tools()}
								</p>
							)}
						</Item>
					))}
				</ItemList>
			</div>
			<div className="flex flex-col gap-2">
				<h2 className="font-semibold text-sm">
					{m.connections_platform_section()}
				</h2>
				{platformSkills.length > 0 && (
					<>
						<h3 className="font-medium text-muted-foreground text-xs">
							{m.connections_platform_skills_section()}
						</h3>
						<ItemList>
							{platformSkills.map((s) => {
								const current = s.versions.find(
									(v) => v.id === s.currentVersionId,
								);
								return (
									<Item
										key={s.id}
										title={
											<>
												<span className="font-mono">{s.name}</span>
												<Badge variant="outline" className="font-mono">
													v{current?.number ?? "?"}
												</Badge>
												<Badge variant="secondary">
													{m.connections_skill_source_platform()}
												</Badge>
												<Badge variant="outline">
													{s.enabled
														? m.connections_skill_status_enabled()
														: m.connections_skill_status_disabled()}
												</Badge>
												<Badge variant="outline">
													{current?.disableModelInvocation
														? m.connections_skill_invocation_manual()
														: m.tool_preview_auto()}
												</Badge>
											</>
										}
										description={s.description}
									/>
								);
							})}
						</ItemList>
					</>
				)}
				{platformMcpServers.length > 0 && (
					<>
						<h3 className="font-medium text-muted-foreground text-xs">
							{m.connections_mcp_platform_section()}
						</h3>
						<ItemList>
							{platformMcpServers.map((server) => (
								<Item
									key={server.id}
									title={
										<>
											<span>{server.name}</span>
											<Badge variant="secondary">
												{m.connections_skill_source_platform()}
											</Badge>
											<Badge variant="outline">
												{server.enabled
													? m.connections_skill_status_enabled()
													: m.connections_skill_status_disabled()}
											</Badge>
										</>
									}
								/>
							))}
						</ItemList>
					</>
				)}
				<ItemList
					empty={{
						icon: PlugIcon,
						title: m.connections_empty(),
						hint: m.connections_empty_hint(),
					}}
				>
					{integrations.map((i) => {
						const status = integrationStatus(i);
						const { mcp } = i;
						return (
							<Item
								key={integrationKey(i.kind)}
								title={
									<>
										{i.name}
										<StatusBadge status={status} />
									</>
								}
								description={
									i.account
										? m.connections_integration_as({ name: i.account.name }) +
											m.connections_since({
												date: date(i.account.createdAt),
											})
										: status === "needs_reconnect"
											? m.connections_reconnect_hint({ server: i.name })
											: mcp
												? m.connections_integration_mcp_hint({ name: i.name })
												: i.proof === "private-link"
													? m.connections_private_link_hint({
															workspace: i.workspace ?? i.name,
														})
													: m.connections_integration_hint({ name: i.name })
								}
								actions={
									<>
										{status !== "none" && (
											<Button
												size="sm"
												variant="ghost"
												disabled={!!busy}
												onClick={() =>
													askDisconnect(
														mcp ?? integrationKey(i.kind),
														mcp
															? m.connections_integration_disconnect_confirm({
																	name: i.name,
																})
															: m.connections_integration_unlink_confirm({
																	name: i.name,
																}),
													)
												}
											>
												{m.connections_disconnect()}
											</Button>
										)}
										{status !== "connected" &&
											(mcp
												? i.connection?.status !== "connected"
												: i.proof === "oauth") && (
												<Button
													size="sm"
													disabled={!!busy}
													onClick={() =>
														void connect(mcp ?? integrationKey(i.kind))
													}
												>
													<ExternalLinkIcon data-icon="inline-start" />
													{status === "needs_reconnect"
														? m.connections_reconnect()
														: m.connections_connect()}
												</Button>
											)}
									</>
								}
							>
								{i.account && !!agents.length && (
									<div className="max-w-xs">
										<Picker
											label={m.connections_integration_agent()}
											hint={m.connections_integration_agent_hint({
												name: i.name,
											})}
											value={
												agents.some((a) => a.id === i.account?.agentId)
													? (i.account.agentId ?? defaultAgent)
													: defaultAgent
											}
											onChange={(agentId) => void pickAgent(i.kind, agentId)}
											items={agents.map((a) => ({
												value: a.id,
												label: a.name,
											}))}
										/>
									</div>
								)}
							</Item>
						);
					})}
					{rows.map((r) => (
						<Item
							key={r.id}
							title={
								<>
									{r.name}
									<StatusBadge status={r.status} />
								</>
							}
							description={
								<>
									{!!r.agents.length &&
										m.connections_used_by({ agents: list(r.agents) })}
									{r.status === "connected" &&
										r.connectedAt &&
										m.connections_since({ date: date(r.connectedAt) })}
								</>
							}
							actions={
								<>
									{r.status !== "none" && (
										<Button
											size="sm"
											variant="ghost"
											disabled={!!busy}
											onClick={() =>
												askDisconnect(
													r.id,
													m.connections_disconnect_confirm({
														server: r.name,
													}),
												)
											}
										>
											{m.connections_disconnect()}
										</Button>
									)}
									{r.status !== "connected" && (
										<Button
											size="sm"
											disabled={!!busy}
											onClick={() => void connect(r.id)}
										>
											<ExternalLinkIcon data-icon="inline-start" />
											{r.status === "needs_reconnect"
												? m.connections_reconnect()
												: m.connections_connect()}
										</Button>
									)}
								</>
							}
						>
							{r.status === "needs_reconnect" && (
								<Alert>
									<TriangleAlertIcon />
									<AlertDescription>
										{m.connections_reconnect_hint({ server: r.name })}
									</AlertDescription>
								</Alert>
							)}
						</Item>
					))}
				</ItemList>
			</div>
			<FormSheet
				open={!!skillSheet}
				onClose={() => setSkillSheet(undefined)}
				className={
					skillSheet?.kind === "new"
						? undefined
						: "data-[side=right]:sm:max-w-3xl"
				}
				title={
					skillSheet?.kind === "new" ? (
						m.new_skill()
					) : (
						<span className="font-mono">{skillSheet?.name}</span>
					)
				}
				description={
					skillSheet?.kind === "new"
						? m.new_skill_hint()
						: skillSheet?.kind === "versions"
							? m.skill_versions()
							: m.edit_skill_files()
				}
			>
				{skillSheet?.kind === "new" && (
					<NewSkillForm
						client={skillFormClient}
						onDone={() => setSkillSheet(undefined)}
					/>
				)}
				{skillSheet?.kind === "files" &&
					shownSkill?.currentVersionId != null && (
						<SkillEditor
							client={skillFormClient}
							name={shownSkill.name}
							base={shownSkill.currentVersionId}
							onClose={() => setSkillSheet(undefined)}
						/>
					)}
				{skillSheet?.kind === "versions" && shownSkill && (
					<div className="flex-1 overflow-y-auto p-4">
						<Table>
							<TableHeader>
								<TableRow>
									<TableHead>{m.skill_version()}</TableHead>
									<TableHead>{m.skill_description()}</TableHead>
									<TableHead />
								</TableRow>
							</TableHeader>
							<TableBody>
								{shownSkill.versions.map((v) => (
									<TableRow key={v.id}>
										<TableCell className="font-mono">v{v.number}</TableCell>
										<TableCell className="max-w-xs truncate">
											{v.description}
										</TableCell>
										<TableCell className="text-right">
											{v.id === shownSkill.currentVersionId ? (
												<Badge variant="secondary">
													{m.skill_current_version()}
												</Badge>
											) : (
												<Button
													size="sm"
													variant="outline"
													disabled={!!skillBusy}
													onClick={() =>
														setSkillConfirm({
															kind: "rollback",
															name: shownSkill.name,
															versionId: v.id,
															number: v.number,
														})
													}
												>
													{m.skill_rollback()}
												</Button>
											)}
										</TableCell>
									</TableRow>
								))}
							</TableBody>
						</Table>
					</div>
				)}
			</FormSheet>
			<FormSheet
				open={!!mcpSheet}
				onClose={() => setMcpSheet(undefined)}
				title={
					mcpSheet?.kind === "edit"
						? m.connections_mcp_edit_title()
						: m.connections_mcp_new_title()
				}
				description={
					mcpSheet?.kind === "edit"
						? mcpSheet.server.name
						: m.connections_mcp_new_hint()
				}
			>
				{mcpSheet && (
					<McpServerForm
						client={mcpFormClient}
						existing={mcpSheet.kind === "edit" ? mcpSheet.server : undefined}
						onDone={() => {
							setMcpSheet(undefined);
							void refreshTools();
						}}
					/>
				)}
			</FormSheet>
			<AlertDialog
				open={!!pendingUpload}
				onOpenChange={(open) => {
					if (!open) setPendingUpload(undefined);
				}}
			>
				{pendingUpload && (
					<AlertDialogContent>
						<AlertDialogHeader>
							<AlertDialogTitle>{m.upload_skill()}</AlertDialogTitle>
							<AlertDialogDescription>
								{m.skill_exists_confirm({ name: pendingUpload.name })}
							</AlertDialogDescription>
						</AlertDialogHeader>
						<AlertDialogFooter>
							<AlertDialogCancel>{m.cancel()}</AlertDialogCancel>
							<AlertDialogAction
								disabled={!!skillBusy}
								onClick={() => {
									const file = pendingUpload.file;
									setPendingUpload(undefined);
									void uploadPersonalSkill(file, true);
								}}
							>
								{m.upload_skill()}
							</AlertDialogAction>
						</AlertDialogFooter>
					</AlertDialogContent>
				)}
			</AlertDialog>
			<AlertDialog
				open={!!skillConfirm}
				onOpenChange={(open) => {
					if (!open) setSkillConfirm(undefined);
				}}
			>
				{skillConfirm && (
					<AlertDialogContent>
						<AlertDialogHeader>
							<AlertDialogTitle>
								{skillConfirm.kind === "delete"
									? m.delete()
									: m.skill_rollback()}
							</AlertDialogTitle>
							<AlertDialogDescription>
								{skillConfirm.kind === "delete"
									? m.personal_skill_delete_confirm()
									: m.skill_rollback_confirm({
											number: skillConfirm.number,
										})}
							</AlertDialogDescription>
						</AlertDialogHeader>
						<AlertDialogFooter>
							<AlertDialogCancel>{m.cancel()}</AlertDialogCancel>
							<AlertDialogAction
								variant={
									skillConfirm.kind === "delete" ? "destructive" : "default"
								}
								disabled={!!skillBusy}
								onClick={() => {
									const confirm = skillConfirm;
									setSkillConfirm(undefined);
									if (confirm.kind === "delete")
										void actSkill(`skill-delete-${confirm.name}`, () =>
											ok(personalSkillsApi()({ name: confirm.name }).delete()),
										);
									else
										void actSkill(`skill-version-${confirm.versionId}`, () =>
											ok(
												personalSkillsApi()({ name: confirm.name }).current.put(
													{
														versionId: confirm.versionId,
													},
												),
											),
										);
								}}
							>
								{skillConfirm.kind === "delete"
									? m.delete()
									: m.skill_rollback()}
							</AlertDialogAction>
						</AlertDialogFooter>
					</AlertDialogContent>
				)}
			</AlertDialog>
			<AlertDialog
				open={!!mcpDelete}
				onOpenChange={(open) => {
					if (!open) setMcpDelete(undefined);
				}}
			>
				{mcpDelete && (
					<AlertDialogContent>
						<AlertDialogHeader>
							<AlertDialogTitle>{m.delete()}</AlertDialogTitle>
							<AlertDialogDescription>
								{m.connections_mcp_delete_confirm({ name: mcpDelete.name })}
							</AlertDialogDescription>
						</AlertDialogHeader>
						<AlertDialogFooter>
							<AlertDialogCancel>{m.cancel()}</AlertDialogCancel>
							<AlertDialogAction
								variant="destructive"
								disabled={!!mcpBusy}
								onClick={() => {
									const target = mcpDelete;
									setMcpDelete(undefined);
									void actMcp(`mcp-delete-${target.id}`, () =>
										ok(personalMcpApi()({ id: target.id }).delete()),
									);
								}}
							>
								{m.delete()}
							</AlertDialogAction>
						</AlertDialogFooter>
					</AlertDialogContent>
				)}
			</AlertDialog>
			<AlertDialog
				open={confirmingDisconnect}
				onOpenChange={(open) => setConfirmingDisconnect(open)}
			>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>{m.connections_disconnect()}</AlertDialogTitle>
						<AlertDialogDescription>
							{disconnectTarget?.description}
						</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel>{m.cancel()}</AlertDialogCancel>
						<AlertDialogAction
							variant="destructive"
							disabled={!!busy}
							onClick={() => {
								setConfirmingDisconnect(false);
								if (disconnectTarget) void disconnect(disconnectTarget.target);
							}}
						>
							{m.connections_disconnect()}
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</PageFrame>
	);
}
