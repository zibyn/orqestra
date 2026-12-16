import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Against a temporary database made from TEST_DATABASE_URL's admin connection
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

// A database that has run 0071, holds Project rows with relationships, then runs 0072
describe.skipIf(!url)("workspace rename migration (0071 to 0072)", () => {
	const adminUrl = new URL(url as string);
	adminUrl.pathname = "/postgres";
	const database = `orqestra_workspace_rename_${process.pid}_${Date.now()}`;
	let client: Client;
	let workspaceId: string;
	let issueId: string;
	let relatedIssueId: string;
	let conversationId: string;

	beforeAll(async () => {
		const admin = await connect(adminUrl.toString());
		await admin.query(`create database "${database}"`);
		await admin.end();

		const target = new URL(url as string);
		target.pathname = `/${database}`;
		client = await connect(target.toString());

		const files = migrationFiles();
		const renameIndex = files.findIndex((name) => name.startsWith("0072_"));
		if (renameIndex < 0)
			throw new Error("0072_rename_project_to_workspace.sql is missing");
		for (const file of files.slice(0, renameIndex)) {
			await apply(client, file);
		}

		const project = await client.query<{ id: string }>(
			`insert into project (name) values ('Lab') returning id`,
		);
		workspaceId = project.rows[0].id;
		await client.query(
			`insert into project_member (project_id, actor_kind, actor_id, role, sponsor_user_id)
			 values ($1, 'user', 'owner-1', 'owner', null)`,
			[workspaceId],
		);
		await client.query(
			`insert into project_agent_config (project_id, agent_id, updated_by_user_id)
			 values ($1, 'agent-1', 'owner-1')`,
			[workspaceId],
		);
		const status = await client.query<{ id: string }>(
			`insert into issue_status (project_id, name, type, position)
			 values ($1, 'Todo', 'todo', 0) returning id`,
			[workspaceId],
		);
		const type = await client.query<{ id: string }>(
			`insert into issue_type (project_id, name, position)
			 values ($1, 'Task', 0) returning id`,
			[workspaceId],
		);
		const issue = async (number: number, title: string) =>
			(
				await client.query<{ id: string }>(
					`insert into issue
					 (project_id, number, type_id, title, status_id, created_by_kind, created_by_id)
					 values ($1, $2, $3, $4, $5, 'user', 'owner-1') returning id`,
					[workspaceId, number, type.rows[0].id, title, status.rows[0].id],
				)
			).rows[0].id;
		issueId = await issue(1, "First");
		relatedIssueId = await issue(2, "Second");
		await client.query(
			`insert into issue_relation
			 (project_id, issue_id, related_issue_id, kind, created_by_kind, created_by_id)
			 values ($1, $2, $3, 'blocks', 'user', 'owner-1')`,
			[workspaceId, issueId, relatedIssueId],
		);
		await client.query(
			`insert into field_definition (project_id, key, name, type)
			 values ($1, 'owner', 'Owner', 'text')`,
			[workspaceId],
		);
		await client.query(
			`insert into issue_template (project_id, name, created_by_kind, created_by_id)
			 values ($1, 'Bug report', 'user', 'owner-1')`,
			[workspaceId],
		);
		const conversation = await client.query<{ id: string }>(
			`insert into conversation (user_id, project_id)
			 values ('user-1', $1) returning id`,
			[workspaceId],
		);
		conversationId = conversation.rows[0].id;
		await client.query(
			`insert into library_file (user_id, project_id, name, size, key, origin, scope)
			 values ('user-1', $1, 'notes.txt', 5, 'migration-test-notes', 'upload', 'library')`,
			[workspaceId],
		);
		await client.query(
			`insert into usage
			 (user_id, provider, model_id, conversation_id, project_id, purpose,
			  input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost)
			 values ('user-1', 'provider', 'model', $1, $2, 'step', 1, 2, 0, 0, 0.5)`,
			[conversationId, workspaceId],
		);
		await client.query(
			`insert into link
			 (project_id, subject_kind, subject_id, url, created_by_kind, created_by_id)
			 values ($1, 'issue', $2, 'https://example.com/pr/1', 'user', 'owner-1')`,
			[workspaceId, issueId],
		);
		await client.query(
			`insert into attention
			 (user_id, project_id, reason, subject_kind, subject_id, actor_kind, actor_id)
			 values ('user-1', $1, 'mention', 'issue', $2, 'user', 'owner-1')`,
			[workspaceId, issueId],
		);
		await client.query(
			`insert into project_event
			 (project_id, actor_kind, actor_id, kind, subject_kind, subject_id)
			 values ($1, 'user', 'owner-1', 'project_update_posted', 'project_update', $2)`,
			[workspaceId, relatedIssueId],
		);
		await client.query(
			`insert into project_update (project_id, author_user_id, health, body)
			 values ($1, 'owner-1', 'on_track', 'Going well')`,
			[workspaceId],
		);
		await client.query(
			`insert into project_view (project_id, name, scope, config, created_by_user_id)
			 values ($1, 'Mine', 'shared', '{}'::jsonb, 'owner-1')`,
			[workspaceId],
		);

		for (const file of files.slice(renameIndex)) {
			await apply(client, file);
		}
	}, 60_000);

	afterAll(async () => {
		await client?.end();
		const admin = await connect(adminUrl.toString());
		await admin.query(`drop database if exists "${database}" with (force)`);
		await admin.end();
	});

	it("renames the Project tables to Workspace tables", async () => {
		const oldTables = await client.query(
			`select to_regclass('public.project') as project,
			        to_regclass('public.project_member') as project_member,
			        to_regclass('public.project_agent_config') as project_agent_config,
			        to_regclass('public.project_event') as project_event,
			        to_regclass('public.project_update') as project_update,
			        to_regclass('public.project_view') as project_view`,
		);
		expect(oldTables.rows[0]).toEqual({
			project: null,
			project_member: null,
			project_agent_config: null,
			project_event: null,
			project_update: null,
			project_view: null,
		});
		const newTables = await client.query(
			`select to_regclass('public.workspace') as workspace,
			        to_regclass('public.workspace_member') as workspace_member,
			        to_regclass('public.workspace_agent_config') as workspace_agent_config,
			        to_regclass('public.workspace_event') as workspace_event,
			        to_regclass('public.workspace_update') as workspace_update,
			        to_regclass('public.workspace_view') as workspace_view`,
		);
		expect(newTables.rows[0]).toEqual({
			workspace: "workspace",
			workspace_member: "workspace_member",
			workspace_agent_config: "workspace_agent_config",
			workspace_event: "workspace_event",
			workspace_update: "workspace_update",
			workspace_view: "workspace_view",
		});
	});

	it("renames every project_id and limits column to Workspace names", async () => {
		const oldColumns = await client.query(
			`select table_name, column_name from information_schema.columns
			 where table_schema = 'public' and column_name like '%project%'`,
		);
		expect(oldColumns.rows).toEqual([]);
		const newColumns = await client.query<{
			table_name: string;
			column_name: string;
		}>(
			`select table_name, column_name from information_schema.columns
			 where table_schema = 'public'
			   and column_name in (
			     'workspace_id', 'max_workspaces_per_user',
			     'max_collaborators_per_workspace', 'max_issues_per_workspace'
			   )`,
		);
		const found = new Set(
			newColumns.rows.map((row) => `${row.table_name}.${row.column_name}`),
		);
		for (const table of [
			"attention",
			"conversation",
			"field_definition",
			"issue",
			"issue_relation",
			"issue_status",
			"issue_template",
			"issue_type",
			"library_file",
			"link",
			"usage",
			"workspace_agent_config",
			"workspace_event",
			"workspace_member",
			"workspace_update",
			"workspace_view",
		])
			expect(found.has(`${table}.workspace_id`)).toBe(true);
		for (const column of [
			"max_workspaces_per_user",
			"max_collaborators_per_workspace",
			"max_issues_per_workspace",
		])
			expect(found.has(`limits.${column}`)).toBe(true);
	});

	it("renames constraints and indexes to Workspace names", async () => {
		const oldObjects = await client.query(
			`select conname as name from pg_constraint where conname ilike '%project%'
			 union all
			 select indexname from pg_indexes
			 where schemaname = 'public' and (indexname ilike '%project%' or indexdef ilike '%project%')`,
		);
		expect(oldObjects.rows).toEqual([]);
		const constraints = await client.query<{ conname: string }>(
			`select conname from pg_constraint
			 where conrelid in ('workspace'::regclass, 'workspace_member'::regclass,
			   'issue'::regclass, 'conversation'::regclass)
			 order by conname`,
		);
		expect(constraints.rows.map((row) => row.conname)).toEqual(
			expect.arrayContaining([
				"workspace_pkey",
				"workspace_member_workspace_id_workspace_id_fk",
				"workspace_member_workspace_id_actor_kind_actor_id_pk",
				"issue_workspace_id_workspace_id_fk",
				"issue_workspace_id_number_unique",
				"conversation_workspace_id_workspace_id_fk",
				"conversation_issue_needs_workspace",
			]),
		);
		const indexes = await client.query<{ indexname: string }>(
			`select indexname from pg_indexes
			 where schemaname = 'public' and indexname in (
			   'workspace_member_one_owner', 'workspace_event_workspace_idx',
			   'workspace_update_workspace_idx', 'workspace_view_one_default',
			   'conversation_workspace_idx', 'usage_workspace_idx'
			 )`,
		);
		expect(indexes.rows).toHaveLength(6);
	});

	it("keeps existing rows with the same relationships", async () => {
		const workspace = await client.query(
			`select w.id, w.name, m.role
			 from workspace w
			 join workspace_member m on m.workspace_id = w.id`,
		);
		expect(workspace.rows).toEqual([
			{ id: workspaceId, name: "Lab", role: "owner" },
		]);
		const issueRows = await client.query(
			`select i.number, i.title, i.workspace_id,
			        r.related_issue_id, c.workspace_id as conversation_workspace_id
			 from issue i
			 join issue_relation r on r.issue_id = i.id
			 join conversation c on c.workspace_id = i.workspace_id
			 order by i.number`,
		);
		expect(issueRows.rows).toEqual([
			{
				number: 1,
				title: "First",
				workspace_id: workspaceId,
				related_issue_id: relatedIssueId,
				conversation_workspace_id: workspaceId,
			},
		]);
		const counts = await client.query(
			`select
			   (select count(*)::int from workspace_agent_config where workspace_id = $1) as agent_config,
			   (select count(*)::int from workspace_update where workspace_id = $1) as updates,
			   (select count(*)::int from workspace_view where workspace_id = $1) as views,
			   (select count(*)::int from link where workspace_id = $1) as links,
			   (select count(*)::int from attention where workspace_id = $1) as attention,
			   (select count(*)::int from library_file where workspace_id = $1) as files,
			   (select count(*)::int from usage where workspace_id = $1) as usage`,
			[workspaceId],
		);
		expect(counts.rows[0]).toEqual({
			agent_config: 1,
			updates: 1,
			views: 1,
			links: 1,
			attention: 1,
			files: 1,
			usage: 1,
		});
		const event = await client.query(
			`select kind, subject_kind from workspace_event where workspace_id = $1`,
			[workspaceId],
		);
		expect(event.rows).toEqual([
			{
				kind: "workspace_update_posted",
				subject_kind: "workspace_update",
			},
		]);
	});
});
