import { agentStatusLabels } from "#/lib/issues";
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

/** The same status words the Issue Properties rail uses, so every Agent state reads alike. */
export const agentRunStatusLabels: Record<AgentRunStatus, () => string> =
	agentStatusLabels;

export const agentStatusDotClasses: Record<AgentRunStatus, string> = {
	running: "bg-signal",
	waiting: "bg-warning",
	failed: "bg-destructive",
	idle: "bg-muted-foreground/50",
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

/** One Agent Member row, as `GET /api/agents/members` returns it. */
export type AgentMember = {
	projectId: string;
	projectName: string;
	projectState: "active" | "archived" | "deleting";
	agentId: string;
	agentName: string;
	agentDescription: string;
	role: "editor" | "viewer";
	sponsorUserId: string;
	sponsorName: string;
};

/** What an Agent's visible sessions add up to on the roster. */
export type AgentRunSummary = {
	status: AgentRunStatus;
	/** Sessions that are not idle. */
	activeCount: number;
	totalCount: number;
};

export type AgentRunSummaries = Record<string, AgentRunSummary>;

export const agentRunSummaryKey = (projectId: string, agentId: string) =>
	`${projectId}:${agentId}`;

const statusPriority: Record<AgentRunStatus, number> = {
	idle: 0,
	running: 1,
	failed: 2,
	waiting: 3,
};

/** Aggregates sessions per Project and Agent: waiting > failed > running > idle. */
export function summarizeAgentRuns(runs: AgentRun[]): AgentRunSummaries {
	const summaries: AgentRunSummaries = {};
	for (const run of runs) {
		const key = agentRunSummaryKey(run.projectId, run.agentId);
		let summary = summaries[key];
		if (!summary) {
			summary = { status: "idle", activeCount: 0, totalCount: 0 };
			summaries[key] = summary;
		}
		summary.totalCount += 1;
		if (run.status !== "idle") summary.activeCount += 1;
		if (statusPriority[run.status] > statusPriority[summary.status])
			summary.status = run.status;
	}
	return summaries;
}

/** What a row names: `#N title` for an Issue comment session, else the private Project chat's title. */
export const agentRunTitle = (run: AgentRun) =>
	run.kind === "issue" && run.issueId
		? `#${run.issueNumber} ${run.issueTitle ?? ""}`.trim()
		: (run.title ?? m.untitled_conversation());
