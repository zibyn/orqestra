import type { Conversations } from "@orqestra/conversations";
import {
	callbackUrl,
	type McpServersLive,
	mcpServerEnabledInput,
	mcpServerId,
	mcpServerInput,
	type OrqestraReach,
	type PersonalMcpSaveErrors,
	type PersonalMcpServers,
	personalMcpServerCheckInput,
	personalMcpServerEditInput,
	personalMcpServerEnabledInput,
	personalMcpServerInput,
} from "@orqestra/mcp";
import { Elysia, status } from "elysia";
import { z } from "zod";
import { adminOnly, signedInOnly } from "./admin.ts";
import type { SignedIn } from "./app.ts";
import { type SaveErrors, saved } from "./saved.ts";

// MCP Servers, edited by Admins in /console/mcp. Header values only go in. One an Integration keeps is listed, but editing, disabling or
// deleting it answers 409 `managed`.

const managed = () =>
	status(409, { errors: { id: { code: "managed" as const } } });

const notFound = () =>
	status(404, { errors: { id: { code: "not_found" as const } } });

const personalSaved = <R extends { errors: PersonalMcpSaveErrors }>(
	result: R,
) => {
	if (result.errors.id?.code === "not_found") return status(404, result);
	if (result.errors.server?.code === "rate_limited") return status(429, result);
	if (result.errors.server?.code === "revoke_failed")
		return status(502, result);
	return saved(result as R & { errors: SaveErrors });
};
export const mcpServers = (
	signedIn: SignedIn,
	mcpServers: McpServersLive,
	conversations: Pick<Conversations, "deleteMcpServer">,
	/** Where the callback names Orqestra, and what the test and revocations reach servers with. */
	reach: OrqestraReach & { orqestraUrl: string },
) =>
	new Elysia({ prefix: "/mcp-servers" })
		.use(signedIn)
		.derive(adminOnly)
		.get("/", () => mcpServers.list())
		// where authorization servers send Users back to, for an Admin registering Orqestra with one
		.get("/callback-url", () => ({ url: callbackUrl(reach.orqestraUrl) }))
		// once saved, with the connection test's result
		.post(
			"/",
			async ({ body }) => {
				const result = await mcpServers.save(body, reach);
				return result.errors.id?.code === "managed" ? managed() : saved(result);
			},
			{ body: mcpServerInput },
		)
		.put(
			"/enabled",
			async ({ body }) => {
				if (!(await mcpServers.existsPlatform(body.id))) return notFound();
				if (await mcpServers.managed(body.id)) return managed();
				await mcpServers.setEnabled(body.id, body.enabled);
			},
			{ body: mcpServerEnabledInput },
		)
		// Also cancels its Background Calls, ends its Connections and removes it from every Agent Definition
		.delete(
			"/:id",
			async ({ params }) => {
				if (!(await mcpServers.existsPlatform(params.id))) return notFound();
				if (await mcpServers.managed(params.id)) return managed();
				await conversations.deleteMcpServer(params.id);
			},
			{ params: z.object({ id: mcpServerId }) },
		);

/** A signed-in User's own personal MCP Servers; always within their owner from the session. */
export const personalMcpServerRoutes = (
	signedIn: SignedIn,
	personal: PersonalMcpServers,
	reach: OrqestraReach,
) =>
	new Elysia({ prefix: "/personal-mcp-servers" })
		.use(signedIn)
		.derive(signedInOnly)
		.get("", ({ user }) => personal.list(user.id))
		// the platform MCP directory as ordinary Users see it, read-only and always platform-owned
		.get("/platform", () => personal.platform())
		.post(
			"/check",
			async ({ user, body }) => {
				const result = await personal.checkUrl(user.id, body, reach);
				return "errors" in result ? personalSaved(result) : result;
			},
			{ body: personalMcpServerCheckInput },
		)
		.post(
			"",
			async ({ user, body }) =>
				personalSaved(await personal.create(user.id, body, reach)),
			{ body: personalMcpServerInput },
		)
		.put(
			"/:id",
			async ({ user, params, body }) =>
				personalSaved(await personal.update(user.id, params.id, body, reach)),
			{
				params: z.object({ id: z.string().min(1) }),
				body: personalMcpServerEditInput,
			},
		)
		.put(
			"/:id/operations",
			async ({ user, params, body }) =>
				personalSaved(
					await personal.selectOperations(user.id, params.id, body.operations),
				),
			{
				params: z.object({ id: z.string().min(1) }),
				body: z.object({
					operations: z.array(z.string().min(1).max(500)).max(500),
				}),
			},
		)
		.put(
			"/:id/enabled",
			async ({ user, params, body, status }) => {
				if (!(await personal.setEnabled(user.id, params.id, body.enabled)))
					return status(404, { errors: { id: { code: "not_found" } } });
			},
			{
				params: z.object({ id: z.string().min(1) }),
				body: personalMcpServerEnabledInput,
			},
		)
		.post(
			"/:id/check",
			async ({ user, params, status }) => {
				const result = await personal.check(user.id, params.id, reach);
				if (result.errors.id?.code === "server_disabled")
					return status(409, {
						errors: { id: { code: "server_disabled" } },
					});
				return personalSaved(result);
			},
			{ params: z.object({ id: z.string().min(1) }) },
		)
		.delete(
			"/:id",
			async ({ user, params, status }) => {
				const result = await personal.remove(user.id, params.id);
				if (!result.removed)
					return status(404, { errors: { id: { code: "not_found" } } });
				if (!result.revoked)
					return status(502, {
						errors: { server: { code: "revoke_failed" } },
					});
			},
			{ params: z.object({ id: z.string().min(1) }) },
		);
