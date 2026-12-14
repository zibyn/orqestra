import { describe, expect, it } from "vitest";
import { type FieldType, issueFieldParams, type TypeField } from "./issues";

/** One Type Field with only what the params helpers read. */
const field = (
	key: string,
	type: FieldType,
	overrides: Partial<TypeField> = {},
): TypeField => ({
	id: `field-${key}`,
	key,
	name: key,
	type,
	options: [],
	required: false,
	position: 0,
	...overrides,
});

describe("issueFieldParams", () => {
	it("omits empty optional Fields when creating an Issue", () => {
		expect(
			issueFieldParams(
				[
					field("notes", "text"),
					field("points", "number"),
					field("tags", "multi_select"),
					field("done", "checkbox"),
				],
				{ notes: "", points: "", tags: [], done: false },
			),
		).toEqual({ done: false });
	});
});
