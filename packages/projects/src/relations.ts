import { db } from "@orqestra/db";
import {
	type IssueRelationKind,
	issue,
	issueRelation,
	issueStatus,
	issueType,
	type ProjectEventKind,
	type ProjectMemberKind,
	projectEvent,
} from "@orqestra/db/schema";
import { and, asc, eq, inArray, or, sql } from "drizzle-orm";
import { ProjectError, requireWriter, type Tx } from "./index.ts";

export type IssueRelationInputKind = "blocks" | "blocked_by" | "related";

export type AddIssueRelationInput = {
	relatedIssueId: string;
	kind: IssueRelationInputKind;
};

export type IssueRelationIssue = {
	id: string;
	number: number;
	title: string;
	type: {
		id: string;
		name: string;
		icon: string | null;
		color: string | null;
		position: number;
		isDefault: boolean;
	};
	status: {
		id: string;
		name: string;
		type: (typeof issueStatus.$inferSelect)["type"];
		position: number;
	};
};

export type IssueRelationView = {
	id: string;
	kind: IssueRelationInputKind;
	issue: IssueRelationIssue;
};

const issueRefColumns = {
	id: issue.id,
	number: issue.number,
	title: issue.title,
	type: {
		id: issueType.id,
		name: issueType.name,
		icon: issueType.icon,
		color: issueType.color,
		position: issueType.position,
		isDefault: issueType.isDefault,
	},
	status: {
		id: issueStatus.id,
		name: issueStatus.name,
		type: issueStatus.type,
		position: issueStatus.position,
	},
};

async function requireIssueInProject(
	tx: Pick<Tx, "select">,
	projectId: string,
	issueId: string,
	field: string,
) {
	const [row] = await tx
		.select()
		.from(issue)
		.where(and(eq(issue.id, issueId), eq(issue.projectId, projectId)));
	if (!row) throw new ProjectError("Issue not found", field, "not_found");
	return row;
}

async function issueRef(
	tx: Pick<Tx, "select">,
	projectId: string,
	issueId: string,
): Promise<IssueRelationIssue> {
	const [row] = await tx
		.select(issueRefColumns)
		.from(issue)
		.innerJoin(issueType, eq(issueType.id, issue.typeId))
		.innerJoin(issueStatus, eq(issueStatus.id, issue.statusId))
		.where(and(eq(issue.projectId, projectId), eq(issue.id, issueId)));
	if (!row)
		throw new ProjectError("Issue not found", "relatedIssueId", "not_found");
	return row;
}

async function recordRelationEvent(
	tx: Tx,
	projectId: string,
	actorKind: ProjectMemberKind,
	actorId: string,
	kind: ProjectEventKind,
	issueId: string,
	payload: Record<string, unknown>,
): Promise<void> {
	await tx.insert(projectEvent).values({
		projectId,
		actorKind,
		actorId,
		kind,
		subjectKind: "issue",
		subjectId: issueId,
		payload,
		createdAt: sql`clock_timestamp()`,
	});
}

