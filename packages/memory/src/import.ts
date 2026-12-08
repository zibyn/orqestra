// Copies every row of the old `memory` table into the Memory Service, once: `bun packages/memory/src/import.ts`
// with MEMORY_URL, MEMORY_SECRET and DATABASE_URL. Run again, it changes nothing already there.
import { db } from "@orqestra/db";
import { memory } from "@orqestra/db/schema";
import {
	type Claims,
	type Memory,
	signToken,
} from "@orqestra/memory-service/contract";
import { asc } from "drizzle-orm";
import type { Fetch } from "./index.ts";

/**
 * What the import did for one User: Memories written, ones the service already had as they are, the paths the service already
 * had with other content (kept as the service has them), and the ones it refused and why.
 */
export type Imported = {
	userId: string;
	imported: number;
	skipped: number;
	differing: string[];
	refused: { path: string; message: string }[];
};

/**
 * Writes each User's rows, oldest first, to the Memory Service at `url` as the User's own (`stated`) writes from the row's
 * Conversation. A path the service already has is left as it is there, the newer: the same is skipped, one that differs is only
 * listed, so a second run makes no change and none overwrites what the Agent or the User wrote since.
 */
export async function importMemories({
	url,
	secret,
	fetch = (request) => globalThis.fetch(request),
}: {
	url: string;
	secret: string;
	fetch?: Fetch;
}): Promise<Imported[]> {
	const base = url.replace(/\/+$/, "");
	/** Sends a manage request as `sub`, from Conversation `conv` when given. */
	const send = async (
		claims: Pick<Claims, "sub" | "conv">,
		method: string,
		path: string,
		body?: unknown,
	) => {
		const token = await signToken(secret, {
			...claims,
			scope: "manage",
			exp: Math.floor(Date.now() / 1000) + 5 * 60,
		});
		return fetch(
			new Request(`${base}${path}`, {
				method,
				headers: {
					authorization: `Bearer ${token}`,
					...(body !== undefined && { "content-type": "application/json" }),
				},
				...(body !== undefined && { body: JSON.stringify(body) }),
			}),
		);
	};
	const failed = async (response: Response) =>
		new Error(
			`The Memory Service answered ${response.status}: ${await response.text()}`,
		);

	const rows = await db
		.select()
		.from(memory)
		.orderBy(asc(memory.userId), asc(memory.updatedAt), asc(memory.id));
	const byUser = new Map<string, typeof rows>();
	for (const row of rows) {
		const list = byUser.get(row.userId);
		if (list) list.push(row);
		else byUser.set(row.userId, [row]);
	}

	const results: Imported[] = [];
	for (const [userId, memories] of byUser) {
		const listed = await send({ sub: userId }, "GET", "/v1/memories");
		if (!listed.ok) throw await failed(listed);
		const existing = new Map(
			((await listed.json()) as { memories: Memory[] }).memories.map((m) => [
				m.path,
				m,
			]),
		);
		const result: Imported = {
			userId,
			imported: 0,
			skipped: 0,
			differing: [],
			refused: [],
		};
		for (const row of memories) {
			const there = existing.get(row.path);
			if (there) {
				if (there.description === row.description && there.body === row.body)
					result.skipped++;
				else result.differing.push(row.path);
				continue;
			}
			const response = await send(
				{
					sub: userId,
					...(row.conversationId && { conv: row.conversationId }),
				},
				"PUT",
				`/v1/memories/${row.path.split("/").map(encodeURIComponent).join("/")}`,
				{ description: row.description, body: row.body, source: "stated" },
			);
			if (response.ok) result.imported++;
			else if (response.status === 422 || response.status === 404)
				result.refused.push({
					path: row.path,
					message: ((await response.json()) as { message: string }).message,
				});
			else throw await failed(response);
		}
		results.push(result);
	}
	return results;
}

if (import.meta.main) {
	const { MEMORY_URL: url, MEMORY_SECRET: secret } = process.env;
	if (!url || !secret || !process.env.DATABASE_URL) {
		console.error("Set MEMORY_URL, MEMORY_SECRET and DATABASE_URL.");
		process.exit(1);
	}
	try {
		const results = await importMemories({ url, secret });
		for (const { userId, imported, skipped, differing, refused } of results) {
			console.log(
				`${userId}: imported ${imported}, skipped ${skipped}${differing.length ? `, kept the service's ${differing.length}` : ""}${refused.length ? `, refused ${refused.length}` : ""}`,
			);
			for (const path of differing)
				console.log(`  ${path}: the service's differs, kept`);
			for (const { path, message } of refused)
				console.log(`  ${path}: ${message}`);
		}
		if (results.length === 0) console.log("No memories to import.");
		process.exitCode = results.some((r) => r.refused.length) ? 1 : 0;
	} finally {
		await db.$client.end();
	}
}
