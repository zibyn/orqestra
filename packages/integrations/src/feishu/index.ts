// Feishu as an Integration: a self-built app's bot, installed by its app id and secret, which people write to one-to-one or @-mention
// in a group; events come down Feishu's long connection, so Orqestra needs no public address. https://open.feishu.cn/document/
// What an Admin does at open.feishu.cn/app is its `setup`; the event subscription through the long connection saves only while
// Orqestra holds one (AstrBot's lark.md), so its step comes after the credentials are saved.
// shortcut: open.feishu.cn only; Lark (open.larksuite.com) is the same API on another host, make the host a field if one asks for it.

import { setTimeout as sleep } from "node:timers/promises";
import {
	EventDispatcher,
	LoggerLevel,
	WSClient,
} from "@larksuiteoapi/node-sdk";
import { z } from "zod";
import type {
	Activity,
	Auth,
	Fetch,
	SessionEvent,
	WorkSource,
} from "../ports.ts";

const API = "https://open.feishu.cn/open-apis";

/**
 * The most a post message's request body may be: Feishu takes 30 KB for a post or card, its own fields (receive id, msg_type) a
 * hundred bytes or so of it.
 */
const MAX_BYTES = 29_000;
const TRUNCATED =
	"\n\n[Cut short: longer than Feishu shows. The whole of it is in the Conversation in Orqestra.]";

/** What a person sends the bot in a one-to-one chat to leave its session and start another. */
const RESET = "/new";

/**
 * The Tools of Feishu's MCP Server, docs and people, which it exposes only once named in X-Lark-MCP-Allowed-Tools, and the user scopes
 * they need: https://open.feishu.cn/document/mcp_open_tools/developers-call-remote-mcp-server
 */
const DOC_TOOLS = [
	"search-user",
	"get-user",
	"fetch-file",
	"search-doc",
	"create-doc",
	"fetch-doc",
	"update-doc",
	"list-docs",
	"get-comments",
	"add-comments",
];
/**
 * The scopes the bot acts with: to hear it written to one-to-one and @-mentioned in a group, to answer, to react with OnIt on receipt
 * (im:message also grants it), and to name who writes, else they go by their open_id (only people within the app's contacts range).
 */
const BOT_SCOPES = [
	"im:message.p2p_msg:readonly",
	"im:message.group_at_msg:readonly",
	"im:message:send_as_bot",
	"im:message.reactions:write_only",
	"contact:user.base:readonly",
	"docs:document.comment:read",
	"docs:document.comment:create",
];
const DOC_SCOPES = [
	"contact:user:search",
	"contact:contact.base:readonly",
	"contact:user.base:readonly",
	"docs:document.media:download",
	"board:whiteboard:node:read",
	"search:docs:read",
	"wiki:wiki:readonly",
	"docx:document:create",
	"wiki:node:read",
	"wiki:node:create",
	"docs:document.media:upload",
	"board:whiteboard:node:create",
	"docx:document:write_only",
	"docx:document:readonly",
	"task:task:read",
	"im:chat:read",
	"docs:document.comment:read",
	"docs:document.comment:create",
];

const ids = z.object({ open_id: z.string() });
// only the fields Orqestra reads; the WSClient hands a handler the event's header and body merged into one object
const messageEvent = z.object({
	sender: z.object({ sender_id: ids.nullish(), sender_type: z.string() }),
	message: z.object({
		message_id: z.string(),
		root_id: z.string().nullish(),
		chat_id: z.string(),
		chat_type: z.string(),
		message_type: z.string(),
		content: z.string(),
		mentions: z
			.array(z.object({ key: z.string(), id: ids.partial(), name: z.string() }))
			.nullish(),
	}),
});

const postElement = z.object({
	tag: z.string(),
	text: z.string().optional(),
	user_id: z.string().optional(),
	language: z.string().optional(),
});
const messageContent = z.object({
	text: z.string().optional(),
	// a post's: rows of elements
	title: z.string().optional(),
	content: z.array(z.array(postElement)).optional(),
});

