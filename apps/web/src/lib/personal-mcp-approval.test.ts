import { describe, expect, it } from "vitest";
import {
	canApprovePersonalMcpApproval,
	formatPersonalMcpApprovalArguments,
} from "./personal-mcp-approval";

describe("personal MCP approval display", () => {
	it("shows every parameter of a request longer than 4000 characters in full", () => {
		const approval = {
			body: "a".repeat(5000),
			tailField: "visible-to-the-end",
		};
		const shown = formatPersonalMcpApprovalArguments(approval);

		expect(shown.length).toBeGreaterThan(4000);
		expect(shown).not.toContain("…");
		expect(shown).toContain("a".repeat(5000));
		expect(shown).toContain('"tailField": "visible-to-the-end"');
		expect(JSON.parse(shown)).toEqual(approval);
	});
});

describe("personal MCP approval rule", () => {
	it("keeps approval disabled when the server marks the request unapprovable", () => {
		expect(canApprovePersonalMcpApproval({ approvable: false }, true)).toBe(
			false,
		);
	});

	it("requires write access and an approvable request", () => {
		expect(canApprovePersonalMcpApproval({ approvable: true }, false)).toBe(
			false,
		);
		expect(canApprovePersonalMcpApproval({ approvable: true }, true)).toBe(
			true,
		);
	});
});
