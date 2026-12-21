import { describe, expect, it } from "vitest";
import { editorDraft, type IssueDraft, issueSavePlan } from "./issue-editor";
import type { IssueDetail } from "./issues";

const saved: IssueDraft = {
	title: "Ship it",
	body: "First",
	status: "open",
};

describe("issueSavePlan", () => {
	it("sends only the changed title", () => {
		expect(issueSavePlan(saved, { ...saved, title: "Ship it now" })).toEqual({
			kind: "save",
			patch: { title: "Ship it now" },
		});
	});

	it("sends only the changed body or status", () => {
		expect(issueSavePlan(saved, { ...saved, body: "Second" })).toEqual({
			kind: "save",
			patch: { body: "Second" },
		});
		expect(issueSavePlan(saved, { ...saved, status: "closed" })).toEqual({
			kind: "save",
			patch: { status: "closed" },
		});
	});

	it("does not send an empty title", () => {
		expect(issueSavePlan(saved, { ...saved, title: "   " })).toEqual({
			kind: "invalid",
			titleRequired: true,
		});
	});

	it("does nothing when the draft matches the saved Issue", () => {
		expect(issueSavePlan(saved, { ...saved })).toEqual({ kind: "noop" });
	});
});

describe("editorDraft", () => {
	it("reads an Issue into the editor's draft", () => {
		const detail = {
			issue: {
				title: "Ship it",
				body: "First",
				status: "closed",
			},
		} as unknown as IssueDetail;
		expect(editorDraft(detail)).toEqual({ ...saved, status: "closed" });
	});
});
