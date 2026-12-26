import { afterAll, beforeEach, describe, expect, it } from "vitest";

// Personal Skills kept in a migrated, throwaway Postgres: TEST_DATABASE_URL is wiped before every test
const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;
const { db } = await import("@orqestra/db");
const { sql } = await import("drizzle-orm");
const { memoryStore } = await import("@orqestra/db/store");
const { createSkills, skillFiles } = await import("@orqestra/skills");
const { zip } = await import("@orqestra/skills/test-zip");
const { personalSkillsRun } = await import("./serve.ts");

const stored = memoryStore();
const skills = createSkills(db, stored.store);

const weekly = (body: string, reference: string) =>
	zip([
		{
			path: "weekly/SKILL.md",
			content: `---\nname: weekly\ndescription: Ada format\n---\n${body}\n`,
		},
		{
			path: "weekly/references/format.md",
			content: `${reference}\n`,
		},
	]);

describe.skipIf(!url)("personal Skills in a Run", () => {
	const reset = () => db.execute(sql`truncate skill cascade`);
	beforeEach(reset);
	afterAll(async () => {
		await reset();
		await skills.close();
	});

	it("binds one version for parallel loads while the current version changes", async () => {
		expect(
			(await skills.upload(weekly("body v1", "reference v1"), false, "ada"))
				.errors,
		).toEqual({});
		const [initial] = await skills.list("ada");
		const v1 = initial.versions[0];

		let entered!: () => void;
		let release!: () => void;
		const enteredP = new Promise<void>((r) => (entered = r));
		const releaseP = new Promise<void>((r) => (release = r));
		let paused = false;
		const run = await personalSkillsRun("ada", async (versionId, path) => {
			if (!paused && versionId === v1.id && path === "SKILL.md") {
				paused = true;
				entered();
				await releaseP;
			}
			return skillFiles(db, stored.store, versionId, path);
		});

		const firstLoad = run.load({ skillId: initial.id });
		await enteredP;
		// the current version changes while the first body load is still reading its files
		expect(
			(await skills.upload(weekly("body v2", "reference v2"), true, "ada"))
				.errors,
		).toEqual({});
		const [updated] = await skills.list("ada");
		const v2 = updated.versions.find((version) => version.number === 2);
		expect(v2).toBeDefined();
		expect(updated.currentVersionId).toBe(v2?.id);

		const secondLoad = await run.load({
			skillId: initial.id,
			path: "references/format.md",
		});
		release();
		const body = await firstLoad;
		expect(secondLoad.skill.versionId).toBe(v1.id);
		expect(secondLoad.content).toContain("reference v1");
		expect(secondLoad.content).not.toContain("reference v2");
		expect(body.skill.versionId).toBe(v1.id);
		expect(body.content).toContain("body v1");
		expect(body.content).not.toContain("body v2");
	});
});
