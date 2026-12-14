import { beforeEach, describe, expect, it } from "vitest";

// Needs a migrated, throwaway Postgres: TEST_DATABASE_URL is wiped before every test
const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;
const { db } = await import("@orqestra/db");
const schema = await import("@orqestra/db/schema");
const { eq, sql } = await import("drizzle-orm");
const {
	addIssueRelation,
	addUserMember,
	createIssue,
	createProject,
	deleteIssue,
	getIssue,
	removeIssueRelation,
	updateIssue,
} = await import("./index.ts");

const addUser = (id: string, email: string) =>
	db
		.insert(schema.user)
		.values({ id, name: id, email, lastActiveAt: new Date() });

describe.skipIf(!url)("Issue Relations (Postgres)", () => {
	beforeEach(async () => {
		await db.execute(sql`truncate project, limits, agent, "user" cascade`);
	});

	it("adds a blocks relation and shows both perspectives in getIssue", async () => {
		const projectId = await createProject("owner", { name: "Paper" });
		const a = await createIssue("user", "owner", projectId, { title: "A" });
		const b = await createIssue("user", "owner", projectId, { title: "B" });

		const added = await addIssueRelation("user", "owner", projectId, a.id, {
			relatedIssueId: b.id,
			kind: "blocks",
		});

		expect(added).toMatchObject({
			kind: "blocks",
			issue: { id: b.id, number: 2, title: "B" },
		});
		const detailA = await getIssue("user", "owner", projectId, a.id);
		const detailB = await getIssue("user", "owner", projectId, b.id);
		expect(detailA.relations).toEqual([
			expect.objectContaining({
				id: added.id,
				kind: "blocks",
				issue: expect.objectContaining({ id: b.id, number: 2, title: "B" }),
			}),
		]);
		expect(detailB.relations).toEqual([
			expect.objectContaining({
				id: added.id,
				kind: "blocked_by",
				issue: expect.objectContaining({ id: a.id, number: 1, title: "A" }),
			}),
		]);
	});

	it("stores blocked_by as the reverse blocks row and related once in canonical order", async () => {
		const projectId = await createProject("owner", { name: "Paper" });
		const a = await createIssue("user", "owner", projectId, { title: "A" });
		const b = await createIssue("user", "owner", projectId, { title: "B" });
		const c = await createIssue("user", "owner", projectId, { title: "C" });
		const d = await createIssue("user", "owner", projectId, { title: "D" });

		const blocking = await addIssueRelation("user", "owner", projectId, b.id, {
			relatedIssueId: a.id,
			kind: "blocked_by",
		});
		expect(blocking).toMatchObject({
			kind: "blocked_by",
			issue: { id: a.id, number: 1, title: "A" },
		});
		// stored as A blocks B, regardless of which side added it
		expect(
			(await getIssue("user", "owner", projectId, a.id)).relations,
		).toEqual([
			expect.objectContaining({
				id: blocking.id,
				kind: "blocks",
				issue: expect.objectContaining({ id: b.id, number: 2 }),
			}),
		]);
		expect(
			(await getIssue("user", "owner", projectId, b.id)).relations,
		).toEqual([
			expect.objectContaining({
				id: blocking.id,
				kind: "blocked_by",
				issue: expect.objectContaining({ id: a.id, number: 1 }),
			}),
		]);

		const pair = [c.id, d.id].sort();
		const related = await addIssueRelation("user", "owner", projectId, d.id, {
			relatedIssueId: c.id,
			kind: "related",
		});
		const stored = await db
			.select()
			.from(schema.issueRelation)
			.where(eq(schema.issueRelation.id, related.id));
		expect(stored).toEqual([
			expect.objectContaining({
				kind: "related",
				issueId: pair[0],
				relatedIssueId: pair[1],
			}),
		]);
		// both sides see the same relation id and the other Issue
		expect(
			(await getIssue("user", "owner", projectId, c.id)).relations,
		).toContainEqual({
			id: related.id,
			kind: "related",
			issue: expect.objectContaining({ id: d.id, number: 4 }),
		});
		expect(
			(await getIssue("user", "owner", projectId, d.id)).relations,
		).toContainEqual({
			id: related.id,
			kind: "related",
			issue: expect.objectContaining({ id: c.id, number: 3 }),
		});
	});

	it("rejects self, missing, cross-Project and duplicate relations in any direction or kind", async () => {
		const projectId = await createProject("owner", { name: "Paper" });
		const otherProjectId = await createProject("owner", { name: "Other" });
		const a = await createIssue("user", "owner", projectId, { title: "A" });
		const b = await createIssue("user", "owner", projectId, { title: "B" });
		const foreign = await createIssue("user", "owner", otherProjectId, {
			title: "Foreign",
		});

		await expect(
			addIssueRelation("user", "owner", projectId, a.id, {
				relatedIssueId: a.id,
				kind: "related",
			}),
		).rejects.toMatchObject({
			field: "relatedIssueId",
			code: "invalid_relation",
		});
		await expect(
			addIssueRelation("user", "owner", projectId, a.id, {
				relatedIssueId: foreign.id,
				kind: "blocks",
			}),
		).rejects.toMatchObject({
			field: "relatedIssueId",
			code: "invalid_relation",
		});
		await expect(
			addIssueRelation("user", "owner", projectId, a.id, {
				relatedIssueId: "00000000-0000-0000-0000-000000000000",
				kind: "blocks",
			}),
		).rejects.toMatchObject({
			field: "relatedIssueId",
			code: "not_found",
		});
		await expect(
			addIssueRelation("user", "owner", projectId, foreign.id, {
				relatedIssueId: a.id,
				kind: "blocks",
			}),
		).rejects.toMatchObject({ field: "issueId", code: "not_found" });

		await addIssueRelation("user", "owner", projectId, a.id, {
			relatedIssueId: b.id,
			kind: "blocks",
		});
		for (const [from, to, kind] of [
			[a.id, b.id, "blocks"],
			[b.id, a.id, "blocks"],
			[b.id, a.id, "blocked_by"],
			[a.id, b.id, "related"],
		] as const) {
			await expect(
				addIssueRelation("user", "owner", projectId, from, {
					relatedIssueId: to,
					kind,
				}),
			).rejects.toMatchObject({
				field: "relatedIssueId",
				code: "relation_duplicate",
			});
		}
	});

	it("removes a relation from either side and records events on the acting Issue", async () => {
		const projectId = await createProject("owner", { name: "Paper" });
		const a = await createIssue("user", "owner", projectId, { title: "A" });
		const b = await createIssue("user", "owner", projectId, { title: "B" });
		const c = await createIssue("user", "owner", projectId, { title: "C" });

		const added = await addIssueRelation("user", "owner", projectId, a.id, {
			relatedIssueId: b.id,
			kind: "blocks",
		});
		const relationEvents = async (issueId: string) =>
			(await getIssue("user", "owner", projectId, issueId)).activity.filter(
				(event) => event.kind.startsWith("issue_relation_"),
			);
		expect(await relationEvents(a.id)).toEqual([
			expect.objectContaining({
				kind: "issue_relation_added",
				subjectKind: "issue",
				subjectId: a.id,
				payload: {
					relationId: added.id,
					relatedIssueId: b.id,
					kind: "blocks",
					relatedNumber: 2,
					relatedTitle: "B",
				},
			}),
		]);
		expect(await relationEvents(b.id)).toEqual([]);

		// the opposite side may remove the same relation row
		await removeIssueRelation("user", "owner", projectId, b.id, added.id);
		expect(
			(await getIssue("user", "owner", projectId, a.id)).relations,
		).toEqual([]);
		expect(
			(await getIssue("user", "owner", projectId, b.id)).relations,
		).toEqual([]);
		expect(await relationEvents(b.id)).toEqual([
			expect.objectContaining({
				kind: "issue_relation_removed",
				subjectKind: "issue",
				subjectId: b.id,
				payload: {
					relationId: added.id,
					relatedIssueId: a.id,
					kind: "blocked_by",
					relatedNumber: 1,
					relatedTitle: "A",
				},
			}),
		]);
		expect((await relationEvents(a.id)).map((event) => event.kind)).toEqual([
			"issue_relation_added",
		]);

		const again = await addIssueRelation("user", "owner", projectId, a.id, {
			relatedIssueId: b.id,
			kind: "related",
		});
		// a relation that belongs to another Issue of the Project cannot be removed through C
		await expect(
			removeIssueRelation("user", "owner", projectId, c.id, again.id),
		).rejects.toMatchObject({ field: "relationId", code: "not_found" });
	});

	it("lets Viewers read, refuses Viewer writes and non-Members, and makes archived Projects read-only", async () => {
		await addUser("owner", "owner@x.io");
		await addUser("editor", "editor@x.io");
		await addUser("viewer", "viewer@x.io");
		const projectId = await createProject("owner", { name: "Paper" });
		await addUserMember("owner", projectId, {
			email: "editor@x.io",
			role: "editor",
		});
		const viewerId = (
			await db
				.select({ id: schema.user.id })
				.from(schema.user)
				.where(eq(schema.user.email, "viewer@x.io"))
		)[0].id;
		await addUserMember("owner", projectId, {
			email: "viewer@x.io",
			role: "viewer",
		});
		const a = await createIssue("user", "owner", projectId, { title: "A" });
		const b = await createIssue("user", "owner", projectId, { title: "B" });

		const added = await addIssueRelation("user", "editor", projectId, a.id, {
			relatedIssueId: b.id,
			kind: "related",
		});
		// a Viewer reads the relation from the other side too
		expect(
			(await getIssue("user", viewerId, projectId, b.id)).relations,
		).toContainEqual(
			expect.objectContaining({
				id: added.id,
				kind: "related",
				issue: expect.objectContaining({ id: a.id, number: 1 }),
			}),
		);
		await expect(
			addIssueRelation("user", viewerId, projectId, a.id, {
				relatedIssueId: b.id,
				kind: "blocks",
			}),
		).rejects.toMatchObject({ field: "project", code: "forbidden" });
		await expect(
			removeIssueRelation("user", viewerId, projectId, a.id, added.id),
		).rejects.toMatchObject({ field: "project", code: "forbidden" });
		await expect(
			addIssueRelation("user", "stranger", projectId, a.id, {
				relatedIssueId: b.id,
				kind: "blocks",
			}),
		).rejects.toMatchObject({ field: "project", code: "not_found" });
		await expect(
			getIssue("user", "stranger", projectId, a.id),
		).rejects.toMatchObject({ field: "project", code: "not_found" });

		// an Editor may remove what they added
		await removeIssueRelation("user", "editor", projectId, a.id, added.id);
		expect(
			(await getIssue("user", "owner", projectId, a.id)).relations,
		).toEqual([]);

		await db
			.update(schema.project)
			.set({ state: "archived" })
			.where(eq(schema.project.id, projectId));
		await expect(
			addIssueRelation("user", "owner", projectId, a.id, {
				relatedIssueId: b.id,
				kind: "blocks",
			}),
		).rejects.toMatchObject({ field: "project", code: "archived" });
	});

	it("leaves exactly one row when two kinds of relation are added concurrently", async () => {
		const projectId = await createProject("owner", { name: "Paper" });
		const a = await createIssue("user", "owner", projectId, { title: "A" });
		const b = await createIssue("user", "owner", projectId, { title: "B" });

		const outcomes = await Promise.all([
			addIssueRelation("user", "owner", projectId, a.id, {
				relatedIssueId: b.id,
				kind: "blocks",
			}).then(
				() => "ok" as const,
				(error: unknown) => error,
			),
			addIssueRelation("user", "owner", projectId, a.id, {
				relatedIssueId: b.id,
				kind: "related",
			}).then(
				() => "ok" as const,
				(error: unknown) => error,
			),
		]);
		expect(outcomes.filter((outcome) => outcome === "ok")).toHaveLength(1);
		const failure = outcomes.find((outcome) => outcome !== "ok");
		expect(failure).toMatchObject({
			field: "relatedIssueId",
			code: "relation_duplicate",
		});
		expect(
			await db
				.select()
				.from(schema.issueRelation)
				.where(eq(schema.issueRelation.projectId, projectId)),
		).toHaveLength(1);
	});

	it("handles uppercase UUIDs for self, duplicate, perspective and removal", async () => {
		const projectId = await createProject("owner", { name: "Paper" });
		const a = await createIssue("user", "owner", projectId, { title: "A" });
		const b = await createIssue("user", "owner", projectId, { title: "B" });

		await expect(
			addIssueRelation("user", "owner", projectId, a.id.toUpperCase(), {
				relatedIssueId: a.id,
				kind: "blocks",
			}),
		).rejects.toMatchObject({
			field: "relatedIssueId",
			code: "invalid_relation",
		});
		await expect(
			addIssueRelation("user", "owner", projectId, a.id, {
				relatedIssueId: a.id.toUpperCase(),
				kind: "related",
			}),
		).rejects.toMatchObject({
			field: "relatedIssueId",
			code: "invalid_relation",
		});

		const added = await addIssueRelation(
			"user",
			"owner",
			projectId,
			a.id.toUpperCase(),
			{ relatedIssueId: b.id.toUpperCase(), kind: "blocks" },
		);
		await expect(
			addIssueRelation("user", "owner", projectId, b.id.toUpperCase(), {
				relatedIssueId: a.id,
				kind: "blocks",
			}),
		).rejects.toMatchObject({
			field: "relatedIssueId",
			code: "relation_duplicate",
		});

		const detailB = await getIssue(
			"user",
			"owner",
			projectId,
			b.id.toUpperCase(),
		);
		expect(detailB.relations).toEqual([
			expect.objectContaining({
				id: added.id,
				kind: "blocked_by",
				issue: expect.objectContaining({ id: a.id }),
			}),
		]);

		await removeIssueRelation(
			"user",
			"owner",
			projectId,
			b.id.toUpperCase(),
			added.id.toUpperCase(),
		);
		expect(
			(await getIssue("user", "owner", projectId, a.id)).relations,
		).toEqual([]);
		expect(
			(await getIssue("user", "owner", projectId, b.id)).activity.filter(
				(event) => event.kind === "issue_relation_removed",
			),
		).toEqual([
			expect.objectContaining({
				subjectId: b.id,
				payload: {
					relationId: added.id,
					relatedIssueId: a.id,
					kind: "blocked_by",
					relatedNumber: 1,
					relatedTitle: "A",
				},
			}),
		]);
	});

	it("cascades relation rows when either Issue is deleted and stays display-only", async () => {
		const projectId = await createProject("owner", { name: "Paper" });
		const a = await createIssue("user", "owner", projectId, { title: "A" });
		const b = await createIssue("user", "owner", projectId, { title: "B" });
		const c = await createIssue("user", "owner", projectId, { title: "C" });
		const statusBefore = (await getIssue("user", "owner", projectId, a.id))
			.status.id;

		await addIssueRelation("user", "owner", projectId, a.id, {
			relatedIssueId: b.id,
			kind: "blocks",
		});
		await addIssueRelation("user", "owner", projectId, c.id, {
			relatedIssueId: a.id,
			kind: "blocks",
		});

		// relations never change a Status or stop an ordinary Issue update
		expect((await getIssue("user", "owner", projectId, a.id)).status.id).toBe(
			statusBefore,
		);
		const updated = await updateIssue("user", "owner", projectId, b.id, {
			title: "B updated",
		});
		expect(updated.title).toBe("B updated");
		expect(updated.statusId).toBe(
			(await getIssue("user", "owner", projectId, b.id)).status.id,
		);

		await deleteIssue("user", "owner", projectId, a.id);
		expect(
			await db
				.select()
				.from(schema.issueRelation)
				.where(eq(schema.issueRelation.projectId, projectId)),
		).toEqual([]);
		expect(
			(await getIssue("user", "owner", projectId, b.id)).relations,
		).toEqual([]);
		expect(
			(await getIssue("user", "owner", projectId, c.id)).relations,
		).toEqual([]);
		// the surviving Issues get no relation events for the cascade
		expect(
			(await getIssue("user", "owner", projectId, b.id)).activity.filter(
				(event) => event.kind.startsWith("issue_relation_"),
			),
		).toEqual([]);
	});
});
