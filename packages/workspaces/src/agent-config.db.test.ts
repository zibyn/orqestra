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
	createWorkspace,
	getWorkspaceAgentConfig,
	listActivity,
	removeMember,
	updateWorkspaceAgentConfig,
} = await import("./index.ts");

/** An Agent Definition as stored, for its allowed Skill names. */
const addAgentRow = (id: string, skills: string[] = []) =>
	db.insert(schema.agent).values({
		id,
		definition: {
			name: id,
			description: "test Agent",
			instructions: "",
			pickable: true,
			default: false,
			skills,
		},
	});

describe.skipIf(!url)("Workspace Agent Config (Postgres)", () => {
	beforeEach(async () => {
		await db.execute(sql`truncate workspace, limits, agent, "user" cascade`);
	});

	it("returns the default config for an Agent Member before one is saved", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addAgentMember("owner", workspaceId, {
			agentId: "plain",
			role: "editor",
		});

		expect(
			await getWorkspaceAgentConfig("owner", workspaceId, "plain"),
		).toEqual({
			workspaceId,
			agentId: "plain",
			guidance: "",
			allowedSkillIds: null,
			configured: false,
			updatedByUserId: null,
			updatedAt: null,
		});
	});

	it("saves config and records agent_config_changed Activity with changed keys only", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addAgentMember("owner", workspaceId, {
			agentId: "plain",
			role: "editor",
		});
		await addAgentRow("plain", ["pdf", "doc"]);

		const saved = await updateWorkspaceAgentConfig(
			"owner",
			workspaceId,
			"plain",
			{
				guidance: "Prefer primary sources.",
				allowedSkillIds: ["pdf"],
			},
		);
		expect(saved).toEqual({
			workspaceId,
			agentId: "plain",
			guidance: "Prefer primary sources.",
			allowedSkillIds: ["pdf"],
			configured: true,
			updatedByUserId: "owner",
			updatedAt: expect.any(Date),
		});
		expect(
			await getWorkspaceAgentConfig("owner", workspaceId, "plain"),
		).toEqual(saved);
		const activity = await listActivity("user", "owner", workspaceId);
		expect(activity.events[0]).toEqual(
			expect.objectContaining({
				actorKind: "user",
				actorId: "owner",
				kind: "agent_config_changed",
				subjectKind: "member",
				subjectId: "plain",
				payload: {
					agentId: "plain",
					changed: ["guidance", "allowedSkillIds"],
				},
			}),
		);
		expect(JSON.stringify(activity.events[0]?.payload)).not.toContain(
			"Prefer primary sources.",
		);

		const updated = await updateWorkspaceAgentConfig(
			"owner",
			workspaceId,
			"plain",
			{
				guidance: "Prefer primary sources and data.",
			},
		);
		expect(updated).toEqual({
			...saved,
			guidance: "Prefer primary sources and data.",
			updatedAt: expect.any(Date),
		});
		const latest = await listActivity("user", "owner", workspaceId);
		expect(latest.events[0]).toEqual(
			expect.objectContaining({
				kind: "agent_config_changed",
				payload: { agentId: "plain", changed: ["guidance"] },
			}),
		);
	});

	it("distinguishes choosing no skills from restoring the defaults", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addAgentMember("owner", workspaceId, {
			agentId: "plain",
			role: "editor",
		});
		await addAgentRow("plain", ["pdf"]);
		expect(
			await updateWorkspaceAgentConfig("owner", workspaceId, "plain", {
				allowedSkillIds: [],
			}),
		).toMatchObject({ configured: true, allowedSkillIds: [] });
		expect(
			await updateWorkspaceAgentConfig("owner", workspaceId, "plain", {
				allowedSkillIds: null,
			}),
		).toMatchObject({ configured: false });
		expect(
			await getWorkspaceAgentConfig("owner", workspaceId, "plain"),
		).toMatchObject({ configured: false, allowedSkillIds: null });
	});

	it("cleans up config when the Agent Member is removed and when the Workspace is deleted", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addAgentMember("owner", workspaceId, {
			agentId: "plain",
			role: "editor",
		});
		await updateWorkspaceAgentConfig("owner", workspaceId, "plain", {
			guidance: "Go.",
		});
		await removeMember("owner", workspaceId, {
			actorKind: "agent",
			actorId: "plain",
		});
		expect(await db.select().from(schema.workspaceAgentConfig)).toEqual([]);

		const otherId = await createWorkspace("owner", { name: "Other" });
		await addAgentMember("owner", otherId, {
			agentId: "plain",
			role: "editor",
		});
		await updateWorkspaceAgentConfig("owner", otherId, "plain", {
			guidance: "Go.",
		});
		await db.execute(sql`delete from workspace where id = ${otherId}`);
		expect(await db.select().from(schema.workspaceAgentConfig)).toEqual([]);
	});

	it("lets any Member read and only Owner/Editor write, validating role, enums, lengths and Skill subsets", async () => {
		await db.insert(schema.user).values([
			{
				id: "editor",
				name: "Editor",
				email: "editor@x.io",
				lastActiveAt: new Date(),
			},
			{
				id: "viewer",
				name: "Viewer",
				email: "viewer@x.io",
				lastActiveAt: new Date(),
			},
			{ id: "bob", name: "Bob", email: "bob@x.io", lastActiveAt: new Date() },
		]);
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addUserMember("owner", workspaceId, {
			email: "editor@x.io",
			role: "editor",
		});
		await addUserMember("owner", workspaceId, {
			email: "viewer@x.io",
			role: "viewer",
		});
		await addUserMember("owner", workspaceId, {
			email: "bob@x.io",
			role: "editor",
		});
		await addAgentMember("owner", workspaceId, {
			agentId: "plain",
			role: "editor",
		});
		await addAgentRow("plain", ["pdf", "doc"]);

		expect(
			await getWorkspaceAgentConfig("viewer", workspaceId, "plain"),
		).toMatchObject({ configured: false });
		const saved = await updateWorkspaceAgentConfig(
			"editor",
			workspaceId,
			"plain",
			{
				guidance: "Use citations.",
				allowedSkillIds: ["doc", "pdf"],
			},
		);
		expect(saved).toMatchObject({
			guidance: "Use citations.",
			allowedSkillIds: ["doc", "pdf"],
			updatedByUserId: "editor",
		});
		expect(
			await updateWorkspaceAgentConfig("editor", workspaceId, "plain", {
				allowedSkillIds: null,
			}),
		).toMatchObject({ allowedSkillIds: null, guidance: "Use citations." });

		await expect(
			updateWorkspaceAgentConfig("viewer", workspaceId, "plain", {
				guidance: "Nope.",
			}),
		).rejects.toMatchObject({ field: "workspace", code: "forbidden" });
		await expect(
			getWorkspaceAgentConfig("stranger", workspaceId, "plain"),
		).rejects.toMatchObject({ field: "workspace", code: "not_found" });
		await expect(
			updateWorkspaceAgentConfig("stranger", workspaceId, "plain", {
				guidance: "Nope.",
			}),
		).rejects.toMatchObject({ field: "workspace", code: "not_found" });

		// the target must be an Agent Member, not a User Member or an unknown id
		for (const target of ["bob", "ghost"])
			await expect(
				getWorkspaceAgentConfig("owner", workspaceId, target),
			).rejects.toMatchObject({ field: "agentId", code: "not_found" });

		await expect(
			updateWorkspaceAgentConfig("owner", workspaceId, "plain", {
				guidance: "x".repeat(20_001),
			}),
		).rejects.toMatchObject({ field: "guidance", code: "too_long" });
		await expect(
			updateWorkspaceAgentConfig("owner", workspaceId, "plain", {
				allowedSkillIds: ["nope"],
			}),
		).rejects.toMatchObject({
			field: "allowedSkillIds",
			code: "invalid_skills",
		});
		await expect(
			updateWorkspaceAgentConfig("owner", workspaceId, "plain", {
				allowedSkillIds: "pdf" as never,
			}),
		).rejects.toMatchObject({
			field: "allowedSkillIds",
			code: "invalid_skills",
		});
		// the Definition's current Skills decide the subset, not what was stored earlier
		await db
			.update(schema.agent)
			.set({
				definition: {
					name: "plain",
					description: "test Agent",
					instructions: "",
					pickable: true,
					default: false,
					skills: ["doc"],
				},
			})
			.where(sql`id = 'plain'`);
		await expect(
			updateWorkspaceAgentConfig("owner", workspaceId, "plain", {
				allowedSkillIds: ["pdf"],
			}),
		).rejects.toMatchObject({
			field: "allowedSkillIds",
			code: "invalid_skills",
		});
		expect(
			await updateWorkspaceAgentConfig("owner", workspaceId, "plain", {
				allowedSkillIds: ["doc"],
			}),
		).toMatchObject({ allowedSkillIds: ["doc"] });

		await db.execute(
			sql`update workspace set state = 'archived' where id = ${workspaceId}`,
		);
		await expect(
			updateWorkspaceAgentConfig("owner", workspaceId, "plain", {
				guidance: "Too late.",
			}),
		).rejects.toMatchObject({ field: "workspace", code: "archived" });
		expect(
			await getWorkspaceAgentConfig("viewer", workspaceId, "plain"),
		).toMatchObject({ configured: true, updatedByUserId: "owner" });
	});

	it("enforces the table CHECKs and accepts agent_config_changed Activity", async () => {
		const workspaceId = await createWorkspace("owner", { name: "Paper" });
		await addAgentMember("owner", workspaceId, {
			agentId: "plain",
			role: "editor",
		});
		await expect(
			db.insert(schema.workspaceAgentConfig).values({
				workspaceId,
				agentId: "plain",
				guidance: "x".repeat(20_001),
				updatedByUserId: "owner",
			}),
		).rejects.toThrow();
		await expect(
			db.insert(schema.workspaceAgentConfig).values({
				workspaceId,
				agentId: "plain",
				allowedSkillIds: "pdf" as never,
				updatedByUserId: "owner",
			}),
		).rejects.toThrow();
		await expect(
			db.insert(schema.workspaceEvent).values({
				workspaceId,
				actorKind: "user",
				actorId: "owner",
				kind: "agent_config_changed",
				subjectKind: "not_a_subject" as never,
				subjectId: "plain",
			}),
		).rejects.toThrow();
	});
});
