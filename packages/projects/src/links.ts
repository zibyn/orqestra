import { db } from "@orqestra/db";
import {
	issue,
	link,
	type ProjectMemberKind,
	projectEvent,
} from "@orqestra/db/schema";
import { and, desc, eq, sql } from "drizzle-orm";
import { ProjectError, requireMember, requireWriter } from "./index.ts";

/** What a Link points at: one Issue. */
export type LinkSubjectKind = "issue";

/** A Link as stored. */
export type ProjectLink = typeof link.$inferSelect;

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
		throw new ProjectError("The URL is required", "url", "invalid_link");
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		throw new ProjectError("The URL is not valid", "url", "invalid_link");
	}
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:")
		throw new ProjectError(
			"The URL must be http or https",
			"url",
			"invalid_link",
		);
	return url;
}

/** Refuses a subject outside the Project, as missing. */
async function requireSubject(
	tx: Pick<typeof db, "select">,
	projectId: string,
	subjectKind: LinkSubjectKind,
	subjectId: string,
): Promise<void> {
	if (subjectKind !== "issue")
		throw new ProjectError("Subject not found", "subjectId", "not_found");
	const [row] = await tx
		.select({ id: issue.id })
		.from(issue)
		.where(and(eq(issue.id, subjectId), eq(issue.projectId, projectId)));
	if (!row)
		throw new ProjectError("Subject not found", "subjectId", "not_found");
}

/** Adds one Link row to one subject; the same URL on another object is a second, independent row. */
export async function addLink(
	actorKind: ProjectMemberKind,
	actorId: string,
	projectId: string,
	input: AddLinkInput,
): Promise<ProjectLink> {
	await requireWriter(actorKind, actorId, projectId);
	const url = linkUrl(input.url);
	return db.transaction(async (tx) => {
		await requireSubject(tx, projectId, input.subjectKind, input.subjectId);
		const [created] = await tx
			.insert(link)
			.values({
				projectId,
				subjectKind: input.subjectKind,
				subjectId: input.subjectId,
				url,
				title: input.title ?? "",
				createdByKind: actorKind,
				createdById: actorId,
			})
			.returning();
		await tx.insert(projectEvent).values({
			projectId,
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
	actorKind: ProjectMemberKind,
	actorId: string,
	projectId: string,
	linkId: string,
): Promise<void> {
	await requireWriter(actorKind, actorId, projectId);
	await db.transaction(async (tx) => {
		const [current] = await tx
			.select()
			.from(link)
			.where(and(eq(link.id, linkId), eq(link.projectId, projectId)));
		if (!current)
			throw new ProjectError("Link not found", "linkId", "not_found");
		await requireSubject(
			tx,
			projectId,
			current.subjectKind as LinkSubjectKind,
			current.subjectId,
		);
		await tx.delete(link).where(eq(link.id, linkId));
		await tx.insert(projectEvent).values({
			projectId,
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
	actorKind: ProjectMemberKind,
	actorId: string,
	projectId: string,
	query: ListLinksQuery,
): Promise<ProjectLink[]> {
	await requireMember(actorKind, actorId, projectId);
	await requireSubject(db, projectId, query.subjectKind, query.subjectId);
	return db
		.select()
		.from(link)
		.where(
			and(
				eq(link.projectId, projectId),
				eq(link.subjectKind, query.subjectKind),
				eq(link.subjectId, query.subjectId),
			),
		)
		.orderBy(desc(link.createdAt), desc(link.id));
}
