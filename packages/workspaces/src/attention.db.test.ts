import { beforeEach, describe, expect, it } from "vitest";

// Needs a migrated, throwaway Postgres: TEST_DATABASE_URL is wiped before every test
const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;
const { db } = await import("@orqestra/db");
const schema = await import("@orqestra/db/schema");
const { sql } = await import("drizzle-orm");
const {
	addAgentMember,
	addUserMember,
	createIssue,
	createWorkspace,
	listAttention,
	listWork,
	markAllAttentionRead,
	markAttentionRead,
	recordAttention,
	recordAgentAttention,
	recordAssignedAttention,
	recordMentionAttention,
	recordReplyAttention,
	removeMember,
} = await import("./index.ts");

/** A row the test knows was inserted, rather than a deduplicated `undefined`. */
const inserted = <T>(row: T | undefined): T => {
	if (row === undefined) throw new Error("expected an inserted Attention");
	return row;
};

/** A User who has signed in at least once, as the email lookup reads them. */
const addUser = (id: string, email: string, name = id) =>
	db.insert(schema.user).values({ id, name, email, lastActiveAt: new Date() });

/** An Agent Definition as the console stores it. */
const addAgent = (id: string, name: string) =>
	db.insert(schema.agent).values({
		id,
		definition: {
			name,
			description: "",
			instructions: "",
			pickable: true,
			default: false,
			toolPolicy: { builtin: "all", mcp: "all", skills: [], personal: false },
		},
	});

const newConversation = async (
	userId: string,
	workspaceId: string,
	actorId: string | null = null,
	extra: { issueId?: string; title?: string } = {},
) =>
	(
		await db
			.insert(schema.conversation)
			.values({
				userId,
				workspaceId,
				actorId,
				...extra,
				...(extra.issueId ? { purpose: "issue_comments" as const } : {}),
			})
			.returning({ id: schema.conversation.id })
	)[0].id;

const say = async (
	conversationId: string,
	authorKind: "user" | "agent",
	authorId: string,
) =>
	(
		await db
			.insert(schema.message)
			.values({
				conversationId,
				authorKind,
				authorId,
				message: { role: "user", content: "hello", timestamp: 0 },
				model: "m",
				thinkingLevel: "off",
			})
			.returning({ id: schema.message.id })
	)[0].id;

