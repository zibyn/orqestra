import { describe, expect, it } from "vitest";
import { m } from "#/paraglide/messages";
import { activityKindLabel } from "./labels";

describe("activityKindLabel", () => {
	it("labels Run events with their copy instead of the raw kind", () => {
		expect(activityKindLabel("run_started")).toBe(m.activity_run_started());
		expect(activityKindLabel("run_ended")).toBe(m.activity_run_ended());
	});
});
