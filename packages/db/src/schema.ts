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
import {
	ATTENTION_REASONS,
	type AttentionReason,
	ISSUE_STATUSES,
	type IssueStatus,
} from "./shared.ts";

export type {
	AttentionReason,
	IssueStatus,
	WorkCategory,
	WorkKind,
	WorkKindFilter,
} from "./shared.ts";
export {
	ATTENTION_REASONS,
	ISSUE_STATUSES,
	WORK_CATEGORIES,
	WORK_KIND_FILTERS,
	WORK_KINDS,
} from "./shared.ts";

// drizzle 0.45 has no bytea column; node-postgres reads it as a Buffer
const bytea = customType<{ data: Uint8Array; driverData: Buffer }>({
	dataType: () => "bytea",
	toDriver: (value) => Buffer.from(value),
});

/** A SQL list of string literals for a check constraint. */
const sqlStrings = (values: readonly string[]) =>
	sql.raw(values.map((value) => `'${value.replaceAll("'", "''")}'`).join(", "));

/** Why a Run failed: the User's Spending Limit was used up, or anything else. */
export type RunFailure = "spending_limit" | "error";

/** A Collaborator's role in a Workspace. */
export type WorkspaceRole = "owner" | "editor" | "viewer";

/** Who a Workspace Member is: a User, or an Agent the Workspace added. */
export type WorkspaceMemberKind = "user" | "agent";

/**
 * The public source of an Issue execution input: the public comment and author that triggered it, the public comment it
 * replies to when it is a reply, and the Question it answers when it is one. Written with the Inbox row and kept on the
 * message it becomes; never the execution's own message ids.
 */
export type IssueCommentOrigin = {
	workspaceId: string;
	issueId: string;
	authorKind: WorkspaceMemberKind;
	authorId: string;
	publicMessageId: number;
	publicReplyToId: number | null;
	questionId?: string;
};

/** Who an input's source acts as: a person, an Agent, a system event, or unverifiable old history. */
export type InputAuthority = "human" | "agent" | "system" | "unknown";

/** The original scope of an Issue execution input: its Workspace, Issue, target execution and Agent. */
export type InputScope = {
	workspaceId: string | null;
	issueId: string | null;
	/** The Issue execution Conversation the input is delivered to. */
	conversationId: string;
	agentId: string | null;
};

/** Where one Issue execution input came from, who it acts as and the scope it was raised in. */
export type InputSource =
	| {
			kind: "human_comment";
			authority: "human";
			scope: InputScope;
			authorKind: WorkspaceMemberKind;
			authorId: string;
			publicMessageId: number;
			publicReplyToId: number | null;
			questionId?: string;
	  }
	| {
			kind: "handoff";
			authority: "human" | "agent";
			scope: InputScope;
			authorKind: WorkspaceMemberKind;
			authorId: string;
			handoffId: string;
			submissionId: string;
			publicMessageId: number;
			publicReplyToId: number | null;
	  }
	| {
			kind: "invitation";
			authority: "human";
			scope: InputScope;
			authorKind: WorkspaceMemberKind;
			authorId: string;
			invitationId: string;
			submissionId: string;
			agentId: string;
	  }
	| {
			kind: "question_answer";
			authority: "human";
			scope: InputScope;
			authorKind: "user";
			authorId: string;
			questionId: string;
			publicMessageId: number;
			publicReplyToId: number | null;
	  }
	| {
			kind: "agent_ask" | "agent_reply";
			authority: "agent";
			scope: InputScope;
			agentMessageId: string;
			requestId: string;
			handoffId: string;
			senderAgentId: string;
			senderConversationId: string;
			recipientAgentId: string;
			recipientConversationId: string;
			publicMessageId: number | null;
			status: "delivered" | "blocked";
	  }
	| {
			kind: "subagent_result";
			authority: "system";
			scope: InputScope;
			subagentConversationId: string;
			subagentNumber: number;
			toolCallId: string;
			outcome: string;
	  }
	| {
			kind: "background_call";
			authority: "system";
			scope: InputScope;
			backgroundCallId: string;
			mcpServerId: string;
			toolName: string;
			status: string;
	  }
	| {
			kind: "timer";
			authority: "system";
			scope: InputScope;
			note: string;
			ringsAt: string;
	  }
	| {
			kind: "legacy";
			authority: "unknown";
			scope: InputScope;
			reason:
				| "missing_source"
				| "timer_note_unrecorded"
				| "source_row_missing"
				| "pre_upgrade_message";
			origin?: InputOrigin | null;
			subagentId?: string | null;
			backgroundCallId?: string | null;
			agentMessageId?: string | null;
			publicMessageId?: number | null;
	  };

/** A Tool call of a failed attempt that has no recorded result: its outcome stays unknown across Retry. */
export type UnknownInputAction = {
	toolCallId: string;
	toolName: string;
	messageId: number;
};

/** A Tool call of a failed attempt that has a recorded result: its outcome is known across Retry. */
export type RecordedInputAction = {
	toolCallId: string;
	toolName: string;
	messageId: number;
	isError: boolean;
	result: string;
};

/** Workspaces a User may own until an Admin saves another value. */
export const DEFAULT_MAX_WORKSPACES_PER_USER = 20;

/** Collaborators a Workspace may have, including its Owner, until an Admin saves another value. */
export const DEFAULT_MAX_COLLABORATORS_PER_WORKSPACE = 20;

// A durable shared scope: its Conversations and Files, a Brief, and its Collaborators; Admins do not read its content
export const workspace = pgTable(
	"workspace",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		name: text("name").notNull(),
		description: text("description").default("").notNull(),
		// Markdown, injected into a Workspace Conversation's Run (a later ticket)
		brief: text("brief").default("").notNull(),
		// the last Issue Number handed out in this Workspace; numbers start at 1 and are never reused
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
			"workspace_state",
			sql`${table.state} in ('active', 'archived', 'deleting')`,
		),
		check(
			"workspace_name_length",
			sql`char_length(${table.name}) between 1 and 100`,
		),
		check(
			"workspace_description_length",
			sql`char_length(${table.description}) <= 500`,
		),
		check("workspace_brief_length", sql`char_length(${table.brief}) <= 20000`),
	],
);

