import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const messages = (locale: "en" | "zh") =>
	JSON.parse(
		readFileSync(
			new URL(`../messages/${locale}.json`, import.meta.url),
			"utf8",
		),
	) as Record<string, string>;

describe("interface messages", () => {
	it("translates every English message in Chinese and keeps the same key set", () => {
		const en = messages("en");
		const zh = messages("zh");

		expect(Object.keys(zh).sort()).toEqual(Object.keys(en).sort());
	});
});
