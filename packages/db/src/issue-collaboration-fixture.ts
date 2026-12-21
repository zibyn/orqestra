import type { Client } from "pg";

/**
 * Deterministic 0076-era Issue collaboration fixture used by the migration tests.
 * Ticket 01 pins these primary keys, authors, attachment references and counts so later
 * migrations can assert what they preserve. The four fixed Statuses and the single assigned
 * Agent are legacy assumptions pinned here and replaced by tickets 02 and 06.
 */
export const ISSUE_FIXTURE = {
	workspaceId: "10000000-0000-4000-8000-000000000001",
	issues: {
		todo: "20000000-0000-4000-8000-000000000001",
		doing: "20000000-0000-4000-8000-000000000002",
		done: "20000000-0000-4000-8000-000000000003",
		canceled: "20000000-0000-4000-8000-000000000004",
	},
	conversations: {
		doing: "30000000-0000-4000-8000-000000000002",
		done: "30000000-0000-4000-8000-000000000003",
		canceled: "30000000-0000-4000-8000-000000000004",
	},
	links: {
		todo: "50000000-0000-4000-8000-000000000001",
		doing: "50000000-0000-4000-8000-000000000002",
		done: "50000000-0000-4000-8000-000000000003",
		canceled: "50000000-0000-4000-8000-000000000004",
		removed: "50000000-0000-4000-8000-000000000005",
	},
	files: {
		draft: "40000000-0000-4000-8000-000000000001",
		chart: "40000000-0000-4000-8000-000000000002",
	},
	messages: {
		doingComment: 101,
		doingReply: 102,
		canceledPrompt: 103,
		donePrompt: 104,
		retiredReply: 105,
		reassignedPrompt: 106,
		attachResult: 107,
		pendingQuestion: 108,
	},
	attachments: {
		draft: 201,
		chart: 202,
	},
} as const;

