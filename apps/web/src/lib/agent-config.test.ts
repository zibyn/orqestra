import { describe, expect, it } from "vitest";
import {
	type WorkspaceAgentDefinitionPreview,
	workspaceAgentConfigInput,
} from "./agent-config";

const preview: WorkspaceAgentDefinitionPreview = {
	instructions: "You are a careful assistant.",
	allowedSkills: ["pdf", "doc"],
	skills: [{ name: "pdf", description: "PDFs" }],
	tools: [],
	mcpServers: [],
};

describe("workspaceAgentConfigInput", () => {
	it("preserves the stored allowedSkillIds when the Agent Definition cannot be read", () => {
		const input = workspaceAgentConfigInput(
			{
				guidance: "Cite primary sources.",
				runMode: "plan_first",
				inherit: false,
				selectedSkills: ["pdf"],
			},
			null,
		);
		expect(input).toEqual({
			guidance: "Cite primary sources.",
			runMode: "plan_first",
		});
	});

	it("sends the selected Skill subset or inheritance when the preview is available", () => {
		expect(
			workspaceAgentConfigInput(
				{
					guidance: "",
					runMode: "ask_sensitive",
					inherit: false,
					selectedSkills: ["pdf"],
				},
				preview,
			),
		).toEqual({
			guidance: "",
			runMode: "ask_sensitive",
			allowedSkillIds: ["pdf"],
		});
		expect(
			workspaceAgentConfigInput(
				{
					guidance: "",
					runMode: "ask_sensitive",
					inherit: true,
					selectedSkills: ["pdf"],
				},
				preview,
			),
		).toEqual({
			guidance: "",
			runMode: "ask_sensitive",
			allowedSkillIds: null,
		});
	});
});
