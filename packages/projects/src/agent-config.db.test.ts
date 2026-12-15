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
	createProject,
	getProjectAgentConfig,
	listActivity,
	removeMember,
	updateProjectAgentConfig,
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

describe.skipIf(!url)("Project Agent Config (Postgres)", () => {
	beforeEach(async () => {
		await db.execute(sql`truncate project, limits, agent, "user" cascade`);
	});

	it("returns the default config for an Agent Member before one is saved", async () => {
		const projectId = await createProject("owner", { name: "Paper" });
		await addAgentMember("owner", projectId, {
			agentId: "plain",
			role: "editor",
		});

		expect(await getProjectAgentConfig("owner", projectId, "plain")).toEqual({
			projectId,
			agentId: "plain",
			guidance: "",
			runMode: "ask_sensitive",
			allowedSkillIds: null,
			configured: false,
			updatedByUserId: null,
			updatedAt: null,
		});
	});

	it("saves config and records agent_config_changed Activity with changed keys only", async () => {
		const projectId = await createProject("owner", { name: "Paper" });
		await addAgentMember("owner", projectId, {
			agentId: "plain",
			role: "editor",
		});
		await addAgentRow("plain", ["pdf", "doc"]);

		const saved = await updateProjectAgentConfig("owner", projectId, "plain", {
			guidance: "Prefer primary sources.",
			runMode: "plan_first",
			allowedSkillIds: ["pdf"],
		});
		expect(saved).toEqual({
			projectId,
			agentId: "plain",
			guidance: "Prefer primary sources.",
			runMode: "plan_first",
			allowedSkillIds: ["pdf"],
			configured: true,
			updatedByUserId: "owner",
			updatedAt: expect.any(Date),
		});
		expect(await getProjectAgentConfig("owner", projectId, "plain")).toEqual(
			saved,
		);
		const activity = await listActivity("user", "owner", projectId);
		expect(activity.events[0]).toEqual(
			expect.objectContaining({
				actorKind: "user",
				actorId: "owner",
				kind: "agent_config_changed",
				subjectKind: "member",
				subjectId: "plain",
				payload: {
					agentId: "plain",
					changed: ["guidance", "runMode", "allowedSkillIds"],
				},
			}),
		);
		expect(JSON.stringify(activity.events[0]?.payload)).not.toContain(
			"Prefer primary sources.",
		);

		const updated = await updateProjectAgentConfig(
			"owner",
			projectId,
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
		const latest = await listActivity("user", "owner", projectId);
		expect(latest.events[0]).toEqual(
			expect.objectContaining({
				kind: "agent_config_changed",
				payload: { agentId: "plain", changed: ["guidance"] },
			}),
		);
	});

	it("cleans up config when the Agent Member is removed and when the Project is deleted", async () => {
		const projectId = await createProject("owner", { name: "Paper" });
		await addAgentMember("owner", projectId, {
			agentId: "plain",
			role: "editor",
		});
		await updateProjectAgentConfig("owner", projectId, "plain", {
			guidance: "Go.",
		});
		await removeMember("owner", projectId, {
			actorKind: "agent",
			actorId: "plain",
		});
		expect(await db.select().from(schema.projectAgentConfig)).toEqual([]);

		const otherId = await createProject("owner", { name: "Other" });
		await addAgentMember("owner", otherId, {
			agentId: "plain",
			role: "editor",
		});
		await updateProjectAgentConfig("owner", otherId, "plain", {
			guidance: "Go.",
		});
		await db.execute(sql`delete from project where id = ${otherId}`);
		expect(await db.select().from(schema.projectAgentConfig)).toEqual([]);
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
		const projectId = await createProject("owner", { name: "Paper" });
		await addUserMember("owner", projectId, {
			email: "editor@x.io",
			role: "editor",
		});
		await addUserMember("owner", projectId, {
			email: "viewer@x.io",
			role: "viewer",
		});
		await addUserMember("owner", projectId, {
			email: "bob@x.io",
			role: "editor",
		});
		await addAgentMember("owner", projectId, {
			agentId: "plain",
			role: "editor",
		});
		await addAgentRow("plain", ["pdf", "doc"]);

		expect(
			await getProjectAgentConfig("viewer", projectId, "plain"),
		).toMatchObject({ configured: false, runMode: "ask_sensitive" });
		const saved = await updateProjectAgentConfig("editor", projectId, "plain", {
			guidance: "Use citations.",
			runMode: "auto_until_review",
			allowedSkillIds: ["doc", "pdf"],
		});
		expect(saved).toMatchObject({
			guidance: "Use citations.",
			runMode: "auto_until_review",
			allowedSkillIds: ["doc", "pdf"],
			updatedByUserId: "editor",
		});
		expect(
			await updateProjectAgentConfig("editor", projectId, "plain", {
				allowedSkillIds: null,
			}),
		).toMatchObject({ allowedSkillIds: null, runMode: "auto_until_review" });

		await expect(
			updateProjectAgentConfig("viewer", projectId, "plain", {
				guidance: "Nope.",
			}),
		).rejects.toMatchObject({ field: "project", code: "forbidden" });
		await expect(
			getProjectAgentConfig("stranger", projectId, "plain"),
		).rejects.toMatchObject({ field: "project", code: "not_found" });
		await expect(
			updateProjectAgentConfig("stranger", projectId, "plain", {
				guidance: "Nope.",
			}),
		).rejects.toMatchObject({ field: "project", code: "not_found" });

		// the target must be an Agent Member, not a User Member or an unknown id
		for (const target of ["bob", "ghost"])
			await expect(
				getProjectAgentConfig("owner", projectId, target),
			).rejects.toMatchObject({ field: "agentId", code: "not_found" });

		await expect(
			updateProjectAgentConfig("owner", projectId, "plain", {
				runMode: "always" as never,
			}),
		).rejects.toMatchObject({ field: "runMode", code: "invalid_run_mode" });
		await expect(
			updateProjectAgentConfig("owner", projectId, "plain", {
				guidance: "x".repeat(20_001),
			}),
		).rejects.toMatchObject({ field: "guidance", code: "too_long" });
		await expect(
			updateProjectAgentConfig("owner", projectId, "plain", {
				allowedSkillIds: ["nope"],
			}),
		).rejects.toMatchObject({
			field: "allowedSkillIds",
			code: "invalid_skills",
		});
		await expect(
			updateProjectAgentConfig("owner", projectId, "plain", {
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
			updateProjectAgentConfig("owner", projectId, "plain", {
				allowedSkillIds: ["pdf"],
			}),
		).rejects.toMatchObject({
			field: "allowedSkillIds",
			code: "invalid_skills",
		});
		expect(
			await updateProjectAgentConfig("owner", projectId, "plain", {
				allowedSkillIds: ["doc"],
			}),
		).toMatchObject({ allowedSkillIds: ["doc"] });

		await db.execute(
			sql`update project set state = 'archived' where id = ${projectId}`,
		);
		await expect(
			updateProjectAgentConfig("owner", projectId, "plain", {
				guidance: "Too late.",
			}),
		).rejects.toMatchObject({ field: "project", code: "archived" });
		expect(
			await getProjectAgentConfig("viewer", projectId, "plain"),
		).toMatchObject({ configured: true, updatedByUserId: "owner" });
	});

	it("enforces the table CHECKs and accepts agent_config_changed Activity", async () => {
		const projectId = await createProject("owner", { name: "Paper" });
		await addAgentMember("owner", projectId, {
			agentId: "plain",
			role: "editor",
		});
		await expect(
			db.insert(schema.projectAgentConfig).values({
				projectId,
				agentId: "plain",
				runMode: "always" as never,
				updatedByUserId: "owner",
			}),
		).rejects.toThrow();
		await expect(
			db.insert(schema.projectAgentConfig).values({
				projectId,
				agentId: "plain",
				guidance: "x".repeat(20_001),
				updatedByUserId: "owner",
			}),
		).rejects.toThrow();
		await expect(
			db.insert(schema.projectAgentConfig).values({
				projectId,
				agentId: "plain",
				allowedSkillIds: "pdf" as never,
				updatedByUserId: "owner",
			}),
		).rejects.toThrow();
		await expect(
			db.insert(schema.projectEvent).values({
				projectId,
				actorKind: "user",
				actorId: "owner",
				kind: "agent_config_changed",
				subjectKind: "not_a_subject" as never,
				subjectId: "plain",
			}),
		).rejects.toThrow();
	});
});
