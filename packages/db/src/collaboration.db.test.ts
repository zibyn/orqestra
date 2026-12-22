import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "pg";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
} from "vitest";
import type {
	AttentionReason,
	IssueStatus,
	WorkspaceEventKind,
	WorkspaceMemberKind,
} from "./schema.ts";
import * as schema from "./schema.ts";

// Against the migrated, throwaway Postgres named by TEST_DATABASE_URL
const url = process.env.TEST_DATABASE_URL;
const drizzleDir = join(import.meta.dirname, "..", "drizzle");

async function connect(connectionString: string) {
	const client = new Client({ connectionString });
	await client.connect();
	return client;
}

function migrationFiles() {
	return readdirSync(drizzleDir)
		.filter((name) => /^\d{4}_.+\.sql$/.test(name))
		.sort();
}

// drizzle marks each statement with a breakpoint; a function body's `;` stays inside its statement
async function apply(client: Client, file: string) {
	const sql = readFileSync(join(drizzleDir, file), "utf8");
	for (const statement of sql.split("--> statement-breakpoint")) {
		if (statement.trim()) await client.query(statement);
	}
}

describe.skipIf(!url)("collaboration schema (Postgres)", () => {
	it("generalises the old collaborator table to workspace_member", async () => {
		const client = await connect(url as string);
		try {
			const columns = await client.query<{ column_name: string }>(
				`select column_name from information_schema.columns
				 where table_schema = 'public' and table_name = 'workspace_member'
				 order by column_name`,
			);
			expect(columns.rows.map((row) => row.column_name)).toEqual([
				"actor_id",
				"actor_kind",
				"created_at",
				"role",
				"sponsor_user_id",
				"workspace_id",
			]);
			const old = await client.query(
				`select to_regclass('public.project_collaborator') as name`,
			);
			expect(old.rows[0].name).toBeNull();
		} finally {
			await client.end();
		}
	});
});

