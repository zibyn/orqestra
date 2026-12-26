// Read-only acceptance check for the issue-native-work legacy sample database after upgrading
// to the current schema (and after restoring a backup of it). Never writes to the database.
// Usage: bun scripts/acceptance/issue-native-work/verify-legacy.ts <database-url>

const url = process.argv[2] ?? process.env.LEGACY_DATABASE_URL;
if (!url) {
	console.error("usage: verify-legacy.ts <database-url>");
	process.exit(2);
}
process.env.DATABASE_URL = url;

const { getIssue, listIssues, listAttention } = await import(
	"../../../packages/workspaces/src/index.ts"
);
const { createConversations, DEFAULT_LIMITS } = await import(
	"../../../packages/conversations/src/index.ts"
);
const { noMcpServerDeletes } = await import(
	"../../../packages/conversations/src/testing.ts"
);
const { memoryStore } = await import("../../../packages/db/src/store.ts");
const { db } = await import("../../../packages/db/src/index.ts");

const WORKSPACE = "10000000-0000-4000-8000-000000000024";
const ISSUE = {
	draft: "20000000-0000-4000-8000-000000000022",
	empty: "20000000-0000-4000-8000-000000000023",
	seats: "20000000-0000-4000-8000-000000000024",
	failed: "20000000-0000-4000-8000-000000000025",
	question: "20000000-0000-4000-8000-000000000026",
	closed: "20000000-0000-4000-8000-000000000027",
};
const DELIVERABLE = "60000000-0000-4000-8000-000000000001";
const QUESTION = "90000000-0000-4000-8000-000000000026";

function check(condition: unknown, message: string): asserts condition {
	if (!condition) throw new Error(`FAILED: ${message}`);
}

const agent = (id: string, name: string) => ({
	id,
	name,
	description: "",
	instructions: "",
	default: false,
	pickable: true,
	tools: [],
	skills: [],
});
const agents = [agent("analyst", "小析"), agent("researcher", "小研")];
const config = {
	agents,
	models: [],
	defaultAgent: agents[0],
	skills: {},
	tools: {},
	mcpServers: {},
	allMcpServers: {},
	limits: { ...DEFAULT_LIMITS },
};
const { store } = memoryStore();
await store.put(
	"files/legacy-rules",
	new Response("规则：试用账号不计入席位。\n").body as ReadableStream<Uint8Array>,
);
const conversations = createConversations({
	capabilities: {
		...noMcpServerDeletes,
		current: async () => config as never,
		skillFiles: async () => [],
	},
	store,
});

// 1. Issue list and detail keep all old issues and their fields.
const page = await listIssues("user", "viewer", WORKSPACE, { limit: 20 });
check(page.issues.length === 6, `expected 6 issues, got ${page.issues.length}`);
check(
	page.issues.some((row) => row.number === 24 && row.status === "open"),
	"#24 open",
);
check(
	page.issues.some((row) => row.number === 27 && row.status === "closed"),
	"#27 closed",
);

const seats = await getIssue("user", "owner", WORKSPACE, ISSUE.seats);
check(seats.issue.number === 24, "issue number");
check(seats.issue.bodyVersion === 3, "bodyVersion");
check(seats.issue.body.includes("页面 120 席"), "legacy body");
check(
	seats.links.some(
		(link) =>
			link.url === "https://example.test/legacy/sheet?view=old" &&
			link.title === "旧表格链接",
	),
	"old URL link",
);
check(
	seats.participants.some(
		(p) => p.actorKind === "agent" && p.actorId === "analyst",
	),
	"legacy participant analyst",
);
check(seats.executions.length === 2, "two executions on #24");
check(
	seats.executions.some(
		(e) =>
			e.agentId === "analyst" &&
			e.conversationId === "30000000-0000-4000-8000-000000000224",
	),
	"analyst execution preserved",
);
check(
	seats.executions.some(
		(e) =>
			e.agentId === "researcher" &&
			e.conversationId === "30000000-0000-4000-8000-000000000324",
	),
	"researcher execution preserved",
);
check(seats.deliverables.length === 1, "reviewed deliverable preserved");
const delivered = seats.deliverables[0];
check(delivered.id === DELIVERABLE, "deliverable id");
check(delivered.publicMessageId === 140, "deliverable public comment id");
check(delivered.sourceMessageId === 302, "deliverable source execution message");
check(delivered.reviewedAt !== null, "deliverable reviewedAt preserved");
check(delivered.reviewedById === "owner", "deliverable reviewer preserved");
check(delivered.basisBodyVersion === null, "unknown legacy basis version");
check(delivered.reviewedBodyVersion === null, "unknown legacy review version");
check(
	delivered.links.some(
		(l) =>
			l.url === "https://example.test/exports/sample.csv" &&
			l.title === "示例导出",
	),
	"deliverable link",
);

