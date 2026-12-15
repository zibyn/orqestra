import { sql } from "drizzle-orm";
import {
	type AnyPgColumn,
	bigint,
	boolean,
	check,
	customType,
	doublePrecision,
	index,
	integer,
	jsonb,
	pgTable,
	primaryKey,
	serial,
	text,
	timestamp,
	unique,
	uniqueIndex,
	uuid,
} from "drizzle-orm/pg-core";

// drizzle 0.45 has no bytea column; node-postgres reads it as a Buffer
const bytea = customType<{ data: Uint8Array; driverData: Buffer }>({
	dataType: () => "bytea",
	toDriver: (value) => Buffer.from(value),
});

/** Why a Run failed: the User's Spending Limit was used up, or anything else. */
export type RunFailure = "spending_limit" | "error";

/** A Collaborator's role in a Project. */
export type ProjectRole = "owner" | "editor" | "viewer";

/** Who a Project Member is: a User, or an Agent the Project added. */
export type ProjectMemberKind = "user" | "agent";

/** Projects a User may own until an Admin saves another value. */
export const DEFAULT_MAX_PROJECTS_PER_USER = 20;

/** Collaborators a Project may have, including its Owner, until an Admin saves another value. */
export const DEFAULT_MAX_COLLABORATORS_PER_PROJECT = 20;

// A durable shared scope: its Conversations and Files, a Brief, and its Collaborators; Admins do not read its content
export const project = pgTable(
	"project",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		name: text("name").notNull(),
		description: text("description").default("").notNull(),
		// Markdown, injected into a Project Conversation's Run (a later ticket)
		brief: text("brief").default("").notNull(),
		// the last Issue Number handed out in this Project; numbers start at 1 and are never reused
		issueCounter: integer("issue_counter").default(0).notNull(),
		// active: read and write; archived: read only; deleting: a purge is under way
		state: text("state")
			.$type<"active" | "archived" | "deleting">()
			.default("active")
			.notNull(),
		// the shared Workspace's Sandbox, in a later phase; null until then
		sandboxId: text("sandbox_id"),
		volumeId: text("volume_id"),
		createdAt: timestamp("created_at").defaultNow().notNull(),
		updatedAt: timestamp("updated_at")
			.defaultNow()
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		check(
			"project_state",
			sql`${table.state} in ('active', 'archived', 'deleting')`,
		),
		check(
			"project_name_length",
			sql`char_length(${table.name}) between 1 and 100`,
		),
		check(
			"project_description_length",
			sql`char_length(${table.description}) <= 500`,
		),
		check("project_brief_length", sql`char_length(${table.brief}) <= 20000`),
	],
);

// A User or Agent in a Project, with one role; exactly one Owner per Project, and only a User may be Owner
export const projectMember = pgTable(
	"project_member",
	{
		projectId: uuid("project_id")
			.notNull()
			.references(() => project.id, { onDelete: "cascade" }),
		// the User's Polaris `sub`, or the Agent Definition's id
		actorKind: text("actor_kind").$type<ProjectMemberKind>().notNull(),
		actorId: text("actor_id").notNull(),
		role: text("role").$type<ProjectRole>().notNull(),
		// the Sponsor of an Agent Member; null for a User
		sponsorUserId: text("sponsor_user_id"),
		createdAt: timestamp("created_at", { withTimezone: true })
			.defaultNow()
			.notNull(),
	},
	(table) => [
		primaryKey({ columns: [table.projectId, table.actorKind, table.actorId] }),
		check(
			"project_member_actor_kind",
			sql`${table.actorKind} in ('user', 'agent')`,
		),
		check(
			"project_member_role",
			sql`${table.role} in ('owner', 'editor', 'viewer')`,
		),
		// an Agent cannot own a Project
		check(
			"project_member_owner_is_user",
			sql`${table.role} <> 'owner' or ${table.actorKind} = 'user'`,
		),
		// an Agent Member always has a Sponsor; a User Member never has one
		check(
			"project_member_agent_sponsor",
			sql`${table.actorKind} <> 'agent' or ${table.sponsorUserId} is not null`,
		),
		check(
			"project_member_user_sponsor",
			sql`${table.actorKind} <> 'user' or ${table.sponsorUserId} is null`,
		),
		uniqueIndex("project_member_one_owner")
			.on(table.projectId)
			.where(sql`${table.role} = 'owner'`),
		// the Projects an Actor takes part in
		index("project_member_actor_idx").on(
			table.actorKind,
			table.actorId,
			table.projectId,
		),
	],
);

/** A Status's semantics: it starts the work, keeps it moving, finishes it, or drops it. */
export type IssueStatusType = "todo" | "active" | "done" | "canceled";

/** An Issue's priority. */
export type IssuePriority = "low" | "normal" | "high" | "urgent";

/** The controlled types a Project-defined Field may have. */
export type FieldType =
	| "text"
	| "number"
	| "select"
	| "multi_select"
	| "date"
	| "person"
	| "url"
	| "checkbox";

/** A select / multi_select Field's choice. */
export type FieldOption = { id: string; label: string; color?: string };

// A Project's Issue Statuses, managed by the Project itself
export const issueStatus = pgTable(
	"issue_status",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		projectId: uuid("project_id")
			.notNull()
			.references(() => project.id, { onDelete: "cascade" }),
		name: text("name").notNull(),
		type: text("type").$type<IssueStatusType>().notNull(),
		position: integer("position").notNull(),
		createdAt: timestamp("created_at", { withTimezone: true })
			.defaultNow()
			.notNull(),
	},
	(table) => [
		unique().on(table.projectId, table.name),
		check(
			"issue_status_type",
			sql`${table.type} in ('todo', 'active', 'done', 'canceled')`,
		),
		check(
			"issue_status_name_length",
			sql`char_length(${table.name}) between 1 and 50`,
		),
		index("issue_status_project_idx").on(table.projectId, table.position),
	],
);

// A Project's Issue Types; its default decides the Type of a new Issue
export const issueType = pgTable(
	"issue_type",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		projectId: uuid("project_id")
			.notNull()
			.references(() => project.id, { onDelete: "cascade" }),
		name: text("name").notNull(),
		icon: text("icon"),
		color: text("color"),
		position: integer("position").notNull(),
		isDefault: boolean("is_default").default(false).notNull(),
		createdAt: timestamp("created_at", { withTimezone: true })
			.defaultNow()
			.notNull(),
	},
	(table) => [
		unique().on(table.projectId, table.name),
		check(
			"issue_type_name_length",
			sql`char_length(${table.name}) between 1 and 50`,
		),
		uniqueIndex("issue_type_one_default")
			.on(table.projectId)
			.where(sql`${table.isDefault}`),
	],
);

// A Project-level custom Field; `key` is the stable slug API and Agent calls use
export const fieldDefinition = pgTable(
	"field_definition",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		projectId: uuid("project_id")
			.notNull()
			.references(() => project.id, { onDelete: "cascade" }),
		key: text("key").notNull(),
		name: text("name").notNull(),
		type: text("type").$type<FieldType>().notNull(),
		options: jsonb("options").$type<FieldOption[]>().default([]).notNull(),
		createdAt: timestamp("created_at", { withTimezone: true })
			.defaultNow()
			.notNull(),
	},
	(table) => [
		unique().on(table.projectId, table.key),
		check(
			"field_definition_type",
			sql`${table.type} in ('text', 'number', 'select', 'multi_select', 'date', 'person', 'url', 'checkbox')`,
		),
		check(
			"field_definition_key_length",
			sql`char_length(${table.key}) between 1 and 40`,
		),
		check(
			"field_definition_name_length",
			sql`char_length(${table.name}) between 1 and 80`,
		),
		index("field_definition_project_idx").on(table.projectId, table.name),
	],
);

// Which Fields an Issue Type shows, which of them are required, and in what order
export const issueTypeField = pgTable(
	"issue_type_field",
	{
		issueTypeId: uuid("issue_type_id")
			.notNull()
			.references(() => issueType.id, { onDelete: "cascade" }),
		fieldId: uuid("field_id")
			.notNull()
			.references(() => fieldDefinition.id, { onDelete: "cascade" }),
		required: boolean("required").default(false).notNull(),
		position: integer("position").default(0).notNull(),
	},
	(table) => [primaryKey({ columns: [table.issueTypeId, table.fieldId] })],
);