describe.skipIf(!url)("collaboration constraints (Postgres)", () => {
	let client: Client;
	let workspaceId: string;

	beforeAll(async () => {
		client = await connect(url as string);
	});
	afterAll(async () => {
		await client.end();
	});
	beforeEach(async () => {
		const workspace = await client.query<{ id: string }>(
			`insert into workspace (name) values (gen_random_uuid()::text) returning id`,
		);
		workspaceId = workspace.rows[0].id;
	});
	afterEach(async () => {
		await client.query(`delete from workspace where id = $1`, [workspaceId]);
	});

	async function rejects(promise: Promise<unknown>, code = "23514") {
		await expect(promise).rejects.toMatchObject({ code });
	}

	it("keeps one Owner, a User Owner, and a Sponsor only on Agents", async () => {
		const insert = (
			kind: string,
			id: string,
			role: string,
			sponsor: string | null,
		) =>
			client.query(
				`insert into workspace_member (workspace_id, actor_kind, actor_id, role, sponsor_user_id)
				 values ($1, $2, $3, $4, $5)`,
				[workspaceId, kind, id, role, sponsor],
			);
		await insert("user", "owner-1", "owner", null);
		await rejects(insert("user", "owner-2", "owner", null), "23505");
		await rejects(insert("agent", "agent-no-sponsor", "editor", null));
		await rejects(insert("user", "user-with-sponsor", "editor", "owner-1"));
		await rejects(insert("agent", "agent-owner", "owner", "owner-1"));
		await rejects(insert("robot", "robot-1", "editor", null));
		await rejects(insert("user", "user-bad-role", "admin", null));
		await insert("agent", "agent-1", "editor", "owner-1");
	});

	it("rejects a bad Mention actor kind", async () => {
		const conversation = await client.query<{ id: string }>(
			`insert into conversation (user_id, workspace_id) values ('user-1', $1) returning id`,
			[workspaceId],
		);
		const message = await client.query<{ id: number }>(
			`insert into message (conversation_id, message, model, thinking_level)
			 values ($1, '{}'::jsonb, 'provider/model', 'off') returning id`,
			[conversation.rows[0].id],
		);
		await rejects(
			client.query(
				`insert into message_mention (message_id, actor_kind, actor_id)
				 values ($1, 'robot', 'robot-1')`,
				[message.rows[0].id],
			),
		);
	});

	it("rejects bad Issue Statuses and Issues", async () => {
		const issue = (
			number: number,
			title: string | null,
			status: string,
			kind: string,
		) =>
			client.query(
				`insert into issue
				 (workspace_id, number, title, status, created_by_kind, created_by_id)
				 values ($1, $2, $3, $4, $5, 'user-1')`,
				[workspaceId, number, title, status, kind],
			);
		await rejects(issue(1, "", "open", "user"));
		await rejects(issue(2, "x".repeat(201), "open", "user"));
		await rejects(issue(3, "ok", "blocked", "user"));
		await rejects(issue(4, "ok", "active", "user"));
		for (const legacy of ["todo", "doing", "done", "canceled"])
			await rejects(issue(7, "ok", legacy, "user"));
		await rejects(issue(5, "ok", "open", "robot"));
		await rejects(issue(6, null, "open", "user"), "23502");
	});

	it("accepts every exported enum value and rejects values outside its check", async () => {
		let number = 1;
		for (const reason of schema.ATTENTION_REASONS)
			await client.query(
				`insert into attention
				 (user_id, workspace_id, reason, subject_kind, subject_id, actor_kind, actor_id)
				 values ('user-1', $1, $2, 'issue', gen_random_uuid()::text, 'user', 'owner')`,
				[workspaceId, reason],
			);
		await rejects(
			client.query(
				`insert into attention
				 (user_id, workspace_id, reason, subject_kind, subject_id, actor_kind, actor_id)
				 values ('user-1', $1, 'nope', 'issue', gen_random_uuid()::text, 'user', 'owner')`,
				[workspaceId],
			),
		);
		for (const status of schema.ISSUE_STATUSES) {
			await client.query(
				`insert into issue
				 (workspace_id, number, title, status, created_by_kind, created_by_id)
				 values ($1, $2, 'ok', $3, 'user', 'owner-1')`,
				[workspaceId, number++, status],
			);
			await rejects(
				client.query(
					`insert into issue
					 (workspace_id, number, title, status, created_by_kind, created_by_id)
					 values ($1, $2, 'ok', $3, 'user', 'owner-1')`,
					[workspaceId, number++, "nope"],
				),
			);
		}
		for (const purpose of schema.CONVERSATION_PURPOSES) {
			const issue = await client.query<{ id: string }>(
				`insert into issue
				 (workspace_id, number, title, status, created_by_kind, created_by_id)
				 values ($1, $2, 'ok', 'open', 'user', 'owner-1') returning id`,
				[workspaceId, number++],
			);
			await client.query(
				`insert into conversation
				 (user_id, workspace_id, issue_id, agent_id, purpose)
				 values ('user-1', $1, $2, $3, $4)`,
				[
					workspaceId,
					purpose === "conversation" ? null : issue.rows[0].id,
					purpose === "issue_execution" ? "agent-1" : null,
					purpose,
				],
			);
			await rejects(
				client.query(
					`insert into conversation (user_id, workspace_id, purpose)
					 values ('user-1', $1, 'nope')`,
					[workspaceId],
				),
			);
		}
		expect([...schema.WORK_KIND_FILTERS]).toEqual([
			...schema.WORK_KINDS,
			"review",
		]);
		expect(schema.WORK_CATEGORIES).toEqual([
			"needs_me",
			"in_progress",
			"delivery",
		]);
	});

	it("rejects a bad Issue Participant actor kinds", async () => {
		const issue = await client.query<{ id: string }>(
			`insert into issue
			 (workspace_id, number, title, created_by_kind, created_by_id)
			 values ($1, 1, 'Issue', 'user', 'user-1') returning id`,
			[workspaceId],
		);
		const id = issue.rows[0].id;
		await rejects(
			client.query(
				`insert into issue_participant
				 (issue_id, actor_kind, actor_id, added_by_kind, added_by_id)
				 values ($1, 'robot', 'r1', 'user', 'user-1')`,
				[id],
			),
		);
		await rejects(
			client.query(
				`insert into issue_participant
				 (issue_id, actor_kind, actor_id, added_by_kind, added_by_id)
				 values ($1, 'user', 'u1', 'system', 'system')`,
				[id],
			),
		);
	});

	it("rejects a bad Link subject, empty URL and author", async () => {
		const conversation = await client.query<{ id: string }>(
			`insert into conversation (user_id, workspace_id) values ('user-1', $1) returning id`,
			[workspaceId],
		);
		const insert = (subjectKind: string, url: string, byKind: string) =>
			client.query(
				`insert into link
				 (workspace_id, subject_kind, subject_id, url, created_by_kind, created_by_id)
				 values ($1, $2, $3, $4, $5, 'user-1')`,
				[workspaceId, subjectKind, conversation.rows[0].id, url, byKind],
			);
		await rejects(insert("workspace", "https://example.com", "user"));
		await rejects(insert("issue", "", "user"));
		await rejects(insert("issue", "https://example.com", "system"));
		await insert("issue", "https://example.com/pr/1", "agent");
	});

	it("rejects a bad Attention reason, subject and actor", async () => {
		const insert = (reason: string, subjectKind: string, actorKind: string) =>
			client.query(
				`insert into attention
				 (user_id, workspace_id, reason, subject_kind, subject_id, actor_kind, actor_id)
				 values ('user-1', $1, $2, $3, gen_random_uuid()::text, $4, 'actor-1')`,
				[workspaceId, reason, subjectKind, actorKind],
			);
		await rejects(insert("ping", "issue", "user"));
		await rejects(insert("mention", "workspace", "user"));
		await rejects(insert("mention", "issue", "robot"));
		await insert("reply", "message", "system");
	});

	it("rejects a bad Workspace Event kind, subject and actor", async () => {
		const insert = (kind: string, subjectKind: string, actorKind: string) =>
			client.query(
				`insert into workspace_event
				 (workspace_id, actor_kind, actor_id, kind, subject_kind, subject_id)
				 values ($1, $2, 'actor-1', $3, $4, gen_random_uuid()::text)`,
				[workspaceId, actorKind, kind, subjectKind],
			);
		await rejects(insert("issue_liked", "issue", "user"));
		await rejects(insert("issue_created", "message", "user"));
		await rejects(insert("issue_created", "issue", "robot"));
		for (const removed of [
			"issue_parent_changed",
			"issue_relation_added",
			"issue_relation_removed",
			"workspace_update_posted",
			"workspace_update_edited",
			"workspace_update_deleted",
		])
			await rejects(insert(removed, "issue", "user"));
		await rejects(insert("issue_created", "workspace_update", "user"));
		await insert("issue_created", "issue", "agent");
	});

	it("defaults max_issues_per_workspace to 500", async () => {
		await client.query(`begin`);
		try {
			await client.query(`delete from limits`);
			await client.query(
				`insert into limits
				 (max_scheduled_tasks_per_user, min_firing_interval, timer_rings_per_user_message,
				  unattended_max_steps, unattended_max_duration, max_subagent_depth)
				 values (1, 1, 1, 1, 1, 1)`,
			);
			const limits = await client.query(
				`select max_issues_per_workspace from limits`,
			);
			expect(limits.rows[0].max_issues_per_workspace).toBe(500);
		} finally {
			await client.query(`rollback`);
		}
	});
});

