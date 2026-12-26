import { describe, expect, it } from "vitest";
import {
	appendBodyCitation,
	editorDraft,
	type IssueDraft,
	issueSavePlan,
	reconcilePatchBaseline,
} from "./issue-editor";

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

describe("reconcilePatchBaseline", () => {
	it("keeps the old body baseline when a title save returns a new body and a local body draft exists", () => {
		const previous = { saved, bodyVersion: 4 };
		const snapshot = { ...saved, title: "Ship it now" };
		const current = { ...snapshot, body: "Local draft" };
		const next = reconcilePatchBaseline({
			previous,
			snapshot,
			current,
			returned: { body: "Another writer's body", bodyVersion: 5 },
		});
		expect(next.baseline).toEqual({
			saved: { title: "Ship it now", body: "First", status: "open" },
			bodyVersion: 4,
		});
		expect(next.draft).toEqual(current);
		// the next body save carries the stale version, so the api refuses it with body_conflict
		expect(
			issueSavePlan(next.baseline.saved, next.draft, next.baseline.bodyVersion),
		).toEqual({
			kind: "save",
			patch: { body: "Local draft", bodyVersion: 4 },
		});
	});

	it("adopts a returned body and version together when there is no local body draft", () => {
		const previous = { saved, bodyVersion: 4 };
		const snapshot = { ...saved, title: "Ship it now" };
		const next = reconcilePatchBaseline({
			previous,
			snapshot,
			current: snapshot,
			returned: { body: "Another writer's body", bodyVersion: 5 },
		});
		expect(next.baseline).toEqual({
			saved: {
				title: "Ship it now",
				body: "Another writer's body",
				status: "open",
			},
			bodyVersion: 5,
		});
		expect(next.draft).toEqual({
			title: "Ship it now",
			body: "Another writer's body",
			status: "open",
		});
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

describe("appendBodyCitation", () => {
	it("appends the chosen conclusion to the existing body with a blank line", () => {
		expect(appendBodyCitation("Existing text\n", "> Decision")).toBe(
			"Existing text\n\n> Decision",
		);
	});

	it("writes only the citation into an empty body", () => {
		expect(appendBodyCitation("   ", "> Decision")).toBe("> Decision");
	});
});