class FeishuError extends Error {
	constructor(
		message: string,
		readonly status: number,
		readonly code?: number,
	) {
		super(message);
	}
}

/** One request to Feishu's open API, with the tenant token when given: the answer's body; throws unless it answered code 0. */
async function feishuApi(
	path: string,
	{
		token,
		method = "POST",
		body,
		fetch = globalThis.fetch,
		signal,
	}: {
		token?: string;
		method?: string;
		body?: unknown;
		fetch?: Fetch;
		/** Ends the request early, such as when an event's acknowledgement deadline passes. */
		signal?: AbortSignal;
	},
): Promise<Record<string, unknown>> {
	const timeout = AbortSignal.timeout(30_000);
	const response = await fetch(`${API}${path}`, {
		method,
		headers: {
			...(token && { authorization: `Bearer ${token}` }),
			"content-type": "application/json; charset=utf-8",
		},
		body: body === undefined ? undefined : JSON.stringify(body),
		signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
	});
	const answer = (await response.json().catch(() => ({}))) as {
		code?: number;
		msg?: string;
	};
	if (!response.ok || answer.code !== 0)
		throw new FeishuError(
			`Feishu's ${path.split("?")[0]} answered ${response.status}: ${answer.code ?? ""} ${answer.msg ?? ""}`,
			response.status,
			answer.code,
		);
	return answer;
}

/** The app's bot: its name and its open_id, which a group message names it by when it is @-mentioned. */
async function botInfo(token: string, fetch?: Fetch) {
	return z
		.object({ bot: z.object({ app_name: z.string(), open_id: z.string() }) })
		.parse(await feishuApi("/bot/v3/info", { token, method: "GET", fetch }))
		.bot;
}

/** A message's text with its mentions written out, the bot's own removed; a post's rows as lines, its code blocks fenced. */
function messageText(
	type: string,
	raw: string,
	mentions: z.infer<typeof messageEvent>["message"]["mentions"],
	botOpenId: string,
): string | undefined {
	let content: z.infer<typeof messageContent>;
	try {
		content = messageContent.parse(JSON.parse(raw));
	} catch {
		return undefined;
	}
	const text =
		type === "text"
			? content.text
			: type === "post"
				? [
						content.title,
						...(content.content ?? []).map((row) =>
							row
								.map((e) =>
									e.tag === "at"
										? (e.user_id ?? "")
										: e.tag === "code_block"
											? `\n\`\`\`${e.language?.toLowerCase() ?? ""}\n${e.text ?? ""}\n\`\`\`\n`
											: (e.text ?? ""),
								)
								.join(""),
						),
					]
						.filter(Boolean)
						.join("\n")
				: undefined;
	if (text === undefined) return undefined;
	// a mention is a placeholder such as `@_user_1`, named by the message's `mentions`; the longest first, so `@_user_1` is not
	// replaced inside `@_user_10`
	return [...(mentions ?? [])]
		.sort((a, b) => b.key.length - a.key.length)
		.reduce(
			(t, m) =>
				m.id.open_id === botOpenId
					? t.replaceAll(`${m.key} `, "").replaceAll(m.key, "")
					: t.replaceAll(m.key, `@${m.name}`),
			text,
		)
		.trim();
}

/**
 * An `im.message.receive_v1` event as a session's event, `botOpenId` the app's bot: null for one Orqestra does not act on (a bot's,
 * a group message not @-mentioning the bot, an image). A one-to-one chat is one rolling session, `/new` resetting it; a group's
 * session is a thread, under the message that started it. `from.name` is the sender's open_id: the event does not name them.
 */
