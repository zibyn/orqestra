import { useQueryClient } from "@tanstack/react-query";
import {
	createFileRoute,
	getRouteApi,
	useRouter,
} from "@tanstack/react-router";
import {
	CheckCircle2Icon,
	CircleDashedIcon,
	ExternalLinkIcon,
	LinkIcon,
	PlugIcon,
	TriangleAlertIcon,
} from "lucide-react";
import { useEffect, useState } from "react";
import { Item, ItemList } from "#/components/ConsolePage";
import { PageFrame } from "#/components/PageFrame";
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
import { useTimeZone } from "#/hooks/use-time-zone";
import { api, ok } from "#/lib/api";
import { errorText } from "#/lib/save-errors";
import { m } from "#/paraglide/messages";
import { getLocale } from "#/paraglide/runtime";

/** Whom a private link the app sent links, as the User confirms it; `invalid` once it is expired or forged. */
const linkInfo = async (link: string) => {
	const { data } = await api().api.integrations.link.get({ query: { link } });
	return data ?? { invalid: true as const };
};

const getConnections = async (link?: string) => {
	const [rows, integrations, pending] = await Promise.all([
		ok(api().api.connections.get()),
		ok(api().api.integrations.get()),
		link ? linkInfo(link) : undefined,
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
	};
};

type Search = {
	connected?: string;
	linked?: string;
	error?: string;
	/** A private link the app sent, opened here: linked only once the User confirms it, since a mail's link scanner opens it first. */
	link?: string;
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
	const { rows, integrations, pending } = Route.useLoaderData();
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
			setError(errorText(e));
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

	return (
		<PageFrame
			title={m.connections_page()}
			description={m.connections_page_hint()}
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
