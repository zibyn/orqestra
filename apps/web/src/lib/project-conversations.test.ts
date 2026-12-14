import { describe, expect, it } from "vitest";
import {
	conversationTitle,
	emptyState,
	groupConversations,
	messageReferences,
	type ProjectConversation,
	projectBanner,
	projectConversationIssueDraft,
	referenceLabel,
} from "./project-conversations";

const conversation = (
	id: string,
	agentId: string | null,
	title: string | null = null,
): ProjectConversation => ({
	id,
	title,
	agentId,
	agent: agentId ? { id: agentId, name: `${agentId} name` } : null,
	unread: false,
	unreadCount: 0,
	createdAt: new Date(2026, 0, 1),
	updatedAt: new Date(2026, 0, 1),
});

describe("groupConversations", () => {
	it("groups chats under their Agent, newest group first", () => {
		const groups = groupConversations([
			conversation("1", "plain"),
			conversation("2", "other"),
			conversation("3", "plain"),
		]);
		expect(groups.map((group) => group.agentId)).toEqual(["plain", "other"]);
		expect(groups[0].name).toBe("plain name");
		expect(groups[0].conversations.map((c) => c.id)).toEqual(["1", "3"]);
		expect(groups[1].conversations.map((c) => c.id)).toEqual(["2"]);
	});
});

describe("emptyState", () => {
	it("shows the empty state only without a chat", () => {
		expect(emptyState([])).toBeTruthy();
		expect(emptyState([conversation("1", "plain")])).toBeUndefined();
	});
});

describe("conversationTitle", () => {
	it("falls back to the untitled label", () => {
		expect(conversationTitle(conversation("1", "plain", "Plans"))).toBe(
			"Plans",
		);
		expect(conversationTitle(conversation("2", "plain"))).toBeTruthy();
	});
});

describe("messageReferences", () => {
	it("keeps only well-formed reference chips", () => {
		expect(
			messageReferences({
				references: [
					{ subjectKind: "issue", subjectId: "i", title: "Discuss" },
					{ subjectKind: "file", subjectId: "f", title: "notes.md" },
					{ subjectKind: "other", subjectId: "x", title: "no" },
				],
			}),
		).toEqual([
			{ subjectKind: "issue", subjectId: "i", title: "Discuss" },
			{ subjectKind: "file", subjectId: "f", title: "notes.md" },
		]);
		expect(messageReferences({ content: "hi" })).toEqual([]);
	});
});

describe("referenceLabel", () => {
	it("names the kind and the title", () => {
		expect(
			referenceLabel({
				subjectKind: "issue",
				subjectId: "i",
				title: "Discuss",
			}),
		).toContain("Discuss");
		expect(
			referenceLabel({
				subjectKind: "file",
				subjectId: "f",
				title: "notes.md",
			}),
		).toContain("notes.md");
	});
});

describe("projectBanner", () => {
	it("marks a private Project Conversation as visible only to its User", () => {
		expect(
			projectBanner({ private: true, project: { name: "Paper" } }),
		).toContain("Paper");
		expect(
			projectBanner({ private: true, project: { name: "Paper" } }),
		).toContain("仅你可见");
		expect(projectBanner({ project: { name: "Paper" } })).toContain("共享");
		expect(projectBanner({ project: null })).toBeUndefined();
	});
});

describe("projectConversationIssueDraft", () => {
	it("falls back to the first User message for the title and joins the text messages", () => {
		const draft = projectConversationIssueDraft({
			title: null,
			messages: [
				{ message: { role: "user", content: "  Plan the launch  " } },
				{ message: { role: "toolResult", content: "ignored" } },
				{ message: { role: "assistant", content: "Sure, here is a plan" } },
			],
		});
		expect(draft.title).toBe("Plan the launch");
		expect(draft.body).toBe("Plan the launch\n\nSure, here is a plan");
	});

	it("keeps only a User message's own text, not the Attachment and references parts the server appends", () => {
		const draft = projectConversationIssueDraft({
			title: null,
			messages: [
				{
					message: {
						role: "user",
						content: [
							{ type: "text", text: "Please plan the launch" },
							{ type: "text", text: "attachment notes" },
							{
								type: "text",
								text: '<references>\n<issue id="i" title="Discuss" status="Todo">\nbody\n</issue>\n</references>',
							},
						],
					},
				},
				{
					message: {
						role: "assistant",
						content: [
							{ type: "text", text: "Here is " },
							{ type: "toolCall", name: "search", arguments: {} },
							{ type: "text", text: "the plan" },
						],
					},
				},
			],
		});
		expect(draft.title).toBe("Please plan the launch");
		expect(draft.body).toBe("Please plan the launch\n\nHere is the plan");
	});

	it("uses the Conversation's title and truncates both to the form's limits", () => {
		const draft = projectConversationIssueDraft({
			title: `  ${"t".repeat(300)}  `,
			messages: [{ message: { role: "user", content: "u".repeat(25_000) } }],
		});
		expect(draft.title).toHaveLength(200);
		expect(draft.body).toHaveLength(20_000);
	});
});
