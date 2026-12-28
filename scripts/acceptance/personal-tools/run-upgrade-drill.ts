// Runs the personal-tools upgrade, repeated-start and backup/restore drill on throwaway databases in the
// PostgreSQL server TEST_DATABASE_URL points at. Never touches the configured application database, and never
// prints the connection string. Requires bun, pnpm and (for pg_dump/pg_restore) either host tools or the
// orqestra-pg container (override with PG_CONTAINER). Set MIGRATE_IMAGE to also verify the built migrate image.
// Usage: TEST_DATABASE_URL=... bun scripts/acceptance/personal-tools/run-upgrade-drill.ts
import { spawnSync } from "node:child_process";
import {
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { isDeepStrictEqual } from "node:util";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";

const testUrl = process.env.TEST_DATABASE_URL;
if (!testUrl) {
	console.error("TEST_DATABASE_URL is required");
	process.exit(2);
}
const root = resolve(import.meta.dirname, "..", "..", "..");
const { Client } = createRequire(join(root, "packages", "db", "package.json"))("pg") as {
	Client: new (options: { connectionString: string }) => {
		connect(): Promise<void>;
		end(): Promise<void>;
		query<T extends Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
	};
};
const drizzleDir = join(root, "packages", "db", "drizzle");
const seedSql = readFileSync(join(import.meta.dirname, "legacy-seed.sql"), "utf8");
const verifyScript = join(import.meta.dirname, "verify-legacy.ts");
const adminUrl = new URL(testUrl);
adminUrl.pathname = "/postgres";
const user = decodeURIComponent(new URL(testUrl).username);
const password = decodeURIComponent(new URL(testUrl).password);
const container = process.env.PG_CONTAINER ?? "orqestra-pg";
const cleanupDir = mkdtempSync(join(tmpdir(), "orqestra-pt-drill-"));
const databases: string[] = [];

function check(condition: unknown, message: string): asserts condition {
	if (!condition) throw new Error(`FAILED: ${message}`);
}

async function connect(connectionString: string) {
	const client = new Client({ connectionString });
	await client.connect();
	return client;
}
function urlFor(dbName: string) {
	const url = new URL(testUrl as string);
	url.pathname = `/${dbName}`;
	return url.toString();
}
async function createDb(label: string) {
	const name = `orqestra_pt_drill_${label}_${process.pid}_${Date.now()}`.toLowerCase();
	const admin = await connect(adminUrl.toString());
	try {
		await admin.query(`create database "${name}"`);
	} finally {
		await admin.end();
	}
	databases.push(name);
	return { name, url: urlFor(name) };
}
async function dropDb(name: string) {
	const admin = await connect(adminUrl.toString());
	try {
		await admin.query(`drop database if exists "${name}" with (force)`);
	} finally {
		await admin.end();
	}
}

function migrationFiles() {
	return readdirSync(drizzleDir)
		.filter((name) => /^\d{4}_.+\.sql$/.test(name))
		.sort();
}

async function createOldDb(label: string) {
	const db = await createDb(label);
	const client = await connect(db.url);
	try {
		const files = migrationFiles();
		const baseline = files.findIndex((name) => name.startsWith("0091_"));
		check(baseline >= 0, "0091 migration is missing");
		for (const file of files.slice(0, baseline + 1)) {
			const sql = readFileSync(join(drizzleDir, file), "utf8");
			for (const statement of sql.split("--> statement-breakpoint")) {
				if (statement.trim()) await client.query(statement);
			}
		}
		const journal = JSON.parse(
			readFileSync(join(drizzleDir, "meta", "_journal.json"), "utf8"),
		) as { entries: { tag: string; when: number }[] };
		const entry = journal.entries.find((e) => e.tag.startsWith("0091_"));
		check(entry, "journal has no 0091 entry");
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
		await client.query(seedSql);
	} finally {
		await client.end();
	}
	return db;
}

function run(command: string, args: string[], options: { env?: NodeJS.ProcessEnv; input?: string; quiet?: boolean } = {}) {
	const result = spawnSync(command, args, {
		cwd: root,
		env: { ...process.env, ...options.env },
		encoding: "utf8",
		input: options.input,
		maxBuffer: 32 * 1024 * 1024,
	});
	if (result.status !== 0) {
		throw new Error(
			`${command} ${args.join(" ")} failed (${result.status}):\n${result.stdout ?? ""}\n${result.stderr ?? ""}`,
		);
	}
	if (!options.quiet) {
		const lines = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim();
		if (lines) console.log(`${command} ${args[0] ?? ""}: ${lines.split("\n").slice(-4).join(" | ")}`);
	}
	return result.stdout ?? "";
}

function migratePnpm(url: string) {
	run("pnpm", ["db:migrate"], { env: { DATABASE_URL: url }, quiet: true });
}
function migrateContainer(url: string, image: string) {
	const host = new URL(url).hostname;
	check(
		host === "localhost" || host === "127.0.0.1",
		"container migrate drill expects a loopback TEST_DATABASE_URL host",
	);
	run(
		"docker",
		[
			"run",
			"--rm",
			"--network",
			"host",
			"-e",
			`DATABASE_URL=${url}`,
			image,
		],
		{ quiet: true },
	);
}

function hostTool(name: string) {
	return spawnSync("sh", ["-c", `command -v ${name}`], { encoding: "utf8" }).status === 0;
}

function dumpDb(dbName: string, file: string) {
	const result = hostTool("pg_dump")
		? spawnSync("pg_dump", ["-Fc", "--dbname", urlFor(dbName)], {
				env: { ...process.env, PGPASSWORD: password },
				maxBuffer: 256 * 1024 * 1024,
			})
		: spawnSync(
				"docker",
				["exec", container, "pg_dump", "-U", user, "-Fc", "-d", dbName],
				{ maxBuffer: 256 * 1024 * 1024 },
			);
	check(result.status === 0, `pg_dump failed: ${result.stderr?.toString()}`);
	check(
		Buffer.isBuffer(result.stdout) && result.stdout.length > 0,
		"pg_dump wrote no bytes",
	);
	writeFileSync(file, result.stdout);
}
function restoreDb(dbName: string, file: string) {
	const input = readFileSync(file);
	const result = hostTool("pg_restore")
		? spawnSync(
				"pg_restore",
				["--no-owner", "--no-acl", "-d", urlFor(dbName)],
				{
					env: { ...process.env, PGPASSWORD: password },
					input,
					maxBuffer: 16 * 1024 * 1024,
				},
			)
		: spawnSync(
				"docker",
				[
					"exec",
					"-i",
					container,
					"pg_restore",
					"-U",
					user,
					"-d",
					dbName,
					"--no-owner",
					"--no-acl",
				],
				{ input, maxBuffer: 16 * 1024 * 1024 },
			);
	check(result.status === 0, `pg_restore failed: ${result.stderr?.toString()}`);
}

function verify(url: string, mode: "pre" | "post") {
	const result = spawnSync("bun", [verifyScript, url, mode], {
		cwd: root,
		encoding: "utf8",
		maxBuffer: 16 * 1024 * 1024,
	});
	if (result.status !== 0) {
		throw new Error(`verify-legacy ${mode} failed:\n${result.stdout}\n${result.stderr}`);
	}
	return JSON.parse(result.stdout);
}

async function checkFresh(url: string, label: string) {
	const client = await connect(url);
	try {
		const [general] = (
			await client.query<{ definition: { toolPolicy?: Record<string, unknown>; tools?: unknown; skills?: unknown } }>(
				`select definition from agent where id = 'general'`,
			)
		).rows;
		check(
			Boolean(general) &&
				isDeepStrictEqual(general.definition.toolPolicy, {
					builtin: "all",
					mcp: "all",
					skills: [],
					personal: true,
				}) &&
				!("tools" in general.definition) &&
				!("skills" in general.definition),
			`${label}: fresh general definition is wrong`,
		);
		const migrations = (
			await client.query<{ count: string }>(
				`select count(*) as count from drizzle.__drizzle_migrations`,
			)
		).rows[0];
		check(Number(migrations.count) >= 2, `${label}: migrations were not recorded`);
		const latest = migrationFiles().at(-1)?.replace(/\.sql$/, "");
		const [hasApproval] = (
			await client.query<{ exists: boolean }>(
				`select exists(select 1 from information_schema.tables
				 where table_schema = 'public' and table_name = 'personal_mcp_approval') as exists`,
			)
		).rows;
		check(hasApproval.exists, `${label}: latest personal MCP approval table missing (${latest})`);
	} finally {
		await client.end();
	}
}

async function adminRoundTrip(url: string, expectedPersonal: boolean) {
	const client = await connect(url);
	try {
		await client.query(
			`update agent set definition = jsonb_set(definition, '{toolPolicy,personal}', $1::jsonb)
			 where id = 'general'`,
			[JSON.stringify(expectedPersonal)],
		);
	} finally {
		const verifyClient = await connect(url);
		try {
			const [row] = (
				await verifyClient.query<{ definition: { toolPolicy: { personal: boolean } } }>(
					`select definition from agent where id = 'general'`,
				)
			).rows;
			check(row.definition.toolPolicy.personal === expectedPersonal, "admin change was not saved");
		} finally {
			await verifyClient.end();
		}
		await client.end();
	}
}

async function readGeneralPersonal(url: string) {
	const client = await connect(url);
	try {
		const [row] = (
			await client.query<{ definition: { toolPolicy: { personal: boolean } } }>(
				`select definition from agent where id = 'general'`,
			)
		).rows;
		return row.definition.toolPolicy.personal;
	} finally {
		await client.end();
	}
}

async function sameNameCheck(url: string) {
	const client = await connect(url);
	try {
		await client.query(`begin`);
		try {
			const platform = (
				await client.query<{ id: string }>(
					`select id from skill where name = 'weekly-report' and owner_id is null`,
				)
			).rows[0];
			const alice = (
				await client.query<{ id: string }>(
					`insert into skill (name, owner_id) values ('weekly-report', 'alice') returning id`,
				)
			).rows[0];
			const bob = (
				await client.query<{ id: string }>(
					`insert into skill (name, owner_id) values ('weekly-report', 'bob') returning id`,
				)
			).rows[0];
			check(platform && alice && bob, "same-name insert failed");
			check(
				new Set([platform.id, alice.id, bob.id]).size === 3,
				"same-name Skills did not get distinct stable IDs",
			);
			await client.query(
				`insert into skill (name, owner_id) values ('weekly-report', 'alice')`,
			).then(
				() => {
					throw new Error("FAILED: duplicate personal Skill name was allowed for alice");
				},
				(error: { code?: string }) => {
					check(error.code === "23505", `unexpected duplicate error: ${JSON.stringify(error)}`);
				},
			);
		} finally {
			await client.query(`rollback`);
		}
	} finally {
		await client.end();
	}
}

const summary: Record<string, unknown> = {};
try {
	// 1. Fresh install through pnpm db:migrate.
	const fresh = await createDb("fresh");
	migratePnpm(fresh.url);
	await checkFresh(fresh.url, "pnpm fresh");
	await adminRoundTrip(fresh.url, false);
	migratePnpm(fresh.url);
	check((await readGeneralPersonal(fresh.url)) === false, "repeated pnpm migrate overwrote admin choice");
	summary.fresh = { ok: true, personal: true, repeatedStartKeepsAdminChange: true };

	// 2. Old 0091 sample, pre-upgrade verification, dump, pnpm upgrade, post-upgrade verification.
	const old = await createOldDb("old");
	const before = verify(old.url, "pre");
	const dumpFile = join(cleanupDir, "legacy-before-personal-tools.dump");
	dumpDb(old.name, dumpFile);
	const dumpList = hostTool("pg_restore")
		? spawnSync("pg_restore", ["-l", dumpFile], {
				env: { ...process.env, PGPASSWORD: password },
				encoding: "utf8",
				maxBuffer: 16 * 1024 * 1024,
			})
		: spawnSync(
				"docker",
				["exec", "-i", container, "pg_restore", "-l"],
				{
					input: readFileSync(dumpFile),
					encoding: "utf8",
					maxBuffer: 16 * 1024 * 1024,
				},
			);
	check(dumpList.status === 0, `pg_restore --list failed: ${dumpList.stderr}`);
	const dumpEntries = (dumpList.stdout.match(/^(?=\S)/gm) ?? []).length;
	check(dumpEntries > 20, "backup listing looks empty");
	migratePnpm(old.url);
	const after = verify(old.url, "post");
	await sameNameCheck(old.url);
	await adminRoundTrip(old.url, true);
	migratePnpm(old.url);
	check((await readGeneralPersonal(old.url)) === true, "repeated migrate overwrote admin-enabled personal tools");
	summary.oldUpgrade = {
		ok: true,
		preChecks: before.checked,
		postChecks: after.checked,
		dumpEntries,
		sameNamePlatformAliceBobDistinct: true,
		repeatedStartKeepsAdminChange: true,
	};

	// 3. Restore the dump into a separate temporary database, verify old bytes/data, then migrate it too.
	const restored = await createDb("restored");
	restoreDb(restored.name, dumpFile);
	const restoredPre = verify(restored.url, "pre");
	migratePnpm(restored.url);
	const restoredPost = verify(restored.url, "post");
	summary.restore = {
		ok: true,
		preChecks: restoredPre.checked,
		postChecks: restoredPost.checked,
	};

	// 4. Built migrate image against an independent empty and old database, when present.
	const image = process.env.MIGRATE_IMAGE ?? "orqestra-personal-tools-verify-migrate";
	const imageExists =
		spawnSync("docker", ["image", "inspect", image], { stdio: "ignore" }).status === 0;
	if (imageExists) {
		const containerFresh = await createDb("cfresh");
		migrateContainer(containerFresh.url, image);
		await checkFresh(containerFresh.url, "container fresh");
		await adminRoundTrip(containerFresh.url, false);
		migrateContainer(containerFresh.url, image);
		check(
			(await readGeneralPersonal(containerFresh.url)) === false,
			"repeated container migrate overwrote admin choice",
		);

		const containerOld = await createOldDb("cold");
		migrateContainer(containerOld.url, image);
		const containerPost = verify(containerOld.url, "post");
		await adminRoundTrip(containerOld.url, true);
		migrateContainer(containerOld.url, image);
		check(
			(await readGeneralPersonal(containerOld.url)) === true,
			"repeated container migrate overwrote admin choice",
		);
		summary.containerMigrate = {
			ok: true,
			image,
			freshPersonal: true,
			oldPostChecks: containerPost.checked,
			repeatedStartKeepsAdminChange: true,
		};
	} else {
		summary.containerMigrate = {
			skipped: true,
			image,
			reason: "migrate image not built; run docker build --target migrate first",
		};
	}

	console.log(JSON.stringify({ ok: true, ...summary }, null, 2));
} catch (error) {
	console.error(JSON.stringify({ ok: false, ...summary, error: (error as Error).message }, null, 2));
	process.exitCode = 1;
} finally {
	for (const name of databases.reverse()) {
		try {
			await dropDb(name);
		} catch (error) {
			console.error(`could not drop ${name}: ${(error as Error).message}`);
		}
	}
	rmSync(cleanupDir, { recursive: true, force: true });
}
