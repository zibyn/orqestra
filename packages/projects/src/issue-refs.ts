import type { db } from "@orqestra/db";
import {
	issue,
	issueStatus,
	issueType,
	type ProjectEventKind,
	type ProjectMemberKind,
	projectEvent,
} from "@orqestra/db/schema";
import { and, eq, inArray, sql } from "drizzle-orm";

/** A transaction, or the database itself, for the membership changes that must read and write together. */
export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** A query runner: the database, or a transaction. */
export type RefExecutor = Pick<Tx, "select">;

/** Another Issue as a hierarchy or relation row shows it: enough to link and display it. */
export type IssueReference = {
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

export const issueRefColumns = {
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

/** One Issue's reference row, or null when it is missing from the Project. */
export async function issueReference(
	tx: RefExecutor,
	projectId: string,
	issueId: string,
): Promise<IssueReference | null> {
	const [row] = await tx
		.select(issueRefColumns)
		.from(issue)
		.innerJoin(issueType, eq(issueType.id, issue.typeId))
		.innerJoin(issueStatus, eq(issueStatus.id, issue.statusId))
		.where(and(eq(issue.projectId, projectId), eq(issue.id, issueId)));
	return row ?? null;
}

/** Reference rows for several Issues of one Project. */
export async function issueReferences(
	tx: RefExecutor,
	projectId: string,
	issueIds: string[],
): Promise<IssueReference[]> {
	if (!issueIds.length) return [];
	return tx
		.select(issueRefColumns)
		.from(issue)
		.innerJoin(issueType, eq(issueType.id, issue.typeId))
		.innerJoin(issueStatus, eq(issueStatus.id, issue.statusId))
		.where(and(eq(issue.projectId, projectId), inArray(issue.id, issueIds)));
}

/** Appends one Activity row in the caller's transaction, so a change and its Event commit together. */
export async function recordIssueEvent(
	tx: Tx,
	projectId: string,
	actorKind: ProjectMemberKind,
	actorId: string,
	kind: ProjectEventKind,
	subjectId: string,
	payload: Record<string, unknown> = {},
): Promise<void> {
	await tx.insert(projectEvent).values({
		projectId,
		actorKind,
		actorId,
		kind,
		subjectKind: "issue",
		subjectId,
		payload,
		// the transaction's now() is the same for every Event in it; the wall clock keeps their insertion order
		createdAt: sql`clock_timestamp()`,
	});
}
