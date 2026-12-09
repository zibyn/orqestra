import { db } from "@orqestra/db";
import { conversation, type FileKind, libraryFile } from "@orqestra/db/schema";
import type { ObjectStore } from "@orqestra/db/store";
import { and, desc, eq, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

/** A File as the Library lists it. */
export type ListedFile = {
	id: string;
	name: string;
	size: number;
	kind: FileKind;
	origin: "upload" | "agent";
	createdAt: Date;
	/** The top-level Conversation it came from; a Subagent's is its root. Null once that is deleted. */
	conversation: { id: string; title: string | null } | null;
};

export type ListFilesQuery = {
	/** Matches the name, case-insensitively. */
	q?: string;
	origin?: string;
	kind?: string;
	cursor?: string;
	limit?: number;
};

const MAX_LIMIT = 100;

/** `q` with ILIKE's wildcards escaped, so they match themselves. */
const escapeLike = (q: string) => q.replace(/[\\%_]/g, "\\$&");

/** The next page's place, `(created_at, id)` of its last File, kept opaque. */
function encodeCursor(file: { createdAt: Date; id: string }) {
	return Buffer.from(
		JSON.stringify([file.createdAt.toISOString(), file.id]),
	).toString("base64url");
}

function decodeCursor(cursor: string | undefined) {
	if (!cursor) return undefined;
	try {
		const [createdAt, id] = JSON.parse(
			Buffer.from(cursor, "base64url").toString(),
		);
		const at = new Date(createdAt);
		return typeof id === "string" && !Number.isNaN(at.valueOf())
			? { createdAt: at, id }
			: undefined;
	} catch {
		return undefined;
	}
}

/**
 * The User's Library, newest first, optionally searched by name and filtered by origin and kind.
 * An opaque `next` cursor lists the page after `limit` (50 by default, 100 at most).
 */
export async function listFiles(
	userId: string,
	query: ListFilesQuery = {},
): Promise<{ files: ListedFile[]; next?: string }> {
	const limit = Math.min(Math.max(query.limit ?? 50, 1), MAX_LIMIT);
	const cursor = decodeCursor(query.cursor);
	// the top-level Conversation the File came from, a Subagent's root
	const source = alias(conversation, "source");
	const root = alias(conversation, "root");
	const where = and(
		eq(libraryFile.scope, "library"),
		eq(libraryFile.userId, userId),
		query.q
			? sql`${libraryFile.name} ilike ${`%${escapeLike(query.q.slice(0, 100))}%`}`
			: undefined,
		query.origin
			? eq(libraryFile.origin, query.origin as "upload" | "agent")
			: undefined,
		query.kind ? eq(libraryFile.kind, query.kind as FileKind) : undefined,
		cursor
			? sql`(${libraryFile.createdAt}, ${libraryFile.id}) < (${cursor.createdAt}, ${cursor.id}::uuid)`
			: undefined,
	);
	const rows = await db
		.select({
			id: libraryFile.id,
			name: libraryFile.name,
			size: libraryFile.size,
			kind: sql<FileKind>`${libraryFile.kind}`,
			origin: libraryFile.origin,
			createdAt: libraryFile.createdAt,
			conversationId: root.id,
			conversationTitle: root.title,
		})
		.from(libraryFile)
		.leftJoin(source, eq(source.id, libraryFile.sourceConversationId))
		.leftJoin(root, eq(root.id, source.rootId))
		.where(where)
		.orderBy(desc(libraryFile.createdAt), desc(libraryFile.id))
		.limit(limit + 1);
	const page = rows.slice(0, limit);
	const files = page.map(({ conversationId, conversationTitle, ...file }) => ({
		...file,
		conversation:
			conversationId === null
				? null
				: { id: conversationId, title: conversationTitle ?? null },
	}));
	const last = page.at(-1);
	return {
		files,
		next: rows.length > limit && last ? encodeCursor(last) : undefined,
	};
}

/** A Library File of the User, streamed from object storage; undefined when it is not theirs or not `library`. */
export async function openLibraryFile(
	store: ObjectStore,
	userId: string,
	id: string,
): Promise<
	{ name: string; size: number; body: ReadableStream<Uint8Array> } | undefined
> {
	const row = await db.query.libraryFile.findFirst({
		where: and(
			eq(libraryFile.id, id),
			eq(libraryFile.userId, userId),
			eq(libraryFile.scope, "library"),
		),
	});
	const object = row && (await store.get(row.key));
	return object
		? { name: row.name, size: row.size, body: object.body }
		: undefined;
}

/**
 * Deletes a Library File of the User: its object first, so a failed storage delete keeps the row; then the row, which
 * takes every Attachment showing it. `not_found` for another User's or a non-library File.
 */
export async function deleteLibraryFile(
	store: ObjectStore,
	userId: string,
	id: string,
): Promise<"deleted" | "not_found" | "storage_failed"> {
	const row = await db.query.libraryFile.findFirst({
		where: and(
			eq(libraryFile.id, id),
			eq(libraryFile.userId, userId),
			eq(libraryFile.scope, "library"),
		),
		columns: { key: true },
	});
	if (!row) return "not_found";
	try {
		await store.delete(row.key);
	} catch (error) {
		console.error(
			`Library File ${id} could not be deleted from storage`,
			error,
		);
		return "storage_failed";
	}
	await db.delete(libraryFile).where(eq(libraryFile.id, id));
	return "deleted";
}
