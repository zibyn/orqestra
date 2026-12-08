// What the platform depends on the Memory Service by: its tokens, the shapes of its answers, and its Tool names.
// Only WebCrypto and types here, so it runs wherever the platform does.

/** What a token lets its holder do: read (a Subagent), also write (an Agent), or manage (the Memory page); each includes the one before. */
export type Scope = "read" | "write" | "manage";
/**
 * A token's claims: the User (`sub`), the scope, the Conversation writes come from (`conv`, required with `write`),
 * and when it expires (`exp`, seconds since the epoch).
 */
export type Claims = { sub: string; scope: Scope; conv?: string; exp: number };

/** Where a Memory came from: the User said it, the User confirmed the Agent's inference, or the Agent inferred it. */
export type Source = "stated" | "confirmed" | "inferred";
/** What a Memory says: what a change's `before` and `after` hold. */
export type Content = { description: string; source: Source; body: string };
/** A Memory: its time (ISO) and the Conversation of the change that last wrote it, and when it was last written as stated or confirmed. */
export type Memory = Content & {
	path: string;
	confirmed?: string;
	updatedAt: string;
	conversationId?: string;
};
/** A Memory as a list shows it. */
export type Entry = Pick<
	Memory,
	"path" | "description" | "source" | "updatedAt"
>;

/** A change made (a write Tool's `structuredContent`): its id, the User's rev after it (the same), and the Memory before and after; an edit adds the text it replaced. */
export type ChangeResult = {
	change: string;
	rev: string;
	path: string;
	before?: Content;
	after?: Content;
	old?: string;
	new?: string;
};
/** A write or delete refused because the Memory changed since the rev the caller saw it at: the rev and the Memory as they are now. */
export type ConflictResult = { conflict: true; rev: string; current?: Memory };

/**
 * The Memory Index (`GET /v1/index`): every Memory but the Overview as `entries` when they fit the budget; otherwise each first-level
 * directory's count as `dirs`, and the root's Memories that fit as `entries` (those that do not are counted as `dir: ""`).
 */
export type IndexView = {
	rev: string;
	overview?: string;
	entries?: Entry[];
	dirs?: { dir: string; count: number }[];
};
/** What changed since a rev (`GET /v1/changes`), with each Memory's description now, and the Overview's body when it changed. */
export type ChangesView = {
	rev: string;
	changes: {
		path: string;
		kind: "added" | "modified" | "deleted";
		description?: string;
	}[];
	overview?: string;
};

/** The Memory Tools by name, with the scope each needs. */
export const MEMORY_TOOLS = {
	memory_list: "read",
	memory_read: "read",
	memory_search: "read",
	memory_write: "write",
	memory_edit: "write",
	memory_delete: "write",
} as const satisfies Record<string, Scope>;
/** The Memory Tools that change a Memory: their `structuredContent` is a ChangeResult, or a ConflictResult when `isError`. */
export const MEMORY_CHANGES = [
	"memory_write",
	"memory_edit",
	"memory_delete",
] as const;

const SCOPES: readonly Scope[] = ["read", "write", "manage"];
/** Whether a token of scope `has` may do what needs `needs`. */
export const allows = (has: Scope, needs: Scope) =>
	SCOPES.indexOf(has) >= SCOPES.indexOf(needs);

const USER = /^[A-Za-z0-9_-]{1,64}$/;
const utf8 = new TextEncoder();
const base64url = (bytes: Uint8Array) =>
	btoa(String.fromCharCode(...bytes))
		.replace(/\+/g, "-")
		.replace(/\//g, "_")
		.replace(/=+$/, "");
const unbase64url = (s: string) =>
	Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) =>
		c.charCodeAt(0),
	);
const key = (secret: string, use: "sign" | "verify") => {
	if (!secret) throw new Error("The Memory Service secret is empty.");
	return crypto.subtle.importKey(
		"raw",
		utf8.encode(secret),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		[use],
	);
};
const HEADER = base64url(
	utf8.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })),
);

/** A token (an HS256 JWT) carrying `claims`, signed with the secret the platform shares with the Memory Service. */
export async function signToken(secret: string, claims: Claims) {
	const payload = `${HEADER}.${base64url(utf8.encode(JSON.stringify(claims)))}`;
	const signature = await crypto.subtle.sign(
		"HMAC",
		await key(secret, "sign"),
		utf8.encode(payload),
	);
	return `${payload}.${base64url(new Uint8Array(signature))}`;
}

/** The claims of `token` when it is an HS256 JWT signed with `secret`, well-formed and not expired; undefined otherwise. */
export async function verifyToken(
	secret: string,
	token: string,
): Promise<Claims | undefined> {
	const parts = token.split(".");
	if (parts.length !== 3) return;
	try {
		const header = JSON.parse(new TextDecoder().decode(unbase64url(parts[0])));
		if (header?.alg !== "HS256") return;
		const valid = await crypto.subtle.verify(
			"HMAC",
			await key(secret, "verify"),
			unbase64url(parts[2]),
			utf8.encode(`${parts[0]}.${parts[1]}`),
		);
		if (!valid) return;
		const claims = JSON.parse(new TextDecoder().decode(unbase64url(parts[1])));
		if (
			typeof claims?.sub !== "string" ||
			!USER.test(claims.sub) ||
			!SCOPES.includes(claims.scope) ||
			typeof claims.exp !== "number" ||
			claims.exp * 1000 <= Date.now() ||
			(claims.conv !== undefined && typeof claims.conv !== "string") ||
			(claims.scope === "write" && !claims.conv)
		)
			return;
		const { sub, scope, conv, exp } = claims as Claims;
		return { sub, scope, ...(conv !== undefined && { conv }), exp };
	} catch {
		// not base64url or not JSON: not a token of ours
		return;
	}
}