// A token of work in a Project; its Type decides which custom Fields apply
export const issue = pgTable(
	"issue",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		projectId: uuid("project_id")
			.notNull()
			.references(() => project.id, { onDelete: "cascade" }),
		// immutable, unique within its Project, shown as #N; never reused after deletion
		number: integer("number").notNull(),
		// the Parent Issue in the same Project; deleting it unparents its direct children
		parentId: uuid("parent_id").references((): AnyPgColumn => issue.id, {
			onDelete: "set null",
		}),
		// the optional human Lead: a User Member of the Project, not a permission; null when none
		leadUserId: text("lead_user_id"),
		// no cascade: a Type in use cannot be deleted
		typeId: uuid("type_id")
			.notNull()
			.references(() => issueType.id),
		title: text("title").notNull(),
		body: text("body").default("").notNull(),
		// no cascade: a Status in use cannot be deleted
		statusId: uuid("status_id")
			.notNull()
			.references(() => issueStatus.id),
		createdByKind: text("created_by_kind").$type<ProjectMemberKind>().notNull(),
		createdById: text("created_by_id").notNull(),
		priority: text("priority")
			.$type<IssuePriority>()
			.default("normal")
			.notNull(),
		dueAt: timestamp("due_at", { withTimezone: true }),
		createdAt: timestamp("created_at", { withTimezone: true })
			.defaultNow()
			.notNull(),
		updatedAt: timestamp("updated_at", { withTimezone: true })
			.defaultNow()
			.notNull(),
	},
	(table) => [
		unique().on(table.projectId, table.number),
		check(
			"issue_created_by_kind",
			sql`${table.createdByKind} in ('user', 'agent')`,
		),
		check(
			"issue_priority",
			sql`${table.priority} in ('low', 'normal', 'high', 'urgent')`,
		),
		check(
			"issue_title_length",
			sql`char_length(${table.title}) between 1 and 200`,
		),
		check("issue_body_length", sql`char_length(${table.body}) <= 20000`),
		check("issue_parent_not_self", sql`${table.parentId} <> ${table.id}`),
		index("issue_parent_idx").on(table.projectId, table.parentId),
		index("issue_lead_idx").on(table.projectId, table.leadUserId),
		index("issue_project_idx").on(
			table.projectId,
			table.statusId,
			table.updatedAt.desc(),
			table.id.desc(),
		),
		index("issue_type_idx").on(
			table.projectId,
			table.typeId,
			table.updatedAt.desc(),
		),
		index("issue_creator_idx").on(
			table.createdByKind,
			table.createdById,
			table.updatedAt.desc(),
		),
	],
);

// Who takes part in an Issue's contract, apart from the authors of its comment Conversation
export const issueParticipant = pgTable(
	"issue_participant",
	{
		issueId: uuid("issue_id")
			.notNull()
			.references(() => issue.id, { onDelete: "cascade" }),
		actorKind: text("actor_kind").$type<ProjectMemberKind>().notNull(),
		actorId: text("actor_id").notNull(),
		addedByKind: text("added_by_kind").$type<ProjectMemberKind>().notNull(),
		addedById: text("added_by_id").notNull(),
		createdAt: timestamp("created_at", { withTimezone: true })
			.defaultNow()
			.notNull(),
	},
	(table) => [
		primaryKey({ columns: [table.issueId, table.actorKind, table.actorId] }),
		check(
			"issue_participant_actor_kind",
			sql`${table.actorKind} in ('user', 'agent')`,
		),
		check(
			"issue_participant_added_by_kind",
			sql`${table.addedByKind} in ('user', 'agent')`,
		),
		index("issue_participant_actor_idx").on(
			table.actorKind,
			table.actorId,
			table.issueId,
		),
	],
);

/** How an Issue Relation is stored: `blocks` is directed blocker -> blocked; `related` is symmetric. */
export type IssueRelationKind = "blocks" | "related";

// A display-only relation between two Issues of the same Project
export const issueRelation = pgTable(
	"issue_relation",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		projectId: uuid("project_id")
			.notNull()
			.references(() => project.id, { onDelete: "cascade" }),
		issueId: uuid("issue_id")
			.notNull()
			.references(() => issue.id, { onDelete: "cascade" }),
		relatedIssueId: uuid("related_issue_id")
			.notNull()
			.references(() => issue.id, { onDelete: "cascade" }),
		kind: text("kind").$type<IssueRelationKind>().notNull(),
		createdByKind: text("created_by_kind").$type<ProjectMemberKind>().notNull(),
		createdById: text("created_by_id").notNull(),
		createdAt: timestamp("created_at", { withTimezone: true })
			.defaultNow()
			.notNull(),
	},
	(table) => [
		check("issue_relation_kind", sql`${table.kind} in ('blocks', 'related')`),
		check(
			"issue_relation_not_self",
			sql`${table.issueId} <> ${table.relatedIssueId}`,
		),
		check(
			"issue_relation_related_order",
			sql`${table.kind} <> 'related' or ${table.issueId} < ${table.relatedIssueId}`,
		),
		check(
			"issue_relation_created_by_kind",
			sql`${table.createdByKind} in ('user', 'agent')`,
		),
		uniqueIndex("issue_relation_pair_unique").on(
			table.projectId,
			sql`least(${table.issueId}, ${table.relatedIssueId})`,
			sql`greatest(${table.issueId}, ${table.relatedIssueId})`,
		),
		index("issue_relation_issue_idx").on(table.issueId),
		index("issue_relation_related_issue_idx").on(table.relatedIssueId),
	],
);

// A custom Field's value on an Issue; the service allows only Fields its Type shows
export const issueFieldValue = pgTable(
	"issue_field_value",
	{
		issueId: uuid("issue_id")
			.notNull()
			.references(() => issue.id, { onDelete: "cascade" }),
		fieldId: uuid("field_id")
			.notNull()
			.references(() => fieldDefinition.id, { onDelete: "cascade" }),
		value: jsonb("value").notNull(),
	},
	(table) => [primaryKey({ columns: [table.issueId, table.fieldId] })],
);

/** What a Link points at. */
export type LinkKind = "url" | "pull_request" | "document";

/** Why a User was put in their Inbox. */
export type AttentionReason =
	| "mention"
	| "reply"
	| "assigned"
	| "question"
	| "run_failed";

/** What a Project Event records. */
export type ProjectEventKind =
	| "issue_created"
	| "issue_deleted"
	| "status_changed"
	| "issue_lead_changed"
	| "issue_participant_added"
	| "issue_participant_removed"
	| "issue_parent_changed"
	| "issue_relation_added"
	| "issue_relation_removed"
	| "link_added"
	| "link_removed"
	| "run_started"
	| "run_ended"
	| "member_added"
	| "member_removed"
	| "member_role_changed"
	| "project_update_posted"
	| "project_update_edited"
	| "project_update_deleted"
	| "agent_config_changed";

/** How a Project Update says the Project is doing. */
export type ProjectUpdateHealth = "on_track" | "at_risk" | "off_track";

/** How a Project Agent Member should approach actions in Runs within this Project; guidance only. */
export type ProjectAgentRunMode =
	| "plan_first"
	| "ask_sensitive"
	| "auto_until_review";

/** Who a saved Issue view is for: everyone in the Project, or just its owner. */
export type ProjectViewScope = "shared" | "personal";

// Visible only to its owner: every query filters on userId, Admins included
export const conversation = pgTable(
	"conversation",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		// the owner's Polaris `sub`; Polaris owns the User pool, so there is no local user table
		userId: text("user_id").notNull(),
		// the User whose latest message started the Run, in a shared Project Conversation; null for a personal one. No foreign key
		actorId: text("actor_id"),
		// the Project it belongs to, fixed when it starts; null for a personal Conversation. A Subagent copies its parent's
		projectId: uuid("project_id").references(() => project.id, {
			onDelete: "cascade",
		}),
		// the Project a private Conversation is about; null for personal Conversations. Kept when the
		// Project or the User's membership goes, so the transcript stays readable
		contextProjectId: uuid("context_project_id").references(() => project.id, {
			onDelete: "set null",
		}),
		// the Issue whose hidden comment feed this top-level Conversation is; deleted with the Issue
		issueId: uuid("issue_id").references(() => issue.id, {
			onDelete: "cascade",
		}),
		// a Subagent's Conversation sits under the one that started it; null for top-level ones
		parentId: uuid("parent_id").references((): AnyPgColumn => conversation.id, {
			onDelete: "cascade",
		}),
		// the top-level Conversation of its tree (itself for a top-level one) and how deep it sits under it;
		// the conversation_tree trigger sets both from parentId on insert
		rootId: uuid("root_id")
			.notNull()
			.references((): AnyPgColumn => conversation.id, { onDelete: "cascade" })
			.$defaultFn(() => sql`null`),
		depth: integer("depth").default(0).notNull(),
		// fixed once the first message is sent; null: the built-in general worker (Subagents only)
		agentId: text("agent_id"),
		// null until generated after the first reply
		title: text("title"),
		titleEdited: boolean("title_edited").default(false).notNull(),
		// "failed" lets the UI offer a retry
		status: text("status")
			.$type<"idle" | "running" | "failed">()
			.default("idle")
			.notNull(),
		// why the last Run failed, for the UI's text; meaningful only while status is "failed"
		failure: text("failure").$type<RunFailure>(),
		// the BullMQ job id of the latest Run, so queueing that Run twice adds one job
		jobId: text("job_id"),
		// the job of a Run the User stopped: one a worker took before it heard the Stop learns of it here
		stoppedJobId: text("stopped_job_id"),
		// the job whose open delivered the latest Run's first inputs: a start that could not queue that Run leaves it to that job
		openedJobId: text("opened_job_id"),
		// on a root: Subagents its tree's Agents started or continued since the User's last message
		subagentsSinceUser: integer("subagents_since_user").default(0).notNull(),
		// its orrery Sandbox, created the first time its Agent needs one; null until then
		sandboxId: text("sandbox_id"),
		// an Incognito Conversation, chosen when it starts: no memory, and Recall never finds it; false for Subagents, which go by their parent's
		incognito: boolean("incognito").default(false).notNull(),
		// its Runs are Unattended Runs, under the Limits' step and wall-clock caps: an input with an `origin` sets it, a User message clears it; Subagents go by their root's
		unattended: boolean("unattended").default(false).notNull(),
		// a top-level Run ended with a reply the User has yet to open; never set on a Subagent's
		unread: boolean("unread").default(false).notNull(),
		// its last Run ended with a Question (`ask_user`); the User's next message clears it
		awaitingReply: boolean("awaiting_reply").default(false).notNull(),
		// a Firing of this Scheduled Task started it: it shows under the task, not in the ordinary list; null again once the task is deleted
		scheduledTaskId: uuid("scheduled_task_id").references(
			(): AnyPgColumn => scheduledTask.id,
			{ onDelete: "set null" },
		),
		// Timers that rang since the User's last message, which only so many may (the Limits' timer_rings_per_user_message)
		timerRingsSinceUser: integer("timer_rings_since_user").default(0).notNull(),
		createdAt: timestamp("created_at").defaultNow().notNull(),
		updatedAt: timestamp("updated_at")
			.defaultNow()
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		index("conversation_userId_idx").on(table.userId),
		index("conversation_scheduledTaskId_idx").on(table.scheduledTaskId),
		index("conversation_rootId_idx").on(table.rootId),
		// a Project's top-level list, newest first; Subagents and Firings stay under their parent
		index("conversation_project_idx")
			.on(table.projectId, table.updatedAt.desc(), table.id.desc())
			.where(
				sql`${table.parentId} is null and ${table.scheduledTaskId} is null`,
			),
		// a private Project Conversation is about its Project
		check(
			"conversation_project_scope",
			sql`not (${table.projectId} is not null and ${table.contextProjectId} is not null)`,
		),
		// an Issue's hidden Conversation is a Project Conversation
		check(
			"conversation_issue_needs_project",
			sql`${table.issueId} is null or ${table.projectId} is not null`,
		),
		// an Issue's comment Conversation, newest first
		index("conversation_issue_idx")
			.on(table.issueId, table.createdAt.desc())
			.where(sql`${table.issueId} is not null`),
		// an Issue owns exactly one top-level comment Conversation
		uniqueIndex("conversation_issue_unique")
			.on(table.issueId)
			.where(sql`${table.issueId} is not null and ${table.parentId} is null`),
		// a Project's private Conversations, newest first; Subagents and Firings stay under their parent
		index("conversation_contextProject_idx")
			.on(table.contextProjectId, table.updatedAt.desc(), table.id.desc())
			.where(
				sql`${table.parentId} is null and ${table.scheduledTaskId} is null`,
			),
		// the global Agents page's top-level Agent sessions, newest first
		index("conversation_agent_idx")
			.on(table.updatedAt.desc(), table.id.desc())
			.where(sql`${table.parentId} is null and ${table.agentId} is not null`),
	],
);