/** Seeds the 0076 fixture into a freshly migrated temporary database. */
export async function seedIssueCollaborationFixture(client: Client) {
	const at = (iso: string) => `'${iso}'::timestamptz`;
	const w = ISSUE_FIXTURE;

	await client.query(
		`insert into "user" (id, name, email, last_active_at) values
		 ('owner', 'Olivia Owner', 'owner@example.com', ${at("2026-01-01T00:00:00Z")}),
		 ('editor', 'Eddie Editor', 'editor@example.com', ${at("2026-01-01T00:00:00Z")}),
		 ('viewer', 'Vera Viewer', 'viewer@example.com', ${at("2026-01-01T00:00:00Z")}),
		 ('removed-user', 'Remy Removed', 'removed@example.com', ${at("2026-01-01T00:00:00Z")})`,
	);
	await client.query(
		`insert into workspace
		 (id, name, description, brief, issue_counter, state, created_at, updated_at)
		 values ($1, 'Pricing Lab', 'Shared pricing work', 'Price carefully.', 4, 'active',
		         ${at("2026-01-01T00:00:00Z")}, ${at("2026-01-01T00:00:00Z")})`,
		[w.workspaceId],
	);
	await client.query(
		`insert into workspace_member
		 (workspace_id, actor_kind, actor_id, role, sponsor_user_id, created_at) values
		 ($1, 'user', 'owner', 'owner', null, ${at("2026-01-01T00:00:00Z")}),
		 ($1, 'user', 'editor', 'editor', null, ${at("2026-01-01T00:01:00Z")}),
		 ($1, 'user', 'viewer', 'viewer', null, ${at("2026-01-01T00:02:00Z")}),
		 ($1, 'agent', 'researcher', 'editor', 'owner', ${at("2026-01-01T00:03:00Z")}),
		 ($1, 'agent', 'analyst', 'editor', 'owner', ${at("2026-01-01T00:04:00Z")})`,
		[w.workspaceId],
	);
	await client.query(
		`insert into issue
		 (id, workspace_id, number, title, body, status, created_by_kind, created_by_id, created_at, updated_at)
		 values
		 ($1, $3, 1, 'Pricing draft', 'Collect the pricing assumptions before assigning anyone.', 'todo', 'user', 'owner', ${at("2026-01-02T00:00:00Z")}, ${at("2026-01-02T00:00:00Z")}),
		 ($2, $3, 2, 'Draft pricing table', 'Editor keeps the draft table in the comments.', 'doing', 'user', 'editor', ${at("2026-01-03T00:00:00Z")}, ${at("2026-01-03T00:10:00Z")}),
		 ($4, $3, 3, 'Confirm pricing tier', 'Researcher started, analyst took over and asked the owner.', 'done', 'user', 'owner', ${at("2026-01-04T00:00:00Z")}, ${at("2026-01-04T00:40:00Z")}),
		 ($5, $3, 4, 'Run pricing regression', 'The regression Run failed before replying.', 'canceled', 'user', 'editor', ${at("2026-01-05T00:00:00Z")}, ${at("2026-01-05T00:20:00Z")})`,
		[
			w.issues.todo,
			w.issues.doing,
			w.workspaceId,
			w.issues.done,
			w.issues.canceled,
		],
	);
	await client.query(
		`insert into conversation
		 (id, user_id, actor_id, workspace_id, issue_id, agent_id, status, failure,
		  awaiting_reply, created_at, updated_at)
		 values
		 ($1, 'owner', 'editor', $4, $5, null, 'idle', null, false,
		  ${at("2026-01-03T00:01:00Z")}, ${at("2026-01-03T00:01:00Z")}),
		 ($2, 'owner', 'owner', $4, $6, 'analyst', 'idle', null, true,
		  ${at("2026-01-04T00:01:00Z")}, ${at("2026-01-04T00:40:00Z")}),
		 ($3, 'owner', 'editor', $4, $7, 'researcher', 'failed', 'error', false,
		  ${at("2026-01-05T00:01:00Z")}, ${at("2026-01-05T00:20:00Z")})`,
		[
			w.conversations.doing,
			w.conversations.done,
			w.conversations.canceled,
			w.workspaceId,
			w.issues.doing,
			w.issues.done,
			w.issues.canceled,
		],
	);

	const json = (value: unknown) => JSON.stringify(value);
	const messageRow = (
		id: number,
		conversationId: string,
		authorKind: "user" | "agent" | null,
		authorId: string | null,
		message: unknown,
		createdAt: string,
		replyToId: number | null = null,
	) =>
		client.query(
			`insert into message
			 (id, conversation_id, author_kind, author_id, message, model, thinking_level, reply_to_id, created_at)
			 values ($1, $2, $3, $4, $5::jsonb, 'faux/faux-1', 'off', $6, ${at(createdAt)})`,
			[id, conversationId, authorKind, authorId, json(message), replyToId],
		);

	await messageRow(
		w.messages.doingComment,
		w.conversations.doing,
		"user",
		"editor",
		{
			role: "user",
			content: [
				{ type: "text", text: "Attached is the pricing draft." },
				{ type: "text", text: "\n\nAttached files:\n- pricing-draft.csv" },
			],
			attachments: [
				{
					name: "pricing-draft.csv",
					path: `/workspace/uploads/${w.conversations.doing}/pricing-draft.csv`,
					fileId: w.files.draft,
				},
			],
			timestamp: Date.parse("2026-01-03T00:02:00Z"),
		},
		"2026-01-03T00:02:00Z",
	);
	await messageRow(
		w.messages.doingReply,
		w.conversations.doing,
		"user",
		"removed-user",
		{
			role: "user",
			content: "I removed the old row.",
			timestamp: Date.parse("2026-01-03T00:03:00Z"),
		},
		"2026-01-03T00:03:00Z",
		w.messages.doingComment,
	);
	await messageRow(
		w.messages.canceledPrompt,
		w.conversations.canceled,
		"user",
		"editor",
		{
			role: "user",
			content: "Run the pricing regression.",
			timestamp: Date.parse("2026-01-05T00:02:00Z"),
		},
		"2026-01-05T00:02:00Z",
	);
	await messageRow(
		w.messages.donePrompt,
		w.conversations.done,
		"user",
		"owner",
		{
			role: "user",
			content: "@retired-agent start the analysis.",
			timestamp: Date.parse("2026-01-04T00:02:00Z"),
		},
		"2026-01-04T00:02:00Z",
	);
	await messageRow(
		w.messages.retiredReply,
		w.conversations.done,
		"agent",
		"retired-agent",
		{
			role: "assistant",
			content: [{ type: "text", text: "Initial review complete." }],
			stopReason: "stop",
			timestamp: Date.parse("2026-01-04T00:05:00Z"),
		},
		"2026-01-04T00:05:00Z",
	);
	await messageRow(
		w.messages.reassignedPrompt,
		w.conversations.done,
		"user",
		"owner",
		{
			role: "user",
			content: "@analyst take over and confirm the tier.",
			timestamp: Date.parse("2026-01-04T00:10:00Z"),
		},
		"2026-01-04T00:10:00Z",
	);
	await messageRow(
		w.messages.attachResult,
		w.conversations.done,
		null,
		null,
		{
			role: "toolResult",
			toolCallId: "call-attach",
			toolName: "attach",
			content: [{ type: "text", text: "Attached chart.png" }],
			details: {
				attachment: {
					name: "chart.png",
					path: `/workspace/uploads/${w.conversations.done}/chart.png`,
					size: 4,
				},
			},
			isError: false,
			timestamp: Date.parse("2026-01-04T00:20:00Z"),
		},
		"2026-01-04T00:20:00Z",
	);
	await messageRow(
		w.messages.pendingQuestion,
		w.conversations.done,
		"agent",
		"analyst",
		{
			role: "assistant",
			content: [
				{ type: "text", text: "I need one decision." },
				{
					type: "toolCall",
					id: "call-ask",
					name: "ask_user",
					arguments: {
						question: "Which tier should we charge?",
						suggestions: ["Starter", "Team"],
					},
				},
			],
			stopReason: "toolUse",
			timestamp: Date.parse("2026-01-04T00:30:00Z"),
		},
		"2026-01-04T00:30:00Z",
	);
	await client.query(
		`insert into message_mention (message_id, actor_kind, actor_id) values
		 ($1, 'user', 'viewer'),
		 ($2, 'agent', 'retired-agent'),
		 ($3, 'agent', 'analyst')`,
		[
			w.messages.doingComment,
			w.messages.donePrompt,
			w.messages.reassignedPrompt,
		],
	);

	await client.query(
		`insert into library_file
		 (id, user_id, workspace_id, name, size, key, origin, scope, source_conversation_id, created_at)
		 values
		 ($1, 'editor', $3, 'pricing-draft.csv', 128, $4, 'upload', 'library', $5, ${at("2026-01-03T00:01:30Z")}),
		 ($2, 'owner', $3, 'chart.png', 4, $6, 'agent', 'library', $7, ${at("2026-01-04T00:19:00Z")})`,
		[
			w.files.draft,
			w.files.chart,
			w.workspaceId,
			`files/${w.files.draft}`,
			w.conversations.doing,
			`files/${w.files.chart}`,
			w.conversations.done,
		],
	);
	await client.query(
		`insert into attachment (id, conversation_id, file_id, name, message_id, created_at) values
		 ($1, $2, $3, 'pricing-draft.csv', null, ${at("2026-01-03T00:01:30Z")}),
		 ($4, $5, $6, 'chart.png', $7, ${at("2026-01-04T00:19:00Z")})`,
		[
			w.attachments.draft,
			w.conversations.doing,
			w.files.draft,
			w.attachments.chart,
			w.conversations.done,
			w.files.chart,
			w.messages.attachResult,
		],
	);

	await client.query(
		`insert into link
		 (id, workspace_id, subject_kind, subject_id, url, title, created_by_kind, created_by_id, created_at)
		 values
		 ($1, $5, 'issue', $6, 'https://example.com/specs/pricing', 'Pricing specs', 'user', 'owner', ${at("2026-01-02T00:05:00Z")}),
		 ($2, $5, 'issue', $7, 'https://example.com/sheets/draft', 'Draft sheet', 'user', 'editor', ${at("2026-01-03T00:04:00Z")}),
		 ($3, $5, 'issue', $8, 'https://example.com/reports/model', 'Pricing model', 'agent', 'analyst', ${at("2026-01-04T00:32:00Z")}),
		 ($4, $5, 'issue', $9, 'https://example.com/regression/run', 'Regression run', 'user', 'editor', ${at("2026-01-05T00:21:00Z")})`,
		[
			w.links.todo,
			w.links.doing,
			w.links.done,
			w.links.canceled,
			w.workspaceId,
			w.issues.todo,
			w.issues.doing,
			w.issues.done,
			w.issues.canceled,
		],
	);

	const participant = (
		issueId: string,
		actorKind: "user" | "agent",
		actorId: string,
		addedByKind: "user" | "agent",
		addedById: string,
		createdAt: string,
	) =>
		client.query(
			`insert into issue_participant
			 (issue_id, actor_kind, actor_id, added_by_kind, added_by_id, created_at)
			 values ($1, $2, $3, $4, $5, ${at(createdAt)})`,
			[issueId, actorKind, actorId, addedByKind, addedById],
		);
	await participant(
		w.issues.todo,
		"user",
		"owner",
		"user",
		"owner",
		"2026-01-02T00:01:00Z",
	);
	await participant(
		w.issues.todo,
		"user",
		"editor",
		"user",
		"owner",
		"2026-01-02T00:02:00Z",
	);
	await participant(
		w.issues.doing,
		"user",
		"owner",
		"user",
		"editor",
		"2026-01-03T00:01:00Z",
	);
	await participant(
		w.issues.doing,
		"user",
		"editor",
		"user",
		"editor",
		"2026-01-03T00:02:00Z",
	);
	await participant(
		w.issues.doing,
		"user",
		"viewer",
		"user",
		"editor",
		"2026-01-03T00:03:00Z",
	);
	await participant(
		w.issues.done,
		"user",
		"owner",
		"user",
		"owner",
		"2026-01-04T00:01:00Z",
	);
	await participant(
		w.issues.done,
		"user",
		"editor",
		"user",
		"owner",
		"2026-01-04T00:02:00Z",
	);
	await participant(
		w.issues.done,
		"agent",
		"analyst",
		"user",
		"owner",
		"2026-01-04T00:03:00Z",
	);
	await participant(
		w.issues.done,
		"agent",
		"retired-agent",
		"user",
		"owner",
		"2026-01-04T00:04:00Z",
	);
	await participant(
		w.issues.canceled,
		"user",
		"owner",
		"user",
		"editor",
		"2026-01-05T00:01:00Z",
	);
	await participant(
		w.issues.canceled,
		"user",
		"editor",
		"user",
		"editor",
		"2026-01-05T00:02:00Z",
	);

	const event = (
		kind: string,
		subjectKind: "issue" | "link" | "member",
		subjectId: string,
		actorKind: "user" | "agent" | "system",
		actorId: string,
		payload: Record<string, unknown>,
		createdAt: string,
	) =>
		client.query(
			`insert into workspace_event
			 (workspace_id, actor_kind, actor_id, kind, subject_kind, subject_id, payload, created_at)
			 values ($1, $2, $3, $4, $5, $6, $7::jsonb, ${at(createdAt)})`,
			[
				w.workspaceId,
				actorKind,
				actorId,
				kind,
				subjectKind,
				subjectId,
				json(payload),
			],
		);

	// Member changes: removed Members keep no membership row but their Activity stays
	await event(
		"member_added",
		"member",
		"editor",
		"user",
		"owner",
		{ actorKind: "user", role: "editor" },
		"2026-01-01T00:01:00Z",
	);
	await event(
		"member_added",
		"member",
		"viewer",
		"user",
		"owner",
		{ actorKind: "user", role: "viewer" },
		"2026-01-01T00:02:00Z",
	);
	await event(
		"member_added",
		"member",
		"researcher",
		"user",
		"owner",
		{ actorKind: "agent", role: "editor", sponsorUserId: "owner" },
		"2026-01-01T00:03:00Z",
	);
	await event(
		"member_added",
		"member",
		"analyst",
		"user",
		"owner",
		{ actorKind: "agent", role: "editor", sponsorUserId: "owner" },
		"2026-01-01T00:04:00Z",
	);
	await event(
		"member_added",
		"member",
		"removed-user",
		"user",
		"owner",
		{ actorKind: "user", role: "editor" },
		"2026-01-01T00:05:00Z",
	);
	await event(
		"member_removed",
		"member",
		"removed-user",
		"user",
		"owner",
		{ actorKind: "user" },
		"2026-01-01T00:06:00Z",
	);
	await event(
		"member_added",
		"member",
		"retired-agent",
		"user",
		"owner",
		{ actorKind: "agent", role: "editor", sponsorUserId: "owner" },
		"2026-01-01T00:07:00Z",
	);
	await event(
		"member_removed",
		"member",
		"retired-agent",
		"user",
		"owner",
		{ actorKind: "agent" },
		"2026-01-01T00:08:00Z",
	);

	// Issue 1: todo, participants changed, link added then removed
	await event(
		"issue_created",
		"issue",
		w.issues.todo,
		"user",
		"owner",
		{ title: "Pricing draft", status: "todo" },
		"2026-01-02T00:00:00Z",
	);
	await event(
		"issue_participant_added",
		"issue",
		w.issues.todo,
		"user",
		"owner",
		{ actorKind: "user", actorId: "owner" },
		"2026-01-02T00:01:00Z",
	);
	await event(
		"issue_participant_added",
		"issue",
		w.issues.todo,
		"user",
		"owner",
		{ actorKind: "user", actorId: "editor" },
		"2026-01-02T00:02:00Z",
	);
	await event(
		"issue_participant_added",
		"issue",
		w.issues.todo,
		"user",
		"editor",
		{ actorKind: "user", actorId: "viewer" },
		"2026-01-02T00:03:00Z",
	);
	await event(
		"issue_participant_removed",
		"issue",
		w.issues.todo,
		"user",
		"editor",
		{ actorKind: "user", actorId: "viewer" },
		"2026-01-02T00:04:00Z",
	);
	await event(
		"link_added",
		"link",
		w.links.todo,
		"user",
		"editor",
		{ subjectKind: "issue", subjectId: w.issues.todo },
		"2026-01-02T00:05:00Z",
	);
	await event(
		"link_removed",
		"link",
		w.links.removed,
		"user",
		"editor",
		{ subjectKind: "issue", subjectId: w.issues.todo },
		"2026-01-02T00:06:00Z",
	);

	// Issue 2: doing with ordinary comments
	await event(
		"issue_created",
		"issue",
		w.issues.doing,
		"user",
		"editor",
		{ title: "Draft pricing table", status: "doing" },
		"2026-01-03T00:00:00Z",
	);
	await event(
		"issue_participant_added",
		"issue",
		w.issues.doing,
		"user",
		"editor",
		{ actorKind: "user", actorId: "owner" },
		"2026-01-03T00:01:00Z",
	);
	await event(
		"issue_participant_added",
		"issue",
		w.issues.doing,
		"user",
		"editor",
		{ actorKind: "user", actorId: "editor" },
		"2026-01-03T00:02:00Z",
	);
	await event(
		"issue_participant_added",
		"issue",
		w.issues.doing,
		"user",
		"editor",
		{ actorKind: "user", actorId: "viewer" },
		"2026-01-03T00:03:00Z",
	);
	await event(
		"link_added",
		"link",
		w.links.doing,
		"user",
		"editor",
		{ subjectKind: "issue", subjectId: w.issues.doing },
		"2026-01-03T00:04:00Z",
	);

	// Issue 3: done with reassignment history and a pending Question
	await event(
		"issue_created",
		"issue",
		w.issues.done,
		"user",
		"owner",
		{ title: "Confirm pricing tier", status: "todo" },
		"2026-01-04T00:00:00Z",
	);
	await event(
		"issue_participant_added",
		"issue",
		w.issues.done,
		"user",
		"owner",
		{ actorKind: "user", actorId: "owner" },
		"2026-01-04T00:01:00Z",
	);
	await event(
		"issue_participant_added",
		"issue",
		w.issues.done,
		"user",
		"owner",
		{ actorKind: "user", actorId: "editor" },
		"2026-01-04T00:02:00Z",
	);
	await event(
		"issue_participant_added",
		"issue",
		w.issues.done,
		"user",
		"owner",
		{ actorKind: "agent", actorId: "analyst" },
		"2026-01-04T00:03:00Z",
	);
	await event(
		"issue_participant_added",
		"issue",
		w.issues.done,
		"user",
		"owner",
		{ actorKind: "agent", actorId: "retired-agent" },
		"2026-01-04T00:04:00Z",
	);
	await event(
		"status_changed",
		"issue",
		w.issues.done,
		"user",
		"owner",
		{ from: "todo", to: "doing" },
		"2026-01-04T00:05:00Z",
	);
	await event(
		"run_started",
		"issue",
		w.issues.done,
		"agent",
		"retired-agent",
		{ agentId: "retired-agent" },
		"2026-01-04T00:06:00Z",
	);
	await event(
		"run_ended",
		"issue",
		w.issues.done,
		"agent",
		"retired-agent",
		{ agentId: "retired-agent", outcome: "completed" },
		"2026-01-04T00:07:00Z",
	);
	await event(
		"run_started",
		"issue",
		w.issues.done,
		"agent",
		"analyst",
		{ agentId: "analyst" },
		"2026-01-04T00:12:00Z",
	);
	await event(
		"run_ended",
		"issue",
		w.issues.done,
		"agent",
		"analyst",
		{ agentId: "analyst", outcome: "completed" },
		"2026-01-04T00:31:00Z",
	);
	await event(
		"link_added",
		"link",
		w.links.done,
		"agent",
		"analyst",
		{ subjectKind: "issue", subjectId: w.issues.done },
		"2026-01-04T00:32:00Z",
	);
	await event(
		"status_changed",
		"issue",
		w.issues.done,
		"user",
		"owner",
		{ from: "doing", to: "done" },
		"2026-01-04T00:40:00Z",
	);

	// Issue 4: canceled after a failed Run
	await event(
		"issue_created",
		"issue",
		w.issues.canceled,
		"user",
		"editor",
		{ title: "Run pricing regression", status: "todo" },
		"2026-01-05T00:00:00Z",
	);
	await event(
		"issue_participant_added",
		"issue",
		w.issues.canceled,
		"user",
		"editor",
		{ actorKind: "user", actorId: "owner" },
		"2026-01-05T00:01:00Z",
	);
	await event(
		"issue_participant_added",
		"issue",
		w.issues.canceled,
		"user",
		"editor",
		{ actorKind: "user", actorId: "editor" },
		"2026-01-05T00:02:00Z",
	);
	await event(
		"status_changed",
		"issue",
		w.issues.canceled,
		"user",
		"editor",
		{ from: "todo", to: "doing" },
		"2026-01-05T00:03:00Z",
	);
	await event(
		"run_started",
		"issue",
		w.issues.canceled,
		"agent",
		"researcher",
		{ agentId: "researcher" },
		"2026-01-05T00:03:30Z",
	);
	await event(
		"run_ended",
		"issue",
		w.issues.canceled,
		"agent",
		"researcher",
		{ agentId: "researcher", outcome: "failed" },
		"2026-01-05T00:04:00Z",
	);
	await event(
		"status_changed",
		"issue",
		w.issues.canceled,
		"user",
		"editor",
		{ from: "doing", to: "canceled" },
		"2026-01-05T00:20:00Z",
	);
	await event(
		"link_added",
		"link",
		w.links.canceled,
		"user",
		"editor",
		{ subjectKind: "issue", subjectId: w.issues.canceled },
		"2026-01-05T00:21:00Z",
	);
}
