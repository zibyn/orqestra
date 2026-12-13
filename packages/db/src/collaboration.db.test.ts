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
	FieldType,
	IssuePriority,
	IssueStatusType,
	LinkKind,
	ProjectEventKind,
	ProjectMemberKind,
	ProjectVisibility,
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
	it("generalises project_collaborator to project_member", async () => {
		const client = await connect(url as string);
		try {
			const columns = await client.query<{ column_name: string }>(
				`select column_name from information_schema.columns
				 where table_schema = 'public' and table_name = 'project_member'
				 order by column_name`,
			);
			expect(columns.rows.map((row) => row.column_name)).toEqual([
				"actor_id",
				"actor_kind",
				"created_at",
				"project_id",
				"role",
				"sponsor_user_id",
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
	let projectId: string;

	beforeAll(async () => {
		client = await connect(url as string);
	});
	afterAll(async () => {
		await client.end();
	});
	beforeEach(async () => {
		const project = await client.query<{ id: string }>(
			`insert into project (name) values (gen_random_uuid()::text) returning id`,
		);
		projectId = project.rows[0].id;
	});
	afterEach(async () => {
		await client.query(`delete from project where id = $1`, [projectId]);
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
				`insert into project_member (project_id, actor_kind, actor_id, role, sponsor_user_id)
				 values ($1, $2, $3, $4, $5)`,
				[projectId, kind, id, role, sponsor],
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

	it("rejects a bad Thread visibility and participant actor kinds", async () => {
		const conversation = await client.query<{ id: string }>(
			`insert into conversation (user_id, project_id) values ('user-1', $1) returning id`,
			[projectId],
		);
		const id = conversation.rows[0].id;
		await rejects(
			client.query(
				`update conversation set visibility = 'secret' where id = $1`,
				[id],
			),
		);
		const insert = (kind: string, addedBy: string) =>
			client.query(
				`insert into thread_participant
				 (conversation_id, actor_kind, actor_id, added_by_kind, added_by_id)
				 values ($1, $2, $3, $4, 'user-1')`,
				[id, kind, `${kind}-1`, addedBy],
			);
		await rejects(insert("robot", "user"));
		await rejects(insert("user", "robot"));
		await insert("user", "system");
	});

	it("rejects a bad Mention actor kind", async () => {
		const conversation = await client.query<{ id: string }>(
			`insert into conversation (user_id, project_id) values ('user-1', $1) returning id`,
			[projectId],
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

	it("rejects bad Issue Statuses, Types, Fields and Issues", async () => {
		await rejects(
			client.query(
				`insert into issue_status (project_id, name, type, position)
				 values ($1, 'Blocked', 'blocked', 0)`,
				[projectId],
			),
		);
		const status = await client.query<{ id: string }>(
			`insert into issue_status (project_id, name, type, position)
			 values ($1, 'Todo', 'todo', 0) returning id`,
			[projectId],
		);
		const type = await client.query<{ id: string }>(
			`insert into issue_type (project_id, name, position, is_default)
			 values ($1, 'Task', 0, true) returning id`,
			[projectId],
		);
		await rejects(
			client.query(
				`insert into issue_type (project_id, name, position, is_default)
				 values ($1, 'Bug', 1, true)`,
				[projectId],
			),
			"23505",
		);
		await rejects(
			client.query(
				`insert into field_definition (project_id, key, name, type)
				 values ($1, 'score', 'Score', 'rating')`,
				[projectId],
			),
		);
		const issue = (title: string, priority: string, kind: string) =>
			client.query(
				`insert into issue
				 (project_id, type_id, title, status_id, created_by_kind, created_by_id, priority)
				 values ($1, $2, $3, $4, $5, 'user-1', $6)`,
				[projectId, type.rows[0].id, title, status.rows[0].id, kind, priority],
			);
		await rejects(issue("", "normal", "user"));
		await rejects(issue("x".repeat(201), "normal", "user"));
		await rejects(issue("ok", "ASAP", "user"));
		await rejects(issue("ok", "normal", "robot"));
		await rejects(
			client.query(
				`insert into issue (project_id, type_id, title, status_id, created_by_kind, created_by_id)
				 values ($1, $2, null, $3, 'user', 'user-1')`,
				[projectId, type.rows[0].id, status.rows[0].id],
			),
			"23502",
		);
	});

	it("rejects a bad Issue Participant actor kinds", async () => {
		const status = await client.query<{ id: string }>(
			`insert into issue_status (project_id, name, type, position)
			 values ($1, 'Todo', 'todo', 0) returning id`,
			[projectId],
		);
		const type = await client.query<{ id: string }>(
			`insert into issue_type (project_id, name, position, is_default)
			 values ($1, 'Task', 0, true) returning id`,
			[projectId],
		);
		const issue = await client.query<{ id: string }>(
			`insert into issue
			 (project_id, type_id, title, status_id, created_by_kind, created_by_id)
			 values ($1, $2, 'Issue', $3, 'user', 'user-1') returning id`,
			[projectId, type.rows[0].id, status.rows[0].id],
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

	it("rejects a bad Link subject, kind, empty URL and author", async () => {
		const conversation = await client.query<{ id: string }>(
			`insert into conversation (user_id, project_id) values ('user-1', $1) returning id`,
			[projectId],
		);
		const insert = (
			subjectKind: string,
			kind: string,
			url: string,
			byKind: string,
		) =>
			client.query(
				`insert into link
				 (project_id, subject_kind, subject_id, kind, url, created_by_kind, created_by_id)
				 values ($1, $2, $3, $4, $5, $6, 'user-1')`,
				[projectId, subjectKind, conversation.rows[0].id, kind, url, byKind],
			);
		await rejects(insert("project", "url", "https://example.com", "user"));
		await rejects(insert("thread", "file", "https://example.com", "user"));
		await rejects(insert("thread", "url", "", "user"));
		await rejects(insert("thread", "url", "https://example.com", "system"));
		await insert("thread", "pull_request", "https://example.com/pr/1", "agent");
	});

	it("rejects a bad Attention reason, subject and actor", async () => {
		const insert = (reason: string, subjectKind: string, actorKind: string) =>
			client.query(
				`insert into attention
				 (user_id, project_id, reason, subject_kind, subject_id, actor_kind, actor_id)
				 values ('user-1', $1, $2, $3, gen_random_uuid()::text, $4, 'actor-1')`,
				[projectId, reason, subjectKind, actorKind],
			);
		await rejects(insert("ping", "thread", "user"));
		await rejects(insert("mention", "project", "user"));
		await rejects(insert("mention", "thread", "robot"));
		await insert("thread_invite", "message", "system");
	});

	it("rejects a bad Project Event kind, subject and actor", async () => {
		const insert = (kind: string, subjectKind: string, actorKind: string) =>
			client.query(
				`insert into project_event
				 (project_id, actor_kind, actor_id, kind, subject_kind, subject_id)
				 values ($1, $2, 'actor-1', $3, $4, gen_random_uuid()::text)`,
				[projectId, actorKind, kind, subjectKind],
			);
		await rejects(insert("issue_liked", "issue", "user"));
		await rejects(insert("issue_created", "message", "user"));
		await rejects(insert("issue_created", "issue", "robot"));
		await insert("issue_created", "issue", "agent");
	});

	it("defaults max_issues_per_project to 500", async () => {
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
				`select max_issues_per_project from limits`,
			);
			expect(limits.rows[0].max_issues_per_project).toBe(500);
		} finally {
			await client.query(`rollback`);
		}
	});
});

describe.skipIf(!url)("collaboration schema exports", () => {
	it("exports the collaboration tables and types", () => {
		const tables = [
			"threadParticipant",
			"threadRead",
			"messageMention",
			"issueType",
			"fieldDefinition",
			"issueTypeField",
			"issueFieldValue",
			"link",
			"attention",
			"projectEvent",
		];
		for (const name of tables) {
			expect((schema as Record<string, unknown>)[name]).toBeDefined();
		}
		const memberKinds: ProjectMemberKind[] = ["user", "agent"];
		const statusTypes: IssueStatusType[] = [
			"todo",
			"active",
			"done",
			"canceled",
		];
		const priorities: IssuePriority[] = ["low", "normal", "high", "urgent"];
		const visibilities: ProjectVisibility[] = ["project", "private"];
		const reasons: AttentionReason[] = [
			"mention",
			"reply",
			"assigned",
			"question",
			"run_failed",
			"thread_invite",
		];
		const linkKinds: LinkKind[] = ["url", "pull_request", "document"];
		const fieldTypes: FieldType[] = [
			"text",
			"number",
			"select",
			"multi_select",
			"date",
			"person",
			"url",
			"checkbox",
		];
		const eventKinds: ProjectEventKind[] = [
			"thread_created",
			"thread_updated",
			"thread_linked",
			"thread_unlinked",
			"thread_deleted",
			"thread_participant_added",
			"thread_participant_removed",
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
		expect([
			memberKinds.length,
			statusTypes.length,
			priorities.length,
			visibilities.length,
			reasons.length,
			linkKinds.length,
			fieldTypes.length,
			eventKinds.length,
		]).toEqual([2, 4, 4, 2, 6, 3, 8, 19]);
	});

	it("creates every collaboration table", async () => {
		const names = [
			"project_member",
			"issue_type",
			"field_definition",
			"issue_type_field",
			"issue_field_value",
			"issue_status",
			"issue",
			"issue_participant",
			"thread_participant",
			"thread_read",
			"message_mention",
			"link",
			"attention",
			"project_event",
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
		} finally {
			await client.end();
		}
	});

	it("has no Review, Decision or Pin schema", async () => {
		const client = await connect(url as string);
		try {
			const tables = await client.query(
				`select to_regclass('public.issue_review') as issue_review,
				        to_regclass('public.decision') as decision,
				        to_regclass('public.project_pin') as project_pin`,
			);
			expect(tables.rows[0]).toEqual({
				issue_review: null,
				decision: null,
				project_pin: null,
			});
			const columns = await client.query(
				`select table_name, column_name from information_schema.columns
				 where table_schema = 'public'
				   and (table_name, column_name) in (
				     ('project', 'requires_review'),
				     ('issue', 'review_state'),
				     ('conversation', 'decision_id'),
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

// A database that has run 0051, holds v1 Project data, then runs 0052: the backfill path
describe.skipIf(!url)("collaboration backfill (0051 to 0052)", () => {
	const adminUrl = new URL(url as string);
	adminUrl.pathname = "/postgres";
	const database = `orqestra_collab_${process.pid}_${Date.now()}`;
	let client: Client;
	let projectId: string;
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
		const latest = files.find((name) => name.startsWith("0052_"));
		if (!latest) throw new Error("0052_collaboration.sql is missing");
		for (const file of files.filter((name) => name !== latest)) {
			await apply(client, file);
		}

		const project = await client.query<{ id: string }>(
			`insert into project (name) values ('Backfill') returning id`,
		);
		projectId = project.rows[0].id;
		await client.query(
			`insert into project_collaborator (project_id, user_id, role)
			 values ($1, 'user-1', 'owner')`,
			[projectId],
		);
		const conversation = await client.query<{ id: string }>(
			`insert into conversation (user_id, project_id)
			 values ('user-1', $1) returning id`,
			[projectId],
		);
		conversationId = conversation.rows[0].id;
		const message = await client.query<{ id: number }>(
			`insert into message (conversation_id, message, model, thinking_level)
			 values ($1, '{}'::jsonb, 'provider/model', 'off') returning id`,
			[conversationId],
		);
		messageId = message.rows[0].id;

		await apply(client, latest);
	}, 60_000);

	afterAll(async () => {
		await client?.end();
		const admin = await connect(adminUrl.toString());
		await admin.query(`drop database if exists "${database}" with (force)`);
		await admin.end();
	});

	it("copies a v1 Collaborator to a User Member", async () => {
		const member = await client.query(
			`select project_id, actor_kind, actor_id, role, sponsor_user_id
			 from project_member where project_id = $1`,
			[projectId],
		);
		expect(member.rows).toEqual([
			{
				project_id: projectId,
				actor_kind: "user",
				actor_id: "user-1",
				role: "owner",
				sponsor_user_id: null,
			},
		]);
	});

	it("makes a top-level Project Conversation a project Thread with no participants", async () => {
		const thread = await client.query(
			`select visibility, issue_id from conversation where id = $1`,
			[conversationId],
		);
		expect(thread.rows).toEqual([{ visibility: "project", issue_id: null }]);
		const participants = await client.query(
			`select count(*)::int as count from thread_participant
			 where conversation_id = $1`,
			[conversationId],
		);
		expect(participants.rows[0].count).toBe(0);
	});

	it("leaves an existing message's author empty", async () => {
		const message = await client.query(
			`select author_kind, author_id from message where id = $1`,
			[messageId],
		);
		expect(message.rows).toEqual([{ author_kind: null, author_id: null }]);
	});

	it("gives every Project the default Statuses and Issue Types", async () => {
		const statuses = await client.query(
			`select name, type, position from issue_status
			 where project_id = $1 order by position`,
			[projectId],
		);
		expect(statuses.rows).toEqual([
			{ name: "Todo", type: "todo", position: 0 },
			{ name: "Doing", type: "active", position: 1 },
			{ name: "Done", type: "done", position: 2 },
		]);
		const types = await client.query(
			`select name, position, is_default from issue_type
			 where project_id = $1 order by position`,
			[projectId],
		);
		expect(types.rows).toEqual([
			{ name: "Task", position: 0, is_default: true },
			{ name: "Bug", position: 1, is_default: false },
			{ name: "Feature", position: 2, is_default: false },
		]);
	});

	it("backfills no Issues, Links, Attention, Events or custom Fields", async () => {
		for (const table of [
			"issue",
			"link",
			"attention",
			"project_event",
			"field_definition",
		]) {
			const rows = await client.query(
				`select count(*)::int as count from ${table}`,
			);
			expect(rows.rows[0].count).toBe(0);
		}
	});
});
