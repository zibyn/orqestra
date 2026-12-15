import { db } from "@orqestra/db";
import {
	agent,
	attention,
	conversation,
	DEFAULT_MAX_COLLABORATORS_PER_PROJECT,
	DEFAULT_MAX_PROJECTS_PER_USER,
	issue,
	issueStatus,
	issueType,
	limits,
	type ProjectMemberKind,
	type ProjectRole,
	type ProjectUpdateHealth,
	project,
	projectAgentConfig,
	projectEvent,
	projectMember,
	projectUpdate,
	user,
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
	ProjectAgentConfig,
	ProjectAgentRunMode,
	UpdateProjectAgentConfigInput,
} from "./agent-config.ts";
export {
	getProjectAgentConfig,
	updateProjectAgentConfig,
} from "./agent-config.ts";
export type { ProjectAgentMember } from "./agent-members.ts";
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
	SearchProject,
	WorkspaceSearch,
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
	ProjectIssueStats,
	ProjectUpdate,
	ProjectUpdateHealth,
	ProjectUpdatePage,
	UpdateProjectUpdateInput,
} from "./updates.ts";
export {
	createProjectUpdate,
	deleteProjectUpdate,
	getProjectIssueStats,
	listProjectUpdates,
	updateProjectUpdate,
} from "./updates.ts";
export type {
	CreateProjectViewInput,
	IssueDisplayProperty,
	IssueGrouping,
	IssueOrdering,
	IssuePersonFilter,
	IssueViewMode,
	ProjectView,
	ProjectViewConfig,
	ProjectViewScope,
	UpdateProjectViewInput,
} from "./views.ts";
export {
	createProjectView,
	deleteProjectView,
	listProjectViews,
	updateProjectView,
} from "./views.ts";
export type { ProjectMemberKind, ProjectRole };

/** A request about a Project that may not be made as it stands; `field` and `code` say why, for the api's error body. */
export class ProjectError extends Error {
	override name = "ProjectError";
	constructor(
		message: string,
		readonly field: string,
		readonly code: string,
	) {
		super(message);
	}
}

/**
 * NOTIFY channel telling the open streams of a Project's Conversations to re-check their reader's access;
 * a Member's removal and the start of a purge both send on it.
 */
export const projectAccessChannel = (projectId: string) =>
	`project_access_${projectId}`;

/** Tells the Project's open streams that access may have changed. Sent after the change commits. */
const notifyProjectAccess = (projectId: string) =>
	db.execute(sql`select pg_notify(${projectAccessChannel(projectId)}, ${""})`);

/** Refuses unless the User is the Project's Owner; a non-Member reads as a missing Project. */
async function requireOwner(tx: Tx, userId: string, projectId: string) {
	const [row] = await tx
		.select({ role: projectMember.role })
		.from(projectMember)
		.where(
			and(
				eq(projectMember.projectId, projectId),
				eq(projectMember.actorKind, "user"),
				eq(projectMember.actorId, userId),
			),
		);
	if (!row) throw new ProjectError("Project not found", "project", "not_found");
	if (row.role !== "owner")
		throw new ProjectError(
			"Only the Owner may change Members",
			"project",
			"forbidden",
		);
}

/**
 * Refuses a Member change unless the User owns an active Project: an archived one is read-only and one being
 * purged is gone. Archive, unarchive and the purge keep using `requireOwner`, which they need to work.
 */
async function requireOwnerOfActive(tx: Tx, userId: string, projectId: string) {
	await requireOwner(tx, userId, projectId);
	const [row] = await tx
		.select({ state: project.state })
		.from(project)
		.where(eq(project.id, projectId));
	if (row?.state === "deleting")
		throw new ProjectError(
			"This Project is being deleted",
			"project",
			"deleting",
		);
	if (row?.state !== "active")
		throw new ProjectError(
			"This Project is archived and read-only",
			"project",
			"archived",
		);
}

/** Refuses a new Member past the Limits' maxCollaboratorsPerProject, counted over User and Agent Members. */
async function requireWithinMemberLimit(
	tx: Tx,
	projectId: string,
	field: string,
) {
	const [stored] = await tx
		.select({ max: limits.maxCollaboratorsPerProject })
		.from(limits);
	const max = stored?.max ?? DEFAULT_MAX_COLLABORATORS_PER_PROJECT;
	const [{ members }] = await tx
		.select({ members: sql<number>`count(*)::int` })
		.from(projectMember)
		.where(eq(projectMember.projectId, projectId));
	if (members >= max)
		throw new ProjectError(
			"This Project has reached its Member limit",
			field,
			"limit",
		);
}

