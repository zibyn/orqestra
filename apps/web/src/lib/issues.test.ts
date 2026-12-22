import { describe, expect, it } from "vitest";
import { m } from "#/paraglide/messages";
import {
	canTriggerIssueWork,
	issueAgentStatus,
	issueHash,
	issueHashTarget,
	issueStatusChangeText,
	shouldStopOnTakeOver,
	statusValueLabel,
} from "./issues";

describe("issueAgentStatus", () => {
	it("summarizes the conversation as running, waiting, failed or idle", () => {
		expect(issueAgentStatus({ status: "running", awaitingReply: false })).toBe(
			"running",
		);
		expect(issueAgentStatus({ status: "running", awaitingReply: true })).toBe(
			"running",
		);
		expect(issueAgentStatus({ status: "idle", awaitingReply: true })).toBe(
			"waiting",
		);
		expect(issueAgentStatus({ status: "idle", awaitingReply: false })).toBe(
			"idle",
		);
		expect(issueAgentStatus({ status: "failed", awaitingReply: false })).toBe(
			"failed",
		);
		expect(issueAgentStatus({ status: "failed", awaitingReply: true })).toBe(
			"failed",
		);
	});
});

describe("issueHash", () => {
	it("builds the exact element id of a Question, delivery or execution", () => {
		expect(issueHash("question", 55)).toBe("issue-question-55");
		expect(issueHash("question", "q2")).toBe("issue-question-q2");
		expect(issueHash("delivery", 66)).toBe("issue-delivery-66");
		expect(issueHash("execution", "conv-1")).toBe("issue-execution-conv-1");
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
