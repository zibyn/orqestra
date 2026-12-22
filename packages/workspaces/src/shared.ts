// No Node imports: browser code can use this module (as @orqestra/workspaces/shared)

export type {
	AttentionReason,
	IssueStatus,
	WorkCategory,
	WorkKind,
	WorkKindFilter,
} from "@orqestra/db/shared";
export {
	ATTENTION_REASONS,
	ISSUE_STATUSES,
	WORK_CATEGORIES,
	WORK_KIND_FILTERS,
	WORK_KINDS,
} from "@orqestra/db/shared";

/** A Question an Agent's `ask_user` tool call asked, with its suggested answers. */
export type AskedQuestion = {
	question: string;
	suggestions: string[];
};

/**
 * The `ask_user` Question a message's content asked, if any: the last well-formed call with a non-empty
 * question. A malformed call is skipped; its suggested answers keep only strings.
 */
export function askedQuestion(value: unknown): AskedQuestion | null {
	const content = (value as { content?: unknown } | null)?.content;
	if (!Array.isArray(content)) return null;
	let asked: AskedQuestion | null = null;
	for (const part of content) {
		if (!part || typeof part !== "object") continue;
		const call = part as {
			type?: unknown;
			name?: unknown;
			arguments?: unknown;
		};
		if (call.type !== "toolCall" || call.name !== "ask_user") continue;
		const args = (call.arguments ?? {}) as {
			question?: unknown;
			suggestions?: unknown;
		};
		if (typeof args.question !== "string" || !args.question.trim()) continue;
		asked = {
			question: args.question,
			suggestions: Array.isArray(args.suggestions)
				? args.suggestions.filter(
						(suggestion): suggestion is string =>
							typeof suggestion === "string",
					)
				: [],
		};
	}
	return asked;
}

/** Whether a message's content asks an `ask_user` Question. */
export const messageAsksQuestion = (value: unknown): boolean =>
	askedQuestion(value) !== null;
