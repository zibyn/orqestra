import { Link } from "@tanstack/react-router";
import {
	CircleCheckIcon,
	CircleDotIcon,
	CircleIcon,
	CircleXIcon,
	PlusIcon,
	XIcon,
} from "lucide-react";
import { useState } from "react";
import { TypeMark } from "#/components/IssueCard";
import { Alert, AlertDescription } from "#/components/ui/alert";
import { Button } from "#/components/ui/button";
import {
	Command,
	CommandEmpty,
	CommandGroup,
	CommandInput,
	CommandItem,
	CommandList,
} from "#/components/ui/command";
import { Empty, EmptyDescription, EmptyHeader } from "#/components/ui/empty";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "#/components/ui/popover";
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/components/ui/select";
import { Separator } from "#/components/ui/separator";
import {
	groupRelations,
	relationCandidates,
	relationKindLabels,
	relationKindOrder,
} from "#/lib/issue-relations";
import type {
	IssueListSummary,
	IssueRelation,
	IssueRelationKind,
	WorkspaceStatus,
} from "#/lib/issues";
import { m } from "#/paraglide/messages";

/** A Status's icon for relation rows. */
function StatusIcon({ status }: { status: WorkspaceStatus }) {
	if (status.type === "done") return <CircleCheckIcon className="size-3.5" />;
	if (status.type === "canceled") return <CircleXIcon className="size-3.5" />;
	if (status.type === "active") return <CircleDotIcon className="size-3.5" />;
	return <CircleIcon className="size-3.5" />;
}

/**
 * The Properties rail's Relations block: non-empty Blocking / Blocked by / Related groups, and for writers an add
 * picker and remove controls. Mutations are the caller's; a failed one shows inline and leaves the rows alone.
 */
export function IssueRelations({
	workspaceId,
	currentIssueId,
	relations,
	issues,
	canWrite,
	busy,
	error,
	onAddRelation,
	onRemoveRelation,
}: {
	workspaceId: string;
	currentIssueId: string;
	relations: IssueRelation[];
	issues: IssueListSummary[];
	canWrite: boolean;
	busy: boolean;
	error: string;
	onAddRelation: (
		relatedIssueId: string,
		kind: IssueRelationKind,
	) => Promise<boolean>;
	onRemoveRelation: (relationId: string) => Promise<boolean>;
}) {
	const [adding, setAdding] = useState(false);
	const [kind, setKind] = useState<IssueRelationKind>("blocks");
	const [query, setQuery] = useState("");
	const groups = groupRelations(relations);
	const candidates = relationCandidates(
		issues,
		currentIssueId,
		relations,
		query,
	);

	async function add(relatedIssueId: string) {
		const saved = await onAddRelation(relatedIssueId, kind);
		if (!saved) return;
		setAdding(false);
		setQuery("");
		setKind("blocks");
	}

	return (
		<>
			<Separator />
			<section
				aria-labelledby="issue-relations-heading"
				className="flex flex-col gap-2"
			>
				<div className="flex items-center justify-between gap-2">
					<h3 id="issue-relations-heading" className="text-sm font-medium">
						{m.issue_relations()}
					</h3>
					{canWrite && (
						<Popover
							open={adding}
							onOpenChange={(open) => {
								setAdding(open);
								if (!open) setQuery("");
							}}
						>
							<PopoverTrigger
								render={
									<Button
										type="button"
										variant={adding ? "secondary" : "ghost"}
										size="sm"
										className="h-7 px-2"
									/>
								}
							>
								<PlusIcon data-icon="inline-start" />
								{m.issue_relation_add()}
							</PopoverTrigger>
							<PopoverContent
								align="end"
								initialFocus={false}
								className="w-80 gap-0 p-0"
							>
								<div className="flex flex-col gap-2 p-2">
									<Select
										items={relationKindOrder.map((value) => ({
											value,
											label: relationKindLabels[value](),
										}))}
										value={kind}
										onValueChange={(value) => {
											if (value) setKind(value as IssueRelationKind);
										}}
									>
										<SelectTrigger
											size="sm"
											aria-label={m.issue_relation_kind()}
											disabled={busy}
											className="w-full"
										>
											<SelectValue />
										</SelectTrigger>
										<SelectContent>
											<SelectGroup>
												{relationKindOrder.map((value) => (
													<SelectItem key={value} value={value}>
														{relationKindLabels[value]()}
													</SelectItem>
												))}
											</SelectGroup>
										</SelectContent>
									</Select>
									<Command shouldFilter={false} className="rounded-lg border">
										<CommandInput
											autoFocus
											aria-label={m.issue_relation_search()}
											placeholder={m.issue_relation_search()}
											value={query}
											disabled={busy}
											onValueChange={setQuery}
										/>
										<CommandList className="max-h-48">
											<CommandEmpty>{m.issue_relation_none()}</CommandEmpty>
											<CommandGroup>
												{candidates.map((issue) => (
													<CommandItem
														key={issue.id}
														value={issue.id}
														disabled={busy}
														onSelect={() => void add(issue.id)}
													>
														<span className="shrink-0 text-muted-foreground tabular-nums">
															#{issue.number}
														</span>
														<span className="truncate">{issue.title}</span>
													</CommandItem>
												))}
											</CommandGroup>
										</CommandList>
									</Command>
									<p className="text-[11px] text-muted-foreground">
										{m.issue_relation_picker_hint()}
									</p>
								</div>
							</PopoverContent>
						</Popover>
					)}
				</div>
				{error && (
					<Alert variant="destructive">
						<AlertDescription>{error}</AlertDescription>
					</Alert>
				)}
				{groups.length === 0 ? (
					<Empty className="p-4">
						<EmptyHeader>
							<EmptyDescription>{m.issue_relations_empty()}</EmptyDescription>
						</EmptyHeader>
					</Empty>
				) : (
					groups.map((group) => (
						<div key={group.kind} className="flex flex-col gap-1">
							<h4 className="text-xs font-medium text-muted-foreground">
								{group.label()}
							</h4>
							<ul className="flex flex-col gap-0.5">
								{group.relations.map((relation) => {
									const related = relation.issue;
									return (
										<li
											key={relation.relationId}
											className="flex min-w-0 items-center gap-1.5 text-sm"
										>
											<TypeMark type={related.type} />
											<span
												className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground"
												title={related.status.name}
											>
												<StatusIcon status={related.status} />
												<span className="max-w-16 truncate">
													{related.status.name}
												</span>
											</span>
											<Link
												to="/workspaces/$workspaceId/issues/$issueId"
												params={{ workspaceId, issueId: related.id }}
												search
												className="min-w-0 flex-1 truncate hover:underline"
											>
												<span className="mr-1 font-normal text-muted-foreground tabular-nums">
													#{related.number}
												</span>
												{related.title}
											</Link>
											{canWrite && (
												<Button
													type="button"
													variant="ghost"
													size="icon"
													className="size-6 shrink-0"
													aria-label={m.issue_relation_remove({
														label: `#${related.number} ${related.title}`,
													})}
													disabled={busy}
													onClick={() =>
														void onRemoveRelation(relation.relationId)
													}
												>
													<XIcon />
												</Button>
											)}
										</li>
									);
								})}
							</ul>
						</div>
					))
				)}
			</section>
		</>
	);
}