// How far a User has read a Conversation; its unread count is the messages after lastReadMessageId
export const conversationRead = pgTable(
	"conversation_read",
	{
		conversationId: uuid("conversation_id")
			.notNull()
			.references(() => conversation.id, { onDelete: "cascade" }),
		// the User's Polaris `sub`
		userId: text("user_id").notNull(),
		lastReadMessageId: bigint("last_read_message_id", {
			mode: "number",
		}).notNull(),
		updatedAt: timestamp("updated_at", { withTimezone: true })
			.defaultNow()
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [primaryKey({ columns: [table.conversationId, table.userId] })],
);

export type InputOrigin = "task" | "timer" | IntegrationKind;

/** When a Scheduled Task fires: once at an ISO time, every so many seconds, or by a cron expression in the task's time zone. */
export type Schedule =
	| { kind: "once"; at: string }
	| { kind: "every"; seconds: number }
	| { kind: "cron"; expr: string };

// A User's Scheduled Tasks; like Conversations, visible only to their owner, Admins included
export const scheduledTask = pgTable(
	"scheduled_task",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		// the owner's Polaris `sub`
		userId: text("user_id").notNull(),
		name: text("name").notNull(),
		prompt: text("prompt").notNull(),
		agentId: text("agent_id").notNull(),
		// `provider/id`
		model: text("model").notNull(),
		thinkingLevel: text("thinking_level").notNull(),
		schedule: jsonb("schedule").$type<Schedule>().notNull(),
		// recurring tasks only: no Firing after it
		endsAt: timestamp("ends_at", { withTimezone: true }),
		// IANA; a cron expression is read in it
		timeZone: text("time_zone").notNull(),
		incognito: boolean("incognito").notNull(),
		alertOnComplete: boolean("alert_on_complete").default(true).notNull(),
		// active: it fires; paused by the User; auto_paused by three failed Firings in a row; finished: fired once, or ran past ends_at
		state: text("state")
			.$type<"active" | "paused" | "auto_paused" | "finished">()
			.notNull(),
		// failed Firings since the last one that was not; skipped ones do not count
		consecutiveFailures: integer("consecutive_failures").default(0).notNull(),
		createdAt: timestamp("created_at").defaultNow().notNull(),
		updatedAt: timestamp("updated_at")
			.defaultNow()
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [index("scheduled_task_userId_idx").on(table.userId)],
);

export type FiringOutcome =
	| "running"
	| "completed"
	| "partial"
	| "question"
	| "skipped"
	| "failed";

// One row per Firing of a Scheduled Task, gone with it
export const firing = pgTable(
	"firing",
	{
		id: serial("id").primaryKey(),
		taskId: uuid("task_id")
			.notNull()
			.references(() => scheduledTask.id, { onDelete: "cascade" }),
		firedAt: timestamp("fired_at").defaultNow().notNull(),
		// running until its Conversation's Run ends with its whole tree done (every Subagent and Background Call), then how that Run ended
		outcome: text("outcome").$type<FiringOutcome>().notNull(),
		// why it was skipped or failed before starting a Conversation: previous_running, spending_limit, agent_unavailable or model_disabled
		reason: text("reason"),
		// null when it was skipped, or failed before starting one
		conversationId: uuid("conversation_id").references(() => conversation.id, {
			onDelete: "set null",
		}),
	},
	(table) => [
		index("firing_taskId_idx").on(table.taskId),
		index("firing_conversationId_idx").on(table.conversationId),
	],
);

// Completed messages only; a reply is written once it finishes streaming
export const message = pgTable(
	"message",
	{
		id: serial("id").primaryKey(),
		conversationId: uuid("conversation_id")
			.notNull()
			.references(() => conversation.id, { onDelete: "cascade" }),
		// who wrote it; null on messages from before authorship was recorded
		authorKind: text("author_kind").$type<ProjectMemberKind>(),
		authorId: text("author_id"),
		// pi's UserMessage / AssistantMessage as-is, including DeepSeek reasoning_content (thinkingSignature)
		message: jsonb("message").notNull(),
		// `provider/id` and thinking level picked for (user) or used by (assistant) this message
		model: text("model").notNull(),
		thinkingLevel: text("thinking_level").notNull(),
		// a delivered Notification: the Subagent's Conversation it came from
		subagentId: uuid("subagent_id"),
		// a delivered Notification: the Background Call it reports on
		backgroundCallId: uuid("background_call_id"),
		// as in `inbox`
		origin: text("origin").$type<InputOrigin>(),
		// what Recall searches: a user or assistant message's text, without thinking or Tool calls; null for other messages
		text: text("text").generatedAlwaysAs(sql`message_text(message)`),
		// the Issue comment this replies to; one reply level only, and a deleted parent leaves its replies top-level
		replyToId: integer("reply_to_id").references(
			(): AnyPgColumn => message.id,
			{
				onDelete: "set null",
			},
		),
		createdAt: timestamp("created_at").defaultNow().notNull(),
	},
	(table) => [
		index("message_conversationId_idx").on(table.conversationId),
		index("message_replyToId_idx").on(table.replyToId),
		// ILIKE rather than tsvector, which does not segment Chinese
		index("message_text_trgm_idx").using("gin", table.text.op("gin_trgm_ops")),
	],
);

// A User or Agent a message names; the sender resolves the names and writes these rows
export const messageMention = pgTable(
	"message_mention",
	{
		messageId: bigint("message_id", { mode: "number" })
			.notNull()
			.references(() => message.id, { onDelete: "cascade" }),
		actorKind: text("actor_kind").$type<ProjectMemberKind>().notNull(),
		actorId: text("actor_id").notNull(),
	},
	(table) => [
		primaryKey({ columns: [table.messageId, table.actorKind, table.actorId] }),
		check(
			"message_mention_actor_kind",
			sql`${table.actorKind} in ('user', 'agent')`,
		),
		index("message_mention_actor_idx").on(
			table.actorKind,
			table.actorId,
			table.messageId,
		),
	],
);

// An Issue or Project File a private Project Conversation's message references; the Run injects the content
export const messageReference = pgTable(
	"message_reference",
	{
		id: serial("id").primaryKey(),
		messageId: bigint("message_id", { mode: "number" })
			.notNull()
			.references(() => message.id, { onDelete: "cascade" }),
		subjectKind: text("subject_kind").$type<"issue" | "file">().notNull(),
		// the Issue's or library File's id; no foreign key, since it points at one of two tables
		subjectId: uuid("subject_id").notNull(),
		createdAt: timestamp("created_at").defaultNow().notNull(),
	},
	(table) => [
		check(
			"message_reference_subject_kind",
			sql`${table.subjectKind} in ('issue', 'file')`,
		),
		unique().on(table.messageId, table.subjectKind, table.subjectId),
		index("message_reference_message_idx").on(table.messageId),
	],
);

// A titled URL, pull request or document attached to one Issue; files are a message's Attachments
export const link = pgTable(
	"link",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		projectId: uuid("project_id")
			.notNull()
			.references(() => project.id, { onDelete: "cascade" }),
		subjectKind: text("subject_kind").$type<"issue">().notNull(),
		// the Issue's id; no foreign key, since it is the service that checks it
		subjectId: uuid("subject_id").notNull(),
		kind: text("kind").$type<LinkKind>().default("url").notNull(),
		url: text("url").notNull(),
		title: text("title").default("").notNull(),
		createdByKind: text("created_by_kind").$type<ProjectMemberKind>().notNull(),
		createdById: text("created_by_id").notNull(),
		createdAt: timestamp("created_at", { withTimezone: true })
			.defaultNow()
			.notNull(),
	},
	(table) => [
		check("link_subject_kind", sql`${table.subjectKind} in ('issue')`),
		check(
			"link_kind",
			sql`${table.kind} in ('url', 'pull_request', 'document')`,
		),
		check("link_url_not_empty", sql`${table.url} <> ''`),
		check(
			"link_created_by_kind",
			sql`${table.createdByKind} in ('user', 'agent')`,
		),
		index("link_subject_idx").on(
			table.subjectKind,
			table.subjectId,
			table.createdAt.desc(),
		),
		index("link_project_idx").on(table.projectId, table.createdAt.desc()),
	],
);

