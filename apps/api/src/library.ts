import type { Conversations } from "@orqestra/conversations";
import { FILE_KINDS, FILE_ORIGINS, type FileKind } from "@orqestra/db/schema";
import { Elysia } from "elysia";
import { z } from "zod";
import { signedInOnly } from "./admin.ts";
import type { SignedIn } from "./app.ts";

const idParams = z.object({ id: z.uuid() });

const fileError = (code: string) => ({ errors: { file: { code } } });
const notFound = fileError("not_found");

/** `q` is cut at 100 characters; `origin` and `kind` only take known values, anything else 422. */
const listQuery = z.object({
	q: z.string().optional(),
	origin: z.enum(FILE_ORIGINS).optional(),
	kind: z.enum(FILE_KINDS).optional(),
	cursor: z.string().optional(),
	/** A Workspace's Library; without it, the User's personal one. */
	workspaceId: z.uuid().optional(),
});

/**
 * Fixed types for the bitmaps the schema's `image` kind covers; SVG is `other` and is refused. The test
 * checks every `IMAGE_EXTENSIONS` extension has its MIME here.
 */
export const IMAGE_TYPES: Record<string, string> = {
	png: "image/png",
	jpg: "image/jpeg",
	jpeg: "image/jpeg",
	gif: "image/gif",
	webp: "image/webp",
	avif: "image/avif",
	bmp: "image/bmp",
	tif: "image/tiff",
	tiff: "image/tiff",
};

/**
 * How inline previews type a File, from the kind the schema derived from its name once: bitmaps need their
 * extension's MIME, PDF and text are fixed.
 */
function previewType(
	name: string,
	kind: FileKind,
): { type: string; text: boolean } | undefined {
	if (kind === "image") {
		const dot = name.lastIndexOf(".");
		if (dot < 0) return undefined;
		const type = IMAGE_TYPES[name.slice(dot + 1).toLowerCase()];
		return type ? { type, text: false } : undefined;
	}
	if (kind === "pdf") return { type: "application/pdf", text: false };
	if (kind === "text") return { type: "text/plain; charset=utf-8", text: true };
	return undefined;
}

/** A text preview stops at 256 KB, however large the File is. */
const TEXT_PREVIEW_BYTES = 256 * 1024;

/** Reads at most `max` bytes, cancelling the rest of the stream. */
async function upTo(body: ReadableStream<Uint8Array>, max: number) {
	const reader = body.getReader();
	const chunks: Uint8Array[] = [];
	let size = 0;
	try {
		while (size < max) {
			const { done, value } = await reader.read();
			if (done) break;
			const room = max - size;
			if (value.length > room) {
				chunks.push(value.slice(0, room));
				size = max;
				await reader.cancel();
				break;
			}
			chunks.push(value);
			size += value.length;
		}
	} finally {
		reader.releaseLock();
	}
	const bytes = new Uint8Array(size);
	let at = 0;
	for (const chunk of chunks) {
		bytes.set(chunk, at);
		at += chunk.length;
	}
	return bytes;
}

const inline = (name: string) =>
	`inline; filename*=UTF-8''${encodeURIComponent(name)}`;

/**
 * A Library: list, search and filter it, download and preview a File, delete one. Without `workspaceId` it is the
 * User's personal one; with it, a Workspace's, which only its Collaborators see (`scope='library'` either way). Previews
 * are whitelisted by extension and typed by this route, never by the upload's Content-Type.
 */
export const libraryRoutes = (
	signedIn: SignedIn,
	conversations: Conversations,
) =>
	new Elysia()
		.use(signedIn)
		.derive(signedInOnly)
		.get(
			"/files",
			async ({ user, query, status }) => {
				const library = await conversations.listFiles(user.id, query);
				// a Workspace the User is not a Collaborator of
				if (!library) return status(404, notFound);
				return library;
			},
			{ query: listQuery },
		)
		.get(
			"/files/:id",
			async ({ user, params, status }) => {
				const file = await conversations.openLibraryFile(user.id, params.id);
				if (!file) return status(404, notFound);
				return new Response(file.body, {
					headers: {
						"content-type": "application/octet-stream",
						"x-content-type-options": "nosniff",
						"content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`,
						"cache-control": "private, no-store",
						"content-length": String(file.size),
					},
				});
			},
			{ params: idParams },
		)
		.get(
			"/files/:id/preview",
			async ({ user, params, status }) => {
				const file = await conversations.openLibraryFile(user.id, params.id);
				if (!file) return status(404, notFound);
				const kind = previewType(file.name, file.kind);
				if (!kind) return status(415, fileError("unsupported_type"));
				const headers = new Headers({
					"content-type": kind.type,
					"x-content-type-options": "nosniff",
					"content-disposition": inline(file.name),
					// deleting hides it within five minutes; see docs/design/library.md section 9
					"cache-control": "private, max-age=300",
				});
				if (kind.text) {
					const bytes = await upTo(file.body, TEXT_PREVIEW_BYTES);
					headers.set("content-length", String(bytes.length));
					headers.set("content-security-policy", "sandbox");
					return new Response(bytes, { headers });
				}
				headers.set("content-length", String(file.size));
				return new Response(file.body, { headers });
			},
			{ params: idParams },
		)
		.delete(
			"/files/:id",
			async ({ user, params, status }) => {
				const result = await conversations.deleteLibraryFile(
					user.id,
					params.id,
				);
				if (result === "not_found") return status(404, notFound);
				// a Viewer may read a Workspace File but not delete it
				if (result === "forbidden") return status(403, fileError("forbidden"));
				// an archived Workspace is read-only until its Owner unarchives it
				if (result === "archived") return status(409, fileError("archived"));
				// the row stays, so a retry can delete the object and then the row
				if (result === "storage_failed")
					return status(502, fileError("storage_failed"));
			},
			{ params: idParams },
		);
