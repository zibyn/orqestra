import {
	createModels,
	fauxAssistantMessage,
	fauxProvider,
	type Message,
} from "@earendil-works/pi-ai";
import type { AgentDefinition } from "@orqestra/agents";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import type { RunHandle, Snapshots } from "./index.ts";

// Needs a migrated, throwaway Postgres: TEST_DATABASE_URL is wiped before every test
const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;
const { db } = await import("@orqestra/db");
const schema = await import("@orqestra/db/schema");
const { and, eq, sql } = await import("drizzle-orm");
const { createConversations, DEFAULT_LIMITS, summarizeUsage } = await import(
	"./index.ts"
);
const { noMcpServerDeletes } = await import("./testing.ts");
const { memoryStore } = await import("@orqestra/db/store");
const { testMemoryService } = await import("@orqestra/memory/testing");
const {
	addAgentMember,
	addLink,
	addUserMember,
	archiveProject,
	createIssue,
	createProject,
	getIssue,
	listActivity,
	listAttention,
	projectAccessChannel,
	removeMember,
} = await import("@orqestra/projects");
const { setSpendingLimit } = await import("./users.ts");
const { default: pg } = await import("pg");

const faux = fauxProvider({ provider: "faux", models: [{ id: "faux-1" }] });
const agent = (id: string): AgentDefinition => ({
	id,
	name: id,
	description: "test Agent",
	instructions: "",
	default: false,
	pickable: true,
	tools: [],
	skills: [],
});
const plain = agent("plain");
const other = agent("other");
const stranger = agent("stranger");
const retired = { ...agent("retired"), pickable: false };
const piModels = createModels();
piModels.setProvider(faux.provider);
const config = {
	agents: [plain, other, stranger, retired],
	models: faux.models,
	streamSimple: piModels.streamSimple.bind(piModels),
	defaultAgent: plain,
	skills: {},
	sandboxProvider: { url: "http://o", token: "t", cpu: 2, memory: 2 ** 31 },
	tools: {},
	mcpServers: {},
	limits: { ...DEFAULT_LIMITS },
	allMcpServers: {},
} as unknown as Snapshots;

const memories = await testMemoryService();
afterAll(() => memories.cleanup());
const conversations = createConversations({
	capabilities: {
		...noMcpServerDeletes,
		current: async () => config,
		skillFiles: async () => [],
	},
	store: memoryStore().store,
	memoryService: memories.service,
});

async function waitFor<T>(read: () => Promise<T>, ok: (v: T) => boolean) {
	for (let i = 0; i < 100; i++) {
		const v = await read();
		if (ok(v)) return v;
		await new Promise((r) => setTimeout(r, 50));
	}
	throw new Error("timed out");
}

/** A User who has signed in at least once, as the email lookup reads them. */
const addUser = (id: string, email: string) =>
	db
		.insert(schema.user)
		.values({ id, name: id, email, lastActiveAt: new Date() });

/** A Project with `owner`, an editor `ada`, and the `plain` Agent Member sponsored by the owner. */
async function project() {
	await addUser("owner", "owner@x.io");
	await addUser("ada", "ada@x.io");
	await addUser("viewer", "viewer@x.io");
	const projectId = await createProject("owner", { name: "Paper" });
	await addUserMember("owner", projectId, {
		email: "ada@x.io",
		role: "editor",
	});
	await addUserMember("owner", projectId, {
		email: "viewer@x.io",
		role: "viewer",
	});
	await addAgentMember("owner", projectId, {
		agentId: "plain",
		role: "editor",
	});
	await addAgentMember("owner", projectId, {
		agentId: "other",
		role: "editor",
	});
	return projectId;
}

