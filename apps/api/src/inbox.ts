import type { Conversations } from "@orqestra/conversations";
import { db } from "@orqestra/db";
import {
	listAttention,
	listWorkspaces,
	markAllAttentionRead,
	markAttentionRead,
	WorkspaceError,
} from "@orqestra/workspaces";
import { Elysia } from "elysia";
import { z } from "zod";
import { workspaceErrorStatus } from "./activity.ts";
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
	workspaceId: z.uuid().optional(),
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
		)
		.get(
			"/my-work",
			async ({ user, query }) => {
				const workspaces = (await listWorkspaces(user.id)).filter(
					(workspace) =>
						!query.workspaceId || workspace.id === query.workspaceId,
				);
				if (query.workspaceId && !workspaces.length)
					throw new WorkspaceError(
						"Workspace not found",
						"workspace",
						"not_found",
					);
				const workspaceIds = workspaces.map((workspace) => workspace.id);
				if (!workspaceIds.length)
					return {
						items: [],
						counts: {
							leading: 0,
							participating: 0,
							created: 0,
							sponsored: 0,
						} satisfies Record<MyWorkRole, number>,
					};
				const offset = decodeCursor(query.cursor);
				const pageSize = query.limit ?? 50;
				const [countsResult, rowsResult] = await Promise.all([
					db.$client.query<Record<MyWorkRole, number>>(ROLE_COUNTS_SQL, [
						user.id,
						workspaceIds,
					]),
					db.$client.query<MyWorkRow>(MY_WORK_SQL, [
						user.id,
						workspaceIds,
						pageSize + 1,
						offset,
					]),
				]);
				const counts = countsResult.rows[0] ?? {
					leading: 0,
					participating: 0,
					created: 0,
					sponsored: 0,
				};
				const rows = rowsResult.rows;
				const page = rows.slice(0, pageSize);
				const ids = page.map((row) => row.id);
				const participantsByIssue = new Map<
					string,
					{
						actorKind: "user" | "agent";
						actorId: string;
						addedByKind: "user" | "agent";
						addedById: string;
						createdAt: Date;
						name: string | null;
						email: string | null;
						description: string | null;
					}[]
				>();
				const linkCountByIssue = new Map<string, number>();
				const subIssueCountsByParent = new Map<
					string,
					{ total: number; done: number }
				>();
				if (ids.length) {
					const [participantsResult, linksResult, subIssuesResult] =
						await Promise.all([
							db.$client.query<{
								issueId: string;
								actorKind: "user" | "agent";
								actorId: string;
								addedByKind: "user" | "agent";
								addedById: string;
								createdAt: Date;
								name: string | null;
								email: string | null;
								description: string | null;
							}>(PARTICIPANTS_SQL, [ids]),
							db.$client.query<{ issueId: string; count: number }>(
								LINK_COUNTS_SQL,
								[workspaceIds, ids],
							),
							db.$client.query<{
								parentId: string;
								total: number;
								done: number;
							}>(SUB_ISSUE_COUNTS_SQL, [workspaceIds, ids]),
						]);
					for (const { issueId, ...participant } of participantsResult.rows) {
						const list = participantsByIssue.get(issueId);
						if (list) list.push(participant);
						else participantsByIssue.set(issueId, [participant]);
					}
					for (const { issueId, count } of linksResult.rows)
						linkCountByIssue.set(issueId, count);
					for (const { parentId, total, done } of subIssuesResult.rows)
						subIssueCountsByParent.set(parentId, { total, done });
				}
				const workspaceNames = new Map(
					workspaces.map((workspace) => [workspace.id, workspace.name]),
				);
				const items = page.map(
					({
						leading,
						participating,
						created,
						sponsored,
						leadName,
						leadEmail,
						...row
					}) => {
						const roles = MY_WORK_ROLES.filter(
							(role) =>
								({
									leading,
									participating,
									created,
									sponsored,
								})[role],
						);
						const subIssueCounts = subIssueCountsByParent.get(row.id);
						return {
							kind: "issue" as const,
							...row,
							lead: row.leadUserId
								? {
										id: row.leadUserId,
										name: leadName ?? null,
										email: leadEmail ?? null,
									}
								: null,
							participants: participantsByIssue.get(row.id) ?? [],
							linkCount: linkCountByIssue.get(row.id) ?? 0,
							subIssueTotal: subIssueCounts?.total ?? 0,
							subIssueDone: subIssueCounts?.done ?? 0,
							workspaceName: workspaceNames.get(row.workspaceId) ?? "",
							roles,
						};
					},
				);
				return {
					items,
					counts: {
						leading: Number(counts.leading ?? 0),
						participating: Number(counts.participating ?? 0),
						created: Number(counts.created ?? 0),
						sponsored: Number(counts.sponsored ?? 0),
					},
					next:
						rows.length > pageSize
							? encodeCursor(offset + page.length)
							: undefined,
				};
			},
			{
				query: z.object({
					workspaceId: z.uuid().optional(),
					cursor: z.string().optional(),
					limit,
				}),
			},
		);