export function messageSessionEvent(
	payload: unknown,
	botOpenId: string,
): SessionEvent | null {
	const parsed = messageEvent.safeParse(payload);
	if (!parsed.success) return null;
	const { sender, message } = parsed.data;
	// only a person's message starts a session: Feishu's receive doc names a sender "user" or "bot", Qwen Code's and cc-connect's
	// adapters see "app" for an app's, the app's own included
	if (sender.sender_type !== "user" || !sender.sender_id) return null;
	const group = message.chat_type === "group";
	// the scopes above push only messages @-mentioning the bot, but an app also granted every group message gets the rest
	if (group && !message.mentions?.some((m) => m.id.open_id === botOpenId))
		return null;
	const text = messageText(
		message.message_type,
		message.content,
		message.mentions,
		botOpenId,
	);
	if (text === undefined) return null;
	const from = {
		id: sender.sender_id.open_id,
		name: sender.sender_id.open_id,
	};
	const event = {
		id: message.message_id,
		from,
		issue: null,
		scope: message.chat_id,
		shared: group,
		stop: false,
	};
	if (group)
		return {
			...event,
			sessionId: `thread:${message.root_id || message.message_id}`,
			action: message.root_id ? "prompted" : "created",
			text,
		};
	// a one-to-one chat has no start: its first message opens the session, every one after goes on with it
	return text === RESET
		? {
				...event,
				sessionId: `chat:${message.chat_id}`,
				action: "reset",
				text: null,
			}
		: {
				...event,
				sessionId: `chat:${message.chat_id}`,
				action: "prompted",
				text,
			};
}

// The SDK flattens the event header and body, just as for IM. Notifications contain no comment text.
const commentNotice = z.object({
	event_id: z.string().min(1),
	event_type: z.literal("drive.notice.comment_add_v1"),
	app_id: z.string().min(1),
	tenant_key: z.string().min(1),
	notice_meta: z.object({
		file_type: z.literal("docx"),
		file_token: z.string().min(1),
		from_user_id: ids,
		notice_type: z.enum(["add_comment", "add_reply"]),
	}),
	comment_id: z.string().min(1),
	reply_id: z.string().min(1),
	is_mentioned: z.boolean(),
});
const commentReply = z.object({
	reply_id: z.string(),
	user_id: z.string(),
	content: z.object({
		elements: z.array(
			z.object({
				type: z.string(),
				text_run: z.object({ text: z.string() }).optional(),
				person: z.object({ user_id: z.string() }).optional(),
				docs_link: z.object({ url: z.string() }).optional(),
			}),
		),
	}),
});
const commentRoot = z.object({
	comment_id: z.string(),
	user_id: z.string(),
	is_whole: z.boolean(),
	reply_list: z.object({ replies: z.array(commentReply) }).optional(),
});
const commentPath = (file: string) =>
	`/drive/v1/files/${encodeURIComponent(file)}/comments`;
const commentQuery = "file_type=docx&user_id_type=open_id";

