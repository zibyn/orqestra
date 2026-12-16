import { db } from "@orqestra/db";
import {
	issue,
	issueStatus,
	libraryFile,
	workspace,
} from "@orqestra/db/schema";
import { readableWorkspace } from "@orqestra/workspaces";
import { and, desc, eq, inArray, isNull, ne, or } from "drizzle-orm";
import { ConversationError } from "./errors.ts";

/** The Issues and Files a message references; a personal Conversation may bring in any the User can read. */
export type ReferenceInput = {
	issueIds?: string[];
	fileIds?: string[];
};

/** An Issue or File a message references, as its JSON carries it for the chips. */
export type ReferenceChip = {
	subjectKind: "issue" | "file";
	subjectId: string;
	title: string;
};

/** An Issue or File the Composer offers to reference. */
export type ReferenceOptions = {
	personalFiles: { id: string; name: string }[];
	workspaces: {
		id: string;
		name: string;
		issues: { id: string; title: string }[];
		files: { id: string; name: string }[];
	}[];
};

/** A reference block's attributes keep the text they quote from closing the tag. */
const quoteAttribute = (text: string) =>
	text
		.replace(/&/g, "&amp;")
		.replace(/"/g, "&quot;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;");

/** Referenced content that cannot close the block, or a tag inside it, early. */
const inside = (text: string) =>
	text
		.replace(/<\/references/gi, "<\\/references")
		.replace(/<\/issue/gi, "<\\/issue")
		.replace(/<\/file/gi, "<\\/file");

/**
 * The references a User's message brings in, validated against what they may read: the chips the web shows, and
 * the block the Agent reads, with each Issue's title, body and Status and each text File's content.
 */
export async function resolveReferences(
	userId: string,
	references: ReferenceInput | undefined,
	quotedText: (key: string) => Promise<string | undefined>,
): Promise<{ chips: ReferenceChip[]; block: string }> {
	const issueIds = [...new Set(references?.issueIds ?? [])];
	const fileIds = [...new Set(references?.fileIds ?? [])];
	const chips: ReferenceChip[] = [];
	const blocks: string[] = [];
	if (issueIds.length) {
		const issues = await db
			.select({
				id: issue.id,
				title: issue.title,
				body: issue.body,
				status: issueStatus.name,
			})
			.from(issue)
			.innerJoin(issueStatus, eq(issueStatus.id, issue.statusId))
			.where(
				and(
					inArray(issue.id, issueIds),
					readableWorkspace("user", userId, issue.workspaceId),
				),
			);
		if (issues.length !== issueIds.length)
			throw new ConversationError("Issue not found", "references", "not_found");
		const byId = new Map(issues.map((row) => [row.id, row]));
		for (const id of issueIds) {
			const row = byId.get(id) as (typeof issues)[number];
			chips.push({ subjectKind: "issue", subjectId: id, title: row.title });
			blocks.push(
				`<issue id="${id}" title="${quoteAttribute(row.title)}" status="${quoteAttribute(row.status)}">\n${inside(row.body)}\n</issue>`,
			);
		}
	}
	if (fileIds.length) {
		const files = await db
			.select({
				id: libraryFile.id,
				name: libraryFile.name,
				kind: libraryFile.kind,
				key: libraryFile.key,
			})
			.from(libraryFile)
			.where(
				and(
					inArray(libraryFile.id, fileIds),
					eq(libraryFile.scope, "library"),
					or(
						and(
							eq(libraryFile.userId, userId),
							isNull(libraryFile.workspaceId),
						),
						readableWorkspace("user", userId, libraryFile.workspaceId),
					),
				),
			);
		if (files.length !== fileIds.length)
			throw new ConversationError("File not found", "references", "not_found");
		const byId = new Map(files.map((row) => [row.id, row]));
		for (const id of fileIds) {
			const row = byId.get(id) as (typeof files)[number];
			chips.push({ subjectKind: "file", subjectId: id, title: row.name });
			const content =
				row.kind === "text" ? await quotedText(row.key) : undefined;
			blocks.push(
				content === undefined
					? `<file name="${quoteAttribute(row.name)}" binary="true" />`
					: `<file name="${quoteAttribute(row.name)}">\n${inside(content)}\n</file>`,
			);
		}
	}
	return {
		chips,
		block: blocks.length
			? `<references>\n${blocks.join("\n")}\n</references>`
			: "",
	};
}

/**
 * The personal Files and readable Workspaces' Issues and Files a User may reference in a Conversation;
 * bounded per list so the Composer stays manageable.
 */
export async function referenceOptionsOf(
	userId: string,
): Promise<ReferenceOptions> {
	const workspaces = await db
		.select({ id: workspace.id, name: workspace.name })
		.from(workspace)
		.where(
			and(
				readableWorkspace("user", userId, workspace.id),
				ne(workspace.state, "deleting"),
			),
		)
		.orderBy(desc(workspace.updatedAt), desc(workspace.id));
	const [personalFiles, ...workspaceOptions] = await Promise.all([
		db
			.select({ id: libraryFile.id, name: libraryFile.name })
			.from(libraryFile)
			.where(
				and(
					eq(libraryFile.userId, userId),
					isNull(libraryFile.workspaceId),
					eq(libraryFile.scope, "library"),
				),
			)
			.orderBy(desc(libraryFile.createdAt), desc(libraryFile.id))
			.limit(100),
		...workspaces.map(async (row) => {
			const [issues, files] = await Promise.all([
				db
					.select({ id: issue.id, title: issue.title })
					.from(issue)
					.where(eq(issue.workspaceId, row.id))
					.orderBy(desc(issue.updatedAt), desc(issue.id))
					.limit(100),
				db
					.select({ id: libraryFile.id, name: libraryFile.name })
					.from(libraryFile)
					.where(
						and(
							eq(libraryFile.workspaceId, row.id),
							eq(libraryFile.scope, "library"),
						),
					)
					.orderBy(desc(libraryFile.createdAt), desc(libraryFile.id))
					.limit(50),
			]);
			return { id: row.id, name: row.name, issues, files };
		}),
	]);
	return { personalFiles, workspaces: workspaceOptions };
}
