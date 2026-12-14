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
	createProject,
	listAttention,
	markAllAttentionRead,
	markAttentionRead,
	recordAttention,
	recordAgentAttention,
	recordAssignedAttention,
	recordMentionAttention,
	recordReplyAttention,
	recordThreadInviteAttention,
} = await import("./index.ts");

/** A row the test knows was inserted, rather than a deduplicated `undefined`. */
const inserted = <T>(row: T | undefined): T => {
	if (row === undefined) throw new Error("expected an inserted Attention");
	return row;
};

/** A User who has signed in at least once, as the email lookup reads them. */
const addUser = (id: string, email: string) =>
	db
		.insert(schema.user)
		.values({ id, name: id, email, lastActiveAt: new Date() });

/** An Agent Definition as the console stores it. */
const addAgent = (id: string, name: string) =>
	db.insert(schema.agent).values({
		id,
		definition: {
			id,
			name,
			description: "",
			instructions: "",
			pickable: true,
			default: false,
			skills: [],
		},
	});

const newThread = async (
	userId: string,
	projectId: string,
	visibility: "project" | "private" = "project",
	actorId: string | null = null,
) =>
	(
		await db
			.insert(schema.conversation)
			.values({ userId, projectId, visibility, actorId })
			.returning({ id: schema.conversation.id })
	)[0].id;

const invite = (
	conversationId: string,
	actorKind: "user" | "agent",
	actorId: string,
	addedById = "owner",
) =>
	db.insert(schema.threadParticipant).values({
		conversationId,
		actorKind,
		actorId,
		addedByKind: "user",
		addedById,
	});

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

