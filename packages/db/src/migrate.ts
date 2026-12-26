import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";

const migrationsFolder = resolve(import.meta.dirname, "..", "drizzle");

/** Whether the database holds no relations yet, so it is provably a fresh install. */
async function isEmpty(database: ReturnType<typeof drizzle>) {
	const result = await database.execute<{ one: number }>(sql`
		select 1 as one
		from pg_catalog.pg_class c
		join pg_catalog.pg_namespace n on n.oid = c.relnamespace
		where n.nspname not in ('pg_catalog', 'information_schema')
		  and n.nspname not like 'pg_toast%'
		  and c.relkind in ('r', 'p', 'v', 'm', 'S', 'f')
		limit 1`);
	return result.rows.length === 0;
}

/**
 * Applies pending migrations. A provably empty database is marked as a fresh install for the cutover migration, which
 * enables Personal Tools on its default general Agent; anything else stays conservative.
 */
export async function migrateDatabase(
	databaseUrl = process.env.DATABASE_URL,
	folder = migrationsFolder,
) {
	if (!databaseUrl) throw new Error("DATABASE_URL is not set");
	// one connection, so the session setting reaches the migration's transaction
	const pool = new Pool({ connectionString: databaseUrl, max: 1 });
	const db = drizzle(pool);
	try {
		if (await isEmpty(db))
			await db.execute(
				sql`select set_config('orqestra.fresh_install', 'on', false)`,
			);
		await migrate(db, { migrationsFolder: folder });
	} finally {
		await pool.end();
	}
}

if (
	process.argv[1] &&
	pathToFileURL(resolve(process.argv[1])).href ===
		pathToFileURL(resolve(fileURLToPath(import.meta.url))).href
) {
	await migrateDatabase();
}