/** A Drive comment notification, resolved against the comment API before it can hand work in. */
export async function commentSessionEvent(
	payload: unknown,
	auth: Auth,
	botOpenId: string,
	fetch: Fetch = globalThis.fetch,
	signal?: AbortSignal,
): Promise<SessionEvent | null> {
	const parsed = commentNotice.safeParse(payload);
	if (!parsed.success) return null;
	const notice = parsed.data;
	const meta = notice.notice_meta;
	if (
		notice.app_id !== auth.credentials.appId ||
		!notice.is_mentioned ||
		meta.from_user_id.open_id === botOpenId
	)
		return null;
	try {
		const answer = z
			.object({ data: z.object({ items: z.array(commentRoot) }) })
			.parse(
				await feishuApi(
					`${commentPath(meta.file_token)}/batch_query?${commentQuery}`,
					{
						token: auth.token,
						body: { comment_ids: [notice.comment_id] },
						fetch,
						signal,
					},
				),
			);
		const root = answer.data.items.find(
			(item) => item.comment_id === notice.comment_id,
		);
		if (!root || (root.is_whole && meta.notice_type !== "add_comment"))
			return null;
		let reply = root.reply_list?.replies.find(
			(item) => item.reply_id === notice.reply_id,
		);
		let pageToken: string | undefined;
		const seen = new Set<string>();
		let pages = 0;
		while (!reply) {
			if (pages++ === 10)
				throw new Error("Feishu comment reply pagination limit reached");
			const query = new URLSearchParams(commentQuery);
			query.set("page_size", "100");
			if (pageToken) query.set("page_token", pageToken);
			const page = z
				.object({
					data: z.object({
						items: z.array(commentReply).optional(),
						has_more: z.boolean(),
						page_token: z.string().optional(),
					}),
				})
				.parse(
					await feishuApi(
						`${commentPath(meta.file_token)}/${encodeURIComponent(root.comment_id)}/replies?${query}`,
						{
							token: auth.token,
							method: "GET",
							fetch,
							signal,
						},
					),
				).data;
			reply = page.items?.find((item) => item.reply_id === notice.reply_id);
			if (!page.has_more) break;
			if (!page.page_token || seen.has(page.page_token))
				throw new Error("Feishu comment pagination did not advance");
			pageToken = page.page_token;
			seen.add(pageToken);
		}
		if (
			!reply ||
			reply.user_id !== meta.from_user_id.open_id ||
			root.user_id !== reply.user_id ||
			!reply.content.elements.some(
				(element) =>
					element.type === "person" && element.person?.user_id === botOpenId,
			)
		)
			return null;
		const sessionId = `comment:${JSON.stringify([notice.app_id, notice.tenant_key, meta.file_token, root.comment_id, root.is_whole ? "whole" : "local"])}`;
		const text = reply.content.elements
			.map((element) =>
				element.type === "text_run"
					? (element.text_run?.text ?? "")
					: // the bot's own mention is the app being addressed; anyone else's is a task object, kept as the person's id
						element.type === "person"
						? element.person?.user_id === botOpenId
							? ""
							: `@${element.person?.user_id ?? ""}`
						: element.type === "docs_link"
							? (element.docs_link?.url ?? "")
							: "",
			)
			.join("")
			.trim();
		if (!text) return null;
		return {
			id: `${sessionId}:${reply.reply_id}`,
			sessionId,
			action: root.is_whole ? "created" : "prompted",
			from: { id: reply.user_id, name: reply.user_id },
			issue: null,
			scope: meta.file_token,
			context: {
				kind: "doc-comment",
				docToken: meta.file_token,
				commentId: root.comment_id,
				whole: root.is_whole,
			},
			shared: true,
			text,
			stop: false,
		};
	} catch (error) {
		// Permission loss and deleted/unreachable resources are final; throttling, migration locks and internal errors retry upstream.
		if (
			error instanceof FeishuError &&
			([401, 403, 404].includes(error.status) ||
				[1069303, 1069304, 1069305, 1069307].includes(error.code ?? 0))
		)
			return null;
		throw error;
	}
}

/**
 * How long an event waits for its sender's name: Feishu pushes an event again unless it is answered within 3 s, and the WSClient
 * answers only once the handler resolves (larksuite node-sdk's ws-client/index.ts).
 */
const NAME_WAIT_MS = 500;

/**
 * How long a Drive notification may take before it is failed instead: Feishu answers within 3 s, and a notification it did not get an
 * answer to is sent again, which the event id makes idempotent. Failing it is better than a late acknowledgement, which loses it.
 */
const COMMENT_ACK_MS = 2_500;

/**
 * Names an event's sender, when the app may read them (contact:user.base:readonly): each person's name is read once and kept, and
 * an event waits at most NAME_WAIT_MS for it, going by the open_id otherwise; a read still going on names their next message.
 * shortcut: a name is kept for the connection's life, so a rename shows once it reconnects; expire it (AstrBot keeps one 30 minutes)
 * should that be seen.
 */
export function namer(auth: () => Promise<Auth>, fetch?: Fetch) {
	const names = new Map<string, Promise<string>>();
	const read = (openId: string) => {
		let name = names.get(openId);
		if (!name) {
			name = auth().then(
				async ({ token }) =>
					z
						.object({
							data: z.object({ user: z.object({ name: z.string() }) }),
						})
						.parse(
							await feishuApi(
								`/contact/v3/users/${encodeURIComponent(openId)}?user_id_type=open_id`,
								{ token, method: "GET", fetch },
							),
						).data.user.name,
			);
			names.set(openId, name);
			// a read that failed is tried again with their next message
			name.catch(() => names.delete(openId));
		}
		return name;
	};
	return async (event: SessionEvent): Promise<SessionEvent> => {
		if (!event.from) return event;
		const { id } = event.from;
		const name = await Promise.race([
			read(id).catch(() => id),
			sleep(NAME_WAIT_MS, id, { ref: false }),
		]);
		return { ...event, from: { ...event.from, name } };
	};
}

