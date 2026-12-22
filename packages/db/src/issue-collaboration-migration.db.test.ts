import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	ISSUE_FIXTURE,
	seedIssueCollaborationFixture,
} from "./issue-collaboration-fixture.ts";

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

// A 0076-era database with active work or unowned execution state, then 0077 in one transaction:
// every such case must fail loudly and roll back; once clear, 0077 upgrades in place.
describe.skipIf(!url)(
	"Issue collaboration 0077 separates shared comments and Agent execution (Postgres)",
	() => {
		const adminUrl = new URL(url as string);
		adminUrl.pathname = "/postgres";
		const database = `orqestra_issue_collab_0077_${process.pid}_${Date.now()}`;
		let client: Client;
		const w = ISSUE_FIXTURE;

		function sql0077() {
			const file = migrationFiles().find((name) => name.startsWith("0077_"));
			if (!file)
				throw new Error("a 0077_ Issue execution migration is missing");
			return readFileSync(join(drizzleDir, file), "utf8")
				.split("--> statement-breakpoint")
				.map((statement) => statement.trim())
				.filter(Boolean);
		}

		async function run0077() {
			await client.query("begin");
			try {
				for (const statement of sql0077()) await client.query(statement);
				await client.query("commit");
				return undefined;
			} catch (error) {
				await client.query("rollback");
				return error as Error;
			}
		}

		async function columnsOf(table: string) {
			const rows = await client.query<{ column_name: string }>(
				`select column_name from information_schema.columns
				 where table_schema = 'public' and table_name = $1
				   and column_name in ('purpose', 'revoked_at', 'source_conversation_id', 'source_message_id')
				 order by column_name`,
				[table],
			);
			return rows.rows.map((row) => row.column_name);
		}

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
			// execution state that 0077 must attribute to the restored execution root
			await client.query(
				`insert into timer (conversation_id, note, rings_at, message_id, model, thinking_level)
				 values ($1, 'check the tier', '2026-01-06T00:00:00Z', $2, 'faux/faux-1', 'off')`,
				[w.conversations.done, w.messages.pendingQuestion],
			);
			await client.query(
				`update conversation
				 set job_id = 'old-job', opened_job_id = 'old-opened', stopped_job_id = 'old-stopped'
				 where id = $1`,
				[w.conversations.canceled],
			);
		}, 60_000);

		afterAll(async () => {
			await client?.end();
			const admin = await connect(adminUrl.toString());
			await admin.query(`drop database if exists "${database}" with (force)`);
			await admin.end();
		});

		it("refuses active work and unowned pending state, rolling 0077 back each time", async () => {
			expect(sql0077().length).toBeGreaterThan(0);
			const expectRollback = async (
				patch: () => Promise<unknown>,
				undo: () => Promise<unknown>,
			) => {
				await patch();
				const error = await run0077();
				expect(error).toBeInstanceOf(Error);
				expect(error?.message).toMatch(/Cannot migrate Issue collaboration/);
				// DDL and data changes of the failed migration are gone
				expect(await columnsOf("conversation")).toEqual([]);
				expect(await columnsOf("message")).toEqual([]);
				await undo();
			};

			// a running Issue conversation
			await expectRollback(
				() =>
					client.query(
						`update conversation set status = 'running' where id = $1`,
						[w.conversations.doing],
					),
				() =>
					client.query(
						`update conversation set status = 'idle' where id = $1`,
						[w.conversations.doing],
					),
			);

			// pending inbox work
			let inboxId: number | undefined;
			await expectRollback(
				async () => {
					const inserted = await client.query<{ id: number }>(
						`insert into inbox (conversation_id, message, model, thinking_level, wake)
						 values ($1, '{"role":"user","content":"later","timestamp":0}'::jsonb,
						         'faux/faux-1', 'off', true) returning id`,
						[w.conversations.doing],
					);
					inboxId = inserted.rows[0].id;
				},
				() => client.query(`delete from inbox where id = $1`, [inboxId]),
			);

			// a queued or running Subagent under an Issue conversation
			let childId: string | undefined;
			await expectRollback(
				async () => {
					const inserted = await client.query<{ id: string }>(
						`insert into conversation (user_id, actor_id, workspace_id, parent_id, agent_id)
						 values ('owner', 'owner', $1, $2, null) returning id`,
						[w.workspaceId, w.conversations.doing],
					);
					childId = inserted.rows[0].id;
					await client.query(
						`insert into subagent (conversation_id, tool_call_id, number, brief, outcome)
						 values ($1, 'call-1', 1, 'look', 'running')`,
						[childId],
					);
				},
				() => client.query(`delete from conversation where id = $1`, [childId]),
			);

			// a running Background Call under an Issue conversation
			let callId: string | undefined;
			await expectRollback(
				async () => {
					const inserted = await client.query<{ id: string }>(
						`insert into background_call
						 (conversation_id, tool_call_id, mcp_server_id, tool_name, reference, status, job_id, message_id)
						 values ($1, 'call-2', 'server', 'wait', '{}'::jsonb, 'running', 'job-1', $2)
						 returning id`,
						[w.conversations.doing, w.messages.doingComment],
					);
					callId = inserted.rows[0].id;
				},
				() =>
					client.query(`delete from background_call where id = $1`, [callId]),
			);

			// a pending Question with no assigned Agent has nowhere safe to go
			await expectRollback(
				() =>
					client.query(
						`update conversation set awaiting_reply = true where id = $1`,
						[w.conversations.doing],
					),
				() =>
					client.query(
						`update conversation set awaiting_reply = false where id = $1`,
						[w.conversations.doing],
					),
			);
		});

		it("marks shared roots, restores execution roots and preserves history, attachments, questions, failures, stops and timers", async () => {
			expect(await run0077()).toBeUndefined();

			const shared = await client.query(
				`select id, purpose, agent_id, status, failure, awaiting_reply, job_id, stopped_job_id, opened_job_id
				 from conversation where id in ($1, $2, $3) order by id`,
				[w.conversations.doing, w.conversations.done, w.conversations.canceled],
			);
			expect(shared.rows).toEqual([
				{
					id: w.conversations.doing,
					purpose: "issue_comments",
					agent_id: null,
					status: "idle",
					failure: null,
					awaiting_reply: false,
					job_id: null,
					stopped_job_id: null,
					opened_job_id: null,
				},
				{
					id: w.conversations.done,
					purpose: "issue_comments",
					agent_id: null,
					status: "idle",
					failure: null,
					awaiting_reply: false,
					job_id: null,
					stopped_job_id: null,
					opened_job_id: null,
				},
				{
					id: w.conversations.canceled,
					purpose: "issue_comments",
					agent_id: null,
					status: "idle",
					failure: null,
					awaiting_reply: false,
					job_id: null,
					stopped_job_id: null,
					opened_job_id: null,
				},
			]);

			const executions = await client.query<{
				id: string;
				issue_id: string;
				workspace_id: string;
				agent_id: string;
				user_id: string;
				parent_id: string | null;
				root_id: string;
				purpose: string;
				revoked_at: Date | null;
				status: string;
				failure: string | null;
				awaiting_reply: boolean;
				job_id: string | null;
				stopped_job_id: string | null;
				opened_job_id: string | null;
			}>(
				`select id, issue_id, workspace_id, agent_id, user_id, parent_id, root_id,
				        purpose, revoked_at, status, failure, awaiting_reply,
				        job_id, stopped_job_id, opened_job_id
				 from conversation where purpose = 'issue_execution' order by issue_id`,
			);
			expect(executions.rows).toHaveLength(2);
			const doneExecution = executions.rows.find(
				(row) => row.issue_id === w.issues.done,
			);
			const canceledExecution = executions.rows.find(
				(row) => row.issue_id === w.issues.canceled,
			);
			expect(doneExecution).toMatchObject({
				workspace_id: w.workspaceId,
				agent_id: "analyst",
				user_id: "owner",
				parent_id: null,
				purpose: "issue_execution",
				revoked_at: null,
				status: "idle",
				failure: null,
				awaiting_reply: true,
				job_id: null,
				stopped_job_id: null,
				opened_job_id: null,
			});
			expect(doneExecution?.root_id).toBe(doneExecution?.id);
			expect(canceledExecution).toMatchObject({
				workspace_id: w.workspaceId,
				agent_id: "researcher",
				user_id: "owner",
				parent_id: null,
				purpose: "issue_execution",
				revoked_at: null,
				status: "failed",
				failure: "error",
				awaiting_reply: false,
				job_id: "old-job",
				stopped_job_id: "old-stopped",
				opened_job_id: "old-opened",
			});
			expect(canceledExecution?.root_id).toBe(canceledExecution?.id);

			// the old comment root keeps every message id, author, reply and attachment it had
			const oldMessages = await client.query(
				`select id, conversation_id, author_kind, author_id, reply_to_id
				 from message where conversation_id in ($1, $2, $3) order by id`,
				[w.conversations.doing, w.conversations.done, w.conversations.canceled],
			);
			expect(oldMessages.rows.map((row) => row.id)).toEqual([
				101, 102, 103, 104, 105, 106, 107, 108,
			]);
			expect(oldMessages.rows.find((row) => row.id === 102)).toMatchObject({
				author_kind: "user",
				author_id: "removed-user",
				reply_to_id: 101,
			});
			expect(oldMessages.rows.find((row) => row.id === 107)).toMatchObject({
				author_kind: null,
				author_id: null,
			});
			const oldAttachments = await client.query(
				`select id, conversation_id, file_id, name, message_id
				 from attachment where id in ($1, $2) order by id`,
				[w.attachments.draft, w.attachments.chart],
			);
			expect(oldAttachments.rows).toEqual([
				{
					id: w.attachments.draft,
					conversation_id: w.conversations.doing,
					file_id: w.files.draft,
					name: "pricing-draft.csv",
					message_id: null,
				},
			]);
			// the tool result's Attachment is not exposed through the shared comment root
			const leaked = await client.query(
				`select a.id from attachment a join conversation c on c.id = a.conversation_id
				 where a.file_id = $1 and c.purpose = 'issue_comments'`,
				[w.files.chart],
			);
			expect(leaked.rows).toEqual([]);

			// the restored execution root carries the Issue's execution transcript, attachment and timer
			const copied = await client.query(
				`select id, conversation_id, author_kind, author_id, reply_to_id,
				        message->>'role' as role, message
				 from message where conversation_id = $1 order by id`,
				[doneExecution?.id],
			);
			expect(copied.rows).toHaveLength(5);
			expect(copied.rows.map((row) => row.role)).toEqual([
				"user",
				"assistant",
				"user",
				"toolResult",
				"assistant",
			]);
			expect(copied.rows.map((row) => row.author_id)).toEqual([
				"owner",
				"retired-agent",
				"owner",
				null,
				"analyst",
			]);
			expect(copied.rows[4].message).toMatchObject({
				content: expect.arrayContaining([
					expect.objectContaining({
						type: "toolCall",
						name: "ask_user",
						arguments: expect.objectContaining({
							question: "Which tier should we charge?",
						}),
					}),
				]),
			});
			const copiedAttachment = await client.query(
				`select conversation_id, file_id, name, message_id
				 from attachment where conversation_id = $1`,
				[doneExecution?.id],
			);
			expect(copiedAttachment.rows).toEqual([
				{
					conversation_id: doneExecution?.id,
					file_id: w.files.chart,
					name: "chart.png",
					message_id: copied.rows[3].id,
				},
			]);
			const timer = await client.query(
				`select conversation_id, message_id, note from timer`,
			);
			expect(timer.rows).toEqual([
				{
					conversation_id: doneExecution?.id,
					message_id: copied.rows[4].id,
					note: "check the tier",
				},
			]);
			const source = await client.query(
				`select source_conversation_id, source_message_id from message where id = $1`,
				[w.messages.pendingQuestion],
			);
			expect(source.rows[0]).toEqual({
				source_conversation_id: doneExecution?.id,
				source_message_id: copied.rows[4].id,
			});
			const canceledMessages = await client.query(
				`select message->>'content' as content from message where conversation_id = $1`,
				[canceledExecution?.id],
			);
			expect(canceledMessages.rows).toEqual([
				{ content: "Run the pricing regression." },
			]);

			// one shared root per Issue and one active execution root per Issue and Agent;
			// a revoked root does not block a fresh one, and sub-conversations do not count
			await expect(
				client.query(
					`insert into conversation (user_id, workspace_id, issue_id, purpose)
					 values ('owner', $1, $2, 'issue_comments')`,
					[w.workspaceId, w.issues.doing],
				),
			).rejects.toThrow();
			await expect(
				client.query(
					`insert into conversation (user_id, workspace_id, issue_id, agent_id, purpose)
					 values ('owner', $1, $2, 'analyst', 'issue_execution')`,
					[w.workspaceId, w.issues.done],
				),
			).rejects.toThrow();
			const child = await client.query<{ id: string }>(
				`insert into conversation (user_id, workspace_id, issue_id, parent_id, purpose)
				 values ('owner', $1, $3, $2, 'conversation') returning id`,
				[w.workspaceId, doneExecution?.id, w.issues.done],
			);
			expect(child.rows[0].id).toBeTruthy();
			await client.query(
				`update conversation set revoked_at = now() where id = $1`,
				[doneExecution?.id],
			);
			const replacement = await client.query<{ id: string }>(
				`insert into conversation (user_id, workspace_id, issue_id, agent_id, purpose)
				 values ('owner', $1, $2, 'analyst', 'issue_execution') returning id`,
				[w.workspaceId, w.issues.done],
			);
			expect(replacement.rows[0].id).toBeTruthy();

			const counts = await client.query(
				`select
				   (select count(*)::int from conversation where workspace_id = $1) as conversations,
				   (select count(*)::int from message m join conversation c on c.id = m.conversation_id where c.workspace_id = $1) as messages,
				   (select count(*)::int from library_file where workspace_id = $1) as files`,
				[w.workspaceId],
			);
			expect(counts.rows[0]).toEqual({
				conversations: 7,
				messages: 14,
				files: 2,
			});
		});
	},
);

