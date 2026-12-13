/** The collaboration shapes the Threads UI reads: the api's Thread list and detail, Members, Issues and Rules. */

export type ActorKind = "user" | "agent";

export type ActorRef = { actorKind: ActorKind; actorId: string };

export type ProjectMember = {
	actorKind: ActorKind;
	actorId: string;
	role: "owner" | "editor" | "viewer";
	sponsorUserId: string | null;
	name: string | null;
	email: string | null;
	description: string | null;
};

export type IssueSummary = {
	id: string;
	title: string;
	status: { id: string; name: string; type: string };
};

export type ThreadAgent = { id: string; name: string };

export type ThreadParticipant = ActorRef & {
	addedByKind?: "user" | "agent" | "system";
	addedById?: string;
	createdAt?: Date | string;
};

export type ThreadMessage = {
	id: number;
	message: unknown;
	authorKind: ActorKind | null;
	authorId: string | null;
	createdAt: Date | string;
	mentions: ActorRef[];
};

export type ThreadItem = {
	id: string;
	title: string | null;
	visibility: "project" | "private";
	agentId: string | null;
	agent: ThreadAgent | null;
	issueId: string | null;
	issue: IssueSummary | null;
	participants: ThreadParticipant[];
	unreadCount: number;
	createdAt: Date | string;
	updatedAt: Date | string;
	lastMessageAt?: Date | string | null;
	/** Who created the Thread, from its `thread_created` event; null when it cannot be known. */
	creator?: ActorRef | null;
};

export type ThreadDetail = ThreadItem & {
	projectId: string;
	messages: ThreadMessage[];
	read: { lastReadMessageId: number } | null;
	/** The Thread's own Run state, so its page need not read the whole Conversation. */
	status: string;
	awaitingReply: boolean;
	creator: ActorRef | null;
};

export type ActivityEvent = {
	id: string;
	actorKind: ActorKind | "system";
	actorId: string;
	kind: string;
	subjectKind: "thread" | "issue" | "link" | "member";
	subjectId: string;
	payload: unknown;
	createdAt: Date | string;
};

/** A Member's display name: their name, email or id, whichever is there. */
export const memberName = (
	members: ProjectMember[],
	actorKind: ActorKind | null,
	actorId: string | null,
) => {
	if (!actorId) return "";
	const member = members.find(
		(m) => m.actorKind === actorKind && m.actorId === actorId,
	);
	return member?.name ?? member?.email ?? actorId;
};

/** A time in the reader's locale. */
export const threadTime = (value: Date | string, locale: string) =>
	new Date(value).toLocaleString(locale, {
		dateStyle: "medium",
		timeStyle: "short",
	});

/** The Actors a message names, found by `@name` in its text. */
export function parseMentions(
	text: string,
	members: ProjectMember[],
): ActorRef[] {
	const lowered = text.toLowerCase();
	return members
		.filter((member) => {
			const name = member.name ?? member.email;
			return !!name && lowered.includes(`@${name.toLowerCase()}`);
		})
		.map((member) => ({
			actorKind: member.actorKind,
			actorId: member.actorId,
		}));
}

/** The text split at the names it mentions, so the UI can highlight each. */
export function mentionSegments(
	text: string,
	members: ProjectMember[],
	mentions: ActorRef[],
) {
	const names = mentions
		.map((mention) => memberName(members, mention.actorKind, mention.actorId))
		.filter(Boolean)
		.sort((a, b) => b.length - a.length);
	if (!names.length) return [{ text, mention: false }];
	const pattern = new RegExp(
		`@(?:${names.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`,
		"gi",
	);
	const segments: { text: string; mention: boolean }[] = [];
	let at = 0;
	for (const match of text.matchAll(pattern)) {
		if (match.index > at)
			segments.push({ text: text.slice(at, match.index), mention: false });
		segments.push({ text: match[0], mention: true });
		at = match.index + match[0].length;
	}
	if (at < text.length) segments.push({ text: text.slice(at), mention: false });
	return segments;
}

/** The files a Message was sent with. */
export const messageAttachments = (message: unknown) => {
	const attachments = (
		message as { attachments?: { name: string; path: string }[] }
	).attachments;
	return Array.isArray(attachments) ? attachments : [];
};

/** The text of a pi Message, without thinking or tool calls. */
export const messageText = (message: unknown) => {
	const content = (message as { content?: unknown }).content;
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.map((part) =>
			part &&
			typeof part === "object" &&
			(part as { type?: string }).type === "text"
				? String((part as { text?: unknown }).text ?? "")
				: "",
		)
		.join("");
};
