// Integration Accounts: which Orqestra User each person of an Integration's workspace is, learned by their authorizing
// as themselves through the app's OAuth client, or by their opening, signed in to Orqestra, a link the app sent them where only they
// read it; never by matching emails. Orqestra keeps none of their tokens.
import { db } from "@orqestra/db";
import {
	integrationAccount as account,
	type IntegrationKind,
	integrationInstallation as installation,
	integrationLinkSent as linkSent,
} from "@orqestra/db/schema";
import { decryptSecret, encryptSecret } from "@orqestra/db/secret";
import { and, eq, lt } from "drizzle-orm";
import { z } from "zod";
import { callbackUrl, GrantRefused, tokenGrant } from "./installation.ts";
import type { Credentials, Fetch, OAuthClient, WorkSource } from "./ports.ts";

/** How long the User has at the authorization page, and to open a private link. */
const PENDING_TTL_MS = 10 * 60_000;

const pending = z.object({
	account: z.string(),
	userId: z.string(),
	expiresAt: z.number(),
});

const sentLink = z.object({
	account: z.string(),
	externalId: z.string(),
	name: z.string(),
	expiresAt: z.number(),
});

/** What a value sealed with ORQESTRA_ENCRYPTION_KEY holds, when it is `schema`'s and has not expired. */
function unsealed<T extends { expiresAt: number }>(
	schema: z.ZodType<T>,
	value: string | null,
) {
	const plain = value ? decryptSecret(value) : undefined;
	const parsed = plain ? schema.safeParse(JSON.parse(plain)) : undefined;
	return parsed?.success && parsed.data.expiresAt > Date.now()
		? parsed.data
		: undefined;
}

/**
 * The User a callback's `state` was started for, when it is an account authorization of `source` started within PENDING_TTL_MS:
 * undefined for any other state, such as an installation's. Sealed with ORQESTRA_ENCRYPTION_KEY, so nobody can make one for another User.
 */
export function accountState(source: WorkSource, state: string | null) {
	const sealed = unsealed(pending, state);
	return sealed?.account === source.kind ? sealed.userId : undefined;
}

/** The OAuth client people authorize as themselves through: the installation's own, or its credentials' `clientId` and `clientSecret`. */
async function oauthClient(
	source: WorkSource,
): Promise<OAuthClient | undefined> {
	const row = await db.query.integrationInstallation.findFirst({
		where: eq(installation.kind, source.kind),
		columns: { clientId: true, clientSecret: true, credentials: true },
	});
	if (row?.clientId)
		return {
			id: row.clientId,
			secret: (row.clientSecret && decryptSecret(row.clientSecret)) ?? "",
		};
	const plain = row?.credentials ? decryptSecret(row.credentials) : undefined;
	const credentials: Credentials = plain ? JSON.parse(plain) : {};
	return credentials.clientId
		? { id: credentials.clientId, secret: credentials.clientSecret ?? "" }
		: undefined;
}

/** The URL to send the User to so they authorize as themselves; undefined until the app's OAuth client is saved, or for a source whose people prove themselves another way. */
export async function startAccount(
	source: WorkSource,
	userId: string,
	orqestraUrl: string,
) {
	const { proof } = source;
	if (proof.mode !== "oauth") return undefined;
	const client = await oauthClient(source);
	if (!client) return undefined;
	const url = new URL(proof.authorizeUrl);
	url.search = new URLSearchParams({
		client_id: client.id,
		redirect_uri: callbackUrl(source, orqestraUrl),
		response_type: "code",
		scope: proof.scope,
		state: encryptSecret(
			JSON.stringify({
				account: source.kind,
				userId,
				expiresAt: Date.now() + PENDING_TTL_MS,
			}),
		),
	}).toString();
	return url.href;
}

/**
 * Links the User to the person, replacing the account they had linked but keeping the Agent they picked for it, and taking that person
 * from any other User, since the proof is theirs.
 */
