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
	deleteConnection,
	finishConnection,
	type McpServersLive,
	mcpServerId,
	type OrqestraReach,
	startConnection,
} from "@orqestra/mcp";
import { Elysia } from "elysia";
import { z } from "zod";
import { signedInOnly } from "./admin.ts";
import type { SignedIn } from "./app.ts";

const refused = (code: string) => ({ errors: { serverId: { code } } });

/**
 * /api/connections: the signed-in User's own Connections to per-User OAuth MCP Servers, and the two addresses authorization servers
 * know Orqestra by, under `orqestraUrl`: the callback, and the Client ID Metadata Document (served signed out). A Connection to an
 * Integration's own MCP Server is also the User's Integration Account there: made, it links the account; ended, it unlinks it.
 */
export const connectionRoutes = (
	signedIn: SignedIn,
	mcpServers: Pick<McpServersLive, "current">,
	agents: Pick<Agents, "userConnections">,
	{
		orqestraUrl,
		fetch,
		sources = served,
	}: OrqestraReach & { orqestraUrl: string; sources?: WorkSource[] },
) => {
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
				let { serverId, error } = user
					? await finishConnection(
							{
								userId: user.id,
								store: connectionStore,
								orqestraUrl,
								fetch,
								server: (id) =>
									mcpServers.current().then((c) => c.allMcpServers[id]),
							},
							new URL(request.url).searchParams,
						)
					: { error: "state_invalid" as const };
				if (user && serverId && !error) {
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
					const server = current.allMcpServers[serverId];
					if (server?.auth !== "oauth")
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
						server,
						store: connectionStore,
						orqestraUrl,
						fetch,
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
					// platform Connections only: a personal MCP Server's Connection is managed with the personal one
					const current = await mcpServers.current();
					const source = sources.find((s) => s.mcp && s.kind === serverId);
					if (!current.allMcpServers[serverId] && !source)
						return status(404, refused("not_found"));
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
