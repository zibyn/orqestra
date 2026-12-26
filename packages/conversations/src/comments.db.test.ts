import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import type { AgentDefinition } from "@orqestra/agents";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RunHandle, Snapshots } from "./index.ts";

// Needs a migrated, throwaway Postgres: TEST_DATABASE_URL is wiped before every test
const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;
const { db } = await import("@orqestra/db");
const schema = await import("@orqestra/db/schema");
const { and, eq, isNull, sql } = await import("drizzle-orm");
const { createConversations, DEFAULT_LIMITS } = await import("./index.ts");
const { commentToAgents, noMcpServerDeletes } = await import("./testing.ts");
const { memoryStore } = await import("@orqestra/db/store");
const {
	addAgentMember,
	addUserMember,
	archiveWorkspace,
	createIssue,
	createWorkspace,
} = await import("@orqestra/workspaces");

const faux = fauxProvider({ provider: "faux", models: [{ id: "faux-1" }] });
const agent = (id: string, pickable = true): AgentDefinition => ({
	id,
	name: id,
	description: "test Agent",
	instructions: "",
	default: false,
	pickable,
	toolPolicy: { builtin: [], mcp: [], skills: [], personal: false },
});
const config = {
	agents: [agent("plain"), agent("other"), agent("retired", false)],
	models: faux.models,
	defaultAgent: agent("plain"),
	skills: {},
	tools: {},
	mcpServers: {},
	limits: { ...DEFAULT_LIMITS },
} as unknown as Snapshots;

const conversations = createConversations({
	capabilities: {
		...noMcpServerDeletes,
		current: async () => config,
		skillFiles: async () => [],
	},
	store: memoryStore().store,
});

/** A User who has signed in at least once, as the email lookup reads them. */
const addUser = (id: string, email: string) =>
	db
		.insert(schema.user)
		.values({ id, name: id, email, lastActiveAt: new Date() });

/** A Workspace with `owner`, an editor `ada`, a Viewer `viewer`, and the `plain`/`other` Agent Members. */
async function workspace() {
	await addUser("owner", "owner@x.io");
	await addUser("ada", "ada@x.io");
	await addUser("viewer", "viewer@x.io");
	const workspaceId = await createWorkspace("owner", { name: "Paper" });
	await addUserMember("owner", workspaceId, {
		email: "ada@x.io",
		role: "editor",
	});
	await addUserMember("owner", workspaceId, {
		email: "viewer@x.io",
		role: "viewer",
	});
	await addAgentMember("owner", workspaceId, {
		agentId: "plain",
		role: "editor",
	});
	await addAgentMember("owner", workspaceId, {
		agentId: "other",
		role: "editor",
	});
	return workspaceId;
}

const stream = (...chunks: string[]) =>
	new ReadableStream<Uint8Array>({
		start(c) {
			for (const chunk of chunks) c.enqueue(new TextEncoder().encode(chunk));
			c.close();
		},
	});

async function waitFor<T>(read: () => Promise<T>, ok: (v: T) => boolean) {
	for (let i = 0; i < 100; i++) {
		const v = await read();
		if (ok(v)) return v;
		await new Promise((r) => setTimeout(r, 50));
	}
	throw new Error("timed out");
}

