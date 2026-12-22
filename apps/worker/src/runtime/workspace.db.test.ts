import { beforeEach, describe, expect, it } from "bun:test";

// Needs a migrated, throwaway Postgres: TEST_DATABASE_URL is wiped before every test
const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;
const { db } = await import("@orqestra/db");
const schema = await import("@orqestra/db/schema");
const { eq, sql } = await import("drizzle-orm");
const {
	addAgentMember,
	addUserMember,
	createIssue,
	createWorkspace,
	listAttention,
} = await import("@orqestra/workspaces");
const { DEFAULT_LIMITS } = await import("@orqestra/conversations");
const { memoryRun } = await import("@orqestra/conversations/testing");
const { resolveTurn } = await import("@orqestra/agents");
const { createModels, fauxProvider, fauxAssistantMessage, fauxToolCall } =
	await import("@earendil-works/pi-ai");
const { runAgent, titlesSettled } = await import("./index.ts");
const { issueTools } = await import("./issue.ts");
type IssueCollaboration = import("./issue.ts").IssueCollaboration;

const issueOps: IssueCollaboration = {
	listIssueAgentRecipients: async () => {
		throw new Error("unused");
	},
	sendIssueAgentMessage: async () => {
		throw new Error("unused");
	},
	deleteIssueWithWork: async () => {
		throw new Error("unused");
	},
};

const faux = fauxProvider({ provider: "faux", models: [{ id: "faux-1" }] });
const models = createModels();
models.setProvider(faux.provider);
const plain = {
	id: "plain",
	name: "Plain",
	description: "",
	instructions: "",
	default: true,
	pickable: true,
	tools: [],
	skills: [],
};
const config = {
	agents: [plain],
	models: faux.models,
	tools: {},
	mcpServers: {},
	allMcpServers: {},
	skills: {},
	defaultAgent: plain,
	limits: { ...DEFAULT_LIMITS },
};
const turn = resolveTurn(config as never, "plain") as NonNullable<
	ReturnType<typeof resolveTurn>
>;

const user = (content: string) => ({
	role: "user" as const,
	content,
	timestamp: 1,
});
const transcript = (content: string) => ({
	messages: [{ id: 1, message: user(content), createdAt: new Date() }],
});

const addUser = (id: string) =>
	db
		.insert(schema.user)
		.values({ id, name: id, email: `${id}@x.io`, lastActiveAt: new Date() });

/** A Workspace, its Agent Member and an Issue comment Conversation as `serveRuns` would have written it. */
async function workspace() {
	await addUser("owner");
	await addUser("ada");
	await addUser("viewer");
	const workspaceId = await createWorkspace("owner", { name: "Paper" });
	await addUserMember("owner", workspaceId, {
		email: "ada@x.io",
		role: "editor",
	});
	await addUserMember("owner", workspaceId, {
		email: "viewer@x.io",
		role: "editor",
	});
	await addAgentMember("owner", workspaceId, {
		agentId: "plain",
		role: "editor",
	});
	const issue = await createIssue("user", "owner", workspaceId, {
		title: "Work",
	});
	const [thread] = await db
		.insert(schema.conversation)
		.values({
			userId: "owner",
			actorId: "ada",
			workspaceId,
			agentId: "plain",
			issueId: issue.id,
			purpose: "issue_execution",
			title: "Comments",
		})
		.returning();
	return { workspaceId, thread, issue };
}

/** A top-level Issue comment Agent's RunHandle over `thread`, as `serve.ts` fills it in. */
function runOf({
	workspaceId,
	thread,
	issue,
}: Awaited<ReturnType<typeof workspace>>) {
	const m = memoryRun({
		transcript: transcript("hi"),
		turn,
		titled: true,
		streamSimple: models.streamSimple.bind(models),
	});
	Object.assign(m.run, {
		workspace: {
			id: workspaceId,
			name: "Paper",
			brief: "",
			guidance: "",
			runMode: "ask_sensitive" as const,
			canWrite: true,
			readBrief: async () => "",
			updateBrief: async (text: string) => text,
		},
		thread: {
			id: thread.id,
			title: thread.title,
			agentId: "plain",
		},
		agentMember: {
			id: "plain",
			name: "Plain",
			role: "editor" as const,
			sponsorUserId: "owner",
		},
		issue: { id: issue.id, number: issue.number, title: issue.title },
	});
	return m;
}

const describeDb = url ? describe : describe.skip;

/** The Run's outside dependencies: no toolbox, whose Tools none of these Runs need. */
const deps = {
	config: config as never,
	openToolbox: (async () => ({ tools: [], close: async () => {} })) as never,
};

