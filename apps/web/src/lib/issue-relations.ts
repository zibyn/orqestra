import type {
	IssueListSummary,
	IssueReference,
	IssueRelation,
	IssueRelationKind,
} from "#/lib/issues";
import { m } from "#/paraglide/messages";

export const relationKindLabels: Record<IssueRelationKind, () => string> = {
	blocks: m.issue_relation_blocks,
	blocked_by: m.issue_relation_blocked_by,
	related: m.issue_relation_related,
};

export const relationKindOrder: IssueRelationKind[] = [
	"blocks",
	"blocked_by",
	"related",
];

export type RelationGroup = {
	kind: IssueRelationKind;
	label: () => string;
	relations: RelationDisplayRef[];
};

/** Non-empty relation groups in Blocking, Blocked by, Related order; rows ordered by Issue number. */
export function groupRelations(relations: IssueRelation[]): RelationGroup[] {
	const refs = relationRefs(relations);
	return relationKindOrder
		.map((kind) => ({
			kind,
			label: relationKindLabels[kind],
			relations: refs
				.filter((ref) => ref.kind === kind)
				.sort((a, b) => a.issue.number - b.issue.number),
		}))
		.filter((group) => group.relations.length > 0);
}

export type RelationCandidate = Pick<
	IssueListSummary,
	"id" | "number" | "title"
>;

/** Workspace Issues a writer may relate: excludes the current Issue and related ones, then matches `#N` or title. */
export function relationCandidates(
	issues: RelationCandidate[],
	currentIssueId: string,
	relations: Pick<IssueRelation, "issue">[],
	query = "",
): RelationCandidate[] {
	const related = new Set(relations.map((relation) => relation.issue.id));
	const needle = query.trim().toLowerCase();
	return issues
		.filter(
			(issue) =>
				issue.id !== currentIssueId &&
				!related.has(issue.id) &&
				(!needle ||
					`#${issue.number} ${issue.title}`.toLowerCase().includes(needle)),
		)
		.sort((a, b) => a.number - b.number);
}

/** A relation row's display ref: the relation id for removal, its perspective kind and the related Issue. */
export type RelationDisplayRef = {
	relationId: string;
	kind: IssueRelationKind;
	issue: IssueReference;
};

/** Turns the API's relations into the display refs the rail rows read. */
export function relationRefs(relations: IssueRelation[]): RelationDisplayRef[] {
	return relations.map((relation) => ({
		relationId: relation.id,
		kind: relation.kind,
		issue: relation.issue,
	}));
}
