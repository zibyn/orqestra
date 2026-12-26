import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import type { AgentDefinition } from "@orqestra/agents";
import type { SessionEvent } from "@orqestra/integrations";
import {
	agentSessionEvent,
	chatEvent,
	fakeChannel,
	fakeLinear,
	fakeWecom,
	messageFrame,
	signed,
} from "@orqestra/integrations/testing";
import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { RunHandle, Snapshots } from "./index.ts";

const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;
const { db } = await import("@orqestra/db");
const {
	agent: agentRow,
	conversation,
	inbox,
	integrationAccount,
	integrationInstallation,
	integrationSession,
	issue: issueTable,
	user,
} = await import("@orqestra/db/schema");
const { encryptSecret } = await import("@orqestra/db/secret");
const { memoryStore } = await import("@orqestra/db/store");
const { finishLink, saveCredentials, webhookEvent } = await import(
	"@orqestra/integrations"
);
const { linear: source } = await import("@orqestra/integrations/linear");
const { wecomSource, sessionEvent: wecomSessionEvent } = await import(
	"@orqestra/integrations/wecom"
);
const { eq, sql } = await import("drizzle-orm");
const {
	createConversations,
	handleSessionEvent,
	reportingToSessions,
	reportSessionFailure,
	SpendingLimitReached,
} = await import("./index.ts");

// Linear Agent Sessions (Integration Sessions) becoming Conversations, against a migrated, throwaway Postgres (TEST_DATABASE_URL, wiped before every
// test) and the real @orqestra/conversations; Linear is a fake behind the injected fetch. No worker runs, so Runs stay queued.

const agent = (id: string): AgentDefinition => ({
	id,
	name: id,
	description: "test Agent",
	instructions: "",
	default: false,
	pickable: true,
	toolPolicy: { builtin: [], mcp: [], skills: [], personal: false },
});
const general = agent("general");
const coder = agent("coder");
const faux = fauxProvider({ provider: "faux", models: [{ id: "faux-1" }] });
let personalMcpDirectoryReads = 0;
/** The real Conversations, Runs able to use the Agents `agents`. */
const conversationsWith = (agents: AgentDefinition[]) =>
	createConversations({
		capabilities: {
			current: async () =>
				({
					agents,
					defaultAgent: general,
					models: faux.models,
					skills: {},
					tools: {},
					mcpServers: {},
					allMcpServers: {},
				}) as unknown as Snapshots,
			skillFiles: async () => [],
			mcpServers: { write: async () => [] as never },
			agents: { forget: async () => {} },
			personalMcpServers: {
				run: async () => {
					personalMcpDirectoryReads++;
					return undefined;
				},
				preview: async () => {
					personalMcpDirectoryReads++;
					return [];
				},
			},
		},
		store: memoryStore().store,
	});
const conversations = conversationsWith([general, coder]);

const secret = "hook-s3cret";
let linear = fakeLinear();
/** Delivers an event as Linear's webhook would, through its signature check. */
async function deliver(
	payload: ReturnType<typeof agentSessionEvent>,
	through = conversations,
) {
	const { body, signature } = signed(payload, secret);
	const event = await webhookEvent(
		source,
		body,
		new Headers({ "linear-signature": signature }),
	);
	if (!event) throw new Error("not an event Orqestra acts on");
	await handleSessionEvent(source, event, through, {
		fetch: linear.fetch,
		orqestraUrl: "https://orqestra.example.com",
	});
}

const conversationsOf = (userId: string) =>
	db.select().from(conversation).where(eq(conversation.userId, userId));
const inputsOf = async (conversationId: string) =>
	(
		await db
			.select({ message: inbox.message, origin: inbox.origin })
			.from(inbox)
			.where(eq(inbox.conversationId, conversationId))
			.orderBy(inbox.id)
	).map((i) => ({
		text: (i.message as { content: string }).content,
		origin: i.origin,
	}));

/** Links an Orqestra User to a Linear user, as their authorizing as themselves does. */
const link = (userId: string, externalId: string) =>
	db
		.insert(integrationAccount)
		.values({ kind: "linear", externalId, userId, name: userId });

