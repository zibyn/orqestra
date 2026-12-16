import { beforeEach, describe, expect, it } from "vitest";

// Needs a migrated, throwaway Postgres: TEST_DATABASE_URL is wiped before every test
const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;
const { db } = await import("@orqestra/db");
const schema = await import("@orqestra/db/schema");
const { eq, sql } = await import("drizzle-orm");
const {
	addAgentMember,
	addUserMember,
	archiveWorkspace,
	archiveWorkspaceAsAdmin,
	createIssue,
	createStatus,
	createWorkspace,
	deletingWorkspaces,
	finishPurge,
	getWorkspace,
	getWorkspaceIssueStats,
	listActivity,
	listIssueTypes,
	listMembers,
	listWorkspaces,
	listWorkspacesForAdmin,
	listStatuses,
	markDeleting,
	workspaceRole,
	readableWorkspace,
	recordEvent,
	removeMember,
	transferOwner,
	transferOwnerAsAdmin,
	unarchiveWorkspace,
	updateMemberRole,
	updateWorkspace,
	writableWorkspace,
} = await import("./index.ts");

/** A User who has signed in at least once, as the email lookup reads them. */
const addUser = (id: string, email: string | null) =>
	db
		.insert(schema.user)
		.values({ id, name: id, email, lastActiveAt: new Date() });

/** An Agent Definition as the console stores it: the name and description a Member list shows live in its JSON. */
const addAgent = (id: string, name: string, description: string) =>
	db.insert(schema.agent).values({
		id,
		definition: {
			id,
			name,
			description,
			instructions: "",
			pickable: true,
			default: false,
			skills: [],
		},
	});

const limitTo = (
	maxWorkspacesPerUser: number,
	maxCollaboratorsPerWorkspace = 20,
) =>
	db.execute(
		sql`insert into limits (id, max_scheduled_tasks_per_user, min_firing_interval, timer_rings_per_user_message,
			unattended_max_steps, unattended_max_duration, max_subagent_depth, spending_limit, reset_time_zone,
			max_workspaces_per_user, max_collaborators_per_workspace)
			values (1, 10, 3600, 10, 50, 1800, 2, '{"mode":"unlimited"}', 'UTC', ${maxWorkspacesPerUser}, ${maxCollaboratorsPerWorkspace})`,
	);

