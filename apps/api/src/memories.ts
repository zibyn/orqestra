import type { Conversations } from "@orqestra/conversations";
import {
	InvalidMemory,
	MAX_MEMORY_BODY,
	MAX_MEMORY_DESCRIPTION,
	MemoryNotFound,
	type MemoryService,
	memoryOn,
	setOn,
} from "@orqestra/memory";
import { Elysia, t } from "elysia";
import { z } from "zod";
import { unauthorized } from "./admin.ts";
import type { SignedIn } from "./app.ts";

const notFound = { errors: { path: { code: "not_found" as const } } };
const unavailable = { errors: { "": { code: "unavailable" as const } } };

/**
 * /api/memories: the signed-in User's own Memories, kept by the Memory Service, and their memory switch; nobody else's, Admins included.
 * Without a Memory Service (no MEMORY_URL or MEMORY_SECRET) the Memories are 503; the switch still works.
 */
export const memoryRoutes = (
	signedIn: SignedIn,
	conversations: Pick<Conversations, "list">,
	memoryService: MemoryService | undefined,
) =>
	new Elysia({ prefix: "/memories" }).use(signedIn).group("", (memories) =>
		memories
			// a derive, so a signed-out request is refused before its body is validated
			.derive(({ user, status }) =>
				user ? { userId: user.id } : status(401, unauthorized),
			)
			.put(
				"/on",
				async ({ userId, body, status }) => {
					await setOn(userId, body.on);
					return status(204);
				},
				{ body: t.Object({ on: t.Boolean() }) },
			)
			.group("", (service) =>
				service
					.derive(({ userId, status }) =>
						memoryService
							? { mine: memoryService.forUser(userId) }
							: status(503, unavailable),
					)
					.get("", async ({ userId, mine }) => {
						const [list, on, owned] = await Promise.all([
							mine.list(),
							memoryOn(userId),
							conversations.list(userId),
						]);
						// the sidebar's Conversations; a Firing's or a deleted one's is linked untitled
						const titles = new Map(owned.map((c) => [c.id, c.title]));
						return {
							// latest updated first
							memories: list
								.sort(
									(a, b) =>
										b.updatedAt.localeCompare(a.updatedAt) ||
										a.path.localeCompare(b.path),
								)
								.map((m) => ({
									path: m.path,
									description: m.description,
									body: m.body,
									source: m.source,
									updatedAt: m.updatedAt,
									// none when the User wrote it last, on this page
									conversation: m.conversationId
										? {
												id: m.conversationId,
												title: titles.get(m.conversationId) ?? null,
											}
										: null,
								})),
							on,
							limits: {
								description: MAX_MEMORY_DESCRIPTION,
								body: MAX_MEMORY_BODY,
							},
						};
					})
					// creates or replaces it, under the same limits as the Memory Tools
					.put(
						"",
						async ({ mine, body: { path, ...memory }, status }) => {
							try {
								await mine.update(path, memory);
								return status(204);
							} catch (e) {
								if (e instanceof InvalidMemory)
									return status(422, {
										errors: {
											"": { code: "invalid" as const, detail: e.message },
										},
									});
								if (e instanceof MemoryNotFound) return status(404, notFound);
								throw e;
							}
						},
						{
							body: z.object({
								path: z.string(),
								description: z.string(),
								body: z.string(),
								source: z.enum(["stated", "confirmed", "inferred"]).optional(),
							}),
						},
					)
					.delete("/:path", async ({ mine, params, status }) => {
						try {
							// Elysia leaves %2F encoded in a path parameter; a Memory's path is the whole segment, slashes included
							await mine.delete(params.path.replace(/%2f/gi, "/"));
							return status(204);
						} catch (e) {
							// such as a write of the Agent's landing meanwhile
							if (e instanceof InvalidMemory)
								return status(422, {
									errors: {
										"": { code: "invalid" as const, detail: e.message },
									},
								});
							if (e instanceof MemoryNotFound) return status(404, notFound);
							throw e;
						}
					})
					.delete("", async ({ mine, status }) => {
						await mine.deleteAll();
						return status(204);
					}),
			),
	);
