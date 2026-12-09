import { m } from "#/paraglide/messages";
import { getLocale } from "#/paraglide/runtime";

/** The kinds the api's generated `library_file.kind` column gives a File. */
export type FileKind =
	| "image"
	| "pdf"
	| "text"
	| "office"
	| "archive"
	| "other";
export type FileOrigin = "upload" | "agent";

/** A File as the Library lists it; the api sends `createdAt` as a date. */
export type LibraryFile = {
	id: string;
	name: string;
	size: number;
	kind: FileKind;
	origin: FileOrigin;
	createdAt: string | Date;
	conversation: { id: string; title: string | null } | null;
};

export const kinds: FileKind[] = [
	"image",
	"pdf",
	"text",
	"office",
	"archive",
	"other",
];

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

const units = ["byte", "kilobyte", "megabyte", "gigabyte"];

/** 12 B, 3.4 MB… in the User's locale. */
export function fileSize(bytes: number) {
	const power = Math.min(
		Math.floor(Math.log10(Math.max(bytes, 1)) / 3),
		units.length - 1,
	);
	return new Intl.NumberFormat(getLocale(), {
		style: "unit",
		unit: units[power],
		unitDisplay: "short",
		maximumFractionDigits: 1,
	}).format(bytes / 1000 ** power);
}

/** The name to show, without the right-to-left overrides a name may carry. */
export function displayName(name: string) {
	return name.replace(/[‪-‮]/g, "");
}

/** The day the File came in, in the User's locale. */
export function fileDate(createdAt: string | Date) {
	return new Date(createdAt).toLocaleDateString(getLocale(), {
		dateStyle: "medium",
	});
}

export const kindLabel = (kind: FileKind) =>
	({
		image: m.library_kind_image,
		pdf: m.library_kind_pdf,
		text: m.library_kind_text,
		office: m.library_kind_office,
		archive: m.library_kind_archive,
		other: m.library_kind_other,
	})[kind]();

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
