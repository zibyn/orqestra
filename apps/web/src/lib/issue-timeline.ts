/** The pure ordering of an Issue's Activity timeline: comments and Workspace Events merged oldest-first. */

import type { Comment } from "#/lib/comments";
import type { IssueEvent } from "#/lib/issues";

/** One row of the timeline: a comment or an Activity event, with its time as a number so it sorts. */
export type TimelineItem =
	| { kind: "comment"; at: number; comment: Comment }
	| { kind: "activity"; at: number; event: IssueEvent };

const timeOf = (value: Date | string) => new Date(value).getTime();

/** The id used to break a tie between two rows of the same kind. */
const idOf = (item: TimelineItem) =>
	item.kind === "comment" ? item.comment.id : item.event.id;

/**
 * Oldest first; at the same timestamp an Activity event comes before a comment, and rows of one kind keep their
 * source order (comment ids ascending, event ids ascending) rather than the order the pages happened to arrive in.
 */
function compareTimeline(a: TimelineItem, b: TimelineItem) {
	if (a.at !== b.at) return a.at - b.at;
	if (a.kind !== b.kind) return a.kind === "activity" ? -1 : 1;
	const left = idOf(a);
	const right = idOf(b);
	if (typeof left === "number" && typeof right === "number")
		return left - right;
	return String(left).localeCompare(String(right));
}

/** Comments and Activity events in one timeline, oldest first. */
export function mergeTimeline(
	comments: Comment[],
	activity: IssueEvent[],
): TimelineItem[] {
	return [
		...activity.map(
			(event): TimelineItem => ({
				kind: "activity",
				at: timeOf(event.createdAt),
				event,
			}),
		),
		...comments.map(
			(comment): TimelineItem => ({
				kind: "comment",
				at: timeOf(comment.createdAt),
				comment,
			}),
		),
	].sort(compareTimeline);
}

/**
 * The comments loaded so far with a page just fetched, newest-first as the api orders them. Older pages land after
 * the loaded ones, a reloaded page keeps the history it overlaps, and a duplicate id keeps the fresher copy.
 */
export function mergeCommentPages(
	loaded: Comment[],
	incoming: Comment[],
): Comment[] {
	const byId = new Map<number, Comment>();
	for (const comment of [...loaded, ...incoming]) byId.set(comment.id, comment);
	return [...byId.values()].sort((a, b) => b.id - a.id);
}
