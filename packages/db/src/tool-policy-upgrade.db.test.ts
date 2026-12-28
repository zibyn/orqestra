import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "pg";
import { afterEach, describe, expect, it } from "vitest";

// Against temporary databases made from TEST_DATABASE_URL's admin connection
const url = process.env.TEST_DATABASE_URL;
const root = join(import.meta.dirname, "..", "..", "..");
const drizzleDir = join(import.meta.dirname, "..", "drizzle");

async function connect(connectionString: string) {
	const client = new Client({ connectionString });
	await client.connect();
	return client;
}

function migrationFiles() {
	return readdirSync(drizzleDir)
		.filter((name) => /^\d{4}_.+\.sql$/.test(name))
		.sort();
}

// drizzle marks each statement with a breakpoint; a function body's `;` stays inside its statement
async function apply(client: Client, file: string) {
	const sql = readFileSync(join(drizzleDir, file), "utf8");
	for (const statement of sql.split("--> statement-breakpoint")) {
		if (statement.trim()) await client.query(statement);
	}
}

/** Runs the database migrations through the same entry `pnpm db:migrate` uses. */
function migrate(databaseUrl: string) {
	execFileSync("pnpm", ["db:migrate"], {
		cwd: root,
		env: { ...process.env, DATABASE_URL: databaseUrl },
		stdio: "pipe",
	});
}

/** Marks migrations through `lastTag` as applied, as an installation upgraded from there would have. */
async function recordedThrough(client: Client, lastTag: string) {
	const journal = JSON.parse(
		readFileSync(join(drizzleDir, "meta", "_journal.json"), "utf8"),
	) as { entries: { tag: string; when: number }[] };
	const entry = journal.entries.find((e) => e.tag.startsWith(lastTag));
	if (!entry) throw new Error(`journal has no ${lastTag}`);
	await client.query(`create schema if not exists drizzle`);
	await client.query(
		`create table if not exists drizzle.__drizzle_migrations (
			id serial primary key, hash text not null, created_at bigint
		)`,
	);
	await client.query(
		`insert into drizzle.__drizzle_migrations (hash, created_at) values ('seed', $1)`,
		[entry.when],
	);
}

interface TempDb {
	name: string;
	url: string;
	query: <T extends Record<string, unknown>>(
		sql: string,
		params?: unknown[],
	) => Promise<T[]>;
	close: () => Promise<void>;
}

