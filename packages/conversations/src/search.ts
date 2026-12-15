import { db } from "@orqestra/db";
import { conversation, project } from "@orqestra/db/schema";
import { and, desc, eq, ilike, isNotNull, isNull, ne } from "drizzle-orm";

const SEARCH_LIMIT = 10;

const escapeLike = (value: string) => value.replace(/[\\%_]/g, "\\$&");

const likePattern = (query: string) => `%${escapeLike(query)}%`;

/** A Conversation the caller may open, as the search returns it. */
export type SearchConversation = {
	id: string;
	title: string;
	/** The Project a private Project Conversation is about; absent for a personal Conversation. */
	projectName?: string;
};

/**
 * Searches the caller's own personal Conversations and private Project Conversations by title.
 * Other Users' Conversations, Issue comment feeds, Subagents and Scheduled Task Firings are never matched.
 */
export async function searchConversations(
	userId: string,
	query: string,
): Promise<SearchConversation[]> {
	const q = query.trim();
	if (!q) return [];
	const rows = await db
		.select({
			id: conversation.id,
			title: conversation.title,
			projectName: project.name,
		})
		.from(conversation)
		.leftJoin(project, eq(project.id, conversation.contextProjectId))
		.where(
			and(
				eq(conversation.userId, userId),
				isNull(conversation.projectId),
				isNull(conversation.issueId),
				isNull(conversation.parentId),
				isNull(conversation.scheduledTaskId),
				isNotNull(conversation.title),
				ne(conversation.title, ""),
				ilike(conversation.title, likePattern(q)),
			),
		)
		.orderBy(desc(conversation.updatedAt), desc(conversation.id))
		.limit(SEARCH_LIMIT);
	return rows.flatMap((row) =>
		row.title === null
			? []
			: [
					row.projectName
						? { id: row.id, title: row.title, projectName: row.projectName }
						: { id: row.id, title: row.title },
				],
	);
}