async function linkAccount(
	kind: IntegrationKind,
	userId: string,
	person: { id: string; name: string },
) {
	await db.transaction(async (tx) => {
		const [replaced] = await tx
			.delete(account)
			.where(and(eq(account.kind, kind), eq(account.userId, userId)))
			.returning({ agentId: account.agentId });
		const agentId = replaced?.agentId ?? null;
		await tx
			.insert(account)
			.values({
				kind,
				externalId: person.id,
				userId,
				name: person.name,
				agentId,
			})
			.onConflictDoUpdate({
				target: [account.kind, account.externalId],
				set: { userId, name: person.name, agentId, createdAt: new Date() },
			});
	});
}

export type FinishAccountError = "state_invalid" | "denied" | "failed";

/**
 * The redirect back to the User `userId` signed in: links them to the person who authorized, replacing the account they had linked,
 * and taking that person from any other User, since authorizing as them is the proof. Revokes the token it was given.
 */
export async function finishAccount(
	source: WorkSource,
	userId: string,
	query: URLSearchParams,
	{
		orqestraUrl,
		fetch = globalThis.fetch,
	}: { orqestraUrl: string; fetch?: Fetch },
): Promise<FinishAccountError | undefined> {
	const { proof } = source;
	if (
		proof.mode !== "oauth" ||
		accountState(source, query.get("state")) !== userId
	)
		return "state_invalid";
	const code = query.get("code");
	if (!code) return "denied";
	try {
		const client = await oauthClient(source);
		if (!client) return "failed";
		const { access_token: token } = z
			.object({ access_token: z.string() })
			.parse(
				await tokenGrant(source, proof.tokenUrl, fetch, {
					grant_type: "authorization_code",
					code,
					redirect_uri: callbackUrl(source, orqestraUrl),
					client_id: client.id,
					client_secret: client.secret,
				}),
			);
		const person = await proof.account(token, fetch);
		await proof
			.revoke(token, client, fetch)
			.catch((error) =>
				console.error(
					`Revoking a ${source.name} account's token failed`,
					error,
				),
			);
		await linkAccount(source.kind, userId, person);
		return undefined;
	} catch (error) {
		if (!(error instanceof GrantRefused))
			console.error(`Linking a ${source.name} account failed`, error);
		return "failed";
	}
}

/**
 * Links the User to the person a token of their MCP Connection names, when the source's own OAuth client got it: GitHub's MCP Server
 * takes the GitHub App's user token, so connecting it is the proof and nobody authorizes that App twice. Only a token of
 * that client is known to be one `account` can read at the Integration itself, such as Linear's MCP token may not be. True when it linked.
 */
export async function linkByConnection(
	source: WorkSource,
	userId: string,
	{ clientId, accessToken }: { clientId: string; accessToken: string },
	fetch: Fetch = globalThis.fetch,
) {
	const { proof } = source;
	if (proof.mode !== "oauth" || (await oauthClient(source))?.id !== clientId)
		return false;
	await linkAccount(
		source.kind,
		userId,
		await proof.account(accessToken, fetch),
	);
	return true;
}

/**
 * The link that proves whoever opens it, signed in to Orqestra within PENDING_TTL_MS, to be `person`: for the app to send where only
 * they read it. On Orqestra's Connections page, under `orqestraUrl` when given.
 */
export function privateLink(
	source: WorkSource,
	person: { id: string; name: string },
	orqestraUrl?: string,
) {
	const page = `/connections?${new URLSearchParams({
		link: encryptSecret(
			JSON.stringify({
				account: source.kind,
				externalId: person.id,
				name: person.name,
				expiresAt: Date.now() + PENDING_TTL_MS,
			}),
		),
	})}`;
	return orqestraUrl ? new URL(page, orqestraUrl).href : page;
}

