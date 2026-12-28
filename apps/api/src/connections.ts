import type { Agents } from "@orqestra/agents/live";
import {
	accountOf,
	linkByConnection,
	unlinkAccount,
	type WorkSource,
} from "@orqestra/integrations";
import { sources as served } from "@orqestra/integrations/sources";
import {
	clientMetadataDocument,
	connectionStatus,
	connectionStore,
	controlledFetch,
	deleteConnection,
	deletePersonalConnection,
	finishConnection,
	type McpServersLive,
	mcpServerId,
	type OrqestraReach,
	type PersonalMcpServers,
	startConnection,
} from "@orqestra/mcp";
import { Elysia } from "elysia";
import { z } from "zod";
import { signedInOnly } from "./admin.ts";
import type { SignedIn } from "./app.ts";

const refused = (code: string) => ({ errors: { serverId: { code } } });

/**
 * /api/connections: the signed-in User's own Connections to per-User OAuth MCP Servers, platform ones and their own personal ones
 * (found by owner and immutable id, never through the global snapshot), and the two addresses authorization servers know Orqestra
 * by, under `orqestraUrl`: the callback, and the Client ID Metadata Document (served signed out). A Connection to an Integration's
 * own MCP Server is also the User's Integration Account there: made, it links the account; ended, it unlinks it.
 */
export const connectionRoutes = (
	signedIn: SignedIn,
	mcpServers: Pick<McpServersLive, "current">,
	agents: Pick<Agents, "userConnections">,
	{
		orqestraUrl,
		fetch,
		lookup,
		sources = served,
		personal,
	}: OrqestraReach & {
		orqestraUrl: string;
		sources?: WorkSource[];
		personal: Pick<PersonalMcpServers, "oauthServer" | "syncOAuth">;
	},
) => {
	const personalFetch = () => controlledFetch({ fetch, lookup });
	// a Connection through a WorkSource's own OAuth client also proves its Integration Account, so the User authorizes once
	async function linkAccounts(userId: string, serverId: string) {
		const clientId = (await mcpServers.current()).allMcpServers[serverId]
			?.oauthClient?.client_id;
		const accessToken = (await connectionStore.connection(userId, serverId))
			?.tokens?.access_token;
		if (!clientId || !accessToken) return;
		for (const source of sources)
			await linkByConnection(source, userId, { clientId, accessToken }, fetch);
	}
	return (
		new Elysia({ prefix: "/connections" })
			.get("/client-metadata.json", () => clientMetadataDocument(orqestraUrl))
			.use(signedIn)
			// the popup lands here from the authorization server, then on the Connections page, which tells its opener
			.get("/callback", async ({ user, request, redirect }) => {
				const current = await mcpServers.current();
				let { serverId, error } = user
					? await finishConnection(
							{
								userId: user.id,
								store: connectionStore,
								orqestraUrl,
								fetch,
								server: async (id) => {
									const platform = current.allMcpServers[id];
									if (platform) return platform;
									const owned = await personal.oauthServer(user.id, id);
									return owned?.auth === "oauth"
										? {
												url: owned.url,
												headers: {},
												configKey: owned.configKey,
												fetch: personalFetch(),
											}
										: undefined;
								},
							},
							new URL(request.url).searchParams,
						)
					: { error: "state_invalid" as const };
				const platform = serverId ? current.allMcpServers[serverId] : undefined;
				if (user && serverId && !error && platform) {
					const linked = await linkAccounts(user.id, serverId).then(
						() => true,
						(cause) => {
							console.error(`Linking accounts by ${serverId} failed`, cause);
							return false;
						},
					);
					// an Integration's own Server is connected only with its account linked: the User connects again
					if (!linked && sources.some((s) => s.mcp && s.kind === serverId)) {
						await deleteConnection(user.id, serverId, { fetch });
						error = "failed";
					}
				}
				if (user && serverId && !error && !platform) {
					// a personal OAuth Server is never an Integration account: read the Tools this account actually sees
					await personal
						.syncOAuth(user.id, serverId, { fetch, lookup })
						.catch((cause) =>
							console.error(
								`Reading the personal MCP Server "${serverId}" Tools failed`,
								cause,
							),
						);
				}
				const to = new URLSearchParams(
					error ? { error } : { connected: serverId ?? "" },
				);
				return redirect(`/connections?${to}`, 302);
			})
			.derive(signedInOnly)
			.get("/", ({ user }) => agents.userConnections(user.id))
			// the authorization URL, for the User to open in a popup
			.post(
				"/:serverId",
				async ({ user, params: { serverId }, status }) => {
					const current = await mcpServers.current();
					const platform = current.allMcpServers[serverId];
					if (platform) {
						if (platform.auth !== "oauth")
							return status(404, refused("not_found"));
						if (!current.mcpServers[serverId])
							return status(409, refused("server_disabled"));
						// one per User and server: switching accounts is disconnecting first
						const connection = await connectionStore.connection(
							user.id,
							serverId,
						);
						if (connection && connectionStatus(connection) === "connected")
							return status(409, refused("connection_exists"));
						const started = await startConnection({
							userId: user.id,
							serverId,
							server: platform,
							store: connectionStore,
							orqestraUrl,
							fetch,
						});
						if ("url" in started) return started;
						return status(
							started.error === "oauth_client_required" ? 422 : 502,
							{
								errors: {
									serverId: { code: started.error, detail: started.detail },
								},
							},
						);
					}
					const owned = await personal.oauthServer(user.id, serverId);
					if (owned?.auth !== "oauth") return status(404, refused("not_found"));
					if (!owned.enabled) return status(409, refused("server_disabled"));
					const connection = await connectionStore.connection(
						user.id,
						serverId,
					);
					if (
						connection &&
						connectionStatus(connection) === "connected" &&
						connection.configKey === owned.configKey
					)
						return status(409, refused("connection_exists"));
					const started = await startConnection({
						userId: user.id,
						serverId,
						server: { url: owned.url, headers: {} },
						store: connectionStore,
						orqestraUrl,
						fetch: personalFetch(),
						configKey: owned.configKey,
					});
					if ("url" in started) return started;
					return status(started.error === "oauth_client_required" ? 422 : 502, {
						errors: {
							serverId: { code: started.error, detail: started.detail },
						},
					});
				},
				{ params: z.object({ serverId: mcpServerId }) },
			)
			// only the User's own, revoked as far as the authorization server lets it; and the account it linked, if any
			.delete(
				"/:serverId",
				async ({ user, params: { serverId }, status }) => {
					const current = await mcpServers.current();
					const source = sources.find((s) => s.mcp && s.kind === serverId);
					if (!current.allMcpServers[serverId] && !source) {
						// personal OAuth Servers: only the owner's own Connection, deleted locally first and revoked through policy
						if (!(await personal.oauthServer(user.id, serverId)))
							return status(404, refused("not_found"));
						const result = await deletePersonalConnection(user.id, serverId, {
							fetch,
							lookup,
						});
						if (!result.deleted) return status(404, refused("not_found"));
						if (!result.revoked) return status(502, refused("revoke_failed"));
						return;
					}
					const linked = source && (await accountOf(source, user.id));
					if (source) await unlinkAccount(source, user.id);
					if (
						!(await deleteConnection(user.id, serverId, { fetch })) &&
						!linked
					)
						return status(404, refused("not_found"));
				},
				{ params: z.object({ serverId: mcpServerId }) },
			)
	);
};
