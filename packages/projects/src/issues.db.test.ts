import { beforeEach, describe, expect, it } from "vitest";

// Needs a migrated, throwaway Postgres: TEST_DATABASE_URL is wiped before every test
const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;
const { db } = await import("@orqestra/db");
const schema = await import("@orqestra/db/schema");
const { eq, sql } = await import("drizzle-orm");
const {
	createProject,
	createStatus,
	addAgentMember,
	addUserMember,
	attachField,
	createField,
	listActivity,
	listIssueTypes,
	listIssues,
	listParticipants,
	listStatuses,
	removeParticipant,
	addParticipant,
	updateIssue,
	deleteIssue,
	createIssueFromConversation,
} = await import("./index.ts");
const { createIssueIn, changeStatus } = await import("./index.ts");

const limitIssuesTo = (maxIssuesPerProject: number) =>
	db.execute(
		sql`insert into limits (id, max_scheduled_tasks_per_user, min_firing_interval, timer_rings_per_user_message,
			unattended_max_steps, unattended_max_duration, max_subagent_depth, spending_limit, reset_time_zone,
			max_projects_per_user, max_collaborators_per_project, max_issues_per_project)
			values (1, 10, 3600, 10, 50, 1800, 2, '{"mode":"unlimited"}', 'UTC', 20, 20, ${maxIssuesPerProject})`,
	);
const { createIssue, getIssue } = await import("./issues.ts");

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

