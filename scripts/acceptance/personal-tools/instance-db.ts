// Creates or drops one throwaway database on the server TEST_DATABASE_URL points at, for the acceptance instance.
// Usage:
//   bun scripts/acceptance/personal-tools/instance-db.ts create <name> <file>  # writes the database URL to a private file
//   bun scripts/acceptance/personal-tools/instance-db.ts drop <name>
import { chmodSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";

const testUrl = process.env.TEST_DATABASE_URL;
const [action, name, file] = process.argv.slice(2);
if (
	!testUrl ||
	!name ||
	!["create", "drop"].includes(action ?? "") ||
	(action === "create" && !file)
) {
	console.error(
		"usage: instance-db.ts create <name> <file> | drop <name> (with TEST_DATABASE_URL)",
	);
	process.exit(2);
}
if (!/^[a-z0-9_]+$/.test(name)) {
	console.error("database name must be lower-case letters, digits and underscores");
	process.exit(2);
}
const root = resolve(import.meta.dirname, "..", "..", "..");
const { Client } = createRequire(join(root, "packages", "db", "package.json"))("pg") as {
	Client: new (options: { connectionString: string }) => {
		connect(): Promise<void>;
		end(): Promise<void>;
		query(sql: string): Promise<unknown>;
	};
};
const adminUrl = new URL(testUrl);
adminUrl.pathname = "/postgres";
const admin = new Client({ connectionString: adminUrl.toString() });
await admin.connect();
try {
	if (action === "create") {
		await admin.query(`create database "${name}"`);
		const target = new URL(testUrl);
		target.pathname = `/${name}`;
		writeFileSync(file as string, target.toString(), { mode: 0o600 });
		chmodSync(file as string, 0o600);
	} else {
		await admin.query(`drop database if exists "${name}" with (force)`);
	}
} finally {
	await admin.end();
}
