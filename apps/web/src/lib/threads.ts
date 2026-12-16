/** The collaboration shapes the Issue comments and the Inbox read: Members, Actors and Issues. */

export type ActorKind = "user" | "agent";

export type ActorRef = { actorKind: ActorKind; actorId: string };

export type WorkspaceMember = {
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

export type ThreadParticipant = ActorRef & {
	addedByKind?: "user" | "agent" | "system";
	addedById?: string;
	createdAt?: Date | string;
};

export type ActivityEvent = {
	id: string;
	actorKind: ActorKind | "system";
	actorId: string;
	kind: string;
	subjectKind: "thread" | "issue" | "link" | "member" | "workspace_update";
	subjectId: string;
	payload: unknown;
	createdAt: Date | string;
};

/** A Member's display name: their name, email or id, whichever is there. */
export const memberName = (
	members: WorkspaceMember[],
	actorKind: ActorKind | null,
	actorId: string | null,
) => {
	if (!actorId) return "";
	const member = members.find(
		(m) => m.actorKind === actorKind && m.actorId === actorId,
	);
	return member?.name ?? member?.email ?? actorId;
};

/** A time in the reader's locale and time zone. */
export const threadTime = (
	value: Date | string,
	locale: string,
	timeZone: string,
) =>
	new Date(value).toLocaleString(locale, {
		dateStyle: "medium",
		timeStyle: "short",
		timeZone,
	});

/** The Actors a message names, found by `@name` in its text. */
export function parseMentions(
	text: string,
	members: WorkspaceMember[],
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
