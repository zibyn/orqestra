import type { ToolPolicy } from "@orqestra/agents/shared";
import { describe, expect, it } from "vitest";
import {
	explicitToolGroupSelection,
	setToolPolicyGroup,
	toolGroupSummary,
	type WorkspaceAgentSkills,
	workspaceAgentConfigInput,
} from "./agent-config";

const pdfId = "00000000-0000-4000-8000-000000000001";
const docId = "00000000-0000-4000-8000-000000000002";
const missingId = "00000000-0000-4000-8000-000000000099";

const choices: WorkspaceAgentSkills = {
	allowedSkillIds: [pdfId, docId],
	skills: [
		{ id: pdfId, name: "pdf", description: "PDFs", available: true },
		{ id: docId, name: "doc", description: "Docs", available: false },
	],
};

describe("workspaceAgentConfigInput", () => {
	it("preserves the stored allowedSkillIds when the Agent Definition cannot be read", () => {
		const input = workspaceAgentConfigInput(
			{
				guidance: "Cite primary sources.",
				inherit: false,
				selectedSkillIds: [pdfId],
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
				{ guidance: "", inherit: false, selectedSkillIds: [] },
				choices,
			),
		).toEqual({ guidance: "", allowedSkillIds: [] });
	});

	it("sends the selected platform Skill IDs or inheritance when choices are available", () => {
		expect(
			workspaceAgentConfigInput(
				{
					guidance: "",
					inherit: false,
					selectedSkillIds: [pdfId, missingId],
				},
				choices,
			),
		).toEqual({
			guidance: "",
			allowedSkillIds: [pdfId],
		});
		expect(
			workspaceAgentConfigInput(
				{
					guidance: "",
					inherit: true,
					selectedSkillIds: [pdfId],
				},
				choices,
			),
		).toEqual({
			guidance: "",
			allowedSkillIds: null,
		});
	});
});

describe("tool policy editing", () => {
	const policy: ToolPolicy = {
		builtin: ["search"],
		mcp: "all",
		skills: [pdfId],
		personal: true,
	};

	it("changes one group without touching the others", () => {
		expect(setToolPolicyGroup(policy, "mcp", [])).toEqual({
			builtin: ["search"],
			mcp: [],
			skills: [pdfId],
			personal: true,
		});
		expect(setToolPolicyGroup(policy, "builtin", [])).toEqual({
			builtin: [],
			mcp: "all",
			skills: [pdfId],
			personal: true,
		});
		expect(setToolPolicyGroup(policy, "skills", [])).toEqual({
			builtin: ["search"],
			mcp: "all",
			skills: [],
			personal: true,
		});
	});

	it("retains a configured or unavailable list when switching a group off All", () => {
		const groupChoices = [
			{ id: "search", name: "search", available: true },
			{ id: "parse", name: "parse", available: false },
		];
		expect(explicitToolGroupSelection(undefined, groupChoices)).toEqual([
			"search",
			"parse",
		]);
		expect(explicitToolGroupSelection([missingId], groupChoices)).toEqual([
			missingId,
		]);
	});

	it("summarizes all, none and explicit selections with unavailable items", () => {
		const groupChoices = [
			{ id: "search", name: "search", available: true },
			{ id: "parse", name: "parse", available: false },
		];
		expect(toolGroupSummary("all", groupChoices)).toEqual({
			all: true,
			count: 2,
			selected: groupChoices,
			unavailable: [],
		});
		expect(toolGroupSummary([], groupChoices)).toEqual({
			all: false,
			count: 0,
			selected: [],
			unavailable: [],
		});
		expect(
			toolGroupSummary(["search", "parse", missingId], groupChoices),
		).toEqual({
			all: false,
			count: 3,
			selected: [
				groupChoices[0],
				groupChoices[1],
				{ id: missingId, name: missingId, available: false },
			],
			unavailable: [
				groupChoices[1],
				{ id: missingId, name: missingId, available: false },
			],
		});
	});
});