// A User or Agent in a Workspace, with one role; exactly one Owner per Workspace, and only a User may be Owner
export const workspaceMember = pgTable(
	"workspace_member",
	{
		workspaceId: uuid("workspace_id")
			.notNull()
			.references(() => workspace.id, { onDelete: "cascade" }),
		// the User's Polaris `sub`, or the Agent Definition's id
		actorKind: text("actor_kind").$type<WorkspaceMemberKind>().notNull(),
		actorId: text("actor_id").notNull(),
		role: text("role").$type<WorkspaceRole>().notNull(),
		// the Sponsor of an Agent Member; null for a User
		sponsorUserId: text("sponsor_user_id"),
		createdAt: timestamp("created_at", { withTimezone: true })
			.defaultNow()
			.notNull(),
	},
	(table) => [
		primaryKey({
			columns: [table.workspaceId, table.actorKind, table.actorId],
		}),
		check(
			"workspace_member_actor_kind",
			sql`${table.actorKind} in ('user', 'agent')`,
		),
		check(
			"workspace_member_role",
			sql`${table.role} in ('owner', 'editor', 'viewer')`,
		),
		// an Agent cannot own a Workspace
		check(
			"workspace_member_owner_is_user",
			sql`${table.role} <> 'owner' or ${table.actorKind} = 'user'`,
		),
		// an Agent Member always has a Sponsor; a User Member never has one
		check(
			"workspace_member_agent_sponsor",
			sql`${table.actorKind} <> 'agent' or ${table.sponsorUserId} is not null`,
		),
		check(
			"workspace_member_user_sponsor",
			sql`${table.actorKind} <> 'user' or ${table.sponsorUserId} is null`,
		),
		uniqueIndex("workspace_member_one_owner")
			.on(table.workspaceId)
			.where(sql`${table.role} = 'owner'`),
		// the Workspaces an Actor takes part in
		index("workspace_member_actor_idx").on(
			table.actorKind,
			table.actorId,
			table.workspaceId,
		),
	],
);

// A token of work in a Workspace
export const issue = pgTable(
	"issue",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		workspaceId: uuid("workspace_id")
			.notNull()
			.references(() => workspace.id, { onDelete: "cascade" }),
		// immutable, unique within its Workspace, shown as #N; never reused after deletion
		number: integer("number").notNull(),
		title: text("title").notNull(),
		body: text("body").default("").notNull(),
		// increments on every body write, so a stale body edit is refused atomically
		bodyVersion: integer("body_version").default(0).notNull(),
		status: text("status").$type<IssueStatus>().default("open").notNull(),
		createdByKind: text("created_by_kind")
			.$type<WorkspaceMemberKind>()
			.notNull(),
		createdById: text("created_by_id").notNull(),
		createdAt: timestamp("created_at", { withTimezone: true })
			.defaultNow()
			.notNull(),
		updatedAt: timestamp("updated_at", { withTimezone: true })
			.defaultNow()
			.notNull(),
	},
	(table) => [
		unique().on(table.workspaceId, table.number),
		check(
			"issue_created_by_kind",
			sql`${table.createdByKind} in ('user', 'agent')`,
		),
		check(
			"issue_status",
			sql`${table.status} in (${sqlStrings(ISSUE_STATUSES)})`,
		),
		check(
			"issue_title_length",
			sql`char_length(${table.title}) between 1 and 200`,
		),
		check("issue_body_length", sql`char_length(${table.body}) <= 20000`),
		index("issue_workspace_idx").on(
			table.workspaceId,
			table.status,
			table.updatedAt.desc(),
			table.id.desc(),
		),
		index("issue_creator_idx").on(
			table.createdByKind,
			table.createdById,
			table.updatedAt.desc(),
		),
	],
);

/** Automatic Agent-to-Agent deliveries (asks and replies) one human instruction allows. */
export const MAX_AGENT_DELIVERIES = 8;

// One human handoff submission to one or more Agents, kept so retrying the same submission creates nothing twice
export const issueHandoff = pgTable(
	"issue_handoff",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		workspaceId: uuid("workspace_id")
			.notNull()
			.references(() => workspace.id, { onDelete: "cascade" }),
		issueId: uuid("issue_id")
			.notNull()
			.references(() => issue.id, { onDelete: "cascade" }),
		// the client's stable id for one submission, unique per Workspace, Issue and submitter
		submissionId: text("submission_id").notNull(),
		actorKind: text("actor_kind").$type<WorkspaceMemberKind>().notNull(),
		actorId: text("actor_id").notNull(),
		// the shared comment Conversation and public instruction the handoff wrote
		commentConversationId: uuid("comment_conversation_id").references(
			() => conversation.id,
			{ onDelete: "set null" },
		),
		instructionMessageId: bigint("instruction_message_id", {
			mode: "number",
		}).references(() => message.id, { onDelete: "set null" }),
		// the stable answer of the submission, so a retry returns it without side effects
		result: jsonb("result")
			.$type<{
				issueId: string;
				commentConversationId: string;
				commentId: number | null;
				executions: { agentId: string; conversationId: string }[];
			}>()
			.notNull(),
		// automatic Agent-to-Agent deliveries (asks and replies) counted under this human instruction
		agentDeliveries: integer("agent_deliveries").default(0).notNull(),
		createdAt: timestamp("created_at", { withTimezone: true })
			.defaultNow()
			.notNull(),
	},
	(table) => [
		uniqueIndex("issue_handoff_submission_unique").on(
			table.workspaceId,
			table.actorKind,
			table.actorId,
			table.submissionId,
		),
		check(
			"issue_handoff_actor_kind",
			sql`${table.actorKind} in ('user', 'agent')`,
		),
		check(
			"issue_handoff_agent_deliveries",
			sql`${table.agentDeliveries} between 0 and ${sql.raw(String(MAX_AGENT_DELIVERIES))}`,
		),
		index("issue_handoff_issue_idx").on(table.issueId, table.createdAt),
	],
);

/** The stable receipt of one invitation submission. */
export type IssueInvitationReceipt = {
	issueId: string;
	agentId: string;
	conversationId: string;
	/** Whether this submission created the Agent's execution on the Issue. */
	started: boolean;
};

