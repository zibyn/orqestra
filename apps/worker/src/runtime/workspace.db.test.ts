import { afterEach, beforeEach, describe, expect, it } from "bun:test";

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
	getIssue,
	listAttention,
	updateIssue,
} = await import("@orqestra/workspaces");
const { createConversations, DEFAULT_LIMITS } = await import(
	"@orqestra/conversations"
);
const { memoryRun, noMcpServerDeletes } = await import(
	"@orqestra/conversations/testing"
);
const { memoryStore } = await import("@orqestra/db/store");
const { resolveTurn } = await import("@orqestra/agents");
const { createModels, fauxProvider, fauxAssistantMessage, fauxToolCall } =
	await import("@earendil-works/pi-ai");
const { runAgent, titlesSettled } = await import("./index.ts");
const { issueTools } = await import("./issue.ts");
const { workspaceThreadPrompt } = await import("./thread.ts");
type IssueCollaboration = import("./issue.ts").IssueCollaboration;

const issueOps: IssueCollaboration = {
	listIssueComments: async () => {
		throw new Error("unused");
	},
	readIssueAttachment: async () => {
		throw new Error("unused");
	},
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
const other = {
	...plain,
	id: "other",
	name: "Other",
	default: false,
};
const config = {
	agents: [plain, other],
	models: faux.models,
	tools: {},
	mcpServers: {},
	allMcpServers: {},
	skills: {},
	defaultAgent: plain,
	limits: { ...DEFAULT_LIMITS },
};
const { store } = memoryStore();
const conversations = createConversations({
	capabilities: {
		...noMcpServerDeletes,
		current: async () => config as never,
		skillFiles: async () => [],
	},
	store,
});
const turn = resolveTurn(config as never, "plain") as NonNullable<
	ReturnType<typeof resolveTurn>
>;

const stream = (...chunks: string[]) =>
	new ReadableStream<Uint8Array>({
		start(c) {
			for (const chunk of chunks) c.enqueue(new TextEncoder().encode(chunk));
			c.close();
		},
	});
const rawStream = (...chunks: Uint8Array[]) =>
	new ReadableStream<Uint8Array>({
		start(c) {
			for (const chunk of chunks) c.enqueue(chunk);
			c.close();
		},
	});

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
	for (const agent of [plain, other])
		await db.delete(schema.agent).where(eq(schema.agent.id, agent.id));
	await addAgentMember("owner", workspaceId, {
		agentId: "plain",
		role: "editor",
	});
	await addAgentMember("owner", workspaceId, {
		agentId: "other",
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

async function waitFor<T>(read: () => T, ok: (v: T) => boolean) {
	for (let i = 0; i < 100; i++) {
		const value = read();
		if (ok(value)) return value;
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
	throw new Error("timed out");
}

describeDb("Workspace Runs (Postgres)", () => {
	let stopWorker: (() => Promise<void>) | undefined;

	beforeEach(async () => {
		await db.execute(
			sql`truncate workspace, conversation, usage, limits, "user" cascade`,
		);
	});
	afterEach(async () => {
		await stopWorker?.();
		stopWorker = undefined;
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

	it("pages public Issue comments older than the latest 20 with author, reply and source, without execution internals", async () => {
		const context = await workspace();
		const sharedId = await conversations.ensureIssueConversation(
			"owner",
			context.workspaceId,
			context.issue.id,
		);
		const [otherThread] = await db
			.insert(schema.conversation)
			.values({
				userId: "owner",
				actorId: "ada",
				workspaceId: context.workspaceId,
				agentId: "other",
				issueId: context.issue.id,
				purpose: "issue_execution",
				title: "A execution",
			})
			.returning();
		const [privateMessage] = await db
			.insert(schema.message)
			.values({
				conversationId: otherThread.id,
				authorKind: "agent",
				authorId: "other",
				message: {
					role: "assistant",
					content: [{ type: "text", text: "private-tool-output" }],
					stopReason: "stop",
					timestamp: Date.now(),
				},
				model: "faux/faux-1",
				thinkingLevel: "off",
			})
			.returning();

		const decision = await conversations.sendIssueComment(
			"user",
			"ada",
			context.workspaceId,
			context.issue.id,
			{ text: "decision-01: use paired t-test" },
		);
		for (let i = 2; i <= 25; i++)
			await conversations.sendIssueComment(
				"user",
				i % 2 ? "ada" : "owner",
				context.workspaceId,
				context.issue.id,
				{ text: `comment-${String(i).padStart(2, "0")}` },
			);
		const reply = await conversations.sendIssueComment(
			"user",
			"owner",
			context.workspaceId,
			context.issue.id,
			{ text: "agreed on the paired t-test", replyToId: decision.id },
		);
		const [agentComment] = await db
			.insert(schema.message)
			.values({
				conversationId: sharedId,
				authorKind: "agent",
				authorId: "other",
				message: {
					role: "assistant",
					content: [{ type: "text", text: "A report: results" }],
					stopReason: "stop",
					timestamp: Date.now(),
				},
				model: "faux/faux-1",
				thinkingLevel: "off",
				sourceConversationId: otherThread.id,
				sourceMessageId: privateMessage.id,
			})
			.returning();

		const tools = issueTools(
			{
				workspaceId: context.workspaceId,
				agentId: "plain",
				role: "editor",
				conversationId: context.thread.id,
			},
			conversations,
			context.issue.id,
		);
		const list = tools.find((tool) => tool.name === "issue_comments");
		if (!list) throw new Error("The issue_comments Tool is missing");
		const first = await list.execute("call", { limit: 20 } as never);
		const firstPage = JSON.parse((first.content as { text: string }[])[0].text);
		expect(firstPage.comments).toHaveLength(20);
		expect(firstPage.next).toBeTruthy();
		expect(firstPage.comments.map((c: { id: number }) => c.id)).not.toContain(
			decision.id,
		);
		expect(
			firstPage.comments.find((c: { id: number }) => c.id === reply.id),
		).toMatchObject({
			authorKind: "user",
			authorId: "owner",
			replyToId: decision.id,
		});
		expect(
			firstPage.comments.find((c: { id: number }) => c.id === agentComment.id),
		).toMatchObject({
			authorKind: "agent",
			authorId: "other",
			authorName: "other",
			sourceConversationId: otherThread.id,
			text: "A report: results",
		});
		const second = await list.execute("call", {
			cursor: firstPage.next,
			limit: 20,
		} as never);
		const secondPage = JSON.parse(
			(second.content as { text: string }[])[0].text,
		);
		expect(
			secondPage.comments.find((c: { id: number }) => c.id === decision.id),
		).toMatchObject({
			authorKind: "user",
			authorId: "ada",
			text: "decision-01: use paired t-test",
		});
		expect(JSON.stringify([firstPage, secondPage])).not.toContain(
			"private-tool-output",
		);
	});

	it("opens public Issue Attachments by name and refuses execution-private or pending ones", async () => {
		const context = await workspace();
		const sharedId = await conversations.ensureIssueConversation(
			"owner",
			context.workspaceId,
			context.issue.id,
		);
		await conversations.upload(
			"owner",
			sharedId,
			"report.txt",
			stream("findings from A"),
		);
		await conversations.upload(
			"owner",
			sharedId,
			"pending.txt",
			stream("not sent yet"),
		);
		await conversations.sendIssueComment(
			"user",
			"owner",
			context.workspaceId,
			context.issue.id,
			{ text: "here is the report", attachments: ["report.txt"] },
		);
		await conversations.upload(
			"owner",
			context.thread.id,
			"private.txt",
			stream("execution secret"),
		);

		const tools = issueTools(
			{
				workspaceId: context.workspaceId,
				agentId: "plain",
				role: "editor",
				conversationId: context.thread.id,
			},
			conversations,
			context.issue.id,
		);
		const open = tools.find((tool) => tool.name === "issue_attachment");
		if (!open) throw new Error("The issue_attachment Tool is missing");
		const found = await open.execute("call", { name: "report.txt" } as never);
		expect((found.content as { text: string }[])[0].text).toContain(
			"findings from A",
		);
		await expect(
			open.execute("call", { name: "private.txt" } as never),
		).rejects.toThrow();
		await expect(
			open.execute("call", { name: "pending.txt" } as never),
		).rejects.toThrow();
	});

	it("previews UTF-8 Issue Attachments up to 100,000 bytes and reports binary ones", async () => {
		const context = await workspace();
		const sharedId = await conversations.ensureIssueConversation(
			"owner",
			context.workspaceId,
			context.issue.id,
		);
		const longText = "a".repeat(100_000);
		await conversations.upload(
			"owner",
			sharedId,
			"long.txt",
			stream(`${longText}AFTER_LIMIT`),
		);
		await conversations.upload(
			"owner",
			sharedId,
			"nul.bin",
			rawStream(new Uint8Array([0x68, 0x69, 0x00, 0x21])),
		);
		await conversations.upload(
			"owner",
			sharedId,
			"invalid.bin",
			rawStream(new Uint8Array([0xff, 0xfe, 0xfd])),
		);
		await conversations.sendIssueComment(
			"user",
			"owner",
			context.workspaceId,
			context.issue.id,
			{
				text: "files",
				attachments: ["long.txt", "nul.bin", "invalid.bin"],
			},
		);
		const tools = issueTools(
			{
				workspaceId: context.workspaceId,
				agentId: "plain",
				role: "editor",
				conversationId: context.thread.id,
			},
			conversations,
			context.issue.id,
		);
		const open = tools.find((tool) => tool.name === "issue_attachment");
		if (!open) throw new Error("The issue_attachment Tool is missing");

		const truncated = await open.execute("call", {
			name: "long.txt",
		} as never);
		const truncatedText = (truncated.content as { text: string }[])[0].text;
		expect(truncatedText).toBe(
			`${longText}\n\n[truncated after 100,000 bytes]`,
		);
		expect(truncatedText).not.toContain("AFTER_LIMIT");
		const longPreview = await conversations.readIssueAttachment(
			"user",
			"owner",
			context.workspaceId,
			context.issue.id,
			"long.txt",
		);
		expect(longPreview).toMatchObject({
			name: "long.txt",
			text: longText,
			truncated: true,
		});

		for (const [name, size] of [
			["nul.bin", 4],
			["invalid.bin", 3],
		] as const) {
			const binary = await open.execute("call", { name } as never);
			expect((binary.content as { text: string }[])[0].text).toBe(
				`The Attachment "${name}" (${size} bytes) is binary or not UTF-8 text and cannot be previewed.`,
			);
			const preview = await conversations.readIssueAttachment(
				"user",
				"owner",
				context.workspaceId,
				context.issue.id,
				name,
			);
			expect(preview).toMatchObject({ name, size, truncated: false });
			expect(preview?.text).toBeUndefined();
		}
	});

	it("opens a public Deliverable by id on the Issue and refuses another Issue's id", async () => {
		const context = await workspace();
		const sharedId = await conversations.ensureIssueConversation(
			"owner",
			context.workspaceId,
			context.issue.id,
		);
		await conversations.upload(
			"owner",
			sharedId,
			"report.txt",
			stream("report body"),
		);
		const [publicMessage] = await db
			.insert(schema.message)
			.values({
				conversationId: sharedId,
				authorKind: "agent",
				authorId: "other",
				message: {
					role: "assistant",
					content: [{ type: "text", text: "A delivered report" }],
					attachments: [
						{
							name: "report.txt",
							path: `/workspace/uploads/${sharedId}/report.txt`,
						},
					],
					stopReason: "stop",
					timestamp: Date.now(),
				},
				model: "faux/faux-1",
				thinkingLevel: "off",
				sourceConversationId: context.thread.id,
			})
			.returning();
		const [deliverable] = await db
			.insert(schema.issueDeliverable)
			.values({
				workspaceId: context.workspaceId,
				issueId: context.issue.id,
				agentId: "other",
				conversationId: context.thread.id,
				publicMessageId: publicMessage.id,
				deliveryKey: "delivery-a",
				links: [
					{ id: "l1", url: "https://example.test/report", title: "Report" },
				],
			})
			.returning();
		const otherIssue = await createIssue("user", "owner", context.workspaceId, {
			title: "Other",
		});

		const tools = issueTools(
			{
				workspaceId: context.workspaceId,
				agentId: "plain",
				role: "editor",
				conversationId: context.thread.id,
			},
			conversations,
			context.issue.id,
		);
		const open = tools.find((tool) => tool.name === "issue_deliverable");
		if (!open) throw new Error("The issue_deliverable Tool is missing");
		const found = await open.execute("call", {
			deliverableId: deliverable.id,
		} as never);
		const opened = JSON.parse((found.content as { text: string }[])[0].text);
		expect(opened).toMatchObject({
			id: deliverable.id,
			agentId: "other",
			text: "A delivered report",
			links: [
				{ id: "l1", url: "https://example.test/report", title: "Report" },
			],
		});
		expect(opened.attachments).toEqual([
			expect.objectContaining({ name: "report.txt" }),
		]);
		await expect(
			open.execute("call", {
				issueId: otherIssue.id,
				deliverableId: deliverable.id,
			} as never),
		).rejects.toThrow();
	});

	it("shows an invited later Agent the current Issue body, the latest 20 public comments and on-demand read paths", async () => {
		const context = await workspace();
		await updateIssue("user", "owner", context.workspaceId, context.issue.id, {
			body: "Old goal",
			bodyVersion: (
				await getIssue("user", "owner", context.workspaceId, context.issue.id)
			).issue.bodyVersion,
		});
		const sharedId = await conversations.ensureIssueConversation(
			"owner",
			context.workspaceId,
			context.issue.id,
		);
		for (let i = 1; i <= 25; i++)
			await conversations.sendIssueComment(
				"user",
				"owner",
				context.workspaceId,
				context.issue.id,
				{
					text:
						i === 1
							? "decision-01: use paired t-test"
							: `note-${String(i).padStart(2, "0")}`,
				},
			);
		await conversations.upload(
			"owner",
			sharedId,
			"report.txt",
			stream("A report body"),
		);
		await conversations.sendIssueComment(
			"user",
			"owner",
			context.workspaceId,
			context.issue.id,
			{ text: "report attached", attachments: ["report.txt"] },
		);
		await db.insert(schema.message).values({
			conversationId: sharedId,
			authorKind: "agent",
			authorId: "other",
			message: {
				role: "assistant",
				content: [{ type: "text", text: "A delivered summary" }],
				attachments: [
					{
						name: "agent-report.pdf",
						path: `/workspace/uploads/${sharedId}/agent-report.pdf`,
					},
				],
				stopReason: "stop",
				timestamp: Date.now(),
			},
			model: "faux/faux-1",
			thinkingLevel: "off",
		});
		await updateIssue("user", "owner", context.workspaceId, context.issue.id, {
			body: "Current constraints: paired t-test with at least 20 samples.",
			bodyVersion: (
				await getIssue("user", "owner", context.workspaceId, context.issue.id)
			).issue.bodyVersion,
		});
		const [otherThread] = await db
			.insert(schema.conversation)
			.values({
				userId: "owner",
				actorId: "ada",
				workspaceId: context.workspaceId,
				agentId: "other",
				issueId: context.issue.id,
				purpose: "issue_execution",
				title: "A execution",
			})
			.returning();
		await db.insert(schema.message).values({
			conversationId: otherThread.id,
			authorKind: "agent",
			authorId: "other",
			message: {
				role: "toolResult",
				toolCallId: "call-1",
				toolName: "bash",
				content: [{ type: "text", text: "execution-secret-log" }],
				isError: false,
				timestamp: Date.now(),
			},
			model: "faux/faux-1",
			thinkingLevel: "off",
		});

		// the fixture's existing plain execution would make the invitation reuse it without waking it
		await db
			.delete(schema.conversation)
			.where(eq(schema.conversation.id, context.thread.id));

		let prompt = "";
		let seenComments = 0;
		stopWorker = await conversations.serveRuns(async (run) => {
			prompt = await workspaceThreadPrompt(run);
			seenComments = run.issue?.comments?.length ?? 0;
			await run.save(fauxAssistantMessage("ok"));
			await run.finish();
		});
		await conversations.inviteIssueAgent(
			"owner",
			context.workspaceId,
			context.issue.id,
			{
				submissionId: "invite-b",
				agentId: "plain",
			},
		);
		await waitFor(
			() => prompt,
			(value) => value.includes("Current constraints"),
		);
		expect(seenComments).toBe(20);
		expect(prompt).toContain(
			"Current constraints: paired t-test with at least 20 samples.",
		);
		expect(prompt).not.toContain("Old goal");
		expect(prompt).toContain("note-25");
		expect(prompt).not.toContain("decision-01: use paired t-test");
		expect(prompt).toContain("report.txt");
		expect(prompt).toContain("agent-report.pdf");
		expect(prompt).toContain("issue_comments");
		expect(prompt).toContain("issue_attachment");
		expect(prompt).toContain("issue_deliverable");
		expect(prompt).not.toContain("execution-secret-log");
	});

	it("offers the read paths to a Viewer and refuses non-Members, other Issues and incognito Attachments", async () => {
		const context = await workspace();
		const sharedId = await conversations.ensureIssueConversation(
			"owner",
			context.workspaceId,
			context.issue.id,
		);
		await conversations.upload(
			"owner",
			sharedId,
			"report.txt",
			stream("public"),
		);
		await conversations.sendIssueComment(
			"user",
			"owner",
			context.workspaceId,
			context.issue.id,
			{ text: "with report", attachments: ["report.txt"] },
		);
		const incognitoId = await conversations.start("owner", "plain", {
			incognito: true,
		});
		await conversations.upload(
			"owner",
			incognitoId,
			"incognito.txt",
			stream("private"),
		);
		const otherIssue = await createIssue("user", "owner", context.workspaceId, {
			title: "Other",
		});

		const viewer = issueTools(
			{
				workspaceId: context.workspaceId,
				agentId: "plain",
				role: "viewer",
				conversationId: context.thread.id,
			},
			conversations,
			context.issue.id,
		);
		const names = viewer.map((tool) => tool.name);
		expect(names).toEqual(
			expect.arrayContaining([
				"issue_read",
				"issue_comments",
				"issue_attachment",
				"issue_deliverable",
			]),
		);
		for (const write of [
			"issue_create",
			"issue_update",
			"issue_participant_add",
			"issue_participant_remove",
			"issue_delete",
			"link_add",
			"link_remove",
			"issue_deliver",
		])
			expect(names).not.toContain(write);

		const intruder = issueTools(
			{
				workspaceId: context.workspaceId,
				agentId: "intruder",
				role: "editor",
				conversationId: context.thread.id,
			},
			conversations,
			context.issue.id,
		);
		const intruderComments = intruder.find(
			(tool) => tool.name === "issue_comments",
		);
		const open = viewer.find((tool) => tool.name === "issue_attachment");
		const intruderOpen = intruder.find(
			(tool) => tool.name === "issue_attachment",
		);
		if (!intruderComments || !open || !intruderOpen)
			throw new Error("The read Tools are missing");
		await expect(
			intruderComments.execute("call", {} as never),
		).rejects.toThrow();
		await expect(
			intruderOpen.execute("call", { name: "report.txt" } as never),
		).rejects.toThrow();
		await expect(
			open.execute("call", { name: "incognito.txt" } as never),
		).rejects.toThrow();
		await expect(
			open.execute("call", {
				issueId: otherIssue.id,
				name: "report.txt",
			} as never),
		).rejects.toThrow();
		await expect(
			open.execute("call", { name: "../private.txt" } as never),
		).rejects.toThrow();
	});

	it("lets an Agent save a body only from the Issue read baseline and guides it to re-read on conflict", async () => {
		const context = await workspace();
		const tools = issueTools(
			{
				workspaceId: context.workspaceId,
				agentId: "plain",
				role: "editor",
				conversationId: context.thread.id,
			},
			conversations,
			context.issue.id,
		);
		const read = tools.find((tool) => tool.name === "issue_read");
		const update = tools.find((tool) => tool.name === "issue_update");
		if (!read || !update) throw new Error("The Issue Tools are missing");
		const readView = async () => {
			const result = await read.execute("call", {} as never);
			const content = result.content as { type: string; text?: string }[];
			return JSON.parse(content[0]?.text ?? "null") as {
				issue: { body: string; bodyVersion: number };
			};
		};

		const readerA = await readView();
		const readerB = await readView();
		expect(typeof readerA.issue.bodyVersion).toBe("number");
		expect(readerB.issue.bodyVersion).toBe(readerA.issue.bodyVersion);

		await update.execute("call", {
			body: "Agent body",
			bodyVersion: readerA.issue.bodyVersion,
		} as never);
		const saved = await readView();
		expect(saved.issue.body).toBe("Agent body");
		expect(saved.issue.bodyVersion).not.toBe(readerA.issue.bodyVersion);

		await expect(
			update.execute("call", {
				body: "Stale body",
				bodyVersion: readerB.issue.bodyVersion,
			} as never),
		).rejects.toThrow(/issue_read/);
		expect((await readView()).issue.body).toBe("Agent body");

		await expect(
			update.execute("call", { body: "No baseline" } as never),
		).rejects.toThrow();
		expect((await readView()).issue.body).toBe("Agent body");

		await update.execute("call", {
			body: "Fresh body",
			bodyVersion: saved.issue.bodyVersion,
		} as never);
		expect((await readView()).issue.body).toBe("Fresh body");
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
