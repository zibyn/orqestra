import { db } from "@orqestra/db";
import { attachment, conversation, libraryFile } from "@orqestra/db/schema";
import type { ObjectStore } from "@orqestra/db/store";
import type { orrery as orreryClient } from "@orqestra/integrations/orrery";
import type { SandboxProvider } from "@orqestra/tools";
import { and, eq, inArray, isNull, lt, or } from "drizzle-orm";
import { ConversationError } from "./errors.ts";
import { ensureSandbox } from "./sandbox.ts";
import { MAX_UPLOAD_BYTES } from "./shared.ts";

/** Where attachments go in the Sandbox, relative to /workspace. */
const UPLOADS = "uploads";

export class UploadTooLarge extends Error {
	override name = "UploadTooLarge";
	constructor() {
		super(`The file is over ${MAX_UPLOAD_BYTES / 1024 / 1024} MiB`);
	}
}

/** Where an attachment goes in the Sandbox, relative to /workspace; a Workspace Shares its Sandbox, so each Conversation has its own folder there. */
const uploadRelativePath = (name: string, conversationId?: string) =>
	conversationId
		? `${UPLOADS}/${conversationId}/${name}`
		: `${UPLOADS}/${name}`;

/** The path the Agent reads an attachment at. */
export const uploadPath = (name: string, conversationId?: string) =>
	`/workspace/${uploadRelativePath(name, conversationId)}`;

/** `name` as its stem and extension (with its dot); a leading dot starts no extension. */
function splitName(name: string) {
	const dot = name.lastIndexOf(".");
	return dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
}

/**
 * A file name safe to use as one path segment in the Sandbox: the last segment of what the browser sent,
 * without control characters or leading dots (no `..`, no hidden files), at most 200 bytes, keeping the extension.
 */
export function safeFileName(name: string) {
	let clean = (name.split(/[\\/]/).at(-1) ?? "")
		// biome-ignore lint/suspicious/noControlCharactersInRegex: stripping them is the point
		.replace(/[\u0000-\u001f\u007f]/g, "")
		.trim()
		.replace(/^\.+/, "");
	if (!clean) return "file";
	let [rest, ext] = splitName(clean);
	if (ext.length > 16) [rest, ext] = [clean, ""];
	let stem = [...rest];
	while (Buffer.byteLength(stem.join("") + ext) > 200) stem = stem.slice(0, -1);
	clean = stem.join("") + ext;
	return clean;
}

/** `name`, or `stem (n).ext` with the first n not taken. */
export function freeName(name: string, taken: Set<string>) {
	const [stem, ext] = splitName(name);
	let free = name;
	for (let n = 1; taken.has(free); n++) free = `${stem} (${n})${ext}`;
	return free;
}

/** Bytes of the files a Subagent attached that its Notification quotes, in all, about 5k tokens: a larger file is only named. */
export const MAX_QUOTED_BYTES = 20_000;

/** The database, or one of its transactions. */
type Database = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Whether the top-level Conversation `rootId` is Incognito: a Subagent goes by its root's. */
async function topLevelIncognito(database: Database, rootId: string) {
	const row = await database.query.conversation.findFirst({
		where: eq(conversation.id, rootId),
		columns: { incognito: true },
	});
	return !!row?.incognito;
}

/**
 * Streams one file into object storage, refusing it once it passes MAX_UPLOAD_BYTES, and records it as a File of the User
 * together with its Attachment in the Conversation, which alone is renamed to be unique; returns the Attachment's name and
 * the File's size, with its text when it is UTF-8 text of MAX_QUOTED_BYTES at most. A User's upload is `pending` until sent;
 * an Agent's attach is `library`, or `conversation` when the top-level Conversation is Incognito. A refused or broken file
 * leaves nothing.
 */
