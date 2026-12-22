import { describe, expect, it } from "vitest";
import { m } from "#/paraglide/messages";
import {
	buildShare,
	canShareConversation,
	shareErrorText,
	sharePrivateVisibility,
	shareVisibility,
} from "./share";

describe("canShareConversation", () => {
	it("offers sharing only for a personal top-level Conversation that is not Incognito", () => {
		expect(
			canShareConversation({
				workspace: null,
				incognito: false,
				purpose: "conversation",
			}),
		).toBe(true);
		expect(
			canShareConversation({
				workspace: { id: "w1" },
				incognito: false,
				purpose: "conversation",
			}),
		).toBe(false);
		expect(
			canShareConversation({
				workspace: null,
				incognito: true,
				purpose: "conversation",
			}),
		).toBe(false);
		expect(
			canShareConversation({
				workspace: null,
				incognito: false,
				purpose: "issue_comments",
			}),
		).toBe(false);
	});
});

describe("buildShare", () => {
	it("builds one share for an existing Issue with only the selected material", () => {
		expect(
			buildShare({
				issueId: "issue-1",
				fileIds: ["file-1", "file-1", "file-2"],
				snippets: [
					{
						conversationId: "c1",
						messageId: 7,
						text: "selected text",
					},
				],
				sandboxPaths: ["/workspace/out/data.csv"],
			}),
		).toEqual({
			ok: true,
			body: {
				issueId: "issue-1",
				fileIds: ["file-1", "file-2"],
				snippets: [
					{ conversationId: "c1", messageId: 7, text: "selected text" },
				],
				sandboxPaths: ["/workspace/out/data.csv"],
			},
		});
	});

	it("keeps a new Issue's Status and Participants from the form", () => {
		expect(
			buildShare({
				issueTitle: "With people",
				issueStatus: "open",
				participantIds: [
					{ actorKind: "user", actorId: "ada" },
					{ actorKind: "agent", actorId: "plain" },
				],
				fileIds: ["file-1"],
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
				fileIds: ["file-1"],
			},
		});
	});

	it("builds a new Issue in the same submission with a title and body", () => {
		expect(
			buildShare({
				issueTitle: "  New work  ",
				issueBody: "Draft",
				fileIds: ["file-1"],
			}),
		).toEqual({
			ok: true,
			body: {
				issue: { title: "New work", body: "Draft" },
				fileIds: ["file-1"],
			},
		});
	});

	it("refuses missing material, title or Issue", () => {
		expect(buildShare({ issueId: "i1" })).toEqual({
			ok: false,
			field: "materials",
		});
		expect(buildShare({ issueTitle: "  ", fileIds: ["file-1"] })).toEqual({
			ok: false,
			field: "title",
		});
		expect(buildShare({ issueId: "", fileIds: ["file-1"] })).toEqual({
			ok: false,
			field: "issue",
		});
		expect(buildShare({ issueId: "  ", fileIds: ["file-1"] })).toEqual({
			ok: false,
			field: "issue",
		});
	});
});

describe("share visibility and errors", () => {
	it("states the destination Workspace and what is copied for private material", () => {
		expect(shareVisibility("Paper")).toContain("Paper");
		expect(shareVisibility("Paper")).not.toBe("Paper");
		expect(sharePrivateVisibility("Paper")).toContain("Paper");
		expect(sharePrivateVisibility("Paper")).not.toBe(shareVisibility("Paper"));
	});

	it("maps server error codes to readable messages", () => {
		const error = (code: string) => ({
			value: { errors: { fileIds: { code } } },
		});
		expect(shareErrorText(error("incognito"))).toBe(m.share_error_incognito());
		expect(shareErrorText(error("not_selected"))).toBe(
			m.share_error_not_selected(),
		);
		expect(shareErrorText(error("invalid_path"))).toBe(
			m.share_error_invalid_path(),
		);
		expect(shareErrorText(error("unknown_code"))).toBe(m.share_error_unknown());
	});
});
