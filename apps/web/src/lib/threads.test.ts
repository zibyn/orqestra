import { describe, expect, it } from "vitest";
import { threadTime } from "./threads";

describe("threadTime", () => {
	it("draws a time in the time zone given, not the runner's", () => {
		const value = "2026-12-15T04:03:00Z";
		expect(threadTime(value, "zh", "UTC")).toBe("2026年12月15日 04:03");
		expect(threadTime(value, "zh", "Asia/Shanghai")).toBe(
			"2026年12月15日 12:03",
		);
	});
});