// Historical: one explicit human invitation of an Agent Member to an existing Issue, kept for old submission records
// and in-flight work after direct @ mentions in comments replaced the invitation route
export const issueInvitation = pgTable(
	"issue_invitation",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		workspaceId: uuid("workspace_id")
			.notNull()
			.references(() => workspace.id, { onDelete: "cascade" }),
		issueId: uuid("issue_id")
			.notNull()
			.references(() => issue.id, { onDelete: "cascade" }),
		// the client's stable id for one submission, unique per Workspace, Issue and submitter
		submissionId: text("submission_id").notNull(),
		actorKind: text("actor_kind").$type<WorkspaceMemberKind>().notNull(),
		actorId: text("actor_id").notNull(),
		agentId: text("agent_id").notNull(),
		conversationId: uuid("conversation_id")
			.notNull()
			.references(() => conversation.id, { onDelete: "cascade" }),
		result: jsonb("result").$type<IssueInvitationReceipt>().notNull(),
		createdAt: timestamp("created_at", { withTimezone: true })
			.defaultNow()
			.notNull(),
	},
	(table) => [
		uniqueIndex("issue_invitation_submission_unique").on(
			table.workspaceId,
			table.actorKind,
			table.actorId,
			table.submissionId,
		),
		check(
			"issue_invitation_actor_kind",
			sql`${table.actorKind} in ('user', 'agent')`,
		),
		index("issue_invitation_issue_idx").on(table.issueId, table.createdAt),
	],
);

/** One Agent target's delivery from a public Issue comment submission. */
export type IssueCommentTargetResult = {
	agentId: string;
	conversationId: string;
	/** Whether this submission created the Agent's execution root on the Issue. */
	started: boolean;
	/** Whether the input wakes the Agent now rather than waiting behind its pending Question. */
	woken: boolean;
};

/** The stable result of one public Issue comment submission. */
export type IssueCommentResult = {
	id: number;
	conversationId: string;
	targets: IssueCommentTargetResult[];
};

// One public Issue comment submission, kept so retrying the same submission writes the comment and delivers to each
// Agent target once.
export const issueCommentSubmission = pgTable(
	"issue_comment_submission",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		workspaceId: uuid("workspace_id")
			.notNull()
			.references(() => workspace.id, { onDelete: "cascade" }),
		issueId: uuid("issue_id")
			.notNull()
			.references(() => issue.id, { onDelete: "cascade" }),
		// the client's stable id for one submission, unique per Workspace, Issue and submitter
		submissionId: text("submission_id").notNull(),
		actorKind: text("actor_kind").$type<WorkspaceMemberKind>().notNull(),
		actorId: text("actor_id").notNull(),
		// the shared comment Conversation and public comment the submission wrote
		commentConversationId: uuid("comment_conversation_id").references(
			() => conversation.id,
			{ onDelete: "set null" },
		),
		commentMessageId: bigint("comment_message_id", {
			mode: "number",
		}).references(() => message.id, { onDelete: "set null" }),
		result: jsonb("result").$type<IssueCommentResult>().notNull(),
		createdAt: timestamp("created_at", { withTimezone: true })
			.defaultNow()
			.notNull(),
	},
	(table) => [
		uniqueIndex("issue_comment_submission_unique").on(
			table.workspaceId,
			table.issueId,
			table.actorKind,
			table.actorId,
			table.submissionId,
		),
		check(
			"issue_comment_submission_actor_kind",
			sql`${table.actorKind} in ('user', 'agent')`,
		),
		index("issue_comment_submission_issue_idx").on(
			table.issueId,
			table.createdAt,
		),
	],
);

/** The stable receipt of one material share submission. */
export type IssueShareReceipt = {
	issueId: string;
	commentConversationId: string;
	commentId: number | null;
};

// One explicit share of selected material into an Issue, kept so retrying the same submission writes nothing twice
export const issueShare = pgTable(
	"issue_share",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		workspaceId: uuid("workspace_id")
			.notNull()
			.references(() => workspace.id, { onDelete: "cascade" }),
		issueId: uuid("issue_id")
			.notNull()
			.references(() => issue.id, { onDelete: "cascade" }),
		// the client's stable id for one submission, unique per Workspace, Issue and submitter
		submissionId: text("submission_id").notNull(),
		actorKind: text("actor_kind").$type<WorkspaceMemberKind>().notNull(),
		actorId: text("actor_id").notNull(),
		// the shared comment Conversation and public comment the share wrote
		commentConversationId: uuid("comment_conversation_id").references(
			() => conversation.id,
			{ onDelete: "set null" },
		),
		commentMessageId: bigint("comment_message_id", {
			mode: "number",
		}).references(() => message.id, { onDelete: "set null" }),
		result: jsonb("result").$type<IssueShareReceipt>().notNull(),
		createdAt: timestamp("created_at", { withTimezone: true })
			.defaultNow()
			.notNull(),
	},
	(table) => [
		uniqueIndex("issue_share_submission_unique").on(
			table.workspaceId,
			table.actorKind,
			table.actorId,
			table.submissionId,
		),
		check(
			"issue_share_actor_kind",
			sql`${table.actorKind} in ('user', 'agent')`,
		),
		index("issue_share_issue_idx").on(table.issueId, table.createdAt),
	],
);

