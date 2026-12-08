import { expect, test } from "bun:test";
import { fileOf, MAX_MEMORY_PATH, pathError } from "./paths.ts";

test("a path of slash-separated parts is a Memory's path, its file with .md added", () => {
	expect(pathError("preferences/language")).toBeUndefined();
	expect(pathError("projects/orqestra/deploy-notes v2")).toBeUndefined();
	expect(pathError("x".repeat(MAX_MEMORY_PATH))).toBeUndefined();
	expect(fileOf("preferences/language")).toBe("preferences/language.md");
});

test("refuses an empty, multi-line, too long, or badly parted path", () => {
	expect(pathError(" ")).toBe("The path must not be empty.");
	expect(pathError("a\nb")).toBe(
		"The path and the description must each be one line.",
	);
	expect(pathError("x".repeat(MAX_MEMORY_PATH + 1))).toBe(
		`The path has ${MAX_MEMORY_PATH + 1} characters; at most ${MAX_MEMORY_PATH} are allowed.`,
	);
	for (const bad of [
		"/a",
		"a/",
		"a//b",
		".git/x",
		"a/../b",
		"a/.hidden",
		"a\\b",
		"a\0b",
	])
		expect(pathError(bad)).toStartWith("Each part of the path");
	expect(pathError("notes.md")).toBe(
		"Leave .md off the path: it is added for you.",
	);
	expect(pathError("a.md/b")).toBe(
		"Leave .md off the path: it is added for you.",
	);
});
