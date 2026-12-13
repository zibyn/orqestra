import { describe, expect, it } from "vitest";
import {
	type FieldType,
	issueFieldParams,
	issueFieldParamsForUpdate,
	type TypeField,
} from "./issues";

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

describe("issueFieldParamsForUpdate", () => {
	it("sends null for every empty optional Field, so the api clears it", () => {
		expect(
			issueFieldParamsForUpdate(
				[
					field("notes", "text"),
					field("points", "number"),
					field("tags", "multi_select"),
					field("owner", "person"),
					field("when", "date"),
					field("link", "url"),
					field("state", "select"),
					field("done", "checkbox"),
				],
				{
					notes: "",
					points: "",
					tags: [],
					owner: "",
					when: "",
					link: "",
					state: "",
					done: false,
				},
			),
		).toEqual({
			notes: null,
			points: null,
			tags: null,
			owner: null,
			when: null,
			link: null,
			state: null,
			done: false,
		});
	});

	it("keeps a value and leaves an empty required Field to the form's check", () => {
		expect(
			issueFieldParamsForUpdate(
				[field("notes", "text"), field("points", "number", { required: true })],
				{ notes: "kept", points: "" },
			),
		).toEqual({ notes: "kept" });
	});
});
