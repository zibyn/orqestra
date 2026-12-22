import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = join(import.meta.dirname, "..", "..", "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");
const conversations = read("packages/conversations/src/index.ts");
const serve = read("packages/conversations/src/serve.ts");
const issues = read("packages/workspaces/src/issues.ts");
const shared = read("packages/workspaces/src/shared.ts");
const conversationsShared = read("packages/conversations/src/shared.ts");
const uploads = read("packages/conversations/src/uploads.ts");

describe("shared helper guardrails", () => {
	it("keeps the Issue advisory lock in one place", () => {
		expect(
			issues.match(/hashtextextended\(\$\{`issue:\$\{issueId\}`\}/g),
		).toHaveLength(1);
		expect(conversations).not.toContain("hashtextextended(`${`issue:");
		expect(serve).not.toContain("hashtextextended(`${`issue:");
	});

	it("keeps attachment naming in uploads freeName", () => {
		expect(uploads).toContain("export function freeName(");
		expect(conversations).not.toContain("function freeFileName");
		expect(serve).not.toContain("function freeAttachmentName");
	});

	it("keeps the ask_user parser in one module", () => {
		expect(shared.match(/export function askedQuestion\(/g)).toHaveLength(1);
		expect(conversationsShared).not.toMatch(/function askedQuestion\(/);
		expect(conversations).not.toMatch(
			/function (askedQuestion|askedQuestionOf)\(/,
		);
		expect(serve).not.toMatch(/function (askedQuestion|askedQuestionOf)\(/);
	});

	it("keeps one execution authority helper", () => {
		expect(conversations).not.toContain("executionAllowed");
		expect(serve).not.toContain("executionAllowed");
	});

	it("keeps the shared comment root lookup in sharedCommentsId", () => {
		const inline =
			/select\(\{ id: conversation\.id \}\)[\s\S]{0,400}?eq\(conversation\.purpose, "issue_comments"\)/;
		expect(conversations).not.toMatch(inline);
		expect(serve).not.toMatch(inline);
		expect(conversations).toMatch(/sharedCommentsId\(/);
		expect(serve).toMatch(/sharedCommentsId\(/);
	});

	it("writes assigned attention only from the Participant path", () => {
		expect(issues).toContain("recordAssignedAttentionIn(");
		expect(read("apps/api/src/issues.ts")).not.toContain(
			"recordAssignedAttention(",
		);
		expect(read("apps/worker/src/runtime/issue.ts")).not.toContain(
			"recordAssignedAttention(",
		);
		expect(conversations).not.toContain("recordAssignedAttention(");
	});

	it("keeps the closed Issue message behind issueClosedError", () => {
		expect(issues).toContain(
			'"This Issue is closed. Reopen it before starting work."',
		);
		expect(conversations).not.toContain('"This Issue is closed.');
		expect(serve).not.toContain('"This Issue is closed.');
	});

	it("defines the delivery budget once in the schema", () => {
		expect(read("packages/db/src/schema.ts")).toContain(
			"export const MAX_AGENT_DELIVERIES = 8;",
		);
		expect(conversations).not.toMatch(/MAX_AGENT_DELIVERIES\s*=\s*\d/);
	});
});