describe.skipIf(!url)("Issue comments (Postgres)", () => {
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

	it("ensures one conversation per Issue and creates nothing when reading", async () => {
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Discuss",
		});

		// reading an Issue with no comments creates nothing
		expect(
			await conversations.listIssueComments(
				"user",
				"viewer",
				workspaceId,
				issue.id,
			),
		).toMatchObject({
			conversationId: null,
			executions: [],
			comments: [],
		});
		expect(
			await db
				.select()
				.from(schema.conversation)
				.where(eq(schema.conversation.issueId, issue.id)),
		).toHaveLength(0);

		// ensuring twice reuses the one conversation
		const first = await conversations.ensureIssueConversation(
			"ada",
			workspaceId,
			issue.id,
		);
		const second = await conversations.ensureIssueConversation(
			"ada",
			workspaceId,
			issue.id,
		);
		expect(second).toBe(first);
		const rows = await db
			.select()
			.from(schema.conversation)
			.where(
				and(
					eq(schema.conversation.issueId, issue.id),
					isNull(schema.conversation.parentId),
				),
			);
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({ id: first, workspaceId });

		// a Viewer may not ensure one; a non-Member reads as missing
		await expect(
			conversations.ensureIssueConversation("viewer", workspaceId, issue.id),
		).rejects.toMatchObject({ code: "forbidden" });
		await expect(
			conversations.ensureIssueConversation("other", workspaceId, issue.id),
		).rejects.toMatchObject({ code: "not_found" });
	});

	it("returns only user and Agent comments, never tool results or notifications", async () => {
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Discuss",
		});
		const conversationId = await conversations.ensureIssueConversation(
			"ada",
			workspaceId,
			issue.id,
		);
		const comment = await conversations.sendIssueComment(
			"user",
			"ada",
			workspaceId,
			issue.id,
			{ text: "a comment" },
		);
		// a Run's tool result, and a Notification, carry no author and are not comments
		const [tool] = await db
			.insert(schema.message)
			.values({
				conversationId,
				message: {
					role: "toolResult",
					toolCallId: "call-1",
					toolName: "read",
					content: [{ type: "text", text: "raw tool output" }],
					isError: false,
					timestamp: Date.now(),
				},
				model: "faux/faux-1",
				thinkingLevel: "off",
			})
			.returning({ id: schema.message.id });
		const [notification] = await db
			.insert(schema.message)
			.values({
				conversationId,
				message: {
					role: "user",
					content: "Subagent finished",
					timestamp: Date.now(),
				},
				model: "faux/faux-1",
				thinkingLevel: "off",
			})
			.returning({ id: schema.message.id });

		const page = await conversations.listIssueComments(
			"user",
			"viewer",
			workspaceId,
			issue.id,
		);
		expect(page.comments.map((c) => c.id)).toEqual([comment.id]);
		expect(page.comments[0]).toMatchObject({
			authorKind: "user",
			authorId: "ada",
			text: "a comment",
		});

		// neither is a reply target
		for (const replyToId of [tool.id, notification.id])
			await expect(
				conversations.sendIssueComment("user", "ada", workspaceId, issue.id, {
					text: "reply",
					replyToId,
				}),
			).rejects.toMatchObject({ code: "reply_not_found" });
	});

	it("posts and lists comments newest-first with authors, mentions, attachments and replyToId", async () => {
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Discuss",
		});
		const conversationId = await conversations.ensureIssueConversation(
			"ada",
			workspaceId,
			issue.id,
		);
		const upload = await conversations.upload(
			"ada",
			conversationId,
			"report.txt",
			stream("hello"),
		);
		const first = await conversations.sendIssueComment(
			"user",
			"ada",
			workspaceId,
			issue.id,
			{
				text: "first @owner",
				mentions: [{ actorKind: "user", actorId: "owner" }],
				attachments: [upload?.name as string],
			},
		);
		expect(first.conversationId).toBe(conversationId);
		expect(typeof first.id).toBe("number");
		const reply = await conversations.sendIssueComment(
			"user",
			"owner",
			workspaceId,
			issue.id,
			{ text: "a reply", replyToId: first.id },
		);
		expect(reply.id).toBeGreaterThan(first.id as number);

		const page = await conversations.listIssueComments(
			"user",
			"viewer",
			workspaceId,
			issue.id,
		);
		expect(page.conversationId).toBe(conversationId);
		expect(page.comments.map((c) => c.id)).toEqual([reply.id, first.id]);
		expect(page.comments[1].text).toContain("first @owner");
		expect(page.comments[0]).toMatchObject({
			authorKind: "user",
			authorId: "owner",
			replyToId: first.id,
			mentions: [],
			attachments: [],
		});
		expect(page.comments[1]).toMatchObject({
			id: first.id,
			authorKind: "user",
			authorId: "ada",
			replyToId: null,
			mentions: [{ actorKind: "user", actorId: "owner" }],
			attachments: [
				expect.objectContaining({
					name: "report.txt",
					path: `/workspace/uploads/${conversationId}/report.txt`,
				}),
			],
		});
		// a Viewer reads but does not write; a non-Member reads as missing
		await expect(
			conversations.sendIssueComment("user", "viewer", workspaceId, issue.id, {
				text: "nope",
			}),
		).rejects.toMatchObject({ code: "forbidden" });
		await expect(
			conversations.listIssueComments("user", "other", workspaceId, issue.id),
		).rejects.toMatchObject({ code: "not_found" });
		await expect(
			conversations.sendIssueComment("user", "other", workspaceId, issue.id, {
				text: "nope",
			}),
		).rejects.toMatchObject({ code: "not_found" });
	});

	it("reads one exact public comment by id, keeps reply relations and refuses missing or mixed reads", async () => {
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Exact reads",
		});
		const root = await conversations.sendIssueComment(
			"user",
			"ada",
			workspaceId,
			issue.id,
			{ text: "same text" },
		);
		const sameText = await conversations.sendIssueComment(
			"user",
			"owner",
			workspaceId,
			issue.id,
			{ text: "same text" },
		);
		const reply = await conversations.sendIssueComment(
			"user",
			"owner",
			workspaceId,
			issue.id,
			{ text: "reply text", replyToId: root.id },
		);
		const otherIssue = await createIssue("user", "owner", workspaceId, {
			title: "Other Issue",
		});
		const otherComment = await conversations.sendIssueComment(
			"user",
			"ada",
			workspaceId,
			otherIssue.id,
			{ text: "elsewhere" },
		);
		// a Viewer may read one exact comment, with its reply relation intact
		const exact = await conversations.listIssueComments(
			"user",
			"viewer",
			workspaceId,
			issue.id,
			{ commentId: reply.id },
		);
		expect(exact.comments).toHaveLength(1);
		expect(exact.next).toBeUndefined();
		expect(exact.comments[0]).toMatchObject({
			id: reply.id,
			authorKind: "user",
			authorId: "owner",
			text: "reply text",
			replyToId: root.id,
		});
		// same-text comments stay distinct by id
		const exactRoot = await conversations.listIssueComments(
			"user",
			"viewer",
			workspaceId,
			issue.id,
			{ commentId: root.id },
		);
		expect(exactRoot.comments).toHaveLength(1);
		expect(exactRoot.comments[0]).toMatchObject({
			id: root.id,
			authorId: "ada",
			text: "same text",
			replyToId: null,
		});
		expect(exactRoot.comments[0].id).not.toBe(sameText.id);

		// mixing an exact id with a cursor is refused clearly
		await expect(
			conversations.listIssueComments("user", "viewer", workspaceId, issue.id, {
				commentId: reply.id,
				cursor: String(reply.id),
			}),
		).rejects.toMatchObject({ code: "invalid" });
		// another Issue's comment and an unknown id are unavailable, not looked up by text
		await expect(
			conversations.listIssueComments("user", "viewer", workspaceId, issue.id, {
				commentId: otherComment.id,
			}),
		).rejects.toMatchObject({ code: "not_found" });
		await expect(
			conversations.listIssueComments("user", "viewer", workspaceId, issue.id, {
				commentId: otherComment.id + 10_000,
			}),
		).rejects.toMatchObject({ code: "not_found" });
		// a deleted original is unavailable rather than replaced by the same-text comment
		expect(sameText.id).not.toBe(root.id);
		await db.delete(schema.message).where(eq(schema.message.id, root.id));
		await expect(
			conversations.listIssueComments("user", "viewer", workspaceId, issue.id, {
				commentId: root.id,
			}),
		).rejects.toMatchObject({ code: "not_found" });
		const orphaned = await conversations.listIssueComments(
			"user",
			"viewer",
			workspaceId,
			issue.id,
			{ commentId: reply.id },
		);
		expect(orphaned.comments[0]).toMatchObject({
			id: reply.id,
			text: "reply text",
			replyToId: null,
		});
		// non-Members find nothing, and exact reads create no execution
		await expect(
			conversations.listIssueComments("user", "other", workspaceId, issue.id, {
				commentId: reply.id,
			}),
		).rejects.toMatchObject({ code: "not_found" });
		const executions = await db
			.select({ id: schema.conversation.id })
			.from(schema.conversation)
			.where(
				and(
					eq(schema.conversation.issueId, issue.id),
					eq(schema.conversation.purpose, "issue_execution"),
				),
			);
		expect(executions).toEqual([]);
	});

	it("keeps full Deliverable text on the default comment page and omits it in bounded tool reads", async () => {
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Deliverables",
		});
		const sharedId = await conversations.ensureIssueConversation(
			"ada",
			workspaceId,
			issue.id,
		);
		await conversations.upload(
			"ada",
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
					content: [{ type: "text", text: "full delivery text" }],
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
			})
			.returning();
		await db.insert(schema.issueDeliverable).values({
			workspaceId,
			issueId: issue.id,
			agentId: "other",
			conversationId: sharedId,
			publicMessageId: publicMessage.id,
			deliveryKey: "delivery-full",
			links: [],
		});
		const full = await conversations.listIssueComments(
			"user",
			"viewer",
			workspaceId,
			issue.id,
		);
		expect(full.deliverables).toHaveLength(1);
		expect(full.deliverables[0]).toMatchObject({
			text: "full delivery text",
			attachments: [expect.objectContaining({ name: "report.txt" })],
		});
		const bounded = await conversations.listIssueComments(
			"user",
			"viewer",
			workspaceId,
			issue.id,
			{ boundedDeliverables: true },
		);
		expect(bounded.deliverables).toHaveLength(1);
		expect(bounded.deliverables[0]).toMatchObject({
			text: "",
			attachments: [],
		});
		expect(JSON.stringify(bounded.deliverables)).not.toContain(
			"full delivery text",
		);
	});

	it("keeps an archived Workspace's Issue comments readable and refuses writes", async () => {
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Archived",
		});
		stopWorker = await conversations.serveRuns(async (run) => {
			await run.save(fauxAssistantMessage("ok"));
			await run.finish();
		});
		const handed = await commentToAgents(conversations, {
			actorId: "owner",
			workspaceId,
			issueId: issue.id,
			submissionId: "archived-start",
			instruction: "Start",
			agentIds: ["plain"],
		});
		await waitFor(
			() => conversations.get("owner", handed.executions[0].conversationId),
			(view) => view?.status === "idle" && view.messages.length >= 2,
		);
		const comment = await conversations.sendIssueComment(
			"user",
			"ada",
			workspaceId,
			issue.id,
			{ text: "before archive" },
		);
		await archiveWorkspace("owner", workspaceId);

		const page = await conversations.listIssueComments(
			"user",
			"viewer",
			workspaceId,
			issue.id,
		);
		// archiving invalidates the execution root; the shared comments stay readable
		expect(page).toMatchObject({
			conversationId: comment.conversationId,
			executions: [],
		});
		expect(page.comments).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					id: comment.id,
					authorKind: "user",
					authorId: "ada",
					text: "before archive",
				}),
			]),
		);
		await expect(
			conversations.sendIssueComment("user", "ada", workspaceId, issue.id, {
				text: "nope",
			}),
		).rejects.toMatchObject({ code: "archived" });
		await expect(
			commentToAgents(conversations, {
				actorId: "owner",
				workspaceId,
				issueId: issue.id,
				submissionId: "archived-again",
				instruction: "no",
				agentIds: ["plain"],
			}),
		).rejects.toMatchObject({ code: "archived" });
		await expect(
			conversations.ensureIssueConversation("ada", workspaceId, issue.id),
		).rejects.toMatchObject({ code: "archived" });
	});

	it("refuses a reply to a reply and pages newest-first", async () => {
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Discuss",
		});
		const root = await conversations.sendIssueComment(
			"user",
			"ada",
			workspaceId,
			issue.id,
			{ text: "root" },
		);
		const reply = await conversations.sendIssueComment(
			"user",
			"owner",
			workspaceId,
			issue.id,
			{ text: "reply", replyToId: root.id },
		);
		await expect(
			conversations.sendIssueComment("user", "ada", workspaceId, issue.id, {
				text: "reply to reply",
				replyToId: reply.id,
			}),
		).rejects.toMatchObject({ code: "reply_depth" });
		// a replyToId from another Issue's conversation is not this conversation's
		const otherIssue = await createIssue("user", "owner", workspaceId, {
			title: "Other",
		});
		const other = await conversations.sendIssueComment(
			"user",
			"ada",
			workspaceId,
			otherIssue.id,
			{ text: "elsewhere" },
		);
		await expect(
			conversations.sendIssueComment("user", "ada", workspaceId, issue.id, {
				text: "wrong thread",
				replyToId: other.id,
			}),
		).rejects.toMatchObject({ code: "reply_not_found" });

		const third = await conversations.sendIssueComment(
			"user",
			"ada",
			workspaceId,
			issue.id,
			{ text: "third" },
		);
		const page = await conversations.listIssueComments(
			"user",
			"ada",
			workspaceId,
			issue.id,
			{ limit: 2 },
		);
		expect(page.comments.map((c) => c.id)).toEqual([third.id, reply.id]);
		expect(page.next).toBeTruthy();
		const rest = await conversations.listIssueComments(
			"user",
			"ada",
			workspaceId,
			issue.id,
			{ cursor: page.next, limit: 2 },
		);
		expect(rest.comments.map((c) => c.id)).toEqual([root.id]);
	});

	it("separates shared comments from each Agent's execution root and keeps history on reassignment", async () => {
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Work",
		});
		const comment = await conversations.sendIssueComment(
			"user",
			"ada",
			workspaceId,
			issue.id,
			{ text: "before" },
		);
		const first = await commentToAgents(conversations, {
			actorId: "owner",
			workspaceId,
			issueId: issue.id,
			submissionId: "separate-first",
			instruction: "first agent",
			agentIds: ["plain"],
		});
		const assigned = {
			conversationId: first.executions[0].conversationId,
			commentConversationId: first.commentConversationId,
		};
		// the comment's conversationId is the shared root; the execution root is a different row
		expect(assigned.commentConversationId).toBe(comment.conversationId);
		expect(assigned.conversationId).not.toBe(comment.conversationId);
		let page = await conversations.listIssueComments(
			"user",
			"ada",
			workspaceId,
			issue.id,
		);
		expect(page.conversationId).toBe(comment.conversationId);
		expect(page.executions).toEqual([
			expect.objectContaining({
				agentId: "plain",
				name: "plain",
				conversationId: assigned.conversationId,
			}),
		]);

		// mentioning another Agent keeps the first execution root and existing comments
		const second = await commentToAgents(conversations, {
			actorId: "owner",
			workspaceId,
			issueId: issue.id,
			submissionId: "separate-second",
			instruction: "second agent",
			agentIds: ["other"],
		});
		const reassigned = {
			conversationId: second.executions[0].conversationId,
			commentConversationId: second.commentConversationId,
		};
		expect(reassigned.conversationId).not.toBe(assigned.conversationId);
		expect(reassigned.commentConversationId).toBe(comment.conversationId);
		page = await conversations.listIssueComments(
			"user",
			"ada",
			workspaceId,
			issue.id,
		);
		expect(page.executions.map((e) => e.agentId).sort()).toEqual([
			"other",
			"plain",
		]);
		expect(page.comments).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					authorKind: "user",
					authorId: "ada",
					text: "before",
				}),
			]),
		);
		const roots = await db
			.select({
				id: schema.conversation.id,
				purpose: schema.conversation.purpose,
				agentId: schema.conversation.agentId,
				userId: schema.conversation.userId,
				revokedAt: schema.conversation.revokedAt,
			})
			.from(schema.conversation)
			.where(eq(schema.conversation.issueId, issue.id));
		expect(roots).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					id: comment.conversationId,
					purpose: "issue_comments",
					agentId: null,
				}),
				expect.objectContaining({
					id: assigned.conversationId,
					purpose: "issue_execution",
					agentId: "plain",
					userId: "owner",
					revokedAt: null,
				}),
				expect.objectContaining({
					id: reassigned.conversationId,
					purpose: "issue_execution",
					agentId: "other",
					userId: "owner",
					revokedAt: null,
				}),
			]),
		);

		// a non-Member is refused, and so is a non-pickable Agent
		await expect(
			commentToAgents(conversations, {
				actorId: "ada",
				workspaceId,
				issueId: issue.id,
				submissionId: "stranger",
				instruction: "no",
				agentIds: ["stranger"],
			}),
		).rejects.toMatchObject({ code: "agent_not_pickable" });
		await expect(
			commentToAgents(conversations, {
				actorId: "ada",
				workspaceId,
				issueId: issue.id,
				submissionId: "retired",
				instruction: "no",
				agentIds: ["retired"],
			}),
		).rejects.toMatchObject({ code: "agent_not_pickable" });
	});

	it("wakes the assigned Agent on an @agent comment and lets a plain comment wait", async () => {
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Work",
		});
		const seen: RunHandle[] = [];
		stopWorker = await conversations.serveRuns(async (run) => {
			seen.push(run);
			await run.save(fauxAssistantMessage("reply"));
			await run.finish();
		});
		const handed = await commentToAgents(conversations, {
			actorId: "owner",
			workspaceId,
			issueId: issue.id,
			submissionId: "wake-on-mention",
			instruction: "Start",
			agentIds: ["plain"],
		});
		const assigned = {
			conversationId: handed.executions[0].conversationId,
			commentConversationId: handed.commentConversationId,
		};
		await waitFor(
			() =>
				conversations.listIssueComments("user", "ada", workspaceId, issue.id),
			(p) => p.comments.some((c) => c.authorKind === "agent"),
		);
		seen.length = 0;
		// a comment that does not mention the Agent starts no Run
		await conversations.sendIssueComment("user", "ada", workspaceId, issue.id, {
			text: "just a comment",
		});
		await new Promise((r) => setTimeout(r, 200));
		expect(seen).toHaveLength(0);

		// @agent wakes the assigned Agent
		await conversations.sendIssueComment("user", "ada", workspaceId, issue.id, {
			text: "@plain please look",
			mentions: [{ actorKind: "agent", actorId: "plain" }],
		});
		const page = await waitFor(
			() =>
				conversations.listIssueComments("user", "ada", workspaceId, issue.id),
			(p) => p.comments.filter((c) => c.authorKind === "agent").length === 2,
		);
		expect(seen).toHaveLength(1);
		expect(seen[0].conversationId).toBe(assigned.conversationId);
		expect(page.comments[0]).toMatchObject({
			authorKind: "agent",
			authorId: "plain",
			text: "reply",
			sourceConversationId: assigned.conversationId,
			// the web reads the Agent's content (Questions, tool calls) from the raw pi message
			message: {
				role: "assistant",
				content: [{ type: "text", text: "reply" }],
			},
		});
	}, 15_000);

	it("carries a reply target through the inbox while a Run is going", async () => {
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Work",
		});
		const root = await conversations.sendIssueComment(
			"user",
			"ada",
			workspaceId,
			issue.id,
			{ text: "root" },
		);
		let release: () => void = () => {};
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		let started: () => void = () => {};
		const begun = new Promise<void>((resolve) => {
			started = resolve;
		});
		stopWorker = await conversations.serveRuns(async (run) => {
			started();
			await gate;
			await run.deliver();
			await run.save(fauxAssistantMessage("done"));
			await run.finish();
		});
		const handed = await commentToAgents(conversations, {
			actorId: "ada",
			workspaceId,
			issueId: issue.id,
			submissionId: "reply-target-running",
			instruction: "@plain go",
			agentIds: ["plain"],
		});
		const assigned = { conversationId: handed.executions[0].conversationId };
		await begun;
		// while the Run goes, the public comment is written once and its target waits in the execution inbox
		const staged = await conversations.sendIssueComment(
			"user",
			"owner",
			workspaceId,
			issue.id,
			{ text: "while running", replyToId: root.id },
		);
		expect(typeof staged.id).toBe("number");
		const during = await conversations.listIssueComments(
			"user",
			"ada",
			workspaceId,
			issue.id,
		);
		expect(
			during.comments.filter((c) => c.text === "while running"),
		).toMatchObject([
			{
				id: staged.id,
				replyToId: root.id,
				authorKind: "user",
				authorId: "owner",
			},
		]);
		release();
		await waitFor(
			() => conversations.get("owner", assigned.conversationId),
			(v) => v?.status === "idle" && v.messages.length >= 2,
		);
		const page = await conversations.listIssueComments(
			"user",
			"ada",
			workspaceId,
			issue.id,
		);
		expect(
			page.comments.filter((c) => c.text === "while running"),
		).toHaveLength(1);
	}, 15_000);

	it("publishes the comment instruction and starts its Agent", async () => {
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Start work",
		});
		const seen: RunHandle[] = [];
		stopWorker = await conversations.serveRuns(async (run) => {
			seen.push(run);
			await run.save(fauxAssistantMessage("on it"));
			await run.finish();
		});
		const handed = await commentToAgents(conversations, {
			actorId: "owner",
			workspaceId,
			issueId: issue.id,
			submissionId: "start-work",
			instruction: "Start work",
			agentIds: ["plain"],
		});
		expect(handed.executions).toHaveLength(1);
		const page = await waitFor(
			() =>
				conversations.listIssueComments("user", "owner", workspaceId, issue.id),
			(p) => p.comments.some((c) => c.authorKind === "agent"),
		);
		const instruction = page.comments.find(
			(c) => c.authorKind === "user" && c.text === "Start work",
		);
		expect(instruction).toMatchObject({
			authorKind: "user",
			authorId: "owner",
			text: "Start work",
		});
		expect(seen[0].transcript.messages.at(-1)?.issueCommentOrigin).toEqual({
			workspaceId,
			issueId: issue.id,
			authorKind: "user",
			authorId: "owner",
			publicMessageId: instruction?.id,
			publicReplyToId: null,
		});
		expect(seen).toHaveLength(1);
	}, 15_000);

	it("does not load Deliverable public messages on a bounded comment page that excludes them", async () => {
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Bounded deliverables",
		});
		const sharedId = await conversations.ensureIssueConversation(
			"ada",
			workspaceId,
			issue.id,
		);
		const [publicMessage] = await db
			.insert(schema.message)
			.values({
				conversationId: sharedId,
				authorKind: "agent",
				authorId: "other",
				message: {
					role: "assistant",
					content: [{ type: "text", text: "large deliverable body" }],
					stopReason: "stop",
					timestamp: Date.now(),
				},
				model: "faux/faux-1",
				thinkingLevel: "off",
			})
			.returning();
		await db.insert(schema.issueDeliverable).values({
			workspaceId,
			issueId: issue.id,
			agentId: "other",
			conversationId: sharedId,
			publicMessageId: publicMessage.id,
			deliveryKey: "delivery-old",
			links: [],
		});
		for (let i = 1; i <= 25; i++)
			await conversations.sendIssueComment(
				"user",
				"ada",
				workspaceId,
				issue.id,
				{ text: `newer-${String(i).padStart(2, "0")}` },
			);

		const original = db.$client.query.bind(db.$client);
		const queries: { text: string; params: unknown[] }[] = [];
		const spy = vi.spyOn(db.$client, "query").mockImplementation(((
			config: unknown,
			params?: unknown[],
		) => {
			queries.push({
				text:
					typeof config === "string"
						? config
						: ((config as { text?: string }).text ?? ""),
				params: Array.isArray(params) ? params : [],
			});
			return (original as (...args: unknown[]) => unknown)(config, params);
		}) as never);
		try {
			const bounded = await conversations.listIssueComments(
				"user",
				"viewer",
				workspaceId,
				issue.id,
				{ boundedDeliverables: true, limit: 20 },
			);
			expect(bounded.comments).toHaveLength(20);
			expect(bounded.comments.some((c) => c.id === publicMessage.id)).toBe(
				false,
			);
			expect(bounded.deliverables).toHaveLength(1);
			expect(bounded.deliverables[0]).toMatchObject({
				text: "",
				attachments: [],
			});
		} finally {
			spy.mockRestore();
		}
		expect(
			queries.filter(
				(q) =>
					q.text.includes('from "message"') &&
					q.params.includes(publicMessage.id),
			),
		).toEqual([]);
	});

	it("keeps comment submission ids idempotent per Issue", async () => {
		const workspaceId = await workspace();
		const issueA = await createIssue("user", "owner", workspaceId, {
			title: "First Issue",
		});
		const issueB = await createIssue("user", "owner", workspaceId, {
			title: "Second Issue",
		});
		const first = await conversations.sendIssueComment(
			"user",
			"ada",
			workspaceId,
			issueA.id,
			{ submissionId: "shared-draft", text: "on A" },
		);
		const second = await conversations.sendIssueComment(
			"user",
			"ada",
			workspaceId,
			issueB.id,
			{ submissionId: "shared-draft", text: "on B" },
		);
		expect(second.id).not.toBe(first.id);
		expect(second.conversationId).not.toBe(first.conversationId);

		const replayA = await conversations.sendIssueComment(
			"user",
			"ada",
			workspaceId,
			issueA.id,
			{ submissionId: "shared-draft", text: "on A" },
		);
		expect(replayA).toEqual(first);
		const replayB = await conversations.sendIssueComment(
			"user",
			"ada",
			workspaceId,
			issueB.id,
			{ submissionId: "shared-draft", text: "on B" },
		);
		expect(replayB).toEqual(second);
		const pageA = await conversations.listIssueComments(
			"user",
			"viewer",
			workspaceId,
			issueA.id,
		);
		expect(pageA.comments.map((c) => c.text)).toEqual(["on A"]);
		const pageB = await conversations.listIssueComments(
			"user",
			"viewer",
			workspaceId,
			issueB.id,
		);
		expect(pageB.comments.map((c) => c.text)).toEqual(["on B"]);
	});

	it("revokes an Agent Member's execution roots for good, keeping its history", async () => {
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Work",
		});
		await conversations.sendIssueComment("user", "ada", workspaceId, issue.id, {
			text: "before",
		});
		stopWorker = await conversations.serveRuns(async (run) => {
			await run.save(fauxAssistantMessage("ok"));
			await run.finish();
		});
		const handed = await commentToAgents(conversations, {
			actorId: "owner",
			workspaceId,
			issueId: issue.id,
			submissionId: "revoke-root",
			instruction: "Work",
			agentIds: ["plain"],
		});
		const assigned = { conversationId: handed.executions[0].conversationId };
		await waitFor(
			() => conversations.get("owner", assigned.conversationId),
			(view) => view?.status === "idle" && view.messages.length >= 2,
		);
		expect(await conversations.detachAgent(workspaceId, "plain")).toBe(1);
		const [row] = await db
			.select({
				agentId: schema.conversation.agentId,
				revokedAt: schema.conversation.revokedAt,
			})
			.from(schema.conversation)
			.where(eq(schema.conversation.id, assigned.conversationId));
		expect(row.agentId).toBe("plain");
		expect(row.revokedAt).not.toBeNull();
		// the comments stay and the Agent no longer shows; detaching again finds nothing
		const page = await conversations.listIssueComments(
			"user",
			"ada",
			workspaceId,
			issue.id,
		);
		expect(page.executions).toEqual([]);
		expect(page.comments.some((c) => c.text === "before")).toBe(true);
		expect(await conversations.detachAgent(workspaceId, "plain")).toBe(0);
	});
});