describe.skipIf(!url)("collaboration schema exports", () => {
	it("exports the collaboration tables and types", () => {
		const tables = ["messageMention", "link", "attention", "workspaceEvent"];
		for (const name of tables) {
			expect((schema as Record<string, unknown>)[name]).toBeDefined();
		}
		const memberKinds: WorkspaceMemberKind[] = ["user", "agent"];
		const statuses: IssueStatus[] = ["open", "closed"];
		const reasons: AttentionReason[] = [
			"mention",
			"reply",
			"assigned",
			"question",
			"run_failed",
		];
		const eventKinds: WorkspaceEventKind[] = [
			"issue_created",
			"issue_deleted",
			"status_changed",
			"issue_participant_added",
			"issue_participant_removed",
			"link_added",
			"link_removed",
			"run_started",
			"run_ended",
			"member_added",
			"member_removed",
			"member_role_changed",
		];
		for (const name of [
			"issueType",
			"fieldDefinition",
			"issueTypeField",
			"issueFieldValue",
		])
			expect((schema as Record<string, unknown>)[name]).toBeUndefined();
		expect([
			memberKinds.length,
			statuses.length,
			reasons.length,
			eventKinds.length,
		]).toEqual([2, 2, 5, 12]);
	});

	it("creates every collaboration table", async () => {
		const names = [
			"workspace_member",
			"issue",
			"issue_participant",
			"message_mention",
			"link",
			"attention",
			"workspace_event",
		];
		const client = await connect(url as string);
		try {
			const tables = await client.query<{ tablename: string }>(
				`select tablename from pg_tables
				 where schemaname = 'public' and tablename = any($1)`,
				[names],
			);
			expect(tables.rows.map((row) => row.tablename).sort()).toEqual(
				[...names].sort(),
			);
			const relation = await client.query(
				`select tablename from pg_tables
				 where schemaname = 'public' and tablename in (
				   'issue_relation', 'workspace_update', 'workspace_view', 'issue_status', 'issue_template',
				   'issue_type', 'field_definition', 'issue_type_field', 'issue_field_value'
				 )`,
			);
			expect(relation.rows).toEqual([]);
			const dropped = await client.query(
				`select column_name from information_schema.columns
				 where table_schema = 'public' and table_name = 'issue'
				   and column_name in ('parent_id', 'status_id', 'lead_user_id', 'priority', 'due_at', 'type_id')`,
			);
			expect(dropped.rows).toEqual([]);
		} finally {
			await client.end();
		}
	});

	it("has no Review, Decision, Pin or Thread schema", async () => {
		const client = await connect(url as string);
		try {
			const tables = await client.query(
				`select to_regclass('public.issue_review') as issue_review,
				        to_regclass('public.decision') as decision,
				        to_regclass('public.workspace_pin') as workspace_pin,
				        to_regclass('public.thread_participant') as thread_participant,
				        to_regclass('public.thread_read') as thread_read,
				        to_regclass('public.conversation_read') as conversation_read`,
			);
			expect(tables.rows[0]).toEqual({
				issue_review: null,
				decision: null,
				workspace_pin: null,
				thread_participant: null,
				thread_read: null,
				conversation_read: null,
			});
			const columns = await client.query(
				`select table_name, column_name from information_schema.columns
				 where table_schema = 'public'
				   and (table_name, column_name) in (
				     ('workspace', 'requires_review'),
				     ('issue', 'review_state'),
				     ('conversation', 'decision_id'),
				     ('conversation', 'visibility'),
				     ('conversation', 'context_workspace_id'),
				     ('link', 'file_id'),
				     ('link', 'metadata'),
				     ('link', 'version'),
				     ('link', 'lineage')
				   )`,
			);
			expect(columns.rows).toEqual([]);
		} finally {
			await client.end();
		}
	});
});

