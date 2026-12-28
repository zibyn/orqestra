import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
} from "bun:test";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import type { AgentDefinition } from "@orqestra/agents";
import {
	createConversations,
	DEFAULT_LIMITS,
	type RunHandle,
	type Snapshots,
} from "@orqestra/conversations";
import { noMcpServerDeletes } from "@orqestra/conversations/testing";
import { db } from "@orqestra/db";
import { memoryStore } from "@orqestra/db/store";
import { createApp, type User } from "./app.ts";
import { createCapabilities } from "./capabilities.ts";
import { seedGeneralAgent } from "./test-agent.ts";

// Needs a migrated, throwaway Postgres: TEST_DATABASE_URL, wiped before every test (see test-env.ts)
const url = process.env.TEST_DATABASE_URL;

const faux = fauxProvider({ provider: "faux", models: [{ id: "faux-1" }] });
const agent = (id: string): AgentDefinition => ({
	id,
	name: id,
	description: "test Agent",
	instructions: "",
	default: id === "faux",
	pickable: true,
	toolPolicy: { builtin: [], mcp: [], skills: [], personal: false },
});
const config = {
	agents: [agent("faux"), agent("other")],
	models: faux.models,
	defaultAgent: agent("faux"),
	skills: {},
	tools: {},
	mcpServers: {},
	limits: { ...DEFAULT_LIMITS },
} as unknown as Snapshots;
const conversations = createConversations({
	store: memoryStore().store,
	capabilities: {
		...noMcpServerDeletes,
		current: async () => config,
		skillFiles: async () => [],
	},
});

const ada: User = { id: "ada", name: "Ada", email: "ada@x.io", admin: false };
const bob: User = { id: "bob", name: "Bob", email: "bob@x.io", admin: false };
const cara: User = {
	id: "cara",
	name: "Cara",
	email: "cara@x.io",
	admin: false,
};

const addUser = (user: User) =>
	db.execute(`insert into "user" (id, name, email, last_active_at)
		values ('${user.id}', '${user.name}', '${user.email}', now())
		on conflict (id) do update set email = excluded.email`);

const addAgentRow = (id: string, name: string) =>
	db.execute(
		`insert into agent (id, definition) values ('${id}', '${JSON.stringify({
			name,
			description: "test Agent",
			instructions: "",
			pickable: true,
			default: false,
			toolPolicy: {
				builtin: "all",
				mcp: "all",
				skills: [],
				personal: false,
			},
		})}'::jsonb)`,
	);

