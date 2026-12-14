/** Conversion between the API's Field options and the Field dialog's option rows. */

import type { FieldOption } from "#/lib/issues";

/** One editable option row: an existing option keeps its id, a new row has none. */
export type OptionRow = { id?: string; label: string; color?: string };

/** Editor rows as the API takes them. */
export function rowsToOptions(rows: OptionRow[]): FieldOption[] {
	const used = new Set(
		rows.flatMap((row) => (row.id && row.label.trim() ? [row.id] : [])),
	);
	return rows
		.filter((row) => row.label.trim() !== "")
		.map((row) => {
			const label = row.label.trim();
			let id = row.id;
			if (!id) {
				const base =
					label
						.toLowerCase()
						.replace(/[^a-z0-9]+/g, "-")
						.replace(/^-|-$/g, "") || label;
				id = base;
				for (let suffix = 2; used.has(id); suffix++) id = `${base}-${suffix}`;
				used.add(id);
			}
			return {
				id,
				label,
				...(row.color?.trim() ? { color: row.color.trim() } : {}),
			};
		});
}

/** Existing API options as editor rows. */
export function optionsToRows(options: FieldOption[]): OptionRow[] {
	return options.map((option) => ({
		id: option.id,
		label: option.label,
		...(option.color ? { color: option.color } : {}),
	}));
}
