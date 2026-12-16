import { db } from "@orqestra/db";
import {
	agent,
	attention,
	DEFAULT_MAX_COLLABORATORS_PER_WORKSPACE,
	DEFAULT_MAX_WORKSPACES_PER_USER,
	issue,
	issueStatus,
	issueType,
	limits,
	user,
	type WorkspaceMemberKind,
	type WorkspaceRole,
	type WorkspaceUpdateHealth,
	workspace,
	workspaceAgentConfig,
	workspaceEvent,
	workspaceMember,
	workspaceUpdate,
} from "@orqestra/db/schema";
import {
	type AnyColumn,
	and,
	asc,
	desc,
	eq,
	inArray,
	ne,
	type SQL,
	sql,
} from "drizzle-orm";
import { recordIssueEvent, type Tx } from "./issue-refs.ts";

export type {
	UpdateWorkspaceAgentConfigInput,
	WorkspaceAgentConfig,
	WorkspaceAgentRunMode,
} from "./agent-config.ts";
export {
	getWorkspaceAgentConfig,
	updateWorkspaceAgentConfig,
} from "./agent-config.ts";
export type { WorkspaceAgentMember } from "./agent-members.ts";
export { listAgentMembers } from "./agent-members.ts";
export {
	listAttention,
	markAllAttentionRead,
	markAttentionRead,
	recordAgentAttention,
	recordAssignedAttention,
	recordAttention,
	recordMentionAttention,
	recordReplyAttention,
} from "./attention.ts";
export { listActivity, recordEvent } from "./events.ts";
export {
	attachField,
	createField,
	deleteField,
	detachField,
	listFields,
	listTypeFields,
	updateField,
} from "./fields.ts";
export {
	createIssueType,
	deleteIssueType,
	listIssueTypes,
	updateIssueType,
} from "./issue-types.ts";
export type {
	IssueAgentQuestion,
	IssueAgentSummary,
} from "./issues.ts";
export {
	addParticipant,
	changeStatus,
	createIssue,
	deleteIssue,
	getIssue,
	listIssues,
	removeParticipant,
	updateIssue,
} from "./issues.ts";
export {
	addLink,
	listLinks,
	removeLink,
} from "./links.ts";
export {
	addIssueRelation,
	removeIssueRelation,
} from "./relations.ts";
export type {
	SearchIssue,
	SearchWorkspace,
	WorkspaceSearchResults,
} from "./search.ts";
export { searchWorkspace } from "./search.ts";
export {
	createStatus,
	deleteStatus,
	listStatuses,
	updateStatus,
} from "./statuses.ts";
export type {
	CreateIssueTemplateInput,
	IssueTemplate,
	UpdateIssueTemplateInput,
} from "./templates.ts";
export {
	createIssueTemplate,
	deleteIssueTemplate,
	listIssueTemplates,
	updateIssueTemplate,
} from "./templates.ts";
export type {
	UpdateWorkspaceUpdateInput,
	WorkspaceIssueStats,
	WorkspaceUpdate,
	WorkspaceUpdateHealth,
	WorkspaceUpdatePage,
} from "./updates.ts";
export {
	createWorkspaceUpdate,
	deleteWorkspaceUpdate,
	getWorkspaceIssueStats,
	listWorkspaceUpdates,
	updateWorkspaceUpdate,
} from "./updates.ts";
export type {
	CreateWorkspaceViewInput,
	IssueDisplayProperty,
	IssueGrouping,
	IssueOrdering,
	IssuePersonFilter,
	IssueViewMode,
	UpdateWorkspaceViewInput,
	WorkspaceView,
	WorkspaceViewConfig,
	WorkspaceViewScope,
} from "./views.ts";
export {
	createWorkspaceView,
	deleteWorkspaceView,
	listWorkspaceViews,
	updateWorkspaceView,
} from "./views.ts";
export type { WorkspaceMemberKind, WorkspaceRole };

/** A request about a Workspace that may not be made as it stands; `field` and `code` say why, for the api's error body. */
export class WorkspaceError extends Error {
	override name = "WorkspaceError";
	constructor(
		message: string,
		readonly field: string,
		readonly code: string,
	) {
		super(message);
	}
}

/**
 * NOTIFY channel telling the open streams of a Workspace's Conversations to re-check their reader's access;
 * a Member's removal and the start of a purge both send on it.
 */
export const workspaceAccessChannel = (workspaceId: string) =>
	`workspace_access_${workspaceId}`;

/** Tells the Workspace's open streams that access may have changed. Sent after the change commits. */
const notifyWorkspaceAccess = (workspaceId: string) =>
	db.execute(
		sql`select pg_notify(${workspaceAccessChannel(workspaceId)}, ${""})`,
	);

/** Refuses unless the User is the Workspace's Owner; a non-Member reads as a missing Workspace. */
async function requireOwner(tx: Tx, userId: string, workspaceId: string) {
	const [row] = await tx
		.select({ role: workspaceMember.role })
		.from(workspaceMember)
		.where(
			and(
				eq(workspaceMember.workspaceId, workspaceId),
				eq(workspaceMember.actorKind, "user"),
				eq(workspaceMember.actorId, userId),
			),
		);
	if (!row)
		throw new WorkspaceError("Workspace not found", "workspace", "not_found");
	if (row.role !== "owner")
		throw new WorkspaceError(
			"Only the Owner may change Members",
			"workspace",
			"forbidden",
		);
}

