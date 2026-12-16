import { db } from "@orqestra/db";
import {
	conversation,
	type FileKind,
	type FileOrigin,
	libraryFile,
	workspace,
} from "@orqestra/db/schema";
import type { ObjectStore } from "@orqestra/db/store";
import {
	getWorkspace,
	readableWorkspace,
	writableWorkspace,
} from "@orqestra/workspaces";
import { and, desc, eq, isNull, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

/** A File as the Library lists it. */
export type ListedFile = {
	id: string;
	name: string;
	size: number;
	kind: FileKind;
	origin: FileOrigin;
	createdAt: Date;
	/** The top-level Conversation it came from; a Subagent's is its root. Null once that is deleted. */
	conversation: { id: string; title: string | null } | null;
};

export type ListFilesQuery = {
	/** Matches the name, case-insensitively. */
	q?: string;
	origin?: FileOrigin;
	kind?: FileKind;
	cursor?: string;
	limit?: number;
	/** The Workspace whose Library to list; without it, the User's own personal Files. */
	workspaceId?: string;
};

const MAX_LIMIT = 100;

/** `q` with ILIKE's wildcards escaped, so they match themselves. */
const escapeLike = (q: string) => q.replace(/[\\%_]/g, "\\$&");

/** The next page's place, `(created_at, id)` of its last File as Postgres wrote it, kept opaque. */
function encodeCursor(file: { at: string; id: string }) {
	return Buffer.from(JSON.stringify(file)).toString("base64url");
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A `timestamp` text Postgres accepts: microseconds and no time zone. */
const AT = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})(?:\.\d{1,6})?$/;

/** Whether `text` is a real date and time in years 0001-9999, rather than one Postgres would reject. */
function validAt(text: string) {
	const match = AT.exec(text);
	if (!match) return false;
	const [year, month, day, hour, minute, second] = match.slice(1).map(Number);
	if (year < 1 || month < 1 || month > 12) return false;
	const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
	const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
	return (
		day >= 1 &&
		day <= days[month - 1] &&
		hour <= 23 &&
		minute <= 59 &&
		second <= 59
	);
}

function decodeCursor(cursor: string | undefined) {
	if (!cursor) return undefined;
	try {
		const parsed: unknown = JSON.parse(
			Buffer.from(cursor, "base64url").toString(),
		);
		if (typeof parsed !== "object" || parsed === null) return undefined;
		const { at, id } = parsed as { at?: unknown; id?: unknown };
		return typeof at === "string" &&
			typeof id === "string" &&
			UUID.test(id) &&
			validAt(at)
			? { at, id }
			: undefined;
	} catch {
		return undefined;
	}
}

/**
 * A Library, newest first, optionally searched by name and filtered by origin and kind: a Workspace's, which every
 * Collaborator may read, or else the User's personal one. Undefined when the User is not a Collaborator of the Workspace.
 * An opaque `next` cursor lists the page after `limit` (50 by default, 100 at most).
 */
export async function listFiles(
	userId: string,
	query: ListFilesQuery = {},
): Promise<{ files: ListedFile[]; next?: string } | undefined> {
	const { workspaceId } = query;
	// the Workspace must be one the User may read; the same predicate decides it as lists its Conversations
	if (workspaceId) {
		const [readable] = await db
			.select({ id: workspace.id })
			.from(workspace)
			.where(readableWorkspace("user", userId, workspace.id));
		if (!readable) return undefined;
	}
	const limit = Math.min(Math.max(query.limit ?? 50, 1), MAX_LIMIT);
	const cursor = decodeCursor(query.cursor);
	// the top-level Conversation the File came from, a Subagent's root
	const source = alias(conversation, "source");
	const root = alias(conversation, "root");
	const where = and(
		eq(libraryFile.scope, "library"),
		// a Workspace's Library is its own; a personal one is the User's Files with no Workspace
		workspaceId
			? eq(libraryFile.workspaceId, workspaceId)
			: and(eq(libraryFile.userId, userId), isNull(libraryFile.workspaceId)),
		query.q
			? sql`${libraryFile.name} ilike ${`%${escapeLike(query.q.slice(0, 100))}%`}`
			: undefined,
		query.origin ? eq(libraryFile.origin, query.origin) : undefined,
		query.kind ? eq(libraryFile.kind, query.kind) : undefined,
		cursor
			? sql`(${libraryFile.createdAt}, ${libraryFile.id}) < (${cursor.at}::timestamp, ${cursor.id}::uuid)`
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
			// a fixed format independent of the session's DateStyle, keeping the microseconds a JS Date would drop
			cursorAt: sql<string>`to_char(${libraryFile.createdAt}, 'YYYY-MM-DD HH24:MI:SS.US')`,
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
	const files = page.map((row) => ({
		id: row.id,
		name: row.name,
		size: row.size,
		kind: row.kind,
		origin: row.origin,
		createdAt: row.createdAt,
		conversation:
			row.conversationId === null
				? null
				: { id: row.conversationId, title: row.conversationTitle ?? null },
	}));
	const last = page.at(-1);
	return {
		files,
		next:
			rows.length > limit && last
				? encodeCursor({ at: last.cursorAt, id: last.id })
				: undefined,
	};
}

/** A Library File of the User, streamed from object storage; undefined when it is not theirs or not `library`. */
export async function openLibraryFile(
	store: ObjectStore,
	userId: string,
	id: string,
): Promise<
	| {
			name: string;
			size: number;
			kind: FileKind;
			body: ReadableStream<Uint8Array>;
	  }
	| undefined
> {
	const row = await db.query.libraryFile.findFirst({
		where: and(
			eq(libraryFile.id, id),
			eq(libraryFile.scope, "library"),
			// a personal File belongs to its User; a Workspace File to any of its Collaborators
			or(
				and(eq(libraryFile.userId, userId), isNull(libraryFile.workspaceId)),
				readableWorkspace("user", userId, libraryFile.workspaceId),
			),
		),
	});
	if (!row) return undefined;
	const object = await store.get(row.key);
	return object
		? {
				name: row.name,
				size: row.size,
				// the generated CASE always yields one
				kind: row.kind as FileKind,
				body: object.body,
			}
		: undefined;
}

/**
 * Deletes a Library File: its object first, so a failed storage delete keeps the row; then the row, which takes every
 * Attachment showing it. A personal File is the User's alone; a Workspace File needs an Owner or Editor of an active
 * Workspace, a Viewer getting `forbidden` and an archived Workspace `archived`. `not_found` for a non-member or a non-library File.
 */
export async function deleteLibraryFile(
	store: ObjectStore,
	userId: string,
	id: string,
): Promise<
	"deleted" | "not_found" | "storage_failed" | "forbidden" | "archived"
> {
	const row = await db.query.libraryFile.findFirst({
		where: and(eq(libraryFile.id, id), eq(libraryFile.scope, "library")),
		columns: { key: true, userId: true, workspaceId: true },
	});
	if (!row) return "not_found";
	if (row.workspaceId) {
		// an Owner or Editor of an active Workspace may delete; the one predicate decides it
		const [writable] = await db
			.select({ id: workspace.id })
			.from(workspace)
			.where(
				and(
					eq(workspace.id, row.workspaceId),
					writableWorkspace("user", userId, workspace.id),
				),
			);
		if (!writable) {
			// then the Workspace itself only says whether it is a Viewer's (403) or archived (409)
			const viewed = await getWorkspace(userId, row.workspaceId);
			if (!viewed) return "not_found";
			if (viewed.state !== "active") return "archived";
			return "forbidden";
		}
	} else if (row.userId !== userId) return "not_found";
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
