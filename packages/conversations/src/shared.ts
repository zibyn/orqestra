// No Node imports: browser code can use this module (as @orqestra/conversations/shared)
import type { Message } from "@earendil-works/pi-ai";
import { z } from "zod";

/** A Spending Limit: none, or so many dollars a calendar month; $0 lets nothing be spent. */
export const spendingLimit = z.discriminatedUnion("mode", [
	z.object({ mode: z.literal("unlimited") }),
	z.object({ mode: z.literal("limited"), usd: z.number().nonnegative() }),
]);
export type SpendingLimit = z.infer<typeof spendingLimit>;

/** A User's own Spending Limit, or `default`: the Limits' default for everyone. */
export const userSpendingLimit = z.discriminatedUnion("mode", [
	z.object({ mode: z.literal("default") }),
	...spendingLimit.options,
]);
export type UserSpendingLimit = z.infer<typeof userSpendingLimit>;

/** An IANA time zone name this runtime knows. */
export const timeZone = z.string().refine((zone) => {
	try {
		new Intl.DateTimeFormat("en", { timeZone: zone });
		return true;
	} catch {
		return false;
	}
}, "not a time zone");

/** The largest attachment a User can upload into a Sandbox. */
export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;

/** A message's text, without thinking or tool calls. */
export const messageText = (message: Message) =>
	typeof message.content === "string"
		? message.content
		: message.content.map((c) => (c.type === "text" ? c.text : "")).join("");

/** A public comment's text: the message text plus the body of any `ask_user` Question it asks. */
export function publicMessageText(message: Message): string {
	const text = messageText(message);
	if (typeof message.content === "string") return text;
	let question: string | undefined;
	for (const part of message.content as unknown[]) {
		if (!part || typeof part !== "object") continue;
		const call = part as {
			type?: unknown;
			name?: unknown;
			arguments?: unknown;
		};
		if (call.type !== "toolCall" || call.name !== "ask_user") continue;
		const args = (call.arguments ?? {}) as { question?: unknown };
		if (typeof args.question === "string" && args.question.trim())
			question = args.question.trim();
	}
	if (!question) return text;
	return text.trim() ? `${text}\n${question}` : question;
}

/** A targeted Agent-to-Agent message inside an Issue, as its public expandable record carries it. */
export type AgentMessageMetadata = {
	id: string;
	kind: "ask" | "reply";
	fromAgentId: string;
	toAgentId: string;
	requestId: string;
	status: "delivered" | "blocked";
};

/** An explicit human-facing delivery inside an Issue, as its public comment carries it. */
export type DeliverableMetadata = {
	id: string;
	deliveryKey: string;
};

/** The delivery metadata of a public Agent comment, if it is one. */
export function deliverableOf(value: unknown): DeliverableMetadata | null {
	const meta = (value as { delivery?: unknown } | null | undefined)?.delivery;
	if (!meta || typeof meta !== "object") return null;
	const m = meta as Record<string, unknown>;
	if (typeof m.id !== "string" || typeof m.deliveryKey !== "string")
		return null;
	return { id: m.id, deliveryKey: m.deliveryKey };
}

/** The targeted-message metadata of a public Agent comment, if it is one. */
export function agentMessageOf(value: unknown): AgentMessageMetadata | null {
	const meta = (value as { agentMessage?: unknown } | null | undefined)
		?.agentMessage;
	if (!meta || typeof meta !== "object") return null;
	const m = meta as Record<string, unknown>;
	if (
		typeof m.id !== "string" ||
		(m.kind !== "ask" && m.kind !== "reply") ||
		typeof m.fromAgentId !== "string" ||
		typeof m.toAgentId !== "string" ||
		typeof m.requestId !== "string" ||
		(m.status !== "delivered" && m.status !== "blocked")
	)
		return null;
	return {
		id: m.id,
		kind: m.kind,
		fromAgentId: m.fromAgentId,
		toAgentId: m.toAgentId,
		requestId: m.requestId,
		status: m.status,
	};
}