/**
 * Refuses a Member change unless the User owns an active Workspace: an archived one is read-only and one being
 * purged is gone. Archive, unarchive and the purge keep using `requireOwner`, which they need to work.
 */
async function requireOwnerOfActive(
	tx: Tx,
	userId: string,
	workspaceId: string,
) {
	await requireOwner(tx, userId, workspaceId);
	const [row] = await tx
		.select({ state: workspace.state })
		.from(workspace)
		.where(eq(workspace.id, workspaceId));
	if (row?.state === "deleting")
		throw new WorkspaceError(
			"This Workspace is being deleted",
			"workspace",
			"deleting",
		);
	if (row?.state !== "active")
		throw new WorkspaceError(
			"This Workspace is archived and read-only",
			"workspace",
			"archived",
		);
}

/** Refuses a new Member past the Limits' maxCollaboratorsPerWorkspace, counted over User and Agent Members. */
async function requireWithinMemberLimit(
	tx: Tx,
	workspaceId: string,
	field: string,
) {
	const [stored] = await tx
		.select({ max: limits.maxCollaboratorsPerWorkspace })
		.from(limits);
	const max = stored?.max ?? DEFAULT_MAX_COLLABORATORS_PER_WORKSPACE;
	const [{ members }] = await tx
		.select({ members: sql<number>`count(*)::int` })
		.from(workspaceMember)
		.where(eq(workspaceMember.workspaceId, workspaceId));
	if (members >= max)
		throw new WorkspaceError(
			"This Workspace has reached its Member limit",
			field,
			"limit",
		);
}

/** Appends one Activity row for a Member change in the same transaction as the change itself. */
const recordMemberEvent = (
	tx: Tx,
	workspaceId: string,
	actorKind: WorkspaceMemberKind,
	actorId: string,
	kind: "member_added" | "member_removed" | "member_role_changed",
	payload: Record<string, unknown>,
) =>
	tx.insert(workspaceEvent).values({
		workspaceId,
		actorKind,
		actorId,
		kind,
		subjectKind: "member",
		subjectId: actorId,
		payload,
	});

type WorkspaceInput = {
	name: string;
	description?: string;
	locale?: "zh" | "en";
};

/** What an Owner or Editor may change; absent fields stay as they are, the Brief replaced whole. */
type WorkspaceDetailsPatch = {
	name?: string;
	description?: string;
	brief?: string;
};

/**
 * Creates a Workspace and the Owner's Member row in one transaction, refusing one past the Limits'
 * maxWorkspacesPerUser, counted over the Workspaces the User owns.
 */
export async function createWorkspace(
	userId: string,
	input: WorkspaceInput,
): Promise<string> {
	return db.transaction(async (tx) => {
		const [stored] = await tx
			.select({ max: limits.maxWorkspacesPerUser })
			.from(limits);
		const maxWorkspaces = stored?.max ?? DEFAULT_MAX_WORKSPACES_PER_USER;
		const [{ owned }] = await tx
			.select({ owned: sql<number>`count(*)::int` })
			.from(workspaceMember)
			.where(
				and(
					eq(workspaceMember.actorKind, "user"),
					eq(workspaceMember.actorId, userId),
					eq(workspaceMember.role, "owner"),
				),
			);
		if (owned >= maxWorkspaces)
			throw new WorkspaceError(
				"You have reached the limit of Workspaces",
				"name",
				"limit",
			);
		const [{ id }] = await tx
			.insert(workspace)
			.values({
				name: input.name,
				description: input.description ?? "",
			})
			.returning({ id: workspace.id });
		await tx.insert(workspaceMember).values({
			workspaceId: id,
			actorKind: "user",
			actorId: userId,
			role: "owner",
		});
		const chinese = input.locale === "zh";
		await tx.insert(issueStatus).values([
			{
				workspaceId: id,
				name: chinese ? "待办" : "Todo",
				type: "todo",
				position: 0,
			},
			{
				workspaceId: id,
				name: chinese ? "进行中" : "Doing",
				type: "active",
				position: 1,
			},
			{
				workspaceId: id,
				name: chinese ? "已完成" : "Done",
				type: "done",
				position: 2,
			},
		]);
		await tx.insert(issueType).values([
			{
				workspaceId: id,
				name: chinese ? "任务" : "Task",
				position: 0,
				isDefault: true,
			},
			{ workspaceId: id, name: chinese ? "缺陷" : "Bug", position: 1 },
			{ workspaceId: id, name: chinese ? "功能" : "Feature", position: 2 },
		]);
		return id;
	});
}

