import { db } from "@orqestra/db";
import {
	issue,
	link,
	type WorkspaceMemberKind,
	workspaceEvent,
} from "@orqestra/db/schema";
import { and, desc, eq, sql } from "drizzle-orm";
import { requireMember, requireWriter, WorkspaceError } from "./index.ts";

/** What a Link points at: one Issue. */
export type LinkSubjectKind = "issue";

/** A Link as stored. */
export type WorkspaceLink = typeof link.$inferSelect;

export type AddLinkInput = {
	subjectKind: LinkSubjectKind;
	subjectId: string;
	url: string;
	title?: string;
};

export type ListLinksQuery = {
	subjectKind: LinkSubjectKind;
	subjectId: string;
};

function linkUrl(raw: string): string {
	const url = raw.trim();
	if (!url)
		throw new WorkspaceError("The URL is required", "url", "invalid_link");
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		throw new WorkspaceError("The URL is not valid", "url", "invalid_link");
	}
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:")
		throw new WorkspaceError(
			"The URL must be http or https",
			"url",
			"invalid_link",
		);
	return url;
}

/** Refuses a subject outside the Workspace, as missing. */
async function requireSubject(
	tx: Pick<typeof db, "select">,
	workspaceId: string,
	subjectKind: LinkSubjectKind,
	subjectId: string,
): Promise<void> {
	if (subjectKind !== "issue")
		throw new WorkspaceError("Subject not found", "subjectId", "not_found");
	const [row] = await tx
		.select({ id: issue.id })
		.from(issue)
		.where(and(eq(issue.id, subjectId), eq(issue.workspaceId, workspaceId)));
	if (!row)
		throw new WorkspaceError("Subject not found", "subjectId", "not_found");
}

/** Adds one Link row to one subject; the same URL on another object is a second, independent row. */
export async function addLink(
	actorKind: WorkspaceMemberKind,
	actorId: string,
	workspaceId: string,
	input: AddLinkInput,
): Promise<WorkspaceLink> {
	await requireWriter(actorKind, actorId, workspaceId);
	const url = linkUrl(input.url);
	return db.transaction(async (tx) => {
		await requireSubject(tx, workspaceId, input.subjectKind, input.subjectId);
		const [created] = await tx
			.insert(link)
			.values({
				workspaceId,
				subjectKind: input.subjectKind,
				subjectId: input.subjectId,
				url,
				title: input.title ?? "",
				createdByKind: actorKind,
				createdById: actorId,
			})
			.returning();
		await tx.insert(workspaceEvent).values({
			workspaceId,
			actorKind,
			actorId,
			kind: "link_added",
			subjectKind: "link",
			subjectId: created.id,
			payload: {
				subjectKind: input.subjectKind,
				subjectId: input.subjectId,
			},
			createdAt: sql`clock_timestamp()`,
		});
		return created;
	});
}

/** Deletes one Link row; it stores no content or file, so nothing else changes. */
export async function removeLink(
	actorKind: WorkspaceMemberKind,
	actorId: string,
	workspaceId: string,
	linkId: string,
): Promise<void> {
	await requireWriter(actorKind, actorId, workspaceId);
	await db.transaction(async (tx) => {
		const [current] = await tx
			.select()
			.from(link)
			.where(and(eq(link.id, linkId), eq(link.workspaceId, workspaceId)));
		if (!current)
			throw new WorkspaceError("Link not found", "linkId", "not_found");
		await requireSubject(
			tx,
			workspaceId,
			current.subjectKind as LinkSubjectKind,
			current.subjectId,
		);
		await tx.delete(link).where(eq(link.id, linkId));
		await tx.insert(workspaceEvent).values({
			workspaceId,
			actorKind,
			actorId,
			kind: "link_removed",
			subjectKind: "link",
			subjectId: linkId,
			payload: {
				subjectKind: current.subjectKind,
				subjectId: current.subjectId,
			},
			createdAt: sql`clock_timestamp()`,
		});
	});
}

/** The Links on one subject, newest first; any Member who can read the subject may read them. */
export async function listLinks(
	actorKind: WorkspaceMemberKind,
	actorId: string,
	workspaceId: string,
	query: ListLinksQuery,
): Promise<WorkspaceLink[]> {
	await requireMember(actorKind, actorId, workspaceId);
	await requireSubject(db, workspaceId, query.subjectKind, query.subjectId);
	return db
		.select()
		.from(link)
		.where(
			and(
				eq(link.workspaceId, workspaceId),
				eq(link.subjectKind, query.subjectKind),
				eq(link.subjectId, query.subjectId),
			),
		)
		.orderBy(desc(link.createdAt), desc(link.id));
}
