import type { Message } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import {
	appendCitationToBody,
	parseDeliveryContent,
	parseDeliveryLink,
	parseDeliverySubmission,
	publicMessageText,
} from "./shared.ts";

const assistant = (content: unknown): Message =>
	({ role: "assistant", content }) as Message;

describe("publicMessageText", () => {
	it.each([
		["plain", assistant("hello"), "hello"],
		[
			"text and question",
			assistant([
				{ type: "text", text: "Some context" },
				{
					type: "toolCall",
					id: "call",
					name: "ask_user",
					arguments: { question: "Which one?" },
				},
			]),
			"Some context\nWhich one?",
		],
		[
			"question only, trimmed",
			assistant([
				{
					type: "toolCall",
					id: "call",
					name: "ask_user",
					arguments: { question: "  Which one?  " },
				},
			]),
			"Which one?",
		],
		[
			"malformed question skipped",
			assistant([
				{ type: "text", text: "Still a reply" },
				{ type: "toolCall", id: "call", name: "ask_user", arguments: {} },
			]),
			"Still a reply",
		],
	])("handles %s", (_name, message, expected) => {
		expect(publicMessageText(message)).toBe(expected);
	});
});

describe("appendCitationToBody", () => {
	it("appends the chosen conclusion to the existing body with a blank line", () => {
		expect(appendCitationToBody("Existing text\n", "> Decision")).toBe(
			"Existing text\n\n> Decision",
		);
	});

	it("writes only the citation into an empty body", () => {
		expect(appendCitationToBody("   ", "> Decision")).toBe("> Decision");
	});
});

describe("delivery parsing", () => {
	it("accepts a valid delivery and normalises its links", () => {
		expect(
			parseDeliverySubmission({
				id: " call-1 ",
				arguments: {
					text: "  Report  ",
					links: [{ url: " https://example.com/a ", title: "A" }],
				},
			}),
		).toEqual({
			deliveryKey: "call-1",
			text: "Report",
			links: [{ url: "https://example.com/a", title: "A" }],
		});
	});

	it.each([
		["empty key", { id: " ", arguments: { text: "x" } }],
		["long key", { id: "k".repeat(501), arguments: { text: "x" } }],
		["blank text", { id: "c", arguments: { text: "  " } }],
		["long text", { id: "c", arguments: { text: "x".repeat(20_001) } }],
		[
			"bad url",
			{ id: "c", arguments: { text: "x", links: [{ url: "not a url" }] } },
		],
		[
			"ftp url",
			{ id: "c", arguments: { text: "x", links: [{ url: "ftp://x.io" }] } },
		],
		[
			"long title",
			{
				id: "c",
				arguments: {
					text: "x",
					links: [{ url: "https://x.io", title: "t".repeat(201) }],
				},
			},
		],
		[
			"too many links",
			{
				id: "c",
				arguments: {
					text: "x",
					links: Array.from({ length: 21 }, () => ({
						url: "https://x.io",
					})),
				},
			},
		],
	])("rejects %s", (_name, call) => {
		expect(parseDeliverySubmission(call)).toBeUndefined();
	});

	it("parses handoff links without normalising their URL", () => {
		expect(
			parseDeliveryLink(
				{ url: "https://example.com/x" },
				{ normalizeUrl: false },
			),
		).toEqual({
			ok: true,
			link: { url: "https://example.com/x", title: "" },
		});
		expect(parseDeliveryContent({ text: "x", links: [] })).toEqual({
			text: "x",
			links: [],
		});
	});
});
