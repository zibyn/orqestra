import type { Conversations } from "@orqestra/conversations";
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
	origin: z.enum(["upload", "agent"]).optional(),
	kind: z
		.enum(["image", "pdf", "text", "office", "archive", "other"])
		.optional(),
	cursor: z.string().optional(),
});

/** Fixed types for the bitmaps allowed inline; SVG is not one, so it stays `other` and is refused. */
const imageTypes: Record<string, string> = {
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

// the extensions the File's generated `kind` calls text; all are served as text/plain
const textExtensions = new Set(
	"txt md markdown csv tsv json yaml yml toml ini log xml html htm css js ts tsx jsx py go rs java c cc cpp h sh sql".split(
		" ",
	),
);

/** How inline previews type a name: a fixed MIME by extension, ignoring what the upload said. */
function previewType(
	name: string,
): { type: string; text: boolean } | undefined {
	const dot = name.lastIndexOf(".");
	if (dot < 0) return undefined;
	const extension = name.slice(dot + 1).toLowerCase();
	if (extension === "pdf") return { type: "application/pdf", text: false };
	const image = imageTypes[extension];
	if (image) return { type: image, text: false };
	if (textExtensions.has(extension))
		return { type: "text/plain; charset=utf-8", text: true };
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
 * A User's Library: list, search and filter it, download and preview a File, delete one. Every route is
 * the User's alone and only sees `scope='library'`; anything else is 404. Previews are whitelisted by
 * extension and typed by this route, never by the upload's Content-Type.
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
			({ user, query }) => conversations.listFiles(user.id, query),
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
				const kind = previewType(file.name);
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
				// the row stays, so a retry can delete the object and then the row
				if (result === "storage_failed")
					return status(502, fileError("storage_failed"));
			},
			{ params: idParams },
		);