// 2. Failed execution, pending Question and legacy status event remain readable.
const failed = await getIssue("user", "owner", WORKSPACE, ISSUE.failed);
check(failed.executions.length === 1, "failed execution row");
check(failed.executions[0].status === "failed", "failed status");
check(failed.executions[0].failure === "error", "failure reason");
check(failed.issue.status === "open", "failed run issue open");

const asked = await getIssue("user", "owner", WORKSPACE, ISSUE.question);
check(asked.questions.length === 1, "legacy question row");
check(asked.questions[0].id === QUESTION, "question id");
check(asked.questions[0].status === "pending", "question pending");
check(asked.questions[0].publicMessageId === 161, "question public id");
check(asked.questions[0].sourceMessageId === 360, "question source id");
check(
	asked.executions[0]?.awaitingReply === true &&
		asked.executions[0]?.question?.question === "历史问题：是否重算历史账单？",
	"pending question still shown on its execution",
);

const closed = await getIssue("user", "owner", WORKSPACE, ISSUE.closed);
check(closed.issue.status === "closed", "closed issue preserved");
check(
	closed.activity.some(
		(event) =>
			event.kind === "status_changed" &&
			(event.payload as { from?: string; to?: string }).from === "doing" &&
			(event.payload as { from?: string; to?: string }).to === "done",
	),
	"legacy status_changed Activity payload preserved",
);

// 3. Public comments, replies, attachment, deliverable and paging are readable and internals stay out.
const firstPage = await conversations.listIssueComments(
	"user",
	"viewer",
	WORKSPACE,
	ISSUE.seats,
	{ limit: 10 },
);
check(firstPage.comments.length === 10, "first bounded page has 10 comments");
check(Boolean(firstPage.next), "next cursor offered");
check(firstPage.deliverables.length === 1, "deliverable listed on comment page");
check(
	firstPage.deliverables[0].text.includes("示例导出：120 行，保留原表头。尚未合并。"),
	"deliverable text read on default comment page",
);

const all: typeof firstPage.comments = [];
let cursor: string | undefined;
let pages = 0;
do {
	const page = await conversations.listIssueComments(
		"user",
		"viewer",
		WORKSPACE,
		ISSUE.seats,
		{ limit: 10, ...(cursor ? { cursor } : {}) },
	);
	all.push(...page.comments);
	cursor = page.next;
	pages++;
	check(pages < 20, "comment paging terminates");
} while (cursor);
check(all.length === 34, `expected 34 public comments, got ${all.length}`);
const ids = new Set(all.map((c) => c.id));
for (const id of [100, 101, 102, 103, 104, 105, 106, 107, 140, 109, 133])
	check(ids.has(id), `public comment ${id} reachable`);
for (const id of [301, 302, 303, 350, 360])
	check(!ids.has(id), `execution message ${id} not in public comments`);
check(
	!all.some((c) => c.text.includes("LEGACY-EXEC-MARKER-DO-NOT-REPLAY")),
	"execution marker absent from public comments",
);

const exact = await conversations.listIssueComments(
	"user",
	"viewer",
	WORKSPACE,
	ISSUE.seats,
	{ commentId: 104 },
);
check(exact.comments.length === 1, "exact comment read");
check(exact.comments[0].replyToId === 102, "reply relation preserved");
check(
	exact.comments[0].mentions.some(
		(m) => m.actorKind === "agent" && m.actorId === "analyst",
	),
	"mention preserved",
);
const ruleComment = await conversations.listIssueComments(
	"user",
	"viewer",
	WORKSPACE,
	ISSUE.seats,
	{ commentId: 105 },
);
check(
	ruleComment.comments[0].attachments.some(
		(a) => a.name === "legacy-rules.md",
	),
	"attachment listed on public comment",
);
const attachment = await conversations.readIssueAttachment(
	"user",
	"viewer",
	WORKSPACE,
	ISSUE.seats,
	"legacy-rules.md",
);
check(
	attachment?.name === "legacy-rules.md" &&
		attachment.text?.includes("试用账号不计入席位"),
	"public attachment readable by id/name",
);