// Who takes part in an Issue's contract, apart from the authors of its comment Conversation
export const issueParticipant = pgTable(
	"issue_participant",
	{
		issueId: uuid("issue_id")
			.notNull()
			.references(() => issue.id, { onDelete: "cascade" }),
		actorKind: text("actor_kind").$type<WorkspaceMemberKind>().notNull(),
		actorId: text("actor_id").notNull(),
		addedByKind: text("added_by_kind").$type<WorkspaceMemberKind>().notNull(),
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

/** What a Workspace Event records. */
export type WorkspaceEventKind =
	| "issue_created"
	| "issue_deleted"
	| "status_changed"
	| "issue_participant_added"
	| "issue_participant_removed"
	| "link_added"
	| "link_removed"
	| "run_started"
	| "run_ended"
	| "member_added"
	| "member_removed"
	| "member_role_changed"
	| "agent_config_changed";

/** What a Conversation is for: a personal or Subagent chat, an Issue's shared comments, or one Agent's execution. */
export const CONVERSATION_PURPOSES = [
	"conversation",
	"issue_comments",
	"issue_execution",
] as const;

/** A Conversation purpose. */
export type ConversationPurpose = (typeof CONVERSATION_PURPOSES)[number];

// Visible only to its owner: every query filters on userId, Admins included
export const conversation = pgTable(
	"conversation",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		// explicit purpose: Issue comment roots are shared, Issue execution roots belong to one Agent
		purpose: text("purpose")
			.$type<ConversationPurpose>()
			.default("conversation")
			.notNull(),
		// set when an execution root's authority is gone (Agent removed, Sponsor revoked, Workspace archived); never cleared
		revokedAt: timestamp("revoked_at", { withTimezone: true }),
		// an execution root a person enabled on this Issue; Agents cannot enable one themselves
		humanEnabled: boolean("human_enabled").default(false).notNull(),
		// the human instruction (handoff) whose automatic Agent-to-Agent delivery budget this execution acts under
		handoffId: uuid("handoff_id").references(
			(): AnyPgColumn => issueHandoff.id,
			{
				onDelete: "set null",
			},
		),
		// set when the User stopped this execution root; late automatic work must not wake it, a new human instruction clears it
		stoppedAt: timestamp("stopped_at", { withTimezone: true }),
		// an Issue execution root's current input round: one until its Turn ends, shared across Retry
		inputRoundId: uuid("input_round_id"),
		// Tool calls dropped by a failed attempt that have no recorded result; kept for the current round's Retry
		inputUnknowns: jsonb("input_unknowns").$type<UnknownInputAction[]>(),
		// Tool calls dropped by a failed attempt that have a recorded result; kept for the current round's Retry
		inputRecordedActions: jsonb("input_recorded_actions").$type<
			RecordedInputAction[]
		>(),
		// the owner's Polaris `sub`; Polaris owns the User pool, so there is no local user table
		userId: text("user_id").notNull(),
		// the User whose latest message started the Run, in a shared Workspace Conversation; null for a personal one. No foreign key
		actorId: text("actor_id"),
		// the Workspace it belongs to, fixed when it starts; null for a personal Conversation. A Subagent copies its parent's
		workspaceId: uuid("workspace_id").references(() => workspace.id, {
			onDelete: "cascade",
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
		// a Workspace's top-level list, newest first; Subagents and Firings stay under their parent
		index("conversation_workspace_idx")
			.on(table.workspaceId, table.updatedAt.desc(), table.id.desc())
			.where(
				sql`${table.parentId} is null and ${table.scheduledTaskId} is null`,
			),
		// an Issue's hidden Conversation is a Workspace Conversation
		check(
			"conversation_issue_needs_workspace",
			sql`${table.issueId} is null or ${table.workspaceId} is not null`,
		),
		// an Issue's shared comment root and execution roots, newest first
		index("conversation_issue_idx")
			.on(table.issueId, table.createdAt.desc())
			.where(sql`${table.issueId} is not null`),
		// an Issue owns exactly one shared comment root
		uniqueIndex("conversation_issue_comments_unique")
			.on(table.issueId)
			.where(sql`${table.purpose} = 'issue_comments'`),
		// an Issue and Agent own at most one active execution root; revoked roots and sub-conversations do not count
		uniqueIndex("conversation_issue_execution_active_unique")
			.on(table.issueId, table.agentId)
			.where(
				sql`${table.purpose} = 'issue_execution' and ${table.revokedAt} is null`,
			),
		check(
			"conversation_purpose",
			sql`${table.purpose} in (${sqlStrings(CONVERSATION_PURPOSES)})`,
		),
		check(
			"conversation_issue_purpose",
			sql`(
				(${table.purpose} = 'conversation' and (${table.issueId} is null or ${table.parentId} is not null))
				or (${table.purpose} = 'issue_comments' and ${table.issueId} is not null and ${table.parentId} is null and ${table.agentId} is null and ${table.revokedAt} is null)
				or (${table.purpose} = 'issue_execution' and ${table.issueId} is not null and ${table.parentId} is null and ${table.agentId} is not null)
			)`,
		),
		check(
			"conversation_issue_execution_revoked",
			sql`${table.revokedAt} is null or ${table.purpose} = 'issue_execution'`,
		),
		check(
			"conversation_human_enabled",
			sql`${table.humanEnabled} = false or ${table.purpose} = 'issue_execution'`,
		),
		// the global Agents page's top-level Agent sessions, newest first
		index("conversation_agent_idx")
			.on(table.updatedAt.desc(), table.id.desc())
			.where(sql`${table.parentId} is null and ${table.agentId} is not null`),
	],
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
		authorKind: text("author_kind").$type<WorkspaceMemberKind>(),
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
		// the public Issue comment input this message delivered, when one woke the Run
		issueCommentOrigin: jsonb(
			"issue_comment_origin",
		).$type<IssueCommentOrigin>(),
		// an Issue execution root's input provenance and its round/batch boundaries
		inputSource: jsonb("input_source").$type<InputSource>(),
		inputRoundId: uuid("input_round_id"),
		inputBatchId: uuid("input_batch_id"),
		inputBatchKind: text("input_batch_kind").$type<"start" | "append">(),
		// what Recall searches: a user or assistant message's text, without thinking or Tool calls; null for other messages
		text: text("text").generatedAlwaysAs(sql`message_text(message)`),
		// the personal Skill version a User explicitly selected with /skill: in this message; written by the server only
		skillBinding: jsonb("skill_binding").$type<{
			id: string;
			name: string;
			versionId: number;
			version: number;
			source: "personal";
		} | null>(),
		// for a published Agent comment: the execution Conversation and message it came from
		sourceConversationId: uuid("source_conversation_id").references(
			() => conversation.id,
			{ onDelete: "set null" },
		),
		sourceMessageId: integer("source_message_id").references(
			(): AnyPgColumn => message.id,
			{ onDelete: "set null" },
		),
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
		// one published comment per source execution message, so retries never duplicate it
		uniqueIndex("message_source_unique")
			.on(table.sourceMessageId)
			.where(sql`${table.sourceMessageId} is not null`),
		index("message_source_conversation_idx")
			.on(table.sourceConversationId)
			.where(sql`${table.sourceConversationId} is not null`),
		index("message_input_round_idx")
			.on(table.conversationId, table.inputRoundId)
			.where(sql`${table.inputSource} is not null`),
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
		actorKind: text("actor_kind").$type<WorkspaceMemberKind>().notNull(),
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

// An Issue or Workspace File a private Workspace Conversation's message references; the Run injects the content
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

/** One Agent-to-Agent targeted message inside an Issue: an ask or a reply bound to its ask. */
export const issueAgentMessage = pgTable(
	"issue_agent_message",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		workspaceId: uuid("workspace_id")
			.notNull()
			.references(() => workspace.id, { onDelete: "cascade" }),
		issueId: uuid("issue_id")
			.notNull()
			.references(() => issue.id, { onDelete: "cascade" }),
		// the human instruction whose delivery budget this message counts under
		handoffId: uuid("handoff_id")
			.notNull()
			.references(() => issueHandoff.id, { onDelete: "cascade" }),
		senderAgentId: text("sender_agent_id").notNull(),
		senderConversationId: uuid("sender_conversation_id")
			.notNull()
			.references(() => conversation.id, { onDelete: "cascade" }),
		recipientAgentId: text("recipient_agent_id").notNull(),
		recipientConversationId: uuid("recipient_conversation_id")
			.notNull()
			.references(() => conversation.id, { onDelete: "cascade" }),
		kind: text("kind").$type<"ask" | "reply">().notNull(),
		// the original ask a reply answers
		requestId: uuid("request_id").references(
			(): AnyPgColumn => issueAgentMessage.id,
			{
				onDelete: "set null",
			},
		),
		// stable per-sender delivery key (the Tool call id), so a replay inserts nothing twice
		deliveryKey: text("delivery_key").notNull(),
		body: text("body").notNull(),
		status: text("status")
			.$type<"delivered" | "blocked">()
			.default("delivered")
			.notNull(),
		blockedReason: text("blocked_reason").$type<
			"delivery_limit" | "target_stopped" | "target_unavailable"
		>(),
		// the public expandable record in the Issue's shared comment root
		publicMessageId: integer("public_message_id").references(() => message.id, {
			onDelete: "set null",
		}),
		createdAt: timestamp("created_at", { withTimezone: true })
			.defaultNow()
			.notNull(),
	},
	(table) => [
		uniqueIndex("issue_agent_message_delivery_unique").on(
			table.senderConversationId,
			table.deliveryKey,
		),
		index("issue_agent_message_issue_idx").on(
			table.issueId,
			table.createdAt,
			table.id,
		),
		index("issue_agent_message_handoff_idx").on(table.handoffId),
		check("issue_agent_message_kind", sql`${table.kind} in ('ask', 'reply')`),
		check(
			"issue_agent_message_status",
			sql`${table.status} in ('delivered', 'blocked')`,
		),
		check(
			"issue_agent_message_reply_request",
			sql`(${table.kind} = 'ask' and ${table.requestId} is null) or (${table.kind} = 'reply' and ${table.requestId} is not null)`,
		),
		check(
			"issue_agent_message_body_length",
			sql`char_length(${table.body}) between 1 and 20000`,
		),
		check(
			"issue_agent_message_blocked_reason",
			sql`${table.blockedReason} is null or ${table.blockedReason} in ('delivery_limit', 'target_stopped', 'target_unavailable')`,
		),
	],
);

/** One human-facing Question an Issue Agent asked, kept so it can be answered once by its exact id. */
export const issueQuestion = pgTable(
	"issue_question",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		workspaceId: uuid("workspace_id")
			.notNull()
			.references(() => workspace.id, { onDelete: "cascade" }),
		issueId: uuid("issue_id")
			.notNull()
			.references(() => issue.id, { onDelete: "cascade" }),
		agentId: text("agent_id").notNull(),
		conversationId: uuid("conversation_id")
			.notNull()
			.references(() => conversation.id, { onDelete: "cascade" }),
		// the execution message that asked; null after a retry withdraws and drops it
		sourceMessageId: integer("source_message_id").references(() => message.id, {
			onDelete: "set null",
		}),
		// the public Question comment in the shared comment root; null once withdrawn or gone
		publicMessageId: integer("public_message_id").references(() => message.id, {
			onDelete: "set null",
		}),
		question: text("question").notNull(),
		suggestions: jsonb("suggestions").$type<string[]>().default([]).notNull(),
		status: text("status")
			.$type<"pending" | "answered" | "withdrawn">()
			.default("pending")
			.notNull(),
		answerCommentId: integer("answer_comment_id").references(() => message.id, {
			onDelete: "set null",
		}),
		answeredAt: timestamp("answered_at", { withTimezone: true }),
		withdrawnAt: timestamp("withdrawn_at", { withTimezone: true }),
		createdAt: timestamp("created_at", { withTimezone: true })
			.defaultNow()
			.notNull(),
	},
	(table) => [
		uniqueIndex("issue_question_source_unique")
			.on(table.conversationId, table.sourceMessageId)
			.where(sql`${table.sourceMessageId} is not null`),
		// one pending Question per execution; a newer one supersedes the old
		uniqueIndex("issue_question_pending_unique")
			.on(table.conversationId)
			.where(sql`${table.status} = 'pending'`),
		uniqueIndex("issue_question_public_unique")
			.on(table.publicMessageId)
			.where(sql`${table.publicMessageId} is not null`),
		index("issue_question_issue_idx").on(
			table.issueId,
			table.createdAt,
			table.id,
		),
		check(
			"issue_question_status",
			sql`${table.status} in ('pending', 'answered', 'withdrawn')`,
		),
		check(
			"issue_question_text_length",
			sql`char_length(${table.question}) between 1 and 20000`,
		),
		check(
			"issue_question_suggestions",
			sql`jsonb_typeof(${table.suggestions}) = 'array'`,
		),
	],
);

/** One explicit human-facing delivery an Issue Agent submitted, reviewable without changing the Issue's status. */
export const issueDeliverable = pgTable(
	"issue_deliverable",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		workspaceId: uuid("workspace_id")
			.notNull()
			.references(() => workspace.id, { onDelete: "cascade" }),
		issueId: uuid("issue_id")
			.notNull()
			.references(() => issue.id, { onDelete: "cascade" }),
		agentId: text("agent_id").notNull(),
		conversationId: uuid("conversation_id")
			.notNull()
			.references(() => conversation.id, { onDelete: "cascade" }),
		sourceMessageId: integer("source_message_id").references(() => message.id, {
			onDelete: "set null",
		}),
		publicMessageId: integer("public_message_id").references(() => message.id, {
			onDelete: "set null",
		}),
		// stable per-sender key (the Tool call id), so retries and duplicate events create nothing twice
		deliveryKey: text("delivery_key").notNull(),
		links: jsonb("links")
			.$type<{ id: string; url: string; title: string }[]>()
			.default([])
			.notNull(),
		// the Issue bodyVersion an Agent actually read or wrote before delivering; null when unknown (old data)
		basisBodyVersion: integer("basis_body_version"),
		// the Issue bodyVersion a person saw when marking the delivery reviewed; null when unknown
		reviewedBodyVersion: integer("reviewed_body_version"),
		reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
		reviewedById: text("reviewed_by_id"),
		createdAt: timestamp("created_at", { withTimezone: true })
			.defaultNow()
			.notNull(),
	},
	(table) => [
		uniqueIndex("issue_deliverable_delivery_unique").on(
			table.conversationId,
			table.deliveryKey,
		),
		uniqueIndex("issue_deliverable_source_unique")
			.on(table.sourceMessageId)
			.where(sql`${table.sourceMessageId} is not null`),
		uniqueIndex("issue_deliverable_public_unique")
			.on(table.publicMessageId)
			.where(sql`${table.publicMessageId} is not null`),
		index("issue_deliverable_issue_idx").on(
			table.issueId,
			table.createdAt,
			table.id,
		),
		check(
			"issue_deliverable_delivery_key_length",
			sql`char_length(${table.deliveryKey}) between 1 and 500`,
		),
		check(
			"issue_deliverable_links",
			sql`jsonb_typeof(${table.links}) = 'array'`,
		),
	],
);

// A titled URL attached to one Issue; files are a message's Attachments
export const link = pgTable(
	"link",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		workspaceId: uuid("workspace_id")
			.notNull()
			.references(() => workspace.id, { onDelete: "cascade" }),
		subjectKind: text("subject_kind").$type<"issue">().notNull(),
		// the Issue's id; no foreign key, since it is the service that checks it
		subjectId: uuid("subject_id").notNull(),
		url: text("url").notNull(),
		title: text("title").default("").notNull(),
		createdByKind: text("created_by_kind")
			.$type<WorkspaceMemberKind>()
			.notNull(),
		createdById: text("created_by_id").notNull(),
		createdAt: timestamp("created_at", { withTimezone: true })
			.defaultNow()
			.notNull(),
	},
	(table) => [
		check("link_subject_kind", sql`${table.subjectKind} in ('issue')`),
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
		index("link_workspace_idx").on(table.workspaceId, table.createdAt.desc()),
	],
);

