import { useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { IssueCard } from "#/components/IssueCard";
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/components/ui/select";
import { api, ok } from "#/lib/api";
import {
	type IssueDetail,
	issueErrorText,
	type ProjectMember,
	type ProjectStatus,
} from "#/lib/issues";
import { m } from "#/paraglide/messages";

/** The Board: one column per Status in position order, with cards moved by drag or the Status picker. */
export function IssueBoard({
	projectId,
	statuses,
	issues,
	members,
	canWrite,
}: {
	projectId: string;
	statuses: ProjectStatus[];
	issues: IssueDetail[];
	members: ProjectMember[];
	canWrite: boolean;
}) {
	const router = useRouter();
	const [busy, setBusy] = useState("");
	const [error, setError] = useState("");

	async function move(issueId: string, statusId: string) {
		setBusy(issueId);
		setError("");
		try {
			await ok(
				api()
					.api.projects({ id: projectId })
					.issues({ issueId })
					.patch({ statusId }),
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
			{error && <p className="text-sm text-destructive">{error}</p>}
			<div className="flex gap-3 overflow-x-auto pb-2">
				{statuses.map((status) => {
					const column = issues.filter(
						(issue) => issue.issue.statusId === status.id,
					);
					return (
						<section
							key={status.id}
							aria-label={status.name}
							className="flex w-72 shrink-0 flex-col gap-2 rounded-xl border bg-muted/30 p-2"
							onDragOver={(event) => {
								if (canWrite) event.preventDefault();
							}}
							onDrop={(event) => {
								event.preventDefault();
								if (!canWrite) return;
								const issueId = event.dataTransfer.getData("text/issue-id");
								if (issueId) void move(issueId, status.id);
							}}
						>
							<header className="flex items-center gap-2 px-1 pt-1 text-sm font-medium">
								<span>{status.name}</span>
								<span className="ml-auto text-xs text-muted-foreground">
									{column.length}
								</span>
							</header>
							<div className="flex flex-col gap-2">
								{column.length === 0 && (
									<p className="rounded-lg border border-dashed px-3 py-6 text-center text-xs text-muted-foreground">
										{canWrite ? m.board_drop() : m.board_empty()}
									</p>
								)}
								{column.map((issue) => (
									// biome-ignore lint/a11y/noStaticElementInteractions: a card is dragged, not activated
									<div
										key={issue.issue.id}
										className="flex flex-col gap-1"
										draggable={canWrite}
										onDragStart={(event) => {
											event.dataTransfer.setData(
												"text/issue-id",
												issue.issue.id,
											);
											event.dataTransfer.effectAllowed = "move";
										}}
									>
										<IssueCard
											projectId={projectId}
											issue={issue}
											members={members}
										/>
										{canWrite && (
											<Select
												items={statuses.map((item) => ({
													value: item.id,
													label: item.name,
												}))}
												value={issue.issue.statusId}
												onValueChange={(value) => {
													if (value && value !== issue.issue.statusId)
														void move(issue.issue.id, value);
												}}
											>
												<SelectTrigger
													size="sm"
													className="w-full"
													disabled={busy === issue.issue.id}
													aria-label={m.issue_move_status()}
												>
													<SelectValue />
												</SelectTrigger>
												<SelectContent>
													<SelectGroup>
														{statuses.map((item) => (
															<SelectItem key={item.id} value={item.id}>
																{item.name}
															</SelectItem>
														))}
													</SelectGroup>
												</SelectContent>
											</Select>
										)}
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
