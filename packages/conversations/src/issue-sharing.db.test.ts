import type { AgentDefinition } from "@orqestra/agents";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Snapshots } from "./index.ts";

// Needs a migrated, throwaway Postgres: TEST_DATABASE_URL is wiped before every test
const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;
const { db } = await import("@orqestra/db");
const schema = await import("@orqestra/db/schema");
const { and, eq, sql } = await import("drizzle-orm");
const { createConversations, DEFAULT_LIMITS } = await import("./index.ts");
const { noMcpServerDeletes } = await import("./testing.ts");
const { memoryStore } = await import("@orqestra/db/store");
const { memoryOrrery } = await import("@orqestra/integrations/testing");
const {
	addAgentMember,
	addUserMember,
	createIssue,
	createWorkspace,
	getIssue,
} = await import("@orqestra/workspaces");

const agent = (id: string): AgentDefinition => ({
	id,
	name: id,
	description: "test Agent",
	instructions: "",
	default: id === "plain",
	pickable: true,
	toolPolicy: { builtin: [], mcp: [], skills: [], personal: false },
});
const config = {
	agents: [agent("plain")],
	models: [],
	defaultAgent: agent("plain"),
	skills: {},
	tools: {},
	mcpServers: {},
	limits: { ...DEFAULT_LIMITS },
} as unknown as Snapshots;
const storage = memoryStore();
const conversations = createConversations({
	capabilities: {
		...noMcpServerDeletes,
		current: async () => config,
		skillFiles: async () => [],
	},
	store: storage.store,
});
const sandboxed = createConversations({
	capabilities: {
		...noMcpServerDeletes,
		current: async () =>
			({
				...config,
				sandboxProvider: { url: "http://o", token: "t", cpu: 1, memory: 1 },
			}) as unknown as Snapshots,
		skillFiles: async () => [],
	},
	store: storage.store,
	orrery: () => orrery.client,
});

const addUser = (id: string, email: string) =>
	db
		.insert(schema.user)
		.values({ id, name: id, email, lastActiveAt: new Date() });

const orrery = memoryOrrery();

async function workspace() {
	await addUser("owner", "owner@x.io");
	await addUser("ada", "ada@x.io");
	const workspaceId = await createWorkspace("owner", { name: "Paper" });
	await addUserMember("owner", workspaceId, {
		email: "ada@x.io",
		role: "editor",
	});
	await addAgentMember("owner", workspaceId, {
		agentId: "plain",
		role: "editor",
	});
	return workspaceId;
}

