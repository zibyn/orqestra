import { describe, expect, it } from "vitest";
import { linkLabel, normalizeLinkUrl } from "./links";

describe("normalizeLinkUrl", () => {
	it("adds https to a pasted host and keeps absolute URLs", () => {
		expect(normalizeLinkUrl("example.com/docs")).toBe(
			"https://example.com/docs",
		);
		expect(normalizeLinkUrl("  https://example.com/pr/1  ")).toBe(
			"https://example.com/pr/1",
		);
	});

	it("refuses empty values and non-http schemes", () => {
		expect(normalizeLinkUrl("   ")).toBeNull();
		expect(normalizeLinkUrl("javascript:alert(1)")).toBeNull();
		expect(normalizeLinkUrl("mailto:ada@example.com")).toBeNull();
		expect(normalizeLinkUrl("http://")).toBeNull();
	});
});

describe("linkLabel", () => {
	it("prefers the stored title", () => {
		expect(
			linkLabel({ title: "Design doc", url: "https://example.com/doc" }),
		).toBe("Design doc");
	});

	it("builds short labels for pull requests and issues", () => {
		expect(
			linkLabel({
				title: "",
				url: "https://github.com/zibyn/orqestra/pull/208/files",
			}),
		).toBe("zibyn/orqestra#208");
		expect(
			linkLabel({
				title: "",
				url: "https://gitlab.com/group/sub/project/-/merge_requests/12",
			}),
		).toBe("group/sub/project!12");
		expect(
			linkLabel({
				title: "",
				url: "https://bitbucket.org/team/repo/pull-requests/7",
			}),
		).toBe("team/repo#7");
		expect(
			linkLabel({
				title: "",
				url: "https://github.com/zibyn/orqestra/issues/12",
			}),
		).toBe("zibyn/orqestra#12");
	});

	it("falls back to host and path without scheme, www or trailing slash", () => {
		expect(
			linkLabel({
				title: "",
				url: "https://www.example.com/docs/start/?tab=1#top",
			}),
		).toBe("example.com/docs/start");
		expect(linkLabel({ title: "", url: "https://example.com/" })).toBe(
			"example.com",
		);
		expect(linkLabel({ title: "", url: "not a url" })).toBe("not a url");
	});
});
