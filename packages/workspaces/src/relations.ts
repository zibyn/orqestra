import { db } from "@orqestra/db";
import {
	type IssueRelationKind,
	issue,
	issueRelation,
	type WorkspaceMemberKind,
} from "@orqestra/db/schema";
import { and, asc, eq, or } from "drizzle-orm";
import { requireWriter, WorkspaceError } from "./index.ts";
import {
	type IssueReference,
	issueReference,
	issueReferences,
	recordIssueEvent,
	type Tx,
} from "./issue-refs.ts";

export type IssueRelationInputKind = "blocks" | "blocked_by" | "related";

export type AddIssueRelationInput = {
	relatedIssueId: string;
	kind: IssueRelationInputKind;
};

export type IssueRelationView = {
	id: string;
	kind: IssueRelationInputKind;
	issue: IssueReference;
};

async function requireIssueInWorkspace(
	tx: Pick<Tx, "select">,
	workspaceId: string,
	issueId: string,
	field: string,
) {
	const [row] = await tx
		.select()
		.from(issue)
		.where(and(eq(issue.id, issueId), eq(issue.workspaceId, workspaceId)));
	if (!row) throw new WorkspaceError("Issue not found", field, "not_found");
	return row;
}

export async function addIssueRelation(
	actorKind: WorkspaceMemberKind,
	actorId: string,
	workspaceId: string,
	issueId: string,
	input: AddIssueRelationInput,
): Promise<IssueRelationView> {
	await requireWriter(actorKind, actorId, workspaceId);
	if (!["blocks", "blocked_by", "related"].includes(input.kind))
		throw new WorkspaceError(
			"The relation kind must be blocks, blocked_by or related",
			"kind",
			"invalid_relation",
		);
	return db.transaction(async (tx) => {
		const acting = await requireIssueInWorkspace(
			tx,
			workspaceId,
			issueId,
			"issueId",
		);
		const actingId = acting.id;
		const [relatedRow] = await tx
			.select({ id: issue.id, workspaceId: issue.workspaceId })
			.from(issue)
			.where(eq(issue.id, input.relatedIssueId));
		if (!relatedRow)
			throw new WorkspaceError(
				"Related Issue not found",
				"relatedIssueId",
				"not_found",
			);
		if (relatedRow.workspaceId !== workspaceId)
			throw new WorkspaceError(
				"The related Issue does not belong to this Workspace",
				"relatedIssueId",
				"invalid_relation",
			);
		const relatedId = relatedRow.id;
		if (relatedId === actingId)
			throw new WorkspaceError(
				"An Issue cannot be related to itself",
				"relatedIssueId",
				"invalid_relation",
			);
		const related = await issueReference(tx, workspaceId, relatedId);
		if (!related)
			throw new WorkspaceError(
				"Related Issue not found",
				"relatedIssueId",
				"not_found",
			);
		let storedIssueId = actingId;
		let storedRelatedId = relatedId;
		let storedKind: IssueRelationKind = "blocks";
		if (input.kind === "blocked_by") {
			storedIssueId = relatedId;
			storedRelatedId = actingId;
		} else if (input.kind === "related") {
			storedKind = "related";
			if (storedIssueId > storedRelatedId)
				[storedIssueId, storedRelatedId] = [storedRelatedId, storedIssueId];
		}
		const stored: typeof issueRelation.$inferInsert = {
			workspaceId,
			issueId: storedIssueId,
			relatedIssueId: storedRelatedId,
			kind: storedKind,
			createdByKind: actorKind,
			createdById: actorId,
		};
		const [created] = await tx
			.insert(issueRelation)
			.values(stored)
			.onConflictDoNothing()
			.returning();
		if (!created)
			throw new WorkspaceError(
				"These Issues are already related",
				"relatedIssueId",
				"relation_duplicate",
			);
		await recordIssueEvent(
			tx,
			workspaceId,
			actorKind,
			actorId,
			"issue_relation_added",
			actingId,
			{
				relationId: created.id,
				relatedIssueId: relatedId,
				kind: input.kind,
				relatedNumber: related.number,
				relatedTitle: related.title,
			},
		);
		return { id: created.id, kind: input.kind, issue: related };
	});
}

export async function removeIssueRelation(
	actorKind: WorkspaceMemberKind,
	actorId: string,
	workspaceId: string,
	issueId: string,
	relationId: string,
): Promise<void> {
	await requireWriter(actorKind, actorId, workspaceId);
	await db.transaction(async (tx) => {
		const acting = await requireIssueInWorkspace(
			tx,
			workspaceId,
			issueId,
			"issueId",
		);
		const actingId = acting.id;
		const [relation] = await tx
			.select()
			.from(issueRelation)
			.where(
				and(
					eq(issueRelation.id, relationId),
					eq(issueRelation.workspaceId, workspaceId),
					or(
						eq(issueRelation.issueId, actingId),
						eq(issueRelation.relatedIssueId, actingId),
					),
				),
			);
		if (!relation)
			throw new WorkspaceError("Relation not found", "relationId", "not_found");
		const relatedIssueId =
			relation.issueId === actingId
				? relation.relatedIssueId
				: relation.issueId;
		const kind: IssueRelationInputKind =
			relation.kind === "related"
				? "related"
				: relation.issueId === actingId
					? "blocks"
					: "blocked_by";
		const related = await issueReference(tx, workspaceId, relatedIssueId);
		await tx.delete(issueRelation).where(eq(issueRelation.id, relation.id));
		await recordIssueEvent(
			tx,
			workspaceId,
			actorKind,
			actorId,
			"issue_relation_removed",
			actingId,
			{
				relationId: relation.id,
				relatedIssueId,
				kind,
				relatedNumber: related?.number ?? null,
				relatedTitle: related?.title ?? null,
			},
		);
	});
}

export async function relationViewsForIssue(
	workspaceId: string,
	issueId: string,
): Promise<IssueRelationView[]> {
	const [acting] = await db
		.select({ id: issue.id })
		.from(issue)
		.where(and(eq(issue.workspaceId, workspaceId), eq(issue.id, issueId)));
	if (!acting) return [];
	const actingId = acting.id;
	const rows = await db
		.select()
		.from(issueRelation)
		.where(
			and(
				eq(issueRelation.workspaceId, workspaceId),
				or(
					eq(issueRelation.issueId, actingId),
					eq(issueRelation.relatedIssueId, actingId),
				),
			),
		)
		.orderBy(asc(issueRelation.createdAt), asc(issueRelation.id));
	if (!rows.length) return [];
	const otherIds = rows.map((row) =>
		row.issueId === actingId ? row.relatedIssueId : row.issueId,
	);
	const refs = await issueReferences(db, workspaceId, otherIds);
	const byId = new Map(refs.map((ref) => [ref.id, ref]));
	return rows.flatMap((row) => {
		const otherId = row.issueId === actingId ? row.relatedIssueId : row.issueId;
		const ref = byId.get(otherId);
		if (!ref) return [];
		const kind: IssueRelationInputKind =
			row.kind === "related"
				? "related"
				: row.issueId === actingId
					? "blocks"
					: "blocked_by";
		return [{ id: row.id, kind, issue: ref }];
	});
}
