import { Badge } from "#/components/ui/badge";
import {
	type AgentRunStatus,
	agentRunStatusLabels,
	agentStatusDotClasses,
} from "#/lib/agents";
import { cn } from "#/lib/utils";

/** An Agent's status badge: shared by the Issue rail, Workspace Overview, and both Agents page views. */
export function AgentStatusBadge({
	status,
	title,
}: {
	status: AgentRunStatus;
	title?: string;
}) {
	return (
		<Badge variant="outline" title={title} className="gap-1.5">
			<span
				className={cn("size-1.5 rounded-full", agentStatusDotClasses[status])}
			/>
			{agentRunStatusLabels[status]()}
		</Badge>
	);
}