describe.skipIf(!url)("Linear Agent Session events", () => {
	const reset = async () => {
		await db.execute(
			sql`truncate workspace, conversation, integration_installation, integration_link_sent, "user" cascade`,
		);
		await db.delete(agentRow).where(eq(agentRow.id, "coder"));
		linear = fakeLinear();
		personalMcpDirectoryReads = 0;
	};
	beforeEach(async () => {
		await reset();
		await db.insert(integrationInstallation).values({
			kind: "linear",
			clientId: "lin-client",
			clientSecret: encryptSecret(linear.clientSecret),
			webhookSecret: encryptSecret(secret),
			tokens: encryptSecret(
				JSON.stringify({
					accessToken: "access-0",
					refreshToken: "refresh-0",
					expiresAt: Date.now() + 3_600_000,
				}),
			),
			workspace: "Acme",
		});
		linear.accessTokens.add("access-0");
		await db.insert(user).values({
			id: "u1",
			name: "Uma",
			email: "Uma@Example.com",
			lastActiveAt: new Date(),
		});
		await link("u1", "lin-user-1");
	});
	afterAll(reset);

	it("opens one Conversation for a session, as the User who linked the creator's Linear account, however often its start is delivered", async () => {
		const created = agentSessionEvent();
		await deliver(created);
		await deliver(created);
		await Promise.all([deliver(created), deliver(created)]);

		const [opened, ...others] = await conversationsOf("u1");
		expect(others).toEqual([]);
		expect(opened).toMatchObject({ agentId: "general", unattended: true });
		expect(
			await db
				.select({
					kind: integrationSession.kind,
					sessionId: integrationSession.sessionId,
					conversationId: integrationSession.conversationId,
				})
				.from(integrationSession)
				.where(eq(integrationSession.conversationId, opened.id)),
		).toEqual([
			{ kind: "linear", sessionId: "session-1", conversationId: opened.id },
		]);
		expect(await inputsOf(opened.id)).toEqual([
			{
				text: "Linear issue ENG-7: Fix the login button\nhttps://linear.app/acme/issue/ENG-7\n\nIt does nothing on Safari.",
				origin: "linear",
			},
		]);
		expect(linear.activities[0]).toEqual({
			agentSessionId: "session-1",
			content: { type: "thought", body: "Working on this in Orqestra." },
		});
		expect(new Set(linear.activities.map((a) => a.content.type))).toEqual(
			new Set(["thought"]),
		);
		// an external event never creates a local Issue
		expect(await db.select().from(issueTable)).toEqual([]);
	});

	it("previews no Personal MCP items and reads no personal directory for an Integration Session, even when the Agent allows Personal Tools", async () => {
		const personalAgent = {
			...general,
			toolPolicy: { ...general.toolPolicy, personal: true },
		};
		const personalConversations = conversationsWith([personalAgent, coder]);
		await deliver(agentSessionEvent(), personalConversations);
		const [opened] = await conversationsOf("u1");
		const preview = await personalConversations.toolPreview("u1", {
			conversationId: opened.id,
		});
		expect(preview).toMatchObject({
			scenario: "integration",
			personal: false,
			personalMcp: [],
		});
		expect(personalMcpDirectoryReads).toBe(0);
	});

	it("opens none when no User linked the creator's Linear account, whatever their email, and asks them to connect it", async () => {
		await deliver(agentSessionEvent({ userId: "lin-stranger" }));

		expect(await db.select().from(conversation)).toEqual([]);
		expect(await db.select().from(integrationSession)).toEqual([]);
		expect(linear.activities).toEqual([
			{
				agentSessionId: "session-1",
				content: {
					type: "elicitation",
					body: "Connect your Linear account to Orqestra first, at https://orqestra.example.com/connections, then reply here.",
				},
			},
		]);
	});

	it("opens it with the Agent its User picked, or the default once theirs is no longer pickable or gone", async () => {
		// the Agent's row, which the account refers to; the snapshot has its definition
		await db.insert(agentRow).values({ id: "coder", definition: coder });
		await db.update(integrationAccount).set({ agentId: "coder" });
		const agentOf = async (sessionId: string) => {
			const [{ conversationId }] = await db
				.select({ conversationId: integrationSession.conversationId })
				.from(integrationSession)
				.where(eq(integrationSession.sessionId, sessionId));
			const [opened] = await db
				.select({ agentId: conversation.agentId })
				.from(conversation)
				.where(eq(conversation.id, conversationId));
			return opened.agentId;
		};
		await deliver(agentSessionEvent());
		expect(await agentOf("session-1")).toBe("coder");

		await deliver(
			agentSessionEvent({ sessionId: "session-2" }),
			conversationsWith([general, { ...coder, pickable: false }]),
		);
		expect(await agentOf("session-2")).toBe("general");

		await db.delete(agentRow).where(eq(agentRow.id, "coder"));
		await deliver(agentSessionEvent({ sessionId: "session-3" }));
		expect(await agentOf("session-3")).toBe("general");
	});

	it("sends a prompt in the session to its Conversation, and only its User's", async () => {
		await deliver(agentSessionEvent());
		await deliver(agentSessionEvent({ prompt: "Also check Firefox." }));
		await db.insert(user).values({
			id: "u2",
			name: "Ugo",
			email: "ugo@example.com",
			lastActiveAt: new Date(),
		});
		await link("u2", "lin-user-2");
		await deliver(
			agentSessionEvent({ prompt: "Delete it all.", userId: "lin-user-2" }),
		);

		const [opened, ...others] = await conversationsOf("u1");
		expect(others).toEqual([]);
		expect((await inputsOf(opened.id)).slice(1)).toEqual([
			{ text: "Also check Firefox.", origin: "linear" },
		]);
		expect(await conversationsOf("u2")).toEqual([]);
		expect(linear.activities.at(-1)?.content).toEqual({
			type: "error",
			body: "Only the person who started this session can direct it.",
		});
	});

	it("opens the Conversation of a session whose start found no User, once its creator has linked their account and replies", async () => {
		await db.delete(integrationAccount);
		await deliver(agentSessionEvent());
		await link("u1", "lin-user-1");
		await deliver(agentSessionEvent({ prompt: "Signed in now." }));

		const [opened] = await conversationsOf("u1");
		expect(
			(await inputsOf(opened.id))[0].text.endsWith(
				"It does nothing on Safari.\n\nSigned in now.",
			),
		).toBe(true);
		expect(linear.activities.map((a) => a.content.type)).toEqual([
			"elicitation",
			"thought",
		]);
	});

	it("stops the session's Conversation on a stop request rather than sending it, and confirms it in the session", async () => {
		await deliver(agentSessionEvent());
		await deliver(agentSessionEvent({ prompt: "Stop", signal: "stop" }));

		const [stopped] = await conversationsOf("u1");
		expect(stopped.status).toBe("idle");
		// the first message, delivered or not, and no other
		const [{ inputs }] = await db
			.execute<{ inputs: number }>(
				sql`select (select count(*) from message where conversation_id = ${stopped.id}) + (select count(*) from inbox where conversation_id = ${stopped.id}) as inputs`,
			)
			.then((r) => r.rows);
		expect(Number(inputs)).toBe(1);
		expect(linear.activities.at(-1)?.content).toEqual({
			type: "response",
			body: "Stopped.",
		});
	});

	it("tells a session no person started that only a person can, opening nothing", async () => {
		await handleSessionEvent(
			source,
			{
				id: "created-session-1",
				sessionId: "session-1",
				action: "created",
				from: null,
				issue: null,
				scope: null,
				shared: true,
				text: null,
				stop: false,
			},
			conversations,
			{ fetch: linear.fetch },
		);
		expect(await db.select().from(conversation)).toEqual([]);
		expect(linear.activities).toEqual([
			{
				agentSessionId: "session-1",
				content: {
					type: "error",
					body: "Only a person can start this: nobody's Orqestra account is linked to it.",
				},
			},
		]);
	});

	it("tells the session why Orqestra refused to open its Conversation, and opens none", async () => {
		// an Agent the User picked that no Run can use
		await db.insert(agentRow).values({ id: "coder", definition: coder });
		await db.update(integrationAccount).set({ agentId: "coder" });
		await deliver(agentSessionEvent(), conversationsWith([general]));

		expect(await db.select().from(conversation)).toEqual([]);
		expect(linear.activities).toEqual([
			{
				agentSessionId: "session-1",
				content: { type: "error", body: "This Agent is offline" },
			},
		]);
	});

	it("confirms a stop for a session with no Conversation", async () => {
		await deliver(agentSessionEvent({ prompt: "Stop", signal: "stop" }));
		expect(await db.select().from(conversation)).toEqual([]);
		expect(linear.activities.map((a) => a.content)).toEqual([
			{ type: "response", body: "Stopped." },
		]);
	});

	it("posts nothing for a prompt it sends to the Conversation, and sends none with no text", async () => {
		await deliver(agentSessionEvent());
		await deliver(agentSessionEvent({ prompt: "Also check Firefox." }));
		await deliver(agentSessionEvent({ prompt: "" }));

		const [opened] = await conversationsOf("u1");
		expect((await inputsOf(opened.id)).map((i) => i.text).slice(1)).toEqual([
			"Also check Firefox.",
		]);
		expect(linear.activities.map((a) => a.content.type)).toEqual(["thought"]);
	});

	describe("closing a turn", () => {
		/** The session's Conversation, opened, and the job its Run was queued as. */
		const opened = async () => {
			await deliver(agentSessionEvent());
			const [conv] = await conversationsOf("u1");
			if (!conv.jobId) throw new Error("no Run queued");
			return { id: conv.id, jobId: conv.jobId };
		};
		const replied = (conversationId: string, jobId: string, text: string) =>
			reportingToSessions(
				async (run) => {
					await run.save(fauxAssistantMessage(text));
					await run.finish();
				},
				{ fetch: linear.fetch },
			)(
				{
					conversationId,
					jobId,
					signal: new AbortController().signal,
					save: async () => {},
					finish: async () => [],
				} as unknown as RunHandle,
				undefined as never,
			);

		it("posts nothing for a stop once the Run's reply closed its turn", async () => {
			const { id, jobId } = await opened();
			await replied(id, jobId, "Done.");
			await deliver(agentSessionEvent({ prompt: "Stop", signal: "stop" }));

			expect(linear.activities.map((a) => a.content)).toEqual([
				{ type: "thought", body: "Working on this in Orqestra." },
				{ type: "response", body: "Done." },
			]);
		});

		it("posts a failure once per Run, saying so when the Spending Limit refused it, and nothing after its reply", async () => {
			const { id, jobId } = await opened();
			await reportSessionFailure(id, new SpendingLimitReached(), jobId, {
				fetch: linear.fetch,
			});
			await reportSessionFailure(id, new Error("again"), jobId, {
				fetch: linear.fetch,
			});
			await replied(id, "job-2", "Done.");
			await reportSessionFailure(id, new Error("late"), "job-2", {
				fetch: linear.fetch,
			});

			expect(linear.activities.map((a) => a.content).slice(1)).toEqual([
				{
					type: "error",
					body: "This month's Spending Limit is used up, so the request was not sent.",
				},
				{ type: "response", body: "Done." },
			]);
		});

		it("posts nothing for a Run of a Conversation of no session", async () => {
			const id = await conversations.send("u1", { text: "Hi" });
			await replied(id, "job-x", "Hello.");
			await reportSessionFailure(id, new Error("down"), "job-y", {
				fetch: linear.fetch,
			});
			expect(linear.activities).toEqual([]);
		});
	});

	it("cuts a reply longer than Linear takes to its 250,000 characters, saying so", async () => {
		await deliver(agentSessionEvent());
		const [opened] = await conversationsOf("u1");
		// the Run's handle as far as the reply uses it
		const run = {
			conversationId: opened.id,
			signal: new AbortController().signal,
			save: async () => {},
			finish: async () => [],
		} as unknown as RunHandle;
		// cut at either parity, so one of them between the halves of a surrogate pair
		for (const long of ["😀".repeat(130_000), `x${"😀".repeat(130_000)}`]) {
			await reportingToSessions(
				async (run) => {
					await run.save(fauxAssistantMessage(long));
					await run.finish();
				},
				{ fetch: linear.fetch },
				// each its own Run, whose turn it closes
			)({ ...run, jobId: `run-${long.length}` }, undefined as never);

			const { type, body = "" } = linear.activities.at(-1)?.content ?? {};
			expect(type).toBe("response");
			expect(body.length).toBeLessThanOrEqual(250_000);
			expect(body.length).toBeGreaterThan(249_000);
			// a lone half of a surrogate pair throws
			expect(() => encodeURIComponent(body)).not.toThrow();
			const [kept, marker] = body.split("\n\n[Cut short");
			expect(long.startsWith(kept)).toBe(true);
			expect(marker).toBe(
				": longer than Linear shows. The whole of it is in the Conversation in Orqestra.]",
			);
		}
	});
});