/** The Workspaces the User takes part in, with their role and read-only counts, most recently updated first. */
export async function listWorkspaces(userId: string) {
	return (
		db
			.select({
				id: workspace.id,
				name: workspace.name,
				description: workspace.description,
				state: workspace.state,
				role: workspaceMember.role,
				createdAt: workspace.createdAt,
				updatedAt: workspace.updatedAt,
				/** User and Agent Members alike. */
				memberCount: sql<number>`(
					select count(*) from workspace_member pm where pm.workspace_id = ${workspace.id}
				)::int`,
				agentMemberCount: sql<number>`(
					select count(*) from workspace_member pm
					where pm.workspace_id = ${workspace.id} and pm.actor_kind = 'agent'
				)::int`,
				/** Every Issue, done and canceled included. */
				issueCount: sql<number>`(
					select count(*) from issue i where i.workspace_id = ${workspace.id}
				)::int`,
				/** Issues whose Status type is todo or active. */
				openIssueCount: sql<number>`(
					select count(*) from issue i
					join issue_status s on s.id = i.status_id
					where i.workspace_id = ${workspace.id} and s.type in ('todo', 'active')
				)::int`,
				latestUpdateHealth: sql<WorkspaceUpdateHealth | null>`(
					select u.health from workspace_update u
					where u.workspace_id = ${workspace.id}
					order by u.created_at desc, u.id desc
					limit 1
				)`,
				latestUpdateAt: sql<Date | null>`(
					select u.created_at from workspace_update u
					where u.workspace_id = ${workspace.id}
					order by u.created_at desc, u.id desc
					limit 1
				)`.mapWith(workspaceUpdate.createdAt),
			})
			.from(workspace)
			.innerJoin(
				workspaceMember,
				and(
					eq(workspaceMember.workspaceId, workspace.id),
					eq(workspaceMember.actorKind, "user"),
					eq(workspaceMember.actorId, userId),
				),
			)
			// a Workspace being purged is gone from every list as soon as deletion is asked for
			.where(ne(workspace.state, "deleting"))
			.orderBy(desc(workspace.updatedAt))
	);
}

/** A Workspace as an Admin sees it: its metadata, Owner and counts, never its Brief, Conversations, Files or usage. */
type AdminWorkspace = {
	id: string;
	name: string;
	owner: { id: string; name: string; email: string | null } | null;
	/** User and Agent Members alike. */
	memberCount: number;
	agentCount: number;
	/** Issue comment Conversations: top-level Conversations with a Workspace. */
	conversationCount: number;
	/** Every Issue, done and canceled included. */
	issueCount: number;
	/** Issues whose Status type is todo or active. */
	openIssueCount: number;
	state: (typeof workspace.$inferSelect)["state"];
	createdAt: Date;
	updatedAt: Date;
};

/**
 * Every Workspace on the instance, for the Admin console, most recently updated first: metadata and counts only, read
 * without touching the content columns. A Workspace whose purge has begun stays visible, marked `deleting`, until it is gone.
 */
export async function listWorkspacesForAdmin(): Promise<AdminWorkspace[]> {
	const rows = await db
		.select({
			id: workspace.id,
			name: workspace.name,
			state: workspace.state,
			createdAt: workspace.createdAt,
			updatedAt: workspace.updatedAt,
			ownerId: user.id,
			ownerName: user.name,
			ownerEmail: user.email,
			memberCount: sql<number>`(
				select count(*) from workspace_member pm where pm.workspace_id = ${workspace.id}
			)::int`,
			agentCount: sql<number>`(
				select count(*) from workspace_member pm
				where pm.workspace_id = ${workspace.id} and pm.actor_kind = 'agent'
			)::int`,
			conversationCount: sql<number>`(
				select count(*) from conversation c
				where c.workspace_id = ${workspace.id} and c.parent_id is null
			)::int`,
			issueCount: sql<number>`(
				select count(*) from issue i where i.workspace_id = ${workspace.id}
			)::int`,
			openIssueCount: sql<number>`(
				select count(*) from issue i
				join issue_status s on s.id = i.status_id
				where i.workspace_id = ${workspace.id} and s.type in ('todo', 'active')
			)::int`,
		})
		.from(workspace)
		.leftJoin(
			workspaceMember,
			and(
				eq(workspaceMember.workspaceId, workspace.id),
				eq(workspaceMember.actorKind, "user"),
				eq(workspaceMember.role, "owner"),
			),
		)
		.leftJoin(user, eq(user.id, workspaceMember.actorId))
		.orderBy(desc(workspace.updatedAt));
	return rows.map((row) => ({
		id: row.id,
		name: row.name,
		owner: row.ownerId
			? { id: row.ownerId, name: row.ownerName ?? "", email: row.ownerEmail }
			: null,
		memberCount: row.memberCount,
		agentCount: row.agentCount,
		conversationCount: row.conversationCount,
		issueCount: row.issueCount,
		openIssueCount: row.openIssueCount,
		state: row.state,
		createdAt: row.createdAt,
		updatedAt: row.updatedAt,
	}));
}

/**
 * A Workspace the User takes part in, with their role and the Member counts; undefined when they do not, so a route
 * answers 404. `role` stays for the Conversation view's Workspace summary; `myRole` is the same value.
 */
