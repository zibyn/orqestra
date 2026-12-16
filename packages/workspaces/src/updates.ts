import { db } from "@orqestra/db";
import {
	issue,
	issueStatus,
	type WorkspaceUpdateHealth,
	workspaceEvent,
	workspaceUpdate,
} from "@orqestra/db/schema";
import { and, desc, eq, sql } from "drizzle-orm";
import { requireMember, requireWriter, WorkspaceError } from "./index.ts";

export type { WorkspaceUpdateHealth } from "@orqestra/db/schema";

/** A Workspace Update as stored: health plus Markdown, editable and deletable by its creator. */
export type WorkspaceUpdate = typeof workspaceUpdate.$inferSelect;

export type WorkspaceUpdatePage = {
	updates: WorkspaceUpdate[];
	next?: string;
};

export type ListWorkspaceUpdatesQuery = {
	limit?: number;
	cursor?: string;
};

export type CreateWorkspaceUpdateInput = {
	health: WorkspaceUpdateHealth;
	body: string;
};

export type UpdateWorkspaceUpdateInput = {
	health?: WorkspaceUpdateHealth;
	body?: string;
};

const HEALTHS = new Set<WorkspaceUpdateHealth>([
	"on_track",
	"at_risk",
	"off_track",
]);

const MAX_BODY = 20_000;
const MAX_LIMIT = 100;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const AT = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})(?:\.\d{1,6})?$/;

/** Whether `text` is a real date and time in years 0001-9999, rather than one Postgres would reject. */
function validAt(text: string) {
	const match = AT.exec(text);
	if (!match) return false;
	const [year, month, day, hour, minute, second] = match.slice(1).map(Number);
	if (year < 1 || month < 1 || month > 12) return false;
	const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
	const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
	return (
		day >= 1 &&
		day <= days[month - 1] &&
		hour <= 23 &&
		minute <= 59 &&
		second <= 59
	);
}

/** `(created_at, id)` of the last Update, as Postgres wrote it, kept opaque and microsecond-precise. */
const encodeCursor = (update: { at: string; id: string }) =>
	Buffer.from(JSON.stringify(update)).toString("base64url");

function decodeCursor(cursor: string | undefined) {
	if (!cursor) return undefined;
	try {
		const parsed: unknown = JSON.parse(
			Buffer.from(cursor, "base64url").toString(),
		);
		if (typeof parsed !== "object" || parsed === null) return undefined;
		const { at, id } = parsed as { at?: unknown; id?: unknown };
		return typeof at === "string" &&
			typeof id === "string" &&
			UUID.test(id) &&
			validAt(at)
			? { at, id }
			: undefined;
	} catch {
		return undefined;
	}
}

function updateHealth(raw: WorkspaceUpdateHealth): WorkspaceUpdateHealth {
	if (!HEALTHS.has(raw))
		throw new WorkspaceError(
			"The health must be on_track, at_risk or off_track",
			"health",
			"invalid_health",
		);
	return raw;
}

function updateBody(raw: string): string {
	if (typeof raw !== "string" || !raw.trim())
		throw new WorkspaceError("The update body is required", "body", "required");
	if (raw.length > MAX_BODY)
		throw new WorkspaceError(
			`The update is at most ${MAX_BODY} characters`,
			"body",
			"too_long",
		);
	return raw;
}

/**
 * Posts one Workspace Update for an Owner or Editor and records its Activity in the same transaction.
 * The author is the signed-in User.
 */
export async function createWorkspaceUpdate(
	userId: string,
	workspaceId: string,
	input: CreateWorkspaceUpdateInput,
): Promise<WorkspaceUpdate> {
	await requireWriter("user", userId, workspaceId);
	const health = updateHealth(input.health);
	const body = updateBody(input.body);
	return db.transaction(async (tx) => {
		const [created] = await tx
			.insert(workspaceUpdate)
			.values({ workspaceId, authorUserId: userId, health, body })
			.returning();
		await tx.insert(workspaceEvent).values({
			workspaceId,
			actorKind: "user",
			actorId: userId,
			kind: "workspace_update_posted",
			subjectKind: "workspace_update",
			subjectId: created.id,
			payload: { health },
			createdAt: sql`clock_timestamp()`,
		});
		return created;
	});
}

/**
 * Edits a Workspace Update's health or Markdown, only as its creator while they may write to the Workspace, and records
 * `workspace_update_edited` Activity in the same transaction. An unchanged Update records nothing.
 */
