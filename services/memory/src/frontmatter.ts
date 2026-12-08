/** Where a Memory came from: the User said it, the User confirmed the Agent's inference, or the Agent inferred it. */
export type Source = "stated" | "confirmed" | "inferred";
export const SOURCES: readonly Source[] = ["stated", "confirmed", "inferred"];

/** A Memory's frontmatter; `confirmed` is the date (YYYY-MM-DD) it was last written as stated or confirmed. */
export type Fields = {
	description: string;
	source: Source;
	confirmed?: string;
};

/** A Memory file: its fields, one per line, between `---` lines, then the body as is. */
export function format(
	{ description, source, confirmed }: Fields,
	body: string,
) {
	const lines = ["---", `description: ${description}`, `source: ${source}`];
	if (confirmed) lines.push(`confirmed: ${confirmed}`);
	return `${lines.join("\n")}\n---\n${body}`;
}

/** The fields and body of a Memory file written by `format`. */
export function parse(text: string): Fields & { body: string } {
	const head = /^---\n([\s\S]*?)\n---\n/.exec(text);
	if (!head) throw new Error("A memory file must start with frontmatter.");
	const fields: Record<string, string> = {};
	for (const line of head[1].split("\n")) {
		const colon = line.indexOf(":");
		if (colon > 0)
			fields[line.slice(0, colon)] = line.slice(colon + 1).replace(/^ /, "");
	}
	return {
		description: fields.description ?? "",
		source: fields.source as Source,
		...(fields.confirmed && { confirmed: fields.confirmed }),
		body: text.slice(head[0].length),
	};
}
