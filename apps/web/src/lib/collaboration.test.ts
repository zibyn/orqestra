import { describe, expect, it } from "vitest";
import { m } from "#/paraglide/messages";
import {
	type AttentionItem,
	type AttentionReason,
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
	parentId: null,
	typeId: "t1",
	title: `Issue ${id}`,
	body: "",
	statusId: "s1",
	createdByKind: "user",
	createdById: "u1",
	leadUserId: "u1",
	priority: "normal",
	dueAt: null,
	createdAt: "2026-01-01T00:00:00.000Z",
	updatedAt: "2026-01-01T00:00:00.000Z",
	type: {
		id: "t1",
		name: "Task",
		icon: null,
		color: null,
		position: 0,
		isDefault: true,
	},
	status: { id: "s1", name: "Todo", type: "todo", position: 0 },
	lead: { id: "u1", name: "User", email: null },
	participants: [],
	linkCount: 0,
	subIssueTotal: 0,
	subIssueDone: 0,
	roles,
});

describe("inboxGroupOf", () => {
	it("puts unread mention, assigned, question and run_failed in Priority", () => {
		for (const reason of [
			"mention",
			"assigned",
			"question",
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
			"run_failed",
		] as const)
			expect(inboxGroupOf(attention(`read-${reason}`, reason, true))).toBe(
				"other",
			);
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
	it("lists Leading, Participating, Created and Sponsored agents in order with labels", () => {
		expect(myWorkTabs.map((tab) => tab.value)).toEqual([
			"leading",
			"participating",
			"created",
			"sponsored",
		]);
		expect(myWorkTabs.map((tab) => tab.label())).toEqual([
			m.my_work_tab_leading(),
			m.my_work_tab_participating(),
			m.my_work_tab_created(),
			m.my_work_tab_sponsored(),
		]);
	});

	it("recognises only the four My Work tabs", () => {
		for (const tab of ["leading", "participating", "created", "sponsored"])
			expect(isMyWorkTab(tab)).toBe(true);
		expect(isMyWorkTab("all")).toBe(false);
		expect(isMyWorkTab(undefined)).toBe(false);
	});
});

describe("groupMyWork", () => {
	it("counts and lists each tab, keeping an Issue in every role it has", () => {
		const items = [
			work("both", ["leading", "created"]),
			work("participant", ["participating"]),
			work("sponsored", ["sponsored"]),
			work("lead-only", ["leading"]),
		];
		const groups = groupMyWork(items);
		expect(groups.leading.map((item) => item.id)).toEqual([
			"both",
			"lead-only",
		]);
		expect(groups.participating.map((item) => item.id)).toEqual([
			"participant",
		]);
		expect(groups.created.map((item) => item.id)).toEqual(["both"]);
		expect(groups.sponsored.map((item) => item.id)).toEqual(["sponsored"]);
	});
});
