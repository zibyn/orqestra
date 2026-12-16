import { searchConversations } from "@orqestra/conversations";
import { searchWorkspace } from "@orqestra/workspaces";
import { Elysia } from "elysia";
import { z } from "zod";
import { signedInOnly } from "./admin.ts";
import type { SignedIn } from "./app.ts";

/** Global search: the caller's accessible Workspaces and Issues, and their own Conversations. */
export const searchRoutes = (signedIn: SignedIn) =>
	new Elysia()
		.use(signedIn)
		.derive(signedInOnly)
		.get(
			"/search",
			async ({ user, query }) => {
				const q = query.q.trim();
				const [workspace, conversations] = await Promise.all([
					searchWorkspace(user.id, q),
					searchConversations(user.id, q),
				]);
				return { ...workspace, conversations };
			},
			{
				query: z.object({
					q: z
						.string()
						.min(1)
						.max(100)
						.refine((value) => value.trim().length > 0),
				}),
			},
		);
