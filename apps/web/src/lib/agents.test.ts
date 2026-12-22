import { describe, expect, it } from "vitest";
import { type AgentRun, agentRunHash } from "./agents";

const run = (overrides: Partial<AgentRun> = {}): AgentRun => ({
	id: "conv-1",
	kind: "issue",
	workspaceId: "w1",
	workspaceName: "Workspace",
	workspaceState: "active",
	issueId: "i1",
	issueNumber: 1,
	issueTitle: "Issue",
	title: null,
	agentId: "a1",
	agentName: "Agent",
	status: "running",
	awaitingReply: false,
	questionId: null,
	questionMessageId: null,
	failure: null,
	updatedAt: new Date("2026-01-01T00:00:00.000Z"),
	canStop: true,
	...overrides,
});

describe("agentRunHash", () => {
	it("locates the exact Question or execution, never just the Issue's first child", () => {
		expect(
			agentRunHash(
				run({
					status: "idle",
					awaitingReply: true,
					questionId: "q1",
					questionMessageId: 55,
				}),
			),
		).toBe("issue-question-55");
		expect(
			agentRunHash(
				run({
					status: "idle",
					awaitingReply: true,
					questionId: "q2",
				}),
			),
		).toBe("issue-question-q2");
		expect(agentRunHash(run({ status: "running" }))).toBe(
			"issue-execution-conv-1",
		);
		expect(agentRunHash(run({ status: "failed", failure: "error" }))).toBe(
			"issue-execution-conv-1",
		);
		expect(
			agentRunHash(run({ kind: "workspace", issueId: null })),
		).toBeUndefined();
	});
});