async function waitFor<T>(read: () => Promise<T>, ok: (value: T) => boolean) {
	for (let i = 0; i < 100; i++) {
		const value = await read();
		if (ok(value)) return value;
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
	throw new Error("timed out");
}

function parse(text: string) {
	try {
		return JSON.parse(text);
	} catch {
		return text;
	}
}

function app(user: User | null) {
	const api = createApp({
		config: createCapabilities(db, memoryStore().store),
		session: async () => ({ user, cookies: [] }),
		auth: () => new Response(),
		conversations,
	});
	return async (method: string, path: string, body?: unknown) => {
		const response = await api.handle(
			new Request(`http://localhost${path}`, {
				method,
				...(body !== undefined && {
					headers: { "content-type": "application/json" },
					body: JSON.stringify(body),
				}),
			}),
		);
		const text = await response.text();
		return { status: response.status, body: text ? parse(text) : undefined };
	};
}

const contentOf = (run: RunHandle) => {
	const message = run.transcript.messages.at(-1)?.message;
	const content = (message as { content?: unknown } | undefined)?.content;
	return typeof content === "string" ? content : JSON.stringify(content ?? "");
};

describe.skipIf(!url)("Review and resume through the api", () => {
	let stopWorker: () => Promise<void>;
	let handleRun: (run: RunHandle) => Promise<void>;
	beforeAll(async () => {
		stopWorker = await conversations.serveRuns((run) => handleRun(run));
	});
	afterAll(() => stopWorker?.());
	beforeEach(async () => {
		await db.$client.query(
			'truncate workspace, conversation, usage, limits, agent, "user" cascade',
		);
		await seedGeneralAgent(db);
	});

	it("gives dual questions exact ids, answers only the selected Agent through the API, and refuses duplicates and mismatches", async () => {
		await addUser(ada);
		await addUser(bob);
		await addUser(cara);
		await addAgentRow("faux", "Faux");
		await addAgentRow("other", "Other");
		const call = app(ada);
		const workspaceId = (
			await call("POST", "/api/workspaces", { name: "Paper" })
		).body.id as string;
		await call("POST", `/api/workspaces/${workspaceId}/members`, {
			kind: "user",
			email: "bob@x.io",
			role: "viewer",
		});
		for (const agentId of ["faux", "other"])
			await call("POST", `/api/workspaces/${workspaceId}/members`, {
				kind: "agent",
				agentId,
				role: "editor",
			});
		let otherAnswered = false;
		const answers: string[] = [];
		handleRun = async (run) => {
			const agentId = run.agentMember?.id ?? "";
			const text = contentOf(run);
			if (text.includes("Answer for other")) {
				answers.push(agentId);
				otherAnswered = true;
				await run.save(fauxAssistantMessage("other got it"));
				await run.finish();
				return;
			}
			await run.save(
				fauxAssistantMessage(
					[
						{
							type: "toolCall",
							id: `ask-${agentId}`,
							name: "ask_user",
							arguments: {
								question: `Question from ${agentId}?`,
								suggestions: ["Yes", "No"],
							},
						},
					],
					{ stopReason: "toolUse" },
				),
			);
			await run.finish(undefined, { question: true });
		};
		const issueId = (
			await call("POST", `/api/workspaces/${workspaceId}/issues`, {
				title: "Two questions",
			})
		).body.issue.id as string;
		const commentsUrl = `/api/workspaces/${workspaceId}/issues/${issueId}/comments`;
		const started = await call("POST", commentsUrl, {
			submissionId: "api-two-questions",
			text: "@faux @other ask your questions",
			mentions: [
				{ actorKind: "agent", actorId: "faux" },
				{ actorKind: "agent", actorId: "other" },
			],
		});
		expect(started.status).toBe(200);
		expect(started.body.targets).toHaveLength(2);
		const waiting = await waitFor(
			async () => (await call("GET", commentsUrl)).body,
			(body) =>
				body.questions?.length === 2 &&
				body.questions.every(
					(q: { status: string }) => q.status === "pending",
				) &&
				body.executions.every(
					(e: { awaitingReply: boolean }) => e.awaitingReply,
				),
		);
		const otherQuestion = waiting.questions.find(
			(q: { agentId: string }) => q.agentId === "other",
		);
		const fauxQuestion = waiting.questions.find(
			(q: { agentId: string }) => q.agentId === "faux",
		);
		expect(otherQuestion).toMatchObject({
			issueId,
			agentId: "other",
			conversationId: waiting.executions.find(
				(e: { agentId: string }) => e.agentId === "other",
			).conversationId,
			status: "pending",
		});
		expect(otherQuestion.id).toEqual(expect.any(String));
		const detail = await call(
			"GET",
			`/api/workspaces/${workspaceId}/issues/${issueId}`,
		);
		expect(detail.body.questions).toHaveLength(2);
		expect(
			detail.body.executions.find(
				(e: { agentId: string }) => e.agentId === "other",
			).question,
		).toMatchObject({
			id: otherQuestion.id,
			issueId,
			agentId: "other",
			conversationId: otherQuestion.conversationId,
			question: "Question from other?",
			suggestions: ["Yes", "No"],
			messageId: otherQuestion.sourceMessageId,
		});
		expect(detail.body.deliverables).toEqual([]);

		// the Viewer cannot answer; a mismatch is refused
		const answerUrl = (id: string) =>
			`/api/workspaces/${workspaceId}/issues/${issueId}/questions/${id}/answer`;
		expect(
			(
				await app(bob)("POST", answerUrl(otherQuestion.id), {
					text: "Answer for other",
				})
			).status,
		).toBe(403);
		expect(
			await call("POST", answerUrl(fauxQuestion.id), {
				text: "Answer for other",
				agentId: "other",
			}),
		).toEqual({
			status: 422,
			body: { errors: { agentId: { code: "question_mismatch" } } },
		});
		expect(
			await call("POST", answerUrl(otherQuestion.id), {
				text: "Answer for other",
				conversationId: fauxQuestion.conversationId,
			}),
		).toEqual({
			status: 422,
			body: { errors: { conversationId: { code: "question_mismatch" } } },
		});
		const answered = await call("POST", answerUrl(otherQuestion.id), {
			text: "Answer for other",
			agentId: "other",
			conversationId: otherQuestion.conversationId,
		});
		expect(answered.status).toBe(200);
		const after = await waitFor(
			async () => (await call("GET", commentsUrl)).body,
			(body) =>
				body.comments.some((c: { text: string }) => c.text === "other got it"),
		);
		expect(otherAnswered).toBe(true);
		expect(answers).toEqual(["other"]);
		expect(
			after.executions.find((e: { agentId: string }) => e.agentId === "faux")
				.awaitingReply,
		).toBe(true);
		expect(
			after.executions.find((e: { agentId: string }) => e.agentId === "other")
				.awaitingReply,
		).toBe(false);
		expect(
			after.questions.find((q: { agentId: string }) => q.agentId === "plain")
				?.status,
		).toBeUndefined();
		expect(
			after.questions.find((q: { agentId: string }) => q.agentId === "faux")
				.status,
		).toBe("pending");
		expect(
			after.questions.find((q: { agentId: string }) => q.agentId === "other"),
		).toMatchObject({
			status: "answered",
			answerCommentId: answered.body.id,
		});
		expect(
			after.comments.find((c: { id: number }) => c.id === answered.body.id),
		).toMatchObject({ replyToId: otherQuestion.publicMessageId });

		// replaying the answer is refused and creates no second comment
		expect(
			await call("POST", answerUrl(otherQuestion.id), {
				text: "Answer for other",
			}),
		).toEqual({
			status: 422,
			body: { errors: { questionId: { code: "question_answered" } } },
		});
	}, 20_000);

	const stream = (...chunks: string[]) =>
		new ReadableStream<Uint8Array>({
			start(c) {
				for (const chunk of chunks) c.enqueue(new TextEncoder().encode(chunk));
				c.close();
			},
		});

	it("exposes a delivery with its file and links, notifies recipients, and reviews it without touching the Issue", async () => {
		await addUser(ada);
		await addUser(bob);
		await addUser(cara);
		await addAgentRow("faux", "Faux");
		const call = app(ada);
		const workspaceId = (
			await call("POST", "/api/workspaces", { name: "Paper" })
		).body.id as string;
		await call("POST", `/api/workspaces/${workspaceId}/members`, {
			kind: "user",
			email: "bob@x.io",
			role: "viewer",
		});
		await call("POST", `/api/workspaces/${workspaceId}/members`, {
			kind: "agent",
			agentId: "faux",
			role: "editor",
		});
		handleRun = async (run) => {
			const attached = await run.attach("report.txt", stream("hello"));
			await run.save({
				role: "toolResult",
				toolCallId: "call-attach",
				toolName: "attach",
				content: [{ type: "text", text: "Attached report.txt" }],
				details: {
					attachment: {
						path: `/workspace/uploads/${run.conversationId}/report.txt`,
						...attached,
					},
				},
				isError: false,
				timestamp: Date.now(),
			});
			await run.save(
				fauxAssistantMessage(
					[
						{
							type: "toolCall",
							id: "call-deliver-api",
							name: "issue_deliver",
							arguments: {
								text: "Pricing report delivered",
								links: [{ url: "https://example.com/report", title: "Report" }],
							},
						},
					],
					{ stopReason: "toolUse" },
				),
			);
			await run.finish();
		};
		const issueId = (
			await call("POST", `/api/workspaces/${workspaceId}/issues`, {
				title: "Deliver",
			})
		).body.issue.id as string;
		const commentsUrl = `/api/workspaces/${workspaceId}/issues/${issueId}/comments`;
		const started = await call("POST", commentsUrl, {
			submissionId: "api-deliver",
			text: "@faux deliver the pricing report",
			mentions: [{ actorKind: "agent", actorId: "faux" }],
		});
		expect(started.status).toBe(200);
		const executionId = started.body.targets[0].conversationId as string;
		const page = await waitFor(
			async () => (await call("GET", commentsUrl)).body,
			(body) => body.deliverables?.length === 1,
		);
		const delivery = page.deliverables[0];
		expect(delivery).toMatchObject({
			issueId,
			agentId: "faux",
			text: "Pricing report delivered",
			links: [
				expect.objectContaining({
					url: "https://example.com/report",
					title: "Report",
				}),
			],
			attachments: [expect.objectContaining({ name: "report.txt" })],
			basisBodyVersion: null,
			reviewedBodyVersion: null,
			reviewedAt: null,
		});

		// a Workspace Member opens the public file; a non-Member or reading it through the execution root does not
		const fileUrl = (conversationId: string) =>
			`/api/conversations/${conversationId}/files?name=report.txt`;
		expect((await app(bob)("GET", fileUrl(page.conversationId))).status).toBe(
			200,
		);
		expect((await app(cara)("GET", fileUrl(page.conversationId))).status).toBe(
			404,
		);
		expect((await app(bob)("GET", fileUrl(executionId))).status).toBe(404);

		// delivery Attention reaches the Sponsor/starter, with the public message as target
		const inbox = await call("GET", "/api/inbox?reason=delivery");
		expect(inbox.status).toBe(200);
		expect(inbox.body.items).toEqual([
			expect.objectContaining({
				reason: "delivery",
				subjectKind: "message",
				subjectId: String(delivery.publicMessageId),
				messageId: delivery.publicMessageId,
				issueId,
				conversationId: executionId,
				actorKind: "agent",
				actorId: "faux",
				readAt: null,
			}),
		]);
		expect(
			(await app(bob)("GET", "/api/inbox?reason=delivery")).body.items,
		).toEqual([]);
		expect(
			(await call("POST", `/api/inbox/${inbox.body.items[0].id}/read`)).status,
		).toBe(200);
		expect(
			(await call("GET", commentsUrl)).body.deliverables[0].reviewedAt,
		).toBeNull();

		// the reviewer saw this body version before the requirement changed; the later version is not backfilled
		const detailUrl = `/api/workspaces/${workspaceId}/issues/${issueId}`;
		const seen = (await call("GET", detailUrl)).body.issue
			.bodyVersion as number;
		expect(
			(
				await call("PATCH", detailUrl, {
					body: "New requirement after delivery",
					bodyVersion: seen,
				})
			).status,
		).toBe(200);
		// a Viewer cannot review it; a Writer can, and the Issue's Status and Attention's read state stay put
		const reviewUrl = `/api/workspaces/${workspaceId}/issues/${issueId}/deliverables/${delivery.id}/review`;
		expect((await app(bob)("POST", reviewUrl)).status).toBe(403);
		const reviewed = await call("POST", reviewUrl, { bodyVersion: seen });
		expect(reviewed.status).toBe(200);
		expect(reviewed.body).toMatchObject({
			id: delivery.id,
			reviewedById: "ada",
			reviewedAt: expect.any(String),
			reviewedBodyVersion: seen,
		});
		const after = (await call("GET", commentsUrl)).body;
		expect(after.deliverables[0].reviewedAt).toBeTruthy();
		expect(after.deliverables[0].reviewedBodyVersion).toBe(seen);
		expect(after.deliverables[0].basisBodyVersion).toBeNull();
		expect(
			(await call("GET", `/api/workspaces/${workspaceId}/issues/${issueId}`))
				.body.issue.status,
		).toBe("open");
		expect(
			(await call("GET", "/api/inbox?reason=delivery&unread=true")).body.items,
		).toEqual([]);
	}, 20_000);
});