/** Appends one Activity row for a Member change in the same transaction as the change itself. */
const recordMemberEvent = (
	tx: Tx,
	projectId: string,
	actorKind: ProjectMemberKind,
	actorId: string,
	kind: "member_added" | "member_removed" | "member_role_changed",
	payload: Record<string, unknown>,
) =>
	tx.insert(projectEvent).values({
		projectId,
		actorKind,
		actorId,
		kind,
		subjectKind: "member",
		subjectId: actorId,
		payload,
	});

type ProjectInput = {
	name: string;
	description?: string;
	locale?: "zh" | "en";
};

/** What an Owner or Editor may change; absent fields stay as they are, the Brief replaced whole. */
type ProjectDetailsPatch = {
	name?: string;
	description?: string;
	brief?: string;
};

/**
 * Creates a Project and the Owner's Member row in one transaction, refusing one past the Limits'
 * maxProjectsPerUser, counted over the Projects the User owns.
 */
export async function createProject(
	userId: string,
	input: ProjectInput,
): Promise<string> {
	return db.transaction(async (tx) => {
		const [stored] = await tx
			.select({ max: limits.maxProjectsPerUser })
			.from(limits);
		const maxProjects = stored?.max ?? DEFAULT_MAX_PROJECTS_PER_USER;
		const [{ owned }] = await tx
			.select({ owned: sql<number>`count(*)::int` })
			.from(projectMember)
			.where(
				and(
					eq(projectMember.actorKind, "user"),
					eq(projectMember.actorId, userId),
					eq(projectMember.role, "owner"),
				),
			);
		if (owned >= maxProjects)
			throw new ProjectError(
				"You have reached the limit of Projects",
				"name",
				"limit",
			);
		const [{ id }] = await tx
			.insert(project)
			.values({
				name: input.name,
				description: input.description ?? "",
			})
			.returning({ id: project.id });
		await tx.insert(projectMember).values({
			projectId: id,
			actorKind: "user",
			actorId: userId,
			role: "owner",
		});
		const chinese = input.locale === "zh";
		await tx.insert(issueStatus).values([
			{
				projectId: id,
				name: chinese ? "待办" : "Todo",
				type: "todo",
				position: 0,
			},
			{
				projectId: id,
				name: chinese ? "进行中" : "Doing",
				type: "active",
				position: 1,
			},
			{
				projectId: id,
				name: chinese ? "已完成" : "Done",
				type: "done",
				position: 2,
			},
		]);
		await tx.insert(issueType).values([
			{
				projectId: id,
				name: chinese ? "任务" : "Task",
				position: 0,
				isDefault: true,
			},
			{ projectId: id, name: chinese ? "缺陷" : "Bug", position: 1 },
			{ projectId: id, name: chinese ? "功能" : "Feature", position: 2 },
		]);
		return id;
	});
}

/** The Projects the User takes part in, with their role and read-only counts, most recently updated first. */
export async function listProjects(userId: string) {
	return (
		db
			.select({
				id: project.id,
				name: project.name,
				description: project.description,
				state: project.state,
				role: projectMember.role,
				createdAt: project.createdAt,
				updatedAt: project.updatedAt,
				/** User and Agent Members alike. */
				memberCount: sql<number>`(
					select count(*) from project_member pm where pm.project_id = ${project.id}
				)::int`,
				agentMemberCount: sql<number>`(
					select count(*) from project_member pm
					where pm.project_id = ${project.id} and pm.actor_kind = 'agent'
				)::int`,
				/** Every Issue, done and canceled included. */
				issueCount: sql<number>`(
					select count(*) from issue i where i.project_id = ${project.id}
				)::int`,
				/** Issues whose Status type is todo or active. */
				openIssueCount: sql<number>`(
					select count(*) from issue i
					join issue_status s on s.id = i.status_id
					where i.project_id = ${project.id} and s.type in ('todo', 'active')
				)::int`,
				latestUpdateHealth: sql<ProjectUpdateHealth | null>`(
					select u.health from project_update u
					where u.project_id = ${project.id}
					order by u.created_at desc, u.id desc
					limit 1
				)`,
				latestUpdateAt: sql<Date | null>`(
					select u.created_at from project_update u
					where u.project_id = ${project.id}
					order by u.created_at desc, u.id desc
					limit 1
				)`.mapWith(projectUpdate.createdAt),
			})
			.from(project)
			.innerJoin(
				projectMember,
				and(
					eq(projectMember.projectId, project.id),
					eq(projectMember.actorKind, "user"),
					eq(projectMember.actorId, userId),
				),
			)
			// a Project being purged is gone from every list as soon as deletion is asked for
			.where(ne(project.state, "deleting"))
			.orderBy(desc(project.updatedAt))
	);
}