describe.skipIf(!url)("Project Threads (Postgres)", () => {
	beforeEach(async () => {
		await db.execute(
			sql`truncate project, conversation, usage, limits, "user" cascade`,
		);
	});

	it("creates a project Thread readable by every Member and records its visibility", async () => {
		const projectId = await project();
		const thread = await conversations.createThread(
			"user",
			"owner",
			projectId,
			{ title: "Kickoff", visibility: "project" },
		);
		expect(thread).toMatchObject({
			title: "Kickoff",
			visibility: "project",
			agentId: null,
		});
		expect(
			await conversations.getThread("user", "ada", projectId, thread.id),
		).toMatchObject({
			id: thread.id,
			title: "Kickoff",
			visibility: "project",
			participants: [],
		});
		// a project Thread stores no participant rows
		const rows = await db
			.select({ actorId: schema.threadParticipant.actorId })
			.from(schema.threadParticipant)
			.where(eq(schema.threadParticipant.conversationId, thread.id));
		expect(rows).toEqual([]);
		const activity = await listActivity("user", "owner", projectId, {
			subjectKind: "thread",
			subjectId: thread.id,
		});
		expect(activity.events.map((e) => e.kind)).toEqual(["thread_created"]);
		expect(activity.events[0].payload).toMatchObject({ visibility: "project" });
	});

	it("lists only the Threads the actor may read, without personal Conversations", async () => {
		const projectId = await project();
		const shared = await conversations.createThread(
			"user",
			"owner",
			projectId,
			{ title: "Public", visibility: "project", agentId: "plain" },
		);
		const secret = await conversations.createThread(
			"user",
			"owner",
			projectId,
			{ title: "Secret", visibility: "private", participantIds: ["ada"] },
		);
		await conversations.createThread("user", "ada", projectId, {
			title: "Ada private",
			visibility: "private",
		});

		const owner = await conversations.listThreads("user", "owner", projectId);
		expect(owner.items.map((t) => t.id).sort()).toEqual(
			[shared.id, secret.id].sort(),
		);
		expect(owner.items.find((t) => t.id === shared.id)).toMatchObject({
			title: "Public",
			visibility: "project",
			agent: { id: "plain", name: "plain" },
			participants: [],
			issue: null,
		});
		// a Viewer reads the project Thread only; ada's private Thread is not theirs
		const viewer = await conversations.listThreads("user", "viewer", projectId);
		expect(viewer.items.map((t) => t.id)).toEqual([shared.id]);
		await expect(
			conversations.listThreads("user", "other", projectId),
		).rejects.toMatchObject({ code: "not_found" });
	});

	it("lists the Threads an Actor takes part in, including authored project Threads", async () => {
		const projectId = await project();
		const byAda = await conversations.createThread("user", "ada", projectId, {
			title: "Ada's",
			visibility: "project",
		});
		const byOwner = await conversations.createThread(
			"user",
			"owner",
			projectId,
			{ title: "Owner's", visibility: "project" },
		);
		await conversations.send("ada", { threadId: byOwner.id, text: "hello" });

		const mine = await conversations.listThreads("user", "ada", projectId, {
			involvingKind: "user",
			involvingId: "ada",
		});
		expect(mine.items.map((t) => t.id).sort()).toEqual(
			[byAda.id, byOwner.id].sort(),
		);
		const none = await conversations.listThreads("user", "viewer", projectId, {
			involvingKind: "user",
			involvingId: "viewer",
		});
		expect(none.items).toEqual([]);
	});

	it("keeps personal Conversations in list() and shows Threads through listProject", async () => {
		const projectId = await project();
		const thread = await conversations.createThread(
			"user",
			"owner",
			projectId,
			{ title: "Thread", visibility: "project" },
		);
		const personal = await conversations.start("owner", "plain");
		expect((await conversations.list("owner")).map((c) => c.id)).toEqual([
			personal,
		]);
		const listed = await conversations.listProject("user", "owner", projectId);
		expect(listed?.map((t) => t.id)).toEqual([thread.id]);
		expect(
			await conversations.listProject("user", "other", projectId),
		).toBeUndefined();
		// the personal, user-only form still reads as the User actor
		expect(
			(await conversations.listProject("owner", projectId))?.map((t) => t.id),
		).toEqual([thread.id]);
	});

	it("keeps a private Thread to its participants and refuses Viewer and non-member writes", async () => {
		const projectId = await project();
		const secret = await conversations.createThread(
			"user",
			"owner",
			projectId,
			{
				title: "Secret",
				visibility: "private",
				participantIds: ["ada"],
				agentId: "plain",
			},
		);
		const view = await conversations.getThread(
			"user",
			"ada",
			projectId,
			secret.id,
		);
		expect(view.participants.map((p) => p.actorId).sort()).toEqual([
			"ada",
			"owner",
			"plain",
		]);
		for (const actor of ["viewer", "other"])
			await expect(
				conversations.getThread("user", actor, projectId, secret.id),
			).rejects.toMatchObject({ code: "not_found" });

		await expect(
			conversations.createThread("user", "viewer", projectId, {
				visibility: "project",
			}),
		).rejects.toMatchObject({ code: "forbidden" });
		await expect(
			conversations.createThread("user", "other", projectId, {
				visibility: "project",
			}),
		).rejects.toMatchObject({ code: "not_found" });
		await expect(
			conversations.createThread("user", "owner", projectId, {
				visibility: "project",
				participantIds: ["ada"],
			}),
		).rejects.toMatchObject({ code: "thread_not_private" });
		await expect(
			conversations.createThread("user", "owner", projectId, {
				visibility: "project",
				agentId: "ghost",
			}),
		).rejects.toMatchObject({ code: "agent_not_pickable" });

		await archiveProject("owner", projectId);
		await expect(
			conversations.createThread("user", "owner", projectId, {
				visibility: "project",
			}),
		).rejects.toMatchObject({ code: "archived" });
	});

	it("updates a Thread and seeds or clears its private access list", async () => {
		const projectId = await project();
		const thread = await conversations.createThread(
			"user",
			"owner",
			projectId,
			{ title: "Old", visibility: "project", agentId: "plain" },
		);
		const updated = await conversations.updateThread(
			"user",
			"owner",
			projectId,
			thread.id,
			{ title: "New", visibility: "private" },
		);
		expect(updated).toMatchObject({ title: "New", visibility: "private" });
		expect(
			updated.participants.map((p) => `${p.actorKind}:${p.actorId}`).sort(),
		).toEqual(["agent:plain", "user:owner"]);
		await expect(
			conversations.getThread("user", "viewer", projectId, thread.id),
		).rejects.toMatchObject({ code: "not_found" });

		const activity = await listActivity("user", "owner", projectId, {
			subjectKind: "thread",
			subjectId: thread.id,
		});
		const event = activity.events.find((e) => e.kind === "thread_updated");
		expect(event?.payload).toMatchObject({
			visibility: "private",
			changed: ["title", "visibility"],
		});
		expect(JSON.stringify(event?.payload)).not.toContain("New");

		const publicAgain = await conversations.updateThread(
			"user",
			"owner",
			projectId,
			thread.id,
			{ visibility: "project" },
		);
		expect(publicAgain).toMatchObject({
			visibility: "project",
			participants: [],
		});

		await expect(
			conversations.updateThread("user", "viewer", projectId, thread.id, {
				title: "Mine",
			}),
		).rejects.toMatchObject({ code: "forbidden" });
		await expect(
			conversations.updateThread("user", "other", projectId, thread.id, {
				title: "Mine",
			}),
		).rejects.toMatchObject({ code: "not_found" });
		await archiveProject("owner", projectId);
		await expect(
			conversations.updateThread("user", "owner", projectId, thread.id, {
				title: "Mine",
			}),
		).rejects.toMatchObject({ code: "archived" });
	});

	it("seeds message authors and mentioned Members when a Thread turns private", async () => {
		const projectId = await project();
		const thread = await conversations.createThread(
			"user",
			"owner",
			projectId,
			{ visibility: "project", agentId: "plain" },
		);
		await conversations.send("ada", {
			threadId: thread.id,
			text: "hi",
			mentions: [{ actorKind: "user", actorId: "viewer" }],
		});
		const updated = await conversations.updateThread(
			"user",
			"owner",
			projectId,
			thread.id,
			{ visibility: "private" },
		);
		expect(
			updated.participants.map((p) => `${p.actorKind}:${p.actorId}`).sort(),
		).toEqual(["agent:plain", "user:ada", "user:owner", "user:viewer"]);
		// the mentioned Member was not a participant before, and is one now
		expect(
			await conversations.getThread("user", "viewer", projectId, thread.id),
		).toBeTruthy();
	});

	it("adds and removes private participants, invites them and tracks read state", async () => {
		const projectId = await project();
		const thread = await conversations.createThread(
			"user",
			"owner",
			projectId,
			{ visibility: "private" },
		);
		const added = await conversations.addThreadParticipant(
			"user",
			"owner",
			projectId,
			thread.id,
			{ actorKind: "user", actorId: "ada" },
		);
		expect(added).toMatchObject({ actorKind: "user", actorId: "ada" });
		// idempotent: a second add writes no second invite
		await conversations.addThreadParticipant(
			"user",
			"owner",
			projectId,
			thread.id,
			{ actorKind: "user", actorId: "ada" },
		);
		expect(
			(
				await conversations.getThread("user", "ada", projectId, thread.id)
			).participants
				.map((p) => `${p.actorKind}:${p.actorId}`)
				.sort(),
		).toEqual(["user:ada", "user:owner"]);
		const invites = await listAttention("ada", {
			reason: "thread_invite",
			unread: true,
		});
		expect(invites.items).toHaveLength(1);
		expect(invites.items[0].conversationId).toBe(thread.id);

		const shared = await conversations.createThread(
			"user",
			"owner",
			projectId,
			{ visibility: "project" },
		);
		await expect(
			conversations.addThreadParticipant(
				"user",
				"owner",
				projectId,
				shared.id,
				{
					actorKind: "user",
					actorId: "ada",
				},
			),
		).rejects.toMatchObject({ code: "thread_not_private" });
		await expect(
			conversations.addThreadParticipant(
				"user",
				"owner",
				projectId,
				thread.id,
				{
					actorKind: "user",
					actorId: "other",
				},
			),
		).rejects.toMatchObject({ code: "participant_invalid" });

		expect(
			await conversations.removeThreadParticipant(
				"user",
				"owner",
				projectId,
				thread.id,
				{ actorKind: "user", actorId: "ada" },
			),
		).toBe(true);
		await expect(
			conversations.getThread("user", "ada", projectId, thread.id),
		).rejects.toMatchObject({ code: "not_found" });

		await conversations.markThreadRead("owner", thread.id, 5);
		expect(
			(await conversations.getThread("user", "owner", projectId, thread.id))
				.read,
		).toEqual({ lastReadMessageId: 5 });
		// never moves backwards
		await conversations.markThreadRead("owner", thread.id, 3);
		expect(
			(await conversations.getThread("user", "owner", projectId, thread.id))
				.read,
		).toEqual({ lastReadMessageId: 5 });
		await expect(
			conversations.markThreadRead("other", thread.id, 1),
		).rejects.toMatchObject({ code: "not_found" });
	});

	it("links and unlinks one Issue per Thread, and an Issue may link many Threads", async () => {
		const projectId = await project();
		const first = await conversations.createThread("user", "owner", projectId, {
			visibility: "project",
		});
		const second = await conversations.createThread(
			"user",
			"owner",
			projectId,
			{ visibility: "project" },
		);
		const one = await createIssue("user", "owner", projectId, {
			title: "One",
		});
		const two = await createIssue("user", "owner", projectId, {
			title: "Two",
		});
		const linked = await conversations.linkThread(
			"user",
			"owner",
			projectId,
			first.id,
			{ issueId: one.id },
		);
		expect(linked.issue).toMatchObject({ id: one.id, title: "One" });
		// the same Issue links another Thread
		await conversations.linkThread("user", "owner", projectId, second.id, {
			issueId: one.id,
		});
		// a Thread holds at most one Issue
		await expect(
			conversations.linkThread("user", "owner", projectId, first.id, {
				issueId: two.id,
			}),
		).rejects.toMatchObject({ code: "thread_in_use" });

		const activity = await listActivity("user", "owner", projectId, {
			subjectKind: "thread",
			subjectId: first.id,
		});
		expect(
			activity.events.find((e) => e.kind === "thread_linked")?.payload,
		).toMatchObject({ visibility: "project", issueId: one.id });

		expect(
			await conversations.unlinkThread("user", "owner", projectId, first.id),
		).toBe(true);
		expect(
			(await conversations.getThread("user", "owner", projectId, first.id))
				.issue,
		).toBeNull();
		// a Thread's Issue must belong to its Project
		const elsewhere = await createProject("owner", { name: "Elsewhere" });
		const foreign = await createIssue("user", "owner", elsewhere, {
			title: "Foreign",
		});
		await expect(
			conversations.linkThread("user", "owner", projectId, first.id, {
				issueId: foreign.id,
			}),
		).rejects.toMatchObject({ code: "not_found" });
		await expect(
			conversations.linkThread("user", "viewer", projectId, first.id, {
				issueId: two.id,
			}),
		).rejects.toMatchObject({ code: "forbidden" });
		await expect(
			conversations.linkThread("user", "other", projectId, first.id, {
				issueId: two.id,
			}),
		).rejects.toMatchObject({ code: "not_found" });
	});

	it("creates an Issue from a Thread in one transaction and links it", async () => {
		const projectId = await project();
		const thread = await conversations.createThread(
			"user",
			"owner",
			projectId,
			{ visibility: "private", participantIds: ["ada"], agentId: "plain" },
		);
		const issue = await conversations.createIssueFromThread(
			"user",
			"owner",
			projectId,
			thread.id,
			{ title: "From the Thread" },
		);
		expect(issue).toMatchObject({ title: "From the Thread" });
		expect(
			(await conversations.getThread("user", "ada", projectId, thread.id))
				.issue,
		).toMatchObject({ id: issue.id, title: "From the Thread" });
		// an already linked Thread refuses another Issue, persisting nothing
		await expect(
			conversations.createIssueFromThread(
				"user",
				"owner",
				projectId,
				thread.id,
				{
					title: "Again",
				},
			),
		).rejects.toMatchObject({ code: "thread_in_use" });
		expect(
			await db
				.select({ id: schema.issue.id })
				.from(schema.issue)
				.where(eq(schema.issue.projectId, projectId)),
		).toHaveLength(1);
	});

	it("deletes a Thread's messages, Links and Runs but keeps the linked Issue", async () => {
		const projectId = await project();
		const thread = await conversations.createThread(
			"user",
			"owner",
			projectId,
			{ visibility: "private", participantIds: ["ada"], agentId: "plain" },
		);
		const issue = await createIssue("user", "owner", projectId, {
			title: "Kept",
		});
		await conversations.linkThread("user", "owner", projectId, thread.id, {
			issueId: issue.id,
		});
		await addLink("user", "owner", projectId, {
			subjectKind: "thread",
			subjectId: thread.id,
			url: "https://example.com",
		});
		await db.insert(schema.message).values({
			conversationId: thread.id,
			authorKind: "user",
			authorId: "owner",
			message: { role: "user", content: "hi", timestamp: 0 },
			model: "faux/faux-1",
			thinkingLevel: "off",
		});

		// only the creator or the Owner
		await expect(
			conversations.deleteThread("user", "ada", projectId, thread.id),
		).rejects.toMatchObject({ code: "forbidden" });
		expect(
			await conversations.deleteThread("user", "owner", projectId, thread.id),
		).toBe(true);
		await expect(
			conversations.getThread("user", "owner", projectId, thread.id),
		).rejects.toMatchObject({ code: "not_found" });
		expect(
			await db
				.select({ id: schema.message.id })
				.from(schema.message)
				.where(eq(schema.message.conversationId, thread.id)),
		).toEqual([]);
		expect(
			await db
				.select({ id: schema.link.id })
				.from(schema.link)
				.where(eq(schema.link.subjectId, thread.id)),
		).toEqual([]);
		// the Issue stays
		expect(
			(await getIssue("user", "owner", projectId, issue.id)).issue.id,
		).toBe(issue.id);
		// a deleted private Thread's events stay, hidden from Activity by their visibility
		const events = await db
			.select()
			.from(schema.projectEvent)
			.where(
				and(
					eq(schema.projectEvent.subjectKind, "thread"),
					eq(schema.projectEvent.subjectId, thread.id),
				),
			);
		expect(
			events.find((e) => e.kind === "thread_deleted")?.payload,
		).toMatchObject({ visibility: "private" });
		expect(
			await listActivity("user", "owner", projectId, {
				subjectKind: "thread",
				subjectId: thread.id,
			}),
		).toMatchObject({ events: [] });
		await expect(
			conversations.deleteThread("user", "other", projectId, thread.id),
		).rejects.toMatchObject({ code: "not_found" });
	});

	it("starts a Thread's own Agent and refuses another or a Thread without one", async () => {
		const projectId = await project();
		const thread = await conversations.createThread(
			"user",
			"owner",
			projectId,
			{ visibility: "project", agentId: "plain" },
		);
		expect(
			await conversations.start("ada", "plain", { threadId: thread.id }),
		).toBe(thread.id);
		await expect(
			conversations.start("ada", "other", { threadId: thread.id }),
		).rejects.toMatchObject({ code: "thread_has_agent" });
		const bare = await conversations.createThread("user", "owner", projectId, {
			visibility: "project",
		});
		await expect(
			conversations.start("ada", "plain", { threadId: bare.id }),
		).rejects.toMatchObject({ code: "thread_no_agent" });

		await expect(
			conversations.start("viewer", "plain", { threadId: thread.id }),
		).rejects.toMatchObject({ code: "forbidden" });
		await expect(
			conversations.start("other", "plain", { threadId: thread.id }),
		).rejects.toMatchObject({ code: "not_found" });

		const secret = await conversations.createThread(
			"user",
			"owner",
			projectId,
			{ visibility: "private", agentId: "plain" },
		);
		await expect(
			conversations.start("ada", "plain", { threadId: secret.id }),
		).rejects.toMatchObject({ code: "not_found" });
		// even a Viewer who is not a participant reads it as missing, never forbidden
		await expect(
			conversations.start("viewer", "plain", { threadId: secret.id }),
		).rejects.toMatchObject({ code: "not_found" });
		await expect(
			conversations.updateThread("user", "viewer", projectId, secret.id, {
				title: "Mine",
			}),
		).rejects.toMatchObject({ code: "not_found" });
		await archiveProject("owner", projectId);
		await expect(
			conversations.start("owner", "plain", { threadId: thread.id }),
		).rejects.toMatchObject({ code: "archived" });
	});
	it("keeps a private Thread's Subagent Conversations to its participants", async () => {
		const projectId = await project();
		const thread = await conversations.createThread(
			"user",
			"owner",
			projectId,
			{ visibility: "private", participantIds: ["ada"], agentId: "plain" },
		);
		const [root] = await db
			.select()
			.from(schema.conversation)
			.where(eq(schema.conversation.id, thread.id));
		// a Subagent's Conversation copies its parent's User and Project, and defaults to `project` visibility
		const [sub] = await db
			.insert(schema.conversation)
			.values({
				userId: root.userId,
				actorId: "owner",
				projectId,
				parentId: thread.id,
				agentId: "plain",
			})
			.returning({ id: schema.conversation.id });
		await db.insert(schema.subagent).values({
			conversationId: sub.id,
			toolCallId: "call",
			number: 1,
			brief: "the brief",
		});
		await db.insert(schema.message).values({
			conversationId: sub.id,
			message: { role: "user", content: "the brief", timestamp: 0 },
			model: "faux/faux-1",
			thinkingLevel: "off",
		});

		// a non-participant reads none of it, though the Subagent has `project` visibility
		expect(await conversations.get("viewer", sub.id)).toBeUndefined();
		expect(
			await conversations.subagentTranscript("viewer", sub.id),
		).toBeUndefined();
		expect(
			await conversations.openFile("viewer", sub.id, "anything.txt"),
		).toEqual({ error: "not_found" });
		expect(
			await conversations.subscribe(
				"viewer",
				sub.id,
				new AbortController().signal,
			),
		).toBeUndefined();
		// a participant of the root Thread reads it, as the Subagent inherits the Thread's access
		expect((await conversations.get("ada", sub.id))?.id).toBe(sub.id);
		expect(
			(await conversations.subagentTranscript("ada", sub.id))?.length,
		).toBe(1);
	});

	it("derives a Thread's creator from its thread_created Event, not its Sponsor", async () => {
		const projectId = await project();
		await addUser("eve", "eve@x.io");
		await addUserMember("owner", projectId, {
			email: "eve@x.io",
			role: "editor",
		});
		// plain is sponsored by ada, who is neither the Thread's creator nor its Owner
		await addAgentMember("owner", projectId, {
			agentId: "plain",
			role: "editor",
			sponsorUserId: "ada",
		});
		const thread = await conversations.createThread("user", "eve", projectId, {
			visibility: "project",
			agentId: "plain",
		});
		const [row] = await db
			.select({ userId: schema.conversation.userId })
			.from(schema.conversation)
			.where(eq(schema.conversation.id, thread.id));
		expect(row.userId).toBe("ada");
		expect(
			await conversations.getThread("user", "eve", projectId, thread.id),
		).toMatchObject({
			creator: { actorKind: "user", actorId: "eve" },
			status: "idle",
			awaitingReply: false,
		});
		const listed = await conversations.listThreads("user", "eve", projectId);
		expect(listed.items[0]).toMatchObject({
			creator: { actorKind: "user", actorId: "eve" },
		});
		// the Sponsor is not the creator: only the creator or the Owner may delete
		await expect(
			conversations.deleteThread("user", "ada", projectId, thread.id),
		).rejects.toMatchObject({ code: "forbidden" });
		expect(
			await conversations.deleteThread("user", "eve", projectId, thread.id),
		).toBe(true);
	});

	it("lets a non-creator Editor turn a Thread private and seeds creator and actor", async () => {
		const projectId = await project();
		await addUser("eve", "eve@x.io");
		await addUserMember("owner", projectId, {
			email: "eve@x.io",
			role: "editor",
		});
		const thread = await conversations.createThread("user", "eve", projectId, {
			visibility: "project",
			agentId: "plain",
		});
		// ada is neither creator nor author: the update must neither hide the Thread from her nor 404 afterwards
		const updated = await conversations.updateThread(
			"user",
			"ada",
			projectId,
			thread.id,
			{ visibility: "private" },
		);
		expect(updated.visibility).toBe("private");
		expect(
			updated.participants.map((p) => `${p.actorKind}:${p.actorId}`).sort(),
		).toEqual(["agent:plain", "user:ada", "user:eve"]);
		expect(
			await conversations.getThread("user", "ada", projectId, thread.id),
		).toBeTruthy();
	});

	it("renames and deletes a Project Thread through its Thread semantics", async () => {
		const projectId = await project();
		const thread = await conversations.createThread(
			"user",
			"owner",
			projectId,
			{
				visibility: "project",
			},
		);
		const issue = await createIssue("user", "owner", projectId, {
			title: "Linked",
		});
		await conversations.linkThread("user", "owner", projectId, thread.id, {
			issueId: issue.id,
		});
		await addLink("user", "owner", projectId, {
			subjectKind: "thread",
			subjectId: thread.id,
			url: "https://example.com",
		});
		expect(await conversations.rename("owner", thread.id, "Renamed")).toBe(
			true,
		);
		expect(
			(await conversations.getThread("user", "owner", projectId, thread.id))
				.title,
		).toBe("Renamed");
		const renamed = await listActivity("user", "owner", projectId, {
			subjectKind: "thread",
			subjectId: thread.id,
		});
		expect(renamed.events.map((e) => e.kind)).toContain("thread_updated");

		expect(await conversations.delete("owner", thread.id)).toBe(true);
		const deleted = await listActivity("user", "owner", projectId, {
			subjectKind: "thread",
			subjectId: thread.id,
		});
		expect(deleted.events.map((e) => e.kind)).toContain("thread_deleted");
		expect(
			await db
				.select({ id: schema.link.id })
				.from(schema.link)
				.where(eq(schema.link.subjectId, thread.id)),
		).toEqual([]);
		// the Issue stays
		expect(
			(await getIssue("user", "owner", projectId, issue.id)).issue.id,
		).toBe(issue.id);
	});

	it("refuses a Thread's non-pickable Agent on creation and assignment, keeping existing ones", async () => {
		const projectId = await project();
		await addAgentMember("owner", projectId, {
			agentId: "retired",
			role: "editor",
		});
		await expect(
			conversations.createThread("user", "owner", projectId, {
				visibility: "project",
				agentId: "retired",
			}),
		).rejects.toMatchObject({ code: "agent_not_pickable" });
		await expect(
			conversations.createThread("user", "owner", projectId, {
				visibility: "project",
				agentId: "stranger",
			}),
		).rejects.toMatchObject({ code: "agent_not_pickable" });
		const issue = await createIssue("user", "owner", projectId, {
			title: "Work",
		});
		await expect(
			conversations.assignAgent("user", "owner", projectId, issue.id, {
				agentId: "retired",
			}),
		).rejects.toMatchObject({ code: "agent_not_pickable" });
		// an existing Thread keeps its Agent even once it stops being pickable
		const kept = await conversations.createThread("user", "owner", projectId, {
			visibility: "project",
			agentId: "plain",
		});
		plain.pickable = false;
		try {
			// an existing Thread's Agent is not re-gated
			expect(
				await conversations.start("owner", "plain", { threadId: kept.id }),
			).toBe(kept.id);
			expect(
				(await conversations.getThread("user", "owner", projectId, kept.id))
					.agentId,
			).toBe("plain");
		} finally {
			plain.pickable = true;
		}
	});

	it("refuses removing a Thread's Agent as a participant", async () => {
		const projectId = await project();
		const thread = await conversations.createThread(
			"user",
			"owner",
			projectId,
			{ visibility: "private", agentId: "plain" },
		);
		await expect(
			conversations.removeThreadParticipant(
				"user",
				"owner",
				projectId,
				thread.id,
				{ actorKind: "agent", actorId: "plain" },
			),
		).rejects.toMatchObject({ code: "thread_has_agent" });
		expect(
			(
				await conversations.getThread("user", "owner", projectId, thread.id)
			).participants.map((p) => `${p.actorKind}:${p.actorId}`),
		).toContain("agent:plain");
	});
});