export async function getWorkspace(userId: string, id: string) {
	const [row] = await db
		.select({
			id: workspace.id,
			name: workspace.name,
			description: workspace.description,
			brief: workspace.brief,
			state: workspace.state,
			role: workspaceMember.role,
			myRole: workspaceMember.role,
			memberCount: sql<number>`(
				select count(*) from workspace_member pm where pm.workspace_id = ${workspace.id}
			)::int`,
			userMemberCount: sql<number>`(
				select count(*) from workspace_member pm
				where pm.workspace_id = ${workspace.id} and pm.actor_kind = 'user'
			)::int`,
			agentMemberCount: sql<number>`(
				select count(*) from workspace_member pm
				where pm.workspace_id = ${workspace.id} and pm.actor_kind = 'agent'
			)::int`,
			createdAt: workspace.createdAt,
			updatedAt: workspace.updatedAt,
		})
		.from(workspace)
		.innerJoin(
			workspaceMember,
			and(
				eq(workspaceMember.workspaceId, workspace.id),
				eq(workspaceMember.actorKind, "user"),
				eq(workspaceMember.actorId, userId),
			),
		)
		// a Workspace being purged is gone for its Members as soon as deletion is asked for; archived stays readable
		.where(and(eq(workspace.id, id), ne(workspace.state, "deleting")));
	return row;
}

/** Changes the name, description or Brief; the latter two as a whole, last writer winning. */
export async function updateWorkspace(
	userId: string,
	id: string,
	input: WorkspaceDetailsPatch,
) {
	const [member] = await db
		.select({ role: workspaceMember.role, state: workspace.state })
		.from(workspaceMember)
		.innerJoin(workspace, eq(workspace.id, workspaceMember.workspaceId))
		.where(
			and(
				eq(workspaceMember.workspaceId, id),
				eq(workspaceMember.actorKind, "user"),
				eq(workspaceMember.actorId, userId),
			),
		);
	if (!member)
		throw new WorkspaceError("Workspace not found", "workspace", "not_found");
	if (member.role === "viewer")
		throw new WorkspaceError(
			"Only the Owner or an Editor may change the Workspace",
			"workspace",
			"forbidden",
		);
	if (member.state !== "active")
		throw new WorkspaceError(
			"This Workspace is archived and read-only",
			"workspace",
			"archived",
		);
	const changes: Partial<typeof workspace.$inferInsert> = {};
	if (input.name !== undefined) {
		const name = input.name.trim();
		if (!name)
			throw new WorkspaceError("The name is required", "name", "required");
		if (name.length > 100)
			throw new WorkspaceError(
				"The name is at most 100 characters",
				"name",
				"too_long",
			);
		changes.name = name;
	}
	if (input.description !== undefined) {
		if (input.description.length > 500)
			throw new WorkspaceError(
				"The description is at most 500 characters",
				"description",
				"too_long",
			);
		changes.description = input.description;
	}
	if (input.brief !== undefined) {
		if (input.brief.length > 20_000)
			throw new WorkspaceError(
				"The Brief is at most 20,000 characters",
				"brief",
				"too_long",
			);
		changes.brief = input.brief;
	}
	// nothing to change: the current Workspace, rather than an update with an empty SET
	if (!Object.keys(changes).length) {
		const [current] = await db
			.select()
			.from(workspace)
			.where(eq(workspace.id, id));
		return current;
	}
	const [saved] = await db
		.update(workspace)
		.set(changes)
		.where(eq(workspace.id, id))
		.returning();
	return saved;
}

type AddUserMemberInput = {
	email: string;
	role: Exclude<WorkspaceRole, "owner">;
};

/**
 * Adds an existing User, found by exact email, to the Workspace as an Editor or Viewer; an existing User Member's
 * role is updated instead. Only the Owner may add, and the Limits' maxCollaboratorsPerWorkspace caps membership.
 */
export async function addUserMember(
	ownerId: string,
	workspaceId: string,
	input: AddUserMemberInput,
): Promise<void> {
	await db.transaction(async (tx) => {
		await requireOwnerOfActive(tx, ownerId, workspaceId);
		const [target] = await tx
			.select({ id: user.id })
			.from(user)
			.where(sql`lower(${user.email}) = lower(${input.email})`);
		if (!target)
			throw new WorkspaceError(
				"No User has this email",
				"email",
				"email_not_found",
			);
		const [existing] = await tx
			.select({ role: workspaceMember.role })
			.from(workspaceMember)
			.where(
				and(
					eq(workspaceMember.workspaceId, workspaceId),
					eq(workspaceMember.actorKind, "user"),
					eq(workspaceMember.actorId, target.id),
				),
			);
		if (existing) {
			// the Owner changes only by transfer
			if (existing.role === "owner")
				throw new WorkspaceError(
					"The Owner's role changes only by transfer",
					"actorId",
					"forbidden",
				);
			await tx
				.update(workspaceMember)
				.set({ role: input.role })
				.where(
					and(
						eq(workspaceMember.workspaceId, workspaceId),
						eq(workspaceMember.actorKind, "user"),
						eq(workspaceMember.actorId, target.id),
					),
				);
			await recordMemberEvent(
				tx,
				workspaceId,
				"user",
				target.id,
				"member_role_changed",
				{ actorKind: "user", role: input.role },
			);
			return;
		}
		await requireWithinMemberLimit(tx, workspaceId, "email");
		await tx.insert(workspaceMember).values({
			workspaceId,
			actorKind: "user",
			actorId: target.id,
			role: input.role,
		});
		await recordMemberEvent(
			tx,
			workspaceId,
			"user",
			target.id,
			"member_added",
			{
				actorKind: "user",
				role: input.role,
			},
		);
	});
}

type AddAgentMemberInput = {
	agentId: string;
	role: Exclude<WorkspaceRole, "owner">;
	sponsorUserId?: string;
};

