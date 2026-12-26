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
	addAgentMember,
	addUserMember,
	listActivity,
	listIssues,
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

	it("uses an open/closed Status that a person moves between, keeping the rest of the Issue flat", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Fixed",
		});
		expect(issue.status).toBe("open");
		expect(issue).not.toHaveProperty("statusId");
		expect(issue).not.toHaveProperty("priority");
		expect(issue).not.toHaveProperty("dueAt");
		expect(issue).not.toHaveProperty("leadUserId");
		await expect(
			createIssue("user", "owner", workspaceId, {
				title: "Bad",
				status: "active" as never,
			}),
		).rejects.toMatchObject({ field: "status", code: "invalid_status" });

		expect(
			(await changeStatus("user", "owner", workspaceId, issue.id, "closed"))
				.status,
		).toBe("closed");
		await expect(
			changeStatus("user", "owner", workspaceId, issue.id, "bogus" as never),
		).rejects.toMatchObject({ field: "status", code: "invalid_status" });
		const reopened = await changeStatus(
			"user",
			"owner",
			workspaceId,
			issue.id,
			"open",
		);
		expect(reopened.status).toBe("open");

		const detail = await getIssue("user", "owner", workspaceId, issue.id);
		expect(detail.issue.status).toBe("open");
		expect(detail).not.toHaveProperty("status");
		expect(detail).not.toHaveProperty("lead");
		expect(
			detail.activity
				.filter((event) => event.kind === "status_changed")
				.map((event) => event.payload),
		).toEqual([
			{ from: "open", to: "closed" },
			{ from: "closed", to: "open" },
		]);
	});

	it("creates an Issue with the default open Status and makes the creator a Participant", async () => {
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
				status: "open",
				createdByKind: "user",
				createdById: "owner",
			}),
		);
		const detail = await getIssue("user", "owner", workspaceId, issue.id);
		expect(detail).not.toHaveProperty("type");
		expect(detail).not.toHaveProperty("fields");
		expect(detail.issue.status).toBe("open");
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

	it("lists for any Member, newest updated first, with fixed Status on every row", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		const older = await createIssue("user", "owner", workspaceId, {
			title: "Older",
		});
		const newer = await createIssue("user", "owner", workspaceId, {
			title: "Newer",
			status: "closed",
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
		expect(page.issues[0]).not.toHaveProperty("type");
		expect(page.issues[0].status).toBe("closed");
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

	it("filters by Status, Participant and title/body search", async () => {
		await addUser("ada", "ada@x.io");
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addUserMember("owner", workspaceId, {
			email: "ada@x.io",
			role: "viewer",
		});
		const withAda = await createIssue("user", "owner", workspaceId, {
			title: "Needs a needle",
			body: "body text",
			participantIds: [{ actorKind: "user", actorId: "ada" }],
		});
		const other = await createIssue("user", "owner", workspaceId, {
			title: "Other",
			body: "nothing here",
			status: "closed",
		});

		const byStatus = await listIssues("user", "owner", workspaceId, {
			status: "closed",
		});
		expect(byStatus.issues.map((row) => row.title)).toEqual(["Other"]);
		await expect(
			listIssues("user", "owner", workspaceId, { status: "active" as never }),
		).rejects.toMatchObject({ field: "status", code: "invalid_status" });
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
		const byNumber = await listIssues("user", "owner", workspaceId, {
			q: "2",
		});
		expect(byNumber.issues.map((row) => row.id)).toEqual([other.id]);
		const byHashtagNumber = await listIssues("user", "owner", workspaceId, {
			q: "#1",
		});
		expect(byHashtagNumber.issues.map((row) => row.id)).toEqual([withAda.id]);
		// a number outside Postgres' integer range is only text, not a failing comparison
		expect(
			(
				await listIssues("user", "owner", workspaceId, {
					q: "99999999999999999999",
				})
			).issues,
		).toEqual([]);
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

	it("aggregates each Issue once with derived progress and related filter for the workspace panel", async () => {
		await addUser("owner", "owner@x.io");
		await addUser("ada", "ada@x.io");
		await addUser("bob", "bob@x.io");
		await addAgent("alpha", "Alpha");
		await addAgent("beta", "Beta");
		await addAgent("gamma", "Gamma");
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		for (const id of ["ada", "bob"])
			await addUserMember("owner", workspaceId, {
				email: `${id}@x.io`,
				role: "editor",
			});
		for (const agentId of ["alpha", "beta"])
			await addAgentMember("owner", workspaceId, {
				agentId,
				role: "editor",
				sponsorUserId: "ada",
			});
		await addAgentMember("owner", workspaceId, {
			agentId: "gamma",
			role: "editor",
			sponsorUserId: "bob",
		});

		// #1: a human draft related to Ada
		const draft = await createIssue("user", "owner", workspaceId, {
			title: "Human draft",
			participantIds: [{ actorKind: "user", actorId: "ada" }],
		});
		// #2: a running execution on an Issue Ada owns
		const running = await createIssue("user", "ada", workspaceId, {
			title: "Running export",
		});
		const runningRoot = (
			await db
				.insert(schema.conversation)
				.values({
					userId: "ada",
					workspaceId,
					issueId: running.id,
					purpose: "issue_execution",
					agentId: "gamma",
					humanEnabled: true,
					status: "running",
				})
				.returning({ id: schema.conversation.id })
		)[0].id;
		// #3: two pending Questions from two Agents on one Issue
		const questions = await createIssue("user", "ada", workspaceId, {
			title: "CSV has 128 rows",
		});
		const shared = (
			await db
				.insert(schema.conversation)
				.values({
					userId: "ada",
					workspaceId,
					issueId: questions.id,
					purpose: "issue_comments",
				})
				.returning({ id: schema.conversation.id })
		)[0].id;
		const asked: {
			agentId: string;
			conversationId: string;
			messageId: number;
		}[] = [];
		for (const agentId of ["alpha", "beta"]) {
			const root = (
				await db
					.insert(schema.conversation)
					.values({
						userId: "ada",
						workspaceId,
						issueId: questions.id,
						purpose: "issue_execution",
						agentId,
						humanEnabled: true,
						awaitingReply: true,
					})
					.returning({ id: schema.conversation.id })
			)[0].id;
			const messageId = (
				await db
					.insert(schema.message)
					.values({
						conversationId: shared,
						authorKind: "agent",
						authorId: agentId,
						message: { role: "assistant", content: [] },
						model: "m",
						thinkingLevel: "off",
					})
					.returning({ id: schema.message.id })
			)[0].id;
			await db.insert(schema.issueQuestion).values({
				workspaceId,
				issueId: questions.id,
				agentId,
				conversationId: root,
				publicMessageId: messageId,
				question: `Question from ${agentId}`,
				suggestions: [],
			});
			asked.push({ agentId, conversationId: root, messageId });
		}
		// #4: someone else's work, unrelated to Ada
		const unrelated = await createIssue("user", "owner", workspaceId, {
			title: "Bob's private draft",
		});
		await db.insert(schema.conversation).values({
			userId: "bob",
			workspaceId,
			issueId: unrelated.id,
			purpose: "issue_execution",
			agentId: "gamma",
			humanEnabled: true,
			status: "failed",
			failure: "error",
		});

		// the list has one row per Issue, with derived progress rather than duplicated question rows
		const all = await listIssues("user", "ada", workspaceId);
		expect(all.issues.map((row) => row.id)).toEqual(
			[running.id, questions.id, draft.id, unrelated.id].sort((a, b) => {
				const at = (id: string) =>
					all.issues.find((row) => row.id === id)?.updatedAt;
				return new Date(at(b) ?? 0).getTime() - new Date(at(a) ?? 0).getTime();
			}),
		);
		const byId = new Map(all.issues.map((row) => [row.id, row]));
		expect(byId.get(draft.id)?.progress).toEqual(
			expect.objectContaining({ draft: true, waitingQuestions: 0 }),
		);
		expect(byId.get(running.id)?.progress).toEqual(
			expect.objectContaining({ draft: false, runningAgents: 1 }),
		);
		expect(byId.get(questions.id)?.progress).toEqual(
			expect.objectContaining({ draft: false, waitingQuestions: 2 }),
		);
		expect(byId.get(unrelated.id)?.progress).toEqual(
			expect.objectContaining({ failedAgents: 1 }),
		);

		// "mine" keeps the Issues Ada created, joins, sponsors an Agent on, or is notified about
		const related = await listIssues("user", "ada", workspaceId, {
			related: "me",
		});
		expect(new Set(related.issues.map((row) => row.id))).toEqual(
			new Set([draft.id, running.id, questions.id]),
		);
		expect(
			(
				await listIssues("user", "bob", workspaceId, { related: "me" })
			).issues.map((row) => row.id),
		).toEqual(expect.arrayContaining([unrelated.id]));
		expect(
			(
				await listIssues("user", "ada", workspaceId, { related: "me" })
			).issues.some((row) => row.id === unrelated.id),
		).toBe(false);

		// each pending Question still carries its own Agent and reply target
		const detail = await getIssue("user", "ada", workspaceId, questions.id);
		expect(
			detail.questions
				.map((question) => ({
					agentId: question.agentId,
					publicMessageId: question.publicMessageId,
					conversationId: question.conversationId,
				}))
				.sort((a, b) => a.agentId.localeCompare(b.agentId)),
		).toEqual(
			asked
				.map((item) => ({
					agentId: item.agentId,
					publicMessageId: item.messageId,
					conversationId: item.conversationId,
				}))
				.sort((a, b) => a.agentId.localeCompare(b.agentId)),
		);

		// search and status filters run before paging, so an older match is still reachable
		const page = await listIssues("user", "ada", workspaceId, {
			limit: 1,
		});
		expect(page.next).toBeTruthy();
		let cursor = page.next;
		const seen = page.issues.map((row) => row.id);
		while (cursor) {
			const rest = await listIssues("user", "ada", workspaceId, {
				limit: 1,
				cursor,
			});
			seen.push(...rest.issues.map((row) => row.id));
			cursor = rest.next;
		}
		expect(new Set(seen)).toEqual(new Set(all.issues.map((row) => row.id)));
		expect(
			(await listIssues("user", "ada", workspaceId, { q: "128", limit: 1 }))
				.issues,
		).toEqual([expect.objectContaining({ id: questions.id })]);

		// a stopped execution is no longer counted as running work, while the Issue is still not a draft
		await db
			.update(schema.conversation)
			.set({ stoppedAt: new Date() })
			.where(eq(schema.conversation.id, runningRoot));
		const stopped = (await listIssues("user", "ada", workspaceId)).issues.find(
			(row) => row.id === running.id,
		);
		expect(stopped?.progress).toEqual(
			expect.objectContaining({ draft: false, runningAgents: 0 }),
		);
	});

	it("edits the title, body and status and moves updated_at", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Before",
		});
		const before = new Date("2026-01-01T00:00:00Z");
		await db
			.update(schema.issue)
			.set({ updatedAt: before })
			.where(eq(schema.issue.id, issue.id));

		const updated = await updateIssue("user", "owner", workspaceId, issue.id, {
			title: " After ",
			body: "Body",
			bodyVersion: issue.bodyVersion,
			status: "closed",
		});

		expect(updated).toEqual(
			expect.objectContaining({
				title: "After",
				body: "Body",
				status: "closed",
			}),
		);
		expect(updated.updatedAt.getTime()).toBeGreaterThan(before.getTime());
		await expect(
			updateIssue("user", "owner", workspaceId, issue.id, {
				status: "active" as never,
			}),
		).rejects.toMatchObject({ field: "status", code: "invalid_status" });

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

	it("writes status_changed only when the Status actually moves", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Moving",
		});

		await updateIssue("user", "owner", workspaceId, issue.id, {
			status: "closed",
		});
		const detail = await getIssue("user", "owner", workspaceId, issue.id);
		expect(detail.issue.status).toBe("closed");
		expect(
			detail.activity.filter((event) => event.kind === "status_changed"),
		).toHaveLength(1);
		expect(
			detail.activity.find((event) => event.kind === "status_changed")?.payload,
		).toEqual({ from: "open", to: "closed" });

		await updateIssue("user", "owner", workspaceId, issue.id, {
			status: "closed",
		});
		expect(
			(await getIssue("user", "owner", workspaceId, issue.id)).activity.filter(
				(event) => event.kind === "status_changed",
			),
		).toHaveLength(1);
	});

	it("moves an Issue with changeStatus for a human Editor and refuses an Agent", async () => {
		await addUser("editor", "editor@x.io");
		await addAgent("helper", "Helper");
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addUserMember("owner", workspaceId, {
			email: "editor@x.io",
			role: "editor",
		});
		await addAgentMember("owner", workspaceId, {
			agentId: "helper",
			role: "editor",
		});
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Needs sign-off",
		});

		const moved = await changeStatus(
			"user",
			"editor",
			workspaceId,
			issue.id,
			"closed",
		);
		expect(moved.status).toBe("closed");
		expect(
			(await getIssue("user", "editor", workspaceId, issue.id)).activity.map(
				(event) => event.kind,
			),
		).toEqual(["issue_created", "issue_participant_added", "status_changed"]);
		await expect(
			changeStatus("agent", "helper", workspaceId, issue.id, "open"),
		).rejects.toMatchObject({ field: "status", code: "forbidden" });
	});

	it("deletes Participants and Link rows, and its hidden comment Conversation with its comments", async () => {
		await addUser("owner", "owner@x.io");
		await addUser("ada", "ada@x.io");
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addUserMember("owner", workspaceId, {
			email: "ada@x.io",
			role: "editor",
		});
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Doomed",
			participantIds: [{ actorKind: "user", actorId: "ada" }],
		});
		// its hidden comment Conversation and the comments in it
		const [chat] = await db
			.insert(schema.conversation)
			.values({
				userId: "owner",
				workspaceId,
				issueId: issue.id,
				purpose: "issue_comments",
			})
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
		).issue.status;
		await removeParticipant("user", "owner", workspaceId, issue.id, {
			actorKind: "user",
			actorId: "ada",
		});
		await removeParticipant("user", "owner", workspaceId, issue.id, {
			actorKind: "user",
			actorId: "ada",
		});
		const detail = await getIssue("user", "owner", workspaceId, issue.id);
		expect(detail.issue.status).toBe(statusBefore);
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
			(await getIssue("user", "owner", workspaceId, issue.id)).executions,
		).toEqual([]);

		const [created] = await db
			.insert(schema.conversation)
			.values({
				userId: "owner",
				actorId: "owner",
				workspaceId,
				issueId: issue.id,
				agentId: "helper",
				purpose: "issue_execution",
				status: "running",
				awaitingReply: false,
			})
			.returning({ id: schema.conversation.id });

		expect(
			(await getIssue("user", "owner", workspaceId, issue.id)).executions,
		).toEqual([
			{
				agentId: "helper",
				conversationId: created.id,
				status: "running",
				awaitingReply: false,
				question: null,
				failure: null,
				stopped: false,
			},
		]);

		await db
			.update(schema.conversation)
			.set({ stoppedAt: new Date() })
			.where(eq(schema.conversation.id, created.id));
		expect(
			(await getIssue("user", "owner", workspaceId, issue.id)).executions[0],
		).toMatchObject({ stopped: true });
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
				purpose: "issue_execution",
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
			(await getIssue("user", "owner", workspaceId, issue.id)).executions[0];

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
			messageId: expect.any(Number),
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
			messageId: expect.any(Number),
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
				purpose: "issue_execution",
				status: "failed",
				failure: "spending_limit",
			})
			.returning({ id: schema.conversation.id });

		expect(
			(await getIssue("user", "ada", workspaceId, issue.id)).executions,
		).toEqual([
			{
				agentId: "helper",
				conversationId: conv.id,
				status: "failed",
				awaitingReply: false,
				question: null,
				failure: "spending_limit",
				stopped: false,
			},
		]);
		await expect(
			getIssue("user", "stranger", workspaceId, issue.id),
		).rejects.toMatchObject({ code: "not_found" });

		await db
			.update(schema.conversation)
			.set({ failure: null })
			.where(eq(schema.conversation.id, conv.id));
		expect(
			(await getIssue("user", "owner", workspaceId, issue.id)).executions[0],
		).toMatchObject({ status: "failed", failure: "error" });

		await archiveWorkspace("owner", workspaceId);
		// archiving invalidates the execution root for good
		expect(
			(await getIssue("user", "ada", workspaceId, issue.id)).executions,
		).toEqual([]);
	});

	it("keeps an Issue to number, title, body, status, Participants and Links, with no Type or custom Fields", async () => {
		await addUser("owner", "owner@x.io");
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Lean",
			body: "Only the essentials",
			status: "closed",
		});
		expect(issue).not.toHaveProperty("typeId");
		expect(issue).not.toHaveProperty("fields");
		const detail = await getIssue("user", "owner", workspaceId, issue.id);
		expect(detail).not.toHaveProperty("type");
		expect(detail).not.toHaveProperty("fields");
		const page = await listIssues("user", "owner", workspaceId);
		expect(page.issues[0]).not.toHaveProperty("type");
		expect(page.issues[0]).not.toHaveProperty("typeId");
	});

	it("keeps Issues flat: no parent, sub-issue or relation data, and no inheritance", async () => {
		await addUser("owner", "owner@x.io");
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		const other = await createIssue("user", "owner", workspaceId, {
			title: "Other",
			status: "closed",
		});

		const child = await createIssue("user", "owner", workspaceId, {
			title: "Flat",
			parentId: other.id,
		} as never);
		expect(child).not.toHaveProperty("parentId");
		expect(child).not.toHaveProperty("typeId");
		expect(child.status).toBe("open");
		for (const key of ["statusId", "leadUserId", "priority", "dueAt"])
			expect(child).not.toHaveProperty(key);

		const detail = await getIssue("user", "owner", workspaceId, child.id);
		expect(detail).not.toHaveProperty("parent");
		expect(detail).not.toHaveProperty("subIssues");
		expect(detail).not.toHaveProperty("progress");
		expect(detail).not.toHaveProperty("relations");
		expect(detail.issue).not.toHaveProperty("parentId");

		const updated = await updateIssue("user", "owner", workspaceId, child.id, {
			title: "Flat updated",
			parentId: other.id,
		} as never);
		expect(updated).not.toHaveProperty("parentId");
		expect(updated.title).toBe("Flat updated");

		const rows = (await listIssues("user", "owner", workspaceId)).issues;
		for (const row of rows) {
			expect(row).not.toHaveProperty("parentId");
			expect(row).not.toHaveProperty("subIssueTotal");
			expect(row).not.toHaveProperty("subIssueDone");
		}

		await deleteIssue("user", "owner", workspaceId, other.id);
		expect(
			(await listIssues("user", "owner", workspaceId)).issues.map(
				(row) => row.id,
			),
		).toEqual([child.id]);
	});
});

