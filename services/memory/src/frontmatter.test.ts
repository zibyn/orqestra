import { expect, test } from "bun:test";
import { format, parse } from "./frontmatter.ts";

test("a Memory file is its frontmatter, one field a line, then its body", () => {
	expect(
		format(
			{
				description: "用户希望所有回复用中文",
				source: "stated",
				confirmed: "2026-12-08",
			},
			"Markdown 正文\n",
		),
	).toBe(
		"---\ndescription: 用户希望所有回复用中文\nsource: stated\nconfirmed: 2026-12-08\n---\nMarkdown 正文\n",
	);
	expect(format({ description: "d", source: "inferred" }, "b")).toBe(
		"---\ndescription: d\nsource: inferred\n---\nb",
	);
});

test("parse gives back what format wrote, byte for byte", () => {
	const cases = [
		[
			{
				description: "Ships on: Friday",
				source: "stated",
				confirmed: "2026-12-08",
			},
			"line\n\n---\nnot: frontmatter\n",
		],
		[{ description: "", source: "inferred" }, ""],
		[
			{
				description: "  leading spaces --- ",
				source: "confirmed",
				confirmed: "2026-01-02",
			},
			"---\n",
		],
	] as const;
	for (const [fields, body] of cases)
		expect(parse(format(fields, body))).toEqual({ ...fields, body });
});

test("refuses a file without frontmatter", () => {
	expect(() => parse("just text")).toThrow("must start with frontmatter");
});
