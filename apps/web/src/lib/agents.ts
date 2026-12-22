import type { api } from "#/lib/api";
import { issueHash } from "#/lib/issues";
import { m } from "#/paraglide/messages";

type AgentRunsResponse = NonNullable<
	Awaited<
		ReturnType<ReturnType<typeof api>["api"]["agents"]["runs"]["get"]>
	>["data"]
>;
type AgentMembersResponse = NonNullable<
	Awaited<
		ReturnType<ReturnType<typeof api>["api"]["agents"]["members"]["get"]>
	>["data"]
>;

/** How an Agent session or execution stands. */
export type AgentStatus = "running" | "waiting" | "failed" | "idle";

export const agentStatuses: AgentStatus[] = [
	"running",
	"waiting",
	"failed",
	"idle",
];

export const isAgentStatus = (value: unknown): value is AgentStatus =>
	typeof value === "string" && (agentStatuses as string[]).includes(value);

/** One execution's state, for the status badge and the comment feed's status line. */
export function agentStatus(execution: {
	status: string;
	awaitingReply: boolean;
}): AgentStatus {
	if (execution.status === "failed") return "failed";
	if (execution.status === "running") return "running";
	if (execution.awaitingReply) return "waiting";
	return "idle";
}

export const agentStatusLabels: Record<AgentStatus, () => string> = {
	idle: m.issue_agent_status_idle,
	running: m.issue_agent_status_running,
	waiting: m.issue_agent_status_waiting,
	failed: m.issue_agent_status_failed,
};

export const agentStatusDotClasses: Record<AgentStatus, string> = {
	running: "bg-signal",
	waiting: "bg-warning",
	failed: "bg-destructive",
	idle: "bg-muted-foreground/50",
};

/** One global Agents row, as `GET /api/agents/runs` returns it. */
export type AgentRun = AgentRunsResponse["items"][number];

/** One Agent Member row, as `GET /api/agents/members` returns it. */
export type AgentMember = AgentMembersResponse[number];

/** The Issue page hash locating this run's exact pending Question or execution. */
export function agentRunHash(
	run: Pick<
		AgentRun,
		| "kind"
		| "issueId"
		| "status"
		| "awaitingReply"
		| "questionId"
		| "questionMessageId"
		| "id"
	>,
): string | undefined {
	if (run.kind !== "issue" || !run.issueId) return undefined;
	if (run.awaitingReply || run.status === "waiting") {
		if (run.questionMessageId !== null)
			return issueHash("question", run.questionMessageId);
		if (run.questionId) return issueHash("question", run.questionId);
		return "issue-question";
	}
	if (run.status === "running" || run.status === "failed")
		return issueHash("execution", run.id);
	return undefined;
}

/** What a row names: `#N title` for an Issue comment session, else the private Workspace chat's title. */
export const agentRunTitle = (run: AgentRun) =>
	run.kind === "issue" && run.issueId
		? `#${run.issueNumber} ${run.issueTitle ?? ""}`.trim()
		: (run.title ?? m.untitled_conversation());