// One User's reason for an Inbox item; Agents have no Inbox
export const attention = pgTable(
	"attention",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		// the recipient's Polaris `sub`
		userId: text("user_id").notNull(),
		workspaceId: uuid("workspace_id").references(() => workspace.id, {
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
			.$type<WorkspaceMemberKind | "system">()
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
			sql`${table.reason} in (${sqlStrings(ATTENTION_REASONS)})`,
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
		index("attention_workspace_idx").on(
			table.workspaceId,
			table.userId,
			table.readAt,
		),
		index("attention_subject_idx").on(table.subjectKind, table.subjectId),
	],
);

// A Workspace's append-only Activity log; messages are not Events
export const workspaceEvent = pgTable(
	"workspace_event",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		workspaceId: uuid("workspace_id")
			.notNull()
			.references(() => workspace.id, { onDelete: "cascade" }),
		actorKind: text("actor_kind")
			.$type<WorkspaceMemberKind | "system">()
			.notNull(),
		actorId: text("actor_id").notNull(),
		kind: text("kind").$type<WorkspaceEventKind>().notNull(),
		subjectKind: text("subject_kind")
			.$type<"issue" | "link" | "member">()
			.notNull(),
		subjectId: text("subject_id").notNull(),
		payload: jsonb("payload").default({}).notNull(),
		createdAt: timestamp("created_at", { withTimezone: true })
			.defaultNow()
			.notNull(),
	},
	(table) => [
		check(
			"workspace_event_actor_kind",
			sql`${table.actorKind} in ('user', 'agent', 'system')`,
		),
		check(
			"workspace_event_kind",
			sql`${table.kind} in (
				'issue_created', 'issue_deleted', 'status_changed',
				'issue_participant_added', 'issue_participant_removed',
				'link_added', 'link_removed',
				'run_started', 'run_ended',
				'member_added', 'member_removed', 'member_role_changed',
				'agent_config_changed'
			)`,
		),
		check(
			"workspace_event_subject_kind",
			sql`${table.subjectKind} in ('issue', 'link', 'member')`,
		),
		index("workspace_event_workspace_idx").on(
			table.workspaceId,
			table.createdAt,
			table.id,
		),
		index("workspace_event_subject_idx").on(
			table.subjectKind,
			table.subjectId,
			table.createdAt,
		),
	],
);

