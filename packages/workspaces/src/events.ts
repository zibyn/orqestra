import { db } from "@orqestra/db";
import {
	type WorkspaceEventKind,
	type WorkspaceMemberKind,
	workspaceEvent,
} from "@orqestra/db/schema";
import { and, desc, eq, type SQL, sql } from "drizzle-orm";
import { WorkspaceError, workspaceRole } from "./index.ts";

/** A Workspace Event as stored: one append-only Activity row. */
export type WorkspaceEvent = typeof workspaceEvent.$inferSelect;

const EVENT_KINDS = new Set<WorkspaceEventKind>([
	"issue_created",
	"issue_deleted",
	"status_changed",
	"issue_lead_changed",
	"issue_participant_added",
	"issue_participant_removed",
	"issue_parent_changed",
	"issue_relation_added",
	"issue_relation_removed",
	"link_added",
	"link_removed",
	"run_started",
	"run_ended",
	"member_added",
	"member_removed",
	"member_role_changed",
	"workspace_update_posted",
	"workspace_update_edited",
	"workspace_update_deleted",
	"agent_config_changed",
]);

export type WorkspaceEventSubjectKind =
	| "issue"
	| "link"
	| "member"
	| "workspace_update";

const SUBJECT_KINDS = new Set<WorkspaceEventSubjectKind>([
	"issue",
	"link",
	"member",
	"workspace_update",
]);

export type RecordEventInput = {
	actorKind: WorkspaceMemberKind | "system";
	actorId: string;
	kind: WorkspaceEventKind;
	subjectKind: WorkspaceEventSubjectKind;
	subjectId: string;
	payload?: Record<string, unknown>;
};

/**
 * Appends one Activity row and returns it. There is no update or delete: the log is immutable, and a deleted
 * object's events stay. `kind` and `subjectKind` are checked here as well as by the table's constraints.
 */
export async function recordEvent(
	workspaceId: string,
	input: RecordEventInput,
): Promise<WorkspaceEvent> {
	if (!EVENT_KINDS.has(input.kind))
		throw new WorkspaceError("Unknown Workspace Event kind", "kind", "invalid");
	if (!SUBJECT_KINDS.has(input.subjectKind))
		throw new WorkspaceError(
			"Unknown Workspace Event subject kind",
			"subjectKind",
			"invalid",
		);
	const [event] = await db
		.insert(workspaceEvent)
		.values({
			workspaceId,
			actorKind: input.actorKind,
			actorId: input.actorId,
			kind: input.kind,
			subjectKind: input.subjectKind,
			subjectId: input.subjectId,
			payload: input.payload ?? {},
		})
		.returning();
	return event;
}

export type ListActivityQuery = {
	subjectKind?: WorkspaceEventSubjectKind;
	subjectId?: string;
	cursor?: string;
	limit?: number;
};

export type ActivityPage = {
	events: WorkspaceEvent[];
	next?: string;
};

const MAX_LIMIT = 100;

/** `(created_at, id)` of the last Event, as Postgres wrote it, kept opaque and microsecond-precise. */
const encodeCursor = (event: { at: string; id: string }) =>
	Buffer.from(JSON.stringify(event)).toString("base64url");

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

/**
 * The Workspace's Activity, newest first, for any Member: optionally one subject, page by page with an opaque cursor.
 * Throws `not_found` for a non-Member, as the api answers.
 */
export async function listActivity(
	actorKind: WorkspaceMemberKind,
	actorId: string,
	workspaceId: string,
	query: ListActivityQuery = {},
): Promise<ActivityPage> {
	if (!(await workspaceRole(actorKind, actorId, workspaceId)))
		throw new WorkspaceError("Workspace not found", "workspace", "not_found");
	const limit = Math.min(Math.max(query.limit ?? 50, 1), MAX_LIMIT);
	const cursor = decodeCursor(query.cursor);
	const conditions: (SQL | undefined)[] = [
		eq(workspaceEvent.workspaceId, workspaceId),
		query.subjectKind
			? eq(workspaceEvent.subjectKind, query.subjectKind)
			: undefined,
		query.subjectId ? eq(workspaceEvent.subjectId, query.subjectId) : undefined,
		cursor
			? sql`(${workspaceEvent.createdAt}, ${workspaceEvent.id}) < (${cursor.at}::timestamp, ${cursor.id}::uuid)`
			: undefined,
	];
	const rows = await db
		.select({
			id: workspaceEvent.id,
			workspaceId: workspaceEvent.workspaceId,
			actorKind: workspaceEvent.actorKind,
			actorId: workspaceEvent.actorId,
			kind: workspaceEvent.kind,
			subjectKind: workspaceEvent.subjectKind,
			subjectId: workspaceEvent.subjectId,
			payload: workspaceEvent.payload,
			createdAt: workspaceEvent.createdAt,
			cursorAt: sql<string>`to_char(${workspaceEvent.createdAt}, 'YYYY-MM-DD HH24:MI:SS.US')`,
		})
		.from(workspaceEvent)
		.where(and(...conditions))
		.orderBy(desc(workspaceEvent.createdAt), desc(workspaceEvent.id))
		.limit(limit + 1);
	const page = rows.slice(0, limit);
	const last = page.at(-1);
	return {
		events: page.map(({ cursorAt: _cursorAt, ...event }) => event),
		next:
			rows.length > limit && last
				? encodeCursor({ at: last.cursorAt, id: last.id })
				: undefined,
	};
}