export async function updateWorkspaceUpdate(
	userId: string,
	workspaceId: string,
	updateId: string,
	input: UpdateWorkspaceUpdateInput,
): Promise<WorkspaceUpdate> {
	await requireWriter("user", userId, workspaceId);
	const health =
		input.health === undefined ? undefined : updateHealth(input.health);
	const body = input.body === undefined ? undefined : updateBody(input.body);
	return db.transaction(async (tx) => {
		const [current] = await tx
			.select()
			.from(workspaceUpdate)
			.where(
				and(
					eq(workspaceUpdate.id, updateId),
					eq(workspaceUpdate.workspaceId, workspaceId),
				),
			);
		if (!current)
			throw new WorkspaceError(
				"Workspace Update not found",
				"updateId",
				"not_found",
			);
		if (current.authorUserId !== userId)
			throw new WorkspaceError(
				"Only the creator may edit this Workspace Update",
				"updateId",
				"forbidden",
			);
		const nextHealth = health ?? current.health;
		const nextBody = body ?? current.body;
		if (nextHealth === current.health && nextBody === current.body)
			return current;
		const changed = [
			...(nextHealth !== current.health ? ["health"] : []),
			...(nextBody !== current.body ? ["body"] : []),
		];
		const [saved] = await tx
			.update(workspaceUpdate)
			.set({
				health: nextHealth,
				body: nextBody,
				updatedAt: sql`clock_timestamp()`,
			})
			.where(eq(workspaceUpdate.id, updateId))
			.returning();
		await tx.insert(workspaceEvent).values({
			workspaceId,
			actorKind: "user",
			actorId: userId,
			kind: "workspace_update_edited",
			subjectKind: "workspace_update",
			subjectId: updateId,
			payload: { health: nextHealth, changed },
			createdAt: sql`clock_timestamp()`,
		});
		return saved;
	});
}

/**
 * Deletes a Workspace Update as its creator or the Workspace Owner while they may write to the Workspace, recording
 * `workspace_update_deleted` Activity in the same transaction; the Activity row stays after the Update is gone.
 */
export async function deleteWorkspaceUpdate(
	userId: string,
	workspaceId: string,
	updateId: string,
): Promise<void> {
	const role = await requireWriter("user", userId, workspaceId);
	await db.transaction(async (tx) => {
		const [current] = await tx
			.select()
			.from(workspaceUpdate)
			.where(
				and(
					eq(workspaceUpdate.id, updateId),
					eq(workspaceUpdate.workspaceId, workspaceId),
				),
			);
		if (!current)
			throw new WorkspaceError(
				"Workspace Update not found",
				"updateId",
				"not_found",
			);
		if (current.authorUserId !== userId && role !== "owner")
			throw new WorkspaceError(
				"Only the creator or the Workspace Owner may delete this Workspace Update",
				"updateId",
				"forbidden",
			);
		await tx.insert(workspaceEvent).values({
			workspaceId,
			actorKind: "user",
			actorId: userId,
			kind: "workspace_update_deleted",
			subjectKind: "workspace_update",
			subjectId: updateId,
			payload: { health: current.health },
			createdAt: sql`clock_timestamp()`,
		});
		await tx.delete(workspaceUpdate).where(eq(workspaceUpdate.id, updateId));
	});
}

/** The Workspace's Updates, newest first, page by page with an opaque cursor; any Member may read them. */
export async function listWorkspaceUpdates(
	userId: string,
	workspaceId: string,
	query: ListWorkspaceUpdatesQuery = {},
): Promise<WorkspaceUpdatePage> {
	await requireMember("user", userId, workspaceId);
	const limit = Math.min(Math.max(query.limit ?? 50, 1), MAX_LIMIT);
	const cursor = decodeCursor(query.cursor);
	const rows = await db
		.select({
			id: workspaceUpdate.id,
			workspaceId: workspaceUpdate.workspaceId,
			authorUserId: workspaceUpdate.authorUserId,
			health: workspaceUpdate.health,
			body: workspaceUpdate.body,
			createdAt: workspaceUpdate.createdAt,
			updatedAt: workspaceUpdate.updatedAt,
			cursorAt: sql<string>`to_char(${workspaceUpdate.createdAt}, 'YYYY-MM-DD HH24:MI:SS.US')`,
		})
		.from(workspaceUpdate)
		.where(
			and(
				eq(workspaceUpdate.workspaceId, workspaceId),
				cursor
					? sql`(${workspaceUpdate.createdAt}, ${workspaceUpdate.id}) < (${cursor.at}::timestamp, ${cursor.id}::uuid)`
					: undefined,
			),
		)
		.orderBy(desc(workspaceUpdate.createdAt), desc(workspaceUpdate.id))
		.limit(limit + 1);
	const page = rows.slice(0, limit);
	const last = page.at(-1);
	return {
		updates: page.map(({ cursorAt: _cursorAt, ...update }) => update),
		next:
			rows.length > limit && last
				? encodeCursor({ at: last.cursorAt, id: last.id })
				: undefined,
	};
}

/** Exact Issue counts by Status type for a Workspace's Overview; any Member may read them. */
export type WorkspaceIssueStats = {
	total: number;
	todo: number;
	active: number;
	done: number;
	canceled: number;
};

export async function getWorkspaceIssueStats(
	userId: string,
	workspaceId: string,
): Promise<WorkspaceIssueStats> {
	await requireMember("user", userId, workspaceId);
	const rows = await db
		.select({
			type: issueStatus.type,
			count: sql<number>`count(*)::int`,
		})
		.from(issue)
		.innerJoin(issueStatus, eq(issueStatus.id, issue.statusId))
		.where(eq(issue.workspaceId, workspaceId))
		.groupBy(issueStatus.type);
	const stats: WorkspaceIssueStats = {
		total: 0,
		todo: 0,
		active: 0,
		done: 0,
		canceled: 0,
	};
	for (const row of rows) {
		stats[row.type] = row.count;
		stats.total += row.count;
	}
	return stats;
}