describe.skipIf(!url)("Project Issues (Postgres)", () => {
	beforeEach(async () => {
		await db.execute(sql`truncate project, limits, agent, "user" cascade`);
	});

	it("creates an Issue with the default Type and Status and makes the creator a Participant", async () => {
		await addUser("owner", "owner@x.io");
		const projectId = await createProject("owner", { name: "Paper" });

		const issue = await createIssue("user", "owner", projectId, {
			title: " Ship it ",
		});

		expect(issue).toEqual(
			expect.objectContaining({
				projectId,
				title: "Ship it",
				body: "",
				createdByKind: "user",
				createdById: "owner",
				priority: "normal",
			}),
		);
		const detail = await getIssue("user", "owner", projectId, issue.id);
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

	it("lets an Agent Editor create an Issue exactly as a User Editor does", async () => {
		await addAgent("helper", "Helper");
		await addUser("editor", "editor@x.io");
		const projectId = await createProject("owner", { name: "Paper" });
		await addAgentMember("owner", projectId, {
			agentId: "helper",
			role: "editor",
		});
		await addUserMember("owner", projectId, {
			email: "editor@x.io",
			role: "editor",
		});

		const byAgent = await createIssue("agent", "helper", projectId, {
			title: "From the Agent",
		});
		const byUser = await createIssue("user", "editor", projectId, {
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

	it("refuses a Viewer, a non-Member and an archived Project", async () => {
		await addUser("viewer", "viewer@x.io");
		const projectId = await createProject("owner", { name: "Paper" });
		await addUserMember("owner", projectId, {
			email: "viewer@x.io",
			role: "viewer",
		});

		await expect(
			createIssue("user", "viewer", projectId, { title: "Nope" }),
		).rejects.toMatchObject({ field: "project", code: "forbidden" });
		await expect(
			createIssue("user", "eve", projectId, { title: "Nope" }),
		).rejects.toMatchObject({ field: "project", code: "not_found" });

		await db
			.update(schema.project)
			.set({ state: "archived" })
			.where(sql`${schema.project.id} = ${projectId}`);
		await expect(
			createIssue("user", "owner", projectId, { title: "Nope" }),
		).rejects.toMatchObject({ field: "project", code: "archived" });
	});

	it("takes the Project's default Type and Status, refusing another Project's", async () => {
		const projectId = await createProject("owner", { name: "Paper" });
		const other = await createProject("owner", { name: "Other" });
		const [otherType] = await db
			.select()
			.from(schema.issueType)
			.where(eq(schema.issueType.projectId, other));

		await expect(
			createIssue("user", "owner", projectId, {
				title: "Nope",
				typeId: otherType.id,
			}),
		).rejects.toMatchObject({ field: "typeId", code: "invalid_issue_type" });
		await expect(
			createIssue("user", "owner", projectId, {
				title: "Nope",
				statusId: (await listStatuses("user", "owner", other))[0].id,
			}),
		).rejects.toMatchObject({ field: "statusId", code: "invalid_status" });
	});

	it("adds the requested Participants, each a Project Member", async () => {
		await addUser("owner", "owner@x.io");
		await addUser("ada", "ada@x.io");
		await addAgent("helper", "Helper");
		const projectId = await createProject("owner", { name: "Paper" });
		await addUserMember("owner", projectId, {
			email: "ada@x.io",
			role: "viewer",
		});
		await addAgentMember("owner", projectId, {
			agentId: "helper",
			role: "editor",
		});

		const issue = await createIssue("user", "owner", projectId, {
			title: "With people",
			participantIds: [
				{ actorKind: "user", actorId: "ada" },
				{ actorKind: "agent", actorId: "helper" },
			],
		});

		const detail = await getIssue("user", "owner", projectId, issue.id);
		expect(
			detail.participants.map((p) => [p.actorKind, p.actorId, p.name]),
		).toEqual([
			["agent", "helper", "Helper"],
			["user", "ada", "ada"],
			["user", "owner", "owner"],
		]);

		await expect(
			createIssue("user", "owner", projectId, {
				title: "Nope",
				participantIds: [{ actorKind: "user", actorId: "eve" }],
			}),
		).rejects.toMatchObject({
			field: "participantIds",
			code: "participant_invalid",
		});
	});

	it("enforces maxIssuesPerProject over every Issue", async () => {
		await limitIssuesTo(1);
		const projectId = await createProject("owner", { name: "Paper" });
		await createIssue("user", "owner", projectId, { title: "One" });

		await expect(
			createIssue("user", "owner", projectId, { title: "Two" }),
		).rejects.toMatchObject({ field: "project", code: "limit" });
	});

	it("links an existing Thread of the same Project in one transaction", async () => {
		const projectId = await createProject("owner", { name: "Paper" });
		const other = await createProject("owner", { name: "Other" });
		const [thread] = await db
			.insert(schema.conversation)
			.values({ userId: "owner", projectId })
			.returning({ id: schema.conversation.id });
		const [otherThread] = await db
			.insert(schema.conversation)
			.values({ userId: "owner", projectId: other })
			.returning({ id: schema.conversation.id });

		const issue = await createIssue("user", "owner", projectId, {
			title: "From a Thread",
			threadId: thread.id,
		});
		const [linked] = await db
			.select({ issueId: schema.conversation.issueId })
			.from(schema.conversation)
			.where(eq(schema.conversation.id, thread.id));
		expect(linked.issueId).toBe(issue.id);
		expect(
			(await getIssue("user", "owner", projectId, issue.id)).activity.map(
				(event) => event.kind,
			),
		).toEqual(["issue_created", "issue_participant_added"]);
		expect(
			(await getIssue("user", "owner", projectId, issue.id)).threads,
		).toEqual([
			expect.objectContaining({ id: thread.id, visibility: "project" }),
		]);
		expect(
			(
				await listActivity("user", "owner", projectId, {
					subjectKind: "thread",
					subjectId: thread.id,
				})
			).events.map((event) => event.kind),
		).toEqual(["thread_linked"]);

		await expect(
			createIssue("user", "owner", projectId, {
				title: "Nope",
				threadId: otherThread.id,
			}),
		).rejects.toMatchObject({ field: "threadId", code: "not_found" });
		await expect(
			createIssue("user", "owner", projectId, {
				title: "Nope",
				threadId: thread.id,
			}),
		).rejects.toMatchObject({ field: "threadId", code: "thread_in_use" });
	});

	it("hides a private Thread from a non-participant's Issue detail and refuses linking one", async () => {
		await addUser("owner", "owner@x.io");
		await addUser("ada", "ada@x.io");
		await addUser("bob", "bob@x.io");
		const projectId = await createProject("owner", { name: "Paper" });
		for (const email of ["ada@x.io", "bob@x.io"])
			await addUserMember("owner", projectId, { email, role: "editor" });

		const [thread] = await db
			.insert(schema.conversation)
			.values({ userId: "owner", projectId, visibility: "private" })
			.returning({ id: schema.conversation.id });
		for (const actorId of ["owner", "bob"])
			await db.insert(schema.threadParticipant).values({
				conversationId: thread.id,
				actorKind: "user",
				actorId,
				addedByKind: "user",
				addedById: "owner",
			});

		const issue = await createIssue("user", "owner", projectId, {
			title: "From a private Thread",
			threadId: thread.id,
		});

		// a participant sees the Thread on the Issue; a non-participant does not even learn it exists
		expect(
			(await getIssue("user", "bob", projectId, issue.id)).threads,
		).toEqual([
			expect.objectContaining({ id: thread.id, visibility: "private" }),
		]);
		expect(
			(await getIssue("user", "ada", projectId, issue.id)).threads,
		).toEqual([]);

		// nor may a non-participant link an Issue to it, even knowing its id
		await expect(
			createIssue("user", "ada", projectId, {
				title: "Peek",
				threadId: thread.id,
			}),
		).rejects.toMatchObject({ field: "threadId", code: "not_found" });
	});

	it("rolls the Issue and its Thread link back together when the caller's transaction fails", async () => {
		const projectId = await createProject("owner", { name: "Paper" });
		const [thread] = await db
			.insert(schema.conversation)
			.values({ userId: "owner", projectId })
			.returning({ id: schema.conversation.id });

		await expect(
			db.transaction(async (tx) => {
				await createIssueIn(tx, "user", "owner", projectId, {
					title: "Gone",
					threadId: thread.id,
				});
				throw new Error("rollback");
			}),
		).rejects.toThrow("rollback");

		expect(
			await db
				.select()
				.from(schema.issue)
				.where(eq(schema.issue.projectId, projectId)),
		).toEqual([]);
		const [unchanged] = await db
			.select({ issueId: schema.conversation.issueId })
			.from(schema.conversation)
			.where(eq(schema.conversation.id, thread.id));
		expect(unchanged.issueId).toBeNull();
	});

	it("lists for any Member, newest updated first, with Type and Status on every row", async () => {
		const projectId = await createProject("owner", { name: "Paper" });
		const [, bug] = await listIssueTypes("user", "owner", projectId);
		const statuses = await listStatuses("user", "owner", projectId);
		const older = await createIssue("user", "owner", projectId, {
			title: "Older",
		});
		const newer = await createIssue("user", "owner", projectId, {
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

		const page = await listIssues("user", "owner", projectId);
		expect(page.issues.map((row) => row.title)).toEqual(["Newer", "Older"]);
		expect(page.issues[0].type).toEqual(
			expect.objectContaining({ name: "Bug" }),
		);
		expect(page.issues[0].status).toEqual(
			expect.objectContaining({ name: "Done", type: "done" }),
		);
		expect(page.next).toBeUndefined();

		await expect(listIssues("user", "eve", projectId)).rejects.toMatchObject({
			field: "project",
			code: "not_found",
		});
	});

	it("filters by Type, Status, Participant and title/body search", async () => {
		await addUser("ada", "ada@x.io");
		const projectId = await createProject("owner", { name: "Paper" });
		await addUserMember("owner", projectId, {
			email: "ada@x.io",
			role: "viewer",
		});
		const types = await listIssueTypes("user", "owner", projectId);
		const statuses = await listStatuses("user", "owner", projectId);
		const bug = await createIssue("user", "owner", projectId, {
			title: "A Bug",
			typeId: types[1].id,
		});
		const withAda = await createIssue("user", "owner", projectId, {
			title: "Needs a needle",
			body: "body text",
			participantIds: [{ actorKind: "user", actorId: "ada" }],
		});
		await createIssue("user", "owner", projectId, {
			title: "Other",
			body: "nothing here",
			statusId: statuses[1].id,
		});

		const byType = await listIssues("user", "owner", projectId, {
			typeId: types[1].id,
		});
		expect(byType.issues.map((row) => row.id)).toEqual([bug.id]);
		const byStatus = await listIssues("user", "owner", projectId, {
			statusId: statuses[1].id,
		});
		expect(byStatus.issues.map((row) => row.title)).toEqual(["Other"]);
		const byParticipant = await listIssues("user", "owner", projectId, {
			participantKind: "user",
			participantId: "ada",
		});
		expect(byParticipant.issues.map((row) => row.id)).toEqual([withAda.id]);
		const byQuery = await listIssues("user", "owner", projectId, {
			q: "needle",
		});
		expect(byQuery.issues.map((row) => row.id)).toEqual([withAda.id]);
		const byBody = await listIssues("user", "owner", projectId, {
			q: "body text",
		});
		expect(byBody.issues.map((row) => row.id)).toEqual([withAda.id]);
	});

	it("pages with a stable cursor", async () => {
		const projectId = await createProject("owner", { name: "Paper" });
		const created = [];
		for (let i = 0; i < 3; i++)
			created.push(
				await createIssue("user", "owner", projectId, {
					title: `Issue ${i}`,
				}),
			);
		for (let i = 0; i < created.length; i++)
			await db
				.update(schema.issue)
				.set({ updatedAt: new Date(`2026-0${i + 1}-01T00:00:00Z`) })
				.where(eq(schema.issue.id, created[i].id));

		const first = await listIssues("user", "owner", projectId, { limit: 2 });
		expect(first.issues.map((row) => row.title)).toEqual([
			"Issue 2",
			"Issue 1",
		]);
		expect(first.next).toBeTruthy();
		const second = await listIssues("user", "owner", projectId, {
			limit: 2,
			cursor: first.next,
		});
		expect(second.issues.map((row) => row.title)).toEqual(["Issue 0"]);
		expect(second.next).toBeUndefined();
	});

	it("edits the built-in fields and moves updated_at", async () => {
		const projectId = await createProject("owner", { name: "Paper" });
		const issue = await createIssue("user", "owner", projectId, {
			title: "Before",
		});
		const before = new Date("2026-01-01T00:00:00Z");
		await db
			.update(schema.issue)
			.set({ updatedAt: before })
			.where(eq(schema.issue.id, issue.id));
		const due = new Date("2026-03-01T00:00:00Z");

		const updated = await updateIssue("user", "owner", projectId, issue.id, {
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
			updateIssue("user", "eve", projectId, issue.id, { title: "Nope" }),
		).rejects.toMatchObject({ field: "project", code: "not_found" });
		await expect(
			updateIssue(
				"user",
				"owner",
				projectId,
				"00000000-0000-0000-0000-000000000000",
				{
					title: "Nope",
				},
			),
		).rejects.toMatchObject({ field: "issueId", code: "not_found" });
	});

	it("writes status_changed only when the Status actually moves", async () => {
		const projectId = await createProject("owner", { name: "Paper" });
		const statuses = await listStatuses("user", "owner", projectId);
		const issue = await createIssue("user", "owner", projectId, {
			title: "Moving",
		});

		await updateIssue("user", "owner", projectId, issue.id, {
			statusId: statuses[1].id,
		});
		const detail = await getIssue("user", "owner", projectId, issue.id);
		expect(detail.status.name).toBe("Doing");
		expect(
			detail.activity.filter((event) => event.kind === "status_changed"),
		).toHaveLength(1);
		expect(
			detail.activity.find((event) => event.kind === "status_changed")?.payload,
		).toEqual({ from: statuses[0].id, to: statuses[1].id });

		await updateIssue("user", "owner", projectId, issue.id, {
			statusId: statuses[1].id,
		});
		expect(
			(await getIssue("user", "owner", projectId, issue.id)).activity.filter(
				(event) => event.kind === "status_changed",
			),
		).toHaveLength(1);
	});

	it("moves to a custom Review Status like any other, for a User or Agent Editor", async () => {
		await addAgent("helper", "Helper");
		const projectId = await createProject("owner", { name: "Paper" });
		await addAgentMember("owner", projectId, {
			agentId: "helper",
			role: "editor",
		});
		const review = await createStatus("user", "owner", projectId, {
			name: "Review",
			type: "active",
		});
		const issue = await createIssue("user", "owner", projectId, {
			title: "Needs sign-off",
		});

		const moved = await changeStatus(
			"agent",
			"helper",
			projectId,
			issue.id,
			review.id,
		);
		expect(moved.statusId).toBe(review.id);
		expect(
			(await getIssue("agent", "helper", projectId, issue.id)).activity.map(
				(event) => event.kind,
			),
		).toEqual(["issue_created", "issue_participant_added", "status_changed"]);
	});

	it("validates custom Fields on create and exposes their definitions and values", async () => {
		const projectId = await createProject("owner", { name: "Paper" });
		const [task] = await listIssueTypes("user", "owner", projectId);
		const estimate = await createField("user", "owner", projectId, {
			key: "estimate",
			name: "Estimate",
			type: "number",
		});
		await attachField("user", "owner", projectId, task.id, estimate.id, {
			required: true,
			position: 1,
		});

		await expect(
			createIssue("user", "owner", projectId, { title: "Missing" }),
		).rejects.toMatchObject({ field: "estimate", code: "field_required" });
		await expect(
			createIssue("user", "owner", projectId, {
				title: "Wrong",
				fields: { estimate: "three" },
			}),
		).rejects.toMatchObject({ field: "estimate", code: "field_invalid" });
		await expect(
			createIssue("user", "owner", projectId, {
				title: "Unknown",
				fields: { estimate: 3, unknown: true },
			}),
		).rejects.toMatchObject({ field: "unknown", code: "field_not_on_type" });

		const issue = await createIssue("user", "owner", projectId, {
			title: "Measured",
			fields: { estimate: 3 },
		});
		const detail = await getIssue("user", "owner", projectId, issue.id);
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
		const projectId = await createProject("owner", { name: "Paper" });
		const [task] = await listIssueTypes("user", "owner", projectId);
		const note = await createField("user", "owner", projectId, {
			key: "note",
			name: "Note",
			type: "text",
		});
		const estimate = await createField("user", "owner", projectId, {
			key: "estimate",
			name: "Estimate",
			type: "number",
		});
		for (const field of [note, estimate])
			await attachField("user", "owner", projectId, task.id, field.id);

		const issue = await createIssue("user", "owner", projectId, {
			title: "Fields",
			fields: { note: "keep me", estimate: 2 },
		});
		await updateIssue("user", "owner", projectId, issue.id, {
			fields: { estimate: 5 },
		});
		let detail = await getIssue("user", "owner", projectId, issue.id);
		expect(
			Object.fromEntries(
				detail.fields.map((field) => [field.key, field.value]),
			),
		).toEqual({ note: "keep me", estimate: 5 });

		await updateIssue("user", "owner", projectId, issue.id, {
			fields: { note: null },
		});
		detail = await getIssue("user", "owner", projectId, issue.id);
		expect(
			Object.fromEntries(
				detail.fields.map((field) => [field.key, field.value]),
			),
		).toEqual({ note: null, estimate: 5 });

		await expect(
			updateIssue("user", "owner", projectId, issue.id, {
				fields: { unknown: 1 },
			}),
		).rejects.toMatchObject({ field: "unknown", code: "field_not_on_type" });
	});

	it("validates the new Type's required Fields on a Type change, keeping old values hidden", async () => {
		const projectId = await createProject("owner", { name: "Paper" });
		const [task, bug] = await listIssueTypes("user", "owner", projectId);
		const estimate = await createField("user", "owner", projectId, {
			key: "estimate",
			name: "Estimate",
			type: "number",
		});
		await attachField("user", "owner", projectId, bug.id, estimate.id, {
			required: true,
		});
		const issue = await createIssue("user", "owner", projectId, {
			title: "Task first",
		});

		await expect(
			updateIssue("user", "owner", projectId, issue.id, {
				typeId: bug.id,
			}),
		).rejects.toMatchObject({ field: "estimate", code: "field_required" });

		const changed = await updateIssue("user", "owner", projectId, issue.id, {
			typeId: bug.id,
			fields: { estimate: 8 },
		});
		expect(changed.typeId).toBe(bug.id);
		let detail = await getIssue("user", "owner", projectId, issue.id);
		expect(detail.type.name).toBe("Bug");
		expect(detail.fields).toEqual([
			expect.objectContaining({ key: "estimate", value: 8 }),
		]);

		await updateIssue("user", "owner", projectId, issue.id, {
			typeId: task.id,
		});
		detail = await getIssue("user", "owner", projectId, issue.id);
		expect(detail.fields).toEqual([]);
		expect(
			await db
				.select()
				.from(schema.issueFieldValue)
				.where(eq(schema.issueFieldValue.issueId, issue.id)),
		).toHaveLength(1);
	});

	it("deletes Participants, field values and Link rows, and unlinks Threads without deleting them", async () => {
		await addUser("owner", "owner@x.io");
		await addUser("ada", "ada@x.io");
		const projectId = await createProject("owner", { name: "Paper" });
		await addUserMember("owner", projectId, {
			email: "ada@x.io",
			role: "editor",
		});
		const [task] = await listIssueTypes("user", "owner", projectId);
		const note = await createField("user", "owner", projectId, {
			key: "note",
			name: "Note",
			type: "text",
		});
		await attachField("user", "owner", projectId, task.id, note.id);
		const [thread] = await db
			.insert(schema.conversation)
			.values({ userId: "owner", projectId })
			.returning({ id: schema.conversation.id });
		const issue = await createIssue("user", "owner", projectId, {
			title: "Doomed",
			fields: { note: "value" },
			participantIds: [{ actorKind: "user", actorId: "ada" }],
			threadId: thread.id,
		});
		await db.insert(schema.link).values({
			projectId,
			subjectKind: "issue",
			subjectId: issue.id,
			url: "https://example.com/pull/1",
			kind: "pull_request",
			createdByKind: "user",
			createdById: "owner",
		});
		// assigning Ada wrote an Inbox row that points at the Issue
		await db.insert(schema.attention).values({
			userId: "ada",
			projectId,
			reason: "assigned",
			subjectKind: "issue",
			subjectId: issue.id,
			actorKind: "user",
			actorId: "owner",
		});

		await deleteIssue("user", "owner", projectId, issue.id);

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
		const [keptThread] = await db
			.select({
				id: schema.conversation.id,
				issueId: schema.conversation.issueId,
			})
			.from(schema.conversation)
			.where(eq(schema.conversation.id, thread.id));
		expect(keptThread).toEqual({ id: thread.id, issueId: null });
		expect(
			(
				await listActivity("user", "owner", projectId, {
					subjectKind: "issue",
					subjectId: issue.id,
				})
			).events.map((event) => event.kind),
		).toContain("issue_deleted");
	});

	it("lets the Owner or the creator delete, refusing every other Editor", async () => {
		await addUser("owner", "owner@x.io");
		await addUser("ada", "ada@x.io");
		await addAgent("helper", "Helper");
		const projectId = await createProject("owner", { name: "Paper" });
		await addUserMember("owner", projectId, {
			email: "ada@x.io",
			role: "editor",
		});
		await addAgentMember("owner", projectId, {
			agentId: "helper",
			role: "editor",
		});
		const byOwner = await createIssue("user", "owner", projectId, {
			title: "Owner's",
		});
		const byEditor = await createIssue("user", "ada", projectId, {
			title: "Editor's",
		});
		const byAgent = await createIssue("agent", "helper", projectId, {
			title: "Agent's",
		});

		await expect(
			deleteIssue("user", "ada", projectId, byOwner.id),
		).rejects.toMatchObject({ field: "project", code: "forbidden" });
		await expect(
			deleteIssue("user", "eve", projectId, byOwner.id),
		).rejects.toMatchObject({ field: "project", code: "not_found" });

		await deleteIssue("user", "owner", projectId, byEditor.id);
		await deleteIssue("agent", "helper", projectId, byAgent.id);
		expect(
			(await listIssues("user", "owner", projectId)).issues.map(
				(issue) => issue.id,
			),
		).toEqual([byOwner.id]);

		await db
			.update(schema.project)
			.set({ state: "archived" })
			.where(eq(schema.project.id, projectId));
		await expect(
			deleteIssue("user", "owner", projectId, byOwner.id),
		).rejects.toMatchObject({ field: "project", code: "archived" });
	});

	it("adds Participants idempotently and removes them without touching the Status", async () => {
		await addUser("owner", "owner@x.io");
		await addUser("ada", "ada@x.io");
		await addAgent("helper", "Helper");
		const projectId = await createProject("owner", { name: "Paper" });
		await addUserMember("owner", projectId, {
			email: "ada@x.io",
			role: "viewer",
		});
		await addAgentMember("owner", projectId, {
			agentId: "helper",
			role: "editor",
		});
		const issue = await createIssue("user", "owner", projectId, {
			title: "Shared",
		});

		await addParticipant("user", "owner", projectId, issue.id, {
			actorKind: "user",
			actorId: "ada",
		});
		await addParticipant("user", "owner", projectId, issue.id, {
			actorKind: "user",
			actorId: "ada",
		});
		expect(
			(await listParticipants("user", "owner", projectId, issue.id)).map(
				(p) => [p.actorKind, p.actorId, p.name],
			),
		).toEqual([
			["user", "owner", "owner"],
			["user", "ada", "ada"],
		]);
		expect(
			(await getIssue("user", "owner", projectId, issue.id)).activity.filter(
				(event) => event.kind === "issue_participant_added",
			),
		).toHaveLength(2);

		const statusBefore = (await getIssue("user", "owner", projectId, issue.id))
			.status.id;
		await removeParticipant("user", "owner", projectId, issue.id, {
			actorKind: "user",
			actorId: "ada",
		});
		await removeParticipant("user", "owner", projectId, issue.id, {
			actorKind: "user",
			actorId: "ada",
		});
		const detail = await getIssue("user", "owner", projectId, issue.id);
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
			addParticipant("user", "owner", projectId, issue.id, {
				actorKind: "user",
				actorId: "eve",
			}),
		).rejects.toMatchObject({
			field: "participantIds",
			code: "participant_invalid",
		});
		await expect(
			addParticipant("user", "ada", projectId, issue.id, {
				actorKind: "agent",
				actorId: "helper",
			}),
		).rejects.toMatchObject({ field: "project", code: "forbidden" });
	});

	it("creates an Issue from the caller's private Project conversation, with no link or comments", async () => {
		await addUser("owner", "owner@x.io");
		const projectId = await createProject("owner", { name: "Paper" });
		const [chat] = await db
			.insert(schema.conversation)
			.values({
				userId: "owner",
				actorId: "owner",
				contextProjectId: projectId,
				title: "Chat",
			})
			.returning({ id: schema.conversation.id });

		const issue = await createIssueFromConversation(
			"user",
			"owner",
			projectId,
			chat.id,
			{ title: " Ship it ", body: "The body" },
		);

		expect(issue).toEqual(
			expect.objectContaining({
				projectId,
				title: "Ship it",
				body: "The body",
				createdByKind: "user",
				createdById: "owner",
			}),
		);
		// the conversation stays independent: it links to no Issue and the Issue owns no hidden conversation
		const [unchanged] = await db
			.select({ issueId: schema.conversation.issueId })
			.from(schema.conversation)
			.where(eq(schema.conversation.id, chat.id));
		expect(unchanged.issueId).toBeNull();
		expect(
			await db
				.select()
				.from(schema.conversation)
				.where(eq(schema.conversation.issueId, issue.id)),
		).toEqual([]);
	});

	it("refuses a Viewer and reads another User's conversation as missing", async () => {
		await addUser("owner", "owner@x.io");
		await addUser("viewer", "viewer@x.io");
		await addUser("other", "other@x.io");
		const projectId = await createProject("owner", { name: "Paper" });
		await addUserMember("owner", projectId, {
			email: "viewer@x.io",
			role: "viewer",
		});
		await addUserMember("owner", projectId, {
			email: "other@x.io",
			role: "editor",
		});
		const chatOf = async (userId: string) => {
			const [chat] = await db
				.insert(schema.conversation)
				.values({
					userId,
					actorId: userId,
					contextProjectId: projectId,
				})
				.returning({ id: schema.conversation.id });
			return chat.id;
		};

		await expect(
			createIssueFromConversation(
				"user",
				"viewer",
				projectId,
				await chatOf("viewer"),
				{ title: "Nope" },
			),
		).rejects.toMatchObject({ field: "project", code: "forbidden" });
		await expect(
			createIssueFromConversation(
				"user",
				"owner",
				projectId,
				await chatOf("other"),
				{ title: "Peek" },
			),
		).rejects.toMatchObject({ field: "conversationId", code: "not_found" });
		expect(
			await db
				.select()
				.from(schema.issue)
				.where(eq(schema.issue.projectId, projectId)),
		).toEqual([]);
	});
});
