import { describe, expect, it } from "vitest";
import { toolPreviewTimes } from "./tool-preview";

describe("toolPreviewTimes", () => {
	it("shows each personal MCP Server's own checkedAt, never the preview generation time", () => {
		const oldCheck = "2026-01-02T08:00:00.000Z";
		const generated = "2026-06-07T12:34:00.000Z";
		const times = toolPreviewTimes(
			{
				checkedAt: generated,
				personalMcp: [
					{ id: "checked", checkedAt: oldCheck },
					{ id: "unchecked", checkedAt: null },
				],
			},
			(iso) => iso,
		);

		expect(times.generated).toBe(generated);
		expect(times.servers.get("checked")).toBe(oldCheck);
		expect(times.servers.get("checked")).not.toBe(generated);
		expect(times.servers.get("unchecked")).toBeNull();
	});
});