/** A Project as an Admin sees it: its metadata, Owner and counts, never its Brief, Conversations, Files or usage. */
type AdminProject = {
	id: string;
	name: string;
	owner: { id: string; name: string; email: string | null } | null;
	/** User and Agent Members alike. */
	memberCount: number;
	agentCount: number;
	/** Issue comment Conversations: top-level Conversations with a Project. */
	conversationCount: number;
	/** Every Issue, done and canceled included. */
	issueCount: number;
	/** Issues whose Status type is todo or active. */
	openIssueCount: number;
	state: (typeof project.$inferSelect)["state"];
	createdAt: Date;
	updatedAt: Date;
};

/**
 * Every Project on the instance, for the Admin console, most recently updated first: metadata and counts only, read
 * without touching the content columns. A Project whose purge has begun stays visible, marked `deleting`, until it is gone.
 */
export async function listProjectsForAdmin(): Promise<AdminProject[]> {
	const rows = await db
		.select({
			id: project.id,
			name: project.name,
			state: project.state,
			createdAt: project.createdAt,
			updatedAt: project.updatedAt,
			ownerId: user.id,
			ownerName: user.name,
			ownerEmail: user.email,
			memberCount: sql<number>`(
				select count(*) from project_member pm where pm.project_id = ${project.id}
			)::int`,
			agentCount: sql<number>`(
				select count(*) from project_member pm
				where pm.project_id = ${project.id} and pm.actor_kind = 'agent'
			)::int`,
			conversationCount: sql<number>`(
				select count(*) from conversation c
				where c.project_id = ${project.id} and c.parent_id is null
			)::int`,
			issueCount: sql<number>`(
				select count(*) from issue i where i.project_id = ${project.id}
			)::int`,
			openIssueCount: sql<number>`(
				select count(*) from issue i
				join issue_status s on s.id = i.status_id
				where i.project_id = ${project.id} and s.type in ('todo', 'active')
			)::int`,
		})
		.from(project)
		.leftJoin(
			projectMember,
			and(
				eq(projectMember.projectId, project.id),
				eq(projectMember.actorKind, "user"),
				eq(projectMember.role, "owner"),
			),
		)
		.leftJoin(user, eq(user.id, projectMember.actorId))
		.orderBy(desc(project.updatedAt));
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
 * A Project the User takes part in, with their role and the Member counts; undefined when they do not, so a route
 * answers 404. `role` stays for the Conversation view's Project summary; `myRole` is the same value.
 */
export async function getProject(userId: string, id: string) {
	const [row] = await db
		.select({
			id: project.id,
			name: project.name,
			description: project.description,
			brief: project.brief,
			state: project.state,
			role: projectMember.role,
			myRole: projectMember.role,
			memberCount: sql<number>`(
				select count(*) from project_member pm where pm.project_id = ${project.id}
			)::int`,
			userMemberCount: sql<number>`(
				select count(*) from project_member pm
				where pm.project_id = ${project.id} and pm.actor_kind = 'user'
			)::int`,
			agentMemberCount: sql<number>`(
				select count(*) from project_member pm
				where pm.project_id = ${project.id} and pm.actor_kind = 'agent'
			)::int`,
			createdAt: project.createdAt,
			updatedAt: project.updatedAt,
		})
		.from(project)
		.innerJoin(
			projectMember,
			and(
				eq(projectMember.projectId, project.id),
				eq(projectMember.actorKind, "user"),
				eq(projectMember.actorId, userId),
			),
		)
		// a Project being purged is gone for its Members as soon as deletion is asked for; archived stays readable
		.where(and(eq(project.id, id), ne(project.state, "deleting")));
	return row;
}

/** Changes the name, description or Brief; the latter two as a whole, last writer winning. */
export async function updateProject(
	userId: string,
	id: string,
	input: ProjectDetailsPatch,
) {
	const [member] = await db
		.select({ role: projectMember.role, state: project.state })
		.from(projectMember)
		.innerJoin(project, eq(project.id, projectMember.projectId))
		.where(
			and(
				eq(projectMember.projectId, id),
				eq(projectMember.actorKind, "user"),
				eq(projectMember.actorId, userId),
			),
		);
	if (!member)
		throw new ProjectError("Project not found", "project", "not_found");
	if (member.role === "viewer")
		throw new ProjectError(
			"Only the Owner or an Editor may change the Project",
			"project",
			"forbidden",
		);
	if (member.state !== "active")
		throw new ProjectError(
			"This Project is archived and read-only",
			"project",
			"archived",
		);
	const changes: Partial<typeof project.$inferInsert> = {};
	if (input.name !== undefined) {
		const name = input.name.trim();
		if (!name)
			throw new ProjectError("The name is required", "name", "required");
		if (name.length > 100)
			throw new ProjectError(
				"The name is at most 100 characters",
				"name",
				"too_long",
			);
		changes.name = name;
	}
	if (input.description !== undefined) {
		if (input.description.length > 500)
			throw new ProjectError(
				"The description is at most 500 characters",
				"description",
				"too_long",
			);
		changes.description = input.description;
	}
	if (input.brief !== undefined) {
		if (input.brief.length > 20_000)
			throw new ProjectError(
				"The Brief is at most 20,000 characters",
				"brief",
				"too_long",
			);
		changes.brief = input.brief;
	}
	// nothing to change: the current Project, rather than an update with an empty SET
	if (!Object.keys(changes).length) {
		const [current] = await db.select().from(project).where(eq(project.id, id));
		return current;
	}
	const [saved] = await db
		.update(project)
		.set(changes)
		.where(eq(project.id, id))
		.returning();
	return saved;
}

type AddUserMemberInput = {
	email: string;
	role: Exclude<ProjectRole, "owner">;
};

/**
 * Adds an existing User, found by exact email, to the Project as an Editor or Viewer; an existing User Member's
 * role is updated instead. Only the Owner may add, and the Limits' maxCollaboratorsPerProject caps membership.
 */
export async function addUserMember(
	ownerId: string,
	projectId: string,
	input: AddUserMemberInput,
): Promise<void> {
	await db.transaction(async (tx) => {
		await requireOwnerOfActive(tx, ownerId, projectId);
		const [target] = await tx
			.select({ id: user.id })
			.from(user)
			.where(sql`lower(${user.email}) = lower(${input.email})`);
		if (!target)
			throw new ProjectError(
				"No User has this email",
				"email",
				"email_not_found",
			);
		const [existing] = await tx
			.select({ role: projectMember.role })
			.from(projectMember)
			.where(
				and(
					eq(projectMember.projectId, projectId),
					eq(projectMember.actorKind, "user"),
					eq(projectMember.actorId, target.id),
				),
			);
		if (existing) {
			// the Owner changes only by transfer
			if (existing.role === "owner")
				throw new ProjectError(
					"The Owner's role changes only by transfer",
					"actorId",
					"forbidden",
				);
			await tx
				.update(projectMember)
				.set({ role: input.role })
				.where(
					and(
						eq(projectMember.projectId, projectId),
						eq(projectMember.actorKind, "user"),
						eq(projectMember.actorId, target.id),
					),
				);
			await recordMemberEvent(
				tx,
				projectId,
				"user",
				target.id,
				"member_role_changed",
				{ actorKind: "user", role: input.role },
			);
			return;
		}
		await requireWithinMemberLimit(tx, projectId, "email");
		await tx.insert(projectMember).values({
			projectId,
			actorKind: "user",
			actorId: target.id,
			role: input.role,
		});
		await recordMemberEvent(tx, projectId, "user", target.id, "member_added", {
			actorKind: "user",
			role: input.role,
		});
	});
}

type AddAgentMemberInput = {
	agentId: string;
	role: Exclude<ProjectRole, "owner">;
	sponsorUserId?: string;
};

/**
 * Adds an Agent Definition as a Member, sponsored by an Owner or Editor of the Project (the caller by default);
 * an existing Agent Member has its role and Sponsor updated instead. Only the Owner may add, and the Limit counts
 * Agent and User Members alike. Whether the Agent is pickable is the api's check, so this package never reads
 * `@orqestra/agents`.
 */
export async function addAgentMember(
	ownerId: string,
	projectId: string,
	input: AddAgentMemberInput,
): Promise<void> {
	await db.transaction(async (tx) => {
		await requireOwnerOfActive(tx, ownerId, projectId);
		const sponsorUserId = input.sponsorUserId ?? ownerId;
		const [sponsor] = await tx
			.select({ role: projectMember.role })
			.from(projectMember)
			.where(
				and(
					eq(projectMember.projectId, projectId),
					eq(projectMember.actorKind, "user"),
					eq(projectMember.actorId, sponsorUserId),
					inArray(projectMember.role, ["owner", "editor"]),
				),
			);
		if (!sponsor)
			throw new ProjectError(
				"The Sponsor must be an Owner or an Editor of this Project",
				"sponsorUserId",
				"sponsor_invalid",
			);
		const [existing] = await tx
			.select({ role: projectMember.role })
			.from(projectMember)
			.where(
				and(
					eq(projectMember.projectId, projectId),
					eq(projectMember.actorKind, "agent"),
					eq(projectMember.actorId, input.agentId),
				),
			);
		if (existing) {
			await tx
				.update(projectMember)
				.set({ role: input.role, sponsorUserId })
				.where(
					and(
						eq(projectMember.projectId, projectId),
						eq(projectMember.actorKind, "agent"),
						eq(projectMember.actorId, input.agentId),
					),
				);
			await recordMemberEvent(
				tx,
				projectId,
				"agent",
				input.agentId,
				"member_role_changed",
				{ actorKind: "agent", role: input.role, sponsorUserId },
			);
			return;
		}
		await requireWithinMemberLimit(tx, projectId, "agentId");
		await tx.insert(projectMember).values({
			projectId,
			actorKind: "agent",
			actorId: input.agentId,
			role: input.role,
			sponsorUserId,
		});
		await recordMemberEvent(
			tx,
			projectId,
			"agent",
			input.agentId,
			"member_added",
			{ actorKind: "agent", role: input.role, sponsorUserId },
		);
	});
}

type UpdateMemberRoleInput = {
	actorKind: ProjectMemberKind;
	actorId: string;
	role: Exclude<ProjectRole, "owner">;
};

/** Changes an Editor's or Viewer's role; the Owner changes only by transfer and an Agent may never become Owner. */
export async function updateMemberRole(
	ownerId: string,
	projectId: string,
	input: UpdateMemberRoleInput,
): Promise<void> {
	await db.transaction(async (tx) => {
		await requireOwnerOfActive(tx, ownerId, projectId);
		// the type already excludes it; this refuses a caller that bypassed the type
		if ((input.role as ProjectRole) === "owner")
			throw new ProjectError(
				"The Owner changes only by transfer",
				"role",
				"forbidden",
			);
		const [target] = await tx
			.select({ role: projectMember.role })
			.from(projectMember)
			.where(
				and(
					eq(projectMember.projectId, projectId),
					eq(projectMember.actorKind, input.actorKind),
					eq(projectMember.actorId, input.actorId),
				),
			);
		if (!target)
			throw new ProjectError(
				"This Actor is not a Member",
				"actorId",
				"not_found",
			);
		if (target.role === "owner")
			throw new ProjectError(
				"The Owner's role changes only by transfer",
				"actorId",
				"forbidden",
			);
		await tx
			.update(projectMember)
			.set({ role: input.role })
			.where(
				and(
					eq(projectMember.projectId, projectId),
					eq(projectMember.actorKind, input.actorKind),
					eq(projectMember.actorId, input.actorId),
				),
			);
		await recordMemberEvent(
			tx,
			projectId,
			input.actorKind,
			input.actorId,
			"member_role_changed",
			{ actorKind: input.actorKind, role: input.role },
		);
	});
}

type RemoveMemberInput = {
	actorKind: ProjectMemberKind;
	actorId: string;
};

/**
 * Removes a Member; the Owner must transfer first, so may not remove themselves, and a User who still sponsors an
 * Agent is refused. Only the Member row goes: the api calls `conversations.detachAgent` afterwards for an Agent, so
 * its comment conversations stop.
 */
export async function removeMember(
	ownerId: string,
	projectId: string,
	input: RemoveMemberInput,
): Promise<void> {
	await db.transaction(async (tx) => {
		await requireOwnerOfActive(tx, ownerId, projectId);
		if (input.actorKind === "user" && input.actorId === ownerId)
			throw new ProjectError(
				"The Owner may not remove themselves; transfer ownership first",
				"actorId",
				"forbidden",
			);
		if (input.actorKind === "user") {
			const [{ sponsored }] = await tx
				.select({ sponsored: sql<number>`count(*)::int` })
				.from(projectMember)
				.where(
					and(
						eq(projectMember.projectId, projectId),
						eq(projectMember.actorKind, "agent"),
						eq(projectMember.sponsorUserId, input.actorId),
					),
				);
			if (sponsored > 0)
				throw new ProjectError(
					"This User sponsors Agent Members; reassign or remove them first",
					"actorId",
					"sponsor_has_agents",
				);
		}
		const [removed] = await tx
			.delete(projectMember)
			.where(
				and(
					eq(projectMember.projectId, projectId),
					eq(projectMember.actorKind, input.actorKind),
					eq(projectMember.actorId, input.actorId),
				),
			)
			.returning({ actorId: projectMember.actorId });
		if (!removed)
			throw new ProjectError(
				"This Actor is not a Member",
				"actorId",
				"not_found",
			);
		if (input.actorKind === "agent")
			await tx
				.delete(projectAgentConfig)
				.where(
					and(
						eq(projectAgentConfig.projectId, projectId),
						eq(projectAgentConfig.agentId, input.actorId),
					),
				);
		// a User's private Project Conversations lose their Project context; the transcript stays theirs
		if (input.actorKind === "user") {
			await tx
				.delete(attention)
				.where(
					and(
						eq(attention.projectId, projectId),
						eq(attention.userId, input.actorId),
					),
				);
			await tx
				.update(conversation)
				.set({ contextProjectId: null })
				.where(
					and(
						eq(conversation.contextProjectId, projectId),
						eq(conversation.userId, input.actorId),
					),
				);
			// this User can no longer be the Lead of any Issue in the Project
			const cleared = await tx
				.update(issue)
				.set({ leadUserId: null, updatedAt: new Date() })
				.where(
					and(
						eq(issue.projectId, projectId),
						eq(issue.leadUserId, input.actorId),
					),
				)
				.returning({ id: issue.id });
			for (const row of cleared)
				await recordIssueEvent(
					tx,
					projectId,
					"user",
					ownerId,
					"issue_lead_changed",
					row.id,
					{ previous: input.actorId, next: null },
				);
		}
		await recordMemberEvent(
			tx,
			projectId,
			input.actorKind,
			input.actorId,
			"member_removed",
			{ actorKind: input.actorKind },
		);
	});
	// after the commit, so a stream that re-checks sees them gone
	await notifyProjectAccess(projectId);
}

/**
 * Hands the Project to an existing User Member in one transaction: the old Owner becomes an Editor, then the target
 * becomes the Owner, so the one-owner index never sees two. An Agent id is refused.
 */
export async function transferOwner(
	ownerId: string,
	projectId: string,
	userId: string,
): Promise<void> {
	await db.transaction(async (tx) => {
		await requireOwnerOfActive(tx, ownerId, projectId);
		if (userId === ownerId) return;
		const [agentMember] = await tx
			.select({ actorId: projectMember.actorId })
			.from(projectMember)
			.where(
				and(
					eq(projectMember.projectId, projectId),
					eq(projectMember.actorKind, "agent"),
					eq(projectMember.actorId, userId),
				),
			);
		if (agentMember)
			throw new ProjectError(
				"Only a User may be the Owner",
				"userId",
				"owner_must_be_user",
			);
		const [target] = await tx
			.select({ role: projectMember.role })
			.from(projectMember)
			.where(
				and(
					eq(projectMember.projectId, projectId),
					eq(projectMember.actorKind, "user"),
					eq(projectMember.actorId, userId),
				),
			);
		if (!target)
			throw new ProjectError(
				"Only a User Member may become the Owner",
				"userId",
				"not_found",
			);
		await tx
			.update(projectMember)
			.set({ role: "editor" })
			.where(
				and(
					eq(projectMember.projectId, projectId),
					eq(projectMember.actorKind, "user"),
					eq(projectMember.actorId, ownerId),
				),
			);
		await tx
			.update(projectMember)
			.set({ role: "owner" })
			.where(
				and(
					eq(projectMember.projectId, projectId),
					eq(projectMember.actorKind, "user"),
					eq(projectMember.actorId, userId),
				),
			);
		await recordMemberEvent(
			tx,
			projectId,
			"user",
			ownerId,
			"member_role_changed",
			{ actorKind: "user", role: "editor" },
		);
		await recordMemberEvent(
			tx,
			projectId,
			"user",
			userId,
			"member_role_changed",
			{ actorKind: "user", role: "owner" },
		);
	});
}

/**
 * The Admin's recovery path: hands the Project to any existing User, whether or not they are a Member yet, in one
 * transaction. An Agent id is refused. The old Owner becomes an Editor first, so the one-owner index never sees two.
 */
export async function transferOwnerAsAdmin(
	projectId: string,
	userId: string,
): Promise<void> {
	await db.transaction(async (tx) => {
		const [agentMember] = await tx
			.select({ actorId: projectMember.actorId })
			.from(projectMember)
			.where(
				and(
					eq(projectMember.projectId, projectId),
					eq(projectMember.actorKind, "agent"),
					eq(projectMember.actorId, userId),
				),
			);
		if (agentMember)
			throw new ProjectError(
				"Only a User may be the Owner",
				"userId",
				"owner_must_be_user",
			);
		const [target] = await tx
			.select({ id: user.id })
			.from(user)
			.where(eq(user.id, userId));
		if (!target)
			throw new ProjectError("User not found", "userId", "not_found");
		const [current] = await tx
			.select({ actorId: projectMember.actorId })
			.from(projectMember)
			.where(
				and(
					eq(projectMember.projectId, projectId),
					eq(projectMember.actorKind, "user"),
					eq(projectMember.role, "owner"),
				),
			);
		if (!current)
			throw new ProjectError("Project not found", "project", "not_found");
		if (current.actorId === userId) return;
		await tx
			.update(projectMember)
			.set({ role: "editor" })
			.where(
				and(
					eq(projectMember.projectId, projectId),
					eq(projectMember.actorKind, "user"),
					eq(projectMember.actorId, current.actorId),
				),
			);
		await recordMemberEvent(
			tx,
			projectId,
			"user",
			current.actorId,
			"member_role_changed",
			{ actorKind: "user", role: "editor" },
		);
		const [existing] = await tx
			.select({ actorId: projectMember.actorId })
			.from(projectMember)
			.where(
				and(
					eq(projectMember.projectId, projectId),
					eq(projectMember.actorKind, "user"),
					eq(projectMember.actorId, userId),
				),
			);
		if (existing)
			await tx
				.update(projectMember)
				.set({ role: "owner" })
				.where(
					and(
						eq(projectMember.projectId, projectId),
						eq(projectMember.actorKind, "user"),
						eq(projectMember.actorId, userId),
					),
				);
		else
			await tx.insert(projectMember).values({
				projectId,
				actorKind: "user",
				actorId: userId,
				role: "owner",
			});
		await recordMemberEvent(
			tx,
			projectId,
			"user",
			userId,
			"member_role_changed",
			{ actorKind: "user", role: "owner" },
		);
	});
}

/** Refuses an archive or unarchive of a Project whose purge is under way: it must not come back. */
async function requireNotDeleting(tx: Tx, projectId: string) {
	const [row] = await tx
		.select({ state: project.state })
		.from(project)
		.where(eq(project.id, projectId));
	if (row?.state === "deleting")
		throw new ProjectError(
			"This Project is being deleted",
			"project",
			"deleting",
		);
}

/** Freezes a Project for all its Members; only the Owner may, and the Project stays readable. */
export async function archiveProject(
	ownerId: string,
	id: string,
): Promise<void> {
	await db.transaction(async (tx) => {
		await requireOwner(tx, ownerId, id);
		await requireNotDeleting(tx, id);
		await tx
			.update(project)
			.set({ state: "archived" })
			.where(eq(project.id, id));
	});
}

/**
 * The Admin's archive, the same state change as the Owner's without the Owner check: a Project being purged is
 * refused, and one already archived stays so.
 */
export async function archiveProjectAsAdmin(id: string): Promise<void> {
	await db.transaction(async (tx) => {
		const [row] = await tx
			.select({ state: project.state })
			.from(project)
			.where(eq(project.id, id));
		if (!row)
			throw new ProjectError("Project not found", "project", "not_found");
		if (row.state === "deleting")
			throw new ProjectError(
				"This Project is being deleted",
				"project",
				"deleting",
			);
		await tx
			.update(project)
			.set({ state: "archived" })
			.where(eq(project.id, id));
	});
}

/** Returns an archived Project to active, so its Members may write again; only the Owner may. */
export async function unarchiveProject(
	ownerId: string,
	id: string,
): Promise<void> {
	await db.transaction(async (tx) => {
		await requireOwner(tx, ownerId, id);
		await requireNotDeleting(tx, id);
		await tx.update(project).set({ state: "active" }).where(eq(project.id, id));
	});
}

/**
 * Starts a permanent deletion: only the Owner of an archived Project may, and the Project leaves every list at once.
 * Asking again for one already `deleting` is not an error, so a DELETE may re-enqueue its purge. The purge itself is the
 * caller's, once this has committed.
 */
export async function markDeleting(ownerId: string, id: string): Promise<void> {
	await db.transaction(async (tx) => {
		await requireOwner(tx, ownerId, id);
		const [row] = await tx
			.select({ state: project.state })
			.from(project)
			.where(eq(project.id, id));
		if (!row)
			throw new ProjectError("Project not found", "project", "not_found");
		// already going: the purge has been asked for and may be retried
		if (row.state === "deleting") return;
		if (row.state !== "archived")
			throw new ProjectError(
				"Only an archived Project can be deleted",
				"project",
				"not_archived",
			);
		await tx
			.update(project)
			.set({ state: "deleting" })
			.where(eq(project.id, id));
	});
	// it is unreadable from the commit on: close the streams of its Conversations
	await notifyProjectAccess(id);
}

/** The Projects whose purge has begun, for the worker to take up again after a crash. */
export async function deletingProjects(): Promise<string[]> {
	const rows = await db
		.select({ id: project.id })
		.from(project)
		.where(eq(project.state, "deleting"));
	return rows.map((row) => row.id);
}

/** The purge's last step: the Member rows and the Project row, in one transaction; running it again deletes nothing. */
export async function finishPurge(id: string): Promise<void> {
	await db.transaction(async (tx) => {
		await tx.delete(projectMember).where(eq(projectMember.projectId, id));
		await tx.delete(project).where(eq(project.id, id));
	});
}

/**
 * The Project's Members of both kinds with their roles, the Owner first: a User's name and email, or an Agent's name
 * and description from its Definition. Never credentials.
 */
export async function listMembers(projectId: string) {
	return (
		db
			.select({
				actorKind: projectMember.actorKind,
				actorId: projectMember.actorId,
				role: projectMember.role,
				sponsorUserId: projectMember.sponsorUserId,
				createdAt: projectMember.createdAt,
				name: sql<
					string | null
				>`coalesce(${user.name}, ${agent.definition}->>'name')`,
				email: user.email,
				description: sql<string | null>`${agent.definition}->>'description'`,
			})
			.from(projectMember)
			// a Member whose User or Agent row is gone still counts, and still shows
			.leftJoin(
				user,
				and(
					eq(projectMember.actorKind, "user"),
					eq(user.id, projectMember.actorId),
				),
			)
			.leftJoin(
				agent,
				and(
					eq(projectMember.actorKind, "agent"),
					eq(agent.id, projectMember.actorId),
				),
			)
			.where(eq(projectMember.projectId, projectId))
			.orderBy(
				asc(projectMember.createdAt),
				asc(projectMember.actorKind),
				asc(projectMember.actorId),
			)
	);
}

/** The Actor's role in the Project, or undefined when they are not a Member or its purge has begun. */
export async function projectRole(
	actorKind: ProjectMemberKind,
	actorId: string,
	projectId: string,
): Promise<ProjectRole | undefined> {
	const [row] = await db
		.select({ role: projectMember.role })
		.from(projectMember)
		.innerJoin(project, eq(project.id, projectMember.projectId))
		.where(
			and(
				eq(projectMember.projectId, projectId),
				eq(projectMember.actorKind, actorKind),
				eq(projectMember.actorId, actorId),
				// a Project being purged is unreadable at once, Files included
				ne(project.state, "deleting"),
			),
		);
	return row?.role;
}

/** Refuses unless the Actor is a Member: a non-Member reads as a missing Project. Returns their role. */
export async function requireMember(
	actorKind: ProjectMemberKind,
	actorId: string,
	projectId: string,
): Promise<ProjectRole> {
	const role = await projectRole(actorKind, actorId, projectId);
	if (!role)
		throw new ProjectError("Project not found", "project", "not_found");
	return role;
}

/**
 * Refuses unless the Actor may write: a non-Member reads as missing, a Viewer as forbidden, an archived Project as
 * read-only. Returns their role. The same shape as a Status write.
 */
export async function requireWriter(
	actorKind: ProjectMemberKind,
	actorId: string,
	projectId: string,
): Promise<ProjectRole> {
	const role = await requireMember(actorKind, actorId, projectId);
	if (role === "viewer")
		throw new ProjectError(
			"Only the Owner or an Editor may change this Project",
			"project",
			"forbidden",
		);
	const [row] = await db
		.select({ state: project.state })
		.from(project)
		.where(eq(project.id, projectId));
	if (row?.state !== "active")
		throw new ProjectError(
			"This Project is archived and read-only",
			"project",
			"archived",
		);
	return role;
}

/**
 * The one SQL predicate for read access to a Project: any Member may read it, until its purge begins.
 * Takes the column holding the Project id, so a Conversation's, a File's or the Projects table's all use the same check.
 */
export const readableProject = (
	actorKind: ProjectMemberKind,
	actorId: string,
	projectId: AnyColumn | SQL,
): SQL => sql`exists (
	select 1 from project_member pm
	join project p on p.id = pm.project_id
	where pm.project_id = ${projectId} and pm.actor_kind = ${actorKind} and pm.actor_id = ${actorId}
		and p.state <> 'deleting'
)`;

/** The one SQL predicate for write access to a Project: an Owner or Editor of an active one. */
export const writableProject = (
	actorKind: ProjectMemberKind,
	actorId: string,
	projectId: AnyColumn | SQL,
): SQL => sql`exists (
	select 1 from project_member pm
	join project p on p.id = pm.project_id
	where pm.project_id = ${projectId} and pm.actor_kind = ${actorKind} and pm.actor_id = ${actorId}
		and pm.role in ('owner', 'editor') and p.state = 'active'
)`;
