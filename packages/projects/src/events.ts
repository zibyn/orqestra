import { db } from "@orqestra/db";
import {
	type ProjectEventKind,
	type ProjectMemberKind,
	projectEvent,
} from "@orqestra/db/schema";
import { type AnyColumn, and, desc, eq, type SQL, sql } from "drizzle-orm";
import { ProjectError, projectRole } from "./index.ts";

/** A Project Event as stored: one append-only Activity row. */
export type ProjectEvent = typeof projectEvent.$inferSelect;

const EVENT_KINDS = new Set<ProjectEventKind>([
	"thread_created",
	"thread_updated",
	"thread_linked",
	"thread_unlinked",
	"thread_deleted",
	"thread_participant_added",
	"thread_participant_removed",
	"issue_created",
	"issue_deleted",
	"status_changed",
	"issue_participant_added",
	"issue_participant_removed",
	"link_added",
	"link_removed",
	"run_started",
	"run_ended",
	"member_added",
	"member_removed",
	"member_role_changed",
]);

export type ProjectEventSubjectKind = "thread" | "issue" | "link" | "member";

const SUBJECT_KINDS = new Set<ProjectEventSubjectKind>([
	"thread",
	"issue",
	"link",
	"member",
]);

export type RecordEventInput = {
	actorKind: ProjectMemberKind | "system";
	actorId: string;
	kind: ProjectEventKind;
	subjectKind: ProjectEventSubjectKind;
	subjectId: string;
	payload?: Record<string, unknown>;
};

/**
 * Appends one Activity row and returns it. There is no update or delete: the log is immutable, and a deleted
 * object's events stay. `kind` and `subjectKind` are checked here as well as by the table's constraints.
 */
export async function recordEvent(
	projectId: string,
	input: RecordEventInput,
): Promise<ProjectEvent> {
	if (!EVENT_KINDS.has(input.kind))
		throw new ProjectError("Unknown Project Event kind", "kind", "invalid");
	if (!SUBJECT_KINDS.has(input.subjectKind))
		throw new ProjectError(
			"Unknown Project Event subject kind",
			"subjectKind",
			"invalid",
		);
	const [event] = await db
		.insert(projectEvent)
		.values({
			projectId,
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
	subjectKind?: ProjectEventSubjectKind;
	subjectId?: string;
	cursor?: string;
	limit?: number;
};

export type ActivityPage = {
	events: ProjectEvent[];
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
 * The Project's Activity, newest first, for any Member: optionally one subject, page by page with an opaque cursor.
 * A `private` Thread's events are returned only to its Participants, so a non-participant does not learn it exists.
 * Throws `not_found` for a non-Member, as the api answers.
 */
export async function listActivity(
	actorKind: ProjectMemberKind,
	actorId: string,
	projectId: string,
	query: ListActivityQuery = {},
): Promise<ActivityPage> {
	if (!(await projectRole(actorKind, actorId, projectId)))
		throw new ProjectError("Project not found", "project", "not_found");
	const limit = Math.min(Math.max(query.limit ?? 50, 1), MAX_LIMIT);
	const cursor = decodeCursor(query.cursor);
	/** A Thread's own events, and a Link's when its subject is a Thread, follow that Thread's visibility. */
	const threadVisible = (threadId: AnyColumn | SQL) => sql`(
		exists (
			select 1 from conversation c
			where c.id::text = ${threadId}
				and (
					c.visibility <> 'private'
					or exists (
						select 1 from thread_participant tp
						where tp.conversation_id = c.id
							and tp.actor_kind = ${actorKind}
							and tp.actor_id = ${actorId}
					)
				)
		) or (
			not exists (select 1 from conversation c where c.id::text = ${threadId})
			and ${projectEvent.payload}->>'visibility' = 'project'
		)
	)`;
	const conditions: (SQL | undefined)[] = [
		eq(projectEvent.projectId, projectId),
		query.subjectKind
			? eq(projectEvent.subjectKind, query.subjectKind)
			: undefined,
		query.subjectId ? eq(projectEvent.subjectId, query.subjectId) : undefined,
		cursor
			? sql`(${projectEvent.createdAt}, ${projectEvent.id}) < (${cursor.at}::timestamp, ${cursor.id}::uuid)`
			: undefined,
		// a private Thread is its Participants' alone; its events are hidden from every other Member. A deleted
		// Thread keeps its events, but its participant list is gone, so only a `project` Thread's events survive
		// deletion in Activity; every thread-subject event carries the Thread's visibility in its payload, and so
		// does a Link whose subject is a Thread.
		sql`(
			${projectEvent.subjectKind} not in ('thread', 'link')
			or (
				${projectEvent.subjectKind} = 'thread'
				and ${threadVisible(projectEvent.subjectId)}
			)
			or (
				${projectEvent.subjectKind} = 'link'
				and ${projectEvent.payload}->>'subjectKind' = 'thread'
				and ${threadVisible(sql`${projectEvent.payload}->>'subjectId'`)}
			)
			or (
				${projectEvent.subjectKind} = 'link'
				and ${projectEvent.payload}->>'subjectKind' is distinct from 'thread'
			)
		)`,
	];
	const rows = await db
		.select({
			id: projectEvent.id,
			projectId: projectEvent.projectId,
			actorKind: projectEvent.actorKind,
			actorId: projectEvent.actorId,
			kind: projectEvent.kind,
			subjectKind: projectEvent.subjectKind,
			subjectId: projectEvent.subjectId,
			payload: projectEvent.payload,
			createdAt: projectEvent.createdAt,
			cursorAt: sql<string>`to_char(${projectEvent.createdAt}, 'YYYY-MM-DD HH24:MI:SS.US')`,
		})
		.from(projectEvent)
		.where(and(...conditions))
		.orderBy(desc(projectEvent.createdAt), desc(projectEvent.id))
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
