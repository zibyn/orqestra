import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	ISSUE_FIXTURE,
	seedIssueCollaborationFixture,
} from "./issue-collaboration-fixture.ts";

// Full upgrade drills against throwaway databases made from TEST_DATABASE_URL's admin
// connection. Never run these against a development or production database.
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

describe.skipIf(!url)(
	"empty database upgrade to the latest schema (Postgres)",
	() => {
		const adminUrl = new URL(url as string);
		adminUrl.pathname = "/postgres";
		const database = `orqestra_empty_upgrade_${process.pid}_${Date.now()}`;
		let pool: Pool;

		beforeAll(async () => {
			const admin = await connect(adminUrl.toString());
			await admin.query(`create database "${database}"`);
			await admin.end();

			const target = new URL(url as string);
			target.pathname = `/${database}`;
			pool = new Pool({ connectionString: target.toString() });
			await migrate(drizzle(pool), { migrationsFolder: drizzleDir });
		}, 60_000);

		afterAll(async () => {
			await pool?.end();
			const admin = await connect(adminUrl.toString());
			await admin.query(`drop database if exists "${database}" with (force)`);
			await admin.end();
		});

		it("applies every journal migration and lands on the open/closed collaboration schema", async () => {
			const journal = JSON.parse(
				readFileSync(join(drizzleDir, "meta", "_journal.json"), "utf8"),
			) as { entries: { tag: string }[] };
			const applied = await pool.query<{ count: string }>(
				`select count(*)::text as count from drizzle.__drizzle_migrations`,
			);
			expect(Number(applied.rows[0].count)).toBe(journal.entries.length);

			const tables = await pool.query<{ table_name: string }>(
				`select table_name from information_schema.tables
			 where table_schema = 'public' order by table_name`,
			);
			const names = tables.rows.map((row) => row.table_name);
			expect(names).toEqual(
				expect.arrayContaining([
					"issue",
					"issue_agent_message",
					"issue_deliverable",
					"issue_handoff",
					"issue_question",
					"conversation",
					"message",
				]),
			);
			for (const legacy of [
				"issue_status",
				"issue_type",
				"issue_field",
				"issue_template",
				"issue_relation",
			])
				expect(names).not.toContain(legacy);

			const workspace = await pool.query<{ id: string }>(
				`insert into workspace (name) values ('Fresh') returning id`,
			);
			const workspaceId = workspace.rows[0].id;
			await pool.query(
				`insert into workspace_member (workspace_id, actor_kind, actor_id, role)
			 values ($1, 'user', 'owner', 'owner')`,
				[workspaceId],
			);
			const fresh = await pool.query<{ status: string; number: number }>(
				`insert into issue (workspace_id, number, title, created_by_kind, created_by_id)
			 values ($1, 1, 'Fresh issue', 'user', 'owner') returning status, number`,
				[workspaceId],
			);
			expect(fresh.rows).toEqual([{ status: "open", number: 1 }]);
			await expect(
				pool.query(
					`insert into issue (workspace_id, number, title, status, created_by_kind, created_by_id)
				 values ($1, 2, 'Old status', 'todo', 'user', 'owner')`,
					[workspaceId],
				),
			).rejects.toThrow();
		});
	},
);

