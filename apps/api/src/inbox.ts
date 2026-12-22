import type { Conversations } from "@orqestra/conversations";
import {
	ATTENTION_REASONS,
	WORK_CATEGORIES,
	WORK_KIND_FILTERS,
} from "@orqestra/db/schema";
import {
	listAttention,
	listWork,
	markAllAttentionRead,
	markAttentionRead,
	WorkspaceError,
} from "@orqestra/workspaces";
import { Elysia } from "elysia";
import { z } from "zod";
import { workspaceErrorStatus } from "./activity.ts";
import { signedInOnly } from "./admin.ts";
import type { SignedIn } from "./app.ts";

const reason = z.enum(ATTENTION_REASONS);
const unread = z.enum(["true", "false"]).transform((value) => value === "true");
const limit = z.coerce.number().int().positive().max(100).optional();
const workKind = z.enum(WORK_KIND_FILTERS);
const workCategory = z.enum(WORK_CATEGORIES);
const filter = z.object({
	workspaceId: z.uuid().optional(),
	reason: reason.optional(),
});

/** One User's Attention, and the aggregate of the Issues they are in. */
export const inboxRoutes = (
	signedIn: SignedIn,
	_conversations: Conversations,
) =>
	new Elysia()
		.use(signedIn)
		.derive(signedInOnly)
		.onError(({ error, status }) => {
			if (!(error instanceof WorkspaceError)) return;
			return status(workspaceErrorStatus(error), {
				errors: { [error.field]: { code: error.code } },
			});
		})
		/** The shared Work query behind the Workbench, My Work and Inbox. */
		.get("/work", ({ user, query }) => listWork(user.id, query), {
			query: z.object({
				workspaceId: z.uuid().optional(),
				scope: z.enum(["mine", "workspace"]).optional(),
				category: workCategory.optional(),
				kind: workKind.optional(),
				reason: z.string().optional(),
				group: z.enum(["priority", "other"]).optional(),
				unread: unread.optional(),
				cursor: z.string().optional(),
				limit,
			}),
		})
		.get("/inbox", ({ user, query }) => listAttention(user.id, query), {
			query: z.object({
				workspaceId: z.uuid().optional(),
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
					throw new WorkspaceError("Attention not found", "id", "not_found");
				return row;
			},
			{ params: z.object({ id: z.uuid() }) },
		);
