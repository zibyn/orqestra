import { db } from "@orqestra/db";
import {
	conversation,
	issue,
	type LinkKind,
	link,
	type ProjectMemberKind,
	projectEvent,
	threadParticipant,
} from "@orqestra/db/schema";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { ProjectError, requireMember, requireWriter } from "./index.ts";

/** What a Link points at: one Issue or one Thread. */
export type LinkSubjectKind = "thread" | "issue";

/** A Link as stored. */
export type ProjectLink = typeof link.$inferSelect;

export type AddLinkInput = {
	subjectKind: LinkSubjectKind;
	subjectId: string;
	kind?: LinkKind;
	url: string;
	title?: string;
};

export type ListLinksQuery = {
	subjectKind: LinkSubjectKind;
	subjectId: string;
};

const LINK_KINDS = new Set<LinkKind>(["url", "pull_request", "document"]);

function linkKind(raw: LinkKind): LinkKind {
	if (!LINK_KINDS.has(raw))
		throw new ProjectError(
			"The kind must be url, pull_request or document",
			"kind",
			"invalid_link",
		);
	return raw;
}

function linkUrl(raw: string): string {
	const url = raw.trim();
	if (!url)
		throw new ProjectError("The URL is required", "url", "invalid_link");
	return url;
}

/**
 * Refuses a subject outside the Project, or a private Thread the Actor does not take part in: a private Thread
 * reads as missing to everyone else, Links included. Visibility is checked here against `thread_participant`
 * rather than through `@orqestra/conversations`, which this package must not import.
 */
async function requireSubject(
	tx: Pick<typeof db, "select">,
	actorKind: ProjectMemberKind,
	actorId: string,
	projectId: string,
	subjectKind: LinkSubjectKind,
	subjectId: string,
): Promise<"project" | "private" | null> {
	if (subjectKind === "issue") {
		const [row] = await tx
			.select({ id: issue.id })
			.from(issue)
			.where(and(eq(issue.id, subjectId), eq(issue.projectId, projectId)));
		if (!row)
			throw new ProjectError("Subject not found", "subjectId", "not_found");
		return null;
	}
	const [thread] = await tx
		.select({ id: conversation.id, visibility: conversation.visibility })
		.from(conversation)
		.where(
			and(
				eq(conversation.id, subjectId),
				eq(conversation.projectId, projectId),
				isNull(conversation.parentId),
			),
		);
	if (!thread)
		throw new ProjectError("Subject not found", "subjectId", "not_found");
	if (thread.visibility === "private") {
		const [participant] = await tx
			.select({ actorId: threadParticipant.actorId })
			.from(threadParticipant)
			.where(
				and(
					eq(threadParticipant.conversationId, subjectId),
					eq(threadParticipant.actorKind, actorKind),
					eq(threadParticipant.actorId, actorId),
				),
			);
		if (!participant)
			throw new ProjectError("Subject not found", "subjectId", "not_found");
	}
	return thread.visibility;
}

/** Adds one Link row to one subject; the same URL on another object is a second, independent row. */
export async function addLink(
	actorKind: ProjectMemberKind,
	actorId: string,
	projectId: string,
	input: AddLinkInput,
): Promise<ProjectLink> {
	await requireWriter(actorKind, actorId, projectId);
	const kind = linkKind(input.kind ?? "url");
	const url = linkUrl(input.url);
	return db.transaction(async (tx) => {
		const visibility = await requireSubject(
			tx,
			actorKind,
			actorId,
			projectId,
			input.subjectKind,
			input.subjectId,
		);
		const [created] = await tx
			.insert(link)
			.values({
				projectId,
				subjectKind: input.subjectKind,
				subjectId: input.subjectId,
				kind,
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
				...(visibility ? { visibility } : {}),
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
		const visibility = await requireSubject(
			tx,
			actorKind,
			actorId,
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
				...(visibility ? { visibility } : {}),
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
	await requireSubject(
		db,
		actorKind,
		actorId,
		projectId,
		query.subjectKind,
		query.subjectId,
	);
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
