import { describe, expect, it } from "vitest";
import { m } from "#/paraglide/messages";
import {
	buildHandoff,
	canHandOffConversation,
	handoffErrorText,
	handoffPrivateVisibility,
	handoffVisibility,
	toggleAgent,
} from "./handoff";

describe("toggleAgent", () => {
	it("adds and removes one explicit recipient, keeping order and no duplicates", () => {
		expect(toggleAgent([], "plain")).toEqual(["plain"]);
		expect(toggleAgent(["plain"], "other")).toEqual(["plain", "other"]);
		expect(toggleAgent(["plain", "other"], "plain")).toEqual(["other"]);
		expect(toggleAgent(["plain"], "plain")).toEqual([]);
	});
});

describe("canHandOffConversation", () => {
	it("offers handoff only for a personal top-level Conversation that is not Incognito", () => {
		expect(
			canHandOffConversation({
				workspace: null,
				incognito: false,
				purpose: "conversation",
			}),
		).toBe(true);
		expect(
			canHandOffConversation({
				workspace: { id: "w1" },
				incognito: false,
				purpose: "conversation",
			}),
		).toBe(false);
		expect(
			canHandOffConversation({
				workspace: null,
				incognito: true,
				purpose: "conversation",
			}),
		).toBe(false);
		expect(
			canHandOffConversation({
				workspace: null,
				incognito: false,
				purpose: "issue_comments",
			}),
		).toBe(false);
	});
});

describe("buildHandoff", () => {
	it("builds one handoff for an existing Issue with explicit recipients and selected material", () => {
		expect(
			buildHandoff({
				issueId: "issue-1",
				instruction: "  Compare the pricing  ",
				agentIds: ["plain", "other", "plain"],
				fileIds: ["file-1", "file-1", "file-2"],
				snippets: [
					{
						conversationId: "c1",
						messageId: 7,
						text: "selected text",
					},
				],
				sandboxPaths: ["/workspace/out/data.csv"],
				links: [{ url: "https://example.com", title: "Ref" }],
			}),
		).toEqual({
			ok: true,
			body: {
				issueId: "issue-1",
				instruction: "Compare the pricing",
				agentIds: ["plain", "other"],
				fileIds: ["file-1", "file-2"],
				snippets: [
					{ conversationId: "c1", messageId: 7, text: "selected text" },
				],
				sandboxPaths: ["/workspace/out/data.csv"],
				links: [{ url: "https://example.com", title: "Ref" }],
			},
		});
	});

	it("keeps a new Issue's Status and Participants from the form", () => {
		expect(
			buildHandoff({
				issueTitle: "With people",
				issueStatus: "open",
				participantIds: [
					{ actorKind: "user", actorId: "ada" },
					{ actorKind: "agent", actorId: "plain" },
				],
				instruction: "go",
				agentIds: ["plain"],
			}),
		).toEqual({
			ok: true,
			body: {
				issue: {
					title: "With people",
					status: "open",
					participantIds: [
						{ actorKind: "user", actorId: "ada" },
						{ actorKind: "agent", actorId: "plain" },
					],
				},
				instruction: "go",
				agentIds: ["plain"],
			},
		});
	});

	it("builds a new Issue in the same submission without needing an empty shell first", () => {
		expect(
			buildHandoff({
				issueTitle: "  New work  ",
				issueBody: "Draft",
				instruction: "Start now",
				agentIds: ["plain"],
			}),
		).toEqual({
			ok: true,
			body: {
				issue: { title: "New work", body: "Draft" },
				instruction: "Start now",
				agentIds: ["plain"],
			},
		});
	});

	it("refuses missing recipients, instruction or title", () => {
		expect(
			buildHandoff({ issueId: "i1", instruction: "go", agentIds: [] }),
		).toEqual({ ok: false, field: "targets" });
		expect(
			buildHandoff({ issueId: "i1", instruction: "  ", agentIds: ["plain"] }),
		).toEqual({ ok: false, field: "instruction" });
		expect(
			buildHandoff({
				issueTitle: "  ",
				instruction: "go",
				agentIds: ["plain"],
			}),
		).toEqual({ ok: false, field: "title" });
	});

	it("refuses an existing Issue target when no Issue was chosen", () => {
		expect(
			buildHandoff({ issueId: "", instruction: "go", agentIds: ["plain"] }),
		).toEqual({ ok: false, field: "issue" });
		expect(
			buildHandoff({ issueId: "  ", instruction: "go", agentIds: ["plain"] }),
		).toEqual({ ok: false, field: "issue" });
	});
});

describe("handoff visibility and errors", () => {
	it("states the destination Workspace and what is copied for private material", () => {
		expect(handoffVisibility("Paper")).toContain("Paper");
		expect(handoffVisibility("Paper")).not.toBe("Paper");
		expect(handoffPrivateVisibility("Paper")).toContain("Paper");
		expect(handoffPrivateVisibility("Paper")).not.toBe(
			handoffVisibility("Paper"),
		);
	});

	it("maps server error codes to readable messages", () => {
		const error = (code: string) => ({
			value: { errors: { fileIds: { code } } },
		});
		expect(handoffErrorText(error("incognito"))).toBe(
			m.handoff_error_incognito(),
		);
		expect(handoffErrorText(error("not_selected"))).toBe(
			m.handoff_error_not_selected(),
		);
		expect(handoffErrorText(error("invalid_path"))).toBe(
			m.handoff_error_invalid_path(),
		);
		expect(handoffErrorText(error("spending_limit_reached"))).toBe(
			m.handoff_error_spending_limit(),
		);
		expect(handoffErrorText(error("agent_offline"))).toBe(
			m.handoff_error_agent_offline(),
		);
		expect(handoffErrorText(error("unknown_code"))).toBe(
			m.handoff_error_unknown(),
		);
	});
});
