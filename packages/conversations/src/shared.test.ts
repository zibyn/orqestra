import type { Message } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import { publicMessageText } from "./shared.ts";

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
