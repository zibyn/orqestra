import { beforeEach, describe, expect, it } from "bun:test";

// Needs a migrated, throwaway Postgres: TEST_DATABASE_URL is wiped before every test
const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;
const { db } = await import("@orqestra/db");
const schema = await import("@orqestra/db/schema");
const { and, eq, sql } = await import("drizzle-orm");
const {
	addAgentMember,
	addUserMember,
	createIssue,
	createProject,
	listAttention,
} = await import("@orqestra/projects");
const { DEFAULT_LIMITS } = await import("@orqestra/conversations");
const { memoryRun } = await import("@orqestra/conversations/testing");
const { resolveTurn } = await import("@orqestra/agents");
const { createModels, fauxProvider, fauxAssistantMessage, fauxToolCall } =
	await import("@earendil-works/pi-ai");
const { runAgent, titlesSettled } = await import("./index.ts");
const { issueTools } = await import("./issue.ts");
type ThreadsAccess = import("./thread.ts").ThreadsAccess;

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

/** A Project, its Agent Member and a Thread as `serveRuns` would have written it. */
async function project(visibility: "project" | "private" = "project") {
	await addUser("owner");
	await addUser("ada");
	await addUser("viewer");
	const projectId = await createProject("owner", { name: "Paper" });
	await addUserMember("owner", projectId, {
		email: "ada@x.io",
		role: "editor",
	});
	await addUserMember("owner", projectId, {
		email: "viewer@x.io",
		role: "editor",
	});
	await addAgentMember("owner", projectId, {
		agentId: "plain",
		role: "editor",
	});
	const [thread] = await db
		.insert(schema.conversation)
		.values({
			userId: "owner",
			actorId: "ada",
			projectId,
			agentId: "plain",
			visibility,
			title: "Thread",
		})
		.returning();
	return { projectId, thread };
}

/** A top-level Thread Agent's RunHandle over `thread`, as `serve.ts` fills it in. */
function runOf(
	{ projectId, thread }: Awaited<ReturnType<typeof project>>,
	issue?: { id: string; title: string },
) {
	const m = memoryRun({
		transcript: transcript("hi"),
		turn,
		titled: true,
		streamSimple: models.streamSimple.bind(models),
	});
	Object.assign(m.run, {
		project: {
			id: projectId,
			name: "Paper",
			brief: "",
			canWrite: true,
			readBrief: async () => "",
			updateBrief: async (text: string) => text,
		},
		thread: {
			id: thread.id,
			title: thread.title,
			visibility: thread.visibility,
			agentId: "plain",
			participants: [],
		},
		agentMember: {
			id: "plain",
			name: "Plain",
			role: "editor" as const,
			sponsorUserId: "owner",
		},
		issue,
	});
	return m;
}

const describeDb = url ? describe : describe.skip;

/** A private Project Conversation's RunHandle, as `serve.ts` fills it in: a Project but no Thread. */
async function chatRunOf(projectId: string, userId: string, canWrite = true) {
	const [chat] = await db
		.insert(schema.conversation)
		.values({ userId, actorId: userId, contextProjectId: projectId })
		.returning({ id: schema.conversation.id });
	const m = memoryRun({
		transcript: transcript("hi"),
		turn,
		titled: true,
		streamSimple: models.streamSimple.bind(models),
	});
	Object.assign(m.run, {
		conversationId: chat.id,
		userId,
		project: {
			id: projectId,
			name: "Paper",
			brief: "",
			canWrite,
			readBrief: async () => "",
			updateBrief: async (text: string) => text,
		},
	});
	return { run: m.run, chatId: chat.id };
}

/** The Run's outside dependencies: no toolbox, whose Tools none of these Runs need. */
const deps = {
	config: config as never,
	openToolbox: (async () => ({ tools: [], close: async () => {} })) as never,
};