describe.skipIf(!url)("Issue material sharing (Postgres)", () => {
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

	it("shares selected material without an execution and retries without copying or commenting twice", async () => {
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Share target",
		});
		let runs = 0;
		stopWorker = await conversations.serveRuns(async (run) => {
			runs++;
			await run.finish();
		});
		const [personal] = await db
			.insert(schema.conversation)
			.values({
				userId: "ada",
				actorId: "ada",
				title: "Ada private notes",
			})
			.returning({ id: schema.conversation.id });
		const [source] = await db
			.insert(schema.message)
			.values({
				conversationId: personal.id,
				authorKind: "user",
				authorId: "ada",
				message: {
					role: "user",
					content: "DROP THIS intro. KEEP this paragraph. DROP THIS outro.",
				},
				model: "plain/x",
				thinkingLevel: "off",
			})
			.returning({ id: schema.message.id });
		const fileId = crypto.randomUUID();
		const key = `files/${fileId}`;
		await storage.store.put(key, new Blob(["ada file"]).stream());
		await db.insert(schema.libraryFile).values({
			id: fileId,
			userId: "ada",
			workspaceId: null,
			name: "notes.txt",
			size: 8,
			key,
			origin: "upload",
			scope: "library",
			sourceConversationId: personal.id,
		});
		const input = {
			submissionId: "share-slice",
			issueId: issue.id,
			fileIds: [fileId],
			snippets: [
				{
					conversationId: personal.id,
					messageId: source.id,
					text: "KEEP this paragraph.",
				},
			],
			links: [{ url: "https://example.com/ref", title: "Reference" }],
		};
		const first = await conversations.shareIssueMaterial(
			"ada",
			workspaceId,
			input,
		);
		expect(first.issueId).toBe(issue.id);
		expect(runs).toBe(0);
		const detail = await getIssue("user", "owner", workspaceId, issue.id);
		expect(detail.executions).toEqual([]);
		expect(detail.links).toEqual([
			expect.objectContaining({
				url: "https://example.com/ref",
				title: "Reference",
			}),
		]);
		const page = await conversations.listIssueComments(
			"user",
			"owner",
			workspaceId,
			issue.id,
		);
		expect(page.executions).toEqual([]);
		expect(page.comments).toHaveLength(1);
		const comment = page.comments[0];
		expect(comment).toMatchObject({ authorKind: "user", authorId: "ada" });
		expect(comment.text).toContain("KEEP this paragraph.");
		expect(comment.text).not.toContain("DROP THIS");
		expect(comment.text).toContain("https://example.com/ref");
		expect(comment.attachments.map((item) => item.name)).toEqual(["notes.txt"]);
		const copies = await db
			.select()
			.from(schema.libraryFile)
			.where(
				and(
					eq(schema.libraryFile.workspaceId, workspaceId),
					eq(schema.libraryFile.name, "notes.txt"),
				),
			);
		expect(copies).toHaveLength(1);
		expect(copies[0].id).not.toBe(fileId);
		const listed = await conversations.listFiles("owner", { workspaceId });
		expect(listed?.files).toEqual([
			expect.objectContaining({ name: "notes.txt", conversation: null }),
		]);
		expect(JSON.stringify(listed)).not.toContain(personal.id);
		expect(JSON.stringify(listed)).not.toContain("Ada private notes");
		const opened = await conversations.openFile(
			"owner",
			page.conversationId as string,
			"notes.txt",
		);
		expect("file" in opened && opened.file.name).toBe("notes.txt");

		const retried = await conversations.shareIssueMaterial(
			"ada",
			workspaceId,
			input,
		);
		expect(retried).toEqual(first);
		expect(
			(
				await conversations.listIssueComments(
					"user",
					"owner",
					workspaceId,
					issue.id,
				)
			).comments,
		).toHaveLength(1);
		expect(
			await db
				.select()
				.from(schema.libraryFile)
				.where(eq(schema.libraryFile.workspaceId, workspaceId)),
		).toHaveLength(1);
		expect(runs).toBe(0);
	}, 20_000);

	it("replays a committed share when its source material is gone", async () => {
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Replay target",
		});
		const [personal] = await db
			.insert(schema.conversation)
			.values({ userId: "ada", actorId: "ada" })
			.returning({ id: schema.conversation.id });
		const [source] = await db
			.insert(schema.message)
			.values({
				conversationId: personal.id,
				authorKind: "user",
				authorId: "ada",
				message: { role: "user", content: "KEEP this snippet." },
				model: "plain/x",
				thinkingLevel: "off",
			})
			.returning({ id: schema.message.id });
		const input = {
			submissionId: "share-replay-gone",
			issueId: issue.id,
			snippets: [
				{
					conversationId: personal.id,
					messageId: source.id,
					text: "KEEP this snippet.",
				},
			],
		};
		const first = await conversations.shareIssueMaterial(
			"ada",
			workspaceId,
			input,
		);
		await db
			.delete(schema.conversation)
			.where(eq(schema.conversation.id, personal.id));

		const retried = await conversations.shareIssueMaterial(
			"ada",
			workspaceId,
			input,
		);
		expect(retried).toEqual(first);
		expect(
			(
				await conversations.listIssueComments(
					"user",
					"owner",
					workspaceId,
					issue.id,
				)
			).comments,
		).toHaveLength(1);
	}, 20_000);

	it("turns two concurrent submissions with one submission id into one comment and one copy", async () => {
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Concurrent share",
		});
		const fileId = crypto.randomUUID();
		const key = `files/${fileId}`;
		await storage.store.put(key, new Blob(["ada file"]).stream());
		await db.insert(schema.libraryFile).values({
			id: fileId,
			userId: "ada",
			workspaceId: null,
			name: "concurrent.txt",
			size: 8,
			key,
			origin: "upload",
			scope: "library",
		});
		const input = {
			submissionId: "share-concurrent",
			issueId: issue.id,
			fileIds: [fileId],
			links: [{ url: "https://example.com/concurrent", title: "Concurrent" }],
		};

		const [first, second] = await Promise.all([
			conversations.shareIssueMaterial("ada", workspaceId, input),
			conversations.shareIssueMaterial("ada", workspaceId, input),
		]);
		expect(second).toEqual(first);
		expect(
			(
				await conversations.listIssueComments(
					"user",
					"owner",
					workspaceId,
					issue.id,
				)
			).comments,
		).toHaveLength(1);
		expect(
			await db
				.select()
				.from(schema.libraryFile)
				.where(eq(schema.libraryFile.workspaceId, workspaceId)),
		).toHaveLength(1);
	}, 20_000);

	it("references only existing restricted Sandbox files and refuses paths outside the Workspace", async () => {
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Sandbox share",
		});
		const sandbox = await orrery.client.createSandbox({ cpu: 1, memory: 1 });
		await orrery.client.getSandbox(sandbox.id, { waitFor: "ready" });
		await orrery.client.writeFile(
			sandbox.id,
			"out/data.csv",
			new TextEncoder().encode("a,b\n1,2\n"),
		);
		await db
			.update(schema.workspace)
			.set({ sandboxId: sandbox.id })
			.where(eq(schema.workspace.id, workspaceId));
		for (const [path, code] of [
			["/etc/passwd", "invalid_path"],
			["/workspace/../etc/passwd", "invalid_path"],
			["../etc/passwd", "invalid_path"],
			["/workspace/missing.txt", "not_found"],
		] as const) {
			await expect(
				sandboxed.shareIssueMaterial("ada", workspaceId, {
					submissionId: `bad-path-${path}`,
					issueId: issue.id,
					sandboxPaths: [path],
				}),
			).rejects.toMatchObject({ field: "sandboxPaths", code });
		}
		const shared = await sandboxed.shareIssueMaterial("ada", workspaceId, {
			submissionId: "sandbox-share",
			issueId: issue.id,
			sandboxPaths: ["/workspace/out/data.csv"],
		});
		expect(shared.issueId).toBe(issue.id);
		const page = await sandboxed.listIssueComments(
			"user",
			"owner",
			workspaceId,
			issue.id,
		);
		expect(page.executions).toEqual([]);
		expect(page.comments).toHaveLength(1);
		expect(page.comments[0].text).toContain("/workspace/out/data.csv");
		expect(page.comments[0].text).not.toContain("/etc/passwd");
	}, 20_000);

	it("keeps historical handoff records, attachments, links, authors and deep links readable", async () => {
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "History",
		});
		const [sharedRoot] = await db
			.insert(schema.conversation)
			.values({
				userId: "ada",
				actorId: "ada",
				workspaceId,
				issueId: issue.id,
				purpose: "issue_comments",
			})
			.returning({ id: schema.conversation.id });
		const oldFileId = crypto.randomUUID();
		const oldKey = `files/${oldFileId}`;
		await storage.store.put(oldKey, new Blob(["old attachment"]).stream());
		await db.insert(schema.libraryFile).values({
			id: oldFileId,
			userId: "ada",
			workspaceId,
			name: "old.txt",
			size: 14,
			key: oldKey,
			origin: "upload",
			scope: "library",
		});
		const [oldMessage] = await db
			.insert(schema.message)
			.values({
				conversationId: sharedRoot.id,
				authorKind: "user",
				authorId: "ada",
				message: {
					role: "user",
					content: "Historical instruction",
					attachments: [
						{
							name: "old.txt",
							path: `/workspace/uploads/${sharedRoot.id}/old.txt`,
							fileId: oldFileId,
						},
					],
					handoff: {
						submissionId: "historical",
						targets: ["plain"],
						files: [{ sourceId: oldFileId, fileId: oldFileId }],
					},
					timestamp: 1,
				},
				model: "plain/x",
				thinkingLevel: "off",
			})
			.returning({ id: schema.message.id });
		await db.insert(schema.attachment).values({
			conversationId: sharedRoot.id,
			fileId: oldFileId,
			name: "old.txt",
			messageId: oldMessage.id,
		});
		const [oldLink] = await db
			.insert(schema.link)
			.values({
				workspaceId,
				subjectKind: "issue",
				subjectId: issue.id,
				url: "https://example.com/old",
				title: "Old link",
				createdByKind: "user",
				createdById: "ada",
			})
			.returning({ id: schema.link.id });
		const oldResult = {
			issueId: issue.id,
			commentConversationId: sharedRoot.id,
			commentId: oldMessage.id,
			executions: [],
		};
		await db.insert(schema.issueHandoff).values({
			workspaceId,
			issueId: issue.id,
			submissionId: "historical",
			actorKind: "user",
			actorId: "ada",
			commentConversationId: sharedRoot.id,
			instructionMessageId: oldMessage.id,
			result: oldResult,
		});

		await conversations.shareIssueMaterial("ada", workspaceId, {
			submissionId: "new-share",
			issueId: issue.id,
			links: [{ url: "https://example.com/new", title: "New link" }],
		});

		const page = await conversations.listIssueComments(
			"user",
			"owner",
			workspaceId,
			issue.id,
		);
		const historical = page.comments.find(
			(comment) => comment.id === oldMessage.id,
		);
		expect(historical).toMatchObject({
			id: oldMessage.id,
			authorKind: "user",
			authorId: "ada",
			text: "Historical instruction",
			sourceConversationId: null,
			sourceMessageId: null,
			attachments: [
				expect.objectContaining({
					name: "old.txt",
					path: `/workspace/uploads/${sharedRoot.id}/old.txt`,
				}),
			],
		});
		expect(page.conversationId).toBe(sharedRoot.id);
		const detail = await getIssue("user", "owner", workspaceId, issue.id);
		expect(detail.links).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					id: oldLink.id,
					url: "https://example.com/old",
					title: "Old link",
					createdByKind: "user",
					createdById: "ada",
				}),
			]),
		);
		expect(detail.activity.some((event) => event.kind === "link_added")).toBe(
			false,
		);
		const file = await conversations.readIssueAttachment(
			"user",
			"owner",
			workspaceId,
			issue.id,
			"old.txt",
		);
		expect(file).toMatchObject({ name: "old.txt", text: "old attachment" });
		const opened = await conversations.openFile(
			"owner",
			sharedRoot.id,
			"old.txt",
		);
		expect("file" in opened && opened.file.name).toBe("old.txt");
		const [handoffRow] = await db
			.select()
			.from(schema.issueHandoff)
			.where(
				and(
					eq(schema.issueHandoff.workspaceId, workspaceId),
					eq(schema.issueHandoff.submissionId, "historical"),
				),
			);
		expect(handoffRow?.instructionMessageId).toBe(oldMessage.id);
	}, 20_000);
});
