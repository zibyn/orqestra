import { describe, expect, it } from "vitest";
import {
	type FieldType,
	issueAgentStatus,
	issueFieldParams,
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

describe("issueAgentStatus", () => {
	it("summarizes the conversation as running, waiting, failed or idle", () => {
		expect(issueAgentStatus({ status: "running", awaitingReply: false })).toBe(
			"running",
		);
		expect(issueAgentStatus({ status: "running", awaitingReply: true })).toBe(
			"running",
		);
		expect(issueAgentStatus({ status: "idle", awaitingReply: true })).toBe(
			"waiting",
		);
		expect(issueAgentStatus({ status: "idle", awaitingReply: false })).toBe(
			"idle",
		);
		expect(issueAgentStatus({ status: "failed", awaitingReply: false })).toBe(
			"failed",
		);
		expect(issueAgentStatus({ status: "failed", awaitingReply: true })).toBe(
			"failed",
		);
	});
});
