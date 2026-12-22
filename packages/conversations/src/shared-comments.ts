import { db, type Tx } from "@orqestra/db";
import { conversation } from "@orqestra/db/schema";
import { and, eq } from "drizzle-orm";

/** The database, or one of its transactions. */
type Database = typeof db | Tx;

/** The Issue's shared comment root id, if it exists. */
export async function sharedCommentsId(
	database: Database,
	workspaceId: string,
	issueId: string,
	{ forUpdate = false }: { forUpdate?: boolean } = {},
): Promise<string | undefined> {
	const query = database
		.select({ id: conversation.id })
		.from(conversation)
		.where(
			and(
				eq(conversation.issueId, issueId),
				eq(conversation.workspaceId, workspaceId),
				eq(conversation.purpose, "issue_comments"),
			),
		)
		.limit(1);
	const [row] = forUpdate ? await query.for("update") : await query;
	return row?.id;
}
