import { afterAll, beforeEach, describe, expect, it } from "vitest";

// Writes through the interface against a migrated, throwaway Postgres: TEST_DATABASE_URL is wiped before every test
const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;
const { drizzle } = await import("drizzle-orm/node-postgres");
const { sql } = await import("drizzle-orm");
const schema = await import("@orqestra/db/schema");
const { memoryStore } = await import("@orqestra/db/store");
const { createSkills } = await import("@orqestra/skills");
const { zip } = await import("@orqestra/skills/test-zip");
const { createAgents } = await import("./live.ts");
const db = drizzle(url ?? "", { schema });
const skills = createSkills(db, memoryStore().store);
// nothing configured: no Tool or Skill is available to a Run
const available = async () => ({ tools: {}, mcpServers: {}, skills: {} });
const agents = createAgents(db, { skills, available });

const defaultPolicy = {
	builtin: "all",
	mcp: "all",
	skills: [],
	personal: false,
} as const;
const general = {
	name: "General",
	description: "d",
	instructions: "",
	toolPolicy: defaultPolicy,
	default: true,
};
const other = {
	name: "Other",
	description: "d",
	instructions: "",
	toolPolicy: defaultPolicy,
};

// a write reloads asynchronously in other processes
async function eventually<T>(read: () => Promise<T>, ok: (v: T) => boolean) {
	for (let i = 0; i < 50; i++) {
		const value = await read();
		if (ok(value)) return value;
		await new Promise((r) => setTimeout(r, 50));
	}
	throw new Error("timed out");
}