/**
 * Adds an Agent Definition as a Member, sponsored by an Owner or Editor of the Workspace (the caller by default);
 * an existing Agent Member has its role and Sponsor updated instead. Only the Owner may add, and the Limit counts
 * Agent and User Members alike. Whether the Agent is pickable is the api's check, so this package never reads
 * `@orqestra/agents`.
 */
export async function addAgentMember(
	ownerId: string,
	workspaceId: string,
	input: AddAgentMemberInput,
): Promise<void> {
	await db.transaction(async (tx) => {
		await requireOwnerOfActive(tx, ownerId, workspaceId);
		const sponsorUserId = input.sponsorUserId ?? ownerId;
		const [sponsor] = await tx
			.select({ role: workspaceMember.role })
			.from(workspaceMember)
			.where(
				and(
					eq(workspaceMember.workspaceId, workspaceId),
					eq(workspaceMember.actorKind, "user"),
					eq(workspaceMember.actorId, sponsorUserId),
					inArray(workspaceMember.role, ["owner", "editor"]),
				),
			);
		if (!sponsor)
			throw new WorkspaceError(
				"The Sponsor must be an Owner or an Editor of this Workspace",
				"sponsorUserId",
				"sponsor_invalid",
			);
		const [existing] = await tx
			.select({ role: workspaceMember.role })
			.from(workspaceMember)
			.where(
				and(
					eq(workspaceMember.workspaceId, workspaceId),
					eq(workspaceMember.actorKind, "agent"),
					eq(workspaceMember.actorId, input.agentId),
				),
			);
		if (existing) {
			await tx
				.update(workspaceMember)
				.set({ role: input.role, sponsorUserId })
				.where(
					and(
						eq(workspaceMember.workspaceId, workspaceId),
						eq(workspaceMember.actorKind, "agent"),
						eq(workspaceMember.actorId, input.agentId),
					),
				);
			await recordMemberEvent(
				tx,
				workspaceId,
				"agent",
				input.agentId,
				"member_role_changed",
				{ actorKind: "agent", role: input.role, sponsorUserId },
			);
			return;
		}
		await requireWithinMemberLimit(tx, workspaceId, "agentId");
		await tx.insert(workspaceMember).values({
			workspaceId,
			actorKind: "agent",
			actorId: input.agentId,
			role: input.role,
			sponsorUserId,
		});
		await recordMemberEvent(
			tx,
			workspaceId,
			"agent",
			input.agentId,
			"member_added",
			{ actorKind: "agent", role: input.role, sponsorUserId },
		);
	});
}

type UpdateMemberRoleInput = {
	actorKind: WorkspaceMemberKind;
	actorId: string;
	role: Exclude<WorkspaceRole, "owner">;
};

/** Changes an Editor's or Viewer's role; the Owner changes only by transfer and an Agent may never become Owner. */
export async function updateMemberRole(
	ownerId: string,
	workspaceId: string,
	input: UpdateMemberRoleInput,
): Promise<void> {
	await db.transaction(async (tx) => {
		await requireOwnerOfActive(tx, ownerId, workspaceId);
		// the type already excludes it; this refuses a caller that bypassed the type
		if ((input.role as WorkspaceRole) === "owner")
			throw new WorkspaceError(
				"The Owner changes only by transfer",
				"role",
				"forbidden",
			);
		const [target] = await tx
			.select({ role: workspaceMember.role })
			.from(workspaceMember)
			.where(
				and(
					eq(workspaceMember.workspaceId, workspaceId),
					eq(workspaceMember.actorKind, input.actorKind),
					eq(workspaceMember.actorId, input.actorId),
				),
			);
		if (!target)
			throw new WorkspaceError(
				"This Actor is not a Member",
				"actorId",
				"not_found",
			);
		if (target.role === "owner")
			throw new WorkspaceError(
				"The Owner's role changes only by transfer",
				"actorId",
				"forbidden",
			);
		await tx
			.update(workspaceMember)
			.set({ role: input.role })
			.where(
				and(
					eq(workspaceMember.workspaceId, workspaceId),
					eq(workspaceMember.actorKind, input.actorKind),
					eq(workspaceMember.actorId, input.actorId),
				),
			);
		await recordMemberEvent(
			tx,
			workspaceId,
			input.actorKind,
			input.actorId,
			"member_role_changed",
			{ actorKind: input.actorKind, role: input.role },
		);
	});
}

type RemoveMemberInput = {
	actorKind: WorkspaceMemberKind;
	actorId: string;
};

/**
 * Removes a Member; the Owner must transfer first, so may not remove themselves, and a User who still sponsors an
 * Agent is refused. Only the Member row goes: the api calls `conversations.detachAgent` afterwards for an Agent, so
 * its comment conversations stop.
 */
