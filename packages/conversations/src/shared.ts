// No Node imports: browser code can use this module (as @orqestra/conversations/shared)
import type { Message } from "@earendil-works/pi-ai";
import {
	askedQuestion,
	messageAsksQuestion,
} from "@orqestra/workspaces/shared";
import { z } from "zod";

export type {
	AskedQuestion,
	AttentionReason,
	IssueStatus,
	WorkCategory,
	WorkKind,
	WorkKindFilter,
} from "@orqestra/workspaces/shared";
export {
	ATTENTION_REASONS,
	ISSUE_STATUSES,
	WORK_CATEGORIES,
	WORK_KIND_FILTERS,
	WORK_KINDS,
} from "@orqestra/workspaces/shared";
export { askedQuestion, messageAsksQuestion };

/** The personal Skill version a User explicitly chose with /skill: in one message. */
export type PersonalSkillBinding = {
	id: string;
	name: string;
	versionId: number;
	version: number;
	source: "personal";
};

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
	const question = askedQuestion(message)?.question.trim();
	if (!question) return text;
	return text.trim() ? `${text}\n${question}` : question;
}

/** One user-selected conclusion as a quoted Markdown block that keeps its author and original comment link. */
export function formatCommentCitation({
	text,
	authorName,
	commentId,
	workspaceId,
	issueId,
}: {
	text: string;
	authorName: string;
	commentId: number;
	workspaceId: string;
	issueId: string;
}): string {
	const quoted = text
		.trim()
		.split(/\r?\n/)
		.map((line) => (line.trim() ? `> ${line}` : ">"))
		.join("\n");
	const author = authorName.replace(/\s+/g, " ").trim() || "Unknown author";
	const link = `/workspaces/${workspaceId}/issues/${issueId}#issue-comment-${commentId}`;
	return `${quoted}\n>\n> — ${author} · [comment #${commentId}](${link})`;
}

/** Appends one citation block to an Issue body, keeping the existing text and a blank line between them. */
export function appendCitationToBody(body: string, citation: string): string {
	const current = body.trimEnd();
	return current ? `${current}\n\n${citation}` : citation;
}

/** Limits shared by `issue_deliver`, its saved publication, and Handoff links. */
export const DELIVERY_LIMITS = {
	text: 20_000,
	links: 20,
	linkTitle: 200,
	deliveryKey: 500,
} as const;

/** A Link on a delivery or handoff, with its trimmed URL and empty title when none was given. */
export type DeliveryLink = {
	url: string;
	title: string;
};

type DeliveryLinkParse =
	| { ok: true; link: DeliveryLink }
	| { ok: false; error: "invalid_url" | "protocol" | "title" };

/** Parses one http(s) Link with the delivery and handoff rules. */
export function parseDeliveryLink(
	raw: unknown,
	{ normalizeUrl = true }: { normalizeUrl?: boolean } = {},
): DeliveryLinkParse {
	if (!raw || typeof raw !== "object")
		return { ok: false, error: "invalid_url" };
	const item = raw as { url?: unknown; title?: unknown };
	if (typeof item.url !== "string") return { ok: false, error: "invalid_url" };
	const trimmed = item.url.trim();
	let parsed: URL;
	try {
		parsed = new URL(trimmed);
	} catch {
		return { ok: false, error: "invalid_url" };
	}
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:")
		return { ok: false, error: "protocol" };
	if (
		item.title !== undefined &&
		(typeof item.title !== "string" ||
			item.title.length > DELIVERY_LIMITS.linkTitle)
	)
		return { ok: false, error: "title" };
	return {
		ok: true,
		link: {
			url: normalizeUrl ? parsed.toString() : trimmed,
			title: typeof item.title === "string" ? item.title : "",
		},
	};
}

/** The trimmed delivery text, or undefined when it is empty or over its limit. */
export function parseDeliveryText(raw: unknown): string | undefined {
	if (typeof raw !== "string") return undefined;
	const text = raw.trim();
	if (!text || text.length > DELIVERY_LIMITS.text) return undefined;
	return text;
}

/** The validated content of one `issue_deliver` call, or undefined when it is malformed. */
export function parseDeliveryContent(raw: {
	text?: unknown;
	links?: unknown;
}): { text: string; links: DeliveryLink[] } | undefined {
	const text = parseDeliveryText(raw.text);
	if (text === undefined) return undefined;
	const rawLinks = raw.links ?? [];
	if (!Array.isArray(rawLinks) || rawLinks.length > DELIVERY_LIMITS.links)
		return undefined;
	const links: DeliveryLink[] = [];
	for (const item of rawLinks) {
		const parsed = parseDeliveryLink(item);
		if (!parsed.ok) return undefined;
		links.push(parsed.link);
	}
	return { text, links };
}

/** The explicit delivery arguments of one `issue_deliver` Tool call, when they are valid. */
export function parseDeliverySubmission(call: {
	id?: unknown;
	arguments?: unknown;
}): { deliveryKey: string; text: string; links: DeliveryLink[] } | undefined {
	const deliveryKey = typeof call.id === "string" ? call.id.trim() : "";
	if (!deliveryKey || deliveryKey.length > DELIVERY_LIMITS.deliveryKey)
		return undefined;
	const args = (call.arguments ?? {}) as {
		text?: unknown;
		links?: unknown;
	};
	const content = parseDeliveryContent(args);
	if (!content) return undefined;
	return { deliveryKey, ...content };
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