export async function storeAttachment(
	store: ObjectStore,
	conv: {
		id: string;
		rootId: string;
		userId: string;
		/** The Workspace it belongs to, which the File inherits; null personally. */
		workspaceId: string | null;
	},
	name: string,
	body: ReadableStream<Uint8Array>,
	{
		signal,
		origin,
	}: {
		signal?: AbortSignal;
		/** Who made it: the User uploading into the Composer, or an Agent attaching it. */
		origin: "upload" | "agent";
	},
) {
	const scope: "pending" | "library" | "conversation" =
		origin === "upload"
			? "pending"
			: (await topLevelIncognito(db, conv.rootId))
				? "conversation"
				: "library";
	const wanted = safeFileName(name);
	const id = crypto.randomUUID();
	// the File owns its object: files/<id>, whatever the Conversation it came from
	const key = `files/${id}`;
	let size = 0;
	const head: Uint8Array[] = [];
	try {
		await store.put(
			key,
			body.pipeThrough(
				new TransformStream<Uint8Array, Uint8Array>({
					transform(chunk, controller) {
						size += chunk.byteLength;
						// a copy: what the store does with the chunk leaves it alone
						if (size <= MAX_QUOTED_BYTES) head.push(chunk.slice());
						if (size > MAX_UPLOAD_BYTES) controller.error(new UploadTooLarge());
						else controller.enqueue(chunk);
					},
				}),
			),
			{ signal },
		);
	} catch (error) {
		// a store may report a failed body as an error of its own
		throw size > MAX_UPLOAD_BYTES ? new UploadTooLarge() : error;
	}
	// the unique (conversation, name) decides between Attachments of one name at once: the loser picks again
	for (;;) {
		try {
			const row = await db.transaction(async (tx) => {
				const taken = await tx
					.select({ name: attachment.name })
					.from(attachment)
					.where(eq(attachment.conversationId, conv.id));
				const chosen = freeName(wanted, new Set(taken.map((t) => t.name)));
				// the File and its Attachment stand or fall together
				// the File keeps the uploaded name; the Attachment alone is renamed to be unique in the Conversation
				await tx.insert(libraryFile).values({
					id,
					userId: conv.userId,
					workspaceId: conv.workspaceId,
					name: wanted,
					size,
					key,
					origin,
					scope,
					sourceConversationId: conv.id,
				});
				const [inserted] = await tx
					.insert(attachment)
					.values({ conversationId: conv.id, fileId: id, name: chosen })
					.onConflictDoNothing()
					.returning({ name: attachment.name });
				// another upload of this name won: roll the File back and pick again
				if (!inserted) throw new NameTaken();
				return inserted;
			});
			return {
				...row,
				size,
				text: size <= MAX_QUOTED_BYTES ? textOf(head) : undefined,
			};
		} catch (error) {
			if (error instanceof NameTaken) continue;
			await store
				.delete(key)
				.catch((deleteError) =>
					console.error(`File ${key} is left in storage`, deleteError),
				);
			throw error;
		}
	}
}

class NameTaken extends Error {
	override name = "NameTaken";
}

/** The chunks' text when they are UTF-8 without a NUL, as a binary file is not. */
function textOf(chunks: Uint8Array[]) {
	try {
		const text = new TextDecoder("utf-8", { fatal: true }).decode(
			Buffer.concat(chunks),
		);
		return text.includes("\0") ? undefined : text;
	} catch {
		return undefined;
	}
}

/** Deletes the objects at `keys`; one storage does not delete is logged and left there. */
export async function deleteKeys(store: ObjectStore, keys: string[]) {
	await Promise.all(
		keys.map((key) =>
			store
				.delete(key)
				.catch((error) =>
					console.error(`Attachment ${key} is left in storage`, error),
				),
		),
	);
}

/**
 * Deletes the Files still `pending` a day before `now`, and `conversation` ones a crash left without a source,
 * rows first, then their objects. One `DELETE` whose condition Postgres rechecks after waiting on a sender's lock,
 * so it never takes a File being sent.
 */
export async function sweepPendingFiles(store: ObjectStore, now = new Date()) {
	const swept = await db
		.delete(libraryFile)
		.where(
			or(
				and(
					eq(libraryFile.scope, "pending"),
					lt(libraryFile.createdAt, new Date(now.getTime() - 24 * 3600_000)),
				),
				and(
					eq(libraryFile.scope, "conversation"),
					isNull(libraryFile.sourceConversationId),
				),
			),
		)
		.returning({ key: libraryFile.key });
	await deleteKeys(
		store,
		swept.map((f) => f.key),
	);
}