// A chat's sessions: its app installed by credentials, people proving themselves by a private link, its group chats
// answered wherever a linked User mentions the app. The chat is a fake in memory.
describe.skipIf(!url)("a chat's sessions", () => {
	let chat = fakeChannel();
	const reset = () =>
		db.execute(
			sql`truncate workspace, conversation, integration_installation, integration_link_sent, "user" cascade`,
		);
	beforeEach(async () => {
		await reset();
		chat = fakeChannel();
		await saveCredentials(chat.source, {
			appId: "cli-1",
			appSecret: chat.appSecret,
		});
		await db.insert(user).values({
			id: "u1",
			name: "Uma",
			email: "uma@example.com",
			lastActiveAt: new Date(),
		});
	});
	afterAll(reset);

	const send = (event: Partial<SessionEvent>) =>
		handleSessionEvent(chat.source, chatEvent(event), conversations, {
			orqestraUrl: "https://orqestra.example.com",
		});
	const linkChat = () =>
		db.insert(integrationAccount).values({
			kind: "email",
			externalId: "chat-user-1",
			userId: "u1",
			name: "Uma",
		});
	const posted = () => chat.posted.map((p) => p.activity);
	const group = {
		sessionId: "group-1:chat-user-1",
		scope: "group-1",
		shared: true,
	};

	it("answers a linked User in any group chat they mention the app in, as in a one-to-one chat", async () => {
		await linkChat();
		await send({ ...group, text: "Fix the build" });
		const [opened] = await conversationsOf("u1");
		expect(await inputsOf(opened.id)).toEqual([
			{ text: "Fix the build", origin: "email" },
		]);
		expect(posted()).toEqual([
			{ type: "thought", body: "Working on this in Orqestra." },
		]);
		await send({ text: "Hi" });
		expect(await conversationsOf("u1")).toHaveLength(2);
		expect(await db.select().from(issueTable)).toEqual([]);
	});

	it("records whether the session is shared when it opens its Conversation", async () => {
		await linkChat();
		await send({ ...group, text: "Fix the build" });
		await send({ sessionId: "direct-1", text: "Hi" });

		const rows = await db.select().from(integrationSession);
		expect(
			rows
				.map((row) => ({
					sessionId: row.sessionId,
					shared: (row as { shared?: boolean }).shared,
				}))
				.sort((a, b) => a.sessionId.localeCompare(b.sessionId)),
		).toEqual([
			{ sessionId: "direct-1", shared: false },
			{ sessionId: "group-1:chat-user-1", shared: true },
		]);
	});

	it("keeps the existing session row when its first event is delivered again", async () => {
		const first = await conversations.send("u1", {
			agentId: "general",
			text: "Fix the build",
			session: { kind: "linear", id: "session-1", shared: true },
		});
		await expect(
			conversations.send("u1", {
				agentId: "general",
				text: "Fix the build",
				session: { kind: "linear", id: "session-1", shared: false },
			}),
		).rejects.toMatchObject({ code: "session_open" });

		expect((await conversationsOf("u1")).map((c) => c.id)).toEqual([first]);
		expect(
			(
				await db
					.select({
						kind: integrationSession.kind,
						sessionId: integrationSession.sessionId,
						shared: integrationSession.shared,
					})
					.from(integrationSession)
			).map((row) => ({ ...row })),
		).toEqual([{ kind: "linear", sessionId: "session-1", shared: true }]);
	});

	it("sends a sender who linked no account a link only they read, which links them for their next message", async () => {
		await send({ text: "Fix the build" });
		expect(await db.select().from(conversation)).toEqual([]);
		// in a one-to-one chat the link is the answer
		expect(posted()).toEqual([]);
		const [{ person, body }] = chat.told;
		expect(person).toEqual({ id: "chat-user-1", name: "Uma" });
		const link = body.match(
			/https:\/\/orqestra\.example\.com\/connections\?link=\S+/,
		)?.[0];
		expect(link).toBeDefined();
		expect(
			await finishLink(
				"u1",
				new URL(link ?? "").searchParams.get("link") ?? "",
			),
		).toBe("email");

		await send({ text: "Fix the build" });
		expect(await conversationsOf("u1")).toHaveLength(1);
	});

	it("says in a group chat that it sent the link, without it, sends no other for ten minutes, and asks to be messaged first when it cannot send one", async () => {
		await send({ ...group, text: "Fix the build" });
		expect(chat.told).toHaveLength(1);
		expect(posted()).toEqual([
			{
				type: "elicitation",
				body: "I sent you a link where only you can read it: open it while signed in to Orqestra to connect your Fake Chat account, then write here again.",
				gate: "account",
			},
		]);
		await send({ text: "Did you?" });
		expect(chat.told).toHaveLength(1);
		expect(posted().at(-1)).toEqual({
			type: "elicitation",
			body: "I sent you a link a few minutes ago where only you can read it: open it while signed in to Orqestra to connect your Fake Chat account, then write here again.",
			gate: "account",
		});

		const reachable = chat.source;
		chat.source = {
			...chat.source,
			proof: {
				mode: "private-link",
				tell: async () => {
					throw new Error("never wrote to the app alone");
				},
			},
		};
		const ugo = {
			sessionId: "group-1:chat-user-2",
			from: { id: "chat-user-2", name: "Ugo" },
		};
		await send({ ...group, ...ugo, text: "Fix the build" });
		expect(posted().at(-1)).toEqual({
			type: "elicitation",
			body: "Message me directly first, so I can send you a link to connect your Fake Chat account to Orqestra, then write here again.",
			gate: "account",
		});
		expect(JSON.stringify(chat.posted)).not.toContain("link=");
		// not counted as sent: once Ugo can be reached, he is sent one
		chat.source = reachable;
		await send({ ...ugo, sessionId: "chat-2", text: "Hi" });
		expect(chat.told.at(-1)?.person).toEqual(ugo.from);
	});

	it("posts the reason a source refuses an event from its sender, as the app, opening nothing, and retries what it could not check", async () => {
		await linkChat();
		const checked: { token: string; text: string | null }[] = [];
		chat.source = {
			...chat.source,
			accept: async ({ token }, event) => {
				checked.push({ token, text: event.text });
				if (event.text === "down") throw new Error("permission check failed");
				return event.text === "Deploy"
					? "You cannot write to this repository."
					: undefined;
			},
		};
		await send({ text: "Deploy" });
		expect(posted()).toEqual([
			{ type: "error", body: "You cannot write to this repository." },
		]);
		expect(await db.select().from(conversation)).toEqual([]);
		await expect(send({ text: "down" })).rejects.toThrow(
			"permission check failed",
		);
		expect(posted()).toHaveLength(1);

		await send({ text: "Fix the build" });
		expect(await conversationsOf("u1")).toHaveLength(1);
		expect(checked).toEqual([
			{ token: "tenant-1", text: "Deploy" },
			{ token: "tenant-1", text: "down" },
			{ token: "tenant-1", text: "Fix the build" },
		]);
		// a stop is never refused
		await send({ stop: true, text: "Stop" });
		expect(checked).toHaveLength(3);
	});

	it("lets nobody but its User stop a session or start it afresh", async () => {
		await linkChat();
		await db.insert(user).values({
			id: "u2",
			name: "Vic",
			email: "vic@example.com",
			lastActiveAt: new Date(),
		});
		await db.insert(integrationAccount).values({
			kind: "email",
			externalId: "chat-user-2",
			userId: "u2",
			name: "Vic",
		});
		await send({ text: "Fix the build" });
		const vic = { id: "chat-user-2", name: "Vic" };
		await send({ action: "reset", text: "/new", from: vic });
		await send({ stop: true, text: "/stop", from: vic });

		expect(posted().slice(-2)).toEqual([
			{
				type: "error",
				body: "Only the person who started this session can direct it.",
				gate: "owner",
			},
			{
				type: "error",
				body: "Only the person who started this session can direct it.",
				gate: "owner",
			},
		]);
		expect(await db.select().from(integrationSession)).toHaveLength(1);
		expect((await conversationsOf("u1"))[0].status).not.toBe("idle");
	});

	it("starts afresh on a reset: stops the Conversation, keeps it, and opens another with the next message", async () => {
		await linkChat();
		await send({ text: "Fix the build" });
		const [first] = await conversationsOf("u1");
		await send({ action: "reset", text: "/new" });

		expect((await conversationsOf("u1"))[0].status).toBe("idle");
		expect(await db.select().from(integrationSession)).toEqual([]);
		expect(posted().at(-1)).toEqual({
			type: "response",
			body: "Starting afresh: your next message here opens a new Conversation.",
		});

		await send({ text: "Now the tests" });
		const all = await conversationsOf("u1");
		expect(all).toHaveLength(2);
		const second = all.find((c) => c.id !== first.id);
		expect(await inputsOf(second?.id ?? "")).toEqual([
			{ text: "Now the tests", origin: "email" },
		]);
	});
});