export async function removeMember(
	ownerId: string,
	workspaceId: string,
	input: RemoveMemberInput,
): Promise<void> {
	await db.transaction(async (tx) => {
		await requireOwnerOfActive(tx, ownerId, workspaceId);
		if (input.actorKind === "user" && input.actorId === ownerId)
			throw new WorkspaceError(
				"The Owner may not remove themselves; transfer ownership first",
				"actorId",
				"forbidden",
			);
		if (input.actorKind === "user") {
			const [{ sponsored }] = await tx
				.select({ sponsored: sql<number>`count(*)::int` })
				.from(workspaceMember)
				.where(
					and(
						eq(workspaceMember.workspaceId, workspaceId),
						eq(workspaceMember.actorKind, "agent"),
						eq(workspaceMember.sponsorUserId, input.actorId),
					),
				);
			if (sponsored > 0)
				throw new WorkspaceError(
					"This User sponsors Agent Members; reassign or remove them first",
					"actorId",
					"sponsor_has_agents",
				);
		}
		const [removed] = await tx
			.delete(workspaceMember)
			.where(
				and(
					eq(workspaceMember.workspaceId, workspaceId),
					eq(workspaceMember.actorKind, input.actorKind),
					eq(workspaceMember.actorId, input.actorId),
				),
			)
			.returning({ actorId: workspaceMember.actorId });
		if (!removed)
			throw new WorkspaceError(
				"This Actor is not a Member",
				"actorId",
				"not_found",
			);
		if (input.actorKind === "agent")
			await tx
				.delete(workspaceAgentConfig)
				.where(
					and(
						eq(workspaceAgentConfig.workspaceId, workspaceId),
						eq(workspaceAgentConfig.agentId, input.actorId),
					),
				);
		if (input.actorKind === "user") {
			await tx
				.delete(attention)
				.where(
					and(
						eq(attention.workspaceId, workspaceId),
						eq(attention.userId, input.actorId),
					),
				);
			// this User can no longer be the Lead of any Issue in the Workspace
			const cleared = await tx
				.update(issue)
				.set({ leadUserId: null, updatedAt: new Date() })
				.where(
					and(
						eq(issue.workspaceId, workspaceId),
						eq(issue.leadUserId, input.actorId),
					),
				)
				.returning({ id: issue.id });
			for (const row of cleared)
				await recordIssueEvent(
					tx,
					workspaceId,
					"user",
					ownerId,
					"issue_lead_changed",
					row.id,
					{ previous: input.actorId, next: null },
				);
		}
		await recordMemberEvent(
			tx,
			workspaceId,
			input.actorKind,
			input.actorId,
			"member_removed",
			{ actorKind: input.actorKind },
		);
	});
	// after the commit, so a stream that re-checks sees them gone
	await notifyWorkspaceAccess(workspaceId);
}

/**
 * Hands the Workspace to an existing User Member in one transaction: the old Owner becomes an Editor, then the target
 * becomes the Owner, so the one-owner index never sees two. An Agent id is refused.
 */
export async function transferOwner(
	ownerId: string,
	workspaceId: string,
	userId: string,
): Promise<void> {
	await db.transaction(async (tx) => {
		await requireOwnerOfActive(tx, ownerId, workspaceId);
		if (userId === ownerId) return;
		const [agentMember] = await tx
			.select({ actorId: workspaceMember.actorId })
			.from(workspaceMember)
			.where(
				and(
					eq(workspaceMember.workspaceId, workspaceId),
					eq(workspaceMember.actorKind, "agent"),
					eq(workspaceMember.actorId, userId),
				),
			);
		if (agentMember)
			throw new WorkspaceError(
				"Only a User may be the Owner",
				"userId",
				"owner_must_be_user",
			);
		const [target] = await tx
			.select({ role: workspaceMember.role })
			.from(workspaceMember)
			.where(
				and(
					eq(workspaceMember.workspaceId, workspaceId),
					eq(workspaceMember.actorKind, "user"),
					eq(workspaceMember.actorId, userId),
				),
			);
		if (!target)
			throw new WorkspaceError(
				"Only a User Member may become the Owner",
				"userId",
				"not_found",
			);
		await tx
			.update(workspaceMember)
			.set({ role: "editor" })
			.where(
				and(
					eq(workspaceMember.workspaceId, workspaceId),
					eq(workspaceMember.actorKind, "user"),
					eq(workspaceMember.actorId, ownerId),
				),
			);
		await tx
			.update(workspaceMember)
			.set({ role: "owner" })
			.where(
				and(
					eq(workspaceMember.workspaceId, workspaceId),
					eq(workspaceMember.actorKind, "user"),
					eq(workspaceMember.actorId, userId),
				),
			);
		await recordMemberEvent(
			tx,
			workspaceId,
			"user",
			ownerId,
			"member_role_changed",
			{ actorKind: "user", role: "editor" },
		);
		await recordMemberEvent(
			tx,
			workspaceId,
			"user",
			userId,
			"member_role_changed",
			{ actorKind: "user", role: "owner" },
		);
	});
}

/**
 * The Admin's recovery path: hands the Workspace to any existing User, whether or not they are a Member yet, in one
 * transaction. An Agent id is refused. The old Owner becomes an Editor first, so the one-owner index never sees two.
 */
