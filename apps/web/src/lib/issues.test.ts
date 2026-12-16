import { describe, expect, it } from "vitest";
import { issueAgentStatus } from "./issues";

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
