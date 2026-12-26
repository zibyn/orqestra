/** The collaboration shapes the Issue comments and the Inbox read: Members, Actors and Issues. */

import type { api } from "#/lib/api";

type WorkspaceRoute = ReturnType<ReturnType<typeof api>["api"]["workspaces"]>;
type ActivityPage = NonNullable<
	Awaited<ReturnType<WorkspaceRoute["activity"]["get"]>>["data"]
>;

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
	status: "open" | "closed";
};

export type ThreadParticipant = ActorRef & {
	addedByKind?: "user" | "agent" | "system";
	addedById?: string;
	createdAt?: Date | string;
};

export type ActivityEvent = ActivityPage["events"][number];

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

/** A Member's identity as plain text mentions show it: name, email or id. */
const memberIdentity = (member: WorkspaceMember) =>
	member.name ?? member.email ?? member.actorId;

/**
 * The unique handle a Member's mention uses in comment text: their display identity, or `identity#actorId` when
 * several Members share the same identity so choosing one cannot start another.
 */
export function memberMentionHandle(
	members: WorkspaceMember[],
	member: WorkspaceMember,
): string {
	const identity = memberIdentity(member);
	const same = members.filter(
		(candidate) =>
			memberIdentity(candidate).toLowerCase() === identity.toLowerCase(),
	);
	return same.length > 1 ? `${identity}#${member.actorId}` : identity;
}

/** The Actors a message names, found by `@name` in its text; ambiguous names never guess a Member. */
export function parseMentions(
	text: string,
	members: WorkspaceMember[],
): ActorRef[] {
	// code fences, inline code and blockquotes are quotations, not effective mentions
	const effective = text
		.replace(/```[\s\S]*?```/g, " ")
		.replace(/`[^`]*`/g, " ")
		.split("\n")
		.map((line) => (/^\s*>/.test(line) ? "" : line))
		.join("\n");
	let remaining = effective;
	const mentioned = new Set<string>();
	const identities = new Map<string, number>();
	for (const member of members) {
		const identity = memberIdentity(member);
		if (!identity) continue;
		const key = identity.toLowerCase();
		identities.set(key, (identities.get(key) ?? 0) + 1);
	}
	const named = members
		.map((member) => ({ member, handle: memberMentionHandle(members, member) }))
		.filter(({ handle }) => !!handle)
		.sort((a, b) => b.handle.length - a.handle.length);
	for (const { member, handle } of named) {
		const identity = memberIdentity(member);
		// a shared display name resolves only through its explicit `#actorId` handle
		if (
			(identities.get(identity.toLowerCase()) ?? 0) > 1 &&
			handle === identity
		)
			continue;
		const escaped = handle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
		const pattern = new RegExp(
			`(^|[^\\p{L}\\p{N}_])@${escaped}(?![\\p{L}\\p{N}_]|\\.[\\p{L}\\p{N}])`,
			"giu",
		);
		if (!pattern.test(remaining)) continue;
		mentioned.add(`${member.actorKind}:${member.actorId}`);
		remaining = remaining.replace(pattern, "$1 ");
	}
	return members
		.filter((member) => mentioned.has(`${member.actorKind}:${member.actorId}`))
		.map((member) => ({
			actorKind: member.actorKind,
			actorId: member.actorId,
		}));
}