describe.skipIf(!url)("Thread access (Postgres)", () => {
	beforeEach(async () => {
		await db.execute(
			sql`truncate project, conversation, usage, limits, "user" cascade`,
		);
	});

	/** Resolves `done` with the first notification, or `"timeout"`. */
	const notification = (
		client: import("pg").Client,
	): Promise<"timeout" | import("pg").Notification> =>
		new Promise((resolve) => {
			const timer = setTimeout(() => resolve("timeout"), 3000);
			client.once("notification", (notice) => {
				clearTimeout(timer);
				resolve(notice);
			});
		});

	it("notifies the Project's access channel and closes a stream when access changes", async () => {
		const projectId = await project();
		const thread = await conversations.createThread(
			"user",
			"owner",
			projectId,
			{
				visibility: "project",
			},
		);
		const listening = async () => {
			const client = new pg.Client({ connectionString: url });
			await client.connect();
			await client.query(`LISTEN "${projectAccessChannel(projectId)}"`);
			return client;
		};
		// every client and stream closes however the assertions go, so the test process can exit
		const controller = new AbortController();
		let stream: ReadableStream<Uint8Array> | undefined;
		const listener = await listening();
		try {
			const noticed = notification(listener);
			stream = await conversations.subscribe(
				"ada",
				thread.id,
				controller.signal,
			);
			// ada is no author and no mentioned Member, so turning it private hides it from her
			await conversations.updateThread("user", "owner", projectId, thread.id, {
				visibility: "private",
			});
			expect(await noticed).not.toBe("timeout");
			if (!stream)
				throw new Error("the Thread is readable, so it has a stream");
			const reader = stream.getReader();
			try {
				const read = await Promise.race([
					reader.read(),
					new Promise<"timeout">((resolve) =>
						setTimeout(() => resolve("timeout"), 3000),
					),
				]);
				expect(read).toMatchObject({ done: true });
			} finally {
				reader.releaseLock();
			}
		} finally {
			controller.abort();
			await stream?.cancel().catch(() => {});
			await listener.end().catch(() => {});
		}

		// removing a private participant notifies too
		const secret = await conversations.createThread(
			"user",
			"owner",
			projectId,
			{ visibility: "private", participantIds: ["ada"] },
		);
		const after = await listening();
		try {
			const removed = notification(after);
			await conversations.removeThreadParticipant(
				"user",
				"owner",
				projectId,
				secret.id,
				{ actorKind: "user", actorId: "ada" },
			);
			expect(await removed).not.toBe("timeout");
		} finally {
			await after.end().catch(() => {});
		}
	});
});

