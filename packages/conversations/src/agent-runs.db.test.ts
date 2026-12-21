import { beforeEach, describe, expect, it } from "vitest";

// Need a migrated, throwaway Postgres: TEST_DATABASE_URL is wiped before every test
const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;
const { db } = await import("@orqestra/db");
const schema = await import("@orqestra/db/schema");
const { memoryStore } = await import("@orqestra/db/store");
const {
	addAgentMember,
	archiveWorkspace,
	createIssue,
	createWorkspace,
	markDeleting,
} = await import("@orqestra/workspaces");
const { createConversations } = await import("./index.ts");
const { noMcpServerDeletes } = await import("./testing.ts");

const config = {
	agents: [{ id: "faux", name: "Faux Agent" }],
} as never;
const conversations = createConversations({
	capabilities: {
		...noMcpServerDeletes,
		current: async () => config,
		skillFiles: async () => [],
	},
	store: memoryStore().store,
});

describe.skipIf(!url)("Agent runs (Postgres, read-only)", () => {
	beforeEach(async () => {
		await db.execute(
			`truncate workspace, conversation, usage, limits, "user" cascade`,
		);
	});

	async function workspace() {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addAgentMember("owner", workspaceId, {
			agentId: "faux",
			role: "editor",
		});
		return workspaceId;
	}

	/** A top-level Workspace Agent session; its issueId stays null, which the read model allows. */
	async function session(
		workspaceId: string,
		values: Partial<typeof schema.conversation.$inferInsert>,
	) {
		const [row] = await db
			.insert(schema.conversation)
			.values({
				userId: "owner",
				actorId: "owner",
				workspaceId,
				agentId: "faux",
				...values,
			})
			.returning({ id: schema.conversation.id });
		return row.id;
	}

	it("maps existing state to running, waiting, failed and idle and filters by status", async () => {
		const workspaceId = await workspace();
		const running = await session(workspaceId, {
			title: "running",
			status: "running",
		});
		const waiting = await session(workspaceId, {
			title: "waiting",
			awaitingReply: true,
		});
		const failed = await session(workspaceId, {
			title: "failed",
			status: "failed",
			failure: "spending_limit",
		});
		const idle = await session(workspaceId, { title: "idle" });

		const page = await conversations.listAgentRuns("owner", { workspaceId });
		expect(
			page.items.map((row) => ({
				id: row.id,
				status: row.status,
				awaitingReply: row.awaitingReply,
				failure: row.failure,
			})),
		).toEqual(
			expect.arrayContaining([
				{
					id: running,
					status: "running",
					awaitingReply: false,
					failure: null,
				},
				{
					id: waiting,
					status: "waiting",
					awaitingReply: true,
					failure: null,
				},
				{
					id: failed,
					status: "failed",
					awaitingReply: false,
					failure: "spending_limit",
				},
				{
					id: idle,
					status: "idle",
					awaitingReply: false,
					failure: null,
				},
			]),
		);
		expect(page.items).toHaveLength(4);

		for (const [status, id] of [
			["running", running],
			["waiting", waiting],
			["failed", failed],
			["idle", idle],
		] as const) {
			const filtered = await conversations.listAgentRuns("owner", {
				workspaceId,
				status,
			});
			expect(filtered.items.map((row) => row.id)).toEqual([id]);
		}
	});

	it("pages newest first with a limit and opaque cursor", async () => {
		const workspaceId = await workspace();
		const oldest = await session(workspaceId, {
			title: "oldest",
			updatedAt: new Date("2026-01-01T10:00:00Z"),
		});
		const middle = await session(workspaceId, {
			title: "middle",
			updatedAt: new Date("2026-01-01T11:00:00Z"),
		});
		const newest = await session(workspaceId, {
			title: "newest",
			updatedAt: new Date("2026-01-01T12:00:00Z"),
		});

		const first = await conversations.listAgentRuns("owner", {
			workspaceId,
			limit: 2,
		});
		expect(first.items.map((row) => row.id)).toEqual([newest, middle]);
		expect(typeof first.next).toBe("string");
		const second = await conversations.listAgentRuns("owner", {
			workspaceId,
			limit: 2,
			cursor: first.next,
		});
		expect(second.items.map((row) => row.id)).toEqual([oldest]);
		expect(second.next).toBeUndefined();
	});

	it("summarizes sessions per Workspace and Agent with waiting > failed > running > idle and active/total counts", async () => {
		const workspaceId = await workspace();
		await session(workspaceId, { agentId: "faux", status: "running" });
		await session(workspaceId, { agentId: "faux", awaitingReply: true });
		await session(workspaceId, {
			agentId: "faux",
			status: "failed",
			failure: "spending_limit",
		});
		await session(workspaceId, { agentId: "faux" });
		await session(workspaceId, { agentId: "other", status: "failed" });
		await session(workspaceId, { agentId: "other", status: "running" });
		await session(workspaceId, { agentId: "scout", status: "running" });
		await session(workspaceId, { agentId: "scout" });
		await session(workspaceId, { agentId: "quiet" });

		const summaries = await conversations.summarizeAgentRuns("owner");

		expect(summaries).toEqual(
			expect.arrayContaining([
				{
					workspaceId,
					agentId: "faux",
					status: "waiting",
					activeCount: 3,
					totalCount: 4,
				},
				{
					workspaceId,
					agentId: "other",
					status: "failed",
					activeCount: 2,
					totalCount: 2,
				},
				{
					workspaceId,
					agentId: "scout",
					status: "running",
					activeCount: 1,
					totalCount: 2,
				},
				{
					workspaceId,
					agentId: "quiet",
					status: "idle",
					activeCount: 0,
					totalCount: 1,
				},
			]),
		);
	});

	it("aggregates only top-level Workspace Agent sessions the caller may see", async () => {
		const paper = await workspace();
		const parent = await session(paper, { title: "idle parent" });
		await session(paper, {
			title: "waiting session",
			awaitingReply: true,
		});
		await session(paper, {
			title: "subagent",
			parentId: parent,
			status: "running",
		});
		const secret = await createWorkspace("eve", { name: "Secret" });
		await session(secret, {
			title: "not a member",
			userId: "eve",
			actorId: "eve",
			status: "failed",
		});
		const doomed = await workspace();
		await archiveWorkspace("owner", doomed);
		await markDeleting("owner", doomed);
		await session(doomed, {
			title: "deleting workspace",
			status: "running",
		});

		expect(await conversations.summarizeAgentRuns("owner")).toEqual([
			{
				workspaceId: paper,
				agentId: "faux",
				status: "waiting",
				activeCount: 1,
				totalCount: 2,
			},
		]);
	});

	it("counts and prioritizes beyond the first 100 sessions", async () => {
		const workspaceId = await workspace();
		await db.insert(schema.conversation).values(
			Array.from({ length: 101 }, (_, index) => ({
				userId: "owner",
				actorId: "owner",
				workspaceId,
				agentId: "faux",
				title: `idle ${index}`,
				updatedAt: new Date(Date.UTC(2026, 0, 2, 0, 0, index)),
			})),
		);
		await session(workspaceId, {
			title: "older waiting",
			awaitingReply: true,
			updatedAt: new Date("2026-01-01T00:00:00Z"),
		});

		expect(await conversations.summarizeAgentRuns("owner")).toEqual([
			{
				workspaceId,
				agentId: "faux",
				status: "waiting",
				activeCount: 1,
				totalCount: 102,
			},
		]);
		const page = await conversations.listAgentRuns("owner", {
			workspaceId,
			limit: 100,
		});
		expect(page.items).toHaveLength(100);
		expect(page.items.some((row) => row.awaitingReply)).toBe(false);
	});

	it("names the exact pending Question of a waiting Issue execution, not just its Issue", async () => {
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Asked",
		});
		const waiting = await session(workspaceId, {
			issueId: issue.id,
			purpose: "issue_execution",
			humanEnabled: true,
			awaitingReply: true,
		});
		const [question] = await db
			.insert(schema.issueQuestion)
			.values({
				workspaceId,
				issueId: issue.id,
				agentId: "faux",
				conversationId: waiting,
				question: "Which one?",
				status: "pending",
			})
			.returning({ id: schema.issueQuestion.id });

		const page = await conversations.listAgentRuns("owner", {
			workspaceId,
			status: "waiting",
		});
		expect(page.items).toEqual([
			expect.objectContaining({
				id: waiting,
				issueId: issue.id,
				status: "waiting",
				questionId: question.id,
				questionMessageId: null,
			}),
		]);
	});

	it("never returns a title for an Issue execution session", async () => {
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Public issue title",
		});
		const id = await session(workspaceId, {
			issueId: issue.id,
			purpose: "issue_execution",
			humanEnabled: true,
			title: "Private instruction summary",
		});

		const page = await conversations.listAgentRuns("owner", { workspaceId });
		expect(page.items.find((row) => row.id === id)).toMatchObject({
			issueId: issue.id,
			issueTitle: "Public issue title",
			title: null,
		});
	});
});