// Ticket 06: open/closed is a human decision, separate from execution progress and waiting work.
describe.skipIf(!url)("Issue open/closed (Postgres)", () => {
	beforeEach(async () => {
		await db.execute(sql`truncate workspace, limits, agent, "user" cascade`);
	});

	it("defaults to open, validates only open/closed, and lets only human Writers close or reopen", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addUser("editor", "editor@x.io");
		await addUser("viewer", "viewer@x.io");
		await addUserMember("owner", workspaceId, {
			email: "editor@x.io",
			role: "editor",
		});
		await addUserMember("owner", workspaceId, {
			email: "viewer@x.io",
			role: "viewer",
		});
		await addAgent("helper", "Helper");
		await addAgentMember("owner", workspaceId, {
			agentId: "helper",
			role: "editor",
		});

		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Ship it",
		});
		expect(issue.status).toBe("open");
		for (const legacy of ["todo", "doing", "done", "canceled", "active"]) {
			await expect(
				createIssue("user", "owner", workspaceId, {
					title: "Bad",
					status: legacy as never,
				}),
			).rejects.toMatchObject({ field: "status", code: "invalid_status" });
			await expect(
				updateIssue("user", "owner", workspaceId, issue.id, {
					status: legacy as never,
				}),
			).rejects.toMatchObject({ field: "status", code: "invalid_status" });
			await expect(
				listIssues("user", "owner", workspaceId, {
					status: legacy as never,
				}),
			).rejects.toMatchObject({ field: "status", code: "invalid_status" });
		}

		const closed = await changeStatus(
			"user",
			"owner",
			workspaceId,
			issue.id,
			"closed",
		);
		expect(closed.status).toBe("closed");
		const reopened = await updateIssue(
			"user",
			"editor",
			workspaceId,
			issue.id,
			{ status: "open" },
		);
		expect(reopened.status).toBe("open");
		expect(
			(await getIssue("user", "owner", workspaceId, issue.id)).activity
				.filter((event) => event.kind === "status_changed")
				.map((event) => event.payload),
		).toEqual([
			{ from: "open", to: "closed" },
			{ from: "closed", to: "open" },
		]);

		await expect(
			updateIssue("user", "viewer", workspaceId, issue.id, {
				status: "closed",
			}),
		).rejects.toMatchObject({ field: "workspace", code: "forbidden" });
		await expect(
			changeStatus("agent", "helper", workspaceId, issue.id, "closed"),
		).rejects.toMatchObject({ field: "status", code: "forbidden" });
		await expect(
			updateIssue("agent", "helper", workspaceId, issue.id, {
				status: "closed",
			}),
		).rejects.toMatchObject({ field: "status", code: "forbidden" });
		// an Agent may still edit the text
		expect(
			(
				await updateIssue("agent", "helper", workspaceId, issue.id, {
					title: "Edited by Agent",
				})
			).title,
		).toBe("Edited by Agent");

		await archiveWorkspace("owner", workspaceId);
		await expect(
			updateIssue("user", "owner", workspaceId, issue.id, {
				status: "closed",
			}),
		).rejects.toMatchObject({ field: "workspace", code: "archived" });
	});

	it("refuses closing while any queued, running, waiting, descendant, background or timed work remains", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		const fresh = async (title: string) =>
			createIssue("user", "owner", workspaceId, { title });
		const rootFor = async (issueId: string) => {
			const [root] = await db
				.insert(schema.conversation)
				.values({
					userId: "owner",
					actorId: "owner",
					workspaceId,
					issueId,
					agentId: "helper",
					purpose: "issue_execution",
				})
				.returning({ id: schema.conversation.id });
			return root.id;
		};
		const closeBlocked = async (issueId: string) => {
			await expect(
				updateIssue("user", "owner", workspaceId, issueId, {
					status: "closed",
				}),
			).rejects.toMatchObject({ field: "status", code: "active_work" });
		};
		const closeOk = async (issueId: string) => {
			expect(
				(
					await updateIssue("user", "owner", workspaceId, issueId, {
						status: "closed",
					})
				).status,
			).toBe("closed");
		};
		const messageFor = async (conversationId: string) => {
			const [row] = await db
				.insert(schema.message)
				.values({
					conversationId,
					message: { role: "assistant", content: "hi", timestamp: 0 },
					model: "faux/faux-1",
					thinkingLevel: "off",
				})
				.returning({ id: schema.message.id });
			return row.id;
		};

		// a running root
		{
			const issue = await fresh("Running");
			const root = await rootFor(issue.id);
			await db
				.update(schema.conversation)
				.set({ status: "running" })
				.where(eq(schema.conversation.id, root));
			await closeBlocked(issue.id);
			await db
				.update(schema.conversation)
				.set({ status: "idle" })
				.where(eq(schema.conversation.id, root));
			await closeOk(issue.id);
		}
		// queued input
		{
			const issue = await fresh("Queued");
			const root = await rootFor(issue.id);
			const [row] = await db
				.insert(schema.inbox)
				.values({
					conversationId: root,
					message: { role: "user", content: "later", timestamp: 0 },
					model: "faux/faux-1",
					thinkingLevel: "off",
					wake: true,
				})
				.returning({ id: schema.inbox.id });
			await closeBlocked(issue.id);
			await db.delete(schema.inbox).where(eq(schema.inbox.id, row.id));
			await closeOk(issue.id);
		}
		// awaiting an answer / pending Question
		{
			const issue = await fresh("Waiting");
			const root = await rootFor(issue.id);
			await db
				.update(schema.conversation)
				.set({ awaitingReply: true })
				.where(eq(schema.conversation.id, root));
			await db.insert(schema.issueQuestion).values({
				workspaceId,
				issueId: issue.id,
				agentId: "helper",
				conversationId: root,
				question: "Which?",
			});
			await closeBlocked(issue.id);
			await db
				.update(schema.issueQuestion)
				.set({ status: "withdrawn", withdrawnAt: new Date() })
				.where(eq(schema.issueQuestion.conversationId, root));
			await db
				.update(schema.conversation)
				.set({ awaitingReply: false })
				.where(eq(schema.conversation.id, root));
			await closeOk(issue.id);
		}
		// unfinished Subagent descendant
		{
			const issue = await fresh("Descendant");
			const root = await rootFor(issue.id);
			const [child] = await db
				.insert(schema.conversation)
				.values({
					userId: "owner",
					workspaceId,
					issueId: issue.id,
					parentId: root,
					agentId: "helper",
				})
				.returning({ id: schema.conversation.id });
			await db.insert(schema.subagent).values({
				conversationId: child.id,
				toolCallId: "call-sub",
				number: 1,
				brief: "look",
				outcome: "queued",
			});
			await closeBlocked(issue.id);
			await db
				.update(schema.subagent)
				.set({ outcome: "completed" })
				.where(eq(schema.subagent.conversationId, child.id));
			await closeOk(issue.id);
		}
		// running Background Call
		{
			const issue = await fresh("Background");
			const root = await rootFor(issue.id);
			const messageId = await messageFor(root);
			const [call] = await db
				.insert(schema.backgroundCall)
				.values({
					conversationId: root,
					toolCallId: "call-bg",
					mcpServerId: "server",
					toolName: "wait",
					reference: {},
					jobId: "job-bg",
					messageId,
				})
				.returning({ id: schema.backgroundCall.id });
			await closeBlocked(issue.id);
			await db
				.update(schema.backgroundCall)
				.set({ status: "completed" })
				.where(eq(schema.backgroundCall.id, call.id));
			await closeOk(issue.id);
		}
		// Timer still set
		{
			const issue = await fresh("Timed");
			const root = await rootFor(issue.id);
			const messageId = await messageFor(root);
			await db.insert(schema.timer).values({
				conversationId: root,
				note: "check",
				ringsAt: new Date(Date.now() + 60_000),
				messageId,
				model: "faux/faux-1",
				thinkingLevel: "off",
			});
			await closeBlocked(issue.id);
			await db
				.delete(schema.timer)
				.where(eq(schema.timer.conversationId, root));
			await closeOk(issue.id);
		}
		// a descendant Conversation still running
		{
			const issue = await fresh("Running child");
			const root = await rootFor(issue.id);
			const [child] = await db
				.insert(schema.conversation)
				.values({
					userId: "owner",
					workspaceId,
					issueId: issue.id,
					parentId: root,
					status: "running",
				})
				.returning({ id: schema.conversation.id });
			await closeBlocked(issue.id);
			await db
				.update(schema.conversation)
				.set({ status: "idle" })
				.where(eq(schema.conversation.id, child.id));
			await closeOk(issue.id);
		}
	});

	it("writes assigned Attention with Participants and never for the actor themselves", async () => {
		await addUser("owner", "owner@x.io");
		await addUser("ada", "ada@x.io");
		await addUser("bob", "bob@x.io");
		await addAgent("bot", "Bot");
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		for (const email of ["ada@x.io", "bob@x.io"])
			await addUserMember("owner", workspaceId, { email, role: "editor" });
		await addAgentMember("owner", workspaceId, {
			agentId: "bot",
			role: "editor",
		});
		const attention = async (userId: string, issueId: string) =>
			await db
				.select({
					id: schema.attention.id,
					actorKind: schema.attention.actorKind,
					actorId: schema.attention.actorId,
				})
				.from(schema.attention)
				.where(
					sql`${schema.attention.userId} = ${userId}
							and ${schema.attention.reason} = 'assigned'
							and ${schema.attention.subjectId} = ${issueId}`,
				);
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Assign",
			participantIds: [
				{ actorKind: "user", actorId: "owner" },
				{ actorKind: "user", actorId: "ada" },
			],
		});
		expect(await attention("owner", issue.id)).toEqual([]);
		expect(await attention("ada", issue.id)).toHaveLength(1);
		await addParticipant("user", "owner", workspaceId, issue.id, {
			actorKind: "user",
			actorId: "bob",
		});
		expect(await attention("bob", issue.id)).toHaveLength(1);
		const second = await createIssue("user", "owner", workspaceId, {
			title: "Self add",
		});
		await addParticipant("user", "ada", workspaceId, second.id, {
			actorKind: "user",
			actorId: "ada",
		});
		expect(await attention("ada", second.id)).toEqual([]);
		await addParticipant("agent", "bot", workspaceId, second.id, {
			actorKind: "user",
			actorId: "bob",
		});
		expect(await attention("bob", second.id)).toEqual([
			expect.objectContaining({ actorKind: "agent", actorId: "bot" }),
		]);
	});
});
