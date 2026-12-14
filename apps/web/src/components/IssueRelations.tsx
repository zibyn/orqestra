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
import { Button } from "#/components/ui/button";
import { FieldError } from "#/components/ui/field";
import { Input } from "#/components/ui/input";
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/components/ui/select";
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
	ProjectStatus,
} from "#/lib/issues";
import { m } from "#/paraglide/messages";

/** A Status's icon for relation rows. */
function StatusIcon({ status }: { status: ProjectStatus }) {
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
	projectId,
	currentIssueId,
	relations,
	issues,
	canWrite,
	busy,
	error,
	onAddRelation,
	onRemoveRelation,
}: {
	projectId: string;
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
		<section
			aria-labelledby="issue-relations-heading"
			className="flex flex-col gap-2 border-t pt-3"
		>
			<div className="flex items-center justify-between gap-2">
				<h3 id="issue-relations-heading" className="text-sm font-medium">
					{m.issue_relations()}
				</h3>
				{canWrite && (
					<Button
						type="button"
						variant={adding ? "secondary" : "ghost"}
						size="sm"
						className="h-7 px-2"
						aria-expanded={adding}
						onClick={() => {
							setAdding((current) => !current);
							setQuery("");
						}}
					>
						<PlusIcon data-icon="inline-start" />
						{m.issue_relation_add()}
					</Button>
				)}
			</div>
			{error && <FieldError>{error}</FieldError>}
			{adding && canWrite && (
				<div
					role="dialog"
					aria-label={m.issue_relation_add()}
					className="flex flex-col gap-2 rounded-lg border bg-background p-2"
					onKeyDown={(event) => {
						if (event.key === "Escape") {
							event.preventDefault();
							event.stopPropagation();
							setAdding(false);
						}
					}}
				>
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
					<Input
						type="search"
						autoFocus
						aria-label={m.issue_relation_search()}
						placeholder={m.issue_relation_search()}
						value={query}
						onChange={(event) => setQuery(event.currentTarget.value)}
						className="h-8"
					/>
					<div
						role="listbox"
						aria-label={m.issue_relation_search()}
						className="flex max-h-48 flex-col overflow-y-auto"
					>
						{candidates.map((issue) => (
							<button
								key={issue.id}
								type="button"
								role="option"
								aria-selected={false}
								disabled={busy}
								className="flex items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-muted disabled:opacity-50"
								onClick={() => void add(issue.id)}
							>
								<span className="shrink-0 text-muted-foreground tabular-nums">
									#{issue.number}
								</span>
								<span className="truncate">{issue.title}</span>
							</button>
						))}
						{candidates.length === 0 && (
							<p className="px-2 py-1.5 text-xs text-muted-foreground">
								{m.issue_relation_none()}
							</p>
						)}
					</div>
					<p className="text-[11px] text-muted-foreground">
						{m.issue_relation_picker_hint()}
					</p>
				</div>
			)}
			{groups.length === 0 ? (
				<p className="text-sm text-muted-foreground">
					{m.issue_relations_empty()}
				</p>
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
											to="/projects/$projectId/issues/$issueId"
											params={{ projectId, issueId: related.id }}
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
												<XIcon className="size-3.5" />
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
	);
}
