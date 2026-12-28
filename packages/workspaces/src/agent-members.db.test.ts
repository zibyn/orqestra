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
	archiveWorkspace,
	createWorkspace,
	listAgentMembers,
	markDeleting,
} = await import("./index.ts");

/** A User who has signed in at least once. */
const addUser = (id: string, email: string, name: string) =>
	db.insert(schema.user).values({ id, name, email, lastActiveAt: new Date() });

/** An Agent Definition as the console stores it. */
const addAgent = (id: string, name: string, description: string) =>
	db.insert(schema.agent).values({
		id,
		definition: {
			name,
			description,
			instructions: "",
			pickable: true,
			default: false,
			toolPolicy: { builtin: "all", mcp: "all", skills: [], personal: false },
		},
	});

describe.skipIf(!url)("Agent Member roster (Postgres)", () => {
	beforeEach(async () => {
		await db.execute(sql`truncate workspace, limits, agent, "user" cascade`);
	});

	it("lists Agent Members only from Workspaces the caller belongs to, with Workspace, role and Sponsor fields", async () => {
		await addUser("owner", "owner@x.io", "Owner");
		await addUser("ada", "ada@x.io", "Ada");
		await addUser("eve", "eve@x.io", "Eve");
		await addAgent("helper", "Helper", "does helpful things");
		await addAgent("scout", "Scout", "looks around");
		const paper = await createWorkspace("owner", { name: "Paper" });
		await addUserMember("owner", paper, { email: "ada@x.io", role: "editor" });
		await addAgentMember("owner", paper, {
			agentId: "helper",
			role: "editor",
			sponsorUserId: "ada",
		});
		await addAgentMember("owner", paper, {
			agentId: "scout",
			role: "viewer",
		});
		const secret = await createWorkspace("owner", { name: "Secret" });
		await addAgentMember("owner", secret, {
			agentId: "helper",
			role: "editor",
		});
		const eves = await createWorkspace("eve", { name: "Eve's" });
		await addAgentMember("eve", eves, { agentId: "scout", role: "viewer" });

		expect(await listAgentMembers("ada")).toEqual([
			{
				workspaceId: paper,
				workspaceName: "Paper",
				workspaceState: "active",
				agentId: "helper",
				role: "editor",
				sponsorUserId: "ada",
				sponsorName: "Ada",
			},
			{
				workspaceId: paper,
				workspaceName: "Paper",
				workspaceState: "active",
				agentId: "scout",
				role: "viewer",
				sponsorUserId: "owner",
				sponsorName: "Owner",
			},
		]);
	});

	it("keeps archived Workspaces, hides deleting ones, and falls back to the Sponsor id when the User is gone", async () => {
		await addUser("owner", "owner@x.io", "Owner");
		await addUser("ada", "ada@x.io", "Ada");
		const archived = await createWorkspace("owner", { name: "Archived" });
		const deleting = await createWorkspace("owner", { name: "Deleting" });
		const ghost = await createWorkspace("owner", { name: "Ghost" });
		for (const workspaceId of [archived, deleting, ghost]) {
			await addUserMember("owner", workspaceId, {
				email: "ada@x.io",
				role: "editor",
			});
			await addAgentMember("owner", workspaceId, {
				agentId: "helper",
				role: "viewer",
			});
		}
		await archiveWorkspace("owner", archived);
		await archiveWorkspace("owner", deleting);
		await markDeleting("owner", deleting);
		// the Sponsor's User row is gone, so their id stands in for their name
		await db.delete(schema.user).where(sql`${schema.user.id} = 'owner'`);

		const rows = await listAgentMembers("ada");
		expect(rows.map((row) => [row.workspaceName, row.workspaceState])).toEqual(
			expect.arrayContaining([
				["Archived", "archived"],
				["Ghost", "active"],
			]),
		);
		expect(rows).toHaveLength(2);
		const ghostRow = rows.find((row) => row.workspaceName === "Ghost");
		expect(ghostRow).toMatchObject({
			sponsorUserId: "owner",
			sponsorName: "owner",
		});
	});

	it("orders rows by Workspace update time, then Workspace name, then Agent id", async () => {
		await addUser("owner", "owner@x.io", "Owner");
		await addUser("ada", "ada@x.io", "Ada");
		const newest = await createWorkspace("owner", { name: "Newest" });
		const tieB = await createWorkspace("owner", { name: "Tie B" });
		const tieA = await createWorkspace("owner", { name: "Tie A" });
		const oldest = await createWorkspace("owner", { name: "Oldest" });
		for (const workspaceId of [newest, tieB, tieA, oldest]) {
			await addUserMember("owner", workspaceId, {
				email: "ada@x.io",
				role: "editor",
			});
		}
		for (const [workspaceId, agentId] of [
			[newest, "beta"],
			[newest, "alpha"],
			[tieB, "gamma"],
			[tieA, "delta"],
			[oldest, "zeta"],
		] as const)
			await addAgentMember("owner", workspaceId, {
				agentId,
				role: "editor",
			});
		for (const [id, at] of [
			[newest, "2026-01-06T00:00:00.000Z"],
			[tieA, "2026-01-05T00:00:00.000Z"],
			[tieB, "2026-01-05T00:00:00.000Z"],
			[oldest, "2026-01-01T00:00:00.000Z"],
		] as const)
			await db.execute(
				sql`update workspace set updated_at = ${new Date(at)} where id = ${id}`,
			);

		const rows = await listAgentMembers("ada");
		expect(rows.map((row) => [row.workspaceName, row.agentId])).toEqual([
			["Newest", "alpha"],
			["Newest", "beta"],
			["Tie A", "delta"],
			["Tie B", "gamma"],
			["Oldest", "zeta"],
		]);
	});
});
