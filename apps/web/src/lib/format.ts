import { getLocale } from "#/paraglide/runtime";

const UNITS = ["B", "KiB", "MiB", "GiB"];

/** 12 B, 3.4 MiB… in `locale`; binary units, as MAX_UPLOAD_BYTES' 50 MiB is written. */
export function fileSize(bytes: number, locale = getLocale()) {
	const power = Math.min(
		Math.floor(Math.log(Math.max(bytes, 1)) / Math.log(1024)),
		UNITS.length - 1,
	);
	return `${new Intl.NumberFormat(locale, {
		maximumFractionDigits: 1,
	}).format(bytes / 1024 ** power)} ${UNITS[power]}`;
}