// One User's reason for an Inbox item; Agents have no Inbox
export const attention = pgTable(
	"attention",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		// the recipient's Polaris `sub`
		userId: text("user_id").notNull(),
		projectId: uuid("project_id").references(() => project.id, {
			onDelete: "cascade",
		}),
		reason: text("reason").$type<AttentionReason>().notNull(),
		subjectKind: text("subject_kind").$type<"issue" | "message">().notNull(),
		subjectId: text("subject_id").notNull(),
		// the Conversation and message to navigate to; not what the Attention is about
		conversationId: uuid("conversation_id").references(() => conversation.id, {
			onDelete: "cascade",
		}),
		messageId: bigint("message_id", { mode: "number" }).references(
			() => message.id,
			{ onDelete: "cascade" },
		),
		actorKind: text("actor_kind")
			.$type<ProjectMemberKind | "system">()
			.notNull(),
		actorId: text("actor_id").notNull(),
		readAt: timestamp("read_at", { withTimezone: true }),
		createdAt: timestamp("created_at", { withTimezone: true })
			.defaultNow()
			.notNull(),
	},
	(table) => [
		check(
			"attention_reason",
			sql`${table.reason} in ('mention', 'reply', 'assigned', 'question', 'run_failed')`,
		),
		check(
			"attention_subject_kind",
			sql`${table.subjectKind} in ('issue', 'message')`,
		),
		check(
			"attention_actor_kind",
			sql`${table.actorKind} in ('user', 'agent', 'system')`,
		),
		index("attention_user_idx").on(
			table.userId,
			table.readAt,
			table.createdAt.desc(),
		),
		index("attention_project_idx").on(
			table.projectId,
			table.userId,
			table.readAt,
		),
		index("attention_subject_idx").on(table.subjectKind, table.subjectId),
	],
);

// A Project's append-only Activity log; messages are not Events
export const projectEvent = pgTable(
	"project_event",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		projectId: uuid("project_id")
			.notNull()
			.references(() => project.id, { onDelete: "cascade" }),
		actorKind: text("actor_kind")
			.$type<ProjectMemberKind | "system">()
			.notNull(),
		actorId: text("actor_id").notNull(),
		kind: text("kind").$type<ProjectEventKind>().notNull(),
		subjectKind: text("subject_kind")
			.$type<"issue" | "link" | "member" | "project_update">()
			.notNull(),
		subjectId: text("subject_id").notNull(),
		payload: jsonb("payload").default({}).notNull(),
		createdAt: timestamp("created_at", { withTimezone: true })
			.defaultNow()
			.notNull(),
	},
	(table) => [
		check(
			"project_event_actor_kind",
			sql`${table.actorKind} in ('user', 'agent', 'system')`,
		),
		check(
			"project_event_kind",
			sql`${table.kind} in (
				'issue_created', 'issue_deleted', 'status_changed', 'issue_lead_changed',
				'issue_participant_added', 'issue_participant_removed',
				'issue_parent_changed',
				'issue_relation_added', 'issue_relation_removed',
				'link_added', 'link_removed',
				'run_started', 'run_ended',
				'member_added', 'member_removed', 'member_role_changed',
				'project_update_posted', 'project_update_edited', 'project_update_deleted',
				'agent_config_changed'
			)`,
		),
		check(
			"project_event_subject_kind",
			sql`${table.subjectKind} in ('issue', 'link', 'member', 'project_update')`,
		),
		index("project_event_project_idx").on(
			table.projectId,
			table.createdAt,
			table.id,
		),
		index("project_event_subject_idx").on(
			table.subjectKind,
			table.subjectId,
			table.createdAt,
		),
	],
);

// A Project's status update: health and Markdown, editable and deletable by its creator; separate from an Issue's Status
export const projectUpdate = pgTable(
	"project_update",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		projectId: uuid("project_id")
			.notNull()
			.references(() => project.id, { onDelete: "cascade" }),
		authorUserId: text("author_user_id").notNull(),
		health: text("health").$type<ProjectUpdateHealth>().notNull(),
		body: text("body").notNull(),
		createdAt: timestamp("created_at", { withTimezone: true })
			.defaultNow()
			.notNull(),
		updatedAt: timestamp("updated_at", { withTimezone: true })
			.defaultNow()
			.notNull(),
	},
	(table) => [
		check(
			"project_update_health",
			sql`${table.health} in ('on_track', 'at_risk', 'off_track')`,
		),
		check(
			"project_update_body_length",
			sql`char_length(${table.body}) <= 20000`,
		),
		index("project_update_project_idx").on(
			table.projectId,
			table.createdAt.desc(),
			table.id.desc(),
		),
	],
);

// One Agent Member's configuration inside a Project: guidance, runMode and an optional Skill subset
export const projectAgentConfig = pgTable(
	"project_agent_config",
	{
		projectId: uuid("project_id")
			.notNull()
			.references(() => project.id, { onDelete: "cascade" }),
		agentId: text("agent_id").notNull(),
		guidance: text("guidance").default("").notNull(),
		runMode: text("run_mode")
			.$type<ProjectAgentRunMode>()
			.default("ask_sensitive")
			.notNull(),
		// null: inherit every Skill the Agent Definition allows
		allowedSkillIds: jsonb("allowed_skill_ids").$type<string[] | null>(),
		updatedByUserId: text("updated_by_user_id").notNull(),
		updatedAt: timestamp("updated_at", { withTimezone: true })
			.defaultNow()
			.notNull(),
	},
	(table) => [
		primaryKey({ columns: [table.projectId, table.agentId] }),
		check(
			"project_agent_config_guidance_length",
			sql`char_length(${table.guidance}) <= 20000`,
		),
		check(
			"project_agent_config_run_mode",
			sql`${table.runMode} in ('plan_first', 'ask_sensitive', 'auto_until_review')`,
		),
		check(
			"project_agent_config_allowed_skill_ids",
			sql`${table.allowedSkillIds} is null or jsonb_typeof(${table.allowedSkillIds}) = 'array'`,
		),
	],
);

// A named saved view of a Project's Issues: shared with every Member or personal to its owner
export const projectView = pgTable(
	"project_view",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		projectId: uuid("project_id")
			.notNull()
			.references(() => project.id, { onDelete: "cascade" }),
		name: text("name").notNull(),
		scope: text("scope").$type<ProjectViewScope>().notNull(),
		// the owner of a personal view; null for a shared one
		ownerUserId: text("owner_user_id"),
		config: jsonb("config").$type<Record<string, unknown>>().notNull(),
		position: integer("position").default(0).notNull(),
		isDefault: boolean("is_default").default(false).notNull(),
		createdByUserId: text("created_by_user_id").notNull(),
		createdAt: timestamp("created_at", { withTimezone: true })
			.defaultNow()
			.notNull(),
		updatedAt: timestamp("updated_at", { withTimezone: true })
			.defaultNow()
			.notNull(),
	},
	(table) => [
		check(
			"project_view_name_length",
			sql`char_length(${table.name}) between 1 and 60`,
		),
		check("project_view_scope", sql`${table.scope} in ('shared', 'personal')`),
		check(
			"project_view_owner",
			sql`(${table.scope} = 'personal' and ${table.ownerUserId} is not null) or (${table.scope} = 'shared' and ${table.ownerUserId} is null)`,
		),
		check(
			"project_view_config_object",
			sql`jsonb_typeof(${table.config}) = 'object'`,
		),
		// at most one default per Project for shared views, and one per User for personal ones
		uniqueIndex("project_view_one_default")
			.on(table.projectId, table.scope, sql`coalesce(${table.ownerUserId}, '')`)
			.where(sql`${table.isDefault}`),
		index("project_view_project_idx").on(
			table.projectId,
			table.scope,
			table.ownerUserId,
			table.position,
		),
	],
);