describeDb("Project Runs (Postgres)", () => {
	beforeEach(async () => {
		await db.execute(
			sql`truncate project, conversation, usage, limits, "user" cascade`,
		);
	});

	it("puts a Question in the Sponsor's and the starter's Inbox and moves no Status", async () => {
		const context = await project();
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
			subjectKind: "thread",
			subjectId: context.thread.id,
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
		const context = await project();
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
			subjectKind: "thread",
			subjectId: context.thread.id,
		});
	});

	it("subjects an Issue-linked Thread's Question to the Issue", async () => {
		const context = await project();
		const issue = await createIssue("user", "owner", context.projectId, {
			title: "Work",
		});
		await db
			.update(schema.conversation)
			.set({ issueId: issue.id })
			.where(eq(schema.conversation.id, context.thread.id));
		faux.setResponses([
			fauxAssistantMessage(fauxToolCall("ask_user", { question: "Which?" })),
		]);
		const m = runOf(context, { id: issue.id, title: issue.title });
		await runAgent(m.run, deps);
		await titlesSettled();

		const sponsor = await listAttention("owner", {
			reason: "question",
			unread: true,
		});
		expect(sponsor.items[0]).toMatchObject({
			subjectKind: "issue",
			subjectId: issue.id,
		});
	});

	it("keeps a private Thread's Run Activity on the Thread alone", async () => {
		const context = await project("private");
		const issue = await createIssue("user", "owner", context.projectId, {
			title: "Work",
		});
		await db
			.update(schema.conversation)
			.set({ issueId: issue.id })
			.where(eq(schema.conversation.id, context.thread.id));
		faux.setResponses([fauxAssistantMessage("done")]);
		const m = runOf(context, { id: issue.id, title: issue.title });
		await runAgent(m.run, deps);
		await titlesSettled();

		const events = await db
			.select({
				kind: schema.projectEvent.kind,
				subjectKind: schema.projectEvent.subjectKind,
			})
			.from(schema.projectEvent)
			.where(
				and(
					eq(schema.projectEvent.projectId, context.projectId),
					eq(schema.projectEvent.subjectId, issue.id),
				),
			);
		expect(
			events.filter((e) => e.kind === "run_started" || e.kind === "run_ended"),
		).toEqual([]);
		// the Thread-subject Events stay
		const threadEvents = await db
			.select({ kind: schema.projectEvent.kind })
			.from(schema.projectEvent)
			.where(eq(schema.projectEvent.subjectId, context.thread.id));
		expect(threadEvents.map((e) => e.kind)).toEqual(
			expect.arrayContaining(["run_started", "run_ended"]),
		);
	});

	it("records assigned Attention for User Participants added by the Issue Tools", async () => {
		const context = await project();
		const tools = issueTools(
			{
				projectId: context.projectId,
				threadId: context.thread.id,
				agentId: "plain",
				role: "editor",
			},
			{} as ThreadsAccess,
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

	it("creates an Issue from a private Project Conversation with no Thread or comment feed", async () => {
		await addUser("owner");
		const projectId = await createProject("owner", { name: "Paper" });
		const { run, chatId } = await chatRunOf(projectId, "owner");
		faux.setResponses([
			fauxAssistantMessage(
				fauxToolCall("issue_create", {
					title: "From chat",
					body: "The body",
				}),
			),
			fauxAssistantMessage("Done"),
		]);

		await runAgent(run, deps);
		await titlesSettled();

		const [issue] = await db
			.select()
			.from(schema.issue)
			.where(eq(schema.issue.projectId, projectId));
		expect(issue).toMatchObject({
			title: "From chat",
			body: "The body",
			createdByKind: "user",
			createdById: "owner",
		});
		// the Conversation stays independent: it links to no Issue and owns no comment feed
		const [chat] = await db
			.select({ issueId: schema.conversation.issueId })
			.from(schema.conversation)
			.where(eq(schema.conversation.id, chatId));
		expect(chat.issueId).toBeNull();
		expect(
			await db
				.select()
				.from(schema.conversation)
				.where(eq(schema.conversation.issueId, issue.id)),
		).toEqual([]);
	});

	it("refuses a Viewer's Issue creation from a private Project Conversation", async () => {
		await addUser("owner");
		await addUser("viewer");
		const projectId = await createProject("owner", { name: "Paper" });
		await addUserMember("owner", projectId, {
			email: "viewer@x.io",
			role: "viewer",
		});
		const { run } = await chatRunOf(projectId, "viewer", false);
		faux.setResponses([
			fauxAssistantMessage(fauxToolCall("issue_create", { title: "Nope" })),
			fauxAssistantMessage("Done"),
		]);

		await runAgent(run, deps);
		await titlesSettled();

		expect(
			await db
				.select()
				.from(schema.issue)
				.where(eq(schema.issue.projectId, projectId)),
		).toEqual([]);
	});
});