describe.skipIf(!url)("@orqestra/agents writes (Postgres)", () => {
	// leaves only a default Agent, as the baseline does, also for the next package's tests
	const reset = async () => {
		await db.execute(
			sql`truncate provider, enabled_model, mcp_server, agent, skill cascade`,
		);
		await agents.save({ id: "general", create: true, definition: general });
	};
	beforeEach(reset);
	afterAll(async () => {
		await reset();
		await Promise.all([agents.close(), skills.close()]);
		await db.$client.end();
	});

	describe("Skills", () => {
		const skillZip = (name: string, description: string) =>
			zip([
				{
					path: `${name}/SKILL.md`,
					content: `---\nname: ${name}\ndescription: ${description}\n---\nBody\n`,
				},
			]);

		it("is removed from every Agent Definition when deleted", async () => {
			await skills.upload(skillZip("pdf", "d"), false);
			await skills.upload(skillZip("doc", "d"), false);
			const listedSkills = await skills.list();
			const pdf = listedSkills.find((s) => s.name === "pdf")!;
			const doc = listedSkills.find((s) => s.name === "doc")!;
			await agents.save({
				id: "general",
				create: false,
				definition: {
					...general,
					toolPolicy: { ...defaultPolicy, skills: [pdf.id, doc.id] },
				},
			});
			await agents.save({
				id: "other",
				create: true,
				definition: {
					...other,
					toolPolicy: { ...defaultPolicy, skills: [pdf.id] },
				},
			});
			await agents.deleteSkill("pdf");
			const { agents: listed } = await agents.list();
			expect(listed.map((a) => [a.id, a.definition.toolPolicy.skills])).toEqual(
				[
					["general", [doc.id]],
					["other", []],
				],
			);
			expect((await skills.list()).map((s) => s.name)).toEqual(["doc"]);
		});
	});

	describe("Tool Policy", () => {
		const skillZip = (name: string) =>
			zip([
				{
					path: `${name}/SKILL.md`,
					content: `---\nname: ${name}\ndescription: d\n---\nBody\n`,
				},
			]);
		const policy = {
			builtin: "all",
			mcp: ["github"],
			skills: "all",
			personal: true,
		} as const;

		it("stores a Tool Policy canonically and lists its canonical form", async () => {
			await skills.upload(skillZip("pdf"), false);
			const [pdf] = await skills.list();
			await agents.save({
				id: "general",
				create: false,
				definition: { ...general, toolPolicy: policy },
			});
			const empty = {
				builtin: "all",
				mcp: [],
				skills: [],
				personal: false,
			} as const;
			await agents.save({
				id: "empty",
				create: true,
				definition: { ...other, toolPolicy: empty },
			});
			const listed = await agents.list();
			const stored = listed.agents.find((a) => a.id === "general");
			expect(stored?.definition.toolPolicy).toEqual(policy);
			expect(stored?.toolPolicy).toEqual(policy);
			expect(listed.agents.find((a) => a.id === "empty")?.toolPolicy).toEqual(
				empty,
			);
			const current = await agents.current();
			expect(current.defaultAgent.toolPolicy).toEqual(policy);
			expect(pdf.id).toBeTruthy();
			expect(current.agents.find((a) => a.id === "empty")?.toolPolicy).toEqual(
				empty,
			);
			expect(pdf).toBeDefined();
		});

		it("removes a deleted Skill's stable ID and a forgotten MCP Server from a Tool Policy", async () => {
			await skills.upload(skillZip("pdf"), false);
			const [pdf] = await skills.list();
			await agents.save({
				id: "general",
				create: false,
				definition: {
					...general,
					toolPolicy: {
						builtin: ["search"],
						mcp: ["docs", "wiki"],
						skills: [pdf.id],
						personal: false,
					},
				},
			});
			await agents.forget({ tool: "mcp:docs" });
			await agents.deleteSkill("pdf");
			const stored = (await agents.list()).agents.find(
				(a) => a.id === "general",
			);
			expect(stored?.definition.toolPolicy).toEqual({
				builtin: ["search"],
				mcp: ["wiki"],
				skills: [],
				personal: false,
			});
		});

		it("refuses legacy tools or skills fields instead of reading or writing them", async () => {
			for (const definition of [
				{ ...other, tools: ["search"], toolPolicy: policy },
				{ ...other, skills: ["pdf"], toolPolicy: policy },
			])
				expect(
					(
						await agents.save({
							id: "x",
							create: true,
							definition,
						})
					).errors,
				).toEqual({
					"": { code: "invalid", detail: expect.any(String) },
				});
		});

		it("lists the pickable Agents a per-User OAuth server applies to from their Tool Policy", async () => {
			await db.insert(schema.mcpServer).values({
				id: "github",
				name: "GitHub",
				url: "https://mcp.example.com/mcp",
				auth: "oauth",
			});
			await agents.save({
				id: "general",
				create: false,
				definition: {
					...general,
					toolPolicy: {
						builtin: "all",
						mcp: "all",
						skills: [],
						personal: false,
					},
				},
			});
			await agents.save({
				id: "coder",
				create: true,
				definition: {
					...other,
					toolPolicy: {
						builtin: [],
						mcp: ["github"],
						skills: [],
						personal: false,
					},
				},
			});
			await agents.save({
				id: "none",
				create: true,
				definition: {
					...other,
					toolPolicy: {
						builtin: [],
						mcp: [],
						skills: [],
						personal: false,
					},
				},
			});
			await agents.save({
				id: "template",
				create: true,
				definition: {
					...other,
					pickable: false,
					toolPolicy: {
						builtin: [],
						mcp: ["github"],
						skills: [],
						personal: false,
					},
				},
			});
			const [github] = await agents.userConnections("u1");
			expect(github?.agents).toEqual(["General", "Other"]);
		});
	});

	describe("Agent Definitions", () => {
		it("stores only the canonical Tool Policy format", async () => {
			const empty = {
				builtin: [],
				mcp: [],
				skills: [],
				personal: false,
			} as const;
			await agents.save({
				id: "empty",
				create: true,
				definition: { ...other, toolPolicy: empty },
			});
			const listed = await agents.list();
			const stored = listed.agents.find((a) => a.id === "empty");
			expect(stored?.definition.toolPolicy).toEqual(empty);
			expect(stored?.definition).not.toHaveProperty("tools");
			expect(stored?.definition).not.toHaveProperty("skills");
			const current = await agents.current();
			expect(
				current.agents.every(
					(a) =>
						!Object.hasOwn(a, "tools") &&
						!Object.hasOwn(a, "skills") &&
						!Object.hasOwn(a, "missingSkills"),
				),
			).toBe(true);
		});

		it("lets a new default Agent take over from the old one", async () => {
			await agents.save({
				id: "other",
				create: true,
				definition: { ...other, default: true },
			});
			const { agents: listed } = await agents.list();
			expect(listed.map((a) => [a.id, a.definition.default])).toEqual([
				["general", false],
				["other", true],
			]);
			expect((await agents.current()).defaultAgent.id).toBe("other");
		});

		it("refuses to delete the default Agent or to unset it", async () => {
			await expect(agents.delete("general")).rejects.toThrow(
				/default Agent cannot be deleted/,
			);
			expect(
				await agents.save({
					id: "general",
					create: false,
					definition: { ...general, default: false },
				}),
			).toEqual({ errors: { default: { code: "default_required" } } });
		});

		it("returns invalid fields as codes, keeping zod's message as detail", async () => {
			const { errors } = await agents.save({
				id: "x",
				create: true,
				definition: { ...other, name: "" },
			});
			expect(errors).toEqual({
				name: { code: "invalid", detail: expect.any(String) },
			});
			expect(
				(
					await agents.save({
						id: "general",
						create: true,
						definition: general,
					})
				).errors,
			).toEqual({ id: { code: "id_taken" } });
			expect(
				(
					await agents.save({
						id: "x",
						create: true,
						// an Agent Definition only says who the Agent is
						definition: { ...other, models: ["a/b"] },
					})
				).errors,
			).toEqual({ "": { code: "invalid", detail: expect.any(String) } });
		});
	});

	it("tells every other process to reload after a write", async () => {
		const elsewhere = createAgents(db, { skills, available });
		try {
			expect((await elsewhere.current()).agents.map((a) => a.id)).toEqual([
				"general",
			]);
			await agents.save({
				id: "other",
				create: true,
				definition: other,
			});
			await eventually(
				() => elsewhere.current(),
				(c) => c.agents.some((a) => a.id === "other"),
			);
		} finally {
			await elsewhere.close();
		}
	});
});