// A 0080-era database holding all four legacy Statuses, a legacy resolved Issue that still has an
// awaiting Question and another with running work: 0081 maps them to open/closed, keeps the
// original values in append-only history, never closes or drops unresolved work, and tightens the check.
describe.skipIf(!url)("Issue open/closed 0081 migration (Postgres)", () => {
	const adminUrl = new URL(url as string);
	adminUrl.pathname = "/postgres";
	const database = `orqestra_issue_open_closed_${process.pid}_${Date.now()}`;
	let client: Client;
	const w = ISSUE_FIXTURE;
	const doneIdle = "20000000-0000-4000-8000-000000000005";
	const canceledActive = "20000000-0000-4000-8000-000000000006";
	const canceledRoot = "30000000-0000-4000-8000-000000000006";

	beforeAll(async () => {
		const admin = await connect(adminUrl.toString());
		await admin.query(`create database "${database}"`);
		await admin.end();

		const target = new URL(url as string);
		target.pathname = `/${database}`;
		client = await connect(target.toString());

		const files = migrationFiles();
		const fixtureIndex = files.findIndex((name) => name.startsWith("0076_"));
		const targetIndex = files.findIndex((name) => name.startsWith("0080_"));
		if (fixtureIndex < 0 || targetIndex < 0)
			throw new Error("the 0076 or 0080 migration is missing");
		for (const file of files.slice(0, fixtureIndex + 1))
			await apply(client, file);
		await seedIssueCollaborationFixture(client);
		for (const file of files.slice(fixtureIndex + 1, targetIndex + 1))
			await apply(client, file);

		await client.query(
			`insert into issue
				 (id, workspace_id, number, title, body, status, created_by_kind, created_by_id)
				 values
				 ($1, $3, 5, 'Finished long ago', 'No work remains.', 'done', 'user', 'owner'),
				 ($2, $3, 6, 'Canceled with a live Run', 'Still running.', 'canceled', 'user', 'editor')`,
			[doneIdle, canceledActive, w.workspaceId],
		);
		await client.query(
			`insert into conversation
				 (id, user_id, actor_id, workspace_id, issue_id, agent_id, purpose, status)
				 values ($1, 'owner', 'editor', $2, $3, 'researcher', 'issue_execution', 'running')`,
			[canceledRoot, w.workspaceId, canceledActive],
		);
	}, 60_000);

	afterAll(async () => {
		await client?.end();
		const admin = await connect(adminUrl.toString());
		await admin.query(`drop database if exists "${database}" with (force)`);
		await admin.end();
	});

	it("maps all four legacy values, preserves each original value in history, and keeps unresolved work open", async () => {
		const migration = migrationFiles().find((name) => name.startsWith("0081_"));
		expect(migration, "an 0081_ open/closed migration").toBeDefined();
		if (!migration) return;

		const oldEvents = await client.query(
			`select id, subject_id, kind, actor_kind, actor_id, payload
				 from workspace_event
				 where workspace_id = $1 and subject_id = any($2::text[])
				 order by id`,
			[w.workspaceId, [w.issues.done, w.issues.canceled]],
		);

		await apply(client, migration);

		const issues = await client.query(
			`select id, number, title, status, created_by_kind, created_by_id
				 from issue where workspace_id = $1 order by number`,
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
			},
			{
				id: w.issues.doing,
				number: 2,
				title: "Draft pricing table",
				status: "open",
				created_by_kind: "user",
				created_by_id: "editor",
			},
			// done, but still waits for an answer: explicitly kept open, never silently closed
			{
				id: w.issues.done,
				number: 3,
				title: "Confirm pricing tier",
				status: "open",
				created_by_kind: "user",
				created_by_id: "owner",
			},
			{
				id: w.issues.canceled,
				number: 4,
				title: "Run pricing regression",
				status: "closed",
				created_by_kind: "user",
				created_by_id: "editor",
			},
			{
				id: doneIdle,
				number: 5,
				title: "Finished long ago",
				status: "closed",
				created_by_kind: "user",
				created_by_id: "owner",
			},
			// canceled, but its Run is still running: explicitly kept open
			{
				id: canceledActive,
				number: 6,
				title: "Canceled with a live Run",
				status: "open",
				created_by_kind: "user",
				created_by_id: "editor",
			},
		]);

		// the migration appended one history row per Issue, recording the exact original value even where
		// the Issue never had a status_changed Event
		const migrationEvents = await client.query(
			`select subject_id, actor_kind, actor_id, kind, payload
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
			[doneIdle]: { from: "done", to: "closed" },
			[canceledActive]: {
				from: "canceled",
				to: "open",
				reason: "legacy_active_work",
			},
		});
		expect(
			migrationEvents.rows.every(
				(row) => row.actor_kind === "system" && row.actor_id === "migration",
			),
		).toBe(true);

		// old Events are byte-for-byte untouched: same rows, payloads and authors
		const eventsAfter = await client.query(
			`select id, subject_id, kind, actor_kind, actor_id, payload
				 from workspace_event
				 where id = any($1::uuid[])
				 order by id`,
			[oldEvents.rows.map((row) => row.id)],
		);
		expect(eventsAfter.rows).toEqual(oldEvents.rows);

		// the unresolved work and the rest of the record are preserved
		const pending = await client.query(
			`select question, status from issue_question
				 where issue_id = $1 order by created_at`,
			[w.issues.done],
		);
		expect(pending.rows).toEqual([
			{ question: "Which tier should we charge?", status: "pending" },
		]);
		const waitingRoot = await client.query(
			`select awaiting_reply from conversation
				 where issue_id = $1 and purpose = 'issue_execution'`,
			[w.issues.done],
		);
		expect(waitingRoot.rows).toEqual([{ awaiting_reply: true }]);
		const liveRoot = await client.query(
			`select status from conversation where id = $1`,
			[canceledRoot],
		);
		expect(liveRoot.rows).toEqual([{ status: "running" }]);
		const preserved = await client.query(
			`select
				   (select count(*)::int from link where workspace_id = $1) as links,
				   (select count(*)::int from issue_participant p join issue i on i.id = p.issue_id where i.workspace_id = $1) as participants,
				   (select count(*)::int from message m join conversation c on c.id = m.conversation_id where c.workspace_id = $1) as messages`,
			[w.workspaceId],
		);
		expect(preserved.rows[0]).toEqual({
			links: 4,
			participants: 11,
			messages: 14,
		});

		// the check constraint and default now speak only open and closed
		await expect(
			client.query(
				`insert into issue (workspace_id, number, title, status, created_by_kind, created_by_id)
					 values ($1, 7, 'Legacy value', 'todo', 'user', 'owner')`,
				[w.workspaceId],
			),
		).rejects.toThrow();
		for (const legacy of ["todo", "doing", "done", "canceled"])
			await expect(
				client.query(`update issue set status = $1 where id = $2`, [
					legacy,
					doneIdle,
				]),
			).rejects.toThrow();
		const fresh = await client.query(
			`insert into issue (workspace_id, number, title, created_by_kind, created_by_id)
				 values ($1, 7, 'Fresh', 'user', 'owner') returning status`,
			[w.workspaceId],
		);
		expect(fresh.rows).toEqual([{ status: "open" }]);
	});
});
