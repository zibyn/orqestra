import { afterAll, beforeEach, describe, expect, it } from "bun:test";
import {
	availableTools,
	effectiveToolScope,
	turnSkills,
} from "@orqestra/agents";
import type { ToolPolicy } from "@orqestra/agents/shared";
import { limitsInput } from "@orqestra/conversations";
import { db } from "@orqestra/db";
import { decryptSecret } from "@orqestra/db/secret";
import { memoryStore } from "@orqestra/db/store";
import { zip } from "@orqestra/skills/test-zip";
import { sql } from "drizzle-orm";
import { createCapabilities } from "./capabilities.ts";

// Writes through the interface against a migrated, throwaway Postgres: TEST_DATABASE_URL (see test-env.ts) is wiped before every test
const url = process.env.TEST_DATABASE_URL;
const config = createCapabilities(db, memoryStore().store);

const general = {
	name: "General",
	description: "d",
	instructions: "",
	toolPolicy: {
		builtin: "all" as const,
		mcp: "all" as const,
		skills: [] as string[],
		personal: false,
	},
	default: true,
};
// nothing listens there, so the connection test fails fast
const mcp = (id: string) => ({
	id,
	create: true,
	name: id,
	url: "http://127.0.0.1:9/mcp",
	enabled: true,
	headers: [],
});