describe.skipIf(!url)("Project Attention (Postgres)", () => {
	beforeEach(async () => {
		await db.execute(sql`truncate project, limits, agent, "user" cascade`);
	});

	it("records an Attention for one Member and lists it only for them", async () => {
		const projectId = await createProject("owner", { name: "Paper" });
		await addUser("ada", "ada@x.io");
		await addUserMember("owner", projectId, {
			email: "ada@x.io",
			role: "editor",
		});
		const issue = await createIssue("user", "owner", projectId, {
			title: "Review it",
		});

		const created = await recordAttention("ada", {
			projectId,
			reason: "assigned",
			subjectKind: "issue",
			subjectId: issue.id,
			actorKind: "user",
			actorId: "owner",
		});
		expect(created).toEqual(
			expect.objectContaining({
				userId: "ada",
				projectId,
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
		expect(inbox.items).toEqual([{ ...created, issueId: null }]);
		expect(inbox.next).toBeUndefined();
		expect((await listAttention("owner")).items).toEqual([]);
	});

	it("refuses a non-Member target and a subject that target cannot see", async () => {
		const projectId = await createProject("owner", { name: "Paper" });
		const other = await createProject("owner", { name: "Other" });
		await addUser("ada", "ada@x.io");
		await addUser("bob", "bob@x.io");
		await addUser("eve", "eve@x.io");
		await addUserMember("owner", projectId, {
			email: "ada@x.io",
			role: "editor",
		});
		await addUserMember("owner", projectId, {
			email: "bob@x.io",
			role: "editor",
		});
		const issue = await createIssue("user", "owner", projectId, {
			title: "Here",
		});
		const elsewhere = await createIssue("user", "owner", other, {
			title: "There",
		});
		const privateThread = await newThread("owner", projectId, "private");
		await invite(privateThread, "user", "ada");
		const openThread = await newThread("owner", projectId);
		const privateMessage = await say(privateThread, "user", "ada");
		const openMessage = await say(openThread, "user", "owner");

		const record = (
			userId: string,
			subjectKind: "thread" | "issue" | "message",
			subjectId: string,
		) =>
			recordAttention(userId, {
				projectId,
				reason: "mention",
				subjectKind,
				subjectId,
				actorKind: "user",
				actorId: "owner",
			});

		// not a Project Member: the Project reads as missing
		await expect(record("eve", "issue", issue.id)).rejects.toMatchObject({
			field: "project",
			code: "not_found",
		});
		// a subject from another Project, or a private Thread and its messages, read as missing
		await expect(record("ada", "issue", elsewhere.id)).rejects.toMatchObject({
			field: "subjectId",
			code: "not_found",
		});
		await expect(
			record("owner", "thread", privateThread),
		).rejects.toMatchObject({
			field: "subjectId",
			code: "not_found",
		});
		await expect(
			record("bob", "message", String(privateMessage)),
		).rejects.toMatchObject({
			field: "subjectId",
			code: "not_found",
		});
		// the same subject is visible to a participant and to a project Thread's Members
		expect(await record("ada", "thread", privateThread)).toBeDefined();
		expect(
			await record("ada", "message", String(privateMessage)),
		).toBeDefined();
		expect(await record("bob", "message", String(openMessage))).toBeDefined();
	});

	it("keeps one unread row per reason and subject, and inserts again after it is read", async () => {
		const projectId = await createProject("owner", { name: "Paper" });
		await addUser("ada", "ada@x.io");
		await addUserMember("owner", projectId, {
			email: "ada@x.io",
			role: "editor",
		});
		const issue = await createIssue("user", "owner", projectId, {
			title: "Review it",
		});
		const record = () =>
			recordAttention("ada", {
				projectId,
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
				projectId,
				reason: "mention",
				subjectKind: "issue",
				subjectId: issue.id,
				actorKind: "user",
				actorId: "owner",
			}),
		).toBeDefined();
		expect((await listAttention("ada")).items).toHaveLength(3);
	});

	it("filters by Project, reason and read state, newest first with a stable cursor", async () => {
		const a = await createProject("owner", { name: "A" });
		const b = await createProject("owner", { name: "B" });
		await addUser("ada", "ada@x.io");
		for (const projectId of [a, b])
			await addUserMember("owner", projectId, {
				email: "ada@x.io",
				role: "editor",
			});
		const [a1, a2, a4] = await Promise.all(
			[1, 2, 4].map((n) => createIssue("user", "owner", a, { title: `A${n}` })),
		);
		const b3 = await createIssue("user", "owner", b, { title: "B3" });
		const record = (
			projectId: string,
			reason: "assigned" | "mention" | "reply",
			subjectId: string,
		) =>
			recordAttention("ada", {
				projectId,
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
			(await listAttention("ada", { projectId: a })).items.map((r) => r.id),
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
		const projectId = await createProject("owner", { name: "Paper" });
		await addUser("ada", "ada@x.io");
		await addUserMember("owner", projectId, {
			email: "ada@x.io",
			role: "editor",
		});
		const issue = await createIssue("user", "owner", projectId, {
			title: "Shape",
		});
		const base = {
			projectId,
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
		const projectId = await createProject("owner", { name: "Paper" });
		await addUser("ada", "ada@x.io");
		await addUser("bob", "bob@x.io");
		for (const email of ["ada@x.io", "bob@x.io"])
			await addUserMember("owner", projectId, { email, role: "editor" });
		const [first, second] = await Promise.all([
			createIssue("user", "owner", projectId, { title: "One" }),
			createIssue("user", "owner", projectId, { title: "Two" }),
		]);
		const record = (
			userId: string,
			reason: "assigned" | "mention",
			subjectId: string,
		) =>
			recordAttention(userId, {
				projectId,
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

	it("notifies a mentioned User about the message, once while unread", async () => {
		const projectId = await createProject("owner", { name: "Paper" });
		await addUser("ada", "ada@x.io");
		await addUser("bob", "bob@x.io");
		for (const email of ["ada@x.io", "bob@x.io"])
			await addUserMember("owner", projectId, { email, role: "editor" });
		const thread = await newThread("owner", projectId);
		const messageId = await say(thread, "user", "owner");

		await recordMentionAttention(
			"ada",
			{ projectId, conversationId: thread, messageId },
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
			{ projectId, conversationId: thread, messageId },
			{ actorKind: "user", actorId: "owner" },
		);
		expect((await listAttention("ada")).items).toHaveLength(1);
	});

	it("notifies a private Thread's User participants and a project Thread's User authors, never the sender or an Agent", async () => {
		const projectId = await createProject("owner", { name: "Paper" });
		for (const id of ["ada", "bob", "carol"]) await addUser(id, `${id}@x.io`);
		await addAgent("helper", "Helper");
		for (const email of ["ada@x.io", "bob@x.io", "carol@x.io"])
			await addUserMember("owner", projectId, { email, role: "editor" });
		await addAgentMember("owner", projectId, {
			agentId: "helper",
			role: "viewer",
		});

		const privateThread = await newThread("owner", projectId, "private");
		for (const actorId of ["owner", "ada", "bob"]) {
			await invite(privateThread, "user", actorId);
		}
		await invite(privateThread, "agent", "helper");
		await say(privateThread, "user", "owner");
		const adaReply = await say(privateThread, "user", "ada");
		await recordReplyAttention(
			{ projectId, conversationId: privateThread, messageId: adaReply },
			{ actorKind: "user", actorId: "ada" },
		);
		const repliesTo = async (userId: string) =>
			(await listAttention(userId, { reason: "reply" })).items.map(
				(row) => row.subjectId,
			);
		expect(await repliesTo("owner")).toEqual([String(adaReply)]);
		expect(await repliesTo("bob")).toEqual([String(adaReply)]);
		expect(await repliesTo("ada")).toEqual([]);
		expect(await repliesTo("carol")).toEqual([]);
		expect(await repliesTo("helper")).toEqual([]);

		const openThread = await newThread("owner", projectId);
		await say(openThread, "user", "owner");
		const adaMessage = await say(openThread, "user", "ada");
		const helperMessage = await say(openThread, "agent", "helper");
		await recordReplyAttention(
			{ projectId, conversationId: openThread, messageId: helperMessage },
			{ actorKind: "agent", actorId: "helper" },
		);
		// private Thread rows come first; each new subject is a new row
		expect(await repliesTo("owner")).toEqual([
			String(helperMessage),
			String(adaReply),
		]);
		expect(await repliesTo("ada")).toEqual([String(helperMessage)]);
		expect(await repliesTo("bob")).toEqual([String(adaReply)]);
		expect(await repliesTo("carol")).toEqual([]);

		await recordReplyAttention(
			{ projectId, conversationId: openThread, messageId: adaMessage },
			{ actorKind: "user", actorId: "ada" },
		);
		expect(await repliesTo("owner")).toEqual([
			String(adaMessage),
			String(helperMessage),
			String(adaReply),
		]);
		expect(await repliesTo("ada")).not.toContain(String(adaMessage));
		// an author who has not spoken is not a recipient
		expect(await repliesTo("bob")).toEqual([String(adaReply)]);
		// ownerMessage only marks the owner as a User author
		expect(await repliesTo("owner")).toContain(String(helperMessage));
	});

	it("notifies a User added as an Issue Participant, but never an Agent", async () => {
		const projectId = await createProject("owner", { name: "Paper" });
		await addUser("ada", "ada@x.io");
		await addUserMember("owner", projectId, {
			email: "ada@x.io",
			role: "editor",
		});
		await addAgent("helper", "Helper");
		await addAgentMember("owner", projectId, {
			agentId: "helper",
			role: "viewer",
		});
		const issue = await createIssue("user", "owner", projectId, {
			title: "Work",
		});
		const actor = { actorKind: "user" as const, actorId: "owner" };

		await recordAssignedAttention(
			{ actorKind: "user", actorId: "ada" },
			{ projectId, issueId: issue.id },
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
			{ projectId, issueId: issue.id },
			actor,
		);
		expect((await listAttention("helper")).items).toEqual([]);
	});

	it("notifies a Question or failed Run's Sponsor, starter, Issue Participants and private Thread participants", async () => {
		const projectId = await createProject("owner", { name: "Paper" });
		for (const id of ["ada", "bob", "carol"]) await addUser(id, `${id}@x.io`);
		await addAgent("helper", "Helper");
		for (const email of ["ada@x.io", "bob@x.io", "carol@x.io"])
			await addUserMember("owner", projectId, { email, role: "editor" });
		await addAgentMember("owner", projectId, {
			agentId: "helper",
			role: "viewer",
		});
		const issue = await createIssue("user", "owner", projectId, {
			title: "Linked",
			participantIds: [
				{ actorKind: "user", actorId: "bob" },
				{ actorKind: "agent", actorId: "helper" },
			],
		});
		const thread = await newThread("owner", projectId, "project", "ada");
		await db
			.update(schema.conversation)
			.set({ issueId: issue.id })
			.where(sql`${schema.conversation.id} = ${thread}`);

		const inbox = async (userId: string, reason: "question" | "run_failed") =>
			(await listAttention(userId, { reason })).items.map(
				(row) => row.subjectId,
			);

		await recordAgentAttention({
			projectId,
			reason: "question",
			subjectKind: "thread",
			subjectId: thread,
			conversationId: thread,
			agentId: "helper",
		});
		for (const userId of ["owner", "ada", "bob"])
			expect(await inbox(userId, "question")).toEqual([thread]);
		expect(await inbox("carol", "question")).toEqual([]);
		// one unread row per recipient and subject
		await recordAgentAttention({
			projectId,
			reason: "question",
			subjectKind: "thread",
			subjectId: thread,
			conversationId: thread,
			agentId: "helper",
		});
		expect(await inbox("owner", "question")).toEqual([thread]);

		// a private Thread has no Issue participants: only its participants and the sponsor
		const privateThread = await newThread("owner", projectId, "private", "ada");
		for (const actorId of ["ada", "owner"])
			await invite(privateThread, "user", actorId);
		await invite(privateThread, "agent", "helper");
		await recordAgentAttention({
			projectId,
			reason: "run_failed",
			subjectKind: "thread",
			subjectId: privateThread,
			conversationId: privateThread,
			agentId: "helper",
		});
		expect(await inbox("owner", "run_failed")).toEqual([privateThread]);
		expect(await inbox("ada", "run_failed")).toEqual([privateThread]);
		expect(await inbox("bob", "run_failed")).toEqual([]);

		// an Issue subject reaches the Issue's User Participants
		await recordAgentAttention({
			projectId,
			reason: "run_failed",
			subjectKind: "issue",
			subjectId: issue.id,
			conversationId: thread,
			agentId: "helper",
		});
		for (const userId of ["owner", "ada"])
			expect(await inbox(userId, "run_failed")).toEqual([
				issue.id,
				privateThread,
			]);
		expect(await inbox("bob", "run_failed")).toEqual([issue.id]);
		expect(await inbox("carol", "run_failed")).toEqual([]);
	});

	it("notifies a User invited to a private Thread, and hides the Thread from a non-participant", async () => {
		const projectId = await createProject("owner", { name: "Paper" });
		await addUser("ada", "ada@x.io");
		await addUser("bob", "bob@x.io");
		for (const email of ["ada@x.io", "bob@x.io"])
			await addUserMember("owner", projectId, { email, role: "editor" });
		const thread = await newThread("owner", projectId, "private");
		await invite(thread, "user", "ada");
		const actor = { actorKind: "user" as const, actorId: "owner" };

		await recordThreadInviteAttention(
			"ada",
			{ projectId, conversationId: thread },
			actor,
		);
		expect((await listAttention("ada")).items).toEqual([
			expect.objectContaining({
				reason: "thread_invite",
				subjectKind: "thread",
				subjectId: thread,
				conversationId: thread,
				actorKind: "user",
				actorId: "owner",
			}),
		]);
		await expect(
			recordThreadInviteAttention(
				"bob",
				{ projectId, conversationId: thread },
				actor,
			),
		).rejects.toMatchObject({ field: "subjectId", code: "not_found" });
		expect((await listAttention("bob")).items).toEqual([]);
	});
});
