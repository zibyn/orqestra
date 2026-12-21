import { describe, expect, it } from "vitest";
import { issueAgentStatus, issueExecutionsStatus } from "./issues";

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