describe.skipIf(!url)("Capabilities writes (Postgres)", () => {
	// leaves only a default Agent, as the baseline does, also for the next package's tests
	const reset = async () => {
		await db.execute(
			sql`truncate provider, enabled_model, search_provider, tool_service, mcp_server, sandbox_provider, document_parser, agent, skill, limits cascade`,
		);
		// the Tools' config reloads on its own channel, which a truncate does not notify
		await config.tools.sandboxProvider.delete();
		await config.agents.save({
			id: "general",
			create: true,
			definition: general,
		});
	};
	beforeEach(reset);
	afterAll(async () => {
		await reset();
		await config.close();
	});

	describe("MCP Servers", () => {
		it("keeps a header's stored value when left blank, by name", async () => {
			const saved = await config.mcpServers.save({
				...mcp("docs"),
				headers: [{ name: "Authorization", value: "Bearer 1" }],
			});
			expect(saved).toMatchObject({
				errors: {},
				test: { ok: false, reason: "unreachable" },
			});
			await config.mcpServers.save({
				...mcp("docs"),
				create: false,
				headers: [{ name: "Authorization", value: "" }],
			});
			expect((await config.current()).mcpServers.docs.headers).toEqual({
				Authorization: "Bearer 1",
			});
			expect((await config.mcpServers.list())[0].headers).toEqual([
				{ name: "Authorization", readable: true },
			]);
		});

		it("returns field errors as codes", async () => {
			await config.mcpServers.save(mcp("docs"));
			expect((await config.mcpServers.save(mcp("docs"))).errors).toEqual({
				id: { code: "id_taken" },
			});
			expect((await config.mcpServers.save(mcp("Docs"))).errors).toEqual({
				id: { code: "id_invalid" },
			});
			expect(
				(
					await config.mcpServers.save({
						...mcp("x"),
						headers: [
							{ name: "A", value: "1" },
							{ name: "a", value: "2" },
						],
					})
				).errors,
			).toEqual({ headers: { code: "header_twice", header: "a" } });
		});

		it("refuses a Git Host whose token variable another one uses, since an Exec would hold only one of their tokens there", async () => {
			const git = {
				host: "github.com",
				username: "x-access-token",
				tokenEnv: "GH_TOKEN",
			};
			await config.mcpServers.save({ ...mcp("github"), git });
			expect(
				(await config.mcpServers.save({ ...mcp("github"), create: false, git }))
					.errors,
			).toEqual({});
			const gitea = { ...git, host: "gitea.internal" };
			expect(
				(await config.mcpServers.save({ ...mcp("gitea"), git: gitea })).errors,
			).toEqual({ git: { code: "token_env_taken", server: "github" } });
			expect(
				(
					await config.mcpServers.save({
						...mcp("gitea"),
						git: { ...gitea, tokenEnv: "GITEA_TOKEN" },
					})
				).errors,
			).toEqual({});
		});

		it("is shared when stored before it had an auth mode, as after the migration", async () => {
			await db.execute(
				sql`insert into mcp_server (id, name, url) values ('docs', 'Docs', 'http://127.0.0.1:9/mcp')`,
			);
			expect((await config.mcpServers.list())[0]).toMatchObject({
				auth: "shared",
				oauthClientId: null,
				oauthClientSecret: null,
			});
			// written past the MCP Servers, so read by a fresh one
			const fresh = createCapabilities(db, memoryStore().store);
			try {
				expect((await fresh.current()).mcpServers.docs.auth).toBe("shared");
			} finally {
				await fresh.close();
			}
		});

		it("stores a pre-registered Client Secret encrypted, keeps it when left blank, and lists only whether it is readable", async () => {
			const oauth = {
				...mcp("docs"),
				// a pre-registered Client makes it per-User OAuth
				oauthClientId: "orq",
			};
			await config.mcpServers.save({ ...oauth, oauthClientSecret: "s3cret" });
			const stored = async () =>
				(
					await db.execute<{ oauth_client_secret: string }>(
						sql`select oauth_client_secret from mcp_server where id = 'docs'`,
					)
				).rows[0].oauth_client_secret;
			const first = await stored();
			expect(first).not.toContain("s3cret");
			expect(decryptSecret(first)).toBe("s3cret");
			await config.mcpServers.save({
				...oauth,
				create: false,
				oauthClientSecret: "",
			});
			expect(await stored()).toBe(first);
			const [listed] = await config.mcpServers.list();
			expect(listed).toMatchObject({
				auth: "oauth" as const,
				oauthClientId: "orq",
				oauthClientSecret: { readable: true },
			});
			expect(JSON.stringify(listed)).not.toContain("s3cret");
			expect((await config.current()).mcpServers.docs.auth).toBe("oauth");
		});
	});

	describe("Skills", () => {
		const skillZip = (name: string, description: string, extra = {}) =>
			zip([
				{
					path: `${name}/SKILL.md`,
					content: `---\nname: ${name}\ndescription: ${description}\n---\nBody\n`,
				},
				...Object.entries(extra).map(([path, content]) => ({
					path: `${name}/${path}`,
					content: content as string,
				})),
			]);

		it("lists every Skill for the Agent form, available once enabled with a Sandbox Provider", async () => {
			await config.skills.upload(skillZip("pdf", "d"), false);
			await config.skills.upload(skillZip("doc", "d"), false);
			await config.skills.setEnabled("doc", false);
			expect(await config.agents.list()).toMatchObject({
				skills: ["doc", "pdf"],
				availableSkills: [],
			});
			await config.tools.sandboxProvider.save({
				url: "http://127.0.0.1:9",
				token: "orr_1_s",
				template: "",
				cpu: 2,
				memory: 2147483648,
			});
			expect((await config.agents.list()).availableSkills).toEqual(["pdf"]);
		});

		it("gives a Skill its stable ID and reads its files by ID, version and path", async () => {
			await config.skills.upload(
				skillZip("pdf", "d", { "a.py": "print(1)" }),
				false,
			);
			const [pdf] = await config.skills.list();
			const versionId = pdf.currentVersionId ?? 0;
			expect((await config.current()).skills.pdf).toMatchObject({
				id: pdf.id,
				versionId,
			});
			const files = await config.skillFiles(pdf.id, versionId, "SKILL.md");
			expect(
				files.map((f) => [f.path, new TextDecoder().decode(f.content)]),
			).toEqual([["SKILL.md", "---\nname: pdf\ndescription: d\n---\nBody\n"]]);
		});
	});

	describe("Limits", () => {
		const defaults = {
			maxScheduledTasksPerUser: 10,
			minFiringInterval: 3600,
			timerRingsPerUserMessage: 10,
			unattendedMaxSteps: 50,
			unattendedMaxDuration: 1800,
			maxSubagentDepth: 2,
			maxWorkspacesPerUser: 20,
			maxCollaboratorsPerWorkspace: 20,
			maxIssuesPerWorkspace: 500,
			spendingLimit: { mode: "unlimited" as const },
			resetTimeZone: "UTC",
			backgroundCallMaxDuration: 86400,
			compactionReserveTokens: 16384,
			compactionKeepRecentTokens: 20000,
		};

		it("are the defaults until an Admin saves them, and Runs read the saved ones at once", async () => {
			expect(await config.limits.get()).toEqual(defaults);
			expect((await config.current()).limits).toEqual(defaults);
			const changed = {
				...defaults,
				unattendedMaxSteps: 5,
				maxSubagentDepth: 3,
				compactionReserveTokens: 1000,
			};
			expect(await config.limits.save(changed)).toEqual({ errors: {} });
			expect(await config.limits.get()).toEqual(changed);
			expect((await config.current()).limits).toEqual(changed);
		});

		it("defaults maxIssuesPerWorkspace to 500 and reads a saved one back", async () => {
			expect((await config.limits.get()).maxIssuesPerWorkspace).toBe(500);
			const changed = { ...defaults, maxIssuesPerWorkspace: 750 };
			expect(await config.limits.save(changed)).toEqual({ errors: {} });
			expect((await config.limits.get()).maxIssuesPerWorkspace).toBe(750);
			expect((await config.current()).limits.maxIssuesPerWorkspace).toBe(750);
		});

		it("refuses maxIssuesPerWorkspace below 1 or above 100,000", () => {
			for (const maxIssuesPerWorkspace of [0, -1, 100_001])
				expect(
					limitsInput.safeParse({ ...defaults, maxIssuesPerWorkspace }).success,
				).toBe(false);
			for (const maxIssuesPerWorkspace of [1, 500, 100_000])
				expect(
					limitsInput.safeParse({ ...defaults, maxIssuesPerWorkspace }).success,
				).toBe(true);
		});

		it("refuse a maximum Subagent depth outside 1 to 3, counts below 1, and a Background Call tracked under a minute or over 30 days", () => {
			for (const maxSubagentDepth of [0, 4])
				expect(
					limitsInput.safeParse({ ...defaults, maxSubagentDepth }).success,
				).toBe(false);
			expect(
				limitsInput.safeParse({ ...defaults, unattendedMaxSteps: 0 }).success,
			).toBe(false);
			for (const [field, value] of [
				["maxWorkspacesPerUser", 0],
				["maxCollaboratorsPerWorkspace", -1],
			] as const)
				expect(
					limitsInput.safeParse({ ...defaults, [field]: value }).success,
				).toBe(false);
			// a Background Call is tracked from a minute to 30 days
			for (const backgroundCallMaxDuration of [59, 30 * 86400 + 1, 90.5])
				expect(
					limitsInput.safeParse({ ...defaults, backgroundCallMaxDuration })
						.success,
				).toBe(false);
			for (const backgroundCallMaxDuration of [60, 30 * 86400])
				expect(
					limitsInput.safeParse({ ...defaults, backgroundCallMaxDuration })
						.success,
				).toBe(true);
			expect(limitsInput.safeParse(defaults).success).toBe(true);
		});

		it("keep a default Spending Limit of so many dollars, $0 included, refusing one without an amount or below 0, and a reset time zone", async () => {
			const valid = (spendingLimit: unknown) =>
				limitsInput.safeParse({ ...defaults, spendingLimit }).success;
			expect(valid({ mode: "limited" })).toBe(false);
			expect(valid({ mode: "limited", usd: -1 })).toBe(false);
			expect(valid({ mode: "limited", usd: 0 })).toBe(true);
			expect(
				limitsInput.safeParse({ ...defaults, resetTimeZone: "Mars/Base" })
					.success,
			).toBe(false);
			const changed = {
				...defaults,
				spendingLimit: { mode: "limited" as const, usd: 0 },
				resetTimeZone: "Asia/Shanghai",
			};
			await config.limits.save(changed);
			expect(await config.limits.get()).toEqual(changed);
			expect((await config.current()).limits).toEqual(changed);
		});
	});

	it("leaves an MCP Server or Skill an Agent references but that was just deleted unavailable, without failing the load", async () => {
		await config.mcpServers.save(mcp("docs"));
		await config.skills.create("pdf", "d");
		const [pdf] = await config.skills.list();
		await config.tools.sandboxProvider.save({
			url: "http://127.0.0.1:9",
			token: "orr_1_s",
			template: "",
			cpu: 2,
			memory: 2147483648,
		});
		const policy: ToolPolicy = {
			builtin: [],
			mcp: ["docs"],
			skills: [pdf.id],
			personal: false,
		};
		await config.agents.save({
			id: "general",
			create: false,
			definition: { ...general, toolPolicy: policy },
		});
		// deleted past the Agent Definitions, as another snapshot may still hold them
		await db.execute(sql`delete from mcp_server where id = 'docs'`);
		await db.execute(sql`delete from skill where name = 'pdf'`);
		const fresh = createCapabilities(db, memoryStore().store);
		try {
			const loaded = await fresh.current();
			expect(loaded.defaultAgent.toolPolicy).toEqual(policy);
			expect(loaded.defaultAgent).not.toHaveProperty("tools");
			expect(loaded.defaultAgent).not.toHaveProperty("skills");
			expect(availableTools(loaded)).not.toContain("mcp:docs");
			expect(turnSkills(loaded, loaded.defaultAgent)).toEqual([]);
		} finally {
			await fresh.close();
		}
	});

	it("keeps an offline Tool Policy selection by stable ID and never by a later same-named Skill", async () => {
		await config.mcpServers.save(mcp("docs"));
		await config.skills.create("pdf", "d");
		const [pdf] = await config.skills.list();
		await config.tools.sandboxProvider.save({
			url: "http://127.0.0.1:9",
			token: "orr_1_s",
			template: "",
			cpu: 2,
			memory: 2147483648,
		});
		const policy: ToolPolicy = {
			builtin: ["search"],
			mcp: ["docs"],
			skills: [pdf.id],
			personal: false,
		};
		await config.agents.save({
			id: "general",
			create: false,
			definition: { ...general, toolPolicy: policy },
		});
		await db.execute(sql`delete from mcp_server where id = 'docs'`);
		await db.execute(sql`delete from skill where name = 'pdf'`);
		// a new Skill with the same name has a different stable ID
		await config.skills.create("pdf", "again");
		const fresh = createCapabilities(db, memoryStore().store);
		try {
			const loaded = await fresh.current();
			expect(loaded.defaultAgent.toolPolicy).toEqual(policy);
			expect(turnSkills(loaded, loaded.defaultAgent)).toEqual([]);
			const scope = effectiveToolScope(loaded, loaded.defaultAgent);
			expect(scope.skills).toEqual([]);
			expect(scope.unavailable).toEqual({
				builtin: ["search"],
				mcp: ["docs"],
				skills: [pdf.id],
			});
		} finally {
			await fresh.close();
		}
	});
});
