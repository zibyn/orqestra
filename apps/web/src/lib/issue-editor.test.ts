import { describe, expect, it } from "vitest";
import { editorDraft, type IssueDraft, issueSavePlan } from "./issue-editor";

const saved: IssueDraft = {
	title: "Ship it",
	body: "First",
	status: "open",
};

describe("issueSavePlan", () => {
	it("sends only the changed title", () => {
		expect(issueSavePlan(saved, { ...saved, title: "Ship it now" }, 7)).toEqual(
			{
				kind: "save",
				patch: { title: "Ship it now" },
			},
		);
	});

	it("sends only the changed body or status", () => {
		expect(issueSavePlan(saved, { ...saved, body: "Second" }, 7)).toEqual({
			kind: "save",
			patch: { body: "Second", bodyVersion: 7 },
		});
		expect(issueSavePlan(saved, { ...saved, status: "closed" }, 7)).toEqual({
			kind: "save",
			patch: { status: "closed" },
		});
	});

	it("does not send an empty title", () => {
		expect(issueSavePlan(saved, { ...saved, title: "   " }, 7)).toEqual({
			kind: "invalid",
			titleRequired: true,
		});
	});

	it("does nothing when the draft matches the saved Issue", () => {
		expect(issueSavePlan(saved, { ...saved }, 7)).toEqual({ kind: "noop" });
	});
});

describe("editorDraft", () => {
	it("reads an Issue into the editor's draft", () => {
		const detail = {
			issue: {
				title: "Ship it",
				body: "First",
				status: "closed" as const,
			},
		};
		expect(editorDraft(detail)).toEqual({ ...saved, status: "closed" });
	});
});