type MyWorkRow = {
	id: string;
	workspaceId: string;
	number: number;
	parentId: string | null;
	leadUserId: string | null;
	typeId: string;
	title: string;
	body: string;
	statusId: string;
	createdByKind: "user" | "agent";
	createdById: string;
	priority: string;
	dueAt: Date | null;
	createdAt: Date;
	updatedAt: Date;
	type: {
		id: string;
		name: string;
		icon: string | null;
		color: string | null;
		position: number;
		isDefault: boolean;
	};
	status: {
		id: string;
		name: string;
		type: string;
		position: number;
	};
	leadName: string | null;
	leadEmail: string | null;
	leading: boolean;
	participating: boolean;
	created: boolean;
	sponsored: boolean;
};

/** My Work role predicates over `issue i`; `$1` is the signed-in User's id. */
const leadingSql = `(i.lead_user_id = $1)`;
const participatingSql = `exists (
	select 1 from issue_participant ip
	where ip.issue_id = i.id and ip.actor_kind = 'user' and ip.actor_id = $1
)`;
const createdSql = `(i.created_by_kind = 'user' and i.created_by_id = $1)`;
/** A sponsored Agent takes part as creator, Participant, assigned conversation Agent or comment Author. */
const sponsoredSql = `exists (
	select 1 from workspace_member sponsor
	where sponsor.workspace_id = i.workspace_id
		and sponsor.actor_kind = 'agent'
		and sponsor.sponsor_user_id = $1
		and (
			(i.created_by_kind = 'agent' and i.created_by_id = sponsor.actor_id)
			or exists (
				select 1 from issue_participant sp
				where sp.issue_id = i.id and sp.actor_kind = 'agent' and sp.actor_id = sponsor.actor_id
			)
			or exists (
				select 1 from conversation c
				where c.issue_id = i.id and c.workspace_id = i.workspace_id and c.parent_id is null
					and c.agent_id = sponsor.actor_id
			)
			or exists (
				select 1 from message m
				join conversation c on c.id = m.conversation_id
				where c.issue_id = i.id and c.workspace_id = i.workspace_id and c.parent_id is null
					and m.author_kind = 'agent' and m.author_id = sponsor.actor_id
			)
		)
)`;
const matchedRoleSql = `(${leadingSql} or ${participatingSql} or ${createdSql} or ${sponsoredSql})`;

const ROLE_COUNTS_SQL = `
	select
		(count(*) filter (where roles.leading))::int as leading,
		(count(*) filter (where roles.participating))::int as participating,
		(count(*) filter (where roles.created))::int as created,
		(count(*) filter (where roles.sponsored))::int as sponsored
	from (
		select
			${leadingSql} as leading,
			${participatingSql} as participating,
			${createdSql} as created,
			${sponsoredSql} as sponsored
		from issue i
		where i.workspace_id = any($2::uuid[])
	) roles
	where roles.leading or roles.participating or roles.created or roles.sponsored
`;

const MY_WORK_SQL = `
	select
		i.id,
		i.workspace_id as "workspaceId",
		i.number,
		i.parent_id as "parentId",
		i.lead_user_id as "leadUserId",
		i.type_id as "typeId",
		i.title,
		i.body,
		i.status_id as "statusId",
		i.created_by_kind as "createdByKind",
		i.created_by_id as "createdById",
		i.priority,
		i.due_at as "dueAt",
		i.created_at as "createdAt",
		i.updated_at as "updatedAt",
		json_build_object(
			'id', t.id, 'name', t.name, 'icon', t.icon, 'color', t.color,
			'position', t.position, 'isDefault', t.is_default
		) as type,
		json_build_object(
			'id', s.id, 'name', s.name, 'type', s.type, 'position', s.position
		) as status,
		lu.name as "leadName",
		lu.email as "leadEmail",
		${leadingSql} as leading,
		${participatingSql} as participating,
		${createdSql} as created,
		${sponsoredSql} as sponsored
	from issue i
	join issue_type t on t.id = i.type_id
	join issue_status s on s.id = i.status_id
	left join "user" lu on lu.id = i.lead_user_id
	where i.workspace_id = any($2::uuid[])
		and ${matchedRoleSql}
	order by i.updated_at desc, i.id::text asc
	limit $3 offset $4
`;

const PARTICIPANTS_SQL = `
	select
		ip.issue_id as "issueId",
		ip.actor_kind as "actorKind",
		ip.actor_id as "actorId",
		ip.added_by_kind as "addedByKind",
		ip.added_by_id as "addedById",
		ip.created_at as "createdAt",
		coalesce(u.name, a.definition->>'name') as name,
		u.email as email,
		a.definition->>'description' as description
	from issue_participant ip
	left join "user" u on ip.actor_kind = 'user' and u.id = ip.actor_id
	left join agent a on ip.actor_kind = 'agent' and a.id = ip.actor_id
	where ip.issue_id = any($1::uuid[])
	order by ip.issue_id asc, ip.created_at asc, ip.actor_kind asc, ip.actor_id asc
`;

const LINK_COUNTS_SQL = `
	select subject_id as "issueId", count(*)::int as count
	from link
	where workspace_id = any($1::uuid[]) and subject_kind = 'issue' and subject_id = any($2::uuid[])
	group by subject_id
`;

const SUB_ISSUE_COUNTS_SQL = `
	select
		i.parent_id as "parentId",
		count(*)::int as total,
		(count(*) filter (where s.type = 'done'))::int as done
	from issue i
	join issue_status s on s.id = i.status_id
	where i.workspace_id = any($1::uuid[]) and i.parent_id = any($2::uuid[])
	group by i.parent_id
`;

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