export async function transferOwnerAsAdmin(
	workspaceId: string,
	userId: string,
): Promise<void> {
	await db.transaction(async (tx) => {
		const [agentMember] = await tx
			.select({ actorId: workspaceMember.actorId })
			.from(workspaceMember)
			.where(
				and(
					eq(workspaceMember.workspaceId, workspaceId),
					eq(workspaceMember.actorKind, "agent"),
					eq(workspaceMember.actorId, userId),
				),
			);
		if (agentMember)
			throw new WorkspaceError(
				"Only a User may be the Owner",
				"userId",
				"owner_must_be_user",
			);
		const [target] = await tx
			.select({ id: user.id })
			.from(user)
			.where(eq(user.id, userId));
		if (!target)
			throw new WorkspaceError("User not found", "userId", "not_found");
		const [current] = await tx
			.select({ actorId: workspaceMember.actorId })
			.from(workspaceMember)
			.where(
				and(
					eq(workspaceMember.workspaceId, workspaceId),
					eq(workspaceMember.actorKind, "user"),
					eq(workspaceMember.role, "owner"),
				),
			);
		if (!current)
			throw new WorkspaceError("Workspace not found", "workspace", "not_found");
		if (current.actorId === userId) return;
		await tx
			.update(workspaceMember)
			.set({ role: "editor" })
			.where(
				and(
					eq(workspaceMember.workspaceId, workspaceId),
					eq(workspaceMember.actorKind, "user"),
					eq(workspaceMember.actorId, current.actorId),
				),
			);
		await recordMemberEvent(
			tx,
			workspaceId,
			"user",
			current.actorId,
			"member_role_changed",
			{ actorKind: "user", role: "editor" },
		);
		const [existing] = await tx
			.select({ actorId: workspaceMember.actorId })
			.from(workspaceMember)
			.where(
				and(
					eq(workspaceMember.workspaceId, workspaceId),
					eq(workspaceMember.actorKind, "user"),
					eq(workspaceMember.actorId, userId),
				),
			);
		if (existing)
			await tx
				.update(workspaceMember)
				.set({ role: "owner" })
				.where(
					and(
						eq(workspaceMember.workspaceId, workspaceId),
						eq(workspaceMember.actorKind, "user"),
						eq(workspaceMember.actorId, userId),
					),
				);
		else
			await tx.insert(workspaceMember).values({
				workspaceId,
				actorKind: "user",
				actorId: userId,
				role: "owner",
			});
		await recordMemberEvent(
			tx,
			workspaceId,
			"user",
			userId,
			"member_role_changed",
			{ actorKind: "user", role: "owner" },
		);
	});
}

/** Refuses an archive or unarchive of a Workspace whose purge is under way: it must not come back. */
async function requireNotDeleting(tx: Tx, workspaceId: string) {
	const [row] = await tx
		.select({ state: workspace.state })
		.from(workspace)
		.where(eq(workspace.id, workspaceId));
	if (row?.state === "deleting")
		throw new WorkspaceError(
			"This Workspace is being deleted",
			"workspace",
			"deleting",
		);
}

/** Freezes a Workspace for all its Members; only the Owner may, and the Workspace stays readable. */
export async function archiveWorkspace(
	ownerId: string,
	id: string,
): Promise<void> {
	await db.transaction(async (tx) => {
		await requireOwner(tx, ownerId, id);
		await requireNotDeleting(tx, id);
		await tx
			.update(workspace)
			.set({ state: "archived" })
			.where(eq(workspace.id, id));
	});
}

/**
 * The Admin's archive, the same state change as the Owner's without the Owner check: a Workspace being purged is
 * refused, and one already archived stays so.
 */
export async function archiveWorkspaceAsAdmin(id: string): Promise<void> {
	await db.transaction(async (tx) => {
		const [row] = await tx
			.select({ state: workspace.state })
			.from(workspace)
			.where(eq(workspace.id, id));
		if (!row)
			throw new WorkspaceError("Workspace not found", "workspace", "not_found");
		if (row.state === "deleting")
			throw new WorkspaceError(
				"This Workspace is being deleted",
				"workspace",
				"deleting",
			);
		await tx
			.update(workspace)
			.set({ state: "archived" })
			.where(eq(workspace.id, id));
	});
}

/** Returns an archived Workspace to active, so its Members may write again; only the Owner may. */
export async function unarchiveWorkspace(
	ownerId: string,
	id: string,
): Promise<void> {
	await db.transaction(async (tx) => {
		await requireOwner(tx, ownerId, id);
		await requireNotDeleting(tx, id);
		await tx
			.update(workspace)
			.set({ state: "active" })
			.where(eq(workspace.id, id));
	});
}

/**
 * Starts a permanent deletion: only the Owner of an archived Workspace may, and the Workspace leaves every list at once.
 * Asking again for one already `deleting` is not an error, so a DELETE may re-enqueue its purge. The purge itself is the
 * caller's, once this has committed.
 */
export async function markDeleting(ownerId: string, id: string): Promise<void> {
	await db.transaction(async (tx) => {
		await requireOwner(tx, ownerId, id);
		const [row] = await tx
			.select({ state: workspace.state })
			.from(workspace)
			.where(eq(workspace.id, id));
		if (!row)
			throw new WorkspaceError("Workspace not found", "workspace", "not_found");
		// already going: the purge has been asked for and may be retried
		if (row.state === "deleting") return;
		if (row.state !== "archived")
			throw new WorkspaceError(
				"Only an archived Workspace can be deleted",
				"workspace",
				"not_archived",
			);
		await tx
			.update(workspace)
			.set({ state: "deleting" })
			.where(eq(workspace.id, id));
	});
	// it is unreadable from the commit on: close the streams of its Conversations
	await notifyWorkspaceAccess(id);
}

