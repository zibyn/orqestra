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

/** A handoff submission, mirrored by the api's request body. */
export const handoffInputSchema = z.object({
	submissionId: z.string().trim().min(1).max(200),
	issueId: z.uuid().optional(),
	issue: handoffIssueInput.optional(),
	instruction: z.string().trim().min(1).max(20_000),
	agentIds: z.array(z.string().trim().min(1)).min(1).max(16),
	mentions: z.array(handoffParticipant).max(100).optional(),
	fileIds: z.array(z.uuid()).max(20).optional(),
	snippets: z
		.array(
			z.object({
				conversationId: z.uuid(),
				messageId: z.number().int().positive(),
				text: z.string().trim().min(1).max(20_000),
			}),
		)
		.max(20)
		.optional(),
	sandboxPaths: z.array(z.string().min(1)).max(20).optional(),
	links: z.array(handoffLinkInput).max(20).optional(),
});

/** What one handoff submission asks for. */
export type HandoffInput = z.infer<typeof handoffInputSchema>;