describe.skipIf(!url)("Thread sends (Postgres, scripted Runs)", () => {
	let stopWorker: (() => Promise<void>) | undefined;
	beforeEach(async () => {
		await db.execute(
			sql`truncate project, conversation, usage, limits, "user" cascade`,
		);
	});
	afterEach(async () => {
		await stopWorker?.();
		stopWorker = undefined;
	});

	it("comments without waking, records the author and mentions, and wakes a mentioned Agent", async () => {
		const projectId = await project();
		const thread = await conversations.createThread(
			"user",
			"owner",
			projectId,
			{ visibility: "project" },
		);
		const id = await conversations.send("ada", {
			threadId: thread.id,
			text: "hello",
			mentions: [{ actorKind: "user", actorId: "owner" }],
		});
		expect(id).toBe(thread.id);
		const view = await conversations.getThread(
			"user",
			"owner",
			projectId,
			thread.id,
		);
		expect(view.messages).toHaveLength(1);
		expect(view.messages[0]).toMatchObject({
			authorKind: "user",
			authorId: "ada",
			mentions: [{ actorKind: "user", actorId: "owner" }],
		});
		expect(view.messages[0].message).toMatchObject({
			role: "user",
			content: "hello",
		});
		expect(view.unreadCount).toBe(1);
		expect((await conversations.get("owner", thread.id))?.status).toBe("idle");
		expect(
			(await listAttention("owner", { reason: "mention", unread: true })).items,
		).toHaveLength(1);

		const seen: RunHandle[] = [];
		stopWorker = await conversations.serveRuns(async (run) => {
			seen.push(run);
			await run.save(fauxAssistantMessage("reply"));
			await run.finish();
		});
		await conversations.send("ada", {
			threadId: thread.id,
			text: "ask",
			mentions: [{ actorKind: "agent", actorId: "plain" }],
			wakeAgent: true,
		});
		const after = await waitFor(
			() => conversations.getThread("user", "owner", projectId, thread.id),
			(v) => v.messages.length === 3,
		);
		expect(after.agentId).toBe("plain");
		expect(after.messages[1]).toMatchObject({
			authorKind: "user",
			authorId: "ada",
		});
		expect(seen).toHaveLength(1);

		// the Thread now has an Agent, so asking another is refused
		await expect(
			conversations.send("ada", {
				threadId: thread.id,
				text: "other",
				mentions: [{ actorKind: "agent", actorId: "other" }],
				wakeAgent: true,
			}),
		).rejects.toMatchObject({ code: "thread_has_agent" });

		await expect(
			conversations.send("viewer", { threadId: thread.id, text: "x" }),
		).rejects.toMatchObject({ code: "forbidden" });
		await expect(
			conversations.send("other", { threadId: thread.id, text: "x" }),
		).rejects.toMatchObject({ code: "not_found" });
		await archiveProject("owner", projectId);
		await expect(
			conversations.send("owner", { threadId: thread.id, text: "x" }),
		).rejects.toMatchObject({ code: "archived" });
	}, 15_000);

	it("gives a Thread Run its context and Sponsor attribution, and records its Agent reply", async () => {
		const projectId = await project();
		const issue = await createIssue("user", "owner", projectId, {
			title: "Work",
		});
		const thread = await conversations.createThread("user", "ada", projectId, {
			visibility: "project",
			agentId: "plain",
			issueId: issue.id,
		});
		let seen: RunHandle | undefined;
		stopWorker = await conversations.serveRuns(async (run) => {
			seen = run;
			faux.setResponses([fauxAssistantMessage("counted")]);
			const stream = await run.streamSimple("step")(faux.getModel(), {
				messages: [{ role: "user", content: "hi", timestamp: 0 }],
			});
			await stream.result();
			await run.save(fauxAssistantMessage("done"));
			await run.finish();
		});
		await conversations.send("ada", {
			threadId: thread.id,
			text: "hi",
			wakeAgent: true,
		});
		const view = await waitFor(
			() => conversations.getThread("user", "owner", projectId, thread.id),
			(v) => v.messages.length === 2,
		);
		expect(seen).toMatchObject({
			userId: "owner",
			thread: {
				id: thread.id,
				visibility: "project",
				agentId: "plain",
				participants: [],
			},
			agentMember: {
				id: "plain",
				name: "plain",
				role: "editor",
				sponsorUserId: "owner",
			},
			issue: {
				id: issue.id,
				title: "Work",
				status: { name: "Todo", type: "todo" },
			},
		});
		// the Run's reply is the Agent's, not the User who asked
		expect(view.messages[1]).toMatchObject({
			authorKind: "agent",
			authorId: "plain",
		});
		const usageRows = await db
			.select()
			.from(schema.usage)
			.where(eq(schema.usage.conversationId, thread.id));
		expect(usageRows[0]).toMatchObject({
			userId: "owner",
			agentId: "plain",
			issueId: issue.id,
		});
		const byUser = await summarizeUsage({
			from: new Date(Date.now() - 60_000),
			to: new Date(Date.now() + 60_000),
			group: "user",
			project: projectId,
		});
		expect(byUser.map((r) => r.key)).toEqual(["owner"]);
	}, 15_000);

	it("invites a mentioned User into a private Thread and sends reply Attention", async () => {
		const projectId = await project();
		const thread = await conversations.createThread(
			"user",
			"owner",
			projectId,
			{ visibility: "private", participantIds: ["ada"] },
		);
		await conversations.send("ada", {
			threadId: thread.id,
			text: "hi",
			mentions: [{ actorKind: "user", actorId: "viewer" }],
		});
		expect(
			await conversations.getThread("user", "viewer", projectId, thread.id),
		).toBeTruthy();
		expect(
			(await listAttention("viewer", { reason: "mention", unread: true }))
				.items,
		).toHaveLength(1);
		expect(
			(await listAttention("owner", { reason: "reply", unread: true })).items,
		).toHaveLength(1);
	});

	it("delivers a comment to an active Run at its next step without waking it", async () => {
		const projectId = await project();
		const thread = await conversations.createThread(
			"user",
			"owner",
			projectId,
			{ visibility: "project", agentId: "plain" },
		);
		let release: () => void = () => {};
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		let started: () => void = () => {};
		const begun = new Promise<void>((resolve) => {
			started = resolve;
		});
		let delivered: Message[] = [];
		const runs: string[] = [];
		stopWorker = await conversations.serveRuns(async (run) => {
			runs.push(run.conversationId);
			started();
			await gate;
			delivered = await run.deliver();
			await run.save(fauxAssistantMessage("done"));
			await run.finish();
		});
		await conversations.send("ada", {
			threadId: thread.id,
			text: "start",
			wakeAgent: true,
		});
		await begun;
		await conversations.send("ada", {
			threadId: thread.id,
			text: "while running",
		});
		release();
		const view = await waitFor(
			() => conversations.getThread("user", "owner", projectId, thread.id),
			(v) => v.messages.length === 3,
		);
		expect(
			delivered.map((m) => (m.role === "user" ? m.content : "")),
		).toContain("while running");
		expect(runs).toEqual([thread.id]);
		expect(view.messages[1]).toMatchObject({
			authorKind: "user",
			authorId: "ada",
		});
		expect(view.messages[2]).toMatchObject({
			authorKind: "agent",
			authorId: "plain",
		});
	}, 15_000);

	it("assigns an Agent to an Issue, wakes it, then detaches it", async () => {
		const projectId = await project();
		const issue = await createIssue("user", "owner", projectId, {
			title: "Work",
		});
		const assigned = await conversations.assignAgent(
			"user",
			"owner",
			projectId,
			issue.id,
			{ agentId: "plain" },
		);
		expect(assigned.participant).toMatchObject({
			actorKind: "agent",
			actorId: "plain",
		});
		const thread = await conversations.getThread(
			"user",
			"owner",
			projectId,
			assigned.threadId,
		);
		expect(thread).toMatchObject({
			agentId: "plain",
			issueId: issue.id,
			visibility: "project",
			participants: [],
		});
		expect(
			(await getIssue("user", "owner", projectId, issue.id)).participants.map(
				(p) => `${p.actorKind}:${p.actorId}`,
			),
		).toContain("agent:plain");
		// assigning again reuses the Thread and Participant
		const again = await conversations.assignAgent(
			"user",
			"owner",
			projectId,
			issue.id,
			{ agentId: "plain" },
		);
		expect(again.threadId).toBe(assigned.threadId);
		expect(again.participant).toMatchObject({ actorId: "plain" });

		let seen: RunHandle | undefined;
		let release: () => void = () => {};
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		let started: () => void = () => {};
		const begun = new Promise<void>((resolve) => {
			started = resolve;
		});
		stopWorker = await conversations.serveRuns(async (run) => {
			seen = run;
			started();
			await gate;
			await run.save(fauxAssistantMessage("ok"));
			await run.finish();
		});
		const woken = await conversations.assignAgent(
			"user",
			"owner",
			projectId,
			issue.id,
			{ agentId: "plain", wake: true },
		);
		await begun;
		expect(woken.runId).toBeTruthy();
		release();
		const view = await waitFor(
			() => conversations.getThread("user", "owner", projectId, woken.threadId),
			(v) => v.messages.length === 2,
		);
		expect(view.messages[0]).toMatchObject({
			authorKind: "user",
			authorId: "owner",
			message: { role: "user", content: "Work" },
		});
		expect(seen?.conversationId).toBe(woken.threadId);

		const secret = await conversations.createThread(
			"user",
			"owner",
			projectId,
			{ visibility: "private", agentId: "plain" },
		);
		expect(await conversations.detachAgent(projectId, "plain")).toBe(2);
		expect(
			(
				await conversations.getThread(
					"user",
					"owner",
					projectId,
					woken.threadId,
				)
			).agentId,
		).toBeNull();
		const detached = await conversations.getThread(
			"user",
			"owner",
			projectId,
			secret.id,
		);
		expect(detached.agentId).toBeNull();
		expect(detached.participants.some((p) => p.actorKind === "agent")).toBe(
			false,
		);
	}, 15_000);

	it("stops a Thread's Run when its Agent is detached", async () => {
		const projectId = await project();
		const issue = await createIssue("user", "owner", projectId, {
			title: "Work",
		});
		let started: () => void = () => {};
		const begun = new Promise<void>((resolve) => {
			started = resolve;
		});
		stopWorker = await conversations.serveRuns(async (run) => {
			started();
			await new Promise<void>((resolve) => {
				if (run.signal.aborted) resolve();
				else run.signal.addEventListener("abort", () => resolve());
			});
			await run.finish();
		});
		const assigned = await conversations.assignAgent(
			"user",
			"owner",
			projectId,
			issue.id,
			{ agentId: "plain", wake: true },
		);
		await begun;
		await conversations.detachAgent(projectId, "plain");
		await waitFor(
			() => conversations.get("owner", assigned.threadId),
			(v) => v?.status === "idle",
		);
		expect(
			(
				await conversations.getThread(
					"user",
					"owner",
					projectId,
					assigned.threadId,
				)
			).agentId,
		).toBeNull();
	}, 15_000);

	it("sends a comment even when the Sponsor's Spending Limit is used up or the Agent is offline", async () => {
		const projectId = await project();
		const thread = await conversations.createThread(
			"user",
			"owner",
			projectId,
			{
				visibility: "project",
				agentId: "plain",
			},
		);
		await setSpendingLimit("owner", { mode: "limited", usd: 0 });
		// a comment starts no Run, so the Sponsor's limit does not refuse it
		expect(
			await conversations.send("ada", { threadId: thread.id, text: "note" }),
		).toBe(thread.id);
		// a comment whose Agent is offline is written too, with a usable Model for the record
		const agents = config.agents;
		config.agents = agents.filter((a) => a.id !== "plain");
		try {
			expect(
				await conversations.send("ada", {
					threadId: thread.id,
					text: "offline",
				}),
			).toBe(thread.id);
		} finally {
			config.agents = agents;
		}
		const rows = await db
			.select({
				model: schema.message.model,
				thinking: schema.message.thinkingLevel,
			})
			.from(schema.message)
			.where(eq(schema.message.conversationId, thread.id));
		expect(rows).toHaveLength(2);
		for (const row of rows) {
			expect(row.model).toBe("faux/faux-1");
			expect(row.thinking).toBeTruthy();
		}
		// asking the Agent is still refused once the limit is used up
		await expect(
			conversations.send("ada", {
				threadId: thread.id,
				text: "wake",
				wakeAgent: true,
			}),
		).rejects.toMatchObject({ code: "spending_limit_reached" });
	});

	it("requires an Agent Member to start or send in a Project and takes its Sponsor as user_id", async () => {
		const projectId = await project();
		await expect(
			conversations.start("owner", "stranger", { projectId }),
		).rejects.toMatchObject({ code: "agent_not_pickable" });
		await expect(
			conversations.send("owner", {
				projectId,
				agentId: "stranger",
				text: "hi",
			}),
		).rejects.toMatchObject({ code: "agent_not_pickable" });

		await addAgentMember("owner", projectId, {
			agentId: "plain",
			role: "editor",
			sponsorUserId: "ada",
		});
		const started = await conversations.start("owner", "plain", { projectId });
		const [startedRow] = await db
			.select({ userId: schema.conversation.userId })
			.from(schema.conversation)
			.where(eq(schema.conversation.id, started));
		expect(startedRow.userId).toBe("ada");
		const activity = await listActivity("user", "owner", projectId, {
			subjectKind: "thread",
			subjectId: started,
		});
		expect(activity.events.map((e) => e.kind)).toEqual(["thread_created"]);
		expect(activity.events[0]).toMatchObject({
			actorKind: "user",
			actorId: "owner",
		});

		const sent = await conversations.send("owner", {
			projectId,
			agentId: "plain",
			text: "hi",
		});
		const [sentRow] = await db
			.select({ userId: schema.conversation.userId })
			.from(schema.conversation)
			.where(eq(schema.conversation.id, sent));
		expect(sentRow.userId).toBe("ada");
	});

	it("uses the Agent's current Sponsor for spending and Usage after a re-sponsor", async () => {
		const projectId = await project();
		const thread = await conversations.createThread(
			"user",
			"owner",
			projectId,
			{
				visibility: "project",
				agentId: "plain",
			},
		);
		// plain moves to ada, whose limit is used up
		await addAgentMember("owner", projectId, {
			agentId: "plain",
			role: "editor",
			sponsorUserId: "ada",
		});
		await setSpendingLimit("ada", { mode: "limited", usd: 0 });
		await expect(
			conversations.send("owner", {
				threadId: thread.id,
				text: "wake",
				wakeAgent: true,
			}),
		).rejects.toMatchObject({ code: "spending_limit_reached" });

		await setSpendingLimit("ada", { mode: "default" });
		let seen: RunHandle | undefined;
		stopWorker = await conversations.serveRuns(async (run) => {
			seen = run;
			faux.setResponses([fauxAssistantMessage("counted")]);
			const stream = await run.streamSimple("step")(faux.getModel(), {
				messages: [{ role: "user", content: "hi", timestamp: 0 }],
			});
			await stream.result();
			await run.save(fauxAssistantMessage("done"));
			await run.finish();
		});
		await conversations.send("owner", {
			threadId: thread.id,
			text: "hi",
			wakeAgent: true,
		});
		await waitFor(
			() => conversations.getThread("user", "owner", projectId, thread.id),
			(v) => v.messages.length === 2,
		);
		expect(seen?.userId).toBe("ada");
		const usage = await db
			.select({ userId: schema.usage.userId })
			.from(schema.usage)
			.where(eq(schema.usage.conversationId, thread.id));
		expect(usage[0].userId).toBe("ada");
	}, 15_000);

	it("runs an existing Thread after its old Sponsor is removed, billing the new one", async () => {
		const projectId = await project();
		// plain starts sponsored by ada, and the Thread's user_id keeps ada after
		await addAgentMember("owner", projectId, {
			agentId: "plain",
			role: "editor",
			sponsorUserId: "ada",
		});
		const thread = await conversations.createThread(
			"user",
			"owner",
			projectId,
			{
				visibility: "project",
				agentId: "plain",
			},
		);
		const issue = await createIssue("user", "owner", projectId, {
			title: "Work",
		});
		await conversations.linkThread("user", "owner", projectId, thread.id, {
			issueId: issue.id,
		});
		// the Sponsor moves to the Owner, and the old Sponsor leaves the Project
		await addAgentMember("owner", projectId, {
			agentId: "plain",
			role: "editor",
			sponsorUserId: "owner",
		});
		await removeMember("owner", projectId, {
			actorKind: "user",
			actorId: "ada",
		});
		let seen: RunHandle | undefined;
		stopWorker = await conversations.serveRuns(async (run) => {
			seen = run;
			faux.setResponses([fauxAssistantMessage("counted")]);
			const stream = await run.streamSimple("step")(faux.getModel(), {
				messages: [{ role: "user", content: "hi", timestamp: 0 }],
			});
			await stream.result();
			await run.save(fauxAssistantMessage("done"));
			await run.finish();
		});
		await conversations.send("owner", {
			threadId: thread.id,
			text: "hi",
			wakeAgent: true,
		});
		const view = await waitFor(
			() => conversations.getThread("user", "owner", projectId, thread.id),
			(v) => v.messages.length === 2,
		);
		expect(view.messages[1]).toMatchObject({
			authorKind: "agent",
			authorId: "plain",
		});
		expect(seen?.userId).toBe("owner");
		expect(seen?.agentMember?.sponsorUserId).toBe("owner");
		const usage = await db
			.select({ userId: schema.usage.userId })
			.from(schema.usage)
			.where(eq(schema.usage.conversationId, thread.id));
		expect(usage[0].userId).toBe("owner");
	}, 15_000);

	it("keeps the assigning Actor as the author of a running Thread's starter message", async () => {
		const projectId = await project();
		const issue = await createIssue("user", "owner", projectId, {
			title: "Work",
		});
		const assigned = await conversations.assignAgent(
			"user",
			"owner",
			projectId,
			issue.id,
			{ agentId: "plain" },
		);
		// the Run is already going: assignAgent stages its starter message in the inbox
		await db
			.update(schema.conversation)
			.set({ status: "running" })
			.where(eq(schema.conversation.id, assigned.threadId));
		await conversations.assignAgent("user", "owner", projectId, issue.id, {
			agentId: "plain",
			wake: true,
		});
		const [row] = await db
			.select({ message: schema.inbox.message })
			.from(schema.inbox)
			.where(eq(schema.inbox.conversationId, assigned.threadId));
		expect(row.message).toMatchObject({
			_threadAuthor: {
				actorKind: "user",
				actorId: "owner",
				mentions: [],
			},
		});
	});
});
