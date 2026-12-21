import { describe, expect, it } from "vitest";
import { m } from "#/paraglide/messages";
import {
	type AttentionItem,
	type AttentionReason,
	attentionHash,
	filterInbox,
	groupMyWork,
	inboxGroupOf,
	isMyWorkTab,
	type MyWorkItem,
	type MyWorkTab,
	myWorkTabs,
} from "./collaboration";

const attention = (
	id: string,
	reason: AttentionReason,
	read = false,
): AttentionItem => ({
	id,
	workspaceId: "p1",
	reason,
	subjectKind: "issue",
	subjectId: "i1",
	conversationId: null,
	messageId: null,
	issueId: "i1",
	workspaceName: "Workspace",
	issueNumber: 1,
	issueTitle: `Issue ${id}`,
	conversationTitle: null,
	actorKind: "user",
	actorId: "u1",
	actorName: "User",
	readAt: read ? "2026-01-01T00:00:00.000Z" : null,
	createdAt: "2026-01-01T00:00:00.000Z",
});

const work = (id: string, roles: MyWorkTab[]): MyWorkItem => ({
	kind: "issue",
	id,
	workspaceId: "p1",
	workspaceName: "Workspace",
	number: 1,
	title: `Issue ${id}`,
	body: "",
	status: "todo",
	createdByKind: "user",
	createdById: "u1",
	createdAt: "2026-01-01T00:00:00.000Z",
	updatedAt: "2026-01-01T00:00:00.000Z",
	participants: [],
	linkCount: 0,
	roles,
});

describe("inboxGroupOf", () => {
	it("puts unread mention, assigned, question, delivery and run_failed in Priority", () => {
		for (const reason of [
			"mention",
			"assigned",
			"question",
			"delivery",
			"run_failed",
		] as const)
			expect(inboxGroupOf(attention(reason, reason))).toBe("priority");
	});

	it("puts replies and read items in Other", () => {
		expect(inboxGroupOf(attention("reply", "reply"))).toBe("other");
		for (const reason of [
			"mention",
			"assigned",
			"question",
			"delivery",
			"run_failed",
		] as const)
			expect(inboxGroupOf(attention(`read-${reason}`, reason, true))).toBe(
				"other",
			);
	});
});

describe("attentionHash", () => {
	it("locates each question, delivery and failed execution at its own content", () => {
		expect(
			attentionHash({
				...attention("q", "question"),
				subjectKind: "message",
				subjectId: "55",
				messageId: 55,
			}),
		).toBe("issue-question-55");
		expect(
			attentionHash({
				...attention("d", "delivery"),
				subjectKind: "message",
				subjectId: "66",
				messageId: 66,
			}),
		).toBe("issue-delivery-66");
		expect(
			attentionHash({
				...attention("f", "run_failed"),
				conversationId: "conv-1",
			}),
		).toBe("issue-execution-conv-1");
		expect(attentionHash(attention("m", "mention"))).toBeUndefined();
		// an older question Attention or deep link still enters the question area
		expect(
			attentionHash({
				...attention("old", "question"),
				subjectKind: "issue",
				subjectId: "issue-1",
			}),
		).toBe("issue-question");
	});
});

describe("filterInbox", () => {
	it("splits the loaded rows into Priority and Other in their existing order", () => {
		const items = [
			attention("question", "question"),
			attention("reply", "reply"),
			attention("read-mention", "mention", true),
			attention("assigned", "assigned"),
			attention("read-reply", "reply", true),
		];
		expect(filterInbox(items, "priority").map((item) => item.id)).toEqual([
			"question",
			"assigned",
		]);
		expect(filterInbox(items, "other").map((item) => item.id)).toEqual([
			"reply",
			"read-mention",
			"read-reply",
		]);
	});
});

describe("myWorkTabs", () => {
	it("lists Participating, Created and Sponsored agents in order with labels", () => {
		expect(myWorkTabs.map((tab) => tab.value)).toEqual([
			"participating",
			"created",
			"sponsored",
		]);
		expect(myWorkTabs.map((tab) => tab.label())).toEqual([
			m.my_work_tab_participating(),
			m.my_work_tab_created(),
			m.my_work_tab_sponsored(),
		]);
	});

	it("recognises only the three My Work tabs", () => {
		for (const tab of ["participating", "created", "sponsored"])
			expect(isMyWorkTab(tab)).toBe(true);
		expect(isMyWorkTab("leading")).toBe(false);
		expect(isMyWorkTab("all")).toBe(false);
		expect(isMyWorkTab(undefined)).toBe(false);
	});
});

describe("groupMyWork", () => {
	it("counts and lists each tab, keeping an Issue in every role it has", () => {
		const items = [
			work("both", ["participating", "created"]),
			work("participant", ["participating"]),
			work("sponsored", ["sponsored"]),
			work("created", ["created"]),
		];
		const groups = groupMyWork(items);
		expect(groups.participating.map((item) => item.id)).toEqual([
			"both",
			"participant",
		]);
		expect(groups.created.map((item) => item.id)).toEqual(["both", "created"]);
		expect(groups.sponsored.map((item) => item.id)).toEqual(["sponsored"]);
	});
});
