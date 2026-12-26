import { describe, expect, it } from "vitest";
import {
	appendBodyCitation,
	clearIssueEditorSession,
	clearIssueEditorWorkspace,
	dropOtherUserEditorSessions,
	editorDraft,
	type IssueDraft,
	initialIssueEditorSession,
	issueSavePlan,
	readIssueEditorSession,
	reconcilePatchBaseline,
	saveIssueEditorSession,
} from "./issue-editor";
import type { IssueDetail } from "./issues";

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

describe("per-issue editor sessions", () => {
	const detail = (body: string, bodyVersion: number): IssueDetail =>
		({
			issue: {
				title: "Ship it",
				body,
				bodyVersion,
				status: "open",
			},
		}) as IssueDetail;
	const owner = (userId: string, workspaceId: string, issueId: string) => ({
		userId,
		workspaceId,
		issueId,
	});
	const ada24 = owner("ada", "ws-1", "24");
	const ada23 = owner("ada", "ws-1", "23");
	const bob24 = owner("bob", "ws-1", "24");

	it("keeps a draft, its baseline, save error and body conflict per user and Issue", () => {
		const initial = initialIssueEditorSession(detail("v1", 1));
		expect(initial.draft).toEqual({
			title: "Ship it",
			body: "v1",
			status: "open",
		});
		expect(initial.saved).toEqual(initial.draft);
		expect(initial.bodyVersion).toBe(1);
		expect(initial.conflict).toBe(false);

		saveIssueEditorSession(ada24, {
			...initial,
			draft: { title: "Ship it", body: "my local change", status: "open" },
			saveState: "failed",
			saveError: "body changed",
			saveErrorTarget: "body",
			conflict: true,
		});
		expect(readIssueEditorSession(bob24)).toBeUndefined();
		expect(readIssueEditorSession(ada23)).toBeUndefined();
		expect(readIssueEditorSession(ada24)).toMatchObject({
			draft: { body: "my local change" },
			saved: { body: "v1" },
			bodyVersion: 1,
			conflict: true,
			saveState: "failed",
			saveErrorTarget: "body",
		});

		saveIssueEditorSession(
			ada23,
			initialIssueEditorSession(detail("other", 4)),
		);
		clearIssueEditorSession(ada24);
		expect(readIssueEditorSession(ada24)).toBeUndefined();
		expect(readIssueEditorSession(ada23)?.bodyVersion).toBe(4);
	});

	it("keeps the older body baseline when a title save returns a new body during an issue switch", () => {
		const started = initialIssueEditorSession(detail("v1", 1));
		const snapshot = { ...started.draft, title: "Ship it now" };
		const current = { ...snapshot, body: "local draft" };
		saveIssueEditorSession(ada24, {
			...started,
			draft: current,
			saveState: "saving",
		});
		saveIssueEditorSession(ada23, initialIssueEditorSession(detail("v1", 1)));

		const next = reconcilePatchBaseline({
			previous: { saved: started.saved, bodyVersion: started.bodyVersion },
			snapshot,
			current,
			returned: { body: "another writer", bodyVersion: 2 },
		});
		saveIssueEditorSession(ada24, {
			...started,
			draft: next.draft,
			saved: next.baseline.saved,
			bodyVersion: next.baseline.bodyVersion,
			saveState: "saved",
		});

		expect(readIssueEditorSession(ada23)).toMatchObject({
			draft: { body: "v1" },
			saveState: "idle",
		});
		const restored = readIssueEditorSession(ada24);
		if (!restored) throw new Error("expected the saved editor session");
		expect(restored.draft.body).toBe("local draft");
		expect(restored.bodyVersion).toBe(1);
		expect(
			issueSavePlan(restored.saved, restored.draft, restored.bodyVersion),
		).toEqual({
			kind: "save",
			patch: { body: "local draft", bodyVersion: 1 },
		});
	});

	it("drops editor sessions on user change and Workspace revocation", () => {
		saveIssueEditorSession(ada24, initialIssueEditorSession(detail("v1", 1)));
		saveIssueEditorSession(bob24, initialIssueEditorSession(detail("v1", 1)));
		dropOtherUserEditorSessions("bob");
		expect(readIssueEditorSession(ada24)).toBeUndefined();
		expect(readIssueEditorSession(bob24)).toBeDefined();

		saveIssueEditorSession(ada23, initialIssueEditorSession(detail("v1", 1)));
		clearIssueEditorWorkspace("bob", "ws-1");
		expect(readIssueEditorSession(bob24)).toBeUndefined();
	});
});
