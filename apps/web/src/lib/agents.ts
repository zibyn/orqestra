import { m } from "#/paraglide/messages";

/** How a Project Agent session stands, as `GET /api/agents/runs` derives it from the Conversation. */
export type AgentRunStatus = "running" | "waiting" | "failed" | "idle";

export const agentRunStatuses: AgentRunStatus[] = [
	"running",
	"waiting",
	"failed",
	"idle",
];

export const isAgentRunStatus = (value: unknown): value is AgentRunStatus =>
	typeof value === "string" && (agentRunStatuses as string[]).includes(value);

export const agentRunStatusLabels: Record<AgentRunStatus, () => string> = {
	running: m.agents_run_status_running,
	waiting: m.agents_run_status_waiting,
	failed: m.agents_run_status_failed,
	idle: m.agents_run_status_idle,
};

/** One global Agents row, as `GET /api/agents/runs` returns it. */
export type AgentRun = {
	id: string;
	kind: "issue" | "project";
	projectId: string;
	projectName: string;
	projectState: "active" | "archived" | "deleting";
	issueId: string | null;
	issueNumber: number | null;
	issueTitle: string | null;
	title: string | null;
	agentId: string;
	agentName: string;
	status: AgentRunStatus;
	awaitingReply: boolean;
	failure: "spending_limit" | "error" | null;
	updatedAt: string | Date;
	canStop: boolean;
};

/** What a row names: `#N title` for an Issue comment session, else the private Project chat's title. */
export const agentRunTitle = (run: AgentRun) =>
	run.kind === "issue" && run.issueId
		? `#${run.issueNumber} ${run.issueTitle ?? ""}`.trim()
		: (run.title ?? m.untitled_conversation());