/** The Workspaces whose purge has begun, for the worker to take up again after a crash. */
export async function deletingWorkspaces(): Promise<string[]> {
	const rows = await db
		.select({ id: workspace.id })
		.from(workspace)
		.where(eq(workspace.state, "deleting"));
	return rows.map((row) => row.id);
}

/** The purge's last step: the Member rows and the Workspace row, in one transaction; running it again deletes nothing. */
export async function finishPurge(id: string): Promise<void> {
	await db.transaction(async (tx) => {
		await tx.delete(workspaceMember).where(eq(workspaceMember.workspaceId, id));
		await tx.delete(workspace).where(eq(workspace.id, id));
	});
}

/**
 * The Workspace's Members of both kinds with their roles, the Owner first: a User's name and email, or an Agent's name
 * and description from its Definition. Never credentials.
 */
export async function listMembers(workspaceId: string) {
	return (
		db
			.select({
				actorKind: workspaceMember.actorKind,
				actorId: workspaceMember.actorId,
				role: workspaceMember.role,
				sponsorUserId: workspaceMember.sponsorUserId,
				createdAt: workspaceMember.createdAt,
				name: sql<
					string | null
				>`coalesce(${user.name}, ${agent.definition}->>'name')`,
				email: user.email,
				description: sql<string | null>`${agent.definition}->>'description'`,
			})
			.from(workspaceMember)
			// a Member whose User or Agent row is gone still counts, and still shows
			.leftJoin(
				user,
				and(
					eq(workspaceMember.actorKind, "user"),
					eq(user.id, workspaceMember.actorId),
				),
			)
			.leftJoin(
				agent,
				and(
					eq(workspaceMember.actorKind, "agent"),
					eq(agent.id, workspaceMember.actorId),
				),
			)
			.where(eq(workspaceMember.workspaceId, workspaceId))
			.orderBy(
				asc(workspaceMember.createdAt),
				asc(workspaceMember.actorKind),
				asc(workspaceMember.actorId),
			)
	);
}

/** The Actor's role in the Workspace, or undefined when they are not a Member or its purge has begun. */
export async function workspaceRole(
	actorKind: WorkspaceMemberKind,
	actorId: string,
	workspaceId: string,
): Promise<WorkspaceRole | undefined> {
	const [row] = await db
		.select({ role: workspaceMember.role })
		.from(workspaceMember)
		.innerJoin(workspace, eq(workspace.id, workspaceMember.workspaceId))
		.where(
			and(
				eq(workspaceMember.workspaceId, workspaceId),
				eq(workspaceMember.actorKind, actorKind),
				eq(workspaceMember.actorId, actorId),
				// a Workspace being purged is unreadable at once, Files included
				ne(workspace.state, "deleting"),
			),
		);
	return row?.role;
}

/** Refuses unless the Actor is a Member: a non-Member reads as a missing Workspace. Returns their role. */
export async function requireMember(
	actorKind: WorkspaceMemberKind,
	actorId: string,
	workspaceId: string,
): Promise<WorkspaceRole> {
	const role = await workspaceRole(actorKind, actorId, workspaceId);
	if (!role)
		throw new WorkspaceError("Workspace not found", "workspace", "not_found");
	return role;
}

/**
 * Refuses unless the Actor may write: a non-Member reads as missing, a Viewer as forbidden, an archived Workspace as
 * read-only. Returns their role. The same shape as a Status write.
 */
export async function requireWriter(
	actorKind: WorkspaceMemberKind,
	actorId: string,
	workspaceId: string,
): Promise<WorkspaceRole> {
	const role = await requireMember(actorKind, actorId, workspaceId);
	if (role === "viewer")
		throw new WorkspaceError(
			"Only the Owner or an Editor may change this Workspace",
			"workspace",
			"forbidden",
		);
	const [row] = await db
		.select({ state: workspace.state })
		.from(workspace)
		.where(eq(workspace.id, workspaceId));
	if (row?.state !== "active")
		throw new WorkspaceError(
			"This Workspace is archived and read-only",
			"workspace",
			"archived",
		);
	return role;
}

/**
 * The one SQL predicate for read access to a Workspace: any Member may read it, until its purge begins.
 * Takes the column holding the Workspace id, so a Conversation's, a File's or the Workspaces table's all use the same check.
 */
export const readableWorkspace = (
	actorKind: WorkspaceMemberKind,
	actorId: string,
	workspaceId: AnyColumn | SQL,
): SQL => sql`exists (
	select 1 from workspace_member pm
	join workspace p on p.id = pm.workspace_id
	where pm.workspace_id = ${workspaceId} and pm.actor_kind = ${actorKind} and pm.actor_id = ${actorId}
		and p.state <> 'deleting'
)`;

/** The one SQL predicate for write access to a Workspace: an Owner or Editor of an active one. */
export const writableWorkspace = (
	actorKind: WorkspaceMemberKind,
	actorId: string,
	workspaceId: AnyColumn | SQL,
): SQL => sql`exists (
	select 1 from workspace_member pm
	join workspace p on p.id = pm.workspace_id
	where pm.workspace_id = ${workspaceId} and pm.actor_kind = ${actorKind} and pm.actor_id = ${actorId}
		and pm.role in ('owner', 'editor') and p.state = 'active'
)`;
