import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Against a temporary database made from TEST_DATABASE_URL's admin connection
const url = process.env.TEST_DATABASE_URL;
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

// A database that has run 0091, holds platform Skills in the old name-keyed shape, then runs the migrations after it
describe.skipIf(!url)("skill identity migration (0091 to latest)", () => {
	const adminUrl = new URL(url as string);
	adminUrl.pathname = "/postgres";
	const database = `orqestra_skill_identity_${process.pid}_${Date.now()}`;
	let client: Client;
	let pdfV1: number;
	let pdfV2: number;
	let docV1: number;
	const mdV1 = Buffer.from("---\nname: pdf\ndescription: v1\n---\nold body\n");
	const script = Buffer.from("print(1)\n");
	const mdV2Hash = "a".repeat(64);
	const logo = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff]);
	const logoHash = "b".repeat(64);
	const docMd = Buffer.from("---\nname: doc\ndescription: d\n---\n");

	beforeAll(async () => {
		const admin = await connect(adminUrl.toString());
		await admin.query(`create database "${database}"`);
		await admin.end();

		const target = new URL(url as string);
		target.pathname = `/${database}`;
		client = await connect(target.toString());

		const files = migrationFiles();
		let baselineIndex = -1;
		for (const [i, name] of files.entries())
			if (name.startsWith("0091_")) baselineIndex = i;
		if (baselineIndex < 0) throw new Error("0091 migration is missing");
		for (const file of files.slice(0, baselineIndex + 1)) {
			await apply(client, file);
		}

		await client.query(
			`insert into skill (name, enabled) values ('pdf', true), ('doc', false)`,
		);
		const version = async (
			skillName: string,
			number: number,
			description: string,
			disableModelInvocation: boolean,
			createdAt: string,
		) =>
			(
				await client.query<{ id: number }>(
					`insert into skill_version
					 (skill_name, number, description, disable_model_invocation, created_at)
					 values ($1, $2, $3, $4, $5::timestamp) returning id`,
					[skillName, number, description, disableModelInvocation, createdAt],
				)
			).rows[0].id;
		pdfV1 = await version("pdf", 1, "v1", false, "2024-01-01T00:00:00Z");
		pdfV2 = await version("pdf", 2, "v2", true, "2024-02-01T00:00:00Z");
		docV1 = await version("doc", 1, "d", false, "2024-03-01T00:00:00Z");
		await client.query(
			`insert into skill_file (version_id, path, content) values ($1, 'SKILL.md', $2), ($1, 'scripts/a.py', $3)`,
			[pdfV1, mdV1, script],
		);
		await client.query(
			`insert into skill_file (version_id, path, sha256, size) values ($1, 'SKILL.md', $2, $3), ($1, 'assets/logo.png', $4, $5)`,
			[pdfV2, mdV2Hash, 34, logoHash, logo.length],
		);
		await client.query(
			`insert into skill_file (version_id, path, content) values ($1, 'SKILL.md', $2)`,
			[docV1, docMd],
		);
		await client.query(
			`update skill set current_version_id = $1 where name = 'pdf'`,
			[pdfV2],
		);
		await client.query(
			`update skill set current_version_id = $1 where name = 'doc'`,
			[docV1],
		);

		for (const file of files.slice(baselineIndex + 1)) {
			await apply(client, file);
		}
	}, 60_000);

	afterAll(async () => {
		await client?.end();
		const admin = await connect(adminUrl.toString());
		await admin.query(`drop database if exists "${database}" with (force)`);
		await admin.end();
	});

	it("upgrades a platform Skill without changing version ownership or the bytes of any version", async () => {
		const { rows: skills } = await client.query<{
			name: string;
			enabled: boolean;
			current_version_id: number;
			id: string;
			object_prefix: string | null;
		}>(
			`select id, name, enabled, current_version_id, object_prefix
			 from skill order by name`,
		);
		expect(skills).toHaveLength(2);
		const pdf = skills.find((s) => s.name === "pdf");
		const doc = skills.find((s) => s.name === "doc");
		expect(pdf).toMatchObject({
			enabled: true,
			current_version_id: pdfV2,
			object_prefix: "skills/pdf/",
		});
		expect(doc).toMatchObject({
			enabled: false,
			current_version_id: docV1,
			object_prefix: "skills/doc/",
		});
		expect(pdf?.id).toBeTruthy();
		expect(doc?.id).toBeTruthy();
		expect(pdf?.id).not.toBe(doc?.id);

		const { rows: versions } = await client.query<{
			id: number;
			skill_id: string;
			number: number;
			description: string;
			disable_model_invocation: boolean;
			created_at: string;
		}>(
			`select id, skill_id, number, description,
			        disable_model_invocation,
			        to_char(created_at, 'YYYY-MM-DD HH24:MI:SS') as created_at
			 from skill_version order by id`,
		);
		expect(versions).toEqual([
			{
				id: pdfV1,
				skill_id: pdf?.id,
				number: 1,
				description: "v1",
				disable_model_invocation: false,
				created_at: "2024-01-01 00:00:00",
			},
			{
				id: pdfV2,
				skill_id: pdf?.id,
				number: 2,
				description: "v2",
				disable_model_invocation: true,
				created_at: "2024-02-01 00:00:00",
			},
			{
				id: docV1,
				skill_id: doc?.id,
				number: 1,
				description: "d",
				disable_model_invocation: false,
				created_at: "2024-03-01 00:00:00",
			},
		]);

		const { rows: files } = await client.query<{
			version_id: number;
			path: string;
			content: Buffer | null;
			sha256: string | null;
			size: number | null;
		}>(
			`select version_id, path, content, sha256, size
			 from skill_file order by version_id, path`,
		);
		expect(files).toEqual([
			{
				version_id: pdfV1,
				path: "SKILL.md",
				content: mdV1,
				sha256: null,
				size: null,
			},
			{
				version_id: pdfV1,
				path: "scripts/a.py",
				content: script,
				sha256: null,
				size: null,
			},
			{
				version_id: pdfV2,
				path: "SKILL.md",
				content: null,
				sha256: mdV2Hash,
				size: 34,
			},
			{
				version_id: pdfV2,
				path: "assets/logo.png",
				content: null,
				sha256: logoHash,
				size: logo.length,
			},
			{
				version_id: docV1,
				path: "SKILL.md",
				content: docMd,
				sha256: null,
				size: null,
			},
		]);
	});

	it("gives each lifecycle of a name its own ID and keeps versions with their Skill", async () => {
		const first = await client.query<{ id: string }>(
			`insert into skill (name) values ('life') returning id`,
		);
		const firstId = first.rows[0].id;
		const v1 = await client.query<{ id: number; skill_id: string }>(
			`insert into skill_version (skill_id, number, description, disable_model_invocation)
			 values ($1, 1, 'old', false) returning id, skill_id`,
			[firstId],
		);
		expect(v1.rows[0].skill_id).toBe(firstId);
		await client.query(
			`update skill set current_version_id = $1 where id = $2`,
			[v1.rows[0].id, firstId],
		);

		await client.query(`delete from skill where id = $1`, [firstId]);
		const second = await client.query<{ id: string }>(
			`insert into skill (name) values ('life') returning id`,
		);
		const secondId = second.rows[0].id;
		expect(secondId).not.toBe(firstId);
		const v2 = await client.query<{ id: number; skill_id: string }>(
			`insert into skill_version (skill_id, number, description, disable_model_invocation)
			 values ($1, 1, 'new', false) returning id, skill_id`,
			[secondId],
		);
		expect(v2.rows[0].skill_id).toBe(secondId);
		await expect(
			client.query(
				`insert into skill_version (skill_id, number, description, disable_model_invocation)
				 values ($1, 2, 'stale', false)`,
				[firstId],
			),
		).rejects.toThrow();
	});
});
