import { beforeEach, describe, expect, it } from "vitest";

// Need a migrated, throwaway Postgres: TEST_DATABASE_URL is wiped before every test
const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;
const { db } = await import("@orqestra/db");
const schema = await import("@orqestra/db/schema");
const { memoryStore } = await import("@orqestra/db/store");
const { addAgentMember, archiveProject, createProject, markDeleting } =
	await import("@orqestra/projects");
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
			`truncate project, conversation, usage, limits, "user" cascade`,
		);
	});

	async function project() {
		const projectId = await createProject("owner", { name: "Paper" });
		await addAgentMember("owner", projectId, {
			agentId: "faux",
			role: "editor",
		});
		return projectId;
	}

	async function privateConversation(
		projectId: string,
		values: Partial<typeof schema.conversation.$inferInsert>,
	) {
		const [row] = await db
			.insert(schema.conversation)
			.values({
				userId: "owner",
				actorId: "owner",
				contextProjectId: projectId,
				agentId: "faux",
				...values,
			})
			.returning({ id: schema.conversation.id });
		return row.id;
	}

	it("maps existing state to running, waiting, failed and idle and filters by status", async () => {
		const projectId = await project();
		const running = await privateConversation(projectId, {
			title: "running",
			status: "running",
		});
		const waiting = await privateConversation(projectId, {
			title: "waiting",
			awaitingReply: true,
		});
		const failed = await privateConversation(projectId, {
			title: "failed",
			status: "failed",
			failure: "spending_limit",
		});
		const idle = await privateConversation(projectId, { title: "idle" });

		const page = await conversations.listAgentRuns("owner", { projectId });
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
				projectId,
				status,
			});
			expect(filtered.items.map((row) => row.id)).toEqual([id]);
		}
	});

	it("pages newest first with a limit and opaque cursor", async () => {
		const projectId = await project();
		const oldest = await privateConversation(projectId, {
			title: "oldest",
			updatedAt: new Date("2026-01-01T10:00:00Z"),
		});
		const middle = await privateConversation(projectId, {
			title: "middle",
			updatedAt: new Date("2026-01-01T11:00:00Z"),
		});
		const newest = await privateConversation(projectId, {
			title: "newest",
			updatedAt: new Date("2026-01-01T12:00:00Z"),
		});

		const first = await conversations.listAgentRuns("owner", {
			projectId,
			limit: 2,
		});
		expect(first.items.map((row) => row.id)).toEqual([newest, middle]);
		expect(typeof first.next).toBe("string");
		const second = await conversations.listAgentRuns("owner", {
			projectId,
			limit: 2,
			cursor: first.next,
		});
		expect(second.items.map((row) => row.id)).toEqual([oldest]);
		expect(second.next).toBeUndefined();
	});

	it("summarizes sessions per Project and Agent with waiting > failed > running > idle and active/total counts", async () => {
		const projectId = await project();
		await privateConversation(projectId, {
			agentId: "faux",
			status: "running",
		});
		await privateConversation(projectId, {
			agentId: "faux",
			awaitingReply: true,
		});
		await privateConversation(projectId, {
			agentId: "faux",
			status: "failed",
			failure: "spending_limit",
		});
		await privateConversation(projectId, { agentId: "faux" });
		await privateConversation(projectId, {
			agentId: "other",
			status: "failed",
		});
		await privateConversation(projectId, {
			agentId: "other",
			status: "running",
		});
		await privateConversation(projectId, {
			agentId: "scout",
			status: "running",
		});
		await privateConversation(projectId, { agentId: "scout" });
		await privateConversation(projectId, { agentId: "quiet" });

		const summaries = await conversations.summarizeAgentRuns("owner");

		expect(summaries).toEqual(
			expect.arrayContaining([
				{
					projectId,
					agentId: "faux",
					status: "waiting",
					activeCount: 3,
					totalCount: 4,
				},
				{
					projectId,
					agentId: "other",
					status: "failed",
					activeCount: 2,
					totalCount: 2,
				},
				{
					projectId,
					agentId: "scout",
					status: "running",
					activeCount: 1,
					totalCount: 2,
				},
				{
					projectId,
					agentId: "quiet",
					status: "idle",
					activeCount: 0,
					totalCount: 1,
				},
			]),
		);
	});

	it("aggregates only top-level Project Agent sessions the caller may see", async () => {
		const paper = await project();
		const parent = await privateConversation(paper, { title: "idle parent" });
		await privateConversation(paper, {
			title: "waiting issue session",
			projectId: paper,
			contextProjectId: null,
			awaitingReply: true,
		});
		await privateConversation(paper, {
			title: "subagent",
			parentId: parent,
			status: "running",
		});
		await privateConversation(paper, {
			title: "someone else's private chat",
			userId: "eve",
			actorId: "eve",
			awaitingReply: true,
		});
		const secret = await createProject("eve", { name: "Secret" });
		await privateConversation(secret, {
			title: "not a member",
			projectId: secret,
			contextProjectId: null,
			userId: "owner",
			actorId: "owner",
			status: "failed",
		});
		const doomed = await project();
		await archiveProject("owner", doomed);
		await markDeleting("owner", doomed);
		await privateConversation(doomed, {
			title: "deleting project",
			status: "running",
		});

		expect(await conversations.summarizeAgentRuns("owner")).toEqual([
			{
				projectId: paper,
				agentId: "faux",
				status: "waiting",
				activeCount: 1,
				totalCount: 2,
			},
		]);
	});

	it("counts and prioritizes beyond the first 100 sessions", async () => {
		const projectId = await project();
		await db.insert(schema.conversation).values(
			Array.from({ length: 101 }, (_, index) => ({
				userId: "owner",
				actorId: "owner",
				contextProjectId: projectId,
				agentId: "faux",
				title: `idle ${index}`,
				updatedAt: new Date(Date.UTC(2026, 0, 2, 0, 0, index)),
			})),
		);
		await privateConversation(projectId, {
			title: "older waiting",
			awaitingReply: true,
			updatedAt: new Date("2026-01-01T00:00:00Z"),
		});

		expect(await conversations.summarizeAgentRuns("owner")).toEqual([
			{
				projectId,
				agentId: "faux",
				status: "waiting",
				activeCount: 1,
				totalCount: 102,
			},
		]);
		const page = await conversations.listAgentRuns("owner", {
			projectId,
			limit: 100,
		});
		expect(page.items).toHaveLength(100);
		expect(page.items.some((row) => row.awaitingReply)).toBe(false);
	});
});