// A Project-defined prefill for new Issues: default Type, Status, priority, Field values and body
export const issueTemplate = pgTable(
	"issue_template",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		projectId: uuid("project_id")
			.notNull()
			.references(() => project.id, { onDelete: "cascade" }),
		name: text("name").notNull(),
		// a deleted Type or Status clears the template's reference rather than deleting the template
		typeId: uuid("type_id").references(() => issueType.id, {
			onDelete: "set null",
		}),
		statusId: uuid("status_id").references(() => issueStatus.id, {
			onDelete: "set null",
		}),
		priority: text("priority").$type<IssuePriority>(),
		// Field defaults keyed by Field key; keys of deleted Fields are ignored on apply
		fieldValues: jsonb("field_values")
			.$type<Record<string, unknown>>()
			.default({})
			.notNull(),
		body: text("body").default("").notNull(),
		position: integer("position").default(0).notNull(),
		createdByKind: text("created_by_kind").$type<ProjectMemberKind>().notNull(),
		createdById: text("created_by_id").notNull(),
		createdAt: timestamp("created_at", { withTimezone: true })
			.defaultNow()
			.notNull(),
		updatedAt: timestamp("updated_at", { withTimezone: true })
			.defaultNow()
			.notNull(),
	},
	(table) => [
		check(
			"issue_template_name_length",
			sql`char_length(${table.name}) between 1 and 60`,
		),
		check(
			"issue_template_priority",
			sql`${table.priority} is null or ${table.priority} in ('low', 'normal', 'high', 'urgent')`,
		),
		check(
			"issue_template_body_length",
			sql`char_length(${table.body}) <= 20000`,
		),
		check(
			"issue_template_field_values_object",
			sql`jsonb_typeof(${table.fieldValues}) = 'object'`,
		),
		check(
			"issue_template_created_by_kind",
			sql`${table.createdByKind} in ('user', 'agent')`,
		),
		index("issue_template_project_idx").on(
			table.projectId,
			table.position,
			table.createdAt,
		),
	],
);

/** Every kind a File can have, as the generated `kind` column writes them. */
export const FILE_KINDS = [
	"image",
	"pdf",
	"text",
	"office",
	"archive",
	"other",
] as const;

/** A File's kind, read from its name by the generated `kind` column. */
export type FileKind = (typeof FILE_KINDS)[number];

/** The extensions the generated `kind` column calls `image`; keep in step with its CASE. */
export const IMAGE_EXTENSIONS = [
	"png",
	"jpg",
	"jpeg",
	"gif",
	"webp",
	"avif",
	"bmp",
	"tif",
	"tiff",
] as const;

/** Who made a File: the User uploading it, or an Agent attaching it. */
export const FILE_ORIGINS = ["upload", "agent"] as const;
export type FileOrigin = (typeof FILE_ORIGINS)[number];

// A User's file, owned by them rather than by one Conversation; an Attachment is an appearance of it in a message.
// `pending`: uploaded into a Composer, not sent; `library`: in the User's Library; `conversation`: Incognito's, gone with its Conversation
export const libraryFile = pgTable(
	"library_file",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		// the owner's Polaris `sub`, as a Conversation's
		userId: text("user_id").notNull(),
		// the Project it belongs to, fixed when it enters it; null for a personal File
		projectId: uuid("project_id").references(() => project.id, {
			onDelete: "cascade",
		}),
		// as uploaded; not unique within a User
		name: text("name").notNull(),
		size: integer("size").notNull(),
		// the one object in storage: files/<id> for one made now, its old key for one backfilled
		key: text("key").notNull().unique(),
		// from the name; a file outside the patterns is `other`
		kind: text("kind")
			.$type<FileKind>()
			.generatedAlwaysAs(
				sql`CASE
					WHEN lower("name") ~ '\\.(png|jpe?g|gif|webp|avif|bmp|tiff?)$' THEN 'image'
					WHEN lower("name") ~ '\\.pdf$' THEN 'pdf'
					WHEN lower("name") ~ '\\.(docx?|xlsx?|pptx?|odt|ods|odp)$' THEN 'office'
					WHEN lower("name") ~ '\\.(zip|tar|gz|tgz|7z|rar|bz2|xz)$' THEN 'archive'
					WHEN lower("name") ~ '\\.(txt|md|markdown|csv|tsv|json|ya?ml|toml|ini|log|xml|html?|css|js|ts|tsx|jsx|py|go|rs|java|c|cc|cpp|h|sh|sql)$' THEN 'text'
					ELSE 'other'
				END`,
			),
		// the User uploaded it, or an Agent attached it
		origin: text("origin").$type<FileOrigin>().notNull(),
		scope: text("scope")
			.$type<"pending" | "library" | "conversation">()
			.notNull(),
		// the Conversation that produced it, a Subagent's included; null once that is deleted
		sourceConversationId: uuid("source_conversation_id").references(
			() => conversation.id,
			{ onDelete: "set null" },
		),
		createdAt: timestamp("created_at").defaultNow().notNull(),
	},
	(table) => [
		check("library_file_origin", sql`${table.origin} in ('upload', 'agent')`),
		check(
			"library_file_scope",
			sql`${table.scope} in ('pending', 'library', 'conversation')`,
		),
		// the Library's list, newest first
		index("library_file_user_library_idx")
			.on(table.userId, table.createdAt.desc(), table.id.desc())
			.where(sql`${table.scope} = 'library'`),
		// its list filtered by kind
		index("library_file_user_kind_idx")
			.on(table.userId, table.kind, table.createdAt.desc(), table.id.desc())
			.where(sql`${table.scope} = 'library'`),
		// searching by name
		index("library_file_name_trgm_idx").using(
			"gin",
			table.name.op("gin_trgm_ops"),
		),
		// finding the Files a deleted Conversation or a retry takes
		index("library_file_source_idx")
			.on(table.sourceConversationId)
			.where(sql`${table.scope} in ('pending', 'conversation')`),
		// the pending sweep
		index("library_file_scope_created_idx").on(table.scope, table.createdAt),
		// a Project's Library, newest first
		index("library_file_project_library_idx")
			.on(table.projectId, table.createdAt.desc(), table.id.desc())
			.where(sql`${table.scope} = 'library'`),
	],
);

// An appearance of a File in a message of one Conversation; its bytes are the File's, at `library_file.key`
export const attachment = pgTable(
	"attachment",
	{
		id: serial("id").primaryKey(),
		conversationId: uuid("conversation_id")
			.notNull()
			.references(() => conversation.id, { onDelete: "cascade" }),
		fileId: uuid("file_id")
			.notNull()
			.references(() => libraryFile.id, { onDelete: "cascade" }),
		// unique in the Conversation: the path it is copied to in the Sandbox, /workspace/uploads/<name>
		name: text("name").notNull(),
		// the message it belongs to, once one is saved; a User's upload goes with its message through the Inbox, and keeps none
		messageId: integer("message_id").references(() => message.id, {
			onDelete: "cascade",
		}),
		createdAt: timestamp("created_at").defaultNow().notNull(),
	},
	(table) => [
		unique().on(table.conversationId, table.name),
		// deleting a message (a retry does) finds its Attachments
		index("attachment_messageId_idx").on(table.messageId),
		// deleting a File (from the Library) finds every Attachment that shows it
		index("attachment_fileId_idx").on(table.fileId),
	],
);

// Every input to a Conversation waits here until its Run delivers it into `message` between two steps
export const inbox = pgTable(
	"inbox",
	{
		id: serial("id").primaryKey(),
		conversationId: uuid("conversation_id")
			.notNull()
			.references(() => conversation.id, { onDelete: "cascade" }),
		// pi's UserMessage
		message: jsonb("message").notNull(),
		// as in `message`: the Model and thinking level picked for this input
		model: text("model").notNull(),
		thinkingLevel: text("thinking_level").notNull(),
		// set: a Notification from this Subagent's Conversation
		subagentId: uuid("subagent_id"),
		// set: a Notification of how this Background Call ended
		backgroundCallId: uuid("background_call_id"),
		// set: sent on the User's behalf by a Scheduled Task or from their Linear Agent Session, or delivered by a Timer
		origin: text("origin").$type<InputOrigin>(),
		// false: delivered by the next Run, but does not start one
		wake: boolean("wake").notNull(),
		// the W3C trace context of the Tool call that set it going: the Run it wakes goes under `parent` (a Subagent's brief) or links to `link`
		trace: jsonb("trace").$type<{
			parent?: Record<string, string>;
			link?: Record<string, string>;
		}>(),
		createdAt: timestamp("created_at").defaultNow().notNull(),
	},
	(table) => [index("inbox_conversationId_idx").on(table.conversationId)],
);

// The Timer a top-level Conversation's Agent set, at most one: it rings at rings_at unless this row is gone or replaced by then
export const timer = pgTable("timer", {
	conversationId: uuid("conversation_id")
		.primaryKey()
		.references(() => conversation.id, { onDelete: "cascade" }),
	// the Agent's note to itself, delivered as its input when it rings
	note: text("note").notNull(),
	ringsAt: timestamp("rings_at", { withTimezone: true }).notNull(),
	// the Conversation's latest message when it was set, in the Turn that set it: Retry dropping that Turn drops the Timer
	messageId: integer("message_id")
		.notNull()
		.references(() => message.id, { onDelete: "cascade" }),
	// the Turn's that set it, for the input it delivers
	model: text("model").notNull(),
	thinkingLevel: text("thinking_level").notNull(),
});