// A database that has run 0051, holds v1 Workspace data, then runs 0052: the backfill path
describe.skipIf(!url)("collaboration backfill (0051 to 0052)", () => {
	const adminUrl = new URL(url as string);
	adminUrl.pathname = "/postgres";
	const database = `orqestra_collab_${process.pid}_${Date.now()}`;
	let client: Client;
	let workspaceId: string;
	let conversationId: string;
	let messageId: number;

	beforeAll(async () => {
		const admin = await connect(adminUrl.toString());
		await admin.query(`create database "${database}"`);
		await admin.end();

		const target = new URL(url as string);
		target.pathname = `/${database}`;
		client = await connect(target.toString());

		const files = migrationFiles();
		const collaborationIndex = files.findIndex((name) =>
			name.startsWith("0052_"),
		);
		if (collaborationIndex < 0)
			throw new Error("0052_collaboration.sql is missing");
		for (const file of files.slice(0, collaborationIndex)) {
			await apply(client, file);
		}

		const workspace = await client.query<{ id: string }>(
			`insert into project (name) values ('Backfill') returning id`,
		);
		workspaceId = workspace.rows[0].id;
		await client.query(
			`insert into project_collaborator (project_id, user_id, role)
			 values ($1, 'user-1', 'owner')`,
			[workspaceId],
		);
		const conversation = await client.query<{ id: string }>(
			`insert into conversation (user_id, project_id)
			 values ('user-1', $1) returning id`,
			[workspaceId],
		);
		conversationId = conversation.rows[0].id;
		const message = await client.query<{ id: number }>(
			`insert into message (conversation_id, message, model, thinking_level)
			 values ($1, '{}'::jsonb, 'provider/model', 'off') returning id`,
			[conversationId],
		);
		messageId = message.rows[0].id;

		for (const file of files.slice(collaborationIndex)) {
			await apply(client, file);
		}
	}, 60_000);

	afterAll(async () => {
		await client?.end();
		const admin = await connect(adminUrl.toString());
		await admin.query(`drop database if exists "${database}" with (force)`);
		await admin.end();
	});

	it("copies a v1 Collaborator to a User Member", async () => {
		const member = await client.query(
			`select workspace_id, actor_kind, actor_id, role, sponsor_user_id
			 from workspace_member where workspace_id = $1`,
			[workspaceId],
		);
		expect(member.rows).toEqual([
			{
				workspace_id: workspaceId,
				actor_kind: "user",
				actor_id: "user-1",
				role: "owner",
				sponsor_user_id: null,
			},
		]);
	});

	it("keeps a v1 Conversation as a personal one and drops the Workspace Conversation scope", async () => {
		const conversation = await client.query(
			`select issue_id from conversation where id = $1`,
			[conversationId],
		);
		expect(conversation.rows).toEqual([{ issue_id: null }]);
		const tables = await client.query(
			`select to_regclass('public.thread_participant') as thread_participant,
			        to_regclass('public.thread_read') as thread_read,
			        to_regclass('public.conversation_read') as conversation_read`,
		);
		expect(tables.rows[0]).toEqual({
			thread_participant: null,
			thread_read: null,
			conversation_read: null,
		});
	});

	it("leaves an existing message's author empty", async () => {
		const message = await client.query(
			`select author_kind, author_id from message where id = $1`,
			[messageId],
		);
		expect(message.rows).toEqual([{ author_kind: null, author_id: null }]);
	});

	it("leaves no Issue Types, custom Fields or custom Statuses", async () => {
		const gone = await client.query(
			`select to_regclass('public.issue_status') as statuses,
			        to_regclass('public.issue_type') as types,
			        to_regclass('public.field_definition') as fields,
			        to_regclass('public.issue_type_field') as type_fields,
			        to_regclass('public.issue_field_value') as field_values`,
		);
		expect(gone.rows[0]).toEqual({
			statuses: null,
			types: null,
			fields: null,
			type_fields: null,
			field_values: null,
		});
	});

	it("backfills no Issues, Links, Attention or Events", async () => {
		for (const table of ["issue", "link", "attention", "workspace_event"]) {
			const rows = await client.query(
				`select count(*)::int as count from ${table}`,
			);
			expect(rows.rows[0].count).toBe(0);
		}
	});
});
