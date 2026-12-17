import { useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { IssueCard } from "#/components/IssueCard";
import { Alert, AlertDescription } from "#/components/ui/alert";
import { Empty, EmptyDescription, EmptyHeader } from "#/components/ui/empty";
import { api, ok } from "#/lib/api";
import {
	type IssueListSummary,
	type IssueStatus,
	issueErrorText,
	issueStatuses,
	statusLabels,
	type WorkspaceMember,
} from "#/lib/issues";
import type { IssueDisplayProperty } from "#/lib/workspace-view";
import { m } from "#/paraglide/messages";

/**
 * The Board: one column per fixed Status in order with its count. Cards move by drag, or by the card menu
 * for keyboard and touch, and scroll horizontally when the screen is narrow.
 */
export function IssueBoard({
	workspaceId,
	issues,
	members,
	display,
	highlightedId,
	onHighlight,
	canWrite,
}: {
	workspaceId: string;
	issues: IssueListSummary[];
	members: WorkspaceMember[];
	display: IssueDisplayProperty[];
	highlightedId: string | null;
	onHighlight: (issueId: string) => void;
	canWrite: boolean;
}) {
	const router = useRouter();
	const [busy, setBusy] = useState("");
	const [error, setError] = useState("");
	const columns = issueStatuses.map((status) => ({
		status,
		label: statusLabels[status](),
	}));

	async function move(issueId: string, status: IssueStatus) {
		setBusy(issueId);
		setError("");
		try {
			await ok(
				api()
					.api.workspaces({ id: workspaceId })
					.issues({ issueId })
					.patch({ status }),
			);
			await router.invalidate();
		} catch (e) {
			setError(issueErrorText(e));
		} finally {
			setBusy("");
		}
	}

	return (
		<div className="flex flex-col gap-2">
			{error && (
				<Alert variant="destructive">
					<AlertDescription>{error}</AlertDescription>
				</Alert>
			)}
			<div className="flex gap-3 overflow-x-auto pb-2">
				{columns.map(({ status, label }) => {
					const column = issues.filter((issue) => issue.status === status);
					return (
						<section
							key={status}
							aria-label={label}
							className="flex w-72 shrink-0 flex-col gap-2 rounded-xl border bg-muted/30 p-2"
							onDragOver={(event) => {
								if (canWrite) event.preventDefault();
							}}
							onDrop={(event) => {
								event.preventDefault();
								if (!canWrite) return;
								const issueId = event.dataTransfer.getData("text/issue-id");
								if (issueId) void move(issueId, status);
							}}
						>
							<header className="flex items-center gap-2 px-1 pt-1 text-sm font-medium">
								<span>{label}</span>
								<span className="ml-auto text-xs text-muted-foreground">
									{column.length}
								</span>
							</header>
							<div className="flex flex-col gap-2">
								{column.length === 0 && (
									<Empty className="gap-0 px-3 py-6">
										<EmptyHeader>
											<EmptyDescription className="text-xs">
												{canWrite ? m.board_drop() : m.board_empty()}
											</EmptyDescription>
										</EmptyHeader>
									</Empty>
								)}
								{column.map((issue) => (
									// biome-ignore lint/a11y/noStaticElementInteractions: a card is dragged, not activated
									<div
										key={issue.id}
										className="flex flex-col gap-1"
										draggable={canWrite}
										onDragStart={(event) => {
											event.dataTransfer.setData("text/issue-id", issue.id);
											event.dataTransfer.effectAllowed = "move";
										}}
									>
										<IssueCard
											workspaceId={workspaceId}
											issue={issue}
											members={members}
											display={display}
											highlighted={highlightedId === issue.id}
											onHighlight={onHighlight}
											canWrite={canWrite}
											busy={busy === issue.id}
											onMove={(issueId, next) => void move(issueId, next)}
										/>
									</div>
								))}
							</div>
						</section>
					);
				})}
			</div>
		</div>
	);
}