export async function addIssueRelation(
	actorKind: ProjectMemberKind,
	actorId: string,
	projectId: string,
	issueId: string,
	input: AddIssueRelationInput,
): Promise<IssueRelationView> {
	await requireWriter(actorKind, actorId, projectId);
	if (!["blocks", "blocked_by", "related"].includes(input.kind))
		throw new ProjectError(
			"The relation kind must be blocks, blocked_by or related",
			"kind",
			"invalid_relation",
		);
	return db.transaction(async (tx) => {
		await requireIssueInProject(tx, projectId, issueId, "issueId");
		if (input.relatedIssueId === issueId)
			throw new ProjectError(
				"An Issue cannot be related to itself",
				"relatedIssueId",
				"invalid_relation",
			);
		const [relatedRow] = await tx
			.select({ id: issue.id, projectId: issue.projectId })
			.from(issue)
			.where(eq(issue.id, input.relatedIssueId));
		if (!relatedRow)
			throw new ProjectError(
				"Related Issue not found",
				"relatedIssueId",
				"not_found",
			);
		if (relatedRow.projectId !== projectId)
			throw new ProjectError(
				"The related Issue does not belong to this Project",
				"relatedIssueId",
				"invalid_relation",
			);
		const [duplicate] = await tx
			.select({ id: issueRelation.id })
			.from(issueRelation)
			.where(
				and(
					eq(issueRelation.projectId, projectId),
					or(
						and(
							eq(issueRelation.issueId, issueId),
							eq(issueRelation.relatedIssueId, input.relatedIssueId),
						),
						and(
							eq(issueRelation.issueId, input.relatedIssueId),
							eq(issueRelation.relatedIssueId, issueId),
						),
					),
				),
			)
			.limit(1);
		if (duplicate)
			throw new ProjectError(
				"These Issues are already related",
				"relatedIssueId",
				"relation_duplicate",
			);
		const related = await issueRef(tx, projectId, input.relatedIssueId);
		let storedIssueId = issueId;
		let storedRelatedId = input.relatedIssueId;
		let storedKind: IssueRelationKind = "blocks";
		if (input.kind === "blocked_by") {
			storedIssueId = input.relatedIssueId;
			storedRelatedId = issueId;
		} else if (input.kind === "related") {
			storedKind = "related";
			if (storedIssueId.toLowerCase() > storedRelatedId.toLowerCase()) {
				[storedIssueId, storedRelatedId] = [storedRelatedId, storedIssueId];
			}
		}
		const stored: typeof issueRelation.$inferInsert = {
			projectId,
			issueId: storedIssueId,
			relatedIssueId: storedRelatedId,
			kind: storedKind,
			createdByKind: actorKind,
			createdById: actorId,
		};
		const [created] = await tx.insert(issueRelation).values(stored).returning();
		await recordRelationEvent(
			tx,
			projectId,
			actorKind,
			actorId,
			"issue_relation_added",
			issueId,
			{
				relationId: created.id,
				relatedIssueId: input.relatedIssueId,
				kind: input.kind,
				relatedNumber: related.number,
				relatedTitle: related.title,
			},
		);
		return { id: created.id, kind: input.kind, issue: related };
	});
}

export async function removeIssueRelation(
	actorKind: ProjectMemberKind,
	actorId: string,
	projectId: string,
	issueId: string,
	relationId: string,
): Promise<void> {
	await requireWriter(actorKind, actorId, projectId);
	await db.transaction(async (tx) => {
		await requireIssueInProject(tx, projectId, issueId, "issueId");
		const [relation] = await tx
			.select()
			.from(issueRelation)
			.where(
				and(
					eq(issueRelation.id, relationId),
					eq(issueRelation.projectId, projectId),
					or(
						eq(issueRelation.issueId, issueId),
						eq(issueRelation.relatedIssueId, issueId),
					),
				),
			);
		if (!relation)
			throw new ProjectError("Relation not found", "relationId", "not_found");
		const relatedIssueId =
			relation.issueId === issueId ? relation.relatedIssueId : relation.issueId;
		const kind: IssueRelationInputKind =
			relation.kind === "related"
				? "related"
				: relation.issueId === issueId
					? "blocks"
					: "blocked_by";
		const [related] = await tx
			.select({ number: issue.number, title: issue.title })
			.from(issue)
			.where(eq(issue.id, relatedIssueId));
		await tx.delete(issueRelation).where(eq(issueRelation.id, relation.id));
		await recordRelationEvent(
			tx,
			projectId,
			actorKind,
			actorId,
			"issue_relation_removed",
			issueId,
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
	projectId: string,
	issueId: string,
): Promise<IssueRelationView[]> {
	const rows = await db
		.select()
		.from(issueRelation)
		.where(
			and(
				eq(issueRelation.projectId, projectId),
				or(
					eq(issueRelation.issueId, issueId),
					eq(issueRelation.relatedIssueId, issueId),
				),
			),
		)
		.orderBy(asc(issueRelation.createdAt), asc(issueRelation.id));
	if (!rows.length) return [];
	const otherIds = rows.map((row) =>
		row.issueId === issueId ? row.relatedIssueId : row.issueId,
	);
	const refs = await db
		.select(issueRefColumns)
		.from(issue)
		.innerJoin(issueType, eq(issueType.id, issue.typeId))
		.innerJoin(issueStatus, eq(issueStatus.id, issue.statusId))
		.where(and(eq(issue.projectId, projectId), inArray(issue.id, otherIds)));
	const byId = new Map(refs.map((ref) => [ref.id, ref]));
	return rows.flatMap((row) => {
		const otherId = row.issueId === issueId ? row.relatedIssueId : row.issueId;
		const ref = byId.get(otherId);
		if (!ref) return [];
		const kind: IssueRelationInputKind =
			row.kind === "related"
				? "related"
				: row.issueId === issueId
					? "blocks"
					: "blocked_by";
		return [{ id: row.id, kind, issue: ref }];
	});
}
