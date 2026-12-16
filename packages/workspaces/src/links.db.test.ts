import { beforeEach, describe, expect, it } from "vitest";

// Needs a migrated, throwaway Postgres: TEST_DATABASE_URL is wiped before every test
const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;
const { db } = await import("@orqestra/db");
const schema = await import("@orqestra/db/schema");
const { eq, sql } = await import("drizzle-orm");
const { createWorkspace, createIssue, getIssue, listActivity, addUserMember } =
	await import("./index.ts");
const { addLink, listLinks, removeLink } = await import("./links.ts");

describe.skipIf(!url)("Workspace Links (Postgres)", () => {
	beforeEach(async () => {
		await db.execute(sql`truncate workspace, limits, agent, "user" cascade`);
	});

	it("attaches a Link to one Issue and lists it for a Member", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Has a PR",
		});

		const created = await addLink("user", "owner", workspaceId, {
			subjectKind: "issue",
			subjectId: issue.id,
			url: "https://example.com/pr/1",
			title: "Fix it",
		});
		expect(created).toEqual(
			expect.objectContaining({
				workspaceId,
				subjectKind: "issue",
				subjectId: issue.id,
				url: "https://example.com/pr/1",
				title: "Fix it",
				createdByKind: "user",
				createdById: "owner",
			}),
		);
		expect(
			await listLinks("user", "owner", workspaceId, {
				subjectKind: "issue",
				subjectId: issue.id,
			}),
		).toEqual([created]);
		expect(
			(await getIssue("user", "owner", workspaceId, issue.id)).links,
		).toEqual([created]);
		expect(
			(
				await listActivity("user", "owner", workspaceId, {
					subjectKind: "link",
					subjectId: created.id,
				})
			).events.map((event) => event.kind),
		).toEqual(["link_added"]);
	});

	it("requires a valid http or https URL", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Link shape",
		});

		await expect(
			addLink("user", "owner", workspaceId, {
				subjectKind: "issue",
				subjectId: issue.id,
				url: "   ",
			}),
		).rejects.toMatchObject({ field: "url", code: "invalid_link" });
		await expect(
			addLink("user", "owner", workspaceId, {
				subjectKind: "issue",
				subjectId: issue.id,
				url: "not a url",
			}),
		).rejects.toMatchObject({ field: "url", code: "invalid_link" });
		await expect(
			addLink("user", "owner", workspaceId, {
				subjectKind: "issue",
				subjectId: issue.id,
				url: "javascript:alert(1)",
			}),
		).rejects.toMatchObject({ field: "url", code: "invalid_link" });
	});

	it("attaches to an Issue of the same Workspace, and only one subject each", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		const other = await createWorkspace("owner", { name: "Other" });
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Issue",
		});
		const secondIssue = await createIssue("user", "owner", workspaceId, {
			title: "Second",
		});
		const elsewhere = await createIssue("user", "owner", other, {
			title: "Elsewhere",
		});

		const onIssue = await addLink("user", "owner", workspaceId, {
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
			await listLinks("user", "owner", workspaceId, {
				subjectKind: "issue",
				subjectId: issue.id,
			}),
		).toEqual([onIssue]);

		await expect(
			addLink("user", "owner", workspaceId, {
				subjectKind: "issue",
				subjectId: secondIssue.id,
				url: "https://example.com/other",
			}),
		).resolves.toBeTruthy();
		await expect(
			addLink("user", "owner", workspaceId, {
				subjectKind: "issue",
				subjectId: elsewhere.id,
				url: "https://example.com/other",
			}),
		).rejects.toMatchObject({ field: "subjectId", code: "not_found" });
		await expect(
			listLinks("user", "owner", workspaceId, {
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
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addUserMember("owner", workspaceId, {
			email: "viewer@x.io",
			role: "viewer",
		});
		await addUserMember("owner", workspaceId, {
			email: "editor@x.io",
			role: "editor",
		});
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Shared",
		});
		const link = await addLink("user", "editor", workspaceId, {
			subjectKind: "issue",
			subjectId: issue.id,
			url: "https://example.com/shared",
		});

		await expect(
			listLinks("user", "viewer", workspaceId, {
				subjectKind: "issue",
				subjectId: issue.id,
			}),
		).resolves.toEqual([link]);
		await expect(
			addLink("user", "viewer", workspaceId, {
				subjectKind: "issue",
				subjectId: issue.id,
				url: "https://example.com/nope",
			}),
		).rejects.toMatchObject({ field: "workspace", code: "forbidden" });
		await expect(
			removeLink("user", "viewer", workspaceId, link.id),
		).rejects.toMatchObject({ field: "workspace", code: "forbidden" });
		await expect(
			listLinks("user", "eve", workspaceId, {
				subjectKind: "issue",
				subjectId: issue.id,
			}),
		).rejects.toMatchObject({ field: "workspace", code: "not_found" });
	});

	it("removes the one row, refusing another Workspace's Link", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		const other = await createWorkspace("owner", { name: "Other" });
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Link shape",
		});
		const link = await addLink("user", "owner", workspaceId, {
			subjectKind: "issue",
			subjectId: issue.id,
			url: "https://example.com/1",
		});
		const [otherLink] = await db
			.insert(schema.link)
			.values({
				workspaceId: other,
				subjectKind: "issue",
				subjectId: issue.id,
				url: "https://example.com/2",
				createdByKind: "user",
				createdById: "owner",
			})
			.returning({ id: schema.link.id });

		await expect(
			removeLink("user", "owner", workspaceId, otherLink.id),
		).rejects.toMatchObject({ field: "linkId", code: "not_found" });
		await removeLink("user", "owner", workspaceId, link.id);
		expect(
			await db.select().from(schema.link).where(eq(schema.link.id, link.id)),
		).toEqual([]);
		expect(
			(
				await listActivity("user", "owner", workspaceId, {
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
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		for (const email of ["ada@x.io", "bob@x.io"])
			await addUserMember("owner", workspaceId, { email, role: "editor" });
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Shared",
		});
		const query = { subjectKind: "issue" as const, subjectId: issue.id };

		const link = await addLink("user", "ada", workspaceId, {
			...query,
			url: "https://example.com/shared",
		});
		await expect(listLinks("user", "bob", workspaceId, query)).resolves.toEqual(
			[link],
		);
		expect(
			(
				await listActivity("user", "bob", workspaceId, {
					subjectKind: "link",
				})
			).events.map((event) => event.kind),
		).toEqual(["link_added"]);
		await expect(
			addLink("user", "bob", workspaceId, {
				...query,
				url: "https://example.com/also",
			}),
		).resolves.toBeTruthy();
	});
});
