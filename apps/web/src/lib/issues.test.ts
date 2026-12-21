import { describe, expect, it } from "vitest";
import { m } from "#/paraglide/messages";
import {
	issueAgentStatus,
	issueExecutionsStatus,
	issueStatusChangeText,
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

describe("issueExecutionsStatus", () => {
	const execution = (
		status: "idle" | "running" | "failed",
		awaitingReply = false,
	) => ({
		agentId: "a",
		conversationId: "c",
		status,
		awaitingReply,
		question: null,
		failure: null,
	});

	it("summarizes several executions with running, then waiting, then failed, else idle", () => {
		expect(issueExecutionsStatus([])).toBe("idle");
		expect(issueExecutionsStatus([execution("idle")])).toBe("idle");
		expect(
			issueExecutionsStatus([execution("failed"), execution("idle")]),
		).toBe("failed");
		expect(
			issueExecutionsStatus([execution("failed"), execution("idle", true)]),
		).toBe("waiting");
		expect(
			issueExecutionsStatus([execution("idle", true), execution("running")]),
		).toBe("running");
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
