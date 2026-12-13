import { beforeEach, describe, expect, it } from "vitest";

// Needs a migrated, throwaway Postgres: TEST_DATABASE_URL is wiped before every test
const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;
const { db } = await import("@orqestra/db");
const schema = await import("@orqestra/db/schema");
const { eq, sql } = await import("drizzle-orm");
const { createProject, createIssue, getIssue, listActivity, addUserMember } =
	await import("./index.ts");
const { addLink, listLinks, removeLink } = await import("./links.ts");

describe.skipIf(!url)("Project Links (Postgres)", () => {
	beforeEach(async () => {
		await db.execute(sql`truncate project, limits, agent, "user" cascade`);
	});

	it("attaches a Link to one Issue and lists it for a Member", async () => {
		const projectId = await createProject("owner", { name: "Paper" });
		const issue = await createIssue("user", "owner", projectId, {
			title: "Has a PR",
		});

		const created = await addLink("user", "owner", projectId, {
			subjectKind: "issue",
			subjectId: issue.id,
			kind: "pull_request",
			url: "https://example.com/pr/1",
			title: "Fix it",
		});
		expect(created).toEqual(
			expect.objectContaining({
				projectId,
				subjectKind: "issue",
				subjectId: issue.id,
				kind: "pull_request",
				url: "https://example.com/pr/1",
				title: "Fix it",
				createdByKind: "user",
				createdById: "owner",
			}),
		);
		expect(
			await listLinks("user", "owner", projectId, {
				subjectKind: "issue",
				subjectId: issue.id,
			}),
		).toEqual([created]);
		expect(
			(await getIssue("user", "owner", projectId, issue.id)).links,
		).toEqual([created]);
		expect(
			(
				await listActivity("user", "owner", projectId, {
					subjectKind: "link",
					subjectId: created.id,
				})
			).events.map((event) => event.kind),
		).toEqual(["link_added"]);
	});

	it("requires a URL and a known kind", async () => {
		const projectId = await createProject("owner", { name: "Paper" });
		const issue = await createIssue("user", "owner", projectId, {
			title: "Link shape",
		});

		await expect(
			addLink("user", "owner", projectId, {
				subjectKind: "issue",
				subjectId: issue.id,
				url: "   ",
			}),
		).rejects.toMatchObject({ field: "url", code: "invalid_link" });
		await expect(
			addLink("user", "owner", projectId, {
				subjectKind: "issue",
				subjectId: issue.id,
				kind: "video" as never,
				url: "https://example.com/1",
			}),
		).rejects.toMatchObject({ field: "kind", code: "invalid_link" });
	});

	it("attaches to a Thread or an Issue of the same Project, and only one subject each", async () => {
		const projectId = await createProject("owner", { name: "Paper" });
		const other = await createProject("owner", { name: "Other" });
		const issue = await createIssue("user", "owner", projectId, {
			title: "Issue",
		});
		const [thread] = await db
			.insert(schema.conversation)
			.values({ userId: "owner", projectId })
			.returning({ id: schema.conversation.id });
		const [otherThread] = await db
			.insert(schema.conversation)
			.values({ userId: "owner", projectId: other })
			.returning({ id: schema.conversation.id });

		const onThread = await addLink("user", "owner", projectId, {
			subjectKind: "thread",
			subjectId: thread.id,
			url: "https://example.com/thread",
		});
		expect(onThread).toEqual(
			expect.objectContaining({
				subjectKind: "thread",
				subjectId: thread.id,
				kind: "url",
			}),
		);
		const onIssue = await addLink("user", "owner", projectId, {
			subjectKind: "issue",
			subjectId: issue.id,
			url: "https://example.com/thread",
		});
		expect(
			await listLinks("user", "owner", projectId, {
				subjectKind: "issue",
				subjectId: issue.id,
			}),
		).toEqual([onIssue]);
		expect(
			await listLinks("user", "owner", projectId, {
				subjectKind: "thread",
				subjectId: thread.id,
			}),
		).toEqual([onThread]);

		await expect(
			addLink("user", "owner", projectId, {
				subjectKind: "issue",
				subjectId: issue.id,
				url: "https://example.com/other",
			}),
		).resolves.toBeTruthy();
		await expect(
			addLink("user", "owner", projectId, {
				subjectKind: "thread",
				subjectId: otherThread.id,
				url: "https://example.com/other",
			}),
		).rejects.toMatchObject({ field: "subjectId", code: "not_found" });
		await expect(
			listLinks("user", "owner", projectId, {
				subjectKind: "thread",
				subjectId: otherThread.id,
			}),
		).rejects.toMatchObject({ field: "subjectId", code: "not_found" });
	});

	it("lets any Member read Links, but only an Owner or Editor change them", async () => {
		await db.insert(schema.user).values([
			{
				id: "viewer",
				name: "viewer",
				email: "viewer@x.io",
				lastActiveAt: new Date(),
			},
			{
				id: "editor",
				name: "editor",
				email: "editor@x.io",
				lastActiveAt: new Date(),
			},
		]);
		const projectId = await createProject("owner", { name: "Paper" });
		await addUserMember("owner", projectId, {
			email: "viewer@x.io",
			role: "viewer",
		});
		await addUserMember("owner", projectId, {
			email: "editor@x.io",
			role: "editor",
		});
		const issue = await createIssue("user", "owner", projectId, {
			title: "Shared",
		});
		const link = await addLink("user", "editor", projectId, {
			subjectKind: "issue",
			subjectId: issue.id,
			url: "https://example.com/shared",
		});

		await expect(
			listLinks("user", "viewer", projectId, {
				subjectKind: "issue",
				subjectId: issue.id,
			}),
		).resolves.toEqual([link]);
		await expect(
			addLink("user", "viewer", projectId, {
				subjectKind: "issue",
				subjectId: issue.id,
				url: "https://example.com/nope",
			}),
		).rejects.toMatchObject({ field: "project", code: "forbidden" });
		await expect(
			removeLink("user", "viewer", projectId, link.id),
		).rejects.toMatchObject({ field: "project", code: "forbidden" });
		await expect(
			listLinks("user", "eve", projectId, {
				subjectKind: "issue",
				subjectId: issue.id,
			}),
		).rejects.toMatchObject({ field: "project", code: "not_found" });
	});

	it("removes the one row, refusing another Project's Link", async () => {
		const projectId = await createProject("owner", { name: "Paper" });
		const other = await createProject("owner", { name: "Other" });
		const issue = await createIssue("user", "owner", projectId, {
			title: "Link shape",
		});
		const link = await addLink("user", "owner", projectId, {
			subjectKind: "issue",
			subjectId: issue.id,
			url: "https://example.com/1",
		});
		const [otherLink] = await db
			.insert(schema.link)
			.values({
				projectId: other,
				subjectKind: "issue",
				subjectId: issue.id,
				url: "https://example.com/2",
				createdByKind: "user",
				createdById: "owner",
			})
			.returning({ id: schema.link.id });

		await expect(
			removeLink("user", "owner", projectId, otherLink.id),
		).rejects.toMatchObject({ field: "linkId", code: "not_found" });
		await removeLink("user", "owner", projectId, link.id);
		expect(
			await db.select().from(schema.link).where(eq(schema.link.id, link.id)),
		).toEqual([]);
		expect(
			(
				await listActivity("user", "owner", projectId, {
					subjectKind: "link",
					subjectId: link.id,
				})
			).events.map((event) => event.kind),
		).toEqual(["link_removed", "link_added"]);
	});

	it("keeps a private Thread's Links and their Activity to its Participants", async () => {
		await db.insert(schema.user).values([
			{
				id: "ada",
				name: "ada",
				email: "ada@x.io",
				lastActiveAt: new Date(),
			},
			{
				id: "bob",
				name: "bob",
				email: "bob@x.io",
				lastActiveAt: new Date(),
			},
		]);
		const projectId = await createProject("owner", { name: "Paper" });
		await addUserMember("owner", projectId, {
			email: "ada@x.io",
			role: "editor",
		});
		await addUserMember("owner", projectId, {
			email: "bob@x.io",
			role: "editor",
		});
		const [thread] = await db
			.insert(schema.conversation)
			.values({ userId: "owner", projectId, visibility: "private" })
			.returning({ id: schema.conversation.id });
		await db.insert(schema.threadParticipant).values({
			conversationId: thread.id,
			actorKind: "user",
			actorId: "ada",
			addedByKind: "user",
			addedById: "owner",
		});
		const query = { subjectKind: "thread" as const, subjectId: thread.id };

		const link = await addLink("user", "ada", projectId, {
			...query,
			url: "https://example.com/private",
		});
		await expect(listLinks("user", "ada", projectId, query)).resolves.toEqual([
			link,
		]);
		// a non-participant cannot read, add to or remove from it, and its Activity stays hidden
		await expect(
			listLinks("user", "bob", projectId, query),
		).rejects.toMatchObject({
			field: "subjectId",
			code: "not_found",
		});
		await expect(
			addLink("user", "bob", projectId, {
				...query,
				url: "https://example.com/intruder",
			}),
		).rejects.toMatchObject({ field: "subjectId", code: "not_found" });
		await expect(
			removeLink("user", "bob", projectId, link.id),
		).rejects.toMatchObject({ field: "subjectId", code: "not_found" });
		expect(
			(await listActivity("user", "bob", projectId, { subjectKind: "link" }))
				.events,
		).toEqual([]);
		expect(
			(
				await listActivity("user", "ada", projectId, { subjectKind: "link" })
			).events.map((event) => event.kind),
		).toEqual(["link_added"]);
	});
});