/** How a Background Call stands: running until it ends one of the other ways. */
export type BackgroundCallStatus =
	| "running"
	| "completed"
	| "failed"
	| "cancelled";

// A Tool call its MCP Server put in the background: polled until it ends, when its outcome comes to the Conversation as a Notification
export const backgroundCall = pgTable(
	"background_call",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		// the Conversation whose Agent made the call, and gets the Notification
		conversationId: uuid("conversation_id")
			.notNull()
			.references(() => conversation.id, { onDelete: "cascade" }),
		// the Tool call it answers, so the UI shows it under that call
		toolCallId: text("tool_call_id").notNull(),
		// no foreign key: polled with the server's current config, its deletion handled apart
		mcpServerId: text("mcp_server_id").notNull(),
		// the Tool's name on its MCP Server
		toolName: text("tool_name").notNull(),
		// ext-tasks' SerializedTaskReference, to resume the task by
		reference: jsonb("reference").notNull(),
		status: text("status")
			.$type<BackgroundCallStatus>()
			.default("running")
			.notNull(),
		// the BullMQ job id of its next poll, so queueing that poll twice adds one job
		jobId: text("job_id").notNull(),
		// as the Timer's: the Conversation's latest message when it started, in the Turn that made it
		messageId: integer("message_id")
			.notNull()
			.references(() => message.id, { onDelete: "cascade" }),
		startedAt: timestamp("started_at", { withTimezone: true })
			.defaultNow()
			.notNull(),
		// when the server last answered a poll; the start until it has
		polledAt: timestamp("polled_at", { withTimezone: true })
			.defaultNow()
			.notNull(),
		// the W3C trace context of the Tool call that made it, which the Run its Notification wakes links to
		trace: jsonb("trace").$type<Record<string, string>>(),
	},
	(table) => [
		index("background_call_conversationId_idx").on(table.conversationId),
	],
);

// The model sees `summary` plus the messages from firstKeptMessageId on; users still see everything
export const compaction = pgTable(
	"compaction",
	{
		id: serial("id").primaryKey(),
		conversationId: uuid("conversation_id")
			.notNull()
			.references(() => conversation.id, { onDelete: "cascade" }),
		summary: text("summary").notNull(),
		firstKeptMessageId: integer("first_kept_message_id")
			.notNull()
			.references(() => message.id, { onDelete: "cascade" }),
		tokensBefore: integer("tokens_before").notNull(),
		createdAt: timestamp("created_at").defaultNow().notNull(),
	},
	(table) => [index("compaction_conversationId_idx").on(table.conversationId)],
);

// Metadata of a Subagent; its transcript is the `message` rows of its own Conversation, whose parentId and agentId are its parent's and its template
export const subagent = pgTable("subagent", {
	// the Subagent's Conversation
	conversationId: uuid("conversation_id")
		.primaryKey()
		.references(() => conversation.id, { onDelete: "cascade" }),
	// the subagent Tool call that started it, so the UI shows it under that call
	toolCallId: text("tool_call_id").notNull(),
	// what the parent Agent calls it by: 1, 2, ... within the parent Conversation
	number: integer("number").notNull(),
	brief: text("brief").notNull(),
	// the W3C trace context of the Tool call that started or last continued it, which its Notification's Run links to
	trace: jsonb("trace").$type<Record<string, string>>(),
	outcome: text("outcome")
		.$type<
			"queued" | "running" | "completed" | "partial" | "failed" | "stopped"
		>()
		.default("queued")
		.notNull(),
	result: text("result"),
	createdAt: timestamp("created_at").defaultNow().notNull(),
});

// A User's Memories; like Conversations, visible only to their owner, Admins included
export const memory = pgTable(
	"memory",
	{
		id: serial("id").primaryKey(),
		// the owner's Polaris `sub`
		userId: text("user_id").notNull(),
		// like a file path: prefs/language
		path: text("path").notNull(),
		description: text("description").notNull(),
		// Markdown
		body: text("body").notNull(),
		// the Conversation that last wrote it; null once that is deleted, since Memories outlive it
		conversationId: uuid("conversation_id").references(() => conversation.id, {
			onDelete: "set null",
		}),
		updatedAt: timestamp("updated_at").defaultNow().notNull(),
	},
	(table) => [unique().on(table.userId, table.path)],
);

// One change an Agent's Memory Tool call made, written with it, so the User can undo it from the Conversation; goes with the Conversation, the Memory stays
export const memoryChange = pgTable(
	"memory_change",
	{
		id: serial("id").primaryKey(),
		conversationId: uuid("conversation_id")
			.notNull()
			.references(() => conversation.id, { onDelete: "cascade" }),
		toolCallId: text("tool_call_id").notNull(),
		// the owner's Polaris `sub`
		userId: text("user_id").notNull(),
		path: text("path").notNull(),
		// the Memory before the call; null: the call created it
		before: jsonb("before").$type<{ description: string; body: string }>(),
		// the Conversation that wrote it before; null once that is deleted
		beforeConversationId: uuid("before_conversation_id").references(
			() => conversation.id,
			{ onDelete: "set null" },
		),
		// the Memory as the call left it; null: the call deleted it
		after: jsonb("after").$type<{ description: string; body: string }>(),
		undone: boolean("undone").default(false).notNull(),
	},
	(table) => [unique().on(table.conversationId, table.toolCallId)],
);

// A User who has used Orqestra, written when a signed-in request reads the session; kept when Polaris removes them.
// Roles and Entitlements stay in Polaris: whether a User is an Admin is read from the access token on every request
export const user = pgTable("user", {
	// their Polaris `sub`
	id: text("id").primaryKey(),
	// from the token's claims, rewritten only when they change
	name: text("name").notNull(),
	email: text("email"),
	// moved at most hourly
	lastActiveAt: timestamp("last_active_at", { withTimezone: true }).notNull(),
	// default: the Limits' default for everyone
	spendingLimit: jsonb("spending_limit")
		.$type<SpendingLimit | { mode: "default" }>()
		.default({ mode: "default" })
		.notNull(),
});

// A browser that receives the User's Alerts by Web Push: one row per browser
export const pushSubscription = pgTable(
	"push_subscription",
	{
		id: serial("id").primaryKey(),
		// the owner's Polaris `sub`
		userId: text("user_id").notNull(),
		// the push service's URL for this browser; a browser signed in as another User moves it to them
		endpoint: text("endpoint").notNull().unique(),
		keys: jsonb("keys").$type<{ p256dh: string; auth: string }>().notNull(),
		createdAt: timestamp("created_at").defaultNow().notNull(),
	},
	(table) => [index().on(table.userId)],
);

// A User's memory master switch; no row means on
export const memorySetting = pgTable("memory_setting", {
	// the owner's Polaris `sub`
	userId: text("user_id").primaryKey(),
	// off: the User's Memories stay, but no Agent reads or writes them
	enabled: boolean("enabled").notNull(),
});

/** None, or so many dollars a calendar month. */
export type SpendingLimit =
	| { mode: "unlimited" }
	| { mode: "limited"; usd: number };

// The Limits an Admin set in /console/limits; at most one row, id 1; no row: @orqestra/conversations' DEFAULT_LIMITS. Durations in seconds
export const limits = pgTable(
	"limits",
	{
		id: integer("id").primaryKey().default(1),
		maxScheduledTasksPerUser: integer("max_scheduled_tasks_per_user").notNull(),
		minFiringInterval: integer("min_firing_interval").notNull(),
		timerRingsPerUserMessage: integer("timer_rings_per_user_message").notNull(),
		unattendedMaxSteps: integer("unattended_max_steps").notNull(),
		unattendedMaxDuration: integer("unattended_max_duration").notNull(),
		maxSubagentDepth: integer("max_subagent_depth").notNull(),
		spendingLimit: jsonb("spending_limit")
			.$type<SpendingLimit>()
			.default({ mode: "unlimited" })
			.notNull(),
		resetTimeZone: text("reset_time_zone").default("UTC").notNull(),
		backgroundCallMaxDuration: integer("background_call_max_duration")
			.default(86400)
			.notNull(),
		compactionReserveTokens: integer("compaction_reserve_tokens")
			.default(16384)
			.notNull(),
		compactionKeepRecentTokens: integer("compaction_keep_recent_tokens")
			.default(20000)
			.notNull(),
		// Projects a User may own; Collaborators may be this many, including the Owner
		maxProjectsPerUser: integer("max_projects_per_user")
			.default(DEFAULT_MAX_PROJECTS_PER_USER)
			.notNull(),
		maxCollaboratorsPerProject: integer("max_collaborators_per_project")
			.default(DEFAULT_MAX_COLLABORATORS_PER_PROJECT)
			.notNull(),
		// Issues a Project may hold, done and canceled included
		maxIssuesPerProject: integer("max_issues_per_project")
			.default(500)
			.notNull(),
	},
	(table) => [
		check("limits_single_row", sql`${table.id} = 1`),
		check(
			"limits_max_subagent_depth",
			sql`${table.maxSubagentDepth} between 1 and 3`,
		),
	],
);

