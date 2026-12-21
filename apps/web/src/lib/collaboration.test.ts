import { describe, expect, it } from "vitest";
import { type WorkItem, workItemHash, workSections } from "./collaboration";

const workItem = (
	id: string,
	kind: WorkItem["kind"],
	categories: WorkItem["categories"],
	overrides: Partial<WorkItem> = {},
): WorkItem => ({
	id,
	kind,
	categories,
	workspaceId: "w1",
	workspaceName: "Workspace",
	workspaceState: "active",
	issueId: "i1",
	issueNumber: 1,
	issueTitle: "Issue",
	issueStatus: "open",
	agentId: "a1",
	agentName: "Agent",
	conversationId: "c1",
	questionId: null,
	deliverableId: null,
	messageId: null,
	subjectKind: null,
	subjectId: null,
	hash: undefined,
	attentionId: null,
	readAt: null,
	unread: false,
	reviewedAt: null,
	failure: null,
	actorKind: null,
	actorId: null,
	actorName: null,
	createdAt: "2026-01-01T00:00:00.000Z",
	updatedAt: "2026-01-01T00:00:00.000Z",
	...overrides,
});

describe("workItemHash", () => {
	it("locates the exact Agent Question, delivery or execution, never a first-child default", () => {
		expect(
			workItemHash(
				workItem("q1", "question", ["needs_me"], {
					questionId: "q1",
					messageId: 55,
				}),
			),
		).toBe("issue-question-55");
		expect(
			workItemHash(
				workItem("q2", "question", ["needs_me"], { questionId: "q2" }),
			),
		).toBe("issue-question-q2");
		expect(
			workItemHash(
				workItem("d1", "delivery", ["delivery"], {
					deliverableId: "d1",
					messageId: 66,
				}),
			),
		).toBe("issue-delivery-66");
		expect(
			workItemHash(
				workItem("e1", "execution", ["in_progress"], {
					conversationId: "conv-1",
				}),
			),
		).toBe("issue-execution-conv-1");
		expect(
			workItemHash(
				workItem("f1", "run_failed", ["needs_me"], {
					conversationId: "conv-2",
				}),
			),
		).toBe("issue-execution-conv-2");
		expect(
			workItemHash(workItem("draft", "draft", ["needs_me"])),
		).toBeUndefined();
		expect(
			workItemHash(
				workItem("s1", "assigned", ["needs_me"], {
					subjectKind: "issue",
					subjectId: "i1",
				}),
			),
		).toBeUndefined();
	});
});

describe("workSections", () => {
	it("groups work into needs me, in progress and recent deliveries without repeating a source", () => {
		const items = [
			workItem("q1", "question", ["needs_me"]),
			workItem("e1", "execution", ["in_progress"]),
			workItem("d1", "delivery", ["needs_me", "delivery"]),
			workItem("d2", "delivery", ["delivery"]),
			workItem("draft", "draft", ["needs_me"]),
		];
		const sections = workSections(items);
		expect(sections.needs_me.map((item) => item.id)).toEqual([
			"q1",
			"d1",
			"draft",
		]);
		expect(sections.in_progress.map((item) => item.id)).toEqual(["e1"]);
		expect(sections.delivery.map((item) => item.id)).toEqual(["d1", "d2"]);
	});
});