// One Agent Member's configuration inside a Workspace: guidance and an optional Skill subset
export const workspaceAgentConfig = pgTable(
	"workspace_agent_config",
	{
		workspaceId: uuid("workspace_id")
			.notNull()
			.references(() => workspace.id, { onDelete: "cascade" }),
		agentId: text("agent_id").notNull(),
		guidance: text("guidance").default("").notNull(),
		// null: inherit every Skill the Agent Definition allows
		allowedSkillIds: jsonb("allowed_skill_ids").$type<string[] | null>(),
		updatedByUserId: text("updated_by_user_id").notNull(),
		updatedAt: timestamp("updated_at", { withTimezone: true })
			.defaultNow()
			.notNull(),
	},
	(table) => [
		primaryKey({ columns: [table.workspaceId, table.agentId] }),
		check(
			"workspace_agent_config_guidance_length",
			sql`char_length(${table.guidance}) <= 20000`,
		),
		check(
			"workspace_agent_config_allowed_skill_ids",
			sql`${table.allowedSkillIds} is null or jsonb_typeof(${table.allowedSkillIds}) = 'array'`,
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
		// the Workspace it belongs to, fixed when it enters it; null for a personal File
		workspaceId: uuid("workspace_id").references(() => workspace.id, {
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
		// a Workspace's Library, newest first
		index("library_file_workspace_library_idx")
			.on(table.workspaceId, table.createdAt.desc(), table.id.desc())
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
		// set: a targeted message from another Agent working in the same Issue
		agentMessageId: uuid("agent_message_id").references(
			() => issueAgentMessage.id,
			{ onDelete: "set null" },
		),
		// set: sent on the User's behalf by a Scheduled Task or from their Linear Agent Session, or delivered by a Timer
		origin: text("origin").$type<InputOrigin>(),
		// set: targeted by a public Issue comment, kept on the message it becomes
		issueCommentOrigin: jsonb(
			"issue_comment_origin",
		).$type<IssueCommentOrigin>(),
		// set: the source and authority of an Issue execution input
		inputSource: jsonb("input_source").$type<InputSource>(),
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
		// Workspaces a User may own; Collaborators may be this many, including the Owner
		maxWorkspacesPerUser: integer("max_workspaces_per_user")
			.default(DEFAULT_MAX_WORKSPACES_PER_USER)
			.notNull(),
		maxCollaboratorsPerWorkspace: integer("max_collaborators_per_workspace")
			.default(DEFAULT_MAX_COLLABORATORS_PER_WORKSPACE)
			.notNull(),
		// Issues a Workspace may hold, closed included
		maxIssuesPerWorkspace: integer("max_issues_per_workspace")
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

/** One operation a personal MCP Server lists; enough to show it and later authorize it. */
export type PersonalMcpTool = {
	name: string;
	title?: string;
	description?: string;
	inputSchema?: unknown;
};

/** What a personal MCP Server's last check found; tools is always complete when connected. */
export type PersonalMcpDiscovery = {
	status:
		| "connected"
		| "needs_key"
		| "oauth_required"
		| "auth_failed"
		| "offline";
	tools: PersonalMcpTool[];
	/** A short reason, never a credential. */
	detail?: string;
	/** The personal service configuration this listing came from. */
	configKey?: string;
	/** The OAuth account this listing was read as; empty for a personal key. */
	accountKey?: string;
};

// MCP Servers: platform ones an Admin configured (ownerId null), or a User's own personal ones (ownerId = their Polaris `sub`).
// Agents reach them over Streamable HTTP.
export const mcpServer = pgTable(
	"mcp_server",
	{
		// slug of the name, or typed by the Admin for a platform one; generated and never changed for a personal one
		id: text("id").primaryKey(),
		// null: a platform MCP Server; a User's Polaris `sub` for a personal one
		ownerId: text("owner_id"),
		name: text("name").notNull(),
		// http or https for platform ones; HTTPS only for personal ones
		url: text("url").notNull(),
		// for a personal one: its fixed key, encrypted with ORQESTRA_ENCRYPTION_KEY; never sent to the browser
		credential: text("credential"),
		// what the last check of a personal one found
		discovery: jsonb("discovery").$type<PersonalMcpDiscovery>(),
		checkedAt: timestamp("checked_at", { withTimezone: true }),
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
		index("mcp_server_owner_idx").on(table.ownerId),
		check(
			"mcp_server_git_host_whole",
			sql`(${table.gitHost} is null) = (${table.gitUsername} is null) and (${table.gitHost} is null) = (${table.tokenEnv} is null)`,
		),
		// personal records may carry only their fixed key: no Git Host, headers, platform credentials or managed fields
		check(
			"mcp_server_personal_only",
			sql`${table.ownerId} is null or (${table.gitHost} is null and ${table.gitUsername} is null and ${table.tokenEnv} is null and ${table.headers} = '[]'::jsonb and ${table.oauthClientId} is null and ${table.oauthClientSecret} is null and ${table.authorization} is null and ${table.tokenHeader} is null and ${table.integrationKind} is null)`,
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
		// who authorized: stable across token refreshes, replaced by a new authorization for another account
		accountKey: text("account_key").notNull().default(""),
		// the personal service configuration these tokens were authorized under; null for platform servers
		configKey: text("config_key"),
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

// A User's selection of one operation of one personal MCP Server, bound to the account, service configuration and
// operation definition it was approved against. A changed definition, account or configuration waits for re-approval.
export const personalMcpGrant = pgTable(
	"personal_mcp_grant",
	{
		// the owner's Polaris `sub`
		userId: text("user_id").notNull(),
		mcpServerId: text("mcp_server_id")
			.notNull()
			.references(() => mcpServer.id, { onDelete: "cascade" }),
		// the raw operation name the server listed
		operation: text("operation").notNull(),
		// stable digest of the operation's description and parameter structure when selected
		definitionDigest: text("definition_digest").notNull(),
		// personalConfigKey of the server when selected
		configKey: text("config_key").notNull(),
		// the OAuth account key when selected; empty for a personal key
		accountKey: text("account_key").default("").notNull(),
		selectedAt: timestamp("selected_at", { withTimezone: true })
			.defaultNow()
			.notNull(),
		updatedAt: timestamp("updated_at", { withTimezone: true })
			.defaultNow()
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		primaryKey({ columns: [table.userId, table.mcpServerId, table.operation] }),
		index("personal_mcp_grant_server_idx").on(table.mcpServerId),
	],
);

/** How one one-time Personal MCP call approval stands: awaiting the owner, claimed for dispatch, or closed. */
export const PERSONAL_MCP_APPROVAL_STATUSES = [
	"pending",
	"approved",
	"dispatching",
	"done",
	"failed",
	"unknown",
	"denied",
	"expired",
	"cancelled",
] as const;
export type PersonalMcpApprovalStatus =
	(typeof PERSONAL_MCP_APPROVAL_STATUSES)[number];

// One explicit, one-time approval request for a Personal MCP call that the trusted policy does not allow automatically.
// The row binds the owner, Conversation, Run, Tool call, service configuration/account/operation definition and normalized
// arguments it was requested for; a decision consumes it once, and no credential or authorization header is ever stored.
export const personalMcpApproval = pgTable(
	"personal_mcp_approval",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		// the owner's Polaris `sub`; only they may read or decide it
		userId: text("user_id").notNull(),
		conversationId: uuid("conversation_id")
			.notNull()
			.references(() => conversation.id, { onDelete: "cascade" }),
		// the BullMQ job id of the Run that waits for this call
		runId: text("run_id").notNull(),
		// the Tool call id from the Model within that Run
		toolCallId: text("tool_call_id").notNull(),
		// the Personal MCP Server (kept even if the server is later removed)
		mcpServerId: text("mcp_server_id").notNull(),
		serverName: text("server_name").notNull(),
		// the service address the exact call is sent to
		target: text("target").notNull(),
		// the raw operation name the server listed
		operation: text("operation").notNull(),
		operationTitle: text("operation_title").default("").notNull(),
		// stable digest of the operation's description and parameter structure when requested
		definitionDigest: text("definition_digest").notNull(),
		// the server configuration identity (address, auth mode, personal key hash) when requested
		configKey: text("config_key").notNull(),
		// the OAuth account key when requested; empty for a personal key
		accountKey: text("account_key").default("").notNull(),
		// normalized business arguments, canonicalized and digest-bound for dispatch
		arguments: jsonb("arguments").$type<Record<string, unknown>>().notNull(),
		argumentsDigest: text("arguments_digest").notNull(),
		// false when the arguments cannot be shown well enough for the owner to judge; approval is then refused
		approvable: boolean("approvable").default(true).notNull(),
		status: text("status")
			.$type<PersonalMcpApprovalStatus>()
			.default("pending")
			.notNull(),
		// who decided (approved or denied), and when
		decidedBy: text("decided_by"),
		decidedAt: timestamp("decided_at", { withTimezone: true }),
		expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
		// why a request closed without a decision, or why a dispatched call failed/was interrupted
		closeReason: text("close_reason"),
		// the known result of a dispatched call; null until answered
		resultOk: boolean("result_ok"),
		resultSummary: text("result_summary"),
		createdAt: timestamp("created_at", { withTimezone: true })
			.defaultNow()
			.notNull(),
		updatedAt: timestamp("updated_at", { withTimezone: true })
			.defaultNow()
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		uniqueIndex("personal_mcp_approval_call_unique").on(
			table.conversationId,
			table.runId,
			table.toolCallId,
		),
		index("personal_mcp_approval_conversation_idx").on(
			table.conversationId,
			table.createdAt,
		),
		index("personal_mcp_approval_owner_server_idx").on(
			table.userId,
			table.mcpServerId,
		),
		index("personal_mcp_approval_expiry_idx").on(table.status, table.expiresAt),
		check(
			"personal_mcp_approval_status",
			sql`${table.status} in (${sqlStrings(PERSONAL_MCP_APPROVAL_STATUSES)})`,
		),
		check(
			"personal_mcp_approval_arguments",
			sql`jsonb_typeof(${table.arguments}) = 'object'`,
		),
		check(
			"personal_mcp_approval_ids",
			sql`char_length(${table.runId}) > 0 and char_length(${table.toolCallId}) > 0`,
		),
	],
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
		// the service configuration the authorization was started under; a callback after it changes is refused
		configKey: text("config_key"),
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
	// Template name or TemplateVersion id; null: orrery's default Platform Template
	template: text("template"),
	// Template for personal Skill script runs: required for them, always created with egress none; null disables scripts
	scriptTemplate: text("script_template"),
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

// Skills an Admin (platform, owner null) or a User uploaded; `id` is the Skill's immutable identity, while `name` is
// its frontmatter name, unique within its owner's scope
export const skill = pgTable(
	"skill",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		// null: a platform Skill; a User's Polaris `sub` for a personal one
		ownerId: text("owner_id"),
		name: text("name").notNull(),
		// where the Skill's files are kept in object storage, with a trailing slash; null for a Skill written before
		// stable IDs, whose files stay under `skills/<name>/`
		objectPrefix: text("object_prefix"),
		// the version Agents use; set in the transaction that adds the first one
		currentVersionId: integer("current_version_id").references(
			(): AnyPgColumn => skillVersion.id,
		),
		enabled: boolean("enabled").default(true).notNull(),
		// the owner's preference for this personal Skill: automatic on-demand loading unless they choose manual-only;
		// the current version's disable-model-invocation declaration still forces manual
		invocation: text("invocation")
			.$type<"automatic" | "manual">()
			.default("automatic")
			.notNull(),
		// the owner's permission for this personal Skill's scripts; false refuses every script run
		scriptsEnabled: boolean("scripts_enabled").default(true).notNull(),
		createdAt: timestamp("created_at").defaultNow().notNull(),
		updatedAt: timestamp("updated_at")
			.defaultNow()
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		unique("skill_owner_name_unique")
			.on(table.ownerId, table.name)
			.nullsNotDistinct(),
	],
);

// A full snapshot of a Skill per upload or edit, never changed afterwards
export const skillVersion = pgTable(
	"skill_version",
	{
		id: serial("id").primaryKey(),
		skillId: uuid("skill_id")
			.notNull()
			.references(() => skill.id, { onDelete: "cascade" }),
		// 1, 2, ... within the Skill
		number: integer("number").notNull(),
		// from SKILL.md's frontmatter
		description: text("description").notNull(),
		disableModelInvocation: boolean("disable_model_invocation").notNull(),
		createdAt: timestamp("created_at").defaultNow().notNull(),
	},
	(table) => [unique().on(table.skillId, table.number)],
);

export const skillFile = pgTable(
	"skill_file",
	{
		versionId: integer("version_id")
			.notNull()
			.references(() => skillVersion.id, { onDelete: "cascade" }),
		// relative to the Skill's folder: SKILL.md, scripts/…
		path: text("path").notNull(),
		// hex; the bytes are the object at the Skill's prefix + sha256, which the Skill's versions share.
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
		// the Workspace the Run worked in; no foreign key, so its Usage outlives it; null for personal Runs
		workspaceId: uuid("workspace_id"),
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
		index("usage_workspace_idx").on(table.workspaceId, table.createdAt),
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
		/** People other than the sender read what is posted into the session: an issue, a group chat. */
		shared: boolean("shared").notNull(),
		/** The job whose Run's turn was last closed in the session: by its reply, its failure or the stop the Integration asked for, whichever came first. */
		closedJobId: text("closed_job_id"),
	},
	(table) => [primaryKey({ columns: [table.kind, table.sessionId] })],
);