// Providers an Admin configured from the Catalog; at most one row per Catalog Provider
export const provider = pgTable("provider", {
	// the Catalog (pi) Provider id
	id: text("id").primaryKey(),
	// encrypted with ORQESTRA_ENCRYPTION_KEY; never sent to the browser
	apiKey: text("api_key").notNull(),
	// null: the Catalog's default
	baseUrl: text("base_url"),
	createdAt: timestamp("created_at").defaultNow().notNull(),
});

// A Provider's shared token bucket, so every worker process paces to the same plan
export const providerRateLimit = pgTable("provider_rate_limit", {
	provider: text("provider").primaryKey(),
	tokens: doublePrecision("tokens").notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
});

// Kept when the Catalog drops the Model, so it comes back if pi lists it again
export const enabledModel = pgTable(
	"enabled_model",
	{
		providerId: text("provider_id")
			.notNull()
			.references(() => provider.id, { onDelete: "cascade" }),
		modelId: text("model_id").notNull(),
		// the global default Model; none marked means the first enabled one
		isDefault: boolean("is_default").default(false).notNull(),
	},
	(table) => [
		primaryKey({ columns: [table.providerId, table.modelId] }),
		uniqueIndex("enabled_model_one_default")
			.on(table.isDefault)
			.where(sql`${table.isDefault}`),
	],
);

// An Admin's price for a Model, replacing the Catalog's as a whole; not tied to enabled_model, so disabling the Model keeps it
export const modelPrice = pgTable(
	"model_price",
	{
		providerId: text("provider_id")
			.notNull()
			.references(() => provider.id, { onDelete: "cascade" }),
		modelId: text("model_id").notNull(),
		// US dollars per million tokens, as the Catalog's
		input: doublePrecision("input").notNull(),
		output: doublePrecision("output").notNull(),
		cacheRead: doublePrecision("cache_read").notNull(),
		cacheWrite: doublePrecision("cache_write").notNull(),
	},
	(table) => [
		primaryKey({ columns: [table.providerId, table.modelId] }),
		check(
			"model_price_non_negative",
			sql`${table.input} >= 0 and ${table.output} >= 0 and ${table.cacheRead} >= 0 and ${table.cacheWrite} >= 0`,
		),
	],
);

// Search Providers an Admin configured; at most one row per supported Search Provider
export const searchProvider = pgTable("search_provider", {
	// one of the supported ids (tavily, firecrawl, deepseek)
	id: text("id").primaryKey(),
	// encrypted with ORQESTRA_ENCRYPTION_KEY; never sent to the browser
	apiKey: text("api_key").notNull(),
	// null: the official endpoint; set for a self-hosted service or a reverse proxy
	baseUrl: text("base_url"),
	// null: no proactive cap; the most calls this Provider's plan allows per minute
	requestsPerMinute: integer("requests_per_minute"),
	// null: one call at a time; how many calls this Provider may start at once before settling to requestsPerMinute
	burst: integer("burst"),
	createdAt: timestamp("created_at").defaultNow().notNull(),
});

// The Search Provider picked for each built-in Tool; no row, or null: the Tool is unavailable
export const toolService = pgTable("tool_service", {
	// search or scrape
	tool: text("tool").primaryKey(),
	searchProviderId: text("search_provider_id").references(
		() => searchProvider.id,
		{ onDelete: "set null" },
	),
});

// MCP Servers an Admin configured; Agents reach them over Streamable HTTP
export const mcpServer = pgTable(
	"mcp_server",
	{
		// slug of the name, or typed by the Admin; never changes (Agent Definitions refer to it)
		id: text("id").primaryKey(),
		name: text("name").notNull(),
		// http or https; internal addresses allowed
		url: text("url").notNull(),
		// each value encrypted with ORQESTRA_ENCRYPTION_KEY; never sent to the browser
		headers: jsonb("headers")
			.$type<{ name: string; value: string }[]>()
			.default([])
			.notNull(),
		// shared: every User sends the headers above; oauth: each User connects with their own account
		auth: text("auth").$type<"shared" | "oauth">().default("shared").notNull(),
		// a Client pre-registered with the authorization server, for oauth; null: none (Orqestra registers itself)
		oauthClientId: text("oauth_client_id"),
		// encrypted with ORQESTRA_ENCRYPTION_KEY; never sent to the browser
		oauthClientSecret: text("oauth_client_secret"),
		// a Git Host: each User's Connection token signs git in to this host (e.g. github.com) as this username (e.g. x-access-token),
		// and is put in this environment variable of their Sandbox commands (e.g. GH_TOKEN); all three or none
		gitHost: text("git_host"),
		gitUsername: text("git_username"),
		tokenEnv: text("token_env"),
		// for oauth: the authorization server to use instead of discovering it from the server's metadata, and the scope to ask for;
		// null: discover. Set by the Integration that manages the server, never by an Admin's form
		authorization: jsonb("authorization").$type<{
			issuer: string;
			authorizationEndpoint: string;
			tokenEndpoint: string;
			revocationEndpoint?: string;
			scope: string;
		}>(),
		// for oauth: the header a User's access token goes in, bare (e.g. X-Lark-MCP-UAT); null: Authorization: Bearer
		tokenHeader: text("token_header"),
		// the Integration whose WorkSource declares this server and which keeps it (id = kind) in step with its own OAuth client; null
		// for one an Admin added. An Admin's form neither edits nor deletes a managed one
		integrationKind: text("integration_kind").$type<IntegrationKind>().unique(),
		enabled: boolean("enabled").default(true).notNull(),
		// null: no proactive cap; the most calls this server's plan allows per minute
		requestsPerMinute: integer("requests_per_minute"),
		// null: one call at a time; how many calls this server may start at once before settling to requestsPerMinute
		burst: integer("burst"),
		createdAt: timestamp("created_at").defaultNow().notNull(),
		updatedAt: timestamp("updated_at")
			.defaultNow()
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		check(
			"mcp_server_git_host_whole",
			sql`(${table.gitHost} is null) = (${table.gitUsername} is null) and (${table.gitHost} is null) = (${table.tokenEnv} is null)`,
		),
	],
);