describeDb("Workspace Runs (Postgres)", () => {
	beforeEach(async () => {
		await db.execute(
			sql`truncate workspace, conversation, usage, limits, "user" cascade`,
		);
	});

	it("puts a Question in the Sponsor's and the starter's Inbox and moves no Status", async () => {
		const context = await workspace();
		faux.setResponses([
			fauxAssistantMessage(fauxToolCall("ask_user", { question: "Which pi?" })),
		]);
		const m = runOf(context);
		await runAgent(m.run, deps);
		await titlesSettled();

		const sponsor = await listAttention("owner", {
			reason: "question",
			unread: true,
		});
		expect(sponsor.items).toHaveLength(1);
		expect(sponsor.items[0]).toMatchObject({
			subjectKind: "issue",
			subjectId: context.issue.id,
			conversationId: context.thread.id,
			actorKind: "agent",
			actorId: "plain",
		});
		// the User whose message started the Run hears too
		expect(
			(await listAttention("ada", { reason: "question", unread: true })).items,
		).toHaveLength(1);
		const [row] = await db
			.select({ status: schema.conversation.status })
			.from(schema.conversation)
			.where(eq(schema.conversation.id, context.thread.id));
		expect(row.status).toBe("idle");
	});

	it("puts a failed Run in the same Inboxes as run_failed", async () => {
		const context = await workspace();
		faux.setResponses([
			fauxAssistantMessage("", {
				stopReason: "error",
				errorMessage: "429 rate limit",
			}),
		]);
		const m = runOf(context);
		await expect(runAgent(m.run, deps)).rejects.toThrow();
		await titlesSettled();

		const sponsor = await listAttention("owner", {
			reason: "run_failed",
			unread: true,
		});
		expect(sponsor.items).toHaveLength(1);
		expect(sponsor.items[0]).toMatchObject({
			subjectKind: "issue",
			subjectId: context.issue.id,
		});
	});

	it("records the Run's Activity against the Issue", async () => {
		const context = await workspace();
		faux.setResponses([fauxAssistantMessage("done")]);
		const m = runOf(context);
		await runAgent(m.run, deps);
		await titlesSettled();

		const events = await db
			.select({ kind: schema.workspaceEvent.kind })
			.from(schema.workspaceEvent)
			.where(eq(schema.workspaceEvent.subjectId, context.issue.id));
		expect(events.map((event) => event.kind)).toEqual(
			expect.arrayContaining(["run_started", "run_ended"]),
		);
	});

	it("exposes no open/closed Status parameter on Agent tool schemas and no legacy Types or Fields", async () => {
		const context = await workspace();
		const tools = issueTools(
			{
				workspaceId: context.workspaceId,
				agentId: "plain",
				role: "editor",
				conversationId: context.thread.id,
			},
			issueOps,
			undefined,
		);
		expect(tools.map((tool) => tool.name)).not.toContain("issue_schema");
		const create = tools.find((tool) => tool.name === "issue_create");
		const update = tools.find((tool) => tool.name === "issue_update");
		const read = tools.find((tool) => tool.name === "issue_read");
		if (!create || !update || !read)
			throw new Error("The Issue Tools are missing");
		for (const tool of [create, update]) {
			const parameters = JSON.stringify(tool.parameters);
			for (const key of [
				"status",
				"todo",
				"doing",
				"done",
				"canceled",
				"open",
				"closed",
				"typeId",
				"fields",
				"statusId",
				"leadUserId",
				"lead",
				"priority",
				"dueAt",
			])
				expect(parameters).not.toContain(`"${key}"`);
		}
		expect(create.description).toContain("only a person can close");
		expect(update.description).toContain("Only a person can open or close");
		expect(read.description).not.toContain("Type");
		expect(read.description).not.toContain("Field");
	});

	it("records assigned Attention for User Participants added by the Issue Tools", async () => {
		const context = await workspace();
		const tools = issueTools(
			{
				workspaceId: context.workspaceId,
				agentId: "plain",
				role: "editor",
				conversationId: context.thread.id,
			},
			issueOps,
			undefined,
		);
		const create = tools.find((tool) => tool.name === "issue_create");
		if (!create) throw new Error("The issue_create Tool is missing");
		const created = await create.execute("call", {
			title: "New",
			participantIds: [{ actorKind: "user", actorId: "ada" }],
		} as never);
		expect(
			(await listAttention("ada", { reason: "assigned", unread: true })).items,
		).toHaveLength(1);
		const details = created.details as { issueId: string } | undefined;
		if (!details) throw new Error("The created Issue has no id");
		const add = tools.find((tool) => tool.name === "issue_participant_add");
		if (!add) throw new Error("The issue_participant_add Tool is missing");
		await add.execute("call", {
			issueId: details.issueId,
			actorKind: "user",
			actorId: "viewer",
		} as never);
		expect(
			(await listAttention("viewer", { reason: "assigned", unread: true }))
				.items,
		).toHaveLength(1);
	});
});
