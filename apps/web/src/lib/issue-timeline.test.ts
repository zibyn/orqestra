import { describe, expect, it } from "vitest";
import type { Comment } from "./comments";
import { mergeCommentPages, mergeTimeline } from "./issue-timeline";
import type { IssueEvent } from "./issues";

/** A comment with only what the timeline reads. */
const comment = (id: number, createdAt: string): Comment => ({
	id,
	authorKind: "user",
	authorId: "ada",
	text: `comment ${id}`,
	message: {},
	mentions: [],
	attachments: [],
	replyToId: null,
	sourceConversationId: null,
	sourceMessageId: null,
	createdAt: new Date(createdAt),
});

/** An Activity event with only what the timeline reads. */
const event = (id: string, createdAt: string): IssueEvent => ({
	id,
	workspaceId: "w1",
	actorKind: "user",
	actorId: "ada",
	kind: "status_changed",
	subjectKind: "issue",
	subjectId: "i1",
	payload: {},
	createdAt: new Date(createdAt),
});

describe("mergeTimeline", () => {
	it("orders comments and activity events oldest first", () => {
		// the comments api answers newest-first; Activity comes oldest-first
		const timeline = mergeTimeline(
			[comment(2, "2026-01-01T10:03:00Z"), comment(1, "2026-01-01T10:01:00Z")],
			[
				event("event-b", "2026-01-01T10:02:00Z"),
				event("event-a", "2026-01-01T10:00:00Z"),
			],
		);
		expect(
			timeline.map((item) =>
				item.kind === "comment" ? item.comment.id : item.event.id,
			),
		).toEqual(["event-a", 1, "event-b", 2]);
	});

	it("keeps a stable order for items sharing a timestamp", () => {
		const at = "2026-01-01T10:00:00Z";
		const timeline = mergeTimeline(
			[comment(5, at), comment(4, at)],
			[event("event-b", at), event("event-a", at)],
		);
		expect(
			timeline.map((item) =>
				item.kind === "comment" ? item.comment.id : item.event.id,
			),
		).toEqual(["event-a", "event-b", 4, 5]);
	});
});

describe("mergeCommentPages", () => {
	it("prepends an older page without reordering the loaded comments", () => {
		// "Load earlier" asks for the page after the newest one, so its comments are older
		const merged = mergeCommentPages(
			[comment(3, "2026-01-01T10:03:00Z"), comment(2, "2026-01-01T10:02:00Z")],
			[comment(1, "2026-01-01T10:01:00Z")],
		);
		expect(merged.map((item) => item.id)).toEqual([3, 2, 1]);
		expect(
			mergeTimeline(merged, []).map(
				(item) => item.kind === "comment" && item.comment.id,
			),
		).toEqual([1, 2, 3]);
	});

	it("appends a new reply at the bottom and keeps the already-loaded history", () => {
		const loaded = mergeCommentPages(
			[comment(3, "2026-01-01T10:03:00Z"), comment(2, "2026-01-01T10:02:00Z")],
			[comment(1, "2026-01-01T10:01:00Z")],
		);
		// the reload after posting answers with the newest page, which overlaps the loaded one
		const reloaded = mergeCommentPages(loaded, [
			comment(4, "2026-01-01T10:04:00Z"),
			comment(3, "2026-01-01T10:03:00Z"),
		]);
		expect(reloaded.map((item) => item.id)).toEqual([4, 3, 2, 1]);
		expect(
			mergeTimeline(reloaded, []).map(
				(item) => item.kind === "comment" && item.comment.id,
			),
		).toEqual([1, 2, 3, 4]);
	});
});