/** A post message's content showing `body` as Markdown, cut so the request carrying it stays within what Feishu takes. */
function postContent(body: string): string {
	let text = body;
	for (;;) {
		const content = JSON.stringify({
			zh_cn: { content: [[{ tag: "md", text }]] },
		});
		// the request's body holds the content as a JSON string again, so escapes count twice
		const size = Buffer.byteLength(JSON.stringify(content));
		if (size <= MAX_BYTES) return content;
		const keep = Math.floor((text.length * MAX_BYTES) / size);
		// leaving no half of a surrogate pair at the cut
		text =
			body
				.slice(0, Math.max(0, keep - TRUNCATED.length))
				.replace(/[\uD800-\uDBFF]$/, "") + TRUNCATED;
	}
}

/**
 * A post message's request fields showing `body`.
 * shortcut: no `uuid`, so a post retried after a lost answer shows twice; one derived from the body would hide a second identical
 * reply instead. Send Feishu a uuid from an Activity id, should the port give one.
 */
const postMessage = (body: string) => ({
	msg_type: "post",
	content: postContent(body),
});

/** Sends `body` as the bot to a chat. */
function send({ token }: Auth, chatId: string, body: string, fetch: Fetch) {
	return feishuApi("/im/v1/messages?receive_id_type=chat_id", {
		token,
		body: { receive_id: chatId, ...postMessage(body) },
		fetch,
	});
}

const commentAddress = z.tuple([
	z.string().min(1),
	z.string().min(1),
	z.string().min(1),
	z.string().min(1),
	z.enum(["local", "whole"]),
]);
function readCommentAddress(sessionId: string) {
	return commentAddress.parse(JSON.parse(sessionId.slice("comment:".length)));
}

