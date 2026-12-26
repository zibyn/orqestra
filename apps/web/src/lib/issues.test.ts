import { describe, expect, it } from "vitest";
import { m } from "#/paraglide/messages";
import {
	canTriggerIssueWork,
	issueCommentAnchor,
	issueHash,
	issueHashTarget,
	issueStatusChangeText,
	resolveIssueHash,
	shouldStopOnTakeOver,
	statusValueLabel,
} from "./issues";

describe("issueHash", () => {
	it("builds the exact element id of a Question, delivery or execution", () => {
		expect(issueHash("question", 55)).toBe("issue-question-55");
		expect(issueHash("question", "q2")).toBe("issue-question-q2");
		expect(issueHash("delivery", 66)).toBe("issue-delivery-66");
		expect(issueHash("execution", "conv-1")).toBe("issue-execution-conv-1");
	});
});

describe("issueCommentAnchor", () => {
	it("uses the delivery anchor for an explicit Deliverable's public comment", () => {
		expect(issueCommentAnchor(66, false)).toBe("issue-comment-66");
		expect(issueCommentAnchor(66, true)).toBe("issue-delivery-66");
	});
});

describe("resolveIssueHash", () => {
	const rendered =
		(...ids: string[]) =>
		(id: string) =>
			ids.includes(id);

	it("focuses an element already rendered on the page", () => {
		expect(
			resolveIssueHash({
				hash: "issue-comment-7",
				hasElement: rendered("issue-comment-7"),
				deliverables: [],
			}),
		).toEqual({ kind: "focus", id: "issue-comment-7" });
		expect(
			resolveIssueHash({
				hash: "issue-execution-conv-1",
				hasElement: rendered("issue-execution-conv-1"),
				deliverables: [],
			}),
		).toEqual({ kind: "focus", id: "issue-execution-conv-1" });
	});

	it("falls back to the question area for the question hash and its variants", () => {
		expect(
			resolveIssueHash({
				hash: "issue-question",
				hasElement: () => false,
				deliverables: [],
			}),
		).toEqual({ kind: "question" });
		expect(
			resolveIssueHash({
				hash: "issue-question-55",
				hasElement: () => false,
				deliverables: [],
			}),
		).toEqual({ kind: "question" });
	});

	it("loads a comment beyond the loaded page by its id", () => {
		expect(
			resolveIssueHash({
				hash: "issue-comment-1",
				hasElement: rendered("issue-comment-51", "issue-comment-150"),
				deliverables: [],
			}),
		).toEqual({
			kind: "load-comment",
			commentId: 1,
			anchorId: "issue-comment-1",
		});
	});

	it("maps a Deliverable's comment link to the delivery anchor the page renders", () => {
		expect(
			resolveIssueHash({
				hash: "issue-comment-66",
				hasElement: rendered("issue-delivery-66"),
				deliverables: [{ publicMessageId: 66 }],
			}),
		).toEqual({ kind: "focus", id: "issue-delivery-66" });
	});

	it("returns nothing for an empty hash or an unrendered non-comment target", () => {
		expect(
			resolveIssueHash({
				hash: "",
				hasElement: () => false,
				deliverables: [],
			}),
		).toEqual({ kind: "none" });
		expect(
			resolveIssueHash({
				hash: "issue-delivery-99",
				hasElement: () => false,
				deliverables: [],
			}),
		).toEqual({ kind: "none" });
	});
});

describe("issueHashTarget", () => {
	it("uses the router's hash as the element id without stripping or decoding again", () => {
		expect(issueHashTarget("issue-delivery-66")).toEqual({
			id: "issue-delivery-66",
			questionFallback: false,
		});
		expect(issueHashTarget("issue-execution-conv-1")).toEqual({
			id: "issue-execution-conv-1",
			questionFallback: false,
		});
		expect(issueHashTarget("issue-delivery-50%25")).toEqual({
			id: "issue-delivery-50%25",
			questionFallback: false,
		});
		expect(issueHashTarget("")).toBeNull();
	});

	it("falls back to the question area for the question hash and its variants", () => {
		expect(issueHashTarget("issue-question")).toEqual({
			id: "issue-question",
			questionFallback: true,
		});
		expect(issueHashTarget("issue-question-55")).toEqual({
			id: "issue-question-55",
			questionFallback: true,
		});
		expect(issueHashTarget("issue-question-pending")).toEqual({
			id: "issue-question-pending",
			questionFallback: true,
		});
	});
});

describe("canTriggerIssueWork", () => {
	it("allows starting or handing off work only on an open Issue for a Writer", () => {
		expect(canTriggerIssueWork({ status: "open" }, true)).toBe(true);
		expect(canTriggerIssueWork({ status: "closed" }, true)).toBe(false);
		expect(canTriggerIssueWork({ status: "open" }, false)).toBe(false);
	});
});

describe("shouldStopOnTakeOver", () => {
	const execution = (conversationId: string, stopped = false) => ({
		conversationId,
		stopped,
	});

	it("stops only a current execution, skipping historical or already stopped ones", () => {
		expect(
			shouldStopOnTakeOver(
				[execution("conv-1"), execution("conv-2")],
				"conv-1",
			),
		).toBe(true);
		expect(shouldStopOnTakeOver([execution("conv-1")], "historical")).toBe(
			false,
		);
		expect(shouldStopOnTakeOver([execution("conv-1", true)], "conv-1")).toBe(
			false,
		);
	});
});

describe("issue status labels", () => {
	it("labels open/closed and keeps legacy Status values explained in history", () => {
		expect(statusValueLabel("open")).toBe(m.status_open());
		expect(statusValueLabel("closed")).toBe(m.status_closed());
		expect(statusValueLabel("todo")).toBe(m.status_todo());
		expect(statusValueLabel("doing")).toBe(m.status_doing());
		expect(statusValueLabel("done")).toBe(m.status_done());
		expect(statusValueLabel("canceled")).toBe(m.status_canceled());
		expect(statusValueLabel("custom")).toBe("custom");
	});

	it("describes both new and old Status change events with their values", () => {
		expect(issueStatusChangeText({ from: "todo", to: "done" })).toBe(
			m.activity_status_changed_from_to({
				from: m.status_todo(),
				to: m.status_done(),
			}),
		);
		expect(issueStatusChangeText({ from: "open", to: "closed" })).toBe(
			m.activity_status_changed_from_to({
				from: m.status_open(),
				to: m.status_closed(),
			}),
		);
		expect(issueStatusChangeText({})).toBeNull();
	});
});
