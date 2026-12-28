import { type Agents, agentInput } from "@orqestra/agents/live";
import { agentId } from "@orqestra/agents/shared";
import type { Conversations } from "@orqestra/conversations";
import { listAgentMembers } from "@orqestra/workspaces";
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
		.post("/personal", ({ body }) => agents.enablePersonal(body.ids), {
			body: z.object({ ids: z.array(z.string().min(1)) }),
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

/** The signed-in User's visible Workspace Agent sessions and Agent Members; read-only. */
export const agentRuns = (
	signedIn: SignedIn,
	conversations: Conversations,
	agents: Pick<Agents, "current">,
) =>
	new Elysia({ prefix: "/agents" })
		.use(signedIn)
		.derive(signedInOnly)
		.get("/members", async ({ user }) => {
			const [rows, summaries, current] = await Promise.all([
				listAgentMembers(user.id),
				conversations.summarizeAgentRuns(user.id),
				agents.current(),
			]);
			const definitions = new Map(
				current.agents.map((definition) => [definition.id, definition]),
			);
			const summaryOf = new Map(
				summaries.map((summary) => [
					`${summary.workspaceId}:${summary.agentId}`,
					summary,
				]),
			);
			// keep the Workspaces' order from the roster query; within a Workspace, sort by Agent name
			const workspaces = new Map<string, number>();
			for (const row of rows)
				if (!workspaces.has(row.workspaceId))
					workspaces.set(row.workspaceId, workspaces.size);
			return rows
				.map((row) => {
					const definition = definitions.get(row.agentId);
					const summary = summaryOf.get(`${row.workspaceId}:${row.agentId}`);
					return {
						...row,
						agentName: definition?.name ?? row.agentId,
						agentDescription: definition?.description ?? "",
						status: summary?.status ?? "idle",
						activeCount: summary?.activeCount ?? 0,
						totalCount: summary?.totalCount ?? 0,
					};
				})
				.sort(
					(a, b) =>
						(workspaces.get(a.workspaceId) ?? 0) -
							(workspaces.get(b.workspaceId) ?? 0) ||
						a.agentName.localeCompare(b.agentName) ||
						a.agentId.localeCompare(b.agentId),
				);
		})
		.get(
			"/runs",
			({ user, query }) => conversations.listAgentRuns(user.id, query),
			{
				query: z.object({
					workspaceId: z.uuid().optional(),
					agentId: z.string().min(1).optional(),
					status: runStatus.optional(),
					cursor: z.string().optional(),
					limit: z.coerce.number().int().positive().max(100).optional(),
				}),
			},
		);
