import type { Message } from "@earendil-works/pi-ai";
import { messageText } from "@orqestra/conversations/shared";
import { m } from "#/paraglide/messages";

/** The kind of thing a private Project Conversation's message references. */
export type ReferenceKind = "issue" | "file";

/** An Issue or Project File a message references, as its JSON carries it for the chips. */
export type Reference = {
	subjectKind: ReferenceKind;
	subjectId: string;
	title: string;
};

/** A private Project Conversation as `GET /projects/:id/conversations` lists it. */
export type ProjectConversation = {
	id: string;
	title: string | null;
	agentId: string | null;
	agent: { id: string; name: string } | null;
	unread: boolean;
	unreadCount: number;
	createdAt: string | Date;
	updatedAt: string | Date;
};

/** A chat's title, falling back to the untitled label. */
export const conversationTitle = (conversation: ProjectConversation) =>
	conversation.title ?? m.untitled_conversation();

/** The Project page's empty state, or undefined while there is a chat to show. */
export const emptyState = (conversations: ProjectConversation[]) =>
	conversations.length === 0 ? m.project_chat_empty() : undefined;

/** The chats grouped under the Agent that replies, newest group first. */
export function groupConversations(conversations: ProjectConversation[]) {
	const groups: {
		agentId: string;
		name: string;
		conversations: ProjectConversation[];
	}[] = [];
	for (const conversation of conversations) {
		const agentId = conversation.agentId ?? "";
		let group = groups.find((candidate) => candidate.agentId === agentId);
		if (!group) {
			group = {
				agentId,
				name: conversation.agent?.name ?? conversation.agentId ?? "",
				conversations: [],
			};
			groups.push(group);
		}
		group.conversations.push(conversation);
	}
	return groups;
}

/** The references a message's JSON carries, ignoring anything that is not a chip. */
export function messageReferences(message: unknown): Reference[] {
	const references = (message as { references?: unknown }).references;
	if (!Array.isArray(references)) return [];
	return references.filter(
		(reference): reference is Reference =>
			!!reference &&
			typeof reference === "object" &&
			((reference as Reference).subjectKind === "issue" ||
				(reference as Reference).subjectKind === "file") &&
			typeof (reference as Reference).subjectId === "string" &&
			typeof (reference as Reference).title === "string",
	);
}

/** A reference chip's label. */
export const referenceLabel = (reference: Reference) =>
	reference.subjectKind === "issue"
		? m.reference_issue({ title: reference.title })
		: m.reference_file({ title: reference.title });

/**
 * The conversation page's Project banner: a private Project Conversation says only its User sees it, while a
 * Project Thread says every Member does; a personal Conversation has none.
 */
export const projectBanner = (conversation: {
	private?: boolean;
	project: { name: string } | null;
}) =>
	conversation.project
		? conversation.private
			? m.project_private({ name: conversation.project.name })
			: m.project_shared({ name: conversation.project.name })
		: undefined;

const MAX_ISSUE_TITLE = 200;
const MAX_ISSUE_BODY = 20_000;

/**
 * A User message's own words: its first text part, because the server appends Attachment text and the injected
 * `<references>` block as further text parts that are not what the User wrote.
 */
function userMessageText(message: Message): string {
	const content = (message as { content?: unknown }).content;
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	const [first] = content;
	return first &&
		typeof first === "object" &&
		(first as { type?: string }).type === "text"
		? String((first as { text?: unknown }).text ?? "")
		: "";
}

/**
 * The title and body an Issue created from a private Project Conversation starts with: the Conversation's title, or
 * its first User message, and every text message joined with blank lines. Both are truncated to the form's limits and
 * stay editable before the User submits.
 */
export function projectConversationIssueDraft(conversation: {
	title: string | null;
	messages: { message: unknown }[];
}): { title: string; body: string } {
	const messages = conversation.messages.map((row) => row.message as Message);
	const text = messages
		.filter(
			(message) => message.role === "user" || message.role === "assistant",
		)
		.map((message) =>
			(message.role === "user"
				? userMessageText(message)
				: messageText(message)
			).trim(),
		)
		.filter(Boolean);
	const firstUser = messages.find((message) => message.role === "user");
	const title =
		conversation.title?.trim() ||
		(firstUser ? userMessageText(firstUser).trim() : "");
	return {
		title: title.slice(0, MAX_ISSUE_TITLE),
		body: text.join("\n\n").slice(0, MAX_ISSUE_BODY),
	};
}