// WeCom group messages through the real adapter: each sender owns their own session in the group, another
// member can neither stop nor direct it, answers return only to the group chat, and no local Issue is created.
describe.skipIf(!url)("WeCom group sessions through the adapter", () => {
	let wecom = fakeWecom();
	let controller: AbortController | undefined;
	let done: Promise<void> | undefined;
	const reset = async () => {
		controller?.abort();
		await done?.catch(() => {});
		controller = undefined;
		done = undefined;
		wecom = fakeWecom();
		await db.execute(
			sql`truncate workspace, conversation, integration_installation, integration_link_sent, "user" cascade`,
		);
	};
	beforeEach(async () => {
		await reset();
		await db.insert(user).values([
			{
				id: "u1",
				name: "Uma",
				email: "uma@example.com",
				lastActiveAt: new Date(),
			},
			{
				id: "u2",
				name: "Vic",
				email: "vic@example.com",
				lastActiveAt: new Date(),
			},
		]);
		await db.insert(integrationAccount).values([
			{ kind: "wecom", externalId: "zhangsan", userId: "u1", name: "Uma" },
			{ kind: "wecom", externalId: "lisi", userId: "u2", name: "Vic" },
		]);
	});
	afterAll(reset);

	const connected = async () => {
		const source = wecomSource(wecom.create);
		const seen: SessionEvent[] = [];
		controller = new AbortController();
		done = (
			source.ingress as import("@orqestra/integrations").StreamIngress
		).connect(
			async () => ({
				token: "",
				credentials: { botId: "bot-1", secret: "bot-s3cret" },
			}),
			async (event) => {
				seen.push(event);
				await handleSessionEvent(source, event, conversations);
			},
			controller.signal,
			{ load: async () => null, save: async () => {} },
		);
		for (let i = 0; i < 100 && !wecom.holder(); i++)
			await new Promise((r) => setTimeout(r, 10));
		if (!wecom.holder()) throw new Error("fake WeCom did not connect");
		return { source, seen };
	};

	it("keeps each group sender's session, ownership and return scope without creating Issues", async () => {
		const { source } = await connected();
		wecom.deliver(
			messageFrame({
				msgid: "m-uma",
				chatid: "chat-1",
				userid: "zhangsan",
				text: "@RobotA Fix it",
			}),
		);
		await new Promise((r) => setTimeout(r, 100));
		wecom.deliver(
			messageFrame({
				msgid: "m-vic",
				chatid: "chat-1",
				userid: "lisi",
				text: "@RobotA Also fix tests",
			}),
		);
		await new Promise((r) => setTimeout(r, 100));

		const uma = await conversationsOf("u1");
		const vic = await conversationsOf("u2");
		expect(uma).toHaveLength(1);
		expect(vic).toHaveLength(1);
		expect(uma[0].id).not.toBe(vic[0].id);
		expect(await inputsOf(uma[0].id)).toEqual([
			{
				text: "WeCom message from zhangsan in group chat chat-1\n\nFix it",
				origin: "wecom",
			},
		]);
		expect(await inputsOf(vic[0].id)).toEqual([
			{
				text: "WeCom message from lisi in group chat chat-1\n\nAlso fix tests",
				origin: "wecom",
			},
		]);
		const sessions = await db.select().from(integrationSession);
		expect(
			sessions
				.map((row) => ({
					kind: row.kind,
					sessionId: row.sessionId,
					shared: row.shared,
				}))
				.sort((a, b) => a.sessionId.localeCompare(b.sessionId)),
		).toEqual([
			{ kind: "wecom", sessionId: "group:chat-1:lisi", shared: true },
			{ kind: "wecom", sessionId: "group:chat-1:zhangsan", shared: true },
		]);

		// another linked member cannot stop the sender's session; the error goes back to the group chat
		const umaEvent = wecomSessionEvent(
			messageFrame({
				msgid: "m-other-stop",
				chatid: "chat-1",
				userid: "zhangsan",
				text: "/stop @RobotA",
			}),
		);
		if (!umaEvent) throw new Error("no stop event");
		await handleSessionEvent(
			source,
			{
				...umaEvent,
				from: { id: "lisi", name: "lisi" },
				stop: true,
			},
			conversations,
		);
		expect((await conversationsOf("u1"))[0].status).not.toBe("idle");
		expect((await conversationsOf("u2"))[0].status).not.toBe("idle");

		// the owner's stop stops only their Conversation
		wecom.deliver(
			messageFrame({
				msgid: "m-uma-stop",
				chatid: "chat-1",
				userid: "zhangsan",
				text: "/stop @RobotA",
			}),
		);
		for (let i = 0; i < 100; i++) {
			if ((await conversationsOf("u1"))[0].status === "idle") break;
			await new Promise((r) => setTimeout(r, 20));
		}
		expect((await conversationsOf("u1"))[0].status).toBe("idle");
		expect((await conversationsOf("u2"))[0].status).not.toBe("idle");

		// answers for the group session go back only into that group chat, as a shared markdown message
		await source.post(
			{
				token: "",
				credentials: { botId: "bot-1", secret: "bot-s3cret" },
			},
			"group:chat-1:zhangsan",
			{ type: "response", body: "Done from Uma." },
			fetch,
		);
		expect(wecom.pushed.at(-1)).toEqual({
			chatid: "chat-1",
			body: {
				chat_type: 2,
				msgtype: "markdown",
				markdown: { content: "Done from Uma." },
			},
		});
		expect(await db.select().from(issueTable)).toEqual([]);
	});
});