describe.skipIf(!url)("agent tool policy upgrade (Postgres)", () => {
	const adminUrl = new URL(url as string);
	adminUrl.pathname = "/postgres";
	const databases: TempDb[] = [];

	async function createDb(label: string): Promise<TempDb> {
		const name = `orqestra_tool_policy_${label}_${process.pid}_${Date.now()}_${databases.length}`;
		const admin = await connect(adminUrl.toString());
		try {
			await admin.query(`create database "${name}"`);
		} finally {
			await admin.end();
		}
		const target = new URL(url as string);
		target.pathname = `/${name}`;
		const client = await connect(target.toString());
		const db: TempDb = {
			name,
			url: target.toString(),
			query: async <T extends Record<string, unknown>>(
				sql: string,
				params?: unknown[],
			) => (await client.query<T>(sql, params)).rows,
			close: async () => {
				await client.end();
				const drop = await connect(adminUrl.toString());
				try {
					await drop.query(`drop database if exists "${name}" with (force)`);
				} finally {
					await drop.end();
				}
			},
		};
		databases.push(db);
		return db;
	}

	/** A database at migration `through` (0091 by default), before the new migrations. */
	async function createOldDb(
		label: string,
		seed?: (db: TempDb) => Promise<void>,
		through = "0091_",
	) {
		const db = await createDb(label);
		const client = await connect(db.url);
		try {
			const files = migrationFiles();
			const baseline = files.findIndex((name) => name.startsWith(through));
			if (baseline < 0) throw new Error(`${through} migration is missing`);
			for (const file of files.slice(0, baseline + 1))
				await apply(client, file);
			await recordedThrough(client, through);
			await seed?.(db);
		} finally {
			await client.end();
		}
		return db;
	}

	async function definitionOf(db: TempDb, id: string) {
		const [row] = await db.query<{ definition: Record<string, unknown> }>(
			`select definition from agent where id = $1`,
			[id],
		);
		return row.definition;
	}

	afterEach(async () => {
		while (databases.length) await databases.pop()?.close();
	});

	it("enables Personal Tools on a fresh install without widening an existing general Agent", async () => {
		const fresh = await createDb("fresh");
		migrate(fresh.url);
		expect(await definitionOf(fresh, "general")).toMatchObject({
			name: "General",
			default: true,
			toolPolicy: {
				builtin: "all",
				mcp: "all",
				skills: [],
				personal: true,
			},
		});
		expect(await definitionOf(fresh, "general")).not.toHaveProperty("tools");
		expect(await definitionOf(fresh, "general")).not.toHaveProperty("skills");

		const old = await createOldDb("existing");
		migrate(old.url);
		const oldGeneral = await definitionOf(old, "general");
		expect(oldGeneral.toolPolicy).toEqual({
			builtin: "all",
			mcp: "all",
			skills: [],
			personal: false,
		});
		expect(oldGeneral).not.toHaveProperty("tools");
		expect(oldGeneral).not.toHaveProperty("skills");
		expect(oldGeneral).not.toHaveProperty("missingSkills");
	}, 60_000);

	it("upgrades legacy definitions, offline and missing references, Workspace subsets and history without widening access", async () => {
		const old = await createOldDb("upgrade", async (db) => {
			await db.query(
				`insert into skill (name, enabled) values ('pdf', true), ('doc', false)`,
			);
			const [pdf] = await db.query<{ id: number }>(
				`insert into skill_version
				 (skill_name, number, description, disable_model_invocation)
				 values ('pdf', 1, 'PDFs', false) returning id`,
			);
			const [doc] = await db.query<{ id: number }>(
				`insert into skill_version
				 (skill_name, number, description, disable_model_invocation)
				 values ('doc', 1, 'Docs', true) returning id`,
			);
			await db.query(
				`insert into skill_file (version_id, path, content) values ($1, 'SKILL.md', $2)`,
				[pdf.id, Buffer.from("---\nname: pdf\n---\nPDF steps.")],
			);
			await db.query(
				`update skill set current_version_id = $1 where name = 'pdf'`,
				[pdf.id],
			);
			await db.query(
				`update skill set current_version_id = $1 where name = 'doc'`,
				[doc.id],
			);
			const addAgent = (id: string, definition: Record<string, unknown>) =>
				db.query(`insert into agent (id, definition) values ($1, $2::jsonb)`, [
					id,
					JSON.stringify(definition),
				]);
			await addAgent("empty", {
				name: "Empty",
				description: "d",
				instructions: "",
				tools: [],
				skills: [],
				pickable: true,
				default: false,
			});
			await addAgent("offline", {
				name: "Offline",
				description: "d",
				instructions: "",
				tools: ["search", "mcp:offline"],
				skills: ["doc", "pdf", "gone"],
				pickable: true,
				default: false,
			});
			await addAgent("inherit", {
				name: "Inherit",
				description: "d",
				instructions: "",
				model: "faux/faux-1",
				thinking: "high",
				pickable: false,
				default: false,
			});
			const [workspace] = await db.query<{ id: string }>(
				`insert into workspace (name) values ('Paper') returning id`,
			);
			const addConfig = (agentId: string, allowed: string[] | null) =>
				db.query(
					`insert into workspace_agent_config
					 (workspace_id, agent_id, allowed_skill_ids, updated_by_user_id)
					 values ($1, $2, $3::jsonb, 'owner')`,
					[
						workspace.id,
						agentId,
						allowed === null ? null : JSON.stringify(allowed),
					],
				);
			await addConfig("inherit", null);
			await addConfig("empty", []);
			await addConfig("offline", ["pdf", "doc"]);
			await addConfig("missing-sub", ["pdf", "gone"]);
			const [conversation] = await db.query<{ id: string }>(
				`insert into conversation (user_id) values ('u1') returning id`,
			);
			await db.query(
				`insert into message (conversation_id, message, model, thinking_level)
				 values ($1, $2::jsonb, 'faux/faux-1', 'low')`,
				[
					conversation.id,
					JSON.stringify({
						role: "user",
						content:
							'<skill name="pdf" location="/workspace/.skills/pdf/SKILL.md">\nReferences are relative to /workspace/.skills/pdf.\n\nPDF steps.\n</skill>\n\nuse it',
						timestamp: 1,
					}),
				],
			);
		});
		migrate(old.url);

		const skills = await old.query<{ id: string; name: string }>(
			`select id, name from skill order by name`,
		);
		const pdf = skills.find((s) => s.name === "pdf")!;
		const doc = skills.find((s) => s.name === "doc")!;
		expect(skills.every((s) => s.name !== "gone")).toBe(true);

		const agents = Object.fromEntries(
			(
				await old.query<{ id: string; definition: Record<string, unknown> }>(
					`select id, definition from agent order by id`,
				)
			).map((r) => [r.id, r.definition]),
		);
		expect(agents.general).toMatchObject({
			name: "General",
			toolPolicy: { builtin: "all", mcp: "all", skills: [], personal: false },
		});
		expect(agents.empty).toMatchObject({
			name: "Empty",
			toolPolicy: { builtin: [], mcp: [], skills: [], personal: false },
		});
		expect(agents.offline).toMatchObject({
			name: "Offline",
			toolPolicy: {
				builtin: ["search"],
				mcp: ["offline"],
				skills: [doc.id, pdf.id],
				personal: false,
			},
		});
		expect(agents.inherit).toMatchObject({
			name: "Inherit",
			model: "faux/faux-1",
			thinking: "high",
			pickable: false,
			toolPolicy: { builtin: "all", mcp: "all", skills: [], personal: false },
		});
		for (const definition of Object.values(agents)) {
			expect(definition).not.toHaveProperty("tools");
			expect(definition).not.toHaveProperty("skills");
			expect(definition).not.toHaveProperty("missingSkills");
		}

		const configs = Object.fromEntries(
			(
				await old.query<{
					agent_id: string;
					allowed_skill_ids: string[] | null;
				}>(
					`select agent_id, allowed_skill_ids from workspace_agent_config order by agent_id`,
				)
			).map((r) => [r.agent_id, r.allowed_skill_ids]),
		);
		expect(configs).toEqual({
			empty: [],
			inherit: null,
			"missing-sub": [pdf.id],
			offline: [doc.id, pdf.id].sort(),
		});

		// historical messages, version ownership, file bytes and object location stay as they were
		const [message] = await old.query<{ message: { content: string } }>(
			`select message from message`,
		);
		expect(message.message.content).toBe(
			'<skill name="pdf" location="/workspace/.skills/pdf/SKILL.md">\nReferences are relative to /workspace/.skills/pdf.\n\nPDF steps.\n</skill>\n\nuse it',
		);
		const versions = await old.query<{
			skill_name: string;
			skill_id: string;
			number: number;
		}>(
			`select s.name as skill_name, v.skill_id, v.number
			 from skill_version v join skill s on s.id = v.skill_id order by s.name`,
		);
		expect(versions).toEqual([
			{ skill_name: "doc", skill_id: doc.id, number: 1 },
			{ skill_name: "pdf", skill_id: pdf.id, number: 1 },
		]);
		const [file] = await old.query<{ content: Buffer }>(
			`select content from skill_file where path = 'SKILL.md'`,
		);
		expect(file.content.toString()).toBe("---\nname: pdf\n---\nPDF steps.");
		const prefixes = await old.query<{ name: string; object_prefix: string }>(
			`select name, object_prefix from skill order by name`,
		);
		expect(prefixes).toEqual([
			{ name: "doc", object_prefix: "skills/doc/" },
			{ name: "pdf", object_prefix: "skills/pdf/" },
		]);
	}, 60_000);

	it("keeps an explicit Tool Policy and ID subset from 0092 and repeated starts leave admin changes alone", async () => {
		const old = await createOldDb(
			"new-format",
			async (db) => {
				await db.query(
					`insert into skill (name, enabled) values ('pdf', true)`,
				);
				const [pdf] = await db.query<{ id: string }>(
					`select id from skill where name = 'pdf'`,
				);
				await db.query(
					`insert into skill_version
					 (skill_id, skill_name, number, description, disable_model_invocation)
					 values ($1, 'pdf', 1, 'PDFs', false)`,
					[pdf.id],
				);
				const policy = {
					builtin: ["search"],
					mcp: ["github"],
					skills: [pdf.id],
					personal: true,
				};
				await db.query(
					`insert into agent (id, definition) values ('enabled', $1::jsonb)`,
					[
						JSON.stringify({
							name: "Enabled",
							description: "d",
							instructions: "",
							toolPolicy: policy,
							pickable: true,
							default: false,
						}),
					],
				);
				const [workspace] = await db.query<{ id: string }>(
					`insert into workspace (name) values ('Paper') returning id`,
				);
				const deleted = "10000000-0000-4000-8000-000000000099";
				await db.query(
					`insert into workspace_agent_config
					 (workspace_id, agent_id, allowed_skill_ids, updated_by_user_id)
					 values ($1, 'enabled', $2::jsonb, 'owner')`,
					[workspace.id, JSON.stringify([deleted, pdf.id])],
				);
			},
			"0092_",
		);
		migrate(old.url);
		const before = await old.query<{
			id: string;
			definition: Record<string, unknown>;
		}>(`select id, definition from agent where id = 'enabled'`);
		expect(before[0].definition.toolPolicy).toEqual({
			builtin: ["search"],
			mcp: ["github"],
			skills: [
				(
					await old.query<{ id: string }>(
						`select id from skill where name = 'pdf'`,
					)
				)[0].id,
			],
			personal: true,
		});
		const deleted = "10000000-0000-4000-8000-000000000099";
		const [config] = await old.query<{ allowed_skill_ids: string[] }>(
			`select allowed_skill_ids from workspace_agent_config where agent_id = 'enabled'`,
		);
		expect(config.allowed_skill_ids).toEqual(
			[
				deleted,
				(
					await old.query<{ id: string }>(
						`select id from skill where name = 'pdf'`,
					)
				)[0].id,
			].sort(),
		);

		// an Admin turns the Agent's Personal Tools off, and another start does not undo it
		await old.query(
			`update agent
			 set definition = jsonb_set(definition, '{toolPolicy,personal}', 'false'::jsonb)
			 where id = 'enabled'`,
		);
		migrate(old.url);
		const after = await old.query<{
			definition: { toolPolicy: { personal: boolean } };
		}>(`select definition from agent where id = 'enabled'`);
		expect(after[0].definition.toolPolicy.personal).toBe(false);

		// the same on a fresh install: enabling or disabling later stays as the Admin left it
		const fresh = await createDb("repeat");
		migrate(fresh.url);
		await fresh.query(
			`update agent
			 set definition = jsonb_set(definition, '{toolPolicy,personal}', 'false'::jsonb)
			 where id = 'general'`,
		);
		migrate(fresh.url);
		expect(await definitionOf(fresh, "general")).toMatchObject({
			toolPolicy: { personal: false },
		});
	}, 60_000);

	it("refuses a definition mixing old and new forms without changing any data", async () => {
		const old = await createOldDb("conflict", async (db) => {
			await db.query(`insert into skill (name, enabled) values ('pdf', true)`);
			const [version] = await db.query<{ id: number }>(
				`insert into skill_version
				 (skill_name, number, description, disable_model_invocation)
				 values ('pdf', 1, 'PDFs', false) returning id`,
			);
			await db.query(
				`update skill set current_version_id = $1 where name = 'pdf'`,
				[version.id],
			);
			await db.query(
				`insert into agent (id, definition) values ('mixed', $1::jsonb)`,
				[
					JSON.stringify({
						name: "Mixed",
						description: "d",
						instructions: "",
						tools: ["search"],
						toolPolicy: {
							builtin: "all",
							mcp: "all",
							skills: [],
							personal: true,
						},
						pickable: true,
						default: false,
					}),
				],
			);
			const [workspace] = await db.query<{ id: string }>(
				`insert into workspace (name) values ('Paper') returning id`,
			);
			await db.query(
				`insert into workspace_agent_config
				 (workspace_id, agent_id, allowed_skill_ids, updated_by_user_id)
				 values ($1, 'mixed', '["pdf"]'::jsonb, 'owner')`,
				[workspace.id],
			);
		});
		expect(() => migrate(old.url)).toThrow();
		// the failed migration rolled back whole: the old definition, Workspace subset and version table remain
		const [agent] = await old.query<{ definition: Record<string, unknown> }>(
			`select definition from agent where id = 'mixed'`,
		);
		expect(agent.definition.tools).toEqual(["search"]);
		expect(agent.definition.toolPolicy).toEqual({
			builtin: "all",
			mcp: "all",
			skills: [],
			personal: true,
		});
		const [config] = await old.query<{ allowed_skill_ids: string[] }>(
			`select allowed_skill_ids from workspace_agent_config where agent_id = 'mixed'`,
		);
		expect(config.allowed_skill_ids).toEqual(["pdf"]);
		const columns = await old.query<{ column_name: string }>(
			`select column_name from information_schema.columns
			 where table_schema = 'public' and table_name = 'skill_version'`,
		);
		expect(columns.map((c) => c.column_name)).toContain("skill_name");
	}, 60_000);

	it("keeps platform Skill names unique while reserving name uniqueness per owner", async () => {
		const db = await createDb("constraints");
		migrate(db.url);
		const insertSkill = (name: string, owner: string | null) =>
			db.query<{ id: string }>(
				`insert into skill (name, owner_id) values ($1, $2) returning id`,
				[name, owner],
			);
		await insertSkill("pdf", null);
		await expect(insertSkill("pdf", null)).rejects.toThrow();
		await insertSkill("pdf", "alice");
		await expect(insertSkill("pdf", "alice")).rejects.toThrow();
		await insertSkill("pdf", "bob");

		const [pdf] = await db.query<{ id: string }>(
			`select id from skill where name = 'pdf' and owner_id is null`,
		);
		const addVersion = (number: number) =>
			db.query(
				`insert into skill_version
				 (skill_id, number, description, disable_model_invocation)
				 values ($1, $2, 'd', false)`,
				[pdf.id, number],
			);
		await addVersion(1);
		await expect(addVersion(1)).rejects.toThrow();

		const columns = await db.query<{ column_name: string }>(
			`select column_name from information_schema.columns
			 where table_schema = 'public' and table_name = 'skill_version'`,
		);
		expect(columns.map((c) => c.column_name)).not.toContain("skill_name");
		const triggers = await db.query<{ tgname: string }>(
			`select tgname from pg_trigger
			 where tgrelid = 'skill_version'::regclass and not tgisinternal`,
		);
		expect(triggers).toEqual([]);
		const functions = await db.query<{ proname: string }>(
			`select proname from pg_proc where proname = 'skill_version_identity'`,
		);
		expect(functions).toEqual([]);
		const fks = await db.query<{
			conname: string;
			pg_get_constraintdef: string;
		}>(
			`select conname, pg_get_constraintdef(oid) as pg_get_constraintdef
			 from pg_constraint where conrelid = 'skill_version'::regclass and contype = 'f'`,
		);
		expect(fks.map((f) => f.conname)).toEqual([
			"skill_version_skill_id_skill_id_fk",
		]);
	}, 60_000);
});
