import { describe, expect, it } from "bun:test";
import { workdir } from "./sandbox.ts";
import { workspacePrompt } from "./workspace.ts";

describe("workspacePrompt", () => {
	it("names the Workspace and includes the Brief", () => {
		const prompt = workspacePrompt("Paper", "Goal: reproduce the result.");
		expect(prompt).toContain("Paper");
		expect(prompt).toContain("Goal: reproduce the result.");
	});

	it("names an empty Brief's Workspace without inventing content", () => {
		const prompt = workspacePrompt("Paper", "");
		expect(prompt).toContain("Paper");
		expect(prompt).not.toContain("workspace_brief");
	});

	it("appends the Agent Member's guidance and runMode after the Brief", () => {
		const prompt = workspacePrompt("Paper", "Goal: reproduce the result.", {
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

	it("tells the Agent that /workspace is the Workspace's shared persistent Sandbox and its Issue working directory", () => {
		const prompt = workspacePrompt("Paper", "Goal.", {
			workdir: "/workspace/issues/3/agents/root",
		});
		expect(prompt).toContain("/workspace");
		expect(prompt).toContain("shared persistent Sandbox");
		expect(prompt).toContain("other Members and Runs");
		expect(prompt).toContain(
			"Issue working directory is /workspace/issues/3/agents/root;",
		);
		expect(prompt).toContain("Commit and push");
		expect(prompt).toContain("attach");
	});

	it("builds the full workdir from the root conversation, for a root and its Subagent", () => {
		const issue = {
			id: "issue-1",
			number: 3,
			title: "Issue",
			status: "open" as const,
			participants: [],
			links: [],
			activity: [],
		};
		expect(
			workdir({
				isSubagent: false,
				conversationId: "root",
				rootConversationId: "root",
				issue,
			}),
		).toBe("/workspace/issues/3/agents/root");
		expect(
			workdir({
				isSubagent: true,
				conversationId: "child",
				rootConversationId: "root",
				issue,
			}),
		).toBe("/workspace/issues/3/agents/root/subagents/child");
		expect(
			workdir({
				isSubagent: true,
				conversationId: "child",
				rootConversationId: "root",
			}),
		).toBe("/workspace/subagents/child");
		expect(
			workdir({
				isSubagent: false,
				conversationId: "root",
				rootConversationId: "root",
			}),
		).toBe("/workspace");
	});

	it("describes each runMode as guidance and omits an empty guidance", () => {
		const plan = workspacePrompt("Paper", "", {
			guidance: "",
			runMode: "plan_first",
		});
		const ask = workspacePrompt("Paper", "", {
			guidance: "",
			runMode: "ask_sensitive",
		});
		const auto = workspacePrompt("Paper", "", {
			guidance: "",
			runMode: "auto_until_review",
		});
		expect(plan).not.toContain("workspace_guidance");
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