/**
 * Sends the Conversation's Attachments `names` (as `upload` returned them) with a user message: in one transaction, locks their
 * Files, promotes a `pending` File to `library` or, in an Incognito Conversation, `conversation`, then, with a Sandbox Provider,
 * copies them into its Sandbox at /workspace/uploads/<name> (or /workspace/uploads/<conversationId>/<name> in a Workspace, whose Sandbox is shared) after the transaction commits. Returns the text telling the Agent
 * about them and the list the User sees, or undefined with none. A copy that fails leaves the Files in their new scope.
 * Throws ConversationError for a name that is not one of its Attachments.
 */
export async function sendAttachments(
	{ store, orrery }: { store: ObjectStore; orrery: typeof orreryClient },
	conversationId: string | undefined,
	names: string[],
	{
		sandboxProvider: provider,
		parse,
	}: { sandboxProvider?: SandboxProvider; parse: boolean },
) {
	names = [...new Set(names)];
	if (!names.length) return undefined;
	const notAttachment = new ConversationError(
		"Not an attachment's name",
		"attachments",
		"not_attachment",
	);
	if (!conversationId) throw notAttachment;
	const { rows, workspaceId } = await db.transaction(async (tx) => {
		const found = await tx
			.select({
				name: attachment.name,
				fileId: libraryFile.id,
				key: libraryFile.key,
				scope: libraryFile.scope,
				workspaceId: libraryFile.workspaceId,
			})
			.from(attachment)
			.innerJoin(libraryFile, eq(libraryFile.id, attachment.fileId))
			.where(
				and(
					eq(attachment.conversationId, conversationId),
					inArray(attachment.name, names),
				),
			)
			.for("update");
		// a name never stored, swept, or unsafe (stored names are safe) is refused
		if (found.length !== names.length) throw notAttachment;
		const conv = await tx.query.conversation.findFirst({
			where: eq(conversation.id, conversationId),
			columns: { rootId: true, incognito: true, workspaceId: true },
		});
		// an Attachment always has its Conversation; a Subagent goes by its root's
		if (!conv) throw notAttachment;
		// a Workspace File never crosses into a personal Conversation or another Workspace, and the reverse
		if (found.some((r) => r.workspaceId !== conv.workspaceId))
			throw new ConversationError(
				"An attachment belongs to another Library",
				"attachments",
				"workspace_mismatch",
			);
		const incognito =
			conv.rootId === conversationId
				? conv.incognito
				: await topLevelIncognito(tx, conv.rootId);
		const scope: "library" | "conversation" = incognito
			? "conversation"
			: "library";
		// files already in the Library (or an Incognito Conversation) keep their scope
		await tx
			.update(libraryFile)
			.set({ scope })
			.where(
				and(
					inArray(
						libraryFile.id,
						found.map((r) => r.fileId),
					),
					eq(libraryFile.scope, "pending"),
				),
			);
		return {
			workspaceId: conv.workspaceId,
			rows: found.map((r) => ({
				...r,
				scope: r.scope === "pending" ? scope : r.scope,
			})),
		};
	});
	const uploadsIn = workspaceId ? conversationId : undefined;
	const attachments = names.map((name) => {
		const row = rows.find((r) => r.name === name);
		// only a File of the Library carries its id: an Incognito one is not the Library's to reuse
		return row?.scope === "library"
			? { name, path: uploadPath(name, uploadsIn), fileId: row.fileId }
			: { name, path: uploadPath(name, uploadsIn) };
	});
	if (!provider)
		return {
			text: `\n\nAttached files${
				parse ? ", which the Parse tool reads by name" : ""
			}:\n${names.map((name) => `- ${name}`).join("\n")}`,
			attachments,
		};
	// orrery's 65-second request timeout is too short to copy 50 MiB
	const client = orrery({ ...provider, timeoutMs: 10 * 60_000 });
	const sandbox = await ensureSandbox(conversationId, client, provider);
	for (const { name, key } of rows) {
		const object = await store.get(key);
		if (!object)
			throw new Error(`The Attachment ${name} is missing from storage`);
		await client.writeFile(
			sandbox.id,
			uploadRelativePath(name, uploadsIn),
			object.body,
		);
	}
	return {
		text: `\n\nAttached files, in your Sandbox:\n${attachments.map((a) => `- ${a.path}`).join("\n")}`,
		attachments,
	};
}