// A User's Connection to a per-User OAuth MCP Server: at most one per User and server
export const mcpConnection = pgTable(
	"mcp_connection",
	{
		// the User's Polaris `sub`
		userId: text("user_id").notNull(),
		mcpServerId: text("mcp_server_id")
			.notNull()
			.references(() => mcpServer.id, { onDelete: "cascade" }),
		// access token, refresh token and expiry as one JSON, encrypted with ORQESTRA_ENCRYPTION_KEY; one that no longer decrypts needs reconnecting
		tokens: text("tokens").notNull(),
		// the authorization server that issued them
		issuer: text("issuer").notNull(),
		// as granted; null: the authorization server did not say
		scope: text("scope"),
		status: text("status")
			.$type<"connected" | "needs_reconnect">()
			.default("connected")
			.notNull(),
		connectedAt: timestamp("connected_at", { withTimezone: true }).notNull(),
		updatedAt: timestamp("updated_at", { withTimezone: true })
			.defaultNow()
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [primaryKey({ columns: [table.userId, table.mcpServerId] })],
);

// A Connection being made: the authorization a User started and its callback has not come back from yet; used once
export const mcpPendingAuthorization = pgTable(
	"mcp_pending_authorization",
	{
		// random, sent as the authorization request's `state`
		state: text("state").primaryKey(),
		userId: text("user_id").notNull(),
		mcpServerId: text("mcp_server_id")
			.notNull()
			.references(() => mcpServer.id, { onDelete: "cascade" }),
		// the authorization server it was sent to, which the callback's `iss` must name (RFC 9207)
		issuer: text("issuer").notNull(),
		// PKCE verifier, the Client used and the discovery as one JSON, encrypted with ORQESTRA_ENCRYPTION_KEY
		secret: text("secret").notNull(),
		createdAt: timestamp("created_at", { withTimezone: true })
			.defaultNow()
			.notNull(),
	},
	(table) => [index().on(table.userId, table.mcpServerId)],
);

// The Client Orqestra registered itself as (dynamic client registration) with an MCP Server's authorization server; shared by every User
export const mcpRegisteredClient = pgTable("mcp_registered_client", {
	mcpServerId: text("mcp_server_id")
		.primaryKey()
		.references(() => mcpServer.id, { onDelete: "cascade" }),
	// the authorization server registered with; another one means registering again
	issuer: text("issuer").notNull(),
	// the registration response, encrypted with ORQESTRA_ENCRYPTION_KEY as it may hold a secret
	client: text("client").notNull(),
	createdAt: timestamp("created_at", { withTimezone: true })
		.defaultNow()
		.notNull(),
});

// The Sandbox Provider (orrery) an Admin configured; at most one row, id "orrery"
export const sandboxProvider = pgTable("sandbox_provider", {
	id: text("id").primaryKey(),
	// orrery's API address, without /api/v1
	url: text("url").notNull(),
	// orrery API Token, encrypted with ORQESTRA_ENCRYPTION_KEY; never sent to the browser
	token: text("token").notNull(),
	// Snapshot name or SnapshotVersion id; null: orrery's default Platform Snapshot
	snapshot: text("snapshot"),
	cpu: doublePrecision("cpu").notNull(),
	// bytes
	memory: bigint("memory", { mode: "number" }).notNull(),
	createdAt: timestamp("created_at").defaultNow().notNull(),
});

// The Document Parser (MinerU) an Admin configured; at most one row, id "mineru"
export const documentParser = pgTable("document_parser", {
	id: text("id").primaryKey(),
	enabled: boolean("enabled").default(true).notNull(),
	// mineru.net, or a self-hosted MinerU
	url: text("url").notNull(),
	// encrypted with ORQESTRA_ENCRYPTION_KEY; never sent to the browser; null: none (a self-hosted MinerU may need none)
	apiKey: text("api_key"),
	// null: no proactive cap; the most calls this Provider's plan allows per minute
	requestsPerMinute: integer("requests_per_minute"),
	// null: one call at a time; how many calls this Provider may start at once before settling to requestsPerMinute
	burst: integer("burst"),
	createdAt: timestamp("created_at").defaultNow().notNull(),
});

// Agent Definitions edited by Admins in /console/agents; `conversation.agent_id` refers to the id, so it never changes
export const agent = pgTable("agent", {
	id: text("id").primaryKey(),
	// @orqestra/agents' agentDefinition, validated on save and on load
	definition: jsonb("definition").notNull(),
	createdAt: timestamp("created_at").defaultNow().notNull(),
});

// Skills an Admin uploaded; `name` is the Skill's frontmatter name, which Agent Definitions refer to
export const skill = pgTable("skill", {
	name: text("name").primaryKey(),
	// the version Agents use; set in the transaction that adds the first one
	currentVersionId: integer("current_version_id").references(
		(): AnyPgColumn => skillVersion.id,
	),
	enabled: boolean("enabled").default(true).notNull(),
	createdAt: timestamp("created_at").defaultNow().notNull(),
	updatedAt: timestamp("updated_at")
		.defaultNow()
		.$onUpdate(() => new Date())
		.notNull(),
});

// A full snapshot of a Skill per upload or edit, never changed afterwards
export const skillVersion = pgTable(
	"skill_version",
	{
		id: serial("id").primaryKey(),
		skillName: text("skill_name")
			.notNull()
			.references(() => skill.name, { onDelete: "cascade" }),
		// 1, 2, ... within the Skill
		number: integer("number").notNull(),
		// from SKILL.md's frontmatter
		description: text("description").notNull(),
		disableModelInvocation: boolean("disable_model_invocation").notNull(),
		createdAt: timestamp("created_at").defaultNow().notNull(),
	},
	(table) => [unique().on(table.skillName, table.number)],
);

export const skillFile = pgTable(
	"skill_file",
	{
		versionId: integer("version_id")
			.notNull()
			.references(() => skillVersion.id, { onDelete: "cascade" }),
		// relative to the Skill's folder: SKILL.md, scripts/…
		path: text("path").notNull(),
		// hex; the bytes are the object at skills/<Skill name>/<sha256>, which the Skill's versions share.
		// Null only for a file from before, until backfillSkillFiles has moved its content there.
		sha256: text("sha256"),
		size: integer("size"),
		// shortcut: files from before object storage keep their bytes here, read only while sha256 is null; a later migration drops it
		content: bytea("content"),
	},
	(table) => [primaryKey({ columns: [table.versionId, table.path] })],
);

export type UsagePurpose = "step" | "compaction" | "title";

// One row per Model request the Provider reported usage for; outlives its Conversation and is never swept
export const usage = pgTable(
	"usage",
	{
		id: serial("id").primaryKey(),
		// the Polaris `sub` of the top-level Conversation's User (a Firing's: its Scheduled Task's)
		userId: text("user_id").notNull(),
		// the Agent that sent the request and its name then; both null for the general worker
		agentId: text("agent_id"),
		agentName: text("agent_name"),
		// the Catalog ids; the Model's name is the Catalog's, looked up when shown
		provider: text("provider").notNull(),
		modelId: text("model_id").notNull(),
		// the top-level Conversation; no foreign key, so deleting the Conversation keeps its Usage
		conversationId: uuid("conversation_id").notNull(),
		// the Project the Run worked in; no foreign key, so its Usage outlives it; null for personal Runs
		projectId: uuid("project_id"),
		// the Issue the Run's context held; no foreign key, so its Usage outlives it
		issueId: uuid("issue_id"),
		purpose: text("purpose").$type<UsagePurpose>().notNull(),
		// the Scheduled Task whose Firing started the Conversation; no foreign key either
		scheduledTaskId: uuid("scheduled_task_id"),
		inputTokens: integer("input_tokens").notNull(),
		outputTokens: integer("output_tokens").notNull(),
		cacheReadTokens: integer("cache_read_tokens").notNull(),
		cacheWriteTokens: integer("cache_write_tokens").notNull(),
		// US dollars, at the Model's price when the request was made
		cost: doublePrecision("cost").notNull(),
		createdAt: timestamp("created_at").defaultNow().notNull(),
	},
	(table) => [
		index().on(table.userId, table.createdAt),
		index("usage_project_idx").on(table.projectId, table.createdAt),
	],
);

/** The kinds of Integration: each has its adapter in @orqestra/integrations. */
export type IntegrationKind =
	| "linear"
	| "feishu"
	| "wecom"
	| "github"
	| "email";

// Orqestra's app installed by an Admin in /console/<kind> into one workspace of an outside tool (an Integration), acting as itself (actor=app); one per kind
export const integrationInstallation = pgTable("integration_installation", {
	kind: text("kind").$type<IntegrationKind>().primaryKey(),
	// the OAuth app's, for a kind that installs by OAuth; null for one that installs by credentials
	clientId: text("client_id"),
	// these two encrypted with ORQESTRA_ENCRYPTION_KEY; never sent to the browser
	clientSecret: text("client_secret"),
	webhookSecret: text("webhook_secret"),
	// what the Admin entered for a kind that installs by credentials, by its fields' names, as one JSON encrypted with ORQESTRA_ENCRYPTION_KEY
	credentials: text("credentials"),
	// access token, refresh token and expiry as one JSON, encrypted with ORQESTRA_ENCRYPTION_KEY; null until the app is installed. A
	// credentials install's is the token traded for its credentials, with no refresh token
	tokens: text("tokens"),
	// the workspace's name; null until the app is installed
	workspace: text("workspace"),
	// the Integration refused the last refresh of the tokens, so the app must be installed again; cleared by any grant that succeeds
	needsReinstall: boolean("needs_reinstall").default(false).notNull(),
	// switched off by the Admin: kept, with its accounts, but hidden from Users, its events dropped and its held connection let go
	enabled: boolean("enabled").default(true).notNull(),
	// what the held connection last got to (an IMAP cursor), as its adapter writes it; cleared when the credentials change
	streamState: text("stream_state"),
	// the authorization an Admin started, sent as its `state`, and when; its callback takes it, so it is used once
	pendingState: text("pending_state"),
	pendingAt: timestamp("pending_at", { withTimezone: true }),
	createdAt: timestamp("created_at").defaultNow().notNull(),
	updatedAt: timestamp("updated_at")
		.defaultNow()
		.$onUpdate(() => new Date())
		.notNull(),
});

// An Integration Account: a person of an Integration's workspace (a Linear user), known by the Integration's own id, and the Orqestra User
// who proved to be them by authorizing as them; an Integration Session they start runs as that User. One per User and kind
export const integrationAccount = pgTable(
	"integration_account",
	{
		kind: text("kind").$type<IntegrationKind>().notNull(),
		externalId: text("external_id").notNull(),
		userId: text("user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		// their name in the Integration, as the Connections page shows it
		name: text("name").notNull(),
		// the Agent the User picked for the Conversations their work handed in here opens; null: the default Agent
		agentId: text("agent_id").references(() => agent.id, {
			onDelete: "set null",
		}),
		createdAt: timestamp("created_at").defaultNow().notNull(),
	},
	(table) => [
		primaryKey({ columns: [table.kind, table.externalId] }),
		unique().on(table.kind, table.userId),
	],
);

// When the app last sent a person of an Integration a private link to link their account, by the Integration's own id: it
// sends one at most every 10 minutes, the time a link lasts, however many workers are asked
export const integrationLinkSent = pgTable(
	"integration_link_sent",
	{
		kind: text("kind").$type<IntegrationKind>().notNull(),
		externalId: text("external_id").notNull(),
		sentAt: timestamp("sent_at", { withTimezone: true }).notNull(),
	},
	(table) => [primaryKey({ columns: [table.kind, table.externalId] })],
);

// The Conversation an Integration Session (a Linear Agent Session) opened: the session's later prompts go to it; gone with it
export const integrationSession = pgTable(
	"integration_session",
	{
		kind: text("kind").$type<IntegrationKind>().notNull(),
		sessionId: text("session_id").notNull(),
		conversationId: uuid("conversation_id")
			.notNull()
			.unique()
			.references(() => conversation.id, { onDelete: "cascade" }),
		/** The job whose Run's turn was last closed in the session: by its reply, its failure or the stop the Integration asked for, whichever came first. */
		closedJobId: text("closed_job_id"),
	},
	(table) => [primaryKey({ columns: [table.kind, table.sessionId] })],
);
