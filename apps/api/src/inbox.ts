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
import { projectErrorStatus } from "./activity.ts";
import { signedInOnly } from "./admin.ts";
import type { SignedIn } from "./app.ts";

const reason = z.enum([
	"mention",
	"reply",
	"assigned",
	"question",
	"run_failed",
]);
const unread = z.enum(["true", "false"]).transform((value) => value === "true");
const limit = z.coerce.number().int().positive().max(100).optional();
const filter = z.object({
	projectId: z.uuid().optional(),
	reason: reason.optional(),
});

type MyWorkRole = "leading" | "participating" | "created" | "sponsored";

const MY_WORK_ROLES: MyWorkRole[] = [
	"leading",
	"participating",
	"created",
	"sponsored",
];

/** One User's Attention, and the aggregate of the Issues they are in. */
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
					kind: "issue";
					id: string;
					updatedAt: Date;
					roles: MyWorkRole[];
				} & Record<string, unknown>)[] = [];
				for (const project of projects) {
					const members = await listMembers(project.id);
					const sponsoredAgentIds = new Set(
						members
							.filter(
								(member) =>
									member.actorKind === "agent" &&
									member.sponsorUserId === user.id,
							)
							.map((member) => member.actorId),
					);
					let cursor: string | undefined;
					for (;;) {
						const page = await listIssues("user", user.id, project.id, {
							limit: 100,
							...(cursor ? { cursor } : {}),
						});
						for (const issue of page.issues) {
							const sponsored = sponsoredAgentIds.size
								? await sponsoredByAgent(
										conversations,
										user.id,
										project.id,
										issue,
										sponsoredAgentIds,
									)
								: false;
							const signals: Record<MyWorkRole, boolean> = {
								leading: issue.leadUserId === user.id,
								participating: issue.participants.some(
									(participant) =>
										participant.actorKind === "user" &&
										participant.actorId === user.id,
								),
								created:
									issue.createdByKind === "user" &&
									issue.createdById === user.id,
								sponsored,
							};
							const roles = MY_WORK_ROLES.filter((role) => signals[role]);
							if (!roles.length) continue;
							items.push({
								kind: "issue",
								...issue,
								projectName: project.name,
								roles,
							});
						}
						if (!page.next) break;
						cursor = page.next;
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

/** Whether an Issue a User's sponsored Agent takes part in: as creator, Participant, assigned Agent or comment Author. */
async function sponsoredByAgent(
	conversations: Conversations,
	userId: string,
	projectId: string,
	issue: {
		id: string;
		createdByKind: "user" | "agent";
		createdById: string;
		participants: {
			actorKind: "user" | "agent";
			actorId: string;
		}[];
	},
	agentIds: Set<string>,
) {
	if (issue.createdByKind === "agent" && agentIds.has(issue.createdById))
		return true;
	if (
		issue.participants.some(
			(participant) =>
				participant.actorKind === "agent" && agentIds.has(participant.actorId),
		)
	)
		return true;
	let cursor: string | undefined;
	for (;;) {
		const page = await conversations.listIssueComments(
			"user",
			userId,
			projectId,
			issue.id,
			{ limit: 100, ...(cursor ? { cursor } : {}) },
		);
		if (page.agent && agentIds.has(page.agent.id)) return true;
		if (
			page.comments.some(
				(comment) =>
					comment.authorKind === "agent" &&
					comment.authorId !== null &&
					agentIds.has(comment.authorId),
			)
		)
			return true;
		if (!page.next) return false;
		cursor = page.next;
	}
}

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
