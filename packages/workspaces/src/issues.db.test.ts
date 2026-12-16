import { beforeEach, describe, expect, it } from "vitest";

// Needs a migrated, throwaway Postgres: TEST_DATABASE_URL is wiped before every test
const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;
const { db } = await import("@orqestra/db");
const schema = await import("@orqestra/db/schema");
const { eq, sql } = await import("drizzle-orm");
const {
	archiveWorkspace,
	createWorkspace,
	createStatus,
	addAgentMember,
	addUserMember,
	attachField,
	createField,
	listActivity,
	listAttention,
	listIssueTypes,
	listIssues,
	listStatuses,
	recordAssignedAttention,
	removeMember,
	removeParticipant,
	addParticipant,
	updateIssue,
	deleteIssue,
} = await import("./index.ts");
const { changeStatus } = await import("./index.ts");

const limitIssuesTo = (maxIssuesPerWorkspace: number) =>
	db.execute(
		sql`insert into limits (id, max_scheduled_tasks_per_user, min_firing_interval, timer_rings_per_user_message,
			unattended_max_steps, unattended_max_duration, max_subagent_depth, spending_limit, reset_time_zone,
			max_workspaces_per_user, max_collaborators_per_workspace, max_issues_per_workspace)
			values (1, 10, 3600, 10, 50, 1800, 2, '{"mode":"unlimited"}', 'UTC', 20, 20, ${maxIssuesPerWorkspace})`,
	);
const { createIssue, createIssueIn, getIssue, listParticipants } = await import(
	"./issues.ts"
);

/** A User who has signed in at least once, as the email lookup reads them. */
const addUser = (id: string, email: string | null) =>
	db
		.insert(schema.user)
		.values({ id, name: id, email, lastActiveAt: new Date() });

/** An Agent Definition as the console stores it: the name and description a Member list shows live in its JSON. */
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

