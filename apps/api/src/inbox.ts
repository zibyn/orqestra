import type { Conversations } from "@orqestra/conversations";
import {
	listAttention,
	listIssues,
	listMembers,
	listProjects,
	markAllAttentionRead,
	markAttentionRead,
	ProjectError,
} from "@orqestra/projects";
import { Elysia } from "elysia";
import { z } from "zod";
import { signedInOnly } from "./admin.ts";
import type { SignedIn } from "./app.ts";
import { projectErrorStatus } from "./threads.ts";

const reason = z.enum([
	"mention",
	"reply",
	"assigned",
	"question",
	"run_failed",
	"thread_invite",
]);
const unread = z.enum(["true", "false"]).transform((value) => value === "true");
const limit = z.coerce.number().int().positive().max(100).optional();
const filter = z.object({
	projectId: z.uuid().optional(),
	reason: reason.optional(),
});

/** One User's Attention, and the aggregate of the Issues and Threads they are in. */
export const inboxRoutes = (signedIn: SignedIn, conversations: Conversations) =>
	new Elysia()
		.use(signedIn)
		.derive(signedInOnly)
		.onError(({ error, status }) => {
			if (!(error instanceof ProjectError)) return;
			return status(projectErrorStatus(error), {
				errors: { [error.field]: { code: error.code } },
			});
		})
		.get("/inbox", ({ user, query }) => listAttention(user.id, query), {
			query: z.object({
				projectId: z.uuid().optional(),
				reason: reason.optional(),
				unread: unread.optional(),
				cursor: z.string().optional(),
				limit,
			}),
		})
		.post(
			"/inbox/read-all",
			async ({ user, query }) => ({
				marked: await markAllAttentionRead(user.id, query),
			}),
			{ query: filter },
		)
		.post(
			"/inbox/:id/read",
			async ({ user, params }) => {
				const row = await markAttentionRead(user.id, params.id);
				if (!row)
					throw new ProjectError("Attention not found", "id", "not_found");
				return row;
			},
			{ params: z.object({ id: z.uuid() }) },
		)
		.get(
			"/my-work",
			async ({ user, query }) => {
				const projects = (await listProjects(user.id)).filter(
					(project) => !query.projectId || project.id === query.projectId,
				);
				if (query.projectId && !projects.length)
					throw new ProjectError("Project not found", "project", "not_found");
				const items: ({
					kind: "issue" | "thread" | "agent_thread";
					id: string;
					updatedAt: Date;
				} & Record<string, unknown>)[] = [];
				for (const project of projects) {
					const page = await listIssues("user", user.id, project.id, {
						participantKind: "user",
						participantId: user.id,
						limit: 100,
					});
					for (const issue of page.issues)
						items.push({
							kind: "issue",
							...issue,
							projectName: project.name,
						});
					const agents = (await listMembers(project.id)).filter(
						(member) =>
							member.actorKind === "agent" && member.sponsorUserId === user.id,
					);
					const sponsored = new Set(agents.map((agent) => agent.actorId));
					// a project Thread has no participant rows, so "mine" also means created or written in
					const threads = await conversations.listThreads(
						"user",
						user.id,
						project.id,
						{
							involvingKind: "user",
							involvingId: user.id,
							limit: 100,
						},
					);
					const inThreads = new Set<string>();
					for (const thread of threads.items) {
						// a Thread run by the User's Agent is listed under My Agents' Threads instead
						if (thread.agentId && sponsored.has(thread.agentId)) continue;
						inThreads.add(thread.id);
						items.push({
							kind: "thread",
							...thread,
							projectId: project.id,
							projectName: project.name,
						});
					}
					for (const agent of agents) {
						const owned = await conversations.listThreads(
							"user",
							user.id,
							project.id,
							{
								agentId: agent.actorId,
								limit: 100,
							},
						);
						for (const thread of owned.items)
							if (!inThreads.has(thread.id))
								items.push({
									kind: "agent_thread",
									...thread,
									projectId: project.id,
									projectName: project.name,
								});
					}
				}
				items.sort(
					(a, b) =>
						b.updatedAt.getTime() - a.updatedAt.getTime() ||
						a.id.localeCompare(b.id),
				);
				const offset = decodeCursor(query.cursor);
				const pageSize = query.limit ?? 50;
				const page = items.slice(offset, offset + pageSize);
				return {
					items: page,
					next:
						offset + page.length < items.length
							? encodeCursor(offset + page.length)
							: undefined,
				};
			},
			{
				query: z.object({
					projectId: z.uuid().optional(),
					cursor: z.string().optional(),
					limit,
				}),
			},
		);

/** An offset into the merged My Work list, opaque to the browser. */
const encodeCursor = (offset: number) =>
	Buffer.from(JSON.stringify({ offset })).toString("base64url");

function decodeCursor(cursor: string | undefined) {
	if (!cursor) return 0;
	try {
		const parsed: unknown = JSON.parse(
			Buffer.from(cursor, "base64url").toString(),
		);
		if (typeof parsed !== "object" || parsed === null) return 0;
		const { offset } = parsed as { offset?: unknown };
		return typeof offset === "number" && Number.isInteger(offset) && offset >= 0
			? offset
			: 0;
	} catch {
		return 0;
	}
}
