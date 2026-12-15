import { describe, expect, it } from "bun:test";
import { projectPrompt } from "./project.ts";

describe("projectPrompt", () => {
	it("names the Project and includes the Brief", () => {
		const prompt = projectPrompt("Paper", "Goal: reproduce the result.");
		expect(prompt).toContain("Paper");
		expect(prompt).toContain("Goal: reproduce the result.");
	});

	it("names an empty Brief's Project without inventing content", () => {
		const prompt = projectPrompt("Paper", "");
		expect(prompt).toContain("Paper");
		expect(prompt).not.toContain("project_brief");
	});

	it("appends the Agent Member's guidance and runMode after the Brief", () => {
		const prompt = projectPrompt("Paper", "Goal: reproduce the result.", {
			guidance: "Cite primary sources.",
			runMode: "plan_first",
		});
		expect(prompt.indexOf("Cite primary sources.")).toBeGreaterThan(
			prompt.indexOf("Goal: reproduce the result."),
		);
		expect(prompt).toContain("plan_first");
		expect(prompt).toContain("ask_user");
		expect(prompt).toContain("Question");
	});

	it("describes each runMode as guidance and omits an empty guidance", () => {
		const plan = projectPrompt("Paper", "", {
			guidance: "",
			runMode: "plan_first",
		});
		const ask = projectPrompt("Paper", "", {
			guidance: "",
			runMode: "ask_sensitive",
		});
		const auto = projectPrompt("Paper", "", {
			guidance: "",
			runMode: "auto_until_review",
		});
		expect(plan).not.toContain("project_guidance");
		for (const [prompt, mode, keyword] of [
			[plan, "plan_first", "plan"],
			[ask, "ask_sensitive", "sensitive"],
			[auto, "auto_until_review", "review"],
		] as const) {
			expect(prompt).toContain(mode);
			expect(prompt).toContain(keyword);
			expect(prompt).toContain("ask_user");
		}
	});
});