export const feishu: WorkSource = {
	kind: "feishu",
	name: "Feishu",
	setup: [
		{
			text: "At Feishu's developer console, create a self-built app (企业自建应用) and add the bot capability (机器人).",
			url: "https://open.feishu.cn/app",
		},
		{
			text: "Under permissions (权限管理), import these through 批量导入/导出权限: application identity (应用身份) scopes include reading and creating doc comments; user scopes (用户身份权限) include offline_access and Feishu's doc Tools, granted when a User connects. Grant the app comment access only to the target docx documents.",
			copy: [
				JSON.stringify({
					scopes: {
						tenant: BOT_SCOPES,
						user: ["offline_access", ...DOC_SCOPES],
					},
				}),
			],
		},
		{
			text: "Under security settings (安全设置), add this as a redirect URL (重定向 URL): each User connects their Feishu account through it.",
			copy: ["/api/connections/callback"],
		},
		{
			text: "Create a version and publish it (创建版本, 发布), then enter the app's App ID and App Secret below and save, so Orqestra connects.",
		},
		{
			text: "Under events and callbacks (事件与回调), choose to receive events through the long connection (使用长连接接收事件), which saves only while Orqestra is connected, and add im.message.receive_v1 and drive.notice.comment_add_v1. Docx comments must explicitly mention the app: local comments continue in their thread; each whole-document comment starts separately and gets a new status comment.",
		},
		{ text: "Publish a new version, so the event takes effect." },
	],
	install: {
		mode: "credentials",
		fields: [
			{
				name: "appId",
				label: "App ID",
				hint: "Under credentials and basic info (凭证与基础信息).",
				secret: false,
			},
			{ name: "appSecret", label: "App Secret", secret: true },
		],
		// a self-built app's id and secret are also its OAuth client
		oauthClient: { id: "appId", secret: "appSecret" },

		// Feishu answers the token it issued while over 30 minutes of it remain, a new one after
		async token(credentials, fetch) {
			const { tenant_access_token, expire } = z
				.object({ tenant_access_token: z.string(), expire: z.number() })
				.parse(
					await feishuApi("/auth/v3/tenant_access_token/internal", {
						body: {
							app_id: credentials.appId,
							app_secret: credentials.appSecret,
						},
						fetch,
					}),
				);
			// a minute short, so no request starts with a token about to lapse
			return {
				accessToken: tenant_access_token,
				expiresAt: Date.now() + (expire - 60) * 1000,
			};
		},

		// the bot's name: answered only for a token the app's credentials got, with its bot enabled
		async workspace({ token }, fetch) {
			return (await botInfo(token, fetch)).app_name;
		},
	},

	ingress: {
		mode: "stream",
		// Feishu hands each event to one of up to 50 connections of an app, so every worker may hold one
		exclusive: false,
		async connect(auth, onEvent, signal) {
			if (signal.aborted) return;
			// refused credentials throw here: the WSClient retries an unknown app's as if Feishu were busy, and only logs a malformed id
			const { token, credentials } = await auth();
			const bot = await botInfo(token);
			const name = namer(auth);
			// the WSClient runs handlers as frames arrive; the port takes one event at a time
			let last = Promise.resolve();
			// Drive needs HTTP lookups; it must not hold IM's bounded acknowledgement path.
			let lastComment = Promise.resolve();
			const dispatcher = new EventDispatcher({
				loggerLevel: LoggerLevel.warn,
			}).register({
				"drive.notice.comment_add_v1": (payload: unknown) => {
					// the deadline starts at receipt, so the wait behind another comment and every read share it
					const deadline = AbortSignal.timeout(COMMENT_ACK_MS);
					const done = lastComment.then(async () => {
						const current = await auth();
						const work = (async () => {
							const event = await commentSessionEvent(
								payload,
								current,
								bot.open_id,
								globalThis.fetch,
								deadline,
							);
							if (!event) return;
							await onEvent(await name(event));
						})();
						const late = new Promise<never>((_, reject) => {
							deadline.addEventListener(
								"abort",
								() =>
									reject(
										new Error("Feishu comment was not acknowledged in time"),
									),
								{ once: true },
							);
						});
						await Promise.race([work, late]);
					});
					lastComment = done.catch(() => {});
					return done;
				},
				// Feishu pushes an event again unless answered within 3 s, as the WSClient does once this resolves: it waits only on the
				// name (bounded) and onEvent, which queues. A rejection makes the WSClient answer 500, and Feishu delivers the event again
				"im.message.receive_v1": (payload: unknown) => {
					const event = messageSessionEvent(payload, bot.open_id);
					if (!event) return;
					// the person sees their message reached the bot, as with cc-connect and Qwen Code; only a sign, so never waited on
					auth()
						.then(({ token }) =>
							feishuApi(
								`/im/v1/messages/${encodeURIComponent(event.id)}/reactions`,
								{ token, body: { reaction_type: { emoji_type: "OnIt" } } },
							),
						)
						.catch((error) =>
							console.error(
								`Feishu took no reaction to message ${event.id}`,
								error,
							),
						);
					const named = name(event);
					const done = last.then(async () => onEvent(await named));
					last = done.catch(() => {});
					return done;
				},
			});
			await new Promise<void>((resolve, reject) => {
				// called once the WSClient's own reconnecting gives up
				const client = new WSClient({
					appId: credentials.appId ?? "",
					appSecret: credentials.appSecret ?? "",
					loggerLevel: LoggerLevel.warn,
					onError(error) {
						client.close({ force: true });
						reject(error);
					},
				});
				signal.addEventListener(
					"abort",
					() => {
						client.close({ force: true });
						resolve();
					},
					{ once: true },
				);
				client.start({ eventDispatcher: dispatcher }).catch(reject);
			});
		},
	},

	// a person authorizes the self-built app as themselves, with PKCE; its v2 token endpoint takes a form as well as JSON, answers
	// RFC 6749's fields at the top level, and rotates the refresh token offline_access gives on each use:
	// https://open.feishu.cn/document/authentication-management/access-token/get-user-access-token
	proof: {
		mode: "oauth",
		authorizeUrl: "https://accounts.feishu.cn/open-apis/authen/v1/authorize",
		tokenUrl: `${API}/authen/v2/oauth/token`,
		scope: ["offline_access", ...DOC_SCOPES].join(" "),

		// the open_id Feishu's events name the sender by; user_info needs no scope
		async account(accessToken, fetch) {
			const { data } = z
				.object({ data: z.object({ open_id: z.string(), name: z.string() }) })
				.parse(
					await feishuApi("/authen/v1/user_info", {
						token: accessToken,
						method: "GET",
						fetch,
					}),
				);
			return { id: data.open_id, name: data.name };
		},

		// Feishu has no endpoint that revokes a user token: it lapses within hours, its refresh token unused within days
		async revoke() {},
	},

	// Feishu's MCP Server, its docs and people as the person: their token goes in its own header, and only the Tools named are exposed
	mcp: {
		url: "https://mcp.feishu.cn/mcp",
		tokenHeader: "X-Lark-MCP-UAT",
		headers: { "X-Lark-MCP-Allowed-Tools": DOC_TOOLS.join(",") },
	},

	// a thought shows nothing: the OnIt reaction connect adds on receipt already says the bot is at work
	async post(
		auth,
		sessionId,
		{ type, body, conversationUrl, gate }: Activity,
		fetch,
	) {
		if (type === "thought") return;
		if (sessionId.startsWith("comment:")) {
			const [appId, , file, root, kind] = readCommentAddress(sessionId);
			if (appId !== auth.credentials.appId)
				throw new Error("Feishu comment belongs to a different app");
			const status =
				gate === "account"
					? "请先在 Orqestra 的「连接」页关联你的飞书账号，然后再 @ 我。"
					: gate === "owner"
						? "只有这个任务的发起人可以继续。"
						: {
								response: "本轮已结束，结果见文档或 Orqestra。",
								elicitation: "需要你的回复，请在文档或 Orqestra 查看。",
								error: "本轮未能完成，请在 Orqestra 查看状态。",
							}[type];
			const content = {
				elements: [
					{
						type: "text_run",
						text_run: {
							text: [status, conversationUrl].filter(Boolean).join("\n"),
						},
					},
				],
			};
			// Whole-document comments have no reply thread; their explicit outlet is another whole comment, never an error fallback.
			const path =
				kind === "whole"
					? commentPath(file)
					: `${commentPath(file)}/${encodeURIComponent(root)}/replies`;
			await feishuApi(`${path}?${commentQuery}`, {
				token: auth.token,
				body:
					kind === "whole"
						? { reply_list: { replies: [{ content }] } }
						: { content },
				fetch,
			});
			return;
		}
		if (sessionId.startsWith("chat:")) {
			await send(auth, sessionId.slice("chat:".length), body, fetch);
			return;
		}
		// a group session's every answer quotes the message that opened it, a follow-up's too: the session is all post knows. Not
		// reply_in_thread, which Feishu folds out of the chat's view into a topic (OpenClaw's bot.ts, LangBot and AstrBot keep it off)
		const root = sessionId.slice("thread:".length);
		await feishuApi(`/im/v1/messages/${encodeURIComponent(root)}/reply`, {
			token: auth.token,
			body: postMessage(body),
			fetch,
		});
	},

	// who wrote, where, and what they wrote; a document comment names its document, whose tools take the token
	firstMessage: (event: SessionEvent) => {
		const where =
			event.context?.kind === "doc-comment"
				? `in a comment on the Feishu document ${event.context.docToken}`
				: event.shared
					? `in the group chat ${event.scope}`
					: "one-to-one";
		return [
			`${event.from?.name ?? "Someone"} wrote to the bot in Feishu, ${where}:`,
			event.text,
			event.context?.kind === "doc-comment"
				? "The Feishu document tools take this token; write long results to the document."
				: undefined,
		]
			.filter(Boolean)
			.join("\n\n");
	},
};
