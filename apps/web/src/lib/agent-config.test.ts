import { describe, expect, it } from "vitest";
import {
	type WorkspaceAgentSkills,
	workspaceAgentConfigInput,
} from "./agent-config";

const choices: WorkspaceAgentSkills = {
	allowedSkills: ["pdf", "doc"],
	skills: [{ name: "pdf", description: "PDFs" }],
};

describe("workspaceAgentConfigInput", () => {
	it("preserves the stored allowedSkillIds when the Agent Definition cannot be read", () => {
		const input = workspaceAgentConfigInput(
			{
				guidance: "Cite primary sources.",
				inherit: false,
				selectedSkills: ["pdf"],
			},
			null,
		);
		expect(input).toEqual({
			guidance: "Cite primary sources.",
		});
	});

	it("keeps an explicit empty skill selection distinct from defaults", () => {
		expect(
			workspaceAgentConfigInput(
				{ guidance: "", inherit: false, selectedSkills: [] },
				choices,
			),
		).toEqual({ guidance: "", allowedSkillIds: [] });
	});

	it("sends the selected Skill subset or inheritance when skill choices are available", () => {
		expect(
			workspaceAgentConfigInput(
				{
					guidance: "",
					inherit: false,
					selectedSkills: ["pdf"],
				},
				choices,
			),
		).toEqual({
			guidance: "",
			allowedSkillIds: ["pdf"],
		});
		expect(
			workspaceAgentConfigInput(
				{
					guidance: "",
					inherit: true,
					selectedSkills: ["pdf"],
				},
				choices,
			),
		).toEqual({
			guidance: "",
			allowedSkillIds: null,
		});
	});
});