// A 0076-era database with an active queued Inbox item blocks the first migration; once drained,
// every later migration runs in order and the upgraded Workspace keeps its history intact.
describe.skipIf(!url)(
	"Issue collaboration full upgrade from the 0076 fixture (Postgres)",
	() => {
		const adminUrl = new URL(url as string);
		adminUrl.pathname = "/postgres";
		const database = `orqestra_upgrade_chain_${process.pid}_${Date.now()}`;
		const w = ISSUE_FIXTURE;
		let client: Client;

		beforeAll(async () => {
			const admin = await connect(adminUrl.toString());
			await admin.query(`create database "${database}"`);
			await admin.end();

			const target = new URL(url as string);
			target.pathname = `/${database}`;
			client = await connect(target.toString());

			const files = migrationFiles();
			const fixtureIndex = files.findIndex((name) => name.startsWith("0076_"));
			if (fixtureIndex < 0)
				throw new Error("0076_drop_issue_types_fields.sql is missing");
			for (const file of files.slice(0, fixtureIndex + 1)) {
				await apply(client, file);
			}
			await seedIssueCollaborationFixture(client);
		}, 60_000);

		afterAll(async () => {
			await client?.end();
			const admin = await connect(adminUrl.toString());
			await admin.query(`drop database if exists "${database}" with (force)`);
			await admin.end();
		});

		it("blocks while queued work exists, then upgrades through every later migration preserving history and permissions", async () => {
			const files = migrationFiles();
			const fixtureIndex = files.findIndex((name) => name.startsWith("0076_"));
			const later = files.slice(fixtureIndex + 1);

			// active queued work on an Issue conversation blocks the upgrade before any schema change
			const queued = await client.query<{ id: number }>(
				`insert into inbox (conversation_id, message, model, thinking_level, wake)
				 values ($1, '{"role":"user","content":"later","timestamp":0}'::jsonb,
				         'faux/faux-1', 'off', true) returning id`,
				[w.conversations.doing],
			);
			await expect(async () => {
				await client.query("begin");
				try {
					await apply(client, later[0]);
					await client.query("commit");
				} catch (error) {
					await client.query("rollback");
					throw error;
				}
			}).rejects.toThrow(/Cannot migrate Issue collaboration/);
			const blocked = await client.query<{ purpose: string | null }>(
				`select column_name as purpose from information_schema.columns
				 where table_schema = 'public' and table_name = 'conversation'
				   and column_name in ('purpose', 'revoked_at') limit 1`,
			);
			expect(blocked.rows).toEqual([]);
			const noQuestions = await client.query(
				`select to_regclass('public.issue_question') as name`,
			);
			expect(noQuestions.rows[0].name).toBeNull();

			// drain the queued work, then the whole chain succeeds in order
			await client.query(`delete from inbox where id = $1`, [
				queued.rows[0].id,
			]);
			for (const file of later) await apply(client, file);

			// issues: numbers, creators, and open/closed mapping with the original values in history
			const issues = await client.query(
				`select i.id, i.number, i.title, i.status, i.created_by_kind, i.created_by_id,
				        i.body
				 from issue i where i.workspace_id = $1 order by i.number`,
				[w.workspaceId],
			);
			expect(issues.rows).toEqual([
				{
					id: w.issues.todo,
					number: 1,
					title: "Pricing draft",
					status: "open",
					created_by_kind: "user",
					created_by_id: "owner",
					body: "Collect the pricing assumptions before assigning anyone.",
				},
				{
					id: w.issues.doing,
					number: 2,
					title: "Draft pricing table",
					status: "open",
					created_by_kind: "user",
					created_by_id: "editor",
					body: "Editor keeps the draft table in the comments.",
				},
				{
					id: w.issues.done,
					number: 3,
					title: "Confirm pricing tier",
					status: "open",
					created_by_kind: "user",
					created_by_id: "owner",
					body: "Researcher started, analyst took over and asked the owner.",
				},
				{
					id: w.issues.canceled,
					number: 4,
					title: "Run pricing regression",
					status: "closed",
					created_by_kind: "user",
					created_by_id: "editor",
					body: "The regression Run failed before replying.",
				},
			]);
			const migrationEvents = await client.query(
				`select subject_id, actor_kind, actor_id, payload
				 from workspace_event
				 where workspace_id = $1 and actor_kind = 'system' and actor_id = 'migration'
				   and kind = 'status_changed' and subject_kind = 'issue'
				 order by subject_id`,
				[w.workspaceId],
			);
			expect(
				Object.fromEntries(
					migrationEvents.rows.map((row) => [row.subject_id, row.payload]),
				),
			).toEqual({
				[w.issues.todo]: { from: "todo", to: "open" },
				[w.issues.doing]: { from: "doing", to: "open" },
				[w.issues.done]: {
					from: "done",
					to: "open",
					reason: "legacy_active_work",
				},
				[w.issues.canceled]: { from: "canceled", to: "closed" },
			});
			expect(
				migrationEvents.rows.every(
					(row) => row.actor_kind === "system" && row.actor_id === "migration",
				),
			).toBe(true);

			// shared comment roots keep ids, visible comments, authors, replies and attachments
			const shared = await client.query(
				`select id, purpose, agent_id, status, failure, awaiting_reply
				 from conversation where issue_id is not null and parent_id is null
				   and purpose = 'issue_comments' order by id`,
			);
			expect(shared.rows).toEqual([
				{
					id: w.conversations.doing,
					purpose: "issue_comments",
					agent_id: null,
					status: "idle",
					failure: null,
					awaiting_reply: false,
				},
				{
					id: w.conversations.done,
					purpose: "issue_comments",
					agent_id: null,
					status: "idle",
					failure: null,
					awaiting_reply: false,
				},
				{
					id: w.conversations.canceled,
					purpose: "issue_comments",
					agent_id: null,
					status: "idle",
					failure: null,
					awaiting_reply: false,
				},
			]);
			const visibleComments = await client.query(
				`select id, conversation_id, author_kind, author_id, reply_to_id
				 from message
				 where conversation_id in ($1, $2, $3) and author_kind is not null
				 order by id`,
				[w.conversations.doing, w.conversations.done, w.conversations.canceled],
			);
			expect(visibleComments.rows).toEqual([
				{
					id: w.messages.doingComment,
					conversation_id: w.conversations.doing,
					author_kind: "user",
					author_id: "editor",
					reply_to_id: null,
				},
				{
					id: w.messages.doingReply,
					conversation_id: w.conversations.doing,
					author_kind: "user",
					author_id: "removed-user",
					reply_to_id: w.messages.doingComment,
				},
				{
					id: w.messages.canceledPrompt,
					conversation_id: w.conversations.canceled,
					author_kind: "user",
					author_id: "editor",
					reply_to_id: null,
				},
				{
					id: w.messages.donePrompt,
					conversation_id: w.conversations.done,
					author_kind: "user",
					author_id: "owner",
					reply_to_id: null,
				},
				{
					id: w.messages.retiredReply,
					conversation_id: w.conversations.done,
					author_kind: "agent",
					author_id: "retired-agent",
					reply_to_id: null,
				},
				{
					id: w.messages.reassignedPrompt,
					conversation_id: w.conversations.done,
					author_kind: "user",
					author_id: "owner",
					reply_to_id: null,
				},
				{
					id: w.messages.pendingQuestion,
					conversation_id: w.conversations.done,
					author_kind: "agent",
					author_id: "analyst",
					reply_to_id: null,
				},
			]);
			const attachments = await client.query(
				`select id, conversation_id, file_id, name, message_id
				 from attachment where id in ($1, $2) order by id`,
				[w.attachments.draft, w.attachments.chart],
			);
			expect(attachments.rows).toEqual([
				{
					id: w.attachments.draft,
					conversation_id: w.conversations.doing,
					file_id: w.files.draft,
					name: "pricing-draft.csv",
					message_id: null,
				},
			]);
			const leaked = await client.query(
				`select a.id from attachment a join conversation c on c.id = a.conversation_id
				 where a.file_id = $1 and c.purpose = 'issue_comments'`,
				[w.files.chart],
			);
			expect(leaked.rows).toEqual([]);
			const filesRows = await client.query(
				`select id, name, key, origin, scope from library_file
				 where workspace_id = $1 order by created_at, id`,
				[w.workspaceId],
			);
			expect(filesRows.rows).toEqual([
				{
					id: w.files.draft,
					name: "pricing-draft.csv",
					key: `files/${w.files.draft}`,
					origin: "upload",
					scope: "library",
				},
				{
					id: w.files.chart,
					name: "chart.png",
					key: `files/${w.files.chart}`,
					origin: "agent",
					scope: "library",
				},
			]);

			// execution roots keep the single assigned Agent's transcript, failure, pending Question and timer ownership
			const executions = await client.query<{
				id: string;
				issue_id: string;
				agent_id: string;
				status: string;
				failure: string | null;
				awaiting_reply: boolean;
				revoked_at: Date | null;
				h: string | null;
			}>(
				`select id, issue_id, agent_id, status, failure, awaiting_reply, revoked_at, handoff_id as h
				 from conversation where purpose = 'issue_execution' order by issue_id`,
			);
			expect(executions.rows).toHaveLength(2);
			const doneRoot = executions.rows.find(
				(row) => row.issue_id === w.issues.done,
			);
			const canceledRoot = executions.rows.find(
				(row) => row.issue_id === w.issues.canceled,
			);
			expect(doneRoot).toMatchObject({
				agent_id: "analyst",
				status: "idle",
				failure: null,
				awaiting_reply: true,
				revoked_at: null,
			});
			expect(doneRoot?.h).toBeTruthy();
			expect(canceledRoot).toMatchObject({
				agent_id: "researcher",
				status: "failed",
				failure: "error",
				awaiting_reply: false,
				revoked_at: null,
			});
			const copied = await client.query<{ message: unknown }>(
				`select message from message where conversation_id = $1 order by id`,
				[doneRoot?.id],
			);
			expect(copied.rows).toHaveLength(5);
			const question = await client.query(
				`select q.question, q.suggestions, q.status, q.agent_id, q.conversation_id,
				        q.source_message_id, q.public_message_id, m.conversation_id as public_conversation_id
				 from issue_question q join message m on m.id = q.public_message_id
				 where q.issue_id = $1`,
				[w.issues.done],
			);
			expect(question.rows).toEqual([
				{
					question: "Which tier should we charge?",
					suggestions: ["Starter", "Team"],
					status: "pending",
					agent_id: "analyst",
					conversation_id: doneRoot?.id,
					source_message_id: expect.any(Number),
					public_message_id: w.messages.pendingQuestion,
					public_conversation_id: w.conversations.done,
				},
			]);

			// Links, Participants, removed-Member history and Activity are intact
			const links = await client.query(
				`select id, subject_id, url, title, created_by_kind, created_by_id
				 from link where workspace_id = $1 order by id`,
				[w.workspaceId],
			);
			expect(links.rows).toEqual([
				{
					id: w.links.todo,
					subject_id: w.issues.todo,
					url: "https://example.com/specs/pricing",
					title: "Pricing specs",
					created_by_kind: "user",
					created_by_id: "owner",
				},
				{
					id: w.links.doing,
					subject_id: w.issues.doing,
					url: "https://example.com/sheets/draft",
					title: "Draft sheet",
					created_by_kind: "user",
					created_by_id: "editor",
				},
				{
					id: w.links.done,
					subject_id: w.issues.done,
					url: "https://example.com/reports/model",
					title: "Pricing model",
					created_by_kind: "agent",
					created_by_id: "analyst",
				},
				{
					id: w.links.canceled,
					subject_id: w.issues.canceled,
					url: "https://example.com/regression/run",
					title: "Regression run",
					created_by_kind: "user",
					created_by_id: "editor",
				},
			]);
			const participants = await client.query(
				`select p.issue_id, p.actor_kind, p.actor_id, p.added_by_kind, p.added_by_id
				 from issue_participant p join issue i on i.id = p.issue_id
				 where i.workspace_id = $1 order by p.issue_id, p.actor_kind, p.actor_id`,
				[w.workspaceId],
			);
			expect(participants.rows).toHaveLength(11);
			expect(participants.rows).toEqual(
				expect.arrayContaining([
					{
						issue_id: w.issues.doing,
						actor_kind: "user",
						actor_id: "viewer",
						added_by_kind: "user",
						added_by_id: "editor",
					},
					{
						issue_id: w.issues.done,
						actor_kind: "agent",
						actor_id: "analyst",
						added_by_kind: "user",
						added_by_id: "owner",
					},
				]),
			);
			const members = await client.query(
				`select actor_kind, actor_id, role, sponsor_user_id
				 from workspace_member where workspace_id = $1
				 order by actor_kind, actor_id`,
				[w.workspaceId],
			);
			expect(members.rows).toEqual([
				{
					actor_kind: "agent",
					actor_id: "analyst",
					role: "editor",
					sponsor_user_id: "owner",
				},
				{
					actor_kind: "agent",
					actor_id: "researcher",
					role: "editor",
					sponsor_user_id: "owner",
				},
				{
					actor_kind: "user",
					actor_id: "editor",
					role: "editor",
					sponsor_user_id: null,
				},
				{
					actor_kind: "user",
					actor_id: "owner",
					role: "owner",
					sponsor_user_id: null,
				},
				{
					actor_kind: "user",
					actor_id: "viewer",
					role: "viewer",
					sponsor_user_id: null,
				},
			]);
			const removed = await client.query(
				`select actor_id from workspace_member
				 where workspace_id = $1 and actor_id in ('removed-user', 'retired-agent')`,
				[w.workspaceId],
			);
			expect(removed.rows).toEqual([]);
			const events = await client.query<{ count: number }>(
				`select count(*)::int as count from workspace_event where workspace_id = $1`,
				[w.workspaceId],
			);
			expect(events.rows[0].count).toBe(44);
			const oldEvent = await client.query(
				`select payload from workspace_event
				 where workspace_id = $1 and subject_id = $2 and kind = 'status_changed' and actor_id = 'owner'
				 order by created_at limit 1`,
				[w.workspaceId, w.issues.done],
			);
			expect(oldEvent.rows).toEqual([
				{ payload: { from: "todo", to: "doing" } },
			]);
		});
	},
);