describe.skipIf(!url)("Workspaces (Postgres)", () => {
	beforeEach(async () => {
		await db.execute(sql`truncate workspace, limits, agent, "user" cascade`);
	});

	it("creates a Workspace with its Owner, and lists it for them with the role", async () => {
		const id = await createWorkspace("u1", { name: "Paper" });
		expect(await workspaceRole("user", "u1", id)).toBe("owner");
		expect(await getWorkspace("u1", id)).toEqual(
			expect.objectContaining({
				id,
				name: "Paper",
				role: "owner",
				myRole: "owner",
				state: "active",
				memberCount: 1,
				userMemberCount: 1,
				agentMemberCount: 0,
			}),
		);
		expect(await listWorkspaces("u1")).toEqual([
			expect.objectContaining({ id, name: "Paper", role: "owner" }),
		]);
	});

	it("seeds Chinese default Statuses and Issue Types when locale is zh", async () => {
		const id = await createWorkspace("owner", { name: "文章", locale: "zh" });
		const statuses = await listStatuses("user", "owner", id);
		expect(statuses.map((status) => [status.name, status.type])).toEqual([
			["待办", "todo"],
			["进行中", "active"],
			["已完成", "done"],
		]);
		const types = await listIssueTypes("user", "owner", id);
		expect(types.map((type) => [type.name, type.isDefault])).toEqual([
			["任务", true],
			["缺陷", false],
			["功能", false],
		]);
	});

	it("keeps English default Statuses and Issue Types when locale is en or omitted", async () => {
		const en = await createWorkspace("owner", { name: "Paper", locale: "en" });
		expect(
			(await listStatuses("user", "owner", en)).map((status) => [
				status.name,
				status.type,
			]),
		).toEqual([
			["Todo", "todo"],
			["Doing", "active"],
			["Done", "done"],
		]);
		expect(
			(await listIssueTypes("user", "owner", en)).map((type) => [
				type.name,
				type.isDefault,
			]),
		).toEqual([
			["Task", true],
			["Bug", false],
			["Feature", false],
		]);

		const omitted = await createWorkspace("owner", { name: "Legacy" });
		expect(
			(await listStatuses("user", "owner", omitted)).map(
				(status) => status.name,
			),
		).toEqual(["Todo", "Doing", "Done"]);
		expect(
			(await listIssueTypes("user", "owner", omitted)).map((type) => type.name),
		).toEqual(["Task", "Bug", "Feature"]);
	});

	it("lists each Workspace with its member, Agent and Issue counts for a Member", async () => {
		await addUser("ada", "ada@x.io");
		await addAgent("helper", "Helper", "does helpful things");
		await addAgent("scout", "Scout", "looks around");
		const id = await createWorkspace("owner", { name: "Paper" });
		await updateWorkspace("owner", id, { description: "Launch plan" });
		await addUserMember("owner", id, { email: "ada@x.io", role: "editor" });
		await addAgentMember("owner", id, { agentId: "helper", role: "viewer" });
		await addAgentMember("owner", id, { agentId: "scout", role: "editor" });
		await db.insert(schema.issueStatus).values({
			workspaceId: id,
			name: "Dropped",
			type: "canceled",
			position: 3,
		});
		const [type] = await db
			.select({ id: schema.issueType.id })
			.from(schema.issueType)
			.where(eq(schema.issueType.workspaceId, id))
			.limit(1);
		const statuses = await db
			.select({ id: schema.issueStatus.id, type: schema.issueStatus.type })
			.from(schema.issueStatus)
			.where(eq(schema.issueStatus.workspaceId, id));
		const statusId = (statusType: string) =>
			statuses.find((status) => status.type === statusType)?.id as string;
		await db.insert(schema.issue).values(
			["todo", "active", "done", "canceled"].map((statusType, index) => ({
				workspaceId: id,
				number: index + 1,
				typeId: type.id,
				title: `Issue ${index + 1}`,
				statusId: statusId(statusType),
				createdByKind: "user" as const,
				createdById: "owner",
			})),
		);

		expect(
			(await listWorkspaces("owner")).find((row) => row.id === id),
		).toEqual(
			expect.objectContaining({
				id,
				name: "Paper",
				description: "Launch plan",
				state: "active",
				role: "owner",
				createdAt: expect.any(Date),
				updatedAt: expect.any(Date),
				memberCount: 4,
				agentMemberCount: 2,
				issueCount: 4,
				openIssueCount: 2,
			}),
		);
		expect((await listWorkspaces("ada")).find((row) => row.id === id)).toEqual(
			expect.objectContaining({
				role: "editor",
				memberCount: 4,
				agentMemberCount: 2,
				issueCount: 4,
				openIssueCount: 2,
			}),
		);
	});

	it("lists Workspaces without update or view fields", async () => {
		const id = await createWorkspace("owner", { name: "Paper" });
		const row = (await listWorkspaces("owner")).find((item) => item.id === id);
		expect(row).toEqual(
			expect.objectContaining({
				id,
				name: "Paper",
				memberCount: 1,
				agentMemberCount: 0,
				issueCount: 0,
				openIssueCount: 0,
			}),
		);
		expect(row).not.toHaveProperty("latestUpdateHealth");
		expect(row).not.toHaveProperty("latestUpdateAt");
	});

	it("does not export Workspace Update or saved View operations", async () => {
		const workspaces = (await import("./index.ts")) as Record<string, unknown>;
		for (const name of [
			"createWorkspaceUpdate",
			"updateWorkspaceUpdate",
			"deleteWorkspaceUpdate",
			"listWorkspaceUpdates",
			"createWorkspaceView",
			"updateWorkspaceView",
			"deleteWorkspaceView",
			"listWorkspaceViews",
		])
			expect(workspaces[name], name).toBeUndefined();
	});

	it("counts Issues accurately by Status type for the Overview", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		const canceled = await createStatus("user", "owner", workspaceId, {
			name: "Canceled",
			type: "canceled",
		});
		const statuses = await listStatuses("user", "owner", workspaceId);
		const statusOf = (type: string) =>
			statuses.find((status) => status.type === type)?.id;
		await createIssue("user", "owner", workspaceId, { title: "Todo one" });
		await createIssue("user", "owner", workspaceId, { title: "Todo two" });
		await createIssue("user", "owner", workspaceId, {
			title: "Active",
			statusId: statusOf("active"),
		});
		await createIssue("user", "owner", workspaceId, {
			title: "Done",
			statusId: statusOf("done"),
		});
		await createIssue("user", "owner", workspaceId, {
			title: "Canceled",
			statusId: canceled.id,
		});

		expect(await getWorkspaceIssueStats("owner", workspaceId)).toEqual({
			total: 5,
			todo: 2,
			active: 1,
			done: 1,
			canceled: 1,
		});
		await expect(
			getWorkspaceIssueStats("eve", workspaceId),
		).rejects.toMatchObject({
			field: "workspace",
			code: "not_found",
		});
	});

	it("keeps the list newest first, keeps archived Workspaces and hides deleting ones", async () => {
		const oldest = await createWorkspace("owner", { name: "Oldest" });
		const middle = await createWorkspace("owner", { name: "Middle" });
		const newest = await createWorkspace("owner", { name: "Newest" });
		const archived = await createWorkspace("owner", { name: "Archived" });
		const deleting = await createWorkspace("owner", { name: "Deleting" });
		await archiveWorkspace("owner", archived);
		await archiveWorkspace("owner", deleting);
		await markDeleting("owner", deleting);
		const timestamps: [string, string][] = [
			[oldest, "2026-01-01T00:00:00.000Z"],
			[middle, "2026-01-04T00:00:00.000Z"],
			[newest, "2026-01-06T00:00:00.000Z"],
			[archived, "2026-01-05T00:00:00.000Z"],
			[deleting, "2026-01-07T00:00:00.000Z"],
		];
		for (const [id, at] of timestamps)
			await db.execute(
				sql`update workspace set updated_at = ${new Date(at)} where id = ${id}`,
			);

		const rows = await listWorkspaces("owner");
		expect(rows.map((row) => row.id)).toEqual([
			newest,
			archived,
			middle,
			oldest,
		]);
		expect(rows.find((row) => row.id === archived)?.state).toBe("archived");
		expect(rows.find((row) => row.id === oldest)?.role).toBe("owner");
	});

	it("never lists or returns another User's Workspace", async () => {
		const id = await createWorkspace("u1", { name: "Paper" });
		expect(await listWorkspaces("u2")).toEqual([]);
		expect(await getWorkspace("u2", id)).toBeUndefined();
		expect(await workspaceRole("user", "u2", id)).toBeUndefined();
	});

	it("refuses a Workspace past the User's maxWorkspacesPerUser, counted over the ones they own", async () => {
		await limitTo(2);
		await addUser("u1", "u1@x.io");
		await addUser("u2", "u2@x.io");
		// u1 owns one Workspace and is only an Editor in another User's
		await createWorkspace("u1", { name: "One" });
		const theirs = await createWorkspace("u2", { name: "Theirs" });
		await addUserMember("u2", theirs, { email: "u1@x.io", role: "editor" });
		// a second owned Workspace is within the limit: the Editor place does not count
		const second = await createWorkspace("u1", { name: "Two" });
		expect(await getWorkspace("u1", second)).toEqual(
			expect.objectContaining({ id: second, role: "owner" }),
		);
		// a third owned Workspace exceeds it
		await expect(
			createWorkspace("u1", { name: "Three" }),
		).rejects.toMatchObject({
			name: "WorkspaceError",
			code: "limit",
		});
		expect(await listWorkspaces("u1")).toHaveLength(3);
		expect(await listWorkspaces("u2")).toHaveLength(1);
	});

	it("adds an existing User by exact email, ignoring case, as an Editor", async () => {
		await addUser("ada", "ada@x.io");
		const id = await createWorkspace("owner", { name: "Paper" });
		await addUserMember("owner", id, { email: "ADA@X.IO", role: "editor" });
		expect(await workspaceRole("user", "ada", id)).toBe("editor");
		expect(await listWorkspaces("ada")).toEqual([
			expect.objectContaining({ id, name: "Paper", role: "editor" }),
		]);
	});

	it("refuses an email no User has", async () => {
		await addUser("ada", "ada@x.io");
		const id = await createWorkspace("owner", { name: "Paper" });
		await expect(
			addUserMember("owner", id, { email: "nobody@x.io", role: "viewer" }),
		).rejects.toMatchObject({
			name: "WorkspaceError",
			field: "email",
			code: "email_not_found",
		});
	});

	it("updates an existing User Member's role instead of duplicating them", async () => {
		await addUser("ada", "ada@x.io");
		const id = await createWorkspace("owner", { name: "Paper" });
		await addUserMember("owner", id, { email: "ada@x.io", role: "viewer" });
		await addUserMember("owner", id, { email: "ada@x.io", role: "editor" });
		expect(await workspaceRole("user", "ada", id)).toBe("editor");
		expect(await listMembers(id)).toHaveLength(2);
	});

	it("lists both kinds of Member with their roles, Sponsor and display fields, never credentials", async () => {
		await addUser("owner", "owner@x.io");
		await addUser("ada", "ada@x.io");
		await addAgent("helper", "Helper", "does helpful things");
		const id = await createWorkspace("owner", { name: "Paper" });
		await addUserMember("owner", id, { email: "ada@x.io", role: "editor" });
		await addAgentMember("owner", id, { agentId: "helper", role: "viewer" });

		const members = await listMembers(id);
		expect(members).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					actorKind: "user",
					actorId: "owner",
					role: "owner",
					sponsorUserId: null,
					name: "owner",
					email: "owner@x.io",
					description: null,
					createdAt: expect.any(Date),
				}),
				expect.objectContaining({
					actorKind: "user",
					actorId: "ada",
					role: "editor",
					name: "ada",
					email: "ada@x.io",
				}),
				expect.objectContaining({
					actorKind: "agent",
					actorId: "helper",
					role: "viewer",
					sponsorUserId: "owner",
					name: "Helper",
					description: "does helpful things",
					email: null,
				}),
			]),
		);
		expect(Object.keys(members[0]).sort()).toEqual([
			"actorId",
			"actorKind",
			"createdAt",
			"description",
			"email",
			"name",
			"role",
			"sponsorUserId",
		]);
	});

	it("lets only the Owner change membership; a non-Member sees nothing", async () => {
		await addUser("ada", "ada@x.io");
		await addUser("eve", "eve@x.io");
		const id = await createWorkspace("owner", { name: "Paper" });
		await addUserMember("owner", id, { email: "ada@x.io", role: "editor" });
		for (const attempt of [
			() => addUserMember("ada", id, { email: "eve@x.io", role: "viewer" }),
			() =>
				updateMemberRole("ada", id, {
					actorKind: "user",
					actorId: "ada",
					role: "viewer",
				}),
			() => removeMember("ada", id, { actorKind: "user", actorId: "owner" }),
			() => transferOwner("ada", id, "ada"),
		])
			await expect(attempt()).rejects.toMatchObject({ code: "forbidden" });
		await expect(
			addUserMember("eve", id, { email: "ada@x.io", role: "viewer" }),
		).rejects.toMatchObject({ code: "not_found" });
	});

	it("keeps the Owner in place: not addable, demotable or removable", async () => {
		await addUser("owner", "owner@x.io");
		const id = await createWorkspace("owner", { name: "Paper" });
		await expect(
			addUserMember("owner", id, { email: "owner@x.io", role: "editor" }),
		).rejects.toMatchObject({ code: "forbidden" });
		await expect(
			updateMemberRole("owner", id, {
				actorKind: "user",
				actorId: "owner",
				role: "viewer",
			}),
		).rejects.toMatchObject({ code: "forbidden" });
		await expect(
			removeMember("owner", id, { actorKind: "user", actorId: "owner" }),
		).rejects.toMatchObject({ code: "forbidden" });
	});

	it("refuses a new Member past maxCollaboratorsPerWorkspace, counting Users and Agents", async () => {
		await limitTo(20, 2);
		await addUser("ada", "ada@x.io");
		await addUser("eve", "eve@x.io");
		const id = await createWorkspace("owner", { name: "Paper" });
		// the Workspace's Owner fills one of the two places, the Agent the other
		await addAgentMember("owner", id, { agentId: "helper", role: "viewer" });
		// an existing Member may still change role at the limit
		await addAgentMember("owner", id, { agentId: "helper", role: "editor" });
		await expect(
			addUserMember("owner", id, { email: "ada@x.io", role: "viewer" }),
		).rejects.toMatchObject({ field: "email", code: "limit" });
		// the Limit's field is named for Members, not Collaborators
		await expect(
			addAgentMember("owner", id, { agentId: "other", role: "viewer" }),
		).rejects.toMatchObject({ field: "agentId", code: "limit" });
		try {
			await addUserMember("owner", id, { email: "eve@x.io", role: "viewer" });
		} catch (error) {
			expect((error as Error).message).toContain("Member");
		}
		expect(await workspaceRole("user", "eve", id)).toBeUndefined();
	});

	it("adds an Agent Member sponsored by the Owner by default, and by an Owner or Editor when asked", async () => {
		await addUser("ada", "ada@x.io");
		const id = await createWorkspace("owner", { name: "Paper" });
		await addUserMember("owner", id, { email: "ada@x.io", role: "editor" });

		await addAgentMember("owner", id, { agentId: "helper", role: "viewer" });
		expect(
			(await listMembers(id)).find((m) => m.actorId === "helper"),
		).toMatchObject({
			actorKind: "agent",
			role: "viewer",
			sponsorUserId: "owner",
		});

		// an Editor may sponsor, and re-adding updates both role and Sponsor
		await addAgentMember("owner", id, {
			agentId: "helper",
			role: "editor",
			sponsorUserId: "ada",
		});
		expect(
			(await listMembers(id)).find((m) => m.actorId === "helper"),
		).toMatchObject({ role: "editor", sponsorUserId: "ada" });
		expect(await workspaceRole("agent", "helper", id)).toBe("editor");
	});

	it("refuses an Agent Sponsor who is not an Owner or Editor Member", async () => {
		await addUser("ada", "ada@x.io");
		await addUser("eve", "eve@x.io");
		const id = await createWorkspace("owner", { name: "Paper" });
		await addUserMember("owner", id, { email: "ada@x.io", role: "viewer" });
		for (const sponsorUserId of ["eve", "ada"])
			await expect(
				addAgentMember("owner", id, {
					agentId: "helper",
					role: "viewer",
					sponsorUserId,
				}),
			).rejects.toMatchObject({
				field: "sponsorUserId",
				code: "sponsor_invalid",
			});
		expect(await workspaceRole("agent", "helper", id)).toBeUndefined();
	});

	it("updates a Member's role, and never lets an Agent become the Owner", async () => {
		await addUser("ada", "ada@x.io");
		const id = await createWorkspace("owner", { name: "Paper" });
		await addUserMember("owner", id, { email: "ada@x.io", role: "viewer" });
		await addAgentMember("owner", id, { agentId: "helper", role: "viewer" });

		await updateMemberRole("owner", id, {
			actorKind: "user",
			actorId: "ada",
			role: "editor",
		});
		await updateMemberRole("owner", id, {
			actorKind: "agent",
			actorId: "helper",
			role: "editor",
		});
		expect(await workspaceRole("user", "ada", id)).toBe("editor");
		expect(await workspaceRole("agent", "helper", id)).toBe("editor");
		await expect(
			updateMemberRole("owner", id, {
				actorKind: "user",
				actorId: "nobody",
				role: "viewer",
			}),
		).rejects.toMatchObject({ code: "not_found" });

		// a role update can never make another Owner
		await expect(
			updateMemberRole("owner", id, {
				actorKind: "agent",
				actorId: "helper",
				role: "owner" as never,
			}),
		).rejects.toMatchObject({ field: "role", code: "forbidden" });
		// an Agent id can never receive ownership
		await expect(transferOwner("owner", id, "helper")).rejects.toMatchObject({
			field: "userId",
			code: "owner_must_be_user",
		});
	});

	it("refuses removing a Sponsor who still sponsors Agents, then removes them", async () => {
		await addUser("ada", "ada@x.io");
		const id = await createWorkspace("owner", { name: "Paper" });
		await addUserMember("owner", id, { email: "ada@x.io", role: "editor" });
		await addAgentMember("owner", id, {
			agentId: "helper",
			role: "viewer",
			sponsorUserId: "ada",
		});

		await expect(
			removeMember("owner", id, { actorKind: "user", actorId: "ada" }),
		).rejects.toMatchObject({ field: "actorId", code: "sponsor_has_agents" });
		expect(await workspaceRole("user", "ada", id)).toBe("editor");

		await removeMember("owner", id, { actorKind: "agent", actorId: "helper" });
		expect(await workspaceRole("agent", "helper", id)).toBeUndefined();
		await removeMember("owner", id, { actorKind: "user", actorId: "ada" });
		expect(await workspaceRole("user", "ada", id)).toBeUndefined();
		await expect(
			removeMember("owner", id, { actorKind: "user", actorId: "ada" }),
		).rejects.toMatchObject({ code: "not_found" });
	});

	it("transfers ownership in one step, leaving one Owner and an Editor behind", async () => {
		await addUser("ada", "ada@x.io");
		await addUser("eve", "eve@x.io");
		const id = await createWorkspace("owner", { name: "Paper" });
		await addUserMember("owner", id, { email: "ada@x.io", role: "viewer" });
		await expect(transferOwner("owner", id, "eve")).rejects.toMatchObject({
			code: "not_found",
		});
		await transferOwner("owner", id, "ada");
		expect(await workspaceRole("user", "owner", id)).toBe("editor");
		expect(await workspaceRole("user", "ada", id)).toBe("owner");
		expect(
			(await listMembers(id)).filter((m) => m.role === "owner"),
		).toHaveLength(1);
		// both changes are in the Activity log
		const { events } = await listActivity("user", "ada", id, {
			subjectKind: "member",
		});
		expect(
			events.filter((event) => event.kind === "member_role_changed"),
		).toHaveLength(2);
	});

	it("removes a Member's access immediately", async () => {
		await addUser("ada", "ada@x.io");
		const id = await createWorkspace("owner", { name: "Paper" });
		await addUserMember("owner", id, { email: "ada@x.io", role: "editor" });
		await removeMember("owner", id, { actorKind: "user", actorId: "ada" });
		expect(await workspaceRole("user", "ada", id)).toBeUndefined();
		expect(await listWorkspaces("ada")).toEqual([]);
		expect(await listMembers(id)).toEqual([
			expect.objectContaining({ actorId: "owner", role: "owner" }),
		]);
	});

	it("applies read and write predicates the same way to User and Agent Members", async () => {
		await addUser("ada", "ada@x.io");
		await addUser("eve", "eve@x.io");
		const id = await createWorkspace("owner", { name: "Paper" });
		await addUserMember("owner", id, { email: "ada@x.io", role: "viewer" });
		await addAgentMember("owner", id, { agentId: "helper", role: "editor" });
		const access = async (actorKind: "user" | "agent", actorId: string) => {
			const [row] = await db
				.select({
					readable: readableWorkspace(actorKind, actorId, schema.workspace.id),
					writable: writableWorkspace(actorKind, actorId, schema.workspace.id),
				})
				.from(schema.workspace)
				.where(eq(schema.workspace.id, id));
			return row;
		};

		expect(await access("user", "owner")).toEqual({
			readable: true,
			writable: true,
		});
		expect(await access("user", "ada")).toEqual({
			readable: true,
			writable: false,
		});
		expect(await access("agent", "helper")).toEqual({
			readable: true,
			writable: true,
		});
		expect(await access("user", "eve")).toEqual({
			readable: false,
			writable: false,
		});
		expect(await access("agent", "eve")).toEqual({
			readable: false,
			writable: false,
		});

		await archiveWorkspace("owner", id);
		expect(await access("user", "owner")).toEqual({
			readable: true,
			writable: false,
		});

		await unarchiveWorkspace("owner", id);
		await archiveWorkspace("owner", id);
		await markDeleting("owner", id);
		expect(await access("user", "owner")).toEqual({
			readable: false,
			writable: false,
		});
	});

	it("lets an Editor replace the Brief whole, last write winning", async () => {
		await addUser("ada", "ada@x.io");
		const id = await createWorkspace("owner", { name: "Paper" });
		await addUserMember("owner", id, { email: "ada@x.io", role: "editor" });

		expect(
			await updateWorkspace("ada", id, { brief: "Goal: reproduce." }),
		).toEqual(expect.objectContaining({ id, brief: "Goal: reproduce." }));
		expect((await getWorkspace("ada", id))?.brief).toBe("Goal: reproduce.");

		await updateWorkspace("ada", id, { brief: "Now: write it up." });
		expect((await getWorkspace("ada", id))?.brief).toBe("Now: write it up.");
	});

	it("refuses a Viewer's write and reads a non-Member's as missing", async () => {
		await addUser("ada", "ada@x.io");
		await addUser("eve", "eve@x.io");
		const id = await createWorkspace("owner", { name: "Paper" });
		await addUserMember("owner", id, { email: "ada@x.io", role: "viewer" });

		await expect(
			updateWorkspace("ada", id, { brief: "Mine now." }),
		).rejects.toMatchObject({ field: "workspace", code: "forbidden" });
		await expect(
			updateWorkspace("eve", id, { brief: "Mine now." }),
		).rejects.toMatchObject({ field: "workspace", code: "not_found" });
		expect((await getWorkspace("owner", id))?.brief).toBe("");
	});

	it("refuses a write to an archived Workspace", async () => {
		const id = await createWorkspace("owner", { name: "Paper" });
		await db
			.update(schema.workspace)
			.set({ state: "archived" })
			.where(sql`${schema.workspace.id} = ${id}`);

		await expect(
			updateWorkspace("owner", id, { brief: "Too late." }),
		).rejects.toMatchObject({ field: "workspace", code: "archived" });
		expect((await getWorkspace("owner", id))?.brief).toBe("");
	});

	it("refuses Member changes on an archived or deleting Workspace", async () => {
		await addUser("ada", "ada@x.io");
		await addUser("eve", "eve@x.io");
		const id = await createWorkspace("owner", { name: "Paper" });
		await addUserMember("owner", id, { email: "ada@x.io", role: "editor" });

		await archiveWorkspace("owner", id);
		for (const change of [
			() => addUserMember("owner", id, { email: "eve@x.io", role: "viewer" }),
			() => addAgentMember("owner", id, { agentId: "helper", role: "editor" }),
			() =>
				updateMemberRole("owner", id, {
					actorKind: "user",
					actorId: "ada",
					role: "viewer",
				}),
			() => removeMember("owner", id, { actorKind: "user", actorId: "ada" }),
			() => transferOwner("owner", id, "ada"),
		])
			await expect(change()).rejects.toMatchObject({
				field: "workspace",
				code: "archived",
			});
		// the refused changes wrote nothing
		expect(await workspaceRole("user", "ada", id)).toBe("editor");

		// unarchive and the purge still work, and a Workspace being deleted refuses Member writes too
		await unarchiveWorkspace("owner", id);
		expect((await getWorkspace("owner", id))?.state).toBe("active");
		await archiveWorkspace("owner", id);
		await markDeleting("owner", id);
		await expect(
			addUserMember("owner", id, { email: "eve@x.io", role: "viewer" }),
		).rejects.toMatchObject({ field: "workspace", code: "deleting" });
	});

	it("validates the Brief, name and description, leaving absent fields alone", async () => {
		const id = await createWorkspace("owner", { name: "Paper" });
		await updateWorkspace("owner", id, { brief: "Started." });

		await expect(
			updateWorkspace("owner", id, { brief: "x".repeat(20_001) }),
		).rejects.toMatchObject({ field: "brief", code: "too_long" });
		await expect(
			updateWorkspace("owner", id, { name: "  " }),
		).rejects.toMatchObject({ field: "name", code: "required" });
		await expect(
			updateWorkspace("owner", id, { name: "x".repeat(101) }),
		).rejects.toMatchObject({ field: "name", code: "too_long" });
		await expect(
			updateWorkspace("owner", id, { description: "x".repeat(501) }),
		).rejects.toMatchObject({ field: "description", code: "too_long" });

		const saved = await updateWorkspace("owner", id, {
			brief: "x".repeat(20_000),
			name: "  Renamed  ",
			description: "x".repeat(500),
		});
		expect(saved).toEqual(
			expect.objectContaining({
				name: "Renamed",
				description: "x".repeat(500),
				brief: "x".repeat(20_000),
			}),
		);

		await updateWorkspace("owner", id, { name: "Renamed again" });
		expect(await getWorkspace("owner", id)).toEqual(
			expect.objectContaining({
				name: "Renamed again",
				brief: "x".repeat(20_000),
			}),
		);
	});

	it("returns the current Workspace when the update changes nothing", async () => {
		const id = await createWorkspace("owner", { name: "Paper" });
		await updateWorkspace("owner", id, { brief: "Kept." });
		expect(await updateWorkspace("owner", id, {})).toEqual(
			expect.objectContaining({
				id,
				name: "Paper",
				brief: "Kept.",
				state: "active",
			}),
		);
	});

	it("archives a Workspace for its Owner, and unarchives it back to active", async () => {
		await addUser("ada", "ada@x.io");
		const id = await createWorkspace("owner", { name: "Paper" });
		await addUserMember("owner", id, { email: "ada@x.io", role: "editor" });

		await archiveWorkspace("owner", id);
		expect(await getWorkspace("owner", id)).toEqual(
			expect.objectContaining({ state: "archived" }),
		);
		// archived Workspaces stay in the list, for the sidebar's Archived section
		expect(await listWorkspaces("owner")).toEqual([
			expect.objectContaining({ id, state: "archived" }),
		]);

		await expect(archiveWorkspace("ada", id)).rejects.toMatchObject({
			code: "forbidden",
		});
		await expect(archiveWorkspace("eve", id)).rejects.toMatchObject({
			code: "not_found",
		});

		await unarchiveWorkspace("owner", id);
		expect(await getWorkspace("owner", id)).toEqual(
			expect.objectContaining({ state: "active" }),
		);
	});

	it("marks an archived Workspace deleting, hides it from the list, and refuses an active one", async () => {
		await addUser("ada", "ada@x.io");
		const id = await createWorkspace("owner", { name: "Paper" });
		await addUserMember("owner", id, { email: "ada@x.io", role: "editor" });

		// only an archived Workspace may be deleted
		await expect(markDeleting("owner", id)).rejects.toMatchObject({
			field: "workspace",
			code: "not_archived",
		});
		await expect(markDeleting("ada", id)).rejects.toMatchObject({
			code: "forbidden",
		});
		await expect(markDeleting("eve", id)).rejects.toMatchObject({
			code: "not_found",
		});

		await archiveWorkspace("owner", id);
		await markDeleting("owner", id);
		// asking again is not an error, so a DELETE may re-enqueue a purge that failed
		await markDeleting("owner", id);
		// unreadable the moment deletion is asked for
		expect(await getWorkspace("owner", id)).toBeUndefined();
		expect(await listWorkspaces("owner")).toEqual([]);
		expect(await deletingWorkspaces()).toEqual([id]);
		// a Workspace being deleted does not come back
		await expect(unarchiveWorkspace("owner", id)).rejects.toMatchObject({
			code: "deleting",
		});
	});

	it("finds the Workspaces a crash left deleting and purges their rows idempotently", async () => {
		await addUser("ada", "ada@x.io");
		const gone = await createWorkspace("owner", { name: "Gone" });
		await addUserMember("owner", gone, { email: "ada@x.io", role: "editor" });
		const kept = await createWorkspace("owner", { name: "Kept" });
		await archiveWorkspace("owner", gone);
		await markDeleting("owner", gone);

		// the worker's startup requeue reads this
		expect(await deletingWorkspaces()).toEqual([gone]);

		await finishPurge(gone);
		expect(await getWorkspace("owner", gone)).toBeUndefined();
		expect(await listMembers(gone)).toEqual([]);
		expect(await deletingWorkspaces()).toEqual([]);
		expect(await listWorkspaces("owner")).toEqual([
			expect.objectContaining({ id: kept, state: "active" }),
		]);

		// a retry that finds the Workspace gone is not an error
		await finishPurge(gone);
	});

	it("lists every Workspace's metadata and counts to an Admin, with its Owner, and no content", async () => {
		await addUser("ada", "ada@x.io");
		await addUser("bob", "bob@x.io");
		const id = await createWorkspace("ada", { name: "Paper" });
		await updateWorkspace("ada", id, {
			description: "a private description",
			brief: "a private Brief",
		});
		await addUserMember("ada", id, { email: "bob@x.io", role: "viewer" });
		await addAgentMember("ada", id, { agentId: "helper", role: "viewer" });
		await db
			.insert(schema.conversation)
			.values({ userId: "ada", workspaceId: id });
		const [type] = await db
			.select({ id: schema.issueType.id })
			.from(schema.issueType)
			.where(eq(schema.issueType.workspaceId, id))
			.limit(1);
		const statuses = await db
			.select({ id: schema.issueStatus.id, type: schema.issueStatus.type })
			.from(schema.issueStatus)
			.where(eq(schema.issueStatus.workspaceId, id));
		const statusId = (type: string) =>
			statuses.find((status) => status.type === type)?.id as string;
		await db.insert(schema.issue).values([
			{
				workspaceId: id,
				number: 1,
				typeId: type.id,
				title: "Open one",
				statusId: statusId("todo"),
				createdByKind: "user",
				createdById: "ada",
			},
			{
				workspaceId: id,
				number: 2,
				typeId: type.id,
				title: "Done one",
				statusId: statusId("done"),
				createdByKind: "user",
				createdById: "ada",
			},
		]);
		const other = await createWorkspace("cara", { name: "Other" });

		const rows = await listWorkspacesForAdmin();
		const paper = rows.find((row) => row.id === id);
		expect(paper).toEqual({
			id,
			name: "Paper",
			owner: { id: "ada", name: "ada", email: "ada@x.io" },
			// Users and Agents alike count as Members
			memberCount: 3,
			agentCount: 1,
			conversationCount: 1,
			issueCount: 2,
			openIssueCount: 1,
			state: "active",
			createdAt: expect.any(Date),
			updatedAt: expect.any(Date),
		});
		// metadata and counts only: no Brief, description or other content columns
		expect(Object.keys(paper ?? {}).sort()).toEqual([
			"agentCount",
			"conversationCount",
			"createdAt",
			"id",
			"issueCount",
			"memberCount",
			"name",
			"openIssueCount",
			"owner",
			"state",
			"updatedAt",
		]);
		// every Workspace, not only one the Admin takes part in
		expect(rows.map((row) => row.id)).toEqual(
			expect.arrayContaining([id, other]),
		);
	});

	it("shows archived and deleting Workspaces to an Admin, so their state can be seen", async () => {
		const archived = await createWorkspace("ada", { name: "Archived" });
		await archiveWorkspace("ada", archived);
		const deleting = await createWorkspace("ada", { name: "Deleting" });
		await archiveWorkspace("ada", deleting);
		await markDeleting("ada", deleting);

		const states = Object.fromEntries(
			(await listWorkspacesForAdmin()).map((row) => [row.id, row.state]),
		);
		expect(states).toMatchObject({
			[archived]: "archived",
			[deleting]: "deleting",
		});
	});

	it("lets an Admin transfer ownership to any existing User, adding them when absent, with one Owner left", async () => {
		await addUser("ada", "ada@x.io");
		await addUser("bob", "bob@x.io");
		await addUser("cara", "cara@x.io");
		const id = await createWorkspace("ada", { name: "Paper" });

		// the recovery path: the target need not be a Member yet
		await transferOwnerAsAdmin(id, "bob");
		expect(await workspaceRole("user", "ada", id)).toBe("editor");
		expect(await workspaceRole("user", "bob", id)).toBe("owner");
		expect((await listMembers(id)).filter((m) => m.role === "owner")).toEqual([
			expect.objectContaining({ actorId: "bob" }),
		]);

		// an existing Member receives it too, still leaving exactly one Owner
		await addUserMember("bob", id, { email: "cara@x.io", role: "viewer" });
		await transferOwnerAsAdmin(id, "cara");
		expect(await workspaceRole("user", "bob", id)).toBe("editor");
		expect(await workspaceRole("user", "cara", id)).toBe("owner");
		expect(
			(await listMembers(id)).filter((m) => m.role === "owner"),
		).toHaveLength(1);

		// an unknown Workspace or User is missing, not a changed role
		await expect(
			transferOwnerAsAdmin("00000000-0000-0000-0000-000000000000", "bob"),
		).rejects.toMatchObject({ field: "workspace", code: "not_found" });
		await expect(transferOwnerAsAdmin(id, "nobody")).rejects.toMatchObject({
			field: "userId",
			code: "not_found",
		});

		// an Agent id is refused too, as for the Owner's transfer
		await addAgentMember("cara", id, { agentId: "helper", role: "viewer" });
		await expect(transferOwnerAsAdmin(id, "helper")).rejects.toMatchObject({
			field: "userId",
			code: "owner_must_be_user",
		});
	});

	it("lets an Admin archive any Workspace, refusing one whose purge has begun", async () => {
		const id = await createWorkspace("ada", { name: "Paper" });
		await archiveWorkspaceAsAdmin(id);
		expect(
			(await listWorkspacesForAdmin()).find((row) => row.id === id)?.state,
		).toBe("archived");
		// archiving an archived Workspace changes nothing
		await archiveWorkspaceAsAdmin(id);

		const gone = await createWorkspace("ada", { name: "Gone" });
		await archiveWorkspace("ada", gone);
		await markDeleting("ada", gone);
		await expect(archiveWorkspaceAsAdmin(gone)).rejects.toMatchObject({
			field: "workspace",
			code: "deleting",
		});
		await expect(
			archiveWorkspaceAsAdmin("00000000-0000-0000-0000-000000000000"),
		).rejects.toMatchObject({ field: "workspace", code: "not_found" });
	});
});