describe.skipIf(!url)("Workspace Attention (Postgres)", () => {
	beforeEach(async () => {
		await db.execute(sql`truncate workspace, limits, agent, "user" cascade`);
	});

	it("records an Attention for one Member and lists it only for them", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addUser("ada", "ada@x.io");
		await addUserMember("owner", workspaceId, {
			email: "ada@x.io",
			role: "editor",
		});
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Review it",
		});

		const created = await recordAttention("ada", {
			workspaceId,
			reason: "assigned",
			subjectKind: "issue",
			subjectId: issue.id,
			actorKind: "user",
			actorId: "owner",
		});
		expect(created).toEqual(
			expect.objectContaining({
				userId: "ada",
				workspaceId,
				reason: "assigned",
				subjectKind: "issue",
				subjectId: issue.id,
				conversationId: null,
				messageId: null,
				actorKind: "user",
				actorId: "owner",
				readAt: null,
				createdAt: expect.any(Date),
			}),
		);

		const inbox = await listAttention("ada");
		expect(inbox.items).toEqual([
			{
				...created,
				issueId: null,
				workspaceName: "Paper",
				issueNumber: issue.number,
				issueTitle: "Review it",
				conversationTitle: null,
				actorName: "owner",
			},
		]);
		expect(inbox.next).toBeUndefined();
		expect((await listAttention("owner")).items).toEqual([]);
	});

	it("refuses a non-Member target and a subject that target cannot see", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		const other = await createWorkspace("owner", { name: "Other" });
		await addUser("ada", "ada@x.io");
		await addUser("bob", "bob@x.io");
		await addUser("eve", "eve@x.io");
		await addUserMember("owner", workspaceId, {
			email: "ada@x.io",
			role: "editor",
		});
		await addUserMember("owner", workspaceId, {
			email: "bob@x.io",
			role: "editor",
		});
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Here",
		});
		const elsewhere = await createIssue("user", "owner", other, {
			title: "There",
		});
		const openConversation = await newConversation("owner", workspaceId);
		const otherConversation = await newConversation("owner", other);
		const openMessage = await say(openConversation, "user", "owner");
		const otherMessage = await say(otherConversation, "user", "owner");

		const record = (
			userId: string,
			subjectKind: "issue" | "message",
			subjectId: string,
		) =>
			recordAttention(userId, {
				workspaceId,
				reason: "mention",
				subjectKind,
				subjectId,
				actorKind: "user",
				actorId: "owner",
			});

		// not a Workspace Member: the Workspace reads as missing
		await expect(record("eve", "issue", issue.id)).rejects.toMatchObject({
			field: "workspace",
			code: "not_found",
		});
		// a subject from another Workspace, or a message in another Workspace's Conversation, reads as missing
		await expect(record("ada", "issue", elsewhere.id)).rejects.toMatchObject({
			field: "subjectId",
			code: "not_found",
		});
		await expect(
			record("bob", "message", String(otherMessage)),
		).rejects.toMatchObject({
			field: "subjectId",
			code: "not_found",
		});
		// the same subject is visible to the Workspace's Members
		expect(await record("ada", "issue", issue.id)).toBeDefined();
		expect(await record("bob", "message", String(openMessage))).toBeDefined();
	});

	it("keeps one unread row per reason and subject, and inserts again after it is read", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addUser("ada", "ada@x.io");
		await addUserMember("owner", workspaceId, {
			email: "ada@x.io",
			role: "editor",
		});
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Review it",
		});
		const record = () =>
			recordAttention("ada", {
				workspaceId,
				reason: "assigned",
				subjectKind: "issue",
				subjectId: issue.id,
				actorKind: "user",
				actorId: "owner",
			});

		const first = inserted(await record());
		expect(await record()).toBeUndefined();
		expect((await listAttention("ada")).items).toHaveLength(1);

		await markAttentionRead("ada", first.id);
		const again = inserted(await record());
		expect(again.id).not.toBe(first.id);
		expect((await listAttention("ada")).items).toHaveLength(2);
		expect(
			(await listAttention("ada", { unread: true })).items.map((row) => row.id),
		).toEqual([again.id]);

		// a different reason on the same subject is its own row
		expect(
			await recordAttention("ada", {
				workspaceId,
				reason: "mention",
				subjectKind: "issue",
				subjectId: issue.id,
				actorKind: "user",
				actorId: "owner",
			}),
		).toBeDefined();
		expect((await listAttention("ada")).items).toHaveLength(3);
	});

	it("enriches an Issue Attention with the Workspace, Issue and actor name", async () => {
		await addUser("owner", "owner@x.io", "Owner Name");
		await addUser("ada", "ada@x.io", "Ada Lovelace");
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addUserMember("owner", workspaceId, {
			email: "ada@x.io",
			role: "editor",
		});
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Review it",
		});
		await recordAssignedAttention(
			{ actorKind: "user", actorId: "ada" },
			{ workspaceId, issueId: issue.id },
			{ actorKind: "user", actorId: "owner" },
		);

		const [row] = (await listAttention("ada")).items;
		expect(row).toEqual(
			expect.objectContaining({
				reason: "assigned",
				subjectId: issue.id,
				workspaceName: "Paper",
				issueNumber: issue.number,
				issueTitle: "Review it",
				actorKind: "user",
				actorId: "owner",
				actorName: "Owner Name",
			}),
		);
	});

	it("names an Agent actor from its definition, falling back to its id, and leaves system null", async () => {
		await addUser("owner", "owner@x.io");
		await addUser("ada", "ada@x.io");
		await addAgent("helper", "Helper");
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addUserMember("owner", workspaceId, {
			email: "ada@x.io",
			role: "editor",
		});
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Names",
		});
		const record = (
			reason: "mention" | "reply" | "question" | "run_failed",
			actorKind: "user" | "agent" | "system",
			actorId: string,
		) =>
			recordAttention("ada", {
				workspaceId,
				reason,
				subjectKind: "issue",
				subjectId: issue.id,
				actorKind,
				actorId,
			});

		await record("mention", "agent", "helper");
		await record("reply", "agent", "ghost-agent");
		await record("question", "system", "run");
		await record("run_failed", "user", "ghost-user");
		const byReason = new Map(
			(await listAttention("ada")).items.map((row) => [row.reason, row]),
		);
		expect(byReason.get("mention")?.actorName).toBe("Helper");
		expect(byReason.get("reply")?.actorName).toBe("ghost-agent");
		expect(byReason.get("question")?.actorName).toBeNull();
		expect(byReason.get("run_failed")?.actorName).toBe("ghost-user");
	});

	it("resolves Issue fields through a comment Conversation and keeps conversation title as fallback", async () => {
		await addUser("owner", "owner@x.io");
		await addUser("ada", "ada@x.io");
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addUserMember("owner", workspaceId, {
			email: "ada@x.io",
			role: "editor",
		});
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Commented",
		});
		const linked = await newConversation("owner", workspaceId, null, {
			issueId: issue.id,
			title: "Issue comments",
		});
		const linkedMessage = await say(linked, "user", "owner");
		await recordMentionAttention(
			"ada",
			{ workspaceId, conversationId: linked, messageId: linkedMessage },
			{ actorKind: "user", actorId: "owner" },
		);
		const plain = await newConversation("owner", workspaceId, null, {
			title: "Team chat",
		});
		const plainMessage = await say(plain, "user", "owner");
		await recordMentionAttention(
			"ada",
			{ workspaceId, conversationId: plain, messageId: plainMessage },
			{ actorKind: "user", actorId: "owner" },
		);

		const byConversation = new Map(
			(await listAttention("ada")).items.map((row) => [
				row.conversationId,
				row,
			]),
		);
		expect(byConversation.get(linked)).toEqual(
			expect.objectContaining({
				issueId: issue.id,
				workspaceName: "Paper",
				issueNumber: issue.number,
				issueTitle: "Commented",
				conversationTitle: "Issue comments",
			}),
		);
		expect(byConversation.get(plain)).toEqual(
			expect.objectContaining({
				issueId: null,
				workspaceName: "Paper",
				issueNumber: null,
				issueTitle: null,
				conversationTitle: "Team chat",
			}),
		);
	});

	it("filters by Workspace, reason and read state, newest first with a stable cursor", async () => {
		const a = await createWorkspace("owner", { name: "A" });
		const b = await createWorkspace("owner", { name: "B" });
		await addUser("ada", "ada@x.io");
		for (const workspaceId of [a, b])
			await addUserMember("owner", workspaceId, {
				email: "ada@x.io",
				role: "editor",
			});
		const [a1, a2, a4] = await Promise.all(
			[1, 2, 4].map((n) => createIssue("user", "owner", a, { title: `A${n}` })),
		);
		const b3 = await createIssue("user", "owner", b, { title: "B3" });
		const record = (
			workspaceId: string,
			reason: "assigned" | "mention" | "reply",
			subjectId: string,
		) =>
			recordAttention("ada", {
				workspaceId,
				reason,
				subjectKind: "issue",
				subjectId,
				actorKind: "user",
				actorId: "owner",
			});
		const r1 = inserted(await record(a, "assigned", a1.id));
		const r2 = inserted(await record(a, "mention", a2.id));
		const r3 = inserted(await record(b, "assigned", b3.id));
		const r4 = inserted(await record(a, "assigned", a4.id));

		expect(
			(await listAttention("ada", { workspaceId: a })).items.map((r) => r.id),
		).toEqual([r4.id, r2.id, r1.id]);
		expect(
			(await listAttention("ada", { reason: "assigned" })).items.map(
				(r) => r.id,
			),
		).toEqual([r4.id, r3.id, r1.id]);

		await markAttentionRead("ada", r1.id);
		expect(
			(await listAttention("ada", { unread: true })).items.map((r) => r.id),
		).toEqual([r4.id, r3.id, r2.id]);
		expect(
			(await listAttention("ada", { unread: false })).items.map((r) => r.id),
		).toEqual([r1.id]);

		const first = await listAttention("ada", { limit: 2 });
		expect(first.items.map((r) => r.id)).toEqual([r4.id, r3.id]);
		expect(first.next).toBeDefined();
		const second = await listAttention("ada", {
			limit: 2,
			cursor: first.next,
		});
		expect(second.items.map((r) => r.id)).toEqual([r2.id, r1.id]);
		expect(second.next).toBeUndefined();
	});

	it("refuses a reason, subject kind or actor kind the Inbox does not define", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addUser("ada", "ada@x.io");
		await addUserMember("owner", workspaceId, {
			email: "ada@x.io",
			role: "editor",
		});
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Shape",
		});
		const base = {
			workspaceId,
			reason: "assigned" as const,
			subjectKind: "issue" as const,
			subjectId: issue.id,
			actorKind: "user" as const,
			actorId: "owner",
		};
		await expect(
			recordAttention("ada", { ...base, reason: "nope" as never }),
		).rejects.toMatchObject({ field: "reason", code: "invalid" });
		await expect(
			recordAttention("ada", { ...base, subjectKind: "link" as never }),
		).rejects.toMatchObject({ field: "subjectKind", code: "invalid" });
		await expect(
			recordAttention("ada", { ...base, actorKind: "admin" as never }),
		).rejects.toMatchObject({ field: "actorKind", code: "invalid" });
	});

	it("marks only this User's matching rows read, never another User's", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addUser("ada", "ada@x.io");
		await addUser("bob", "bob@x.io");
		for (const email of ["ada@x.io", "bob@x.io"])
			await addUserMember("owner", workspaceId, { email, role: "editor" });
		const [first, second] = await Promise.all([
			createIssue("user", "owner", workspaceId, { title: "One" }),
			createIssue("user", "owner", workspaceId, { title: "Two" }),
		]);
		const record = (
			userId: string,
			reason: "assigned" | "mention",
			subjectId: string,
		) =>
			recordAttention(userId, {
				workspaceId,
				reason,
				subjectKind: "issue",
				subjectId,
				actorKind: "user",
				actorId: "owner",
			});
		await record("ada", "assigned", first.id);
		const adaMention = inserted(await record("ada", "mention", second.id));
		const bobAssigned = inserted(await record("bob", "assigned", first.id));

		expect(await markAllAttentionRead("ada", { reason: "assigned" })).toBe(1);
		expect(
			(await listAttention("ada", { unread: true })).items.map((r) => r.id),
		).toEqual([adaMention.id]);
		expect(
			(await listAttention("bob", { unread: true })).items.map((r) => r.id),
		).toEqual([bobAssigned.id]);

		// another User's row is not addressable, and stays unread
		expect(await markAttentionRead("bob", adaMention.id)).toBeUndefined();
		expect(
			(await listAttention("ada", { unread: true })).items.map((r) => r.id),
		).toEqual([adaMention.id]);
		expect(await markAllAttentionRead("ada")).toBe(1);
		expect((await listAttention("ada", { unread: true })).items).toEqual([]);
		expect(
			(await listAttention("bob", { unread: true })).items.map((r) => r.id),
		).toEqual([bobAssigned.id]);
	});

	it("drops a removed User's Attention for the Workspace and keeps other Workspaces' rows", async () => {
		await addUser("owner", "owner@x.io");
		await addUser("ada", "ada@x.io");
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		const otherWorkspaceId = await createWorkspace("owner", { name: "Other" });
		for (const id of [workspaceId, otherWorkspaceId])
			await addUserMember("owner", id, {
				email: "ada@x.io",
				role: "editor",
			});
		const hereIssue = await createIssue("user", "owner", workspaceId, {
			title: "Assigned here",
		});
		const otherIssue = await createIssue("user", "owner", otherWorkspaceId, {
			title: "Assigned elsewhere",
		});
		for (const [subjectWorkspaceId, subjectId] of [
			[workspaceId, hereIssue.id],
			[otherWorkspaceId, otherIssue.id],
		])
			await recordAttention("ada", {
				workspaceId: subjectWorkspaceId,
				reason: "assigned",
				subjectKind: "issue",
				subjectId,
				actorKind: "user",
				actorId: "owner",
			});

		expect(
			(await listAttention("ada")).items.map((row) => row.workspaceId).sort(),
		).toEqual([workspaceId, otherWorkspaceId].sort());

		await removeMember("owner", workspaceId, {
			actorKind: "user",
			actorId: "ada",
		});

		const remaining = await listAttention("ada");
		expect(
			remaining.items.map((row) => ({
				workspaceId: row.workspaceId,
				subjectId: row.subjectId,
			})),
		).toEqual([{ workspaceId: otherWorkspaceId, subjectId: otherIssue.id }]);
	});

	it("notifies a mentioned User about the message, once while unread", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addUser("ada", "ada@x.io");
		await addUser("bob", "bob@x.io");
		for (const email of ["ada@x.io", "bob@x.io"])
			await addUserMember("owner", workspaceId, { email, role: "editor" });
		const thread = await newConversation("owner", workspaceId);
		const messageId = await say(thread, "user", "owner");

		await recordMentionAttention(
			"ada",
			{ workspaceId, conversationId: thread, messageId },
			{ actorKind: "user", actorId: "owner" },
		);
		const [row] = (await listAttention("ada")).items;
		expect(row).toEqual(
			expect.objectContaining({
				reason: "mention",
				subjectKind: "message",
				subjectId: String(messageId),
				conversationId: thread,
				messageId,
				actorKind: "user",
				actorId: "owner",
			}),
		);
		expect((await listAttention("bob")).items).toEqual([]);

		await recordMentionAttention(
			"ada",
			{ workspaceId, conversationId: thread, messageId },
			{ actorKind: "user", actorId: "owner" },
		);
		expect((await listAttention("ada")).items).toHaveLength(1);
	});

	it("notifies the Conversation's User authors, never the sender or an Agent", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		for (const id of ["ada", "bob", "carol"]) await addUser(id, `${id}@x.io`);
		await addAgent("helper", "Helper");
		for (const email of ["ada@x.io", "bob@x.io", "carol@x.io"])
			await addUserMember("owner", workspaceId, { email, role: "editor" });
		await addAgentMember("owner", workspaceId, {
			agentId: "helper",
			role: "viewer",
		});

		const conversation = await newConversation("owner", workspaceId);
		await say(conversation, "user", "owner");
		const adaReply = await say(conversation, "user", "ada");
		await recordReplyAttention(
			{ workspaceId, conversationId: conversation, messageId: adaReply },
			{ actorKind: "user", actorId: "ada" },
		);
		const repliesTo = async (userId: string) =>
			(await listAttention(userId, { reason: "reply" })).items.map(
				(row) => row.subjectId,
			);
		expect(await repliesTo("owner")).toEqual([String(adaReply)]);
		expect(await repliesTo("ada")).toEqual([]);
		expect(await repliesTo("bob")).toEqual([]);
		expect(await repliesTo("carol")).toEqual([]);
		expect(await repliesTo("helper")).toEqual([]);

		// an Agent reply notifies the User authors, not the Agent itself
		const helperMessage = await say(conversation, "agent", "helper");
		await recordReplyAttention(
			{ workspaceId, conversationId: conversation, messageId: helperMessage },
			{ actorKind: "agent", actorId: "helper" },
		);
		expect(await repliesTo("owner")).toEqual([
			String(helperMessage),
			String(adaReply),
		]);
		expect(await repliesTo("ada")).toEqual([String(helperMessage)]);
		expect(await repliesTo("bob")).toEqual([]);

		// a User reply notifies the other authors, never the sender
		const bobMessage = await say(conversation, "user", "bob");
		await recordReplyAttention(
			{ workspaceId, conversationId: conversation, messageId: bobMessage },
			{ actorKind: "user", actorId: "bob" },
		);
		expect(await repliesTo("owner")).toEqual([
			String(bobMessage),
			String(helperMessage),
			String(adaReply),
		]);
		expect(await repliesTo("ada")).toEqual([
			String(bobMessage),
			String(helperMessage),
		]);
		// the sender is skipped, even when they are an author
		expect(await repliesTo("bob")).toEqual([]);
	});

	it("notifies a User added as an Issue Participant, but never an Agent", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addUser("ada", "ada@x.io");
		await addUserMember("owner", workspaceId, {
			email: "ada@x.io",
			role: "editor",
		});
		await addAgent("helper", "Helper");
		await addAgentMember("owner", workspaceId, {
			agentId: "helper",
			role: "viewer",
		});
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Work",
		});
		const actor = { actorKind: "user" as const, actorId: "owner" };

		await recordAssignedAttention(
			{ actorKind: "user", actorId: "ada" },
			{ workspaceId, issueId: issue.id },
			actor,
		);
		expect((await listAttention("ada")).items).toEqual([
			expect.objectContaining({
				reason: "assigned",
				subjectKind: "issue",
				subjectId: issue.id,
				actorKind: "user",
				actorId: "owner",
			}),
		]);

		await recordAssignedAttention(
			{ actorKind: "agent", actorId: "helper" },
			{ workspaceId, issueId: issue.id },
			actor,
		);
		expect((await listAttention("helper")).items).toEqual([]);
	});

	it("does not notify a User who adds themselves as an Issue Participant", async () => {
		await addUser("owner", "owner@x.io");
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Join my own",
		});

		await recordAssignedAttention(
			{ actorKind: "user", actorId: "owner" },
			{ workspaceId, issueId: issue.id },
			{ actorKind: "user", actorId: "owner" },
		);
		expect(
			(await listAttention("owner", { reason: "assigned" })).items,
		).toEqual([]);
	});

	it("notifies a Question or failed Run's Sponsor, starter and Issue Participants", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		for (const id of ["ada", "bob", "carol"]) await addUser(id, `${id}@x.io`);
		await addAgent("helper", "Helper");
		for (const email of ["ada@x.io", "bob@x.io", "carol@x.io"])
			await addUserMember("owner", workspaceId, { email, role: "editor" });
		await addAgentMember("owner", workspaceId, {
			agentId: "helper",
			role: "viewer",
		});
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Linked",
			participantIds: [
				{ actorKind: "user", actorId: "bob" },
				{ actorKind: "agent", actorId: "helper" },
			],
		});
		const conversation = await newConversation("owner", workspaceId, "ada");

		const inbox = async (userId: string, reason: "question" | "run_failed") =>
			(await listAttention(userId, { reason })).items.map(
				(row) => row.subjectId,
			);

		await recordAgentAttention({
			workspaceId,
			reason: "question",
			subjectKind: "issue",
			subjectId: issue.id,
			conversationId: conversation,
			agentId: "helper",
		});
		for (const userId of ["owner", "ada", "bob"])
			expect(await inbox(userId, "question")).toEqual([issue.id]);
		expect(await inbox("carol", "question")).toEqual([]);
		// one unread row per recipient and subject
		await recordAgentAttention({
			workspaceId,
			reason: "question",
			subjectKind: "issue",
			subjectId: issue.id,
			conversationId: conversation,
			agentId: "helper",
		});
		expect(await inbox("owner", "question")).toEqual([issue.id]);

		// a failed Run notifies the same people, under its own reason
		await recordAgentAttention({
			workspaceId,
			reason: "run_failed",
			subjectKind: "issue",
			subjectId: issue.id,
			conversationId: conversation,
			agentId: "helper",
		});
		for (const userId of ["owner", "ada", "bob"])
			expect(await inbox(userId, "run_failed")).toEqual([issue.id]);
		expect(await inbox("carol", "run_failed")).toEqual([]);
	});
});

