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
});
