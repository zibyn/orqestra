import { describe, expect, it } from "vitest";
import {
	bold,
	bulletList,
	inlineCode,
	italic,
	link,
	numberedList,
} from "./markdown";

describe("bold", () => {
	it("wraps the selected text and keeps it selected", () => {
		expect(bold("hello world", 0, 5)).toEqual({
			value: "**hello** world",
			selectionStart: 2,
			selectionEnd: 7,
		});
	});

	it("inserts markers and places the caret inside when nothing is selected", () => {
		expect(bold("a b", 1, 1)).toEqual({
			value: "a**** b",
			selectionStart: 3,
			selectionEnd: 3,
		});
	});
});

describe("italic", () => {
	it("wraps the selection in single asterisks", () => {
		expect(italic("hi there", 3, 8)).toEqual({
			value: "hi *there*",
			selectionStart: 4,
			selectionEnd: 9,
		});
	});

	it("places the caret between markers when nothing is selected", () => {
		expect(italic("", 0, 0)).toEqual({
			value: "**",
			selectionStart: 1,
			selectionEnd: 1,
		});
	});
});

describe("inlineCode", () => {
	it("wraps the selection in backticks", () => {
		expect(inlineCode("run foo now", 4, 7)).toEqual({
			value: "run `foo` now",
			selectionStart: 5,
			selectionEnd: 8,
		});
	});

	it("places the caret between backticks when nothing is selected", () => {
		expect(inlineCode("x", 1, 1)).toEqual({
			value: "x``",
			selectionStart: 2,
			selectionEnd: 2,
		});
	});
});

describe("link", () => {
	it("wraps the selected text and selects the url placeholder", () => {
		expect(link("see docs", 4, 8)).toEqual({
			value: "see [docs](url)",
			selectionStart: 11,
			selectionEnd: 14,
		});
	});

	it("inserts a placeholder link and selects its text when nothing is selected", () => {
		expect(link("see ", 4, 4)).toEqual({
			value: "see [text](url)",
			selectionStart: 5,
			selectionEnd: 9,
		});
	});
});

describe("bulletList", () => {
	it("prefixes each selected line", () => {
		expect(bulletList("alpha\nbeta\ngamma", 0, 10)).toEqual({
			value: "- alpha\n- beta\ngamma",
			selectionStart: 0,
			selectionEnd: 14,
		});
	});

	it("prefixes the current line and keeps the caret offset", () => {
		expect(bulletList("alpha\nbeta", 8, 8)).toEqual({
			value: "alpha\n- beta",
			selectionStart: 10,
			selectionEnd: 10,
		});
	});

	it("adds a marker to an empty editor", () => {
		expect(bulletList("", 0, 0)).toEqual({
			value: "- ",
			selectionStart: 2,
			selectionEnd: 2,
		});
	});

	it("keeps a partial selection on its text", () => {
		expect(bulletList("foo bar", 1, 3)).toEqual({
			value: "- foo bar",
			selectionStart: 3,
			selectionEnd: 5,
		});
	});
});

describe("numberedList", () => {
	it("numbers each selected line in order", () => {
		expect(numberedList("one\ntwo", 0, 7)).toEqual({
			value: "1. one\n2. two",
			selectionStart: 0,
			selectionEnd: 13,
		});
	});

	it("skips blank lines without consuming a number", () => {
		expect(numberedList("a\n\nb", 0, 4)).toEqual({
			value: "1. a\n\n2. b",
			selectionStart: 0,
			selectionEnd: 10,
		});
	});

	it("prefixes the current line and keeps the caret offset", () => {
		expect(numberedList("one\ntwo", 5, 5)).toEqual({
			value: "one\n1. two",
			selectionStart: 8,
			selectionEnd: 8,
		});
	});
});
