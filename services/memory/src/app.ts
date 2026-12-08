import { Elysia, t } from "elysia";
import {
	allows,
	type ChangeResult,
	type Claims,
	type ConflictResult,
	type Scope,
	verifyToken,
} from "./contract.ts";
import { memoryMcp, wire } from "./mcp.ts";
import { createSearch } from "./search.ts";
import {
	type Change,
	type Conflict,
	createStore,
	InvalidMemory,
	MemoryNotFound,
	type Who,
} from "./store.ts";
import { createViews, UnknownRev } from "./views.ts";

/** Tokens of the Memory Index when the caller names no budget. */
const INDEX_BUDGET = 2000;
// a body-less 204: Elysia's status(204) sends an empty string, which Node's Response refuses
const noContent = () => new Response(null, { status: 204 });

const bearer = (header: string | null | undefined) =>
	/^Bearer (\S+)$/i.exec(header ?? "")?.[1];

/** The Memory path a `/v1/memories/*` URL names: Elysia leaves the wildcard encoded. */
const pathOf = (encoded: string) => {
	try {
		return decodeURIComponent(encoded);
	} catch {
		throw new InvalidMemory("The path in the URL is not well encoded.");
	}
};

/**
 * The Memory Service: HTTP `/v1/*` for the platform and the Memory Tools over MCP at `/mcp`, each Users' Memories under `dataDir`,
 * every request authorized by a token signed with `secret`.
 */
export function createMemoryService({
	dataDir,
	secret,
}: {
	dataDir: string;
	secret: string;
}) {
	if (!secret) throw new Error("The Memory Service needs a secret.");
	const store = createStore({ dataDir });
	const views = createViews(store);
	const search = createSearch(store);
	const mcp = memoryMcp({ store, views, search });

	/** The token's claims when they allow `scope`; otherwise 401 (no valid token) or 403 (one of a lesser scope). */
	const authorize = async (request: Request, scope: Scope) => {
		const token = bearer(request.headers.get("authorization"));
		const claims = token && (await verifyToken(secret, token));
		if (!claims) return 401;
		return allows(claims.scope, scope) ? claims : 403;
	};
	const refuse = {
		401: { error: "unauthorized" },
		403: { error: "forbidden" },
	} as const;
	const user = (claims: Claims): Who => ({
		userId: claims.sub,
		actor: "user",
		conversationId: claims.conv,
	});
	const changed = (result: Change | Conflict) =>
		"conflict" in result
			? Response.json(
					{
						conflict: true,
						rev: result.rev,
						...(result.current && { current: wire(result.current) }),
					} satisfies ConflictResult,
					{ status: 409 },
				)
			: Response.json(result satisfies ChangeResult);

	return (
		new Elysia()
			.macro({
				scope: (scope: Scope) => ({
					resolve: async ({ request, status }) => {
						const claims = await authorize(request, scope);
						if (typeof claims === "number")
							return status(claims, refuse[claims]);
						return { claims };
					},
				}),
			})
			.error({ InvalidMemory, MemoryNotFound, UnknownRev })
			.onError(({ code, error, status }) => {
				if (code === "InvalidMemory")
					return status(422, { error: "invalid", message: error.message });
				if (code === "MemoryNotFound")
					return status(404, { error: "not_found", message: error.message });
				if (code === "UnknownRev")
					return status(410, { error: "unknown_rev", message: error.message });
			})
			.get("/healthz", () => "ok")
			// the SDK answers GET and DELETE, sessions' methods, with 405: there are no sessions
			.all(
				"/mcp",
				async ({ request, status }) => {
					const claims = await authorize(request, "read");
					if (typeof claims === "number") return status(claims, refuse[claims]);
					return mcp.fetch(request, {
						authInfo: {
							token: bearer(request.headers.get("authorization")) as string,
							clientId: claims.sub,
							scopes: [claims.scope],
							expiresAt: claims.exp,
							extra: { claims },
						},
					});
				},
				{ parse: "none" },
			)
			.group("/v1", (v1) =>
				v1
					.get(
						"/index",
						({ claims, query }) =>
							views.index(
								claims.sub,
								query.budget === undefined
									? INDEX_BUDGET
									: Number(query.budget),
							),
						{
							scope: "read",
							query: t.Object({
								// a string, as a number in a query becomes a union exact-mirror warns about
								budget: t.Optional(t.String({ pattern: "^[0-9]+$" })),
							}),
						},
					)
					.get(
						"/changes",
						({ claims, query }) => views.changes(claims.sub, query.since),
						{ scope: "read", query: t.Object({ since: t.String() }) },
					)
					.get(
						"/memories",
						async ({ claims }) => {
							const { rev, memories } = await store.snapshot(claims.sub);
							return { rev, memories: memories.map(wire) };
						},
						{ scope: "manage" },
					)
					// the User's own write replaces the Memory as it is now
					.put(
						"/memories/*",
						async ({ claims, params, body }) =>
							changed(
								await store.write(
									user(claims),
									pathOf(params["*"]),
									{
										description: body.description,
										body: body.body,
										source: body.source ?? "stated",
									},
									await store.rev(claims.sub),
								),
							),
						{
							scope: "manage",
							body: t.Object({
								description: t.String(),
								body: t.String(),
								source: t.Optional(
									t.UnionEnum(["stated", "confirmed", "inferred"]),
								),
							}),
						},
					)
					.delete(
						"/memories/*",
						async ({ claims, params }) =>
							changed(
								await store.delete(
									user(claims),
									pathOf(params["*"]),
									await store.rev(claims.sub),
								),
							),
						{ scope: "manage" },
					)
					.delete(
						"/memories",
						async ({ claims }) => {
							await store.deleteAll(claims.sub);
							return noContent();
						},
						{ scope: "manage" },
					)
					.post(
						"/undo",
						async ({ claims, body, status }) => {
							const refused = await store.undo(claims.sub, body.change);
							if (refused === "not_found")
								return status(404, { error: refused });
							if (refused) return status(409, { error: refused });
							return noContent();
						},
						{ scope: "manage", body: t.Object({ change: t.String() }) },
					),
			)
	);
}
