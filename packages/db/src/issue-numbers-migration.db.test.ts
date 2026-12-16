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

// A database that has run through 0056, holds Issues without numbers, then runs 0057: the backfill path
describe.skipIf(!url)("issue numbers backfill (0056 to 0057)", () => {
	const adminUrl = new URL(url as string);
	adminUrl.pathname = "/postgres";
	const database = `orqestra_issue_numbers_${process.pid}_${Date.now()}`;
	let client: Client;
	let workspaceA: string;
	let workspaceB: string;
	let workspaceEmpty: string;
	let typeA: string;
	let statusA: string;

	const aEarly = "00000000-0000-0000-0000-000000000009";
	const aMidLow = "00000000-0000-0000-0000-000000000002";
	const aMidHigh = "00000000-0000-0000-0000-000000000008";
	const aLate = "00000000-0000-0000-0000-000000000001";
	const bTieLow = "00000000-0000-0000-0000-000000000004";
	const bTieHigh = "00000000-0000-0000-0000-000000000005";

	beforeAll(async () => {
		const admin = await connect(adminUrl.toString());
		await admin.query(`create database "${database}"`);
		await admin.end();

		const target = new URL(url as string);
		target.pathname = `/${database}`;
		client = await connect(target.toString());

		const files = migrationFiles();
		const numbersIndex = files.findIndex((name) => name.startsWith("0057_"));
		if (numbersIndex < 0)
			throw new Error("0057_wide_doctor_spectrum.sql is missing");
		for (const file of files.slice(0, numbersIndex)) {
			await apply(client, file);
		}

		const seed = async (name: string) => {
			const result = await client.query<{ id: string }>(
				`insert into project (name) values ($1) returning id`,
				[name],
			);
			return result.rows[0].id;
		};
		workspaceEmpty = await seed("Empty");
		workspaceA = await seed("Alpha");
		workspaceB = await seed("Beta");

		const statusType = async (workspaceId: string) => {
			const status = await client.query<{ id: string }>(
				`insert into issue_status (project_id, name, type, position)
				 values ($1, 'Todo', 'todo', 0) returning id`,
				[workspaceId],
			);
			const type = await client.query<{ id: string }>(
				`insert into issue_type (project_id, name, position, is_default)
				 values ($1, 'Task', 0, true) returning id`,
				[workspaceId],
			);
			return { statusId: status.rows[0].id, typeId: type.rows[0].id };
		};
		const alpha = await statusType(workspaceA);
		const beta = await statusType(workspaceB);
		typeA = alpha.typeId;
		statusA = alpha.statusId;

		const addIssue = (
			id: string,
			workspaceId: string,
			typeId: string,
			statusId: string,
			title: string,
			createdAt: string,
		) =>
			client.query(
				`insert into issue
				 (id, project_id, type_id, title, status_id, created_by_kind, created_by_id, created_at, updated_at)
				 values ($1, $2, $3, $4, $5, 'user', 'user-1', $6::timestamptz, $6::timestamptz)`,
				[id, workspaceId, typeId, title, statusId, createdAt],
			);

		// deliberately inserted out of (created_at, id) order, with same-timestamp ties
		await addIssue(
			aLate,
			workspaceA,
			alpha.typeId,
			alpha.statusId,
			"A late",
			"2024-01-03T00:00:00Z",
		);
		await addIssue(
			aMidHigh,
			workspaceA,
			alpha.typeId,
			alpha.statusId,
			"A mid high",
			"2024-01-02T00:00:00Z",
		);
		await addIssue(
			aEarly,
			workspaceA,
			alpha.typeId,
			alpha.statusId,
			"A early",
			"2024-01-01T00:00:00Z",
		);
		await addIssue(
			aMidLow,
			workspaceA,
			alpha.typeId,
			alpha.statusId,
			"A mid low",
			"2024-01-02T00:00:00Z",
		);
		await addIssue(
			bTieHigh,
			workspaceB,
			beta.typeId,
			beta.statusId,
			"B tie high",
			"2024-02-01T00:00:00Z",
		);
		await addIssue(
			bTieLow,
			workspaceB,
			beta.typeId,
			beta.statusId,
			"B tie low",
			"2024-02-01T00:00:00Z",
		);

		for (const file of files.slice(numbersIndex)) {
			await apply(client, file);
		}
	}, 60_000);

	afterAll(async () => {
		await client?.end();
		const admin = await connect(adminUrl.toString());
		await admin.query(`drop database if exists "${database}" with (force)`);
		await admin.end();
	});

	it("assigns numbers per Workspace in (created_at, id) order starting at 1", async () => {
		const rows = await client.query<{
			workspace_id: string;
			id: string;
			number: number;
		}>(`select workspace_id, id, number from issue`);
		const numbers = Object.fromEntries(
			rows.rows.map((row) => [
				row.id,
				{ workspace: row.workspace_id, number: row.number },
			]),
		);
		expect(numbers).toEqual({
			[aEarly]: { workspace: workspaceA, number: 1 },
			[aMidLow]: { workspace: workspaceA, number: 2 },
			[aMidHigh]: { workspace: workspaceA, number: 3 },
			[aLate]: { workspace: workspaceA, number: 4 },
			[bTieLow]: { workspace: workspaceB, number: 1 },
			[bTieHigh]: { workspace: workspaceB, number: 2 },
		});
	});

	it("sets issue_counter to the highest number per Workspace and 0 for an empty Workspace", async () => {
		const rows = await client.query<{ id: string; issue_counter: number }>(
			`select id, issue_counter from workspace`,
		);
		expect(
			Object.fromEntries(rows.rows.map((row) => [row.id, row.issue_counter])),
		).toEqual({
			[workspaceA]: 4,
			[workspaceB]: 2,
			[workspaceEmpty]: 0,
		});
	});

	it("enforces the unique (workspace_id, number) constraint", async () => {
		await expect(
			client.query(
				`insert into issue
				 (workspace_id, number, type_id, title, status_id, created_by_kind, created_by_id)
				 values ($1, 1, $2, 'Duplicate', $3, 'user', 'user-1')`,
				[workspaceA, typeA, statusA],
			),
		).rejects.toMatchObject({ code: "23505" });
	});
});