// The migration adding `integration_session.shared` backfills existing sessions from their kind and session id shape.
describe.skipIf(!url)(
	"integration session shared backfill (0069 to 0070)",
	() => {
		const drizzleDir = join(import.meta.dirname, "..", "..", "db", "drizzle");
		const migrationFiles = () =>
			readdirSync(drizzleDir)
				.filter((name) => /^\d{4}_.+\.sql$/.test(name))
				.sort();
		const apply = async (client: Client, file: string) => {
			const sql = readFileSync(join(drizzleDir, file), "utf8");
			for (const statement of sql.split("--> statement-breakpoint"))
				if (statement.trim()) await client.query(statement);
		};
		const adminUrl = new URL(url as string);
		adminUrl.pathname = "/postgres";
		const database = `orqestra_integration_shared_${process.pid}_${Date.now()}`;
		const sessions = [
			{ kind: "email", sessionId: "mail-thread-1", shared: false },
			{ kind: "wecom", sessionId: "single:zhangsan", shared: false },
			{ kind: "wecom", sessionId: "group:chat-1:zhangsan", shared: true },
			{ kind: "feishu", sessionId: "chat:oc_chat", shared: false },
			{ kind: "feishu", sessionId: "thread:om_root", shared: true },
			{
				kind: "feishu",
				sessionId: 'comment:["cli_app","tenant-1","doc-test","root-1","local"]',
				shared: true,
			},
			{ kind: "github", sessionId: "acme/repo#1", shared: true },
			{ kind: "linear", sessionId: "session-1", shared: true },
		];
		let client: Client;

		beforeAll(async () => {
			const admin = new Client({ connectionString: adminUrl.toString() });
			await admin.connect();
			await admin.query(`create database "${database}"`);
			await admin.end();
			const target = new URL(url as string);
			target.pathname = `/${database}`;
			client = new Client({ connectionString: target.toString() });
			await client.connect();

			const files = migrationFiles();
			const index = files.findIndex((name) => name.startsWith("0070_"));
			if (index < 0)
				throw new Error("0070 integration session shared migration is missing");
			for (const file of files.slice(0, index)) await apply(client, file);

			for (const { kind, sessionId } of sessions) {
				const { rows } = await client.query<{ id: string }>(
					`insert into conversation (user_id) values ('u1') returning id`,
				);
				await client.query(
					`insert into integration_session (kind, session_id, conversation_id) values ($1, $2, $3)`,
					[kind, sessionId, rows[0].id],
				);
			}
			for (const file of files.slice(index)) await apply(client, file);
		}, 60_000);

		afterAll(async () => {
			await client?.end();
			const admin = new Client({ connectionString: adminUrl.toString() });
			await admin.connect();
			await admin.query(`drop database if exists "${database}" with (force)`);
			await admin.end();
		});

		it("backfills shared from each Integration's session id shape", async () => {
			const { rows } = await client.query<{
				kind: string;
				session_id: string;
				shared: boolean;
			}>(`select kind, session_id, shared from integration_session`);
			expect(
				rows
					.map((row) => ({
						kind: row.kind,
						sessionId: row.session_id,
						shared: row.shared,
					}))
					.sort((a, b) =>
						`${a.kind}:${a.sessionId}`.localeCompare(
							`${b.kind}:${b.sessionId}`,
						),
					),
			).toEqual(
				sessions
					.map((s) => ({ ...s }))
					.sort((a, b) =>
						`${a.kind}:${a.sessionId}`.localeCompare(
							`${b.kind}:${b.sessionId}`,
						),
					),
			);
		});

		it("keeps shared non-null", async () => {
			const { rows } = await client.query<{ is_nullable: string }>(
				`select is_nullable from information_schema.columns
				 where table_schema = 'public' and table_name = 'integration_session' and column_name = 'shared'`,
			);
			expect(rows).toEqual([{ is_nullable: "NO" }]);
		});
	},
);