describe.skipIf(!url)("Workspace Events (Postgres)", () => {
	beforeEach(async () => {
		await db.execute(sql`truncate workspace, limits, agent, "user" cascade`);
	});

	it("appends one immutable Event and returns it", async () => {
		const id = await createWorkspace("owner", { name: "Paper" });
		const event = await recordEvent(id, {
			actorKind: "user",
			actorId: "owner",
			kind: "issue_created",
			subjectKind: "issue",
			subjectId: crypto.randomUUID(),
			payload: { title: "Ship it" },
		});
		expect(event).toEqual(
			expect.objectContaining({
				id: expect.any(String),
				workspaceId: id,
				actorKind: "user",
				actorId: "owner",
				kind: "issue_created",
				subjectKind: "issue",
				payload: { title: "Ship it" },
				createdAt: expect.any(Date),
			}),
		);
		// the payload defaults to an empty object
		const bare = await recordEvent(id, {
			actorKind: "system",
			actorId: "system",
			kind: "run_started",
			subjectKind: "issue",
			subjectId: crypto.randomUUID(),
		});
		expect(bare.payload).toEqual({});
	});

	it("refuses a kind or subject kind outside the design lists", async () => {
		const id = await createWorkspace("owner", { name: "Paper" });
		await expect(
			recordEvent(id, {
				actorKind: "user",
				actorId: "owner",
				kind: "made_up" as never,
				subjectKind: "issue",
				subjectId: crypto.randomUUID(),
			}),
		).rejects.toMatchObject({ field: "kind", code: "invalid" });
		await expect(
			recordEvent(id, {
				actorKind: "user",
				actorId: "owner",
				kind: "issue_created",
				subjectKind: "made_up" as never,
				subjectId: crypto.randomUUID(),
			}),
		).rejects.toMatchObject({ field: "subjectKind", code: "invalid" });
		for (const kind of [
			"workspace_update_posted",
			"workspace_update_edited",
			"workspace_update_deleted",
		])
			await expect(
				recordEvent(id, {
					actorKind: "user",
					actorId: "owner",
					kind: kind as never,
					subjectKind: "issue",
					subjectId: crypto.randomUUID(),
				}),
			).rejects.toMatchObject({ field: "kind", code: "invalid" });
		await expect(
			recordEvent(id, {
				actorKind: "user",
				actorId: "owner",
				kind: "issue_created",
				subjectKind: "workspace_update" as never,
				subjectId: crypto.randomUUID(),
			}),
		).rejects.toMatchObject({ field: "subjectKind", code: "invalid" });
	});

	it("lists Activity newest first, filtering by subject, for Members only", async () => {
		await addUser("ada", "ada@x.io");
		const id = await createWorkspace("owner", { name: "Paper" });
		await addUserMember("owner", id, { email: "ada@x.io", role: "editor" });
		const firstIssueId = crypto.randomUUID();
		const secondIssueId = crypto.randomUUID();
		await recordEvent(id, {
			actorKind: "user",
			actorId: "owner",
			kind: "issue_created",
			subjectKind: "issue",
			subjectId: firstIssueId,
		});
		await recordEvent(id, {
			actorKind: "agent",
			actorId: "helper",
			kind: "issue_created",
			subjectKind: "issue",
			subjectId: secondIssueId,
		});
		await recordEvent(id, {
			actorKind: "user",
			actorId: "owner",
			kind: "status_changed",
			subjectKind: "issue",
			subjectId: secondIssueId,
		});

		const all = await listActivity("user", "ada", id);
		expect(all.events.map((event) => event.kind)).toEqual([
			"status_changed",
			"issue_created",
			"issue_created",
			"member_added",
		]);
		const issues = await listActivity("user", "ada", id, {
			subjectKind: "issue",
			subjectId: secondIssueId,
		});
		expect(issues.events.map((event) => event.kind)).toEqual([
			"status_changed",
			"issue_created",
		]);

		// pages are stable and never repeat an Event
		const first = await listActivity("user", "ada", id, { limit: 2 });
		expect(first.events).toHaveLength(2);
		expect(first.next).toBeDefined();
		const second = await listActivity("user", "ada", id, {
			limit: 2,
			cursor: first.next,
		});
		expect(second.events.map((event) => event.kind)).toEqual([
			"issue_created",
			"member_added",
		]);
		expect(second.next).toBeUndefined();

		await expect(listActivity("user", "eve", id)).rejects.toMatchObject({
			field: "workspace",
			code: "not_found",
		});
	});

	it("shows every Event to every Member", async () => {
		await addUser("ada", "ada@x.io");
		await addUser("bob", "bob@x.io");
		const id = await createWorkspace("owner", { name: "Paper" });
		await addUserMember("owner", id, { email: "ada@x.io", role: "editor" });
		await addUserMember("owner", id, { email: "bob@x.io", role: "editor" });
		const issueId = crypto.randomUUID();
		await recordEvent(id, {
			actorKind: "user",
			actorId: "ada",
			kind: "issue_created",
			subjectKind: "issue",
			subjectId: issueId,
		});

		for (const userId of ["ada", "bob"]) {
			const events = await listActivity("user", userId, id, {
				subjectKind: "issue",
			});
			expect(events.events.map((event) => event.subjectId)).toEqual([issueId]);
		}
		// the Member events are visible to every Member
		expect(
			(await listActivity("user", "bob", id, { subjectKind: "member" })).events,
		).toHaveLength(2);
	});
});
