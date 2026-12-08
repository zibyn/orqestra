import type { AgentMessage, StreamFn } from "@earendil-works/pi-agent-core";
import type { Api, Message, Model } from "@earendil-works/pi-ai";
import {
	type CompactionSettings,
	calculateContextTokens,
	compact,
	DEFAULT_COMPACTION_SETTINGS,
	estimateTokens,
	shouldCompact,
} from "@earendil-works/pi-coding-agent";
import type { Transcript, TranscriptMessage } from "@orqestra/conversations";
import { toLlm } from "./memory.ts";

/**
 * The messages the model sees: everything, or the latest summary plus what it kept; compacts first when needed,
 * returning the new compaction for the caller to save.
 */
export async function prepareContext(
	transcript: Transcript,
	model: Model<Api>,
	overrides: Partial<CompactionSettings> | undefined,
	{ streamFn, signal }: { streamFn: StreamFn; signal: AbortSignal },
): Promise<{
	messages: AgentMessage[];
	compaction?: { summary: string; firstKeptId: number; tokensBefore: number };
}> {
	const rows = transcript.messages;
	const previous = transcript.compaction;
	const kept = previous
		? rows.slice(rows.findIndex((r) => r.id === previous.firstKeptId))
		: rows;
	const settings = { ...DEFAULT_COMPACTION_SETTINGS, ...overrides };
	const visible = (summary: string | undefined, from = kept) => [
		...(summary ? [summaryMessage(summary)] : []),
		...from.map((r) => r.message),
	];

	// usage reported before the last compaction measured the uncompacted history
	const trusted = kept.filter(
		(r) => !previous || r.createdAt > previous.createdAt,
	);
	const tokens = contextTokens(
		visible(previous?.summary).map(toLlm),
		trusted.length,
	);
	if (!shouldCompact(tokens, model.contextWindow, settings))
		return { messages: visible(previous?.summary) };
	const cut = cutIndex(kept, settings.keepRecentTokens);
	if (cut === 0) return { messages: visible(previous?.summary) };
	const result = await compact(
		{
			firstKeptEntryId: String(kept[cut].id),
			// a Memory message is the Memory Service's to show again, not the Conversation's to hand off
			messagesToSummarize: kept
				.slice(0, cut)
				.flatMap((r) => (r.message.role === "memory" ? [] : [r.message])),
			turnPrefixMessages: [],
			isSplitTurn: false,
			tokensBefore: tokens,
			previousSummary: previous?.summary,
			fileOps: { read: new Set(), written: new Set(), edited: new Set() },
			settings,
		},
		model,
		undefined, // auth comes from the registry through streamFn
		undefined,
		HANDOFF,
		signal,
		undefined,
		streamFn,
	);
	signal.throwIfAborted();
	return {
		messages: visible(result.summary, kept.slice(cut)),
		compaction: {
			summary: result.summary,
			firstKeptId: kept[cut].id,
			tokensBefore: tokens,
		},
	};
}

/**
 * What pi's summary must also carry for this Conversation alone, as a handoff to the Agent that goes on from it:
 * the state Orqestra keeps outside the messages, and what the User said in their own words. Memories stay for what outlives it.
 */
export const HANDOFF = `This summary is a handoff: the same agent continues this conversation from it alone. Also keep, under Critical Context:
- The user's own requests, corrections and stated preferences, quoted word for word where the exact wording matters.
- Subagents by number: each one's task, whether it is still working or how it ended, and what it reported.
- Background tool calls still under way, a timer set and its note, and a question awaiting the user's answer.
- Files by their full paths: attachments, and files written in the sandbox and what each holds.
- Memories written or changed in this conversation, by path.
Say plainly what is not yet done or not yet known: never fill a gap with a guess.`;

// how pi itself feeds a summary back to the model
const summaryMessage = (summary: string): Message => ({
	role: "user",
	content: `The conversation history before this point was compacted into the following summary:\n\n<summary>\n${summary}\n</summary>`,
	timestamp: Date.now(),
});

/** Last trustworthy reported usage plus an estimate of what came after it; `trustedTail` counts trailing messages whose usage is valid. */
function contextTokens(messages: Message[], trustedTail: number) {
	for (let i = messages.length - 1; i >= messages.length - trustedTail; i--) {
		const m = messages[i];
		if (
			m.role === "assistant" &&
			m.stopReason !== "error" &&
			m.stopReason !== "aborted"
		)
			return (
				calculateContextTokens(m.usage) +
				messages.slice(i + 1).reduce((n, x) => n + estimateTokens(x), 0)
			);
	}
	return messages.reduce((n, x) => n + estimateTokens(x), 0);
}

/** First kept row: keeps about `keepRecentTokens`, cut at a user message so no turn is split; 0 when nothing can go. */
function cutIndex(rows: TranscriptMessage[], keepRecentTokens: number) {
	let kept = 0;
	for (let i = rows.length - 1; i > 0; i--) {
		kept += estimateTokens(toLlm(rows[i].message));
		if (kept < keepRecentTokens) continue;
		const user = rows.findIndex((r, j) => j >= i && r.message.role === "user");
		return Math.max(user, 0);
	}
	return 0;
}
