import { ISSUE_STATUSES, type IssueStatus } from "@orqestra/db/schema";
import { WorkspaceError } from "@orqestra/workspaces";
import { z } from "zod";

/** An Issue Status input, validated against the single list while keeping the domain's error code. */
export const issueStatusInput = z.string().transform((value) => {
	const parsed = z.enum(ISSUE_STATUSES).safeParse(value);
	if (!parsed.success)
		throw new WorkspaceError(
			"The status must be open or closed",
			"status",
			"invalid_status",
		);
	return parsed.data as IssueStatus;
});

/** A Workspace Member named as a Participant or Mention. */
export const handoffParticipant = z.object({
	actorKind: z.enum(["user", "agent"]),
	actorId: z.string().min(1),
});

/** The Issue a handoff creates. */
export const handoffIssueInput = z.object({
	title: z.string().trim().min(1).max(200),
	body: z.string().max(20_000).optional(),
	status: issueStatusInput.optional(),
	participantIds: z.array(handoffParticipant).max(100).optional(),
});

/** A Link attached to a handoff's Issue. */
export const handoffLinkInput = z.object({
	url: z.string().trim().min(1),
	title: z.string().max(200).optional(),
});

/** A handoff submission handled in-process by the legacy handoff test seam. */
export type HandoffInput = {
	submissionId: string;
	issueId?: string;
	issue?: z.infer<typeof handoffIssueInput>;
	instruction: string;
	agentIds: string[];
	mentions?: z.infer<typeof handoffParticipant>[];
	fileIds?: string[];
	snippets?: {
		conversationId: string;
		messageId: number;
		text: string;
	}[];
	sandboxPaths?: string[];
	links?: z.infer<typeof handoffLinkInput>[];
};

/** One selected passage of a personal Conversation message. */
export const shareSnippetInput = z.object({
	conversationId: z.uuid(),
	messageId: z.number().int().positive(),
	text: z.string().trim().min(1).max(20_000),
});

/** One share of selected material into an existing or new Issue, without any Agent recipient or instruction. */
export const shareInputSchema = z.object({
	submissionId: z.string().trim().min(1).max(200),
	issueId: z.uuid().optional(),
	issue: handoffIssueInput.optional(),
	fileIds: z.array(z.uuid()).max(20).optional(),
	snippets: z.array(shareSnippetInput).max(20).optional(),
	sandboxPaths: z.array(z.string().min(1)).max(20).optional(),
	links: z.array(handoffLinkInput).max(20).optional(),
});

/** What one material share submission asks for. */
export type ShareInput = z.infer<typeof shareInputSchema>;
