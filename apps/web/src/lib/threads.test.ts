import { describe, expect, it } from "vitest";
import { parseMentions, threadTime } from "./threads";

describe("threadTime", () => {
	it("draws a time in the time zone given, not the runner's", () => {
		const value = "2026-12-15T04:03:00Z";
		expect(threadTime(value, "zh", "UTC")).toBe("2026年12月15日 04:03");
		expect(threadTime(value, "zh", "Asia/Shanghai")).toBe(
			"2026年12月15日 12:03",
		);
	});
});

describe("parseMentions", () => {
	const members = [
		{
			actorKind: "user" as const,
			actorId: "ada",
			role: "editor" as const,
			sponsorUserId: null,
			name: "Ada Lovelace",
			email: "ada@x.io",
			description: null,
		},
		{
			actorKind: "agent" as const,
			actorId: "plain",
			role: "editor" as const,
			sponsorUserId: "ada",
			name: "Plain",
			email: null,
			description: null,
		},
		{
			actorKind: "agent" as const,
			actorId: "extra",
			role: "editor" as const,
			sponsorUserId: "ada",
			name: "Extra",
			email: null,
			description: null,
		},
	];

	it("finds effective mentions in plain text with token boundaries", () => {
		expect(parseMentions("Ask @Plain to help.", members)).toEqual([
			{ actorKind: "agent", actorId: "plain" },
		]);
		expect(parseMentions("email me at x@plain.com", members)).toEqual([]);
		expect(parseMentions("@Plainess is not Plain", members)).toEqual([]);
		expect(parseMentions("ping @Ada Lovelace now", members)).toEqual([
			{ actorKind: "user", actorId: "ada" },
		]);
	});

	it("ignores quoted text, blockquotes, code spans and code fences", () => {
		expect(parseMentions("> @Plain quoted\njust text", members)).toEqual([]);
		expect(parseMentions("Use `@Plain` here", members)).toEqual([]);
		expect(parseMentions("```\n@Plain\n```\n@Extra", members)).toEqual([
			{ actorKind: "agent", actorId: "extra" },
		]);
	});
});
