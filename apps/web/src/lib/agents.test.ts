import { describe, expect, it } from "vitest";
import {
	type AgentRun,
	agentRunSummaryKey,
	summarizeAgentRuns,
} from "./agents";

const run = (
	status: AgentRun["status"],
	projectId: string,
	agentId: string,
): AgentRun => ({
	id: `${projectId}-${agentId}-${status}`,
	kind: "issue",
	projectId,
	projectName: "Paper",
	projectState: "active",
	issueId: null,
	issueNumber: null,
	issueTitle: null,
	title: null,
	agentId,
	agentName: agentId,
	status,
	awaitingReply: status === "waiting",
	failure: status === "failed" ? "error" : null,
	updatedAt: "2026-01-01T00:00:00.000Z",
	canStop: false,
});

describe("summarizeAgentRuns", () => {
	it("aggregates per Project and Agent with waiting > failed > running > idle and active/total counts", () => {
		const summaries = summarizeAgentRuns([
			run("idle", "p1", "a1"),
			run("running", "p1", "a1"),
			run("failed", "p1", "a1"),
			run("waiting", "p1", "a1"),
			run("running", "p1", "a2"),
			run("idle", "p1", "a2"),
			run("idle", "p2", "a1"),
		]);
		expect(summaries[agentRunSummaryKey("p1", "a1")]).toEqual({
			status: "waiting",
			activeCount: 3,
			totalCount: 4,
		});
		expect(summaries[agentRunSummaryKey("p1", "a2")]).toEqual({
			status: "running",
			activeCount: 1,
			totalCount: 2,
		});
		expect(summaries[agentRunSummaryKey("p2", "a1")]).toEqual({
			status: "idle",
			activeCount: 0,
			totalCount: 1,
		});
	});
});