/** A public comment in an Issue's shared comment Conversation. */
const publicComment = async (
	conversationId: string,
	authorKind: "user" | "agent",
	authorId: string,
) =>
	(
		await db
			.insert(schema.message)
			.values({
				conversationId,
				authorKind,
				authorId,
				message: { role: "assistant", content: [] },
				model: "m",
				thinkingLevel: "off",
			})
			.returning({ id: schema.message.id })
	)[0].id;

/** One Agent's execution root on an Issue. */
const executionRoot = async (
	workspaceId: string,
	issueId: string,
	agentId: string,
	userId: string,
	values: Partial<typeof schema.conversation.$inferInsert> = {},
) =>
	(
		await db
			.insert(schema.conversation)
			.values({
				userId,
				workspaceId,
				issueId,
				purpose: "issue_execution",
				humanEnabled: true,
				agentId,
				...values,
			})
			.returning({ id: schema.conversation.id })
	)[0].id;

describe.skipIf(!url)("Workspace Work aggregation (Postgres)", () => {
	beforeEach(async () => {
		await db.execute(sql`truncate workspace, limits, agent, "user" cascade`);
	});

	it("aggregates a waiting Agent and a running Agent on one Issue separately, keeping a read pending Question", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		for (const id of ["ada", "bob"]) await addUser(id, `${id}@x.io`);
		await addAgent("helper", "Helper");
		await addAgent("other", "Other");
		await addUserMember("owner", workspaceId, {
			email: "ada@x.io",
			role: "editor",
		});
		for (const agentId of ["helper", "other"])
			await addAgentMember("owner", workspaceId, {
				agentId,
				role: "editor",
				sponsorUserId: "ada",
			});
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Mixed work",
		});
		const comments = await newConversation("owner", workspaceId, null, {
			issueId: issue.id,
			title: "Issue comments",
		});
		const publicQuestion = await publicComment(comments, "agent", "helper");

		const helper = await executionRoot(
			workspaceId,
			issue.id,
			"helper",
			"owner",
			{
				awaitingReply: true,
			},
		);
		const [question] = await db
			.insert(schema.issueQuestion)
			.values({
				workspaceId,
				issueId: issue.id,
				agentId: "helper",
				conversationId: helper,
				publicMessageId: publicQuestion,
				question: "Which price?",
				status: "pending",
			})
			.returning({ id: schema.issueQuestion.id });
		const attention = inserted(
			await recordAttention("ada", {
				workspaceId,
				reason: "question",
				subjectKind: "message",
				subjectId: String(publicQuestion),
				conversationId: helper,
				messageId: publicQuestion,
				actorKind: "agent",
				actorId: "helper",
			}),
		);
		await markAttentionRead("ada", attention.id);
		const running = await executionRoot(
			workspaceId,
			issue.id,
			"other",
			"owner",
			{
				status: "running",
			},
		);

		const page = await listWork("ada");
		const needsMe = page.items.filter((item) =>
			item.categories.includes("needs_me"),
		);
		const inProgress = page.items.filter((item) =>
			item.categories.includes("in_progress"),
		);

		expect(needsMe).toEqual([
			expect.objectContaining({
				id: question.id,
				kind: "question",
				workspaceId,
				workspaceName: "Paper",
				issueId: issue.id,
				issueNumber: issue.number,
				issueTitle: "Mixed work",
				agentId: "helper",
				agentName: "Helper",
				conversationId: helper,
				questionId: question.id,
				messageId: publicQuestion,
				hash: `issue-question-${publicQuestion}`,
				attentionId: attention.id,
				readAt: expect.any(Date),
			}),
		]);
		expect(inProgress).toEqual([
			expect.objectContaining({
				id: running,
				kind: "execution",
				workspaceId,
				issueId: issue.id,
				agentId: "other",
				agentName: "Other",
				conversationId: running,
				hash: `issue-execution-${running}`,
			}),
		]);
		// the Question Attention row is not a second item for the same source
		expect(page.items).toHaveLength(2);
		// reading the notification does not clear the pending Question from Priority / needs me,
		// while the unread-only filter no longer includes it
		expect(
			(await listWork("ada", { group: "priority" })).items.map(
				(item) => item.id,
			),
		).toEqual(expect.arrayContaining([question.id]));
		expect(
			(await listWork("ada", { unread: true })).items.map((item) => item.id),
		).not.toContain(question.id);
	});
	it("keeps mention and reply Attention from a Workspace Conversation without an Issue", async () => {
		await addUser("owner", "owner@x.io");
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addUser("ada", "ada@x.io");
		await addUserMember("owner", workspaceId, {
			email: "ada@x.io",
			role: "editor",
		});
		const conversation = await newConversation("owner", workspaceId, null, {
			title: "Team chat",
		});
		const ownerMessage = await say(conversation, "user", "owner");
		const adaMessage = await say(conversation, "user", "ada");
		await recordMentionAttention(
			"ada",
			{ workspaceId, conversationId: conversation, messageId: ownerMessage },
			{ actorKind: "user", actorId: "owner" },
		);
		await recordReplyAttention(
			{ workspaceId, conversationId: conversation, messageId: adaMessage },
			{ actorKind: "user", actorId: "ada" },
		);

		const mention = (await listWork("ada")).items.find(
			(item) => item.kind === "mention",
		);
		expect(mention).toEqual(
			expect.objectContaining({
				kind: "mention",
				workspaceId,
				workspaceName: "Paper",
				issueId: null,
				issueNumber: null,
				issueTitle: null,
				issueStatus: null,
				conversationId: conversation,
				messageId: ownerMessage,
				hash: undefined,
				actorName: "owner",
				unread: true,
				categories: ["needs_me"],
			}),
		);
		const reply = (await listWork("owner")).items.find(
			(item) => item.kind === "reply",
		);
		expect(reply).toEqual(
			expect.objectContaining({
				kind: "reply",
				workspaceId,
				issueId: null,
				issueNumber: null,
				issueTitle: null,
				issueStatus: null,
				conversationId: conversation,
				messageId: adaMessage,
				hash: undefined,
				actorName: "ada",
				unread: true,
				categories: [],
			}),
		);
		expect(
			(await listWork("ada", { scope: "workspace", workspaceId })).items.find(
				(item) => item.kind === "mention",
			)?.conversationId,
		).toBe(conversation);
	});

	it("aggregates failures, pending review, recent deliveries and unhanded drafts with the workspace scope", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		const otherWorkspace = await createWorkspace("owner", { name: "Other" });
		for (const id of ["ada", "bob"]) await addUser(id, `${id}@x.io`);
		await addAgent("helper", "Helper");
		await addAgent("ownerbot", "Owner Bot");
		for (const id of [workspaceId, otherWorkspace])
			await addUserMember("owner", id, {
				email: "ada@x.io",
				role: "editor",
			});
		await addAgentMember("owner", workspaceId, {
			agentId: "helper",
			role: "editor",
			sponsorUserId: "ada",
		});
		await addAgentMember("owner", workspaceId, {
			agentId: "ownerbot",
			role: "editor",
			sponsorUserId: "owner",
		});
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Review and deliver",
			participantIds: [{ actorKind: "user", actorId: "ada" }],
		});
		const comments = await newConversation("owner", workspaceId, null, {
			issueId: issue.id,
			title: "Issue comments",
		});
		const failed = await executionRoot(
			workspaceId,
			issue.id,
			"helper",
			"owner",
			{
				status: "failed",
				failure: "spending_limit",
			},
		);
		const deliverPublic = await publicComment(comments, "agent", "helper");
		const [deliverable] = await db
			.insert(schema.issueDeliverable)
			.values({
				workspaceId,
				issueId: issue.id,
				agentId: "helper",
				conversationId: failed,
				publicMessageId: deliverPublic,
				deliveryKey: "d1",
			})
			.returning({ id: schema.issueDeliverable.id });
		const reviewedPublic = await publicComment(comments, "agent", "helper");
		const [reviewed] = await db
			.insert(schema.issueDeliverable)
			.values({
				workspaceId,
				issueId: issue.id,
				agentId: "helper",
				conversationId: failed,
				publicMessageId: reviewedPublic,
				deliveryKey: "d2",
				reviewedAt: new Date(),
				reviewedById: "ada",
			})
			.returning({ id: schema.issueDeliverable.id });
		const draft = await createIssue("user", "owner", workspaceId, {
			title: "Unhanded draft",
			participantIds: [{ actorKind: "user", actorId: "ada" }],
		});
		// a Workspace home shows other people's Issues in the same Workspace
		const unrelated = await createIssue("user", "owner", workspaceId, {
			title: "Someone else's work",
		});
		const unrelatedRun = await executionRoot(
			workspaceId,
			unrelated.id,
			"ownerbot",
			"owner",
			{ status: "running" },
		);
		const otherIssue = await createIssue("user", "owner", otherWorkspace, {
			title: "Elsewhere",
			participantIds: [{ actorKind: "user", actorId: "ada" }],
		});

		const mine = await listWork("ada");
		const byKind = (kind: string) =>
			mine.items.filter((item) => item.kind === kind);
		expect(byKind("run_failed")).toEqual([
			expect.objectContaining({
				id: failed,
				hash: `issue-execution-${failed}`,
				failure: "spending_limit",
				agentName: "Helper",
			}),
		]);
		expect(
			byKind("delivery")
				.map((item) => item.id)
				.sort(),
		).toEqual([deliverable.id, reviewed.id].sort());
		expect(
			byKind("delivery").find((item) => item.id === deliverable.id),
		).toMatchObject({
			categories: expect.arrayContaining(["needs_me", "delivery"]),
			hash: `issue-delivery-${deliverPublic}`,
			reviewedAt: null,
		});
		expect(
			byKind("delivery").find((item) => item.id === reviewed.id),
		).toMatchObject({
			categories: ["delivery"],
			reviewedAt: expect.any(Date),
		});
		expect(
			byKind("draft")
				.map((item) => item.id)
				.sort(),
		).toEqual([draft.id, otherIssue.id].sort());
		expect(byKind("execution")).toEqual([]);
		expect(mine.items.some((item) => item.issueId === otherIssue.id)).toBe(
			true,
		);
		expect(mine.items.some((item) => item.issueId === unrelated.id)).toBe(
			false,
		);

		// a Workspace home shows all of that Workspace's work, including unrelated running executions
		const home = await listWork("ada", {
			scope: "workspace",
			workspaceId,
		});
		expect(home.items.filter((item) => item.kind === "execution")).toEqual([
			expect.objectContaining({
				id: unrelatedRun,
				issueId: unrelated.id,
				hash: `issue-execution-${unrelatedRun}`,
			}),
		]);
		expect(home.items.some((item) => item.issueId === draft.id)).toBe(true);
		expect(home.items.some((item) => item.issueId === otherIssue.id)).toBe(
			false,
		);

		// filters work server-side
		expect(
			(await listWork("ada", { category: "needs_me" })).items.map(
				(item) => item.kind,
			),
		).toEqual(expect.arrayContaining(["run_failed", "delivery"]));
		expect(
			(await listWork("ada", { category: "needs_me" })).items.some(
				(item) => item.kind === "draft",
			),
		).toBe(false);
		expect(
			(await listWork("ada", { kind: "draft" })).items.map((item) => item.id),
		).toEqual(expect.arrayContaining([draft.id, otherIssue.id]));
		expect(
			(await listWork("ada", { category: "delivery" })).items.map(
				(item) => item.id,
			),
		).toEqual(expect.arrayContaining([deliverable.id, reviewed.id]));
		expect(
			new Set(
				(await listWork("ada", { workspaceId: otherWorkspace })).items.map(
					(item) => item.issueId,
				),
			),
		).toEqual(new Set([otherIssue.id]));
		expect(
			(await listWork("ada", { kind: "review" })).items.map((item) => item.id),
		).toEqual([deliverable.id]);
	});

	it("keeps an unhanded draft recoverable but never as needing me, and keeps personal work to its owner", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		for (const id of ["ada", "bob"]) await addUser(id, `${id}@x.io`);
		await addAgent("helper", "Helper");
		await addAgent("ownerbot", "Owner Bot");
		for (const id of ["ada", "bob"])
			await addUserMember("owner", workspaceId, {
				email: `${id}@x.io`,
				role: "editor",
			});
		await addAgentMember("owner", workspaceId, {
			agentId: "helper",
			role: "editor",
			sponsorUserId: "ada",
		});
		await addAgentMember("owner", workspaceId, {
			agentId: "ownerbot",
			role: "editor",
			sponsorUserId: "owner",
		});

		const draft = await createIssue("user", "bob", workspaceId, {
			title: "Human draft",
			participantIds: [{ actorKind: "user", actorId: "ada" }],
		});
		const other = await createIssue("user", "owner", workspaceId, {
			title: "Someone else's work",
		});
		const otherRun = await executionRoot(
			workspaceId,
			other.id,
			"helper",
			"owner",
			{ status: "running" },
		);
		await recordAttention("ada", {
			workspaceId,
			reason: "assigned",
			subjectKind: "issue",
			subjectId: other.id,
			actorKind: "user",
			actorId: "owner",
		});

		// the draft is still findable for the people it belongs to
		const bobDrafts = await listWork("bob", { kind: "draft" });
		expect(bobDrafts.items).toEqual([
			expect.objectContaining({
				kind: "draft",
				id: draft.id,
				issueId: draft.id,
			}),
		]);
		expect(bobDrafts.items[0].categories).toEqual([]);
		const adaDrafts = await listWork("ada", { kind: "draft" });
		expect(adaDrafts.items.map((item) => item.issueId)).toEqual([draft.id]);

		// lacking a valid execution never puts the draft in "needs me"
		expect(
			(await listWork("bob", { category: "needs_me" })).items.some(
				(item) => item.kind === "draft",
			),
		).toBe(false);
		expect(
			(await listWork("bob", { group: "priority" })).items.some(
				(item) => item.kind === "draft",
			),
		).toBe(false);

		// someone else's running Agent and Attention stay out of Bob's personal work and Inbox
		expect(
			(await listWork("bob")).items.some((item) => item.issueId === other.id),
		).toBe(false);
		expect(
			(await listAttention("bob")).items.some(
				(item) => item.issueId === other.id,
			),
		).toBe(false);
		// while Ada, the Sponsor and the assignee, sees them
		expect(
			(await listWork("ada")).items.some(
				(item) => item.kind === "execution" && item.id === otherRun,
			),
		).toBe(true);
		expect(
			(await listAttention("ada")).items.map((item) => item.subjectId),
		).toEqual(expect.arrayContaining([draft.id, other.id]));
	});

	it("removes a revoked Member's work and hides an Issue they can no longer read", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addUser("ada", "ada@x.io");
		await addUserMember("owner", workspaceId, {
			email: "ada@x.io",
			role: "editor",
		});
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Private work",
			participantIds: [{ actorKind: "user", actorId: "ada" }],
		});
		await recordAssignedAttention(
			{ actorKind: "user", actorId: "ada" },
			{ workspaceId, issueId: issue.id },
			{ actorKind: "user", actorId: "owner" },
		);
		expect((await listWork("ada")).items.length).toBeGreaterThan(0);

		await removeMember("owner", workspaceId, {
			actorKind: "user",
			actorId: "ada",
		});
		expect((await listWork("ada")).items).toEqual([]);
		expect((await listAttention("ada")).items).toEqual([]);
		await expect(
			listWork("ada", { workspaceId, scope: "workspace" }),
		).rejects.toMatchObject({ field: "workspace", code: "not_found" });
		const { getIssue } = await import("./index.ts");
		await expect(
			getIssue("user", "ada", workspaceId, issue.id),
		).rejects.toMatchObject({ field: "workspace", code: "not_found" });
	});

	it("pages the whole result newest first without repeating or skipping items over a page", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addUser("ada", "ada@x.io");
		await addUserMember("owner", workspaceId, {
			email: "ada@x.io",
			role: "editor",
		});
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Many",
		});
		const ids: string[] = [];
		for (let index = 0; index < 5; index++) {
			const row = inserted(
				await recordAttention("ada", {
					workspaceId,
					reason: "assigned",
					subjectKind: "issue",
					subjectId: issue.id,
					actorKind: "user",
					actorId: "owner",
				}),
			);
			await db.execute(
				sql`update attention set created_at = ${new Date(`2026-01-0${index + 1}T00:00:00Z`)} where id = ${row.id}`,
			);
			// unique subject per row is not required for unread; mark read so each next insert is a new row
			await markAttentionRead("ada", row.id);
			ids.push(row.id);
		}
		const seen: string[] = [];
		let cursor: string | undefined;
		for (let guard = 0; guard < 10; guard++) {
			const page = await listWork("ada", {
				kind: "assigned",
				limit: 2,
				...(cursor ? { cursor } : {}),
			});
			expect(page.items.length).toBeLessThanOrEqual(2);
			seen.push(...page.items.map((item) => item.id));
			cursor = page.next;
			if (!cursor) break;
		}
		expect(seen).toEqual([...ids].reverse());
	});

	it("validates reason and relates draft Issues through consistent rules", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addUser("ada", "ada@x.io");
		await addUserMember("owner", workspaceId, {
			email: "ada@x.io",
			role: "editor",
		});
		await addAgent("helper", "Helper");
		await addAgentMember("owner", workspaceId, {
			agentId: "helper",
			role: "editor",
			sponsorUserId: "ada",
		});
		const revoked = await createIssue("user", "owner", workspaceId, {
			title: "Revoked draft",
		});
		await executionRoot(workspaceId, revoked.id, "helper", "owner", {
			revokedAt: new Date(),
		});
		const participant = await createIssue("user", "owner", workspaceId, {
			title: "Agent participant draft",
			participantIds: [{ actorKind: "agent", actorId: "helper" }],
		});
		const withAttention = await createIssue("user", "owner", workspaceId, {
			title: "Attention draft",
		});
		await recordAttention("ada", {
			workspaceId,
			reason: "assigned",
			subjectKind: "issue",
			subjectId: withAttention.id,
			actorKind: "user",
			actorId: "owner",
		});
		const drafts = (await listWork("ada")).items
			.filter((item) => item.kind === "draft")
			.map((item) => item.issueId);
		expect(drafts).toEqual(
			expect.arrayContaining([participant.id, withAttention.id]),
		);
		expect(drafts).not.toContain(revoked.id);
		await expect(listWork("ada", { reason: "nope" })).rejects.toMatchObject({
			field: "reason",
			code: "invalid",
		});
	});
});
