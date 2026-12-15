import {
	FileArchiveIcon,
	FileIcon,
	FileSpreadsheetIcon,
	FileTextIcon,
	ImageIcon,
	type LucideIcon,
} from "lucide-react";
import type { api } from "#/lib/api";
import { m } from "#/paraglide/messages";
import { getLocale } from "#/paraglide/runtime";

/** A File as `GET /api/files` returns it. */
type FilesResponse = NonNullable<
	Awaited<ReturnType<ReturnType<typeof api>["api"]["files"]["get"]>>["data"]
>;
export type LibraryFile = FilesResponse["files"][number];
export type FileKind = LibraryFile["kind"];
export type FileOrigin = LibraryFile["origin"];

/** How each kind shows: its label and icon; `Record` makes a new kind a type error. */
const KIND_META: Record<FileKind, { label: () => string; icon: LucideIcon }> = {
	image: { label: m.library_kind_image, icon: ImageIcon },
	pdf: { label: m.library_kind_pdf, icon: FileTextIcon },
	text: { label: m.library_kind_text, icon: FileTextIcon },
	office: { label: m.library_kind_office, icon: FileSpreadsheetIcon },
	archive: { label: m.library_kind_archive, icon: FileArchiveIcon },
	other: { label: m.library_kind_other, icon: FileIcon },
};
export const kinds = Object.keys(KIND_META) as FileKind[];

/** The part of the Eden client the Library needs; structural, so a test can stand in for it. */
export type LibraryClient = {
	api: {
		files: (params: { id: string }) => {
			delete: () => Promise<{ data: unknown; error: unknown }>;
		};
	};
};

/** Delete a Library File by its id; throws the api's error, as `ok` does. */
export async function deleteFile(client: LibraryClient, id: string) {
	const { data, error } = await client.api.files({ id }).delete();
	if (error) throw error;
	return data;
}

/** The name to show, without the right-to-left overrides a name may carry. */
export function displayName(name: string) {
	return name.replace(/[‪-‮]/g, "");
}

/** The day the File came in, in the User's locale and time zone. */
export function fileDate(createdAt: string | Date, timeZone: string) {
	return new Date(createdAt).toLocaleDateString(getLocale(), {
		dateStyle: "medium",
		timeZone,
	});
}

export const kindLabel = (kind: FileKind) => KIND_META[kind].label();
export const kindIcon = (kind: FileKind) => KIND_META[kind].icon;

export const originLabel = (origin: FileOrigin) =>
	({
		upload: m.library_origin_upload,
		agent: m.library_origin_agent,
	})[origin]();

/** Why a preview request failed, in the User's language. */
export function previewError(status?: number) {
	if (status === 404) return m.library_error_not_found();
	if (status === 413) return m.library_error_too_large();
	if (status === 415) return m.library_error_unsupported();
	return m.library_preview_failed();
}
