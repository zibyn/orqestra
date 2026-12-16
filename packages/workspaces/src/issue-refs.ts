import type { db } from "@orqestra/db";
import {
	type WorkspaceEventKind,
	type WorkspaceMemberKind,
	workspaceEvent,
} from "@orqestra/db/schema";
import { sql } from "drizzle-orm";

/** A transaction, or the database itself, for the membership changes that must read and write together. */
export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Appends one Activity row in the caller's transaction, so a change and its Event commit together. */
export async function recordIssueEvent(
	tx: Tx,
	workspaceId: string,
	actorKind: WorkspaceMemberKind,
	actorId: string,
	kind: WorkspaceEventKind,
	subjectId: string,
	payload: Record<string, unknown> = {},
): Promise<void> {
	await tx.insert(workspaceEvent).values({
		workspaceId,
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
