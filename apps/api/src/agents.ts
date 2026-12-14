import { type Agents, agentInput } from "@orqestra/agents/live";
import { agentId } from "@orqestra/agents/shared";
import type { Conversations } from "@orqestra/conversations";
import { Elysia } from "elysia";
import { z } from "zod";
import { adminOnly, signedInOnly } from "./admin.ts";
import type { SignedIn } from "./app.ts";
import { saved } from "./saved.ts";

// Agent Definitions, edited by Admins in /console/agents.
export const agents = (signedIn: SignedIn, agents: Agents) =>
	new Elysia({ prefix: "/agents" })
		.use(signedIn)
		.derive(adminOnly)
		.get("/", () => agents.list())
		// field errors by path (`name`, `thinking.default`, …)
		.post("/", async ({ body }) => saved(await agents.save(body)), {
			body: agentInput,
		})
		// Its Conversations become read-only; Runs already using it finish
		.delete(
			"/:id",
			async ({ params }) => {
				await agents.delete(params.id);
			},
			{ params: z.object({ id: agentId }) },
		);

const runStatus = z.enum(["running", "waiting", "failed", "idle"]);

/** The signed-in User's visible Project Agent sessions; read-only over existing Conversation fields. */
export const agentRuns = (signedIn: SignedIn, conversations: Conversations) =>
	new Elysia({ prefix: "/agents" })
		.use(signedIn)
		.derive(signedInOnly)
		.get(
			"/runs",
			({ user, query }) => conversations.listAgentRuns(user.id, query),
			{
				query: z.object({
					projectId: z.uuid().optional(),
					agentId: z.string().min(1).optional(),
					status: runStatus.optional(),
					cursor: z.string().optional(),
					limit: z.coerce.number().int().positive().max(100).optional(),
				}),
			},
		);
