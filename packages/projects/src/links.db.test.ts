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
			url: "https://example.com/pr/1",
			title: "Fix it",
		});
		expect(created).toEqual(
			expect.objectContaining({
				projectId,
				subjectKind: "issue",
				subjectId: issue.id,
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

	it("requires a valid http or https URL", async () => {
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
				url: "not a url",
			}),
		).rejects.toMatchObject({ field: "url", code: "invalid_link" });
		await expect(
			addLink("user", "owner", projectId, {
				subjectKind: "issue",
				subjectId: issue.id,
				url: "javascript:alert(1)",
			}),
		).rejects.toMatchObject({ field: "url", code: "invalid_link" });
	});

	it("attaches to an Issue of the same Project, and only one subject each", async () => {
		const projectId = await createProject("owner", { name: "Paper" });
		const other = await createProject("owner", { name: "Other" });
		const issue = await createIssue("user", "owner", projectId, {
			title: "Issue",
		});
		const secondIssue = await createIssue("user", "owner", projectId, {
			title: "Second",
		});
		const elsewhere = await createIssue("user", "owner", other, {
			title: "Elsewhere",
		});

		const onIssue = await addLink("user", "owner", projectId, {
			subjectKind: "issue",
			subjectId: issue.id,
			url: "https://example.com/issue",
		});
		expect(onIssue).toEqual(
			expect.objectContaining({
				subjectKind: "issue",
				subjectId: issue.id,
				url: "https://example.com/issue",
			}),
		);
		expect(
			await listLinks("user", "owner", projectId, {
				subjectKind: "issue",
				subjectId: issue.id,
			}),
		).toEqual([onIssue]);

		await expect(
			addLink("user", "owner", projectId, {
				subjectKind: "issue",
				subjectId: secondIssue.id,
				url: "https://example.com/other",
			}),
		).resolves.toBeTruthy();
		await expect(
			addLink("user", "owner", projectId, {
				subjectKind: "issue",
				subjectId: elsewhere.id,
				url: "https://example.com/other",
			}),
		).rejects.toMatchObject({ field: "subjectId", code: "not_found" });
		await expect(
			listLinks("user", "owner", projectId, {
				subjectKind: "issue",
				subjectId: elsewhere.id,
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

	it("shows an Issue's Links and their Activity to every Member", async () => {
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
		for (const email of ["ada@x.io", "bob@x.io"])
			await addUserMember("owner", projectId, { email, role: "editor" });
		const issue = await createIssue("user", "owner", projectId, {
			title: "Shared",
		});
		const query = { subjectKind: "issue" as const, subjectId: issue.id };

		const link = await addLink("user", "ada", projectId, {
			...query,
			url: "https://example.com/shared",
		});
		await expect(listLinks("user", "bob", projectId, query)).resolves.toEqual([
			link,
		]);
		expect(
			(
				await listActivity("user", "bob", projectId, {
					subjectKind: "link",
				})
			).events.map((event) => event.kind),
		).toEqual(["link_added"]);
		await expect(
			addLink("user", "bob", projectId, {
				...query,
				url: "https://example.com/also",
			}),
		).resolves.toBeTruthy();
	});
});