const deliverable = await conversations.readIssueDeliverable(
	"user",
	"viewer",
	WORKSPACE,
	ISSUE.seats,
	DELIVERABLE,
);
check(
	deliverable.id === DELIVERABLE &&
		deliverable.text === "示例导出：120 行，保留原表头。尚未合并。" &&
		deliverable.reviewedAt !== null &&
		deliverable.links.length === 1,
	"deliverable readable by id with review state and link",
);

// 4. Owner's legacy Attention remains visible; nothing was started by reading.
const attention = await listAttention("owner", { workspaceId: WORKSPACE });
check(attention.items.length === 2, `expected 2 attention rows, got ${attention.items.length}`);
check(
	attention.items.some((a) => a.reason === "question") &&
		attention.items.some((a) => a.reason === "run_failed"),
	"legacy attention reasons",
);

// 5. Old invitations, handoffs and in-flight Inbox rows are preserved as historical records.
const invitations = await db.$client.query(
	`select id, submission_id, actor_kind, actor_id, agent_id, conversation_id, result
	 from issue_invitation where issue_id = $1`,
	[ISSUE.seats],
);
check(invitations.rows.length === 1, "legacy invitation row preserved");
const invitation = invitations.rows[0];
check(
	invitation.id === "80000000-0000-4000-8000-000000000024" &&
		invitation.submission_id === "legacy-invite-24" &&
		invitation.actor_kind === "user" &&
		invitation.actor_id === "owner" &&
		invitation.agent_id === "analyst" &&
		invitation.conversation_id ===
			"30000000-0000-4000-8000-000000000224" &&
		invitation.result?.started === true,
	`legacy invitation changed: ${JSON.stringify(invitation)}`,
);

const handoffs = await db.$client.query(
	`select id, issue_id, submission_id, instruction_message_id, result, agent_deliveries
	 from issue_handoff order by created_at`,
);
check(handoffs.rows.length === 3, "legacy handoffs preserved");
const handoff24 = handoffs.rows.find(
	(row) => row.id === "70000000-0000-4000-8000-000000000024",
);
check(
	handoff24?.submission_id === "legacy-handoff-24" &&
		handoff24?.instruction_message_id === "100" &&
		handoff24?.result?.commentId === 100 &&
		handoff24?.result?.executions?.length === 2 &&
		handoff24?.agent_deliveries === 2,
	`legacy handoff changed: ${JSON.stringify(handoff24)}`,
);

const inbox = await db.$client.query(
	`select conversation_id, wake, input_source, message
	 from inbox where conversation_id = '30000000-0000-4000-8000-000000000225'`,
);
check(inbox.rows.length === 1, "old in-flight Inbox row preserved");
check(
	inbox.rows[0].wake === true &&
		inbox.rows[0].input_source === null &&
		JSON.stringify(inbox.rows[0].message).includes("补充：空表也要保留表头"),
	`old in-flight Inbox row changed: ${JSON.stringify(inbox.rows[0])}`,
);

const counts = await db.$client.query(
	`select
	 (select count(*) from conversation)::int as conversations,
	 (select count(*) from message)::int as messages,
	 (select count(*) from inbox)::int as inbox,
	 (select count(*) from issue_question)::int as questions,
	 (select count(*) from issue_deliverable)::int as deliverables,
	 (select count(*) from issue_invitation)::int as invitations,
	 (select count(*) from issue_handoff)::int as handoffs,
	 (select count(*) from attachment)::int as attachments,
	 (select count(*) from link)::int as links`,
);
check(
	counts.rows[0].conversations === 7 &&
		counts.rows[0].messages === 42 &&
		counts.rows[0].inbox === 1 &&
		counts.rows[0].questions === 1 &&
		counts.rows[0].deliverables === 1 &&
		counts.rows[0].invitations === 1 &&
		counts.rows[0].handoffs === 3 &&
		counts.rows[0].attachments === 1 &&
		counts.rows[0].links === 1,
	`reading started or dropped work: ${JSON.stringify(counts.rows[0])}`,
);

console.log(
	JSON.stringify(
		{
			ok: true,
			database: url.replace(/:[^:@/]+@/, ":***@"),
			issues: page.issues.map((row) => `#${row.number}:${row.status}`),
			publicComments: all.length,
			commentPages: pages,
			deliverable: delivered.id,
			question: asked.questions[0].id,
			failedExecution: failed.executions[0].conversationId,
			attention: attention.items.map((a) => a.reason).sort(),
			invitation: invitation.id,
			handoffs: handoffs.rows.map((row) => row.submission_id),
			preservedCounts: counts.rows[0],
		},
		null,
		2,
	),
);
process.exit(0);
