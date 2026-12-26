import { describe, expect, it } from "vitest";
import { personalSkillReadiness } from "./personal-skill-readiness";

describe("personalSkillReadiness", () => {
	it("reports a missing runtime environment when no Sandbox Provider is configured", () => {
		expect(
			personalSkillReadiness(
				{ sandboxReady: false, scriptsAvailable: false },
				{ hasScripts: false },
			),
		).toEqual({ sandboxNotReady: true, scriptsUnavailable: false });
	});

	it("reports scripts unavailable only for a Skill whose version has scripts and no Script Template", () => {
		expect(
			personalSkillReadiness(
				{ sandboxReady: true, scriptsAvailable: false },
				{ hasScripts: true },
			),
		).toEqual({ sandboxNotReady: false, scriptsUnavailable: true });
		expect(
			personalSkillReadiness(
				{ sandboxReady: true, scriptsAvailable: false },
				{ hasScripts: false },
			),
		).toEqual({ sandboxNotReady: false, scriptsUnavailable: false });
	});

	it("reports both ready when the Sandbox Provider and Script Template are configured", () => {
		expect(
			personalSkillReadiness(
				{ sandboxReady: true, scriptsAvailable: true },
				{ hasScripts: true },
			),
		).toEqual({ sandboxNotReady: false, scriptsUnavailable: false });
	});
});