describe.skipIf(!url)("Workspace Issues (Postgres)", () => {
	beforeEach(async () => {
		await db.execute(sql`truncate workspace, limits, agent, "user" cascade`);
	});

	it("creates an Issue with the default Type and Status and makes the creator a Participant", async () => {
		await addUser("owner", "owner@x.io");
		const workspaceId = await createWorkspace("owner", { name: "Paper" });

		const issue = await createIssue("user", "owner", workspaceId, {
			title: " Ship it ",
		});

		expect(issue).toEqual(
			expect.objectContaining({
				workspaceId,
				title: "Ship it",
				body: "",
				createdByKind: "user",
				createdById: "owner",
				priority: "normal",
			}),
		);
		const detail = await getIssue("user", "owner", workspaceId, issue.id);
		expect(detail.type).toEqual(
			expect.objectContaining({ name: "Task", isDefault: true }),
		);
		expect(detail.status).toEqual(
			expect.objectContaining({ name: "Todo", type: "todo" }),
		);
		expect(detail.participants).toEqual([
			expect.objectContaining({
				actorKind: "user",
				actorId: "owner",
				name: "owner",
			}),
		]);
		expect(detail.activity.map((event) => event.kind)).toEqual([
			"issue_created",
			"issue_participant_added",
		]);
	});

	it("numbers Issues sequentially from 1 within a Workspace and exposes number everywhere", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		const first = await createIssue("user", "owner", workspaceId, {
			title: "First",
		});
		const second = await createIssue("user", "owner", workspaceId, {
			title: "Second",
		});

		expect(first.number).toBe(1);
		expect(second.number).toBe(2);
		expect(
			(await getIssue("user", "owner", workspaceId, first.id)).issue.number,
		).toBe(1);
		expect(
			Object.fromEntries(
				(await listIssues("user", "owner", workspaceId)).issues.map((row) => [
					row.title,
					row.number,
				]),
			),
		).toEqual({ First: 1, Second: 2 });
	});

	it("allocates distinct consecutive numbers to concurrent creates", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		const created = await Promise.all(
			Array.from({ length: 8 }, (_, index) =>
				createIssue("user", "owner", workspaceId, { title: `Issue ${index}` }),
			),
		);
		expect(created.map((issue) => issue.number).sort((a, b) => a - b)).toEqual([
			1, 2, 3, 4, 5, 6, 7, 8,
		]);
	});

	it("numbers independently per Workspace and never reuses a deleted number", async () => {
		const paper = await createWorkspace("owner", { name: "Paper" });
		const other = await createWorkspace("owner", { name: "Other" });
		const first = await createIssue("user", "owner", paper, { title: "First" });
		const second = await createIssue("user", "owner", paper, {
			title: "Second",
		});
		const otherFirst = await createIssue("user", "owner", other, {
			title: "Other first",
		});

		expect([first.number, second.number, otherFirst.number]).toEqual([1, 2, 1]);

		await deleteIssue("user", "owner", paper, second.id);
		const third = await createIssue("user", "owner", paper, { title: "Third" });
		expect(third.number).toBe(3);
	});

	it("creates a sub-issue with its parent, inheriting Type and Priority and keeping its own number", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		const types = await listIssueTypes("user", "owner", workspaceId);
		const statuses = await listStatuses("user", "owner", workspaceId);
		const task = types.find((type) => type.isDefault)!;
		const bug = types.find((type) => type.name === "Bug")!;
		const parent = await createIssue("user", "owner", workspaceId, {
			title: "Parent",
			typeId: bug.id,
			priority: "urgent",
			statusId: statuses.find((status) => status.type === "done")!.id,
		});

		const child = await createIssue("user", "owner", workspaceId, {
			title: "Child",
			parentId: parent.id,
		});

		expect(child).toEqual(
			expect.objectContaining({
				parentId: parent.id,
				typeId: bug.id,
				priority: "urgent",
				number: 2,
			}),
		);
		const detail = await getIssue("user", "owner", workspaceId, child.id);
		expect(detail.status).toEqual(
			expect.objectContaining({ name: "Todo", type: "todo" }),
		);
		expect(detail.participants).toEqual([
			expect.objectContaining({
				actorKind: "user",
				actorId: "owner",
			}),
		]);
		expect(
			detail.activity.find((event) => event.kind === "issue_created")?.payload,
		).toEqual(expect.objectContaining({ parentId: parent.id }));

		const explicit = await createIssue("user", "owner", workspaceId, {
			title: "Explicit",
			parentId: parent.id,
			typeId: task.id,
			priority: "low",
		});
		expect(explicit).toEqual(
			expect.objectContaining({
				parentId: parent.id,
				typeId: task.id,
				priority: "low",
			}),
		);
	});

	it("refuses a missing or other-Workspace parent on create", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		const other = await createWorkspace("owner", { name: "Other" });
		const foreign = await createIssue("user", "owner", other, {
			title: "Foreign",
		});

		await expect(
			createIssue("user", "owner", workspaceId, {
				title: "Orphan",
				parentId: foreign.id,
			}),
		).rejects.toMatchObject({ field: "parentId", code: "invalid_parent" });
		await expect(
			createIssue("user", "owner", workspaceId, {
				title: "Orphan",
				parentId: "00000000-0000-0000-0000-000000000000",
			}),
		).rejects.toMatchObject({ field: "parentId", code: "not_found" });
	});

	it("sets and clears an Issue's Lead, validating that it is a User Member and recording Activity", async () => {
		await addUser("owner", "owner@x.io");
		await addUser("ada", "ada@x.io");
		await addUser("eve", "eve@x.io");
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addUserMember("owner", workspaceId, {
			email: "ada@x.io",
			role: "editor",
		});
		await addAgent("helper", "Helper");
		await addAgentMember("owner", workspaceId, {
			agentId: "helper",
			role: "editor",
		});
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Lead me",
		});

		const saved = await updateIssue("user", "owner", workspaceId, issue.id, {
			leadUserId: "ada",
		});
		expect(saved.leadUserId).toBe("ada");
		const detail = await getIssue("user", "owner", workspaceId, issue.id);
		expect(detail.issue.leadUserId).toBe("ada");
		expect(detail.lead).toEqual({
			id: "ada",
			name: "ada",
			email: "ada@x.io",
		});
		expect(
			(await listIssues("user", "owner", workspaceId)).issues.find(
				(row) => row.id === issue.id,
			),
		).toEqual(
			expect.objectContaining({
				leadUserId: "ada",
				lead: { id: "ada", name: "ada", email: "ada@x.io" },
			}),
		);
		expect(
			detail.activity.filter((event) => event.kind === "issue_lead_changed"),
		).toEqual([
			expect.objectContaining({
				subjectKind: "issue",
				subjectId: issue.id,
				payload: { previous: null, next: "ada" },
			}),
		]);

		// an Agent or a non-Member cannot be the Lead
		await expect(
			updateIssue("user", "owner", workspaceId, issue.id, {
				leadUserId: "helper",
			}),
		).rejects.toMatchObject({ field: "leadUserId", code: "lead_invalid" });
		await expect(
			updateIssue("user", "owner", workspaceId, issue.id, {
				leadUserId: "eve",
			}),
		).rejects.toMatchObject({ field: "leadUserId", code: "lead_invalid" });

		// the same Lead again is not a change
		await updateIssue("user", "owner", workspaceId, issue.id, {
			leadUserId: "ada",
		});
		expect(
			(await getIssue("user", "owner", workspaceId, issue.id)).activity.filter(
				(event) => event.kind === "issue_lead_changed",
			),
		).toHaveLength(1);

		await updateIssue("user", "owner", workspaceId, issue.id, {
			leadUserId: null,
		});
		const cleared = await getIssue("user", "owner", workspaceId, issue.id);
		expect(cleared.issue.leadUserId).toBeNull();
		expect(cleared.lead).toBeNull();
		expect(
			cleared.activity
				.filter((event) => event.kind === "issue_lead_changed")
				.map((event) => event.payload),
		).toEqual([
			{ previous: null, next: "ada" },
			{ previous: "ada", next: null },
		]);
	});

	it("sets a Lead when creating an Issue, with Activity and assigned Attention", async () => {
		await addUser("owner", "owner@x.io");
		await addUser("ada", "ada@x.io");
		await addUser("eve", "eve@x.io");
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addUserMember("owner", workspaceId, {
			email: "ada@x.io",
			role: "editor",
		});
		await addAgent("helper", "Helper");
		await addAgentMember("owner", workspaceId, {
			agentId: "helper",
			role: "editor",
		});

		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Lead from the start",
			leadUserId: "ada",
		});
		expect(issue.leadUserId).toBe("ada");
		const ownerView = await getIssue("user", "owner", workspaceId, issue.id);
		expect(ownerView.lead).toEqual({
			id: "ada",
			name: "ada",
			email: "ada@x.io",
		});
		expect(
			ownerView.activity.find((event) => event.kind === "issue_lead_changed")
				?.payload,
		).toEqual({ previous: null, next: "ada" });
		expect(
			(await listAttention("ada")).items.map((row) => ({
				reason: row.reason,
				subjectId: row.subjectId,
			})),
		).toEqual([{ reason: "assigned", subjectId: issue.id }]);

		await expect(
			createIssue("user", "owner", workspaceId, {
				title: "Bad lead",
				leadUserId: "helper",
			}),
		).rejects.toMatchObject({ field: "leadUserId", code: "lead_invalid" });
		await expect(
			createIssue("user", "owner", workspaceId, {
				title: "Bad lead",
				leadUserId: "eve",
			}),
		).rejects.toMatchObject({ field: "leadUserId", code: "lead_invalid" });
	});

	it("clears a removed User Member's Lead on the Workspace's Issues and records Activity", async () => {
		await addUser("owner", "owner@x.io");
		await addUser("ada", "ada@x.io");
		await addUser("bob", "bob@x.io");
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		const otherWorkspaceId = await createWorkspace("owner", { name: "Other" });
		await addUserMember("owner", workspaceId, {
			email: "ada@x.io",
			role: "editor",
		});
		await addUserMember("owner", workspaceId, {
			email: "bob@x.io",
			role: "editor",
		});
		await addUserMember("owner", otherWorkspaceId, {
			email: "ada@x.io",
			role: "editor",
		});
		const ledByAda = await createIssue("user", "owner", workspaceId, {
			title: "Ada leads",
			leadUserId: "ada",
		});
		const ledByBob = await createIssue("user", "owner", workspaceId, {
			title: "Bob leads",
			leadUserId: "bob",
		});
		const elsewhere = await createIssue("user", "owner", otherWorkspaceId, {
			title: "Elsewhere",
			leadUserId: "ada",
		});

		await removeMember("owner", workspaceId, {
			actorKind: "user",
			actorId: "ada",
		});

		const cleared = await getIssue("user", "owner", workspaceId, ledByAda.id);
		expect(cleared.issue.leadUserId).toBeNull();
		expect(cleared.lead).toBeNull();
		expect(
			cleared.activity
				.filter((event) => event.kind === "issue_lead_changed")
				.map((event) => ({
					actorKind: event.actorKind,
					actorId: event.actorId,
					payload: event.payload,
				})),
		).toEqual([
			{
				actorKind: "user",
				actorId: "owner",
				payload: { previous: null, next: "ada" },
			},
			{
				actorKind: "user",
				actorId: "owner",
				payload: { previous: "ada", next: null },
			},
		]);
		expect(
			(await getIssue("user", "owner", workspaceId, ledByBob.id)).issue
				.leadUserId,
		).toBe("bob");
		expect(
			(await getIssue("user", "owner", otherWorkspaceId, elsewhere.id)).issue
				.leadUserId,
		).toBe("ada");
	});

	it("writes the Lead an assigned Attention, reusing an unread one already on the Issue", async () => {
		await addUser("owner", "owner@x.io");
		await addUser("ada", "ada@x.io");
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addUserMember("owner", workspaceId, {
			email: "ada@x.io",
			role: "editor",
		});
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Lead me",
		});

		await updateIssue("user", "owner", workspaceId, issue.id, {
			leadUserId: "ada",
		});
		expect((await listAttention("ada")).items).toEqual([
			expect.objectContaining({
				reason: "assigned",
				subjectKind: "issue",
				subjectId: issue.id,
				actorKind: "user",
				actorId: "owner",
			}),
		]);

		// clearing and setting it again while the assigned Attention is unread keeps the one row
		await updateIssue("user", "owner", workspaceId, issue.id, {
			leadUserId: null,
		});
		await updateIssue("user", "owner", workspaceId, issue.id, {
			leadUserId: "ada",
		});
		expect((await listAttention("ada")).items).toHaveLength(1);
		// a Participant's own assigned Attention uses the same existing semantics
		const second = await createIssue("user", "owner", workspaceId, {
			title: "Already a participant",
			participantIds: [{ actorKind: "user", actorId: "ada" }],
		});
		await recordAssignedAttention(
			{ actorKind: "user", actorId: "ada" },
			{ workspaceId, issueId: second.id },
			{ actorKind: "user", actorId: "owner" },
		);
		await updateIssue("user", "owner", workspaceId, second.id, {
			leadUserId: "ada",
		});
		expect(
			(await listAttention("ada")).items.filter(
				(row) => row.subjectId === second.id,
			),
		).toHaveLength(1);
	});

	it("keeps the number immutable when an Issue is updated", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Original",
		});
		const updated = await updateIssue("user", "owner", workspaceId, issue.id, {
			title: "Renamed",
		});
		expect(updated.title).toBe("Renamed");
		expect(updated.number).toBe(1);
		expect(
			(await getIssue("user", "owner", workspaceId, issue.id)).issue.number,
		).toBe(1);
	});

	it("consumes no number when a create fails or rolls back", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		const first = await createIssue("user", "owner", workspaceId, {
			title: "First",
		});
		await expect(
			createIssue("user", "owner", workspaceId, { title: "" }),
		).rejects.toMatchObject({ field: "title", code: "required" });
		await expect(
			db.transaction(async (tx) => {
				await createIssueIn(tx, "user", "owner", workspaceId, {
					title: "Rolled back",
				});
				throw new Error("boom");
			}),
		).rejects.toThrow("boom");

		const second = await createIssue("user", "owner", workspaceId, {
			title: "Second",
		});
		expect(first.number).toBe(1);
		expect(second.number).toBe(2);
	});

	it("lets an Agent Editor create an Issue exactly as a User Editor does", async () => {
		await addAgent("helper", "Helper");
		await addUser("editor", "editor@x.io");
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addAgentMember("owner", workspaceId, {
			agentId: "helper",
			role: "editor",
		});
		await addUserMember("owner", workspaceId, {
			email: "editor@x.io",
			role: "editor",
		});

		const byAgent = await createIssue("agent", "helper", workspaceId, {
			title: "From the Agent",
		});
		const byUser = await createIssue("user", "editor", workspaceId, {
			title: "From the User",
		});

		expect(byAgent).toEqual(
			expect.objectContaining({
				createdByKind: "agent",
				createdById: "helper",
			}),
		);
		expect(byUser).toEqual(
			expect.objectContaining({ createdByKind: "user", createdById: "editor" }),
		);
	});

	it("refuses a Viewer, a non-Member and an archived Workspace", async () => {
		await addUser("viewer", "viewer@x.io");
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addUserMember("owner", workspaceId, {
			email: "viewer@x.io",
			role: "viewer",
		});

		await expect(
			createIssue("user", "viewer", workspaceId, { title: "Nope" }),
		).rejects.toMatchObject({ field: "workspace", code: "forbidden" });
		await expect(
			createIssue("user", "eve", workspaceId, { title: "Nope" }),
		).rejects.toMatchObject({ field: "workspace", code: "not_found" });

		await db
			.update(schema.workspace)
			.set({ state: "archived" })
			.where(sql`${schema.workspace.id} = ${workspaceId}`);
		await expect(
			createIssue("user", "owner", workspaceId, { title: "Nope" }),
		).rejects.toMatchObject({ field: "workspace", code: "archived" });
	});

	it("takes the Workspace's default Type and Status, refusing another Workspace's", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		const other = await createWorkspace("owner", { name: "Other" });
		const [otherType] = await db
			.select()
			.from(schema.issueType)
			.where(eq(schema.issueType.workspaceId, other));

		await expect(
			createIssue("user", "owner", workspaceId, {
				title: "Nope",
				typeId: otherType.id,
			}),
		).rejects.toMatchObject({ field: "typeId", code: "invalid_issue_type" });
		await expect(
			createIssue("user", "owner", workspaceId, {
				title: "Nope",
				statusId: (await listStatuses("user", "owner", other))[0].id,
			}),
		).rejects.toMatchObject({ field: "statusId", code: "invalid_status" });
	});

	it("adds the requested Participants, each a Workspace Member", async () => {
		await addUser("owner", "owner@x.io");
		await addUser("ada", "ada@x.io");
		await addAgent("helper", "Helper");
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addUserMember("owner", workspaceId, {
			email: "ada@x.io",
			role: "viewer",
		});
		await addAgentMember("owner", workspaceId, {
			agentId: "helper",
			role: "editor",
		});

		const issue = await createIssue("user", "owner", workspaceId, {
			title: "With people",
			participantIds: [
				{ actorKind: "user", actorId: "ada" },
				{ actorKind: "agent", actorId: "helper" },
			],
		});

		const detail = await getIssue("user", "owner", workspaceId, issue.id);
		expect(
			detail.participants.map((p) => [p.actorKind, p.actorId, p.name]),
		).toEqual([
			["agent", "helper", "Helper"],
			["user", "ada", "ada"],
			["user", "owner", "owner"],
		]);

		await expect(
			createIssue("user", "owner", workspaceId, {
				title: "Nope",
				participantIds: [{ actorKind: "user", actorId: "eve" }],
			}),
		).rejects.toMatchObject({
			field: "participantIds",
			code: "participant_invalid",
		});
	});

	it("enforces maxIssuesPerWorkspace over every Issue", async () => {
		await limitIssuesTo(1);
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await createIssue("user", "owner", workspaceId, { title: "One" });

		await expect(
			createIssue("user", "owner", workspaceId, { title: "Two" }),
		).rejects.toMatchObject({ field: "workspace", code: "limit" });
	});

	it("lists for any Member, newest updated first, with Type and Status on every row", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		const [, bug] = await listIssueTypes("user", "owner", workspaceId);
		const statuses = await listStatuses("user", "owner", workspaceId);
		const older = await createIssue("user", "owner", workspaceId, {
			title: "Older",
		});
		const newer = await createIssue("user", "owner", workspaceId, {
			title: "Newer",
			typeId: bug.id,
			statusId: statuses[2].id,
		});
		await db
			.update(schema.issue)
			.set({ updatedAt: new Date("2026-01-01T00:00:00Z") })
			.where(eq(schema.issue.id, older.id));
		await db
			.update(schema.issue)
			.set({ updatedAt: new Date("2026-02-01T00:00:00Z") })
			.where(eq(schema.issue.id, newer.id));

		const page = await listIssues("user", "owner", workspaceId);
		expect(page.issues.map((row) => row.title)).toEqual(["Newer", "Older"]);
		expect(page.issues[0].type).toEqual(
			expect.objectContaining({ name: "Bug" }),
		);
		expect(page.issues[0].status).toEqual(
			expect.objectContaining({ name: "Done", type: "done" }),
		);
		expect(page.next).toBeUndefined();

		await expect(listIssues("user", "eve", workspaceId)).rejects.toMatchObject({
			field: "workspace",
			code: "not_found",
		});
	});

	it("returns each row's Participants and Link count in the page query", async () => {
		await addUser("owner", "owner@x.io");
		await addUser("ada", "ada@x.io");
		await addAgent("helper", "Helper");
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addUserMember("owner", workspaceId, {
			email: "ada@x.io",
			role: "viewer",
		});
		await addAgentMember("owner", workspaceId, {
			agentId: "helper",
			role: "editor",
		});

		// no Participant and no Link
		const alone = await createIssue("user", "owner", workspaceId, {
			title: "Alone",
		});
		await removeParticipant("user", "owner", workspaceId, alone.id, {
			actorKind: "user",
			actorId: "owner",
		});
		// several Participants and Links
		const shared = await createIssue("user", "owner", workspaceId, {
			title: "Shared",
			participantIds: [
				{ actorKind: "user", actorId: "ada" },
				{ actorKind: "agent", actorId: "helper" },
			],
		});
		await db.insert(schema.link).values([
			{
				workspaceId,
				subjectKind: "issue",
				subjectId: shared.id,
				url: "https://example.com/pull/1",
				createdByKind: "user",
				createdById: "owner",
			},
			{
				workspaceId,
				subjectKind: "issue",
				subjectId: shared.id,
				url: "https://example.com/pull/2",
				createdByKind: "user",
				createdById: "owner",
			},
		]);
		await createIssue("user", "owner", workspaceId, { title: "Solo" });

		const page = await listIssues("user", "owner", workspaceId);
		const rows = new Map(page.issues.map((row) => [row.title, row]));

		expect(rows.get("Alone")).toEqual(
			expect.objectContaining({ participants: [], linkCount: 0 }),
		);
		expect(
			rows
				.get("Shared")
				?.participants.map((p) => [p.actorKind, p.actorId, p.name]),
		).toEqual([
			["agent", "helper", "Helper"],
			["user", "ada", "ada"],
			["user", "owner", "owner"],
		]);
		expect(rows.get("Shared")?.linkCount).toBe(2);
		// the same actor shape the detail returns
		expect(rows.get("Shared")?.participants).toEqual(
			(await getIssue("user", "owner", workspaceId, shared.id)).participants,
		);
		expect(
			rows.get("Solo")?.participants.map((p) => [p.actorKind, p.actorId]),
		).toEqual([["user", "owner"]]);
		expect(rows.get("Solo")?.linkCount).toBe(0);
	});

	it("lists parentId and direct sub-issue progress counts on every row", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		const statuses = await listStatuses("user", "owner", workspaceId);
		const done = statuses.find((status) => status.type === "done")!;
		const parent = await createIssue("user", "owner", workspaceId, {
			title: "Parent",
		});
		const childDone = await createIssue("user", "owner", workspaceId, {
			title: "Child done",
			parentId: parent.id,
			statusId: done.id,
		});
		const childTodo = await createIssue("user", "owner", workspaceId, {
			title: "Child todo",
			parentId: parent.id,
		});
		await createIssue("user", "owner", workspaceId, {
			title: "Grandchild done",
			parentId: childTodo.id,
			statusId: done.id,
		});
		await createIssue("user", "owner", workspaceId, { title: "Solo" });

		const rows = new Map(
			(await listIssues("user", "owner", workspaceId)).issues.map((row) => [
				row.title,
				row,
			]),
		);
		expect(rows.get("Parent")).toEqual(
			expect.objectContaining({
				parentId: null,
				subIssueTotal: 2,
				subIssueDone: 1,
			}),
		);
		expect(rows.get("Child done")).toEqual(
			expect.objectContaining({
				parentId: parent.id,
				subIssueTotal: 0,
				subIssueDone: 0,
			}),
		);
		expect(rows.get("Child todo")).toEqual(
			expect.objectContaining({
				id: childTodo.id,
				parentId: parent.id,
				subIssueTotal: 1,
				subIssueDone: 1,
			}),
		);
		expect(rows.get("Child done")?.id).toBe(childDone.id);
		expect(rows.get("Grandchild done")).toEqual(
			expect.objectContaining({
				subIssueTotal: 0,
				subIssueDone: 0,
			}),
		);
		expect(rows.get("Solo")).toEqual(
			expect.objectContaining({
				parentId: null,
				subIssueTotal: 0,
				subIssueDone: 0,
			}),
		);
	});

	it("filters by Type, Status, Participant and title/body search", async () => {
		await addUser("ada", "ada@x.io");
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addUserMember("owner", workspaceId, {
			email: "ada@x.io",
			role: "viewer",
		});
		const types = await listIssueTypes("user", "owner", workspaceId);
		const statuses = await listStatuses("user", "owner", workspaceId);
		const bug = await createIssue("user", "owner", workspaceId, {
			title: "A Bug",
			typeId: types[1].id,
		});
		const withAda = await createIssue("user", "owner", workspaceId, {
			title: "Needs a needle",
			body: "body text",
			participantIds: [{ actorKind: "user", actorId: "ada" }],
		});
		await createIssue("user", "owner", workspaceId, {
			title: "Other",
			body: "nothing here",
			statusId: statuses[1].id,
		});

		const byType = await listIssues("user", "owner", workspaceId, {
			typeId: types[1].id,
		});
		expect(byType.issues.map((row) => row.id)).toEqual([bug.id]);
		const byStatus = await listIssues("user", "owner", workspaceId, {
			statusId: statuses[1].id,
		});
		expect(byStatus.issues.map((row) => row.title)).toEqual(["Other"]);
		const byParticipant = await listIssues("user", "owner", workspaceId, {
			participantKind: "user",
			participantId: "ada",
		});
		expect(byParticipant.issues.map((row) => row.id)).toEqual([withAda.id]);
		const byQuery = await listIssues("user", "owner", workspaceId, {
			q: "needle",
		});
		expect(byQuery.issues.map((row) => row.id)).toEqual([withAda.id]);
		const byBody = await listIssues("user", "owner", workspaceId, {
			q: "body text",
		});
		expect(byBody.issues.map((row) => row.id)).toEqual([withAda.id]);
	});

	it("pages with a stable cursor", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		const created = [];
		for (let i = 0; i < 3; i++)
			created.push(
				await createIssue("user", "owner", workspaceId, {
					title: `Issue ${i}`,
				}),
			);
		for (let i = 0; i < created.length; i++)
			await db
				.update(schema.issue)
				.set({ updatedAt: new Date(`2026-0${i + 1}-01T00:00:00Z`) })
				.where(eq(schema.issue.id, created[i].id));

		const first = await listIssues("user", "owner", workspaceId, { limit: 2 });
		expect(first.issues.map((row) => row.title)).toEqual([
			"Issue 2",
			"Issue 1",
		]);
		expect(first.next).toBeTruthy();
		const second = await listIssues("user", "owner", workspaceId, {
			limit: 2,
			cursor: first.next,
		});
		expect(second.issues.map((row) => row.title)).toEqual(["Issue 0"]);
		expect(second.next).toBeUndefined();
	});

	it("edits the built-in fields and moves updated_at", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Before",
		});
		const before = new Date("2026-01-01T00:00:00Z");
		await db
			.update(schema.issue)
			.set({ updatedAt: before })
			.where(eq(schema.issue.id, issue.id));
		const due = new Date("2026-03-01T00:00:00Z");

		const updated = await updateIssue("user", "owner", workspaceId, issue.id, {
			title: " After ",
			body: "Body",
			priority: "urgent",
			dueAt: due,
		});

		expect(updated).toEqual(
			expect.objectContaining({
				title: "After",
				body: "Body",
				priority: "urgent",
				dueAt: due,
			}),
		);
		expect(updated.updatedAt.getTime()).toBeGreaterThan(before.getTime());

		await expect(
			updateIssue("user", "eve", workspaceId, issue.id, { title: "Nope" }),
		).rejects.toMatchObject({ field: "workspace", code: "not_found" });
		await expect(
			updateIssue(
				"user",
				"owner",
				workspaceId,
				"00000000-0000-0000-0000-000000000000",
				{
					title: "Nope",
				},
			),
		).rejects.toMatchObject({ field: "issueId", code: "not_found" });
	});

	it("sets, changes and removes an Issue's parent, recording issue_parent_changed only on real changes", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		const first = await createIssue("user", "owner", workspaceId, {
			title: "First parent",
		});
		const second = await createIssue("user", "owner", workspaceId, {
			title: "Second parent",
		});
		const child = await createIssue("user", "owner", workspaceId, {
			title: "Child",
		});

		const attached = await updateIssue("user", "owner", workspaceId, child.id, {
			parentId: first.id,
		});
		expect(attached.parentId).toBe(first.id);
		let detail = await getIssue("user", "owner", workspaceId, child.id);
		expect(detail.issue.parentId).toBe(first.id);
		let events = detail.activity.filter(
			(event) => event.kind === "issue_parent_changed",
		);
		expect(events.map((event) => event.payload)).toEqual([
			{ from: null, to: first.id },
		]);

		await updateIssue("user", "owner", workspaceId, child.id, {
			parentId: first.id,
		});
		detail = await getIssue("user", "owner", workspaceId, child.id);
		expect(
			detail.activity.filter((event) => event.kind === "issue_parent_changed"),
		).toHaveLength(1);

		const moved = await updateIssue("user", "owner", workspaceId, child.id, {
			parentId: second.id,
		});
		expect(moved.parentId).toBe(second.id);
		detail = await getIssue("user", "owner", workspaceId, child.id);
		events = detail.activity.filter(
			(event) => event.kind === "issue_parent_changed",
		);
		expect(events.map((event) => event.payload)).toEqual([
			{ from: null, to: first.id },
			{ from: first.id, to: second.id },
		]);

		const cleared = await updateIssue("user", "owner", workspaceId, child.id, {
			parentId: null,
		});
		expect(cleared.parentId).toBeNull();
		detail = await getIssue("user", "owner", workspaceId, child.id);
		expect(
			detail.activity
				.filter((event) => event.kind === "issue_parent_changed")
				.map((event) => event.payload),
		).toEqual([
			{ from: null, to: first.id },
			{ from: first.id, to: second.id },
			{ from: second.id, to: null },
		]);
	});

	it("rejects a missing, other-Workspace, self or descendant parent on update", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		const other = await createWorkspace("owner", { name: "Other" });
		const foreign = await createIssue("user", "owner", other, {
			title: "Foreign",
		});
		const root = await createIssue("user", "owner", workspaceId, {
			title: "Root",
		});
		const child = await createIssue("user", "owner", workspaceId, {
			title: "Child",
			parentId: root.id,
		});
		const grandchild = await createIssue("user", "owner", workspaceId, {
			title: "Grandchild",
			parentId: child.id,
		});

		await expect(
			updateIssue("user", "owner", workspaceId, root.id, {
				parentId: "00000000-0000-0000-0000-000000000000",
			}),
		).rejects.toMatchObject({ field: "parentId", code: "not_found" });
		await expect(
			updateIssue("user", "owner", workspaceId, root.id, {
				parentId: foreign.id,
			}),
		).rejects.toMatchObject({ field: "parentId", code: "invalid_parent" });
		await expect(
			updateIssue("user", "owner", workspaceId, root.id, {
				parentId: root.id,
			}),
		).rejects.toMatchObject({ field: "parentId", code: "parent_cycle" });
		await expect(
			updateIssue("user", "owner", workspaceId, root.id, {
				parentId: grandchild.id,
			}),
		).rejects.toMatchObject({ field: "parentId", code: "parent_cycle" });
		await expect(
			updateIssue("user", "owner", workspaceId, child.id, {
				parentId: grandchild.id,
			}),
		).rejects.toMatchObject({ field: "parentId", code: "parent_cycle" });

		const detail = await getIssue("user", "owner", workspaceId, root.id);
		expect(detail.issue.parentId).toBeNull();
		expect(
			detail.activity.filter((event) => event.kind === "issue_parent_changed"),
		).toEqual([]);
	});

	it("allows eight levels of nesting, rejecting a create or move deeper than that", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		const chain = [
			await createIssue("user", "owner", workspaceId, { title: "L1" }),
		];
		for (let level = 2; level <= 8; level++)
			chain.push(
				await createIssue("user", "owner", workspaceId, {
					title: `L${level}`,
					parentId: chain[level - 2].id,
				}),
			);
		expect(chain[7].parentId).toBe(chain[6].id);

		await expect(
			createIssue("user", "owner", workspaceId, {
				title: "L9",
				parentId: chain[7].id,
			}),
		).rejects.toMatchObject({ field: "parentId", code: "parent_depth" });

		const branch = [
			await createIssue("user", "owner", workspaceId, { title: "B1" }),
		];
		branch.push(
			await createIssue("user", "owner", workspaceId, {
				title: "B2",
				parentId: branch[0].id,
			}),
		);
		branch.push(
			await createIssue("user", "owner", workspaceId, {
				title: "B3",
				parentId: branch[1].id,
			}),
		);
		// a 3-level subtree below a level-6 parent would reach level 9
		await expect(
			updateIssue("user", "owner", workspaceId, branch[0].id, {
				parentId: chain[5].id,
			}),
		).rejects.toMatchObject({ field: "parentId", code: "parent_depth" });
		const moved = await updateIssue(
			"user",
			"owner",
			workspaceId,
			branch[0].id,
			{
				parentId: chain[4].id,
			},
		);
		expect(moved.parentId).toBe(chain[4].id);
	});

	it("caps a parent at 100 direct sub-issues on create and move", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		const parent = await createIssue("user", "owner", workspaceId, {
			title: "Crowded",
		});
		for (let index = 0; index < 100; index++)
			await createIssue("user", "owner", workspaceId, {
				title: `Child ${index}`,
				parentId: parent.id,
			});

		await expect(
			createIssue("user", "owner", workspaceId, {
				title: "One too many",
				parentId: parent.id,
			}),
		).rejects.toMatchObject({ field: "parentId", code: "parent_limit" });

		const mover = await createIssue("user", "owner", workspaceId, {
			title: "Mover",
		});
		await expect(
			updateIssue("user", "owner", workspaceId, mover.id, {
				parentId: parent.id,
			}),
		).rejects.toMatchObject({ field: "parentId", code: "parent_limit" });
	});

	it("rejects a cycle and writes canonical parent ids when ids are given in uppercase", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		const root = await createIssue("user", "owner", workspaceId, {
			title: "Root",
		});
		const child = await createIssue("user", "owner", workspaceId, {
			title: "Child",
			parentId: root.id,
		});
		const grandchild = await createIssue("user", "owner", workspaceId, {
			title: "Grandchild",
			parentId: child.id,
		});
		const other = await createIssue("user", "owner", workspaceId, {
			title: "Other",
		});

		await expect(
			updateIssue("user", "owner", workspaceId, root.id.toUpperCase(), {
				parentId: grandchild.id.toUpperCase(),
			}),
		).rejects.toMatchObject({ field: "parentId", code: "parent_cycle" });

		const attached = await updateIssue(
			"user",
			"owner",
			workspaceId,
			child.id.toUpperCase(),
			{ parentId: other.id.toUpperCase() },
		);
		expect(attached).toEqual(
			expect.objectContaining({ id: child.id, parentId: other.id }),
		);
		let events = (
			await getIssue("user", "owner", workspaceId, child.id)
		).activity
			.filter((event) => event.kind === "issue_parent_changed")
			.map((event) => event.payload);
		expect(events).toEqual([{ from: root.id, to: other.id }]);

		// setting the same parent with a different spelling is not a change
		await updateIssue("user", "owner", workspaceId, child.id.toUpperCase(), {
			parentId: other.id.toUpperCase(),
		});
		events = (await getIssue("user", "owner", workspaceId, child.id)).activity
			.filter((event) => event.kind === "issue_parent_changed")
			.map((event) => event.payload);
		expect(events).toEqual([{ from: root.id, to: other.id }]);
	});

	it("rejects a cycle under concurrent opposite-direction parent moves", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		const a = await createIssue("user", "owner", workspaceId, { title: "A" });
		const b = await createIssue("user", "owner", workspaceId, { title: "B" });

		const outcomes = await Promise.all([
			updateIssue("user", "owner", workspaceId, a.id, { parentId: b.id }).then(
				() => "ok" as const,
				(error: unknown) => error,
			),
			updateIssue("user", "owner", workspaceId, b.id, { parentId: a.id }).then(
				() => "ok" as const,
				(error: unknown) => error,
			),
		]);
		expect(outcomes.filter((outcome) => outcome === "ok")).toHaveLength(1);
		const failure = outcomes.find((outcome) => outcome !== "ok");
		expect(failure).toMatchObject({ field: "parentId", code: "parent_cycle" });

		const [savedA, savedB] = await Promise.all([
			getIssue("user", "owner", workspaceId, a.id),
			getIssue("user", "owner", workspaceId, b.id),
		]);
		const parents = [
			[savedA.issue.id, savedA.issue.parentId],
			[savedB.issue.id, savedB.issue.parentId],
		];
		expect(parents.filter(([, parentId]) => parentId !== null)).toHaveLength(1);
	});

	it("writes status_changed only when the Status actually moves", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		const statuses = await listStatuses("user", "owner", workspaceId);
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Moving",
		});

		await updateIssue("user", "owner", workspaceId, issue.id, {
			statusId: statuses[1].id,
		});
		const detail = await getIssue("user", "owner", workspaceId, issue.id);
		expect(detail.status.name).toBe("Doing");
		expect(
			detail.activity.filter((event) => event.kind === "status_changed"),
		).toHaveLength(1);
		expect(
			detail.activity.find((event) => event.kind === "status_changed")?.payload,
		).toEqual({ from: statuses[0].id, to: statuses[1].id });

		await updateIssue("user", "owner", workspaceId, issue.id, {
			statusId: statuses[1].id,
		});
		expect(
			(await getIssue("user", "owner", workspaceId, issue.id)).activity.filter(
				(event) => event.kind === "status_changed",
			),
		).toHaveLength(1);
	});

	it("moves to a custom Review Status like any other, for a User or Agent Editor", async () => {
		await addAgent("helper", "Helper");
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addAgentMember("owner", workspaceId, {
			agentId: "helper",
			role: "editor",
		});
		const review = await createStatus("user", "owner", workspaceId, {
			name: "Review",
			type: "active",
		});
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Needs sign-off",
		});

		const moved = await changeStatus(
			"agent",
			"helper",
			workspaceId,
			issue.id,
			review.id,
		);
		expect(moved.statusId).toBe(review.id);
		expect(
			(await getIssue("agent", "helper", workspaceId, issue.id)).activity.map(
				(event) => event.kind,
			),
		).toEqual(["issue_created", "issue_participant_added", "status_changed"]);
	});

	it("validates custom Fields on create and exposes their definitions and values", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		const [task] = await listIssueTypes("user", "owner", workspaceId);
		const estimate = await createField("user", "owner", workspaceId, {
			key: "estimate",
			name: "Estimate",
			type: "number",
		});
		await attachField("user", "owner", workspaceId, task.id, estimate.id, {
			required: true,
			position: 1,
		});

		await expect(
			createIssue("user", "owner", workspaceId, { title: "Missing" }),
		).rejects.toMatchObject({ field: "estimate", code: "field_required" });
		await expect(
			createIssue("user", "owner", workspaceId, {
				title: "Wrong",
				fields: { estimate: "three" },
			}),
		).rejects.toMatchObject({ field: "estimate", code: "field_invalid" });
		await expect(
			createIssue("user", "owner", workspaceId, {
				title: "Unknown",
				fields: { estimate: 3, unknown: true },
			}),
		).rejects.toMatchObject({ field: "unknown", code: "field_not_on_type" });

		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Measured",
			fields: { estimate: 3 },
		});
		const detail = await getIssue("user", "owner", workspaceId, issue.id);
		expect(detail.fields).toEqual([
			expect.objectContaining({
				key: "estimate",
				name: "Estimate",
				type: "number",
				required: true,
				position: 1,
				value: 3,
			}),
		]);
	});

	it("merges custom Fields on update and clears an optional one with null", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		const [task] = await listIssueTypes("user", "owner", workspaceId);
		const note = await createField("user", "owner", workspaceId, {
			key: "note",
			name: "Note",
			type: "text",
		});
		const estimate = await createField("user", "owner", workspaceId, {
			key: "estimate",
			name: "Estimate",
			type: "number",
		});
		for (const field of [note, estimate])
			await attachField("user", "owner", workspaceId, task.id, field.id);

		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Fields",
			fields: { note: "keep me", estimate: 2 },
		});
		await updateIssue("user", "owner", workspaceId, issue.id, {
			fields: { estimate: 5 },
		});
		let detail = await getIssue("user", "owner", workspaceId, issue.id);
		expect(
			Object.fromEntries(
				detail.fields.map((field) => [field.key, field.value]),
			),
		).toEqual({ note: "keep me", estimate: 5 });

		await updateIssue("user", "owner", workspaceId, issue.id, {
			fields: { note: null },
		});
		detail = await getIssue("user", "owner", workspaceId, issue.id);
		expect(
			Object.fromEntries(
				detail.fields.map((field) => [field.key, field.value]),
			),
		).toEqual({ note: null, estimate: 5 });

		await expect(
			updateIssue("user", "owner", workspaceId, issue.id, {
				fields: { unknown: 1 },
			}),
		).rejects.toMatchObject({ field: "unknown", code: "field_not_on_type" });
	});

	it("validates the new Type's required Fields on a Type change, keeping old values hidden", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		const [task, bug] = await listIssueTypes("user", "owner", workspaceId);
		const estimate = await createField("user", "owner", workspaceId, {
			key: "estimate",
			name: "Estimate",
			type: "number",
		});
		await attachField("user", "owner", workspaceId, bug.id, estimate.id, {
			required: true,
		});
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Task first",
		});

		await expect(
			updateIssue("user", "owner", workspaceId, issue.id, {
				typeId: bug.id,
			}),
		).rejects.toMatchObject({ field: "estimate", code: "field_required" });

		const changed = await updateIssue("user", "owner", workspaceId, issue.id, {
			typeId: bug.id,
			fields: { estimate: 8 },
		});
		expect(changed.typeId).toBe(bug.id);
		let detail = await getIssue("user", "owner", workspaceId, issue.id);
		expect(detail.type.name).toBe("Bug");
		expect(detail.fields).toEqual([
			expect.objectContaining({ key: "estimate", value: 8 }),
		]);

		await updateIssue("user", "owner", workspaceId, issue.id, {
			typeId: task.id,
		});
		detail = await getIssue("user", "owner", workspaceId, issue.id);
		expect(detail.fields).toEqual([]);
		expect(
			await db
				.select()
				.from(schema.issueFieldValue)
				.where(eq(schema.issueFieldValue.issueId, issue.id)),
		).toHaveLength(1);
	});

	it("deletes Participants, field values and Link rows, and its hidden comment Conversation with its comments", async () => {
		await addUser("owner", "owner@x.io");
		await addUser("ada", "ada@x.io");
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addUserMember("owner", workspaceId, {
			email: "ada@x.io",
			role: "editor",
		});
		const [task] = await listIssueTypes("user", "owner", workspaceId);
		const note = await createField("user", "owner", workspaceId, {
			key: "note",
			name: "Note",
			type: "text",
		});
		await attachField("user", "owner", workspaceId, task.id, note.id);
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Doomed",
			fields: { note: "value" },
			participantIds: [{ actorKind: "user", actorId: "ada" }],
		});
		// its hidden comment Conversation and the comments in it
		const [chat] = await db
			.insert(schema.conversation)
			.values({ userId: "owner", workspaceId, issueId: issue.id })
			.returning({ id: schema.conversation.id });
		await db.insert(schema.message).values({
			conversationId: chat.id,
			authorKind: "user",
			authorId: "owner",
			message: { role: "user", content: "hi", timestamp: 0 },
			model: "faux/faux-1",
			thinkingLevel: "off",
		});
		await db.insert(schema.link).values({
			workspaceId,
			subjectKind: "issue",
			subjectId: issue.id,
			url: "https://example.com/pull/1",
			createdByKind: "user",
			createdById: "owner",
		});
		// assigning Ada wrote an Inbox row that points at the Issue
		await db.insert(schema.attention).values({
			userId: "ada",
			workspaceId,
			reason: "assigned",
			subjectKind: "issue",
			subjectId: issue.id,
			actorKind: "user",
			actorId: "owner",
		});

		await deleteIssue("user", "owner", workspaceId, issue.id);

		expect(
			await db.select().from(schema.issue).where(eq(schema.issue.id, issue.id)),
		).toEqual([]);
		expect(
			await db
				.select()
				.from(schema.issueParticipant)
				.where(eq(schema.issueParticipant.issueId, issue.id)),
		).toEqual([]);
		expect(
			await db
				.select()
				.from(schema.issueFieldValue)
				.where(eq(schema.issueFieldValue.issueId, issue.id)),
		).toEqual([]);
		expect(
			await db
				.select()
				.from(schema.link)
				.where(eq(schema.link.subjectId, issue.id)),
		).toEqual([]);
		// its Inbox rows go with it, so no row opens a deleted Issue
		expect(
			await db
				.select()
				.from(schema.attention)
				.where(eq(schema.attention.subjectId, issue.id)),
		).toEqual([]);
		// its hidden Conversation and comments cascade with it
		expect(
			await db
				.select()
				.from(schema.conversation)
				.where(eq(schema.conversation.id, chat.id)),
		).toEqual([]);
		expect(
			await db
				.select()
				.from(schema.message)
				.where(eq(schema.message.conversationId, chat.id)),
		).toEqual([]);
		expect(
			(
				await listActivity("user", "owner", workspaceId, {
					subjectKind: "issue",
					subjectId: issue.id,
				})
			).events.map((event) => event.kind),
		).toContain("issue_deleted");
	});

	it("returns the parent, direct sub-issues ordered by number and direct-child progress", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		const types = await listIssueTypes("user", "owner", workspaceId);
		const statuses = await listStatuses("user", "owner", workspaceId);
		const task = types.find((type) => type.isDefault)!;
		const bug = types.find((type) => type.name === "Bug")!;
		const todo = statuses.find((status) => status.type === "todo")!;
		const done = statuses.find((status) => status.type === "done")!;
		const parent = await createIssue("user", "owner", workspaceId, {
			title: "Parent",
		});
		const firstChild = await createIssue("user", "owner", workspaceId, {
			title: "First child",
			parentId: parent.id,
		});
		const secondChild = await createIssue("user", "owner", workspaceId, {
			title: "Second child",
			parentId: parent.id,
			typeId: bug.id,
			statusId: done.id,
		});
		await createIssue("user", "owner", workspaceId, {
			title: "Grandchild",
			parentId: firstChild.id,
			statusId: done.id,
		});

		const detail = await getIssue("user", "owner", workspaceId, parent.id);
		expect(detail.parent).toBeNull();
		expect(detail.subIssues).toEqual([
			{
				id: firstChild.id,
				number: 2,
				title: "First child",
				type: {
					id: task.id,
					name: "Task",
					icon: task.icon,
					color: task.color,
					position: task.position,
					isDefault: true,
				},
				status: {
					id: todo.id,
					name: "Todo",
					type: "todo",
					position: todo.position,
				},
			},
			{
				id: secondChild.id,
				number: 3,
				title: "Second child",
				type: {
					id: bug.id,
					name: "Bug",
					icon: bug.icon,
					color: bug.color,
					position: bug.position,
					isDefault: false,
				},
				status: {
					id: done.id,
					name: "Done",
					type: "done",
					position: done.position,
				},
			},
		]);
		expect(detail.progress).toEqual({ total: 2, done: 1 });

		const childDetail = await getIssue(
			"user",
			"owner",
			workspaceId,
			firstChild.id,
		);
		expect(childDetail.parent).toEqual({
			id: parent.id,
			number: 1,
			title: "Parent",
			type: {
				id: task.id,
				name: "Task",
				icon: task.icon,
				color: task.color,
				position: task.position,
				isDefault: true,
			},
			status: {
				id: todo.id,
				name: "Todo",
				type: "todo",
				position: todo.position,
			},
		});
		expect(childDetail.subIssues.map((issue) => issue.title)).toEqual([
			"Grandchild",
		]);
		expect(childDetail.progress).toEqual({ total: 1, done: 1 });
	});

	it("deletes a parent leaving its direct children alive and unparented, without per-child events", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		const parent = await createIssue("user", "owner", workspaceId, {
			title: "Parent",
		});
		const child = await createIssue("user", "owner", workspaceId, {
			title: "Child",
			parentId: parent.id,
		});
		const grandchild = await createIssue("user", "owner", workspaceId, {
			title: "Grandchild",
			parentId: child.id,
		});

		await deleteIssue("user", "owner", workspaceId, parent.id);

		const remaining = await db
			.select()
			.from(schema.issue)
			.where(eq(schema.issue.workspaceId, workspaceId));
		expect(remaining.map((row) => [row.id, row.parentId]).sort()).toEqual(
			[
				[child.id, null],
				[grandchild.id, child.id],
			].sort(),
		);
		const childDetail = await getIssue("user", "owner", workspaceId, child.id);
		expect(childDetail.issue.parentId).toBeNull();
		expect(
			childDetail.activity.filter(
				(event) => event.kind === "issue_parent_changed",
			),
		).toEqual([]);
	});

	it("lets the Owner or the creator delete, refusing every other Editor", async () => {
		await addUser("owner", "owner@x.io");
		await addUser("ada", "ada@x.io");
		await addAgent("helper", "Helper");
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addUserMember("owner", workspaceId, {
			email: "ada@x.io",
			role: "editor",
		});
		await addAgentMember("owner", workspaceId, {
			agentId: "helper",
			role: "editor",
		});
		const byOwner = await createIssue("user", "owner", workspaceId, {
			title: "Owner's",
		});
		const byEditor = await createIssue("user", "ada", workspaceId, {
			title: "Editor's",
		});
		const byAgent = await createIssue("agent", "helper", workspaceId, {
			title: "Agent's",
		});

		await expect(
			deleteIssue("user", "ada", workspaceId, byOwner.id),
		).rejects.toMatchObject({ field: "workspace", code: "forbidden" });
		await expect(
			deleteIssue("user", "eve", workspaceId, byOwner.id),
		).rejects.toMatchObject({ field: "workspace", code: "not_found" });

		await deleteIssue("user", "owner", workspaceId, byEditor.id);
		await deleteIssue("agent", "helper", workspaceId, byAgent.id);
		expect(
			(await listIssues("user", "owner", workspaceId)).issues.map(
				(issue) => issue.id,
			),
		).toEqual([byOwner.id]);

		await db
			.update(schema.workspace)
			.set({ state: "archived" })
			.where(eq(schema.workspace.id, workspaceId));
		await expect(
			deleteIssue("user", "owner", workspaceId, byOwner.id),
		).rejects.toMatchObject({ field: "workspace", code: "archived" });
	});

	it("adds Participants idempotently and removes them without touching the Status", async () => {
		await addUser("owner", "owner@x.io");
		await addUser("ada", "ada@x.io");
		await addAgent("helper", "Helper");
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addUserMember("owner", workspaceId, {
			email: "ada@x.io",
			role: "viewer",
		});
		await addAgentMember("owner", workspaceId, {
			agentId: "helper",
			role: "editor",
		});
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Shared",
		});

		await addParticipant("user", "owner", workspaceId, issue.id, {
			actorKind: "user",
			actorId: "ada",
		});
		await addParticipant("user", "owner", workspaceId, issue.id, {
			actorKind: "user",
			actorId: "ada",
		});
		expect(
			(await listParticipants("user", "owner", workspaceId, issue.id)).map(
				(p) => [p.actorKind, p.actorId, p.name],
			),
		).toEqual([
			["user", "owner", "owner"],
			["user", "ada", "ada"],
		]);
		expect(
			(await getIssue("user", "owner", workspaceId, issue.id)).activity.filter(
				(event) => event.kind === "issue_participant_added",
			),
		).toHaveLength(2);

		const statusBefore = (
			await getIssue("user", "owner", workspaceId, issue.id)
		).status.id;
		await removeParticipant("user", "owner", workspaceId, issue.id, {
			actorKind: "user",
			actorId: "ada",
		});
		await removeParticipant("user", "owner", workspaceId, issue.id, {
			actorKind: "user",
			actorId: "ada",
		});
		const detail = await getIssue("user", "owner", workspaceId, issue.id);
		expect(detail.status.id).toBe(statusBefore);
		expect(detail.participants.map((p) => [p.actorKind, p.actorId])).toEqual([
			["user", "owner"],
		]);
		expect(
			detail.activity.filter(
				(event) => event.kind === "issue_participant_removed",
			),
		).toHaveLength(1);

		await expect(
			addParticipant("user", "owner", workspaceId, issue.id, {
				actorKind: "user",
				actorId: "eve",
			}),
		).rejects.toMatchObject({
			field: "participantIds",
			code: "participant_invalid",
		});
		await expect(
			addParticipant("user", "ada", workspaceId, issue.id, {
				actorKind: "agent",
				actorId: "helper",
			}),
		).rejects.toMatchObject({ field: "workspace", code: "forbidden" });
	});

	it("summarizes the Issue's Agent conversation on the Issue detail", async () => {
		await addUser("owner", "owner@x.io");
		await addAgent("helper", "Helper");
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addAgentMember("owner", workspaceId, {
			agentId: "helper",
			role: "editor",
		});
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Wait",
		});

		expect(
			(await getIssue("user", "owner", workspaceId, issue.id)).agentSummary,
		).toBeNull();

		await db.insert(schema.conversation).values({
			userId: "owner",
			actorId: "owner",
			workspaceId,
			issueId: issue.id,
			agentId: "helper",
			status: "running",
			awaitingReply: false,
		});

		expect(
			(await getIssue("user", "owner", workspaceId, issue.id)).agentSummary,
		).toEqual({
			agentId: "helper",
			status: "running",
			awaitingReply: false,
			question: null,
			failure: null,
		});
	});

	it("reads the awaited Question and suggestions from the last assistant message", async () => {
		await addUser("owner", "owner@x.io");
		await addAgent("helper", "Helper");
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addAgentMember("owner", workspaceId, {
			agentId: "helper",
			role: "editor",
		});
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Ask",
		});
		const [conv] = await db
			.insert(schema.conversation)
			.values({
				userId: "owner",
				actorId: "owner",
				workspaceId,
				issueId: issue.id,
				agentId: "helper",
				awaitingReply: true,
			})
			.returning({ id: schema.conversation.id });
		const assistant = (content: unknown[]) =>
			db.insert(schema.message).values({
				conversationId: conv.id,
				authorKind: "agent",
				authorId: "helper",
				message: { role: "assistant", content },
				model: "faux/faux-1",
				thinkingLevel: "off",
			});
		const askUser = (args: Record<string, unknown>) => ({
			type: "toolCall",
			id: "call",
			name: "ask_user",
			arguments: args,
		});
		const summary = async () =>
			(await getIssue("user", "owner", workspaceId, issue.id)).agentSummary;

		await assistant([
			askUser({
				question: "Which route?",
				suggestions: ["East", "West"],
			}),
		]);
		// only the last assistant message's Question counts
		await assistant([
			{ type: "text", text: "Let me ask." },
			askUser({ question: "Which pi?", suggestions: ["Header", "Footer"] }),
		]);
		expect((await summary())?.question).toEqual({
			question: "Which pi?",
			suggestions: ["Header", "Footer"],
		});

		await db
			.update(schema.conversation)
			.set({ awaitingReply: false })
			.where(eq(schema.conversation.id, conv.id));
		expect((await summary())?.question).toBeNull();

		await db
			.update(schema.conversation)
			.set({ awaitingReply: true })
			.where(eq(schema.conversation.id, conv.id));
		await assistant([askUser({ question: "No suggestions?" })]);
		expect((await summary())?.question).toEqual({
			question: "No suggestions?",
			suggestions: [],
		});

		await assistant([{ type: "text", text: "Never mind." }]);
		expect((await summary())?.question).toBeNull();
	});

	it("reports a failed Run's reason to every Member, including on an archived Workspace", async () => {
		await addUser("owner", "owner@x.io");
		await addUser("ada", "ada@x.io");
		await addAgent("helper", "Helper");
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addUserMember("owner", workspaceId, {
			email: "ada@x.io",
			role: "viewer",
		});
		await addAgentMember("owner", workspaceId, {
			agentId: "helper",
			role: "editor",
		});
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Fail",
		});
		const [conv] = await db
			.insert(schema.conversation)
			.values({
				userId: "owner",
				actorId: "owner",
				workspaceId,
				issueId: issue.id,
				agentId: "helper",
				status: "failed",
				failure: "spending_limit",
			})
			.returning({ id: schema.conversation.id });

		expect(
			(await getIssue("user", "ada", workspaceId, issue.id)).agentSummary,
		).toEqual({
			agentId: "helper",
			status: "failed",
			awaitingReply: false,
			question: null,
			failure: "spending_limit",
		});
		await expect(
			getIssue("user", "stranger", workspaceId, issue.id),
		).rejects.toMatchObject({ code: "not_found" });

		await db
			.update(schema.conversation)
			.set({ failure: null })
			.where(eq(schema.conversation.id, conv.id));
		expect(
			(await getIssue("user", "owner", workspaceId, issue.id)).agentSummary,
		).toMatchObject({ status: "failed", failure: "error" });

		await archiveWorkspace("owner", workspaceId);
		expect(
			(await getIssue("user", "ada", workspaceId, issue.id)).agentSummary,
		).toMatchObject({ agentId: "helper", status: "failed" });
	});
});
