import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { seedIssueCollaborationFixture } from "./issue-collaboration-fixture.ts";

// Against a temporary database made from TEST_DATABASE_URL's admin connection
const url = process.env.TEST_DATABASE_URL;
const drizzleDir = join(import.meta.dirname, "..", "drizzle");
const WORKSPACE_ID = "10000000-0000-4000-8000-000000000001";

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

// A 0076-era database with the four fixed Statuses and every kind of Issue collaboration history
describe.skipIf(!url)(
	"Issue collaboration 0076 history fixture (Postgres)",
	() => {
		const adminUrl = new URL(url as string);
		adminUrl.pathname = "/postgres";
		const database = `orqestra_issue_collab_${process.pid}_${Date.now()}`;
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

		it("seeds the 0076 Workspace with four Statuses and records primary keys and authors", async () => {
			const workspaces = await client.query(
				`select id, name, issue_counter, state from workspace`,
			);
			expect(workspaces.rows).toEqual([
				{
					id: WORKSPACE_ID,
					name: "Pricing Lab",
					issue_counter: 4,
					state: "active",
				},
			]);
			const members = await client.query(
				`select actor_kind, actor_id, role, sponsor_user_id
				 from workspace_member where workspace_id = $1
				 order by actor_kind, actor_id`,
				[WORKSPACE_ID],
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
			const issues = await client.query(
				`select id, number, title, body, status, created_by_kind, created_by_id
				 from issue where workspace_id = $1 order by number`,
				[WORKSPACE_ID],
			);
			expect(issues.rows).toEqual([
				{
					id: "20000000-0000-4000-8000-000000000001",
					number: 1,
					title: "Pricing draft",
					body: "Collect the pricing assumptions before assigning anyone.",
					status: "todo",
					created_by_kind: "user",
					created_by_id: "owner",
				},
				{
					id: "20000000-0000-4000-8000-000000000002",
					number: 2,
					title: "Draft pricing table",
					body: "Editor keeps the draft table in the comments.",
					status: "doing",
					created_by_kind: "user",
					created_by_id: "editor",
				},
				{
					id: "20000000-0000-4000-8000-000000000003",
					number: 3,
					title: "Confirm pricing tier",
					body: "Researcher started, analyst took over and asked the owner.",
					status: "done",
					created_by_kind: "user",
					created_by_id: "owner",
				},
				{
					id: "20000000-0000-4000-8000-000000000004",
					number: 4,
					title: "Run pricing regression",
					body: "The regression Run failed before replying.",
					status: "canceled",
					created_by_kind: "user",
					created_by_id: "editor",
				},
			]);
			// the todo Issue has no comment Conversation; the other three have one each
			const conversations = await client.query(
				`select c.id, c.issue_id, i.number, c.agent_id, c.status, c.failure,
				        c.awaiting_reply, c.root_id, c.parent_id
				 from conversation c join issue i on i.id = c.issue_id
				 where c.workspace_id = $1 order by i.number`,
				[WORKSPACE_ID],
			);
			expect(conversations.rows).toEqual([
				{
					id: "30000000-0000-4000-8000-000000000002",
					issue_id: "20000000-0000-4000-8000-000000000002",
					number: 2,
					agent_id: null,
					status: "idle",
					failure: null,
					awaiting_reply: false,
					root_id: "30000000-0000-4000-8000-000000000002",
					parent_id: null,
				},
				{
					id: "30000000-0000-4000-8000-000000000003",
					issue_id: "20000000-0000-4000-8000-000000000003",
					number: 3,
					agent_id: "analyst",
					status: "idle",
					failure: null,
					awaiting_reply: true,
					root_id: "30000000-0000-4000-8000-000000000003",
					parent_id: null,
				},
				{
					id: "30000000-0000-4000-8000-000000000004",
					issue_id: "20000000-0000-4000-8000-000000000004",
					number: 4,
					agent_id: "researcher",
					status: "failed",
					failure: "error",
					awaiting_reply: false,
					root_id: "30000000-0000-4000-8000-000000000004",
					parent_id: null,
				},
			]);
		});

		it("records comment authors, reply relationships, tool results, attachments and the pending Question", async () => {
			const messages = await client.query(
				`select m.id, c.id as conversation_id, i.number, m.author_kind,
				        m.author_id, m.reply_to_id, m.message->>'role' as role
				 from message m
				 join conversation c on c.id = m.conversation_id
				 join issue i on i.id = c.issue_id
				 where c.workspace_id = $1
				 order by m.id`,
				[WORKSPACE_ID],
			);
			expect(messages.rows).toEqual([
				{
					id: 101,
					conversation_id: "30000000-0000-4000-8000-000000000002",
					number: 2,
					author_kind: "user",
					author_id: "editor",
					reply_to_id: null,
					role: "user",
				},
				{
					id: 102,
					conversation_id: "30000000-0000-4000-8000-000000000002",
					number: 2,
					author_kind: "user",
					author_id: "removed-user",
					reply_to_id: 101,
					role: "user",
				},
				{
					id: 103,
					conversation_id: "30000000-0000-4000-8000-000000000004",
					number: 4,
					author_kind: "user",
					author_id: "editor",
					reply_to_id: null,
					role: "user",
				},
				{
					id: 104,
					conversation_id: "30000000-0000-4000-8000-000000000003",
					number: 3,
					author_kind: "user",
					author_id: "owner",
					reply_to_id: null,
					role: "user",
				},
				{
					id: 105,
					conversation_id: "30000000-0000-4000-8000-000000000003",
					number: 3,
					author_kind: "agent",
					author_id: "retired-agent",
					reply_to_id: null,
					role: "assistant",
				},
				{
					id: 106,
					conversation_id: "30000000-0000-4000-8000-000000000003",
					number: 3,
					author_kind: "user",
					author_id: "owner",
					reply_to_id: null,
					role: "user",
				},
				{
					id: 107,
					conversation_id: "30000000-0000-4000-8000-000000000003",
					number: 3,
					author_kind: null,
					author_id: null,
					reply_to_id: null,
					role: "toolResult",
				},
				{
					id: 108,
					conversation_id: "30000000-0000-4000-8000-000000000003",
					number: 3,
					author_kind: "agent",
					author_id: "analyst",
					reply_to_id: null,
					role: "assistant",
				},
			]);

			const mentions = await client.query(
				`select message_id::int as message_id, actor_kind, actor_id
				 from message_mention order by message_id, actor_kind, actor_id`,
			);
			expect(mentions.rows).toEqual([
				{ message_id: 101, actor_kind: "user", actor_id: "viewer" },
				{ message_id: 104, actor_kind: "agent", actor_id: "retired-agent" },
				{ message_id: 106, actor_kind: "agent", actor_id: "analyst" },
			]);

			const attachments = await client.query(
				`select a.id, a.conversation_id, a.file_id, a.name, a.message_id
				 from attachment a join conversation c on c.id = a.conversation_id
				 where c.workspace_id = $1 order by a.id`,
				[WORKSPACE_ID],
			);
			expect(attachments.rows).toEqual([
				{
					id: 201,
					conversation_id: "30000000-0000-4000-8000-000000000002",
					file_id: "40000000-0000-4000-8000-000000000001",
					name: "pricing-draft.csv",
					message_id: null,
				},
				{
					id: 202,
					conversation_id: "30000000-0000-4000-8000-000000000003",
					file_id: "40000000-0000-4000-8000-000000000002",
					name: "chart.png",
					message_id: 107,
				},
			]);
			const files = await client.query(
				`select id, user_id, name, size, key, origin, scope, source_conversation_id
				 from library_file where workspace_id = $1 order by created_at, id`,
				[WORKSPACE_ID],
			);
			expect(files.rows).toEqual([
				{
					id: "40000000-0000-4000-8000-000000000001",
					user_id: "editor",
					name: "pricing-draft.csv",
					size: 128,
					key: "files/40000000-0000-4000-8000-000000000001",
					origin: "upload",
					scope: "library",
					source_conversation_id: "30000000-0000-4000-8000-000000000002",
				},
				{
					id: "40000000-0000-4000-8000-000000000002",
					user_id: "owner",
					name: "chart.png",
					size: 4,
					key: "files/40000000-0000-4000-8000-000000000002",
					origin: "agent",
					scope: "library",
					source_conversation_id: "30000000-0000-4000-8000-000000000003",
				},
			]);

			const commentAttachment = await client.query(
				`select message->'attachments' as attachments from message where id = 101`,
			);
			expect(commentAttachment.rows[0].attachments).toEqual([
				{
					name: "pricing-draft.csv",
					path: "/workspace/uploads/30000000-0000-4000-8000-000000000002/pricing-draft.csv",
					fileId: "40000000-0000-4000-8000-000000000001",
				},
			]);
			const toolResult = await client.query(
				`select message->>'toolName' as tool_name,
				        message->'details'->'attachment'->>'name' as attachment_name
				 from message where id = 107`,
			);
			expect(toolResult.rows[0]).toEqual({
				tool_name: "attach",
				attachment_name: "chart.png",
			});
			const question = await client.query(
				`select message->'content'->1->'arguments'->>'question' as question
				 from message where id = 108`,
			);
			expect(question.rows[0].question).toBe("Which tier should we charge?");

			const counts = await client.query(
				`select
				   (select count(*)::int from message m join conversation c on c.id = m.conversation_id where c.workspace_id = $1) as messages,
				   (select count(*)::int from message m join conversation c on c.id = m.conversation_id where c.workspace_id = $1 and m.author_kind is not null) as comments,
				   (select count(*)::int from attachment a join conversation c on c.id = a.conversation_id where c.workspace_id = $1) as attachments,
				   (select count(*)::int from library_file where workspace_id = $1) as files`,
				[WORKSPACE_ID],
			);
			expect(counts.rows[0]).toEqual({
				messages: 8,
				comments: 7,
				attachments: 2,
				files: 2,
			});
		});

		it("keeps Links, Participants, removed Members and Activity as later migrations assert them", async () => {
			const links = await client.query(
				`select id, subject_id, url, title, created_by_kind, created_by_id
				 from link where workspace_id = $1 order by id`,
				[WORKSPACE_ID],
			);
			expect(links.rows).toEqual([
				{
					id: "50000000-0000-4000-8000-000000000001",
					subject_id: "20000000-0000-4000-8000-000000000001",
					url: "https://example.com/specs/pricing",
					title: "Pricing specs",
					created_by_kind: "user",
					created_by_id: "owner",
				},
				{
					id: "50000000-0000-4000-8000-000000000002",
					subject_id: "20000000-0000-4000-8000-000000000002",
					url: "https://example.com/sheets/draft",
					title: "Draft sheet",
					created_by_kind: "user",
					created_by_id: "editor",
				},
				{
					id: "50000000-0000-4000-8000-000000000003",
					subject_id: "20000000-0000-4000-8000-000000000003",
					url: "https://example.com/reports/model",
					title: "Pricing model",
					created_by_kind: "agent",
					created_by_id: "analyst",
				},
				{
					id: "50000000-0000-4000-8000-000000000004",
					subject_id: "20000000-0000-4000-8000-000000000004",
					url: "https://example.com/regression/run",
					title: "Regression run",
					created_by_kind: "user",
					created_by_id: "editor",
				},
			]);

			const participants = await client.query(
				`select i.number, p.actor_kind, p.actor_id, p.added_by_kind, p.added_by_id
				 from issue_participant p join issue i on i.id = p.issue_id
				 where i.workspace_id = $1
				 order by i.number, p.actor_kind, p.actor_id`,
				[WORKSPACE_ID],
			);
			expect(participants.rows).toEqual([
				{
					number: 1,
					actor_kind: "user",
					actor_id: "editor",
					added_by_kind: "user",
					added_by_id: "owner",
				},
				{
					number: 1,
					actor_kind: "user",
					actor_id: "owner",
					added_by_kind: "user",
					added_by_id: "owner",
				},
				{
					number: 2,
					actor_kind: "user",
					actor_id: "editor",
					added_by_kind: "user",
					added_by_id: "editor",
				},
				{
					number: 2,
					actor_kind: "user",
					actor_id: "owner",
					added_by_kind: "user",
					added_by_id: "editor",
				},
				{
					number: 2,
					actor_kind: "user",
					actor_id: "viewer",
					added_by_kind: "user",
					added_by_id: "editor",
				},
				{
					number: 3,
					actor_kind: "agent",
					actor_id: "analyst",
					added_by_kind: "user",
					added_by_id: "owner",
				},
				{
					number: 3,
					actor_kind: "agent",
					actor_id: "retired-agent",
					added_by_kind: "user",
					added_by_id: "owner",
				},
				{
					number: 3,
					actor_kind: "user",
					actor_id: "editor",
					added_by_kind: "user",
					added_by_id: "owner",
				},
				{
					number: 3,
					actor_kind: "user",
					actor_id: "owner",
					added_by_kind: "user",
					added_by_id: "owner",
				},
				{
					number: 4,
					actor_kind: "user",
					actor_id: "editor",
					added_by_kind: "user",
					added_by_id: "editor",
				},
				{
					number: 4,
					actor_kind: "user",
					actor_id: "owner",
					added_by_kind: "user",
					added_by_id: "editor",
				},
			]);

			// removed Members keep their historical authorship and participation, not a membership row
			const gone = await client.query(
				`select actor_kind, actor_id from workspace_member
				 where workspace_id = $1 and actor_id in ('removed-user', 'retired-agent')
				 order by actor_id`,
				[WORKSPACE_ID],
			);
			expect(gone.rows).toEqual([]);

			const issueEvents = await client.query(
				`select i.number, e.kind, e.actor_kind, e.actor_id, e.payload
				 from workspace_event e join issue i on i.id::text = e.subject_id
				 where e.workspace_id = $1 and e.subject_kind = 'issue'
				 order by i.number, e.created_at, e.id`,
				[WORKSPACE_ID],
			);
			expect(issueEvents.rows).toEqual([
				{
					number: 1,
					kind: "issue_created",
					actor_kind: "user",
					actor_id: "owner",
					payload: { title: "Pricing draft", status: "todo" },
				},
				{
					number: 1,
					kind: "issue_participant_added",
					actor_kind: "user",
					actor_id: "owner",
					payload: { actorKind: "user", actorId: "owner" },
				},
				{
					number: 1,
					kind: "issue_participant_added",
					actor_kind: "user",
					actor_id: "owner",
					payload: { actorKind: "user", actorId: "editor" },
				},
				{
					number: 1,
					kind: "issue_participant_added",
					actor_kind: "user",
					actor_id: "editor",
					payload: { actorKind: "user", actorId: "viewer" },
				},
				{
					number: 1,
					kind: "issue_participant_removed",
					actor_kind: "user",
					actor_id: "editor",
					payload: { actorKind: "user", actorId: "viewer" },
				},
				{
					number: 2,
					kind: "issue_created",
					actor_kind: "user",
					actor_id: "editor",
					payload: { title: "Draft pricing table", status: "doing" },
				},
				{
					number: 2,
					kind: "issue_participant_added",
					actor_kind: "user",
					actor_id: "editor",
					payload: { actorKind: "user", actorId: "owner" },
				},
				{
					number: 2,
					kind: "issue_participant_added",
					actor_kind: "user",
					actor_id: "editor",
					payload: { actorKind: "user", actorId: "editor" },
				},
				{
					number: 2,
					kind: "issue_participant_added",
					actor_kind: "user",
					actor_id: "editor",
					payload: { actorKind: "user", actorId: "viewer" },
				},
				{
					number: 3,
					kind: "issue_created",
					actor_kind: "user",
					actor_id: "owner",
					payload: { title: "Confirm pricing tier", status: "todo" },
				},
				{
					number: 3,
					kind: "issue_participant_added",
					actor_kind: "user",
					actor_id: "owner",
					payload: { actorKind: "user", actorId: "owner" },
				},
				{
					number: 3,
					kind: "issue_participant_added",
					actor_kind: "user",
					actor_id: "owner",
					payload: { actorKind: "user", actorId: "editor" },
				},
				{
					number: 3,
					kind: "issue_participant_added",
					actor_kind: "user",
					actor_id: "owner",
					payload: { actorKind: "agent", actorId: "analyst" },
				},
				{
					number: 3,
					kind: "issue_participant_added",
					actor_kind: "user",
					actor_id: "owner",
					payload: { actorKind: "agent", actorId: "retired-agent" },
				},
				{
					number: 3,
					kind: "status_changed",
					actor_kind: "user",
					actor_id: "owner",
					payload: { from: "todo", to: "doing" },
				},
				{
					number: 3,
					kind: "run_started",
					actor_kind: "agent",
					actor_id: "retired-agent",
					payload: { agentId: "retired-agent" },
				},
				{
					number: 3,
					kind: "run_ended",
					actor_kind: "agent",
					actor_id: "retired-agent",
					payload: { agentId: "retired-agent", outcome: "completed" },
				},
				{
					number: 3,
					kind: "run_started",
					actor_kind: "agent",
					actor_id: "analyst",
					payload: { agentId: "analyst" },
				},
				{
					number: 3,
					kind: "run_ended",
					actor_kind: "agent",
					actor_id: "analyst",
					payload: { agentId: "analyst", outcome: "completed" },
				},
				{
					number: 3,
					kind: "status_changed",
					actor_kind: "user",
					actor_id: "owner",
					payload: { from: "doing", to: "done" },
				},
				{
					number: 4,
					kind: "issue_created",
					actor_kind: "user",
					actor_id: "editor",
					payload: { title: "Run pricing regression", status: "todo" },
				},
				{
					number: 4,
					kind: "issue_participant_added",
					actor_kind: "user",
					actor_id: "editor",
					payload: { actorKind: "user", actorId: "owner" },
				},
				{
					number: 4,
					kind: "issue_participant_added",
					actor_kind: "user",
					actor_id: "editor",
					payload: { actorKind: "user", actorId: "editor" },
				},
				{
					number: 4,
					kind: "status_changed",
					actor_kind: "user",
					actor_id: "editor",
					payload: { from: "todo", to: "doing" },
				},
				{
					number: 4,
					kind: "run_started",
					actor_kind: "agent",
					actor_id: "researcher",
					payload: { agentId: "researcher" },
				},
				{
					number: 4,
					kind: "run_ended",
					actor_kind: "agent",
					actor_id: "researcher",
					payload: { agentId: "researcher", outcome: "failed" },
				},
				{
					number: 4,
					kind: "status_changed",
					actor_kind: "user",
					actor_id: "editor",
					payload: { from: "doing", to: "canceled" },
				},
			]);

			const linkEvents = await client.query(
				`select kind, subject_id, actor_kind, actor_id, payload
				 from workspace_event
				 where workspace_id = $1 and subject_kind = 'link'
				 order by created_at, id`,
				[WORKSPACE_ID],
			);
			expect(linkEvents.rows).toEqual([
				{
					kind: "link_added",
					subject_id: "50000000-0000-4000-8000-000000000001",
					actor_kind: "user",
					actor_id: "editor",
					payload: {
						subjectKind: "issue",
						subjectId: "20000000-0000-4000-8000-000000000001",
					},
				},
				{
					kind: "link_removed",
					subject_id: "50000000-0000-4000-8000-000000000005",
					actor_kind: "user",
					actor_id: "editor",
					payload: {
						subjectKind: "issue",
						subjectId: "20000000-0000-4000-8000-000000000001",
					},
				},
				{
					kind: "link_added",
					subject_id: "50000000-0000-4000-8000-000000000002",
					actor_kind: "user",
					actor_id: "editor",
					payload: {
						subjectKind: "issue",
						subjectId: "20000000-0000-4000-8000-000000000002",
					},
				},
				{
					kind: "link_added",
					subject_id: "50000000-0000-4000-8000-000000000003",
					actor_kind: "agent",
					actor_id: "analyst",
					payload: {
						subjectKind: "issue",
						subjectId: "20000000-0000-4000-8000-000000000003",
					},
				},
				{
					kind: "link_added",
					subject_id: "50000000-0000-4000-8000-000000000004",
					actor_kind: "user",
					actor_id: "editor",
					payload: {
						subjectKind: "issue",
						subjectId: "20000000-0000-4000-8000-000000000004",
					},
				},
			]);

			const memberEvents = await client.query(
				`select kind, subject_id, actor_kind, actor_id, payload
				 from workspace_event
				 where workspace_id = $1 and subject_kind = 'member'
				 order by created_at, id`,
				[WORKSPACE_ID],
			);
			expect(memberEvents.rows).toEqual([
				{
					kind: "member_added",
					subject_id: "editor",
					actor_kind: "user",
					actor_id: "owner",
					payload: { actorKind: "user", role: "editor" },
				},
				{
					kind: "member_added",
					subject_id: "viewer",
					actor_kind: "user",
					actor_id: "owner",
					payload: { actorKind: "user", role: "viewer" },
				},
				{
					kind: "member_added",
					subject_id: "researcher",
					actor_kind: "user",
					actor_id: "owner",
					payload: {
						actorKind: "agent",
						role: "editor",
						sponsorUserId: "owner",
					},
				},
				{
					kind: "member_added",
					subject_id: "analyst",
					actor_kind: "user",
					actor_id: "owner",
					payload: {
						actorKind: "agent",
						role: "editor",
						sponsorUserId: "owner",
					},
				},
				{
					kind: "member_added",
					subject_id: "removed-user",
					actor_kind: "user",
					actor_id: "owner",
					payload: { actorKind: "user", role: "editor" },
				},
				{
					kind: "member_removed",
					subject_id: "removed-user",
					actor_kind: "user",
					actor_id: "owner",
					payload: { actorKind: "user" },
				},
				{
					kind: "member_added",
					subject_id: "retired-agent",
					actor_kind: "user",
					actor_id: "owner",
					payload: {
						actorKind: "agent",
						role: "editor",
						sponsorUserId: "owner",
					},
				},
				{
					kind: "member_removed",
					subject_id: "retired-agent",
					actor_kind: "user",
					actor_id: "owner",
					payload: { actorKind: "agent" },
				},
			]);

			const counts = await client.query(
				`select
				   (select count(*)::int from issue where workspace_id = $1) as issues,
				   (select count(*)::int from conversation where workspace_id = $1) as conversations,
				   (select count(*)::int from link where workspace_id = $1) as links,
				   (select count(*)::int from issue_participant p join issue i on i.id = p.issue_id where i.workspace_id = $1) as participants,
				   (select count(*)::int from workspace_member where workspace_id = $1) as members,
				   (select count(*)::int from workspace_event where workspace_id = $1) as events`,
				[WORKSPACE_ID],
			);
			expect(counts.rows[0]).toEqual({
				issues: 4,
				conversations: 3,
				links: 4,
				participants: 11,
				members: 5,
				events: 40,
			});
		});
	},
);