/**
 * Sends `person` a private link through `tell`, at most once per PENDING_TTL_MS however many workers are asked, since the one sent last
 * still works: false when one was sent them since. One that `tell` throws on is not counted.
 */
export async function sendPrivateLink(
	source: WorkSource,
	person: { id: string; name: string },
	tell: (link: string) => Promise<void>,
	orqestraUrl?: string,
) {
	const now = new Date();
	const [claimed] = await db
		.insert(linkSent)
		.values({ kind: source.kind, externalId: person.id, sentAt: now })
		.onConflictDoUpdate({
			target: [linkSent.kind, linkSent.externalId],
			set: { sentAt: now },
			setWhere: lt(linkSent.sentAt, new Date(now.getTime() - PENDING_TTL_MS)),
		})
		.returning({ sentAt: linkSent.sentAt });
	if (!claimed) return false;
	try {
		await tell(privateLink(source, person, orqestraUrl));
		return true;
	} catch (error) {
		await db
			.delete(linkSent)
			.where(
				and(
					eq(linkSent.kind, source.kind),
					eq(linkSent.externalId, person.id),
					eq(linkSent.sentAt, now),
				),
			);
		throw error;
	}
}

/** Who a private link proves its opener to be, and in which Integration, without linking them: undefined when it is no live one. */
export function linkedBy(link: string) {
	const sent = unsealed(sentLink, link);
	// sealed with Orqestra's key, so a kind privateLink was given
	return sent && { kind: sent.account as IntegrationKind, name: sent.name };
}

/**
 * Links the User `userId` signed in to the person a private link was sent to, as finishAccount does: the kind it linked, or undefined
 * when it is no link Orqestra sealed in the last PENDING_TTL_MS. Only a User's own request does this, never opening the link: a mail's
 * link scanner opens it first.
 */
export async function finishLink(userId: string, link: string) {
	const sent = unsealed(sentLink, link);
	if (!sent) return undefined;
	const kind = sent.account as IntegrationKind;
	await linkAccount(kind, userId, { id: sent.externalId, name: sent.name });
	return kind;
}

/** The account the User linked, as the Connections page shows it, with the Agent they picked for its work (null: the default); null when none. */
export async function accountOf(source: WorkSource, userId: string) {
	const [row] = await db
		.select({
			name: account.name,
			createdAt: account.createdAt,
			agentId: account.agentId,
		})
		.from(account)
		.where(and(eq(account.kind, source.kind), eq(account.userId, userId)));
	return row ?? null;
}

/**
 * Sets the Agent that opens the Conversations of the work the User hands in through their account, null for the default Agent; the
 * caller checks the User may pick it. `account_missing` when they linked none, `agent_missing` when no such Agent exists.
 */
export async function setAccountAgent(
	source: WorkSource,
	userId: string,
	agentId: string | null,
): Promise<"account_missing" | "agent_missing" | undefined> {
	try {
		const [row] = await db
			.update(account)
			.set({ agentId })
			.where(and(eq(account.kind, source.kind), eq(account.userId, userId)))
			.returning({ userId: account.userId });
		return row ? undefined : "account_missing";
	} catch (error) {
		// Postgres' foreign_key_violation, as drizzle passes it on: the Agent's row is agents' to read
		if ((error as { cause?: { code?: string } }).cause?.code === "23503")
			return "agent_missing";
		throw error;
	}
}

/** Forgets the account the User linked. */
export async function unlinkAccount(source: WorkSource, userId: string) {
	await db
		.delete(account)
		.where(and(eq(account.kind, source.kind), eq(account.userId, userId)));
}

/** The Orqestra User a person of the workspace linked to, by the id the Integration's events name them with. */
export async function accountUser(source: WorkSource, externalId: string) {
	const [row] = await db
		.select({ userId: account.userId })
		.from(account)
		.where(
			and(eq(account.kind, source.kind), eq(account.externalId, externalId)),
		);
	return row?.userId;
}
