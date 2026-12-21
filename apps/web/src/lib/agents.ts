import { agentStatusLabels } from "#/lib/issues";
import { m } from "#/paraglide/messages";

/** How a Workspace Agent session stands, as `GET /api/agents/runs` derives it from the Conversation. */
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
	kind: "issue" | "workspace";
	workspaceId: string;
	workspaceName: string;
	workspaceState: "active" | "archived" | "deleting";
	issueId: string | null;
	issueNumber: number | null;
	issueTitle: string | null;
	title: string | null;
	agentId: string;
	agentName: string;
	status: AgentRunStatus;
	awaitingReply: boolean;
	questionId: string | null;
	questionMessageId: number | null;
	failure: "spending_limit" | "error" | null;
	updatedAt: string | Date;
	canStop: boolean;
};

/** One Agent Member row, as `GET /api/agents/members` returns it. */
export type AgentMember = {
	workspaceId: string;
	workspaceName: string;
	workspaceState: "active" | "archived" | "deleting";
	agentId: string;
	agentName: string;
	agentDescription: string;
	role: "editor" | "viewer";
	sponsorUserId: string;
	sponsorName: string;
	status: AgentRunStatus;
	/** Sessions that are not idle. */
	activeCount: number;
	totalCount: number;
};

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
			return `issue-question-${run.questionMessageId}`;
		if (run.questionId) return `issue-question-${run.questionId}`;
		return "issue-question";
	}
	if (run.status === "running" || run.status === "failed")
		return `issue-execution-${run.id}`;
	return undefined;
}

/** What a row names: `#N title` for an Issue comment session, else the private Workspace chat's title. */
export const agentRunTitle = (run: AgentRun) =>
	run.kind === "issue" && run.issueId
		? `#${run.issueNumber} ${run.issueTitle ?? ""}`.trim()
		: (run.title ?? m.untitled_conversation());
