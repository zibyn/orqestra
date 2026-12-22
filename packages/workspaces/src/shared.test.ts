import { describe, expect, it } from "vitest";
import { askedQuestion, messageAsksQuestion } from "./shared.ts";

const call = (name: string, args: unknown) => ({
	type: "toolCall",
	id: "call",
	name,
	arguments: args,
});
const message = (content: unknown[]) => ({ role: "assistant", content });

describe("askedQuestion", () => {
	it.each([
		[null, null],
		[{}, null],
		[message([]), null],
		[message([{ type: "text", text: "hi" }]), null],
		[
			message([call("ask_user", { question: "Which?" })]),
			{
				question: "Which?",
				suggestions: [],
			},
		],
		[
			message([
				call("ask_user", {
					question: "Which?",
					suggestions: ["A", 1, null, "B"],
				}),
			]),
			{ question: "Which?", suggestions: ["A", "B"] },
		],
		[
			message([
				call("ask_user", { question: "First?" }),
				call("ask_user", { question: "Second?" }),
			]),
			{ question: "Second?", suggestions: [] },
		],
		[
			message([
				call("ask_user", { question: "First?" }),
				call("ask_user", {}),
				call("ask_user", { question: "  " }),
				call("ask_user", { question: 42 }),
			]),
			{ question: "First?", suggestions: [] },
		],
		[message([call("ask_user", {})]), null],
		[message([call("ask_user", { question: "   " })]), null],
		[message([call("ask_user", { question: 3 })]), null],
		[message([call("other", { question: "No?" })]), null],
	])("parses %#", (value, expected) => {
		expect(askedQuestion(value)).toEqual(expected);
		expect(messageAsksQuestion(value)).toBe(expected !== null);
	});
});
