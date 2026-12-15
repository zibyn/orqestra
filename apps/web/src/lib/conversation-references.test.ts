import { describe, expect, it } from "vitest";
import { messageReferences, referenceLabel } from "./conversation-references";

describe("messageReferences", () => {
	it("keeps only well-formed reference chips", () => {
		expect(
			messageReferences({
				references: [
					{ subjectKind: "issue", subjectId: "i", title: "Discuss" },
					{ subjectKind: "file", subjectId: "f", title: "notes.md" },
					{ subjectKind: "other", subjectId: "x", title: "no" },
				],
			}),
		).toEqual([
			{ subjectKind: "issue", subjectId: "i", title: "Discuss" },
			{ subjectKind: "file", subjectId: "f", title: "notes.md" },
		]);
		expect(messageReferences({ content: "hi" })).toEqual([]);
	});
});

describe("referenceLabel", () => {
	it("names the kind and the title", () => {
		expect(
			referenceLabel({
				subjectKind: "issue",
				subjectId: "i",
				title: "Discuss",
			}),
		).toContain("Discuss");
		expect(
			referenceLabel({
				subjectKind: "file",
				subjectId: "f",
				title: "notes.md",
			}),
		).toContain("notes.md");
	});
});
