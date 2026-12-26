import { describe, expect, it } from "vitest";
import { cursorBucketsForKey, cursorPageKey } from "./cursor-pages";

describe("cursorPageKey", () => {
	it("keeps the same key for a loader refresh with the same query, rows and cursor", () => {
		const key = cursorPageKey("mine\n", ["a", "b"], "b");
		const refreshed = cursorPageKey("mine\n", ["a", "b"], "b");
		expect(refreshed).toBe(key);
		const buckets = {
			"": { items: ["c"], next: undefined, loading: false, error: "" },
		};
		expect(cursorBucketsForKey({ key, buckets }, refreshed)).toBe(buckets);
	});

	it("changes the key when the view, query, rows or cursor change", () => {
		const key = cursorPageKey("mine\n", ["a", "b"], "b");
		expect(cursorPageKey("all\n", ["a", "b"], "b")).not.toBe(key);
		expect(cursorPageKey("mine\nfix", ["a", "b"], "b")).not.toBe(key);
		expect(cursorPageKey("mine\n", ["a", "b", "c"], "b")).not.toBe(key);
		expect(cursorPageKey("mine\n", ["a", "b"], "a")).not.toBe(key);
		const buckets = {
			"": { items: ["c"], next: undefined, loading: false, error: "" },
		};
		expect(cursorBucketsForKey({ key, buckets }, "other")).toEqual({});
	});
});
