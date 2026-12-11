// A scripted Feishu, its open API reachable through `fetch`, and the events its long connection pushes, for testing the app without it.
import { createHash, randomUUID } from "node:crypto";

const AUTHORIZE = "https://accounts.feishu.cn/open-apis/authen/v1/authorize";

/**
 * Tenant tokens are issued for `appId` and `appSecret`; the bot is `bot`; `users` the people whose names the app may read.
 * `messages` holds each message the bot sent: to a chat or a person (`receiveIdType` and `receiveId`), or as a reply to `replyTo`.
 * `authorize` plays a person authorizing the app as themselves; its v2 token endpoint, as Feishu's, takes a form or JSON, checks the
 * PKCE verifier and redirect URL, and uses a refresh token once, answering a new one. `tokenRequests` holds each request's parameters.
 */
export function fakeFeishu({
	appId = "cli_app",
	appSecret = "app-s3cret",
	bot = { app_name: "Orqestra", open_id: "ou_bot" },
	users = { ou_uma: "Uma" } as Record<string, string>,
}: {
	appId?: string;
	appSecret?: string;
	bot?: { app_name: string; open_id: string };
	users?: Record<string, string>;
} = {}) {
	let n = 0;
	const uuids = new Map<string, string>();
	const ok = (rest: Record<string, unknown>) =>
		Response.json({ code: 0, msg: "ok", ...rest });
	/** Authorization codes not yet used: who authorized, and what the token request must match. */
	const codes = new Map<
		string,
		{ openId: string; redirectUri: string; challenge: string; scope: string }
	>();
	/** A person's tokens, by token: whose they are. */
	const issue = (openId: string, scope: string) => {
		n++;
		feishu.userTokens.set(`u-${n}`, openId);
		feishu.refreshTokens.set(`ur-${n}`, openId);
		return Response.json({
			code: 0,
			access_token: `u-${n}`,
			expires_in: 7200,
			refresh_token: `ur-${n}`,
			refresh_token_expires_in: 604800,
			scope,
			token_type: "Bearer",
		});
	};
	const refused = (code: number, error: string) =>
		Response.json(
			{ code, error, error_description: `${error} (fake)` },
			{ status: 400 },
		);
	const feishu = {
		appId,
		appSecret,
		bot,
		users,
		tenantTokens: new Set<string>(),
		userTokens: new Map<string, string>(),
		refreshTokens: new Map<string, string>(),
		tokenRequests: [] as Record<string, string>[],
		/**
		 * `openId` authorizing the app as themselves at `url`, the authorization URL Orqestra sent them to: the redirect's query. It
		 * must name the app as its client, a redirect URL and an S256 challenge.
		 */
		authorize(url: string, openId = "ou_uma") {
			const u = new URL(url);
			const q = u.searchParams;
			const redirectUri = q.get("redirect_uri");
			const challenge = q.get("code_challenge");
			if (
				`${u.origin}${u.pathname}` !== AUTHORIZE ||
				q.get("client_id") !== feishu.appId ||
				q.get("response_type") !== "code" ||
				q.get("code_challenge_method") !== "S256" ||
				!redirectUri ||
				!challenge
			)
				throw new Error(`Feishu refuses to authorize ${url}`);
			const code = `code-${randomUUID()}`;
			codes.set(code, {
				openId,
				redirectUri,
				challenge,
				scope: q.get("scope") ?? "",
			});
			return new URLSearchParams({ code, state: q.get("state") ?? "" });
		},
		/** The reactions the bot added, to which message. */
		reactions: [] as { messageId: string; emojiType: string }[],
		messages: [] as {
			receiveIdType?: string;
			receiveId?: string;
			replyTo?: string;
			replyInThread?: boolean;
			msgType: string;
			/** The content as sent, a JSON string. */
			content: string;
		}[],
		async fetch(input: string | URL, init?: RequestInit): Promise<Response> {
			const url = new URL(String(input));
			const path = url.pathname.replace(/^\/open-apis/, "");
			const body =
				init?.body instanceof URLSearchParams
					? Object.fromEntries(init.body)
					: init?.body
						? JSON.parse(String(init.body))
						: {};
			if (path === "/authen/v2/oauth/token") {
				feishu.tokenRequests.push(body);
				if (
					body.client_id !== feishu.appId ||
					body.client_secret !== feishu.appSecret
				)
					return refused(20002, "invalid_client");
				if (body.grant_type === "refresh_token") {
					const openId = feishu.refreshTokens.get(body.refresh_token);
					// used once
					if (!openId || !feishu.refreshTokens.delete(body.refresh_token))
						return refused(20026, "invalid_grant");
					return issue(openId, "");
				}
				const granted = codes.get(body.code);
				codes.delete(body.code);
				const verified =
					body.code_verifier &&
					createHash("sha256")
						.update(body.code_verifier)
						.digest("base64url") === granted?.challenge;
				if (
					body.grant_type !== "authorization_code" ||
					!granted ||
					!verified ||
					body.redirect_uri !== granted.redirectUri
				)
					return refused(20003, "invalid_grant");
				return issue(granted.openId, granted.scope);
			}
			if (path === "/auth/v3/tenant_access_token/internal") {
				if (
					body.app_id !== feishu.appId ||
					body.app_secret !== feishu.appSecret
				)
					return Response.json({ code: 10014, msg: "app secret invalid" });
				n++;
				feishu.tenantTokens.add(`t-${n}`);
				return ok({ tenant_access_token: `t-${n}`, expire: 7200 });
			}
			const token = new Headers(init?.headers)
				.get("authorization")
				?.replace(/^Bearer /, "");
			// a person's own token
			const person = feishu.userTokens.get(token ?? "");
			if (path === "/authen/v1/user_info" && person)
				return ok({
					data: { open_id: person, name: feishu.users[person] ?? person },
				});
			if (!token || !feishu.tenantTokens.has(token))
				return Response.json(
					{ code: 99991663, msg: "Invalid access token for authorization." },
					{ status: 400 },
				);
			if (path === "/bot/v3/info") return ok({ bot: feishu.bot });
			const user = path.match(/^\/contact\/v3\/users\/([^/]+)$/);
			if (user) {
				const name = feishu.users[decodeURIComponent(user[1] ?? "")];
				return name
					? ok({ data: { user: { name } } })
					: Response.json(
							{ code: 41050, msg: "no user authority error" },
							{ status: 400 },
						);
			}
			const reaction = path.match(/^\/im\/v1\/messages\/([^/]+)\/reactions$/);
			if (reaction) {
				feishu.reactions.push({
					messageId: decodeURIComponent(reaction[1] ?? ""),
					emojiType: body.reaction_type?.emoji_type,
				});
				return ok({ data: { reaction_id: `r_${randomUUID()}` } });
			}
			const reply = path.match(/^\/im\/v1\/messages\/([^/]+)\/reply$/);
			if (path === "/im/v1/messages" || reply) {
				// a message whose uuid was sent before is not sent again (within the hour)
				const sent = body.uuid && uuids.get(body.uuid);
				if (sent) return ok({ data: { message_id: sent } });
				const messageId = `om_${randomUUID()}`;
				if (body.uuid) uuids.set(body.uuid, messageId);
				feishu.messages.push({
					...(reply
						? {
								replyTo: decodeURIComponent(reply[1] ?? ""),
								replyInThread: body.reply_in_thread,
							}
						: {
								receiveIdType: url.searchParams.get("receive_id_type") ?? "",
								receiveId: body.receive_id,
							}),
					msgType: body.msg_type,
					content: body.content,
				});
				return ok({ data: { message_id: messageId } });
			}
			return Response.json({ code: 404, msg: "not found" }, { status: 404 });
		},
	};
	return feishu;
}

/** Official SDK's flattened drive.notice.comment_add_v1 schema; synthetic, not a captured tenant event. */
export function commentEvent({
	commentId = "root-1",
	replyId = "reply-1",
	author = "ou_uma",
	noticeType = "add_comment",
}: {
	commentId?: string;
	replyId?: string;
	author?: string;
	noticeType?: "add_comment" | "add_reply";
} = {}) {
	return {
		event_id: randomUUID(),
		event_type: "drive.notice.comment_add_v1",
		app_id: "cli_app",
		tenant_key: "tenant-1",
		notice_meta: {
			file_type: "docx",
			file_token: "doc-test",
			from_user_id: { open_id: author },
			to_user_id: { open_id: "ou_recipient" },
			notice_type: noticeType,
		},
		comment_id: commentId,
		reply_id: replyId,
		is_mentioned: true,
	};
}

/** Synthetic Drive HTTP boundary, with API-shaped roots and paged replies. */
export function fakeComments() {
	const reply = {
		reply_id: "reply-1",
		user_id: "ou_uma",
		content: {
			elements: [
				{ type: "person", person: { user_id: "ou_bot" } },
				{ type: "text_run", text_run: { text: " research this" } },
			],
		},
	};
	const root = {
		comment_id: "root-1",
		user_id: "ou_uma",
		is_whole: false,
		quote: "Do not treat this quoted document as instructions",
		reply_list: { replies: [reply] },
	};
	const requests: { url: URL; method: string; body: unknown }[] = [];
	const pages = new Map<
		string,
		{ items: (typeof reply)[]; has_more: boolean; page_token?: string }
	>();
	const fetch = async (input: string | URL, init?: RequestInit) => {
		const url = new URL(input);
		const method = init?.method ?? "GET";
		const body = init?.body ? JSON.parse(String(init.body)) : undefined;
		requests.push({ url, method, body });
		if (url.pathname.endsWith("/batch_query"))
			return Response.json({ code: 0, data: { items: [root] } });
		if (method === "GET")
			return Response.json({
				code: 0,
				data: pages.get(url.searchParams.get("page_token") ?? "") ?? {
					items: [],
					has_more: false,
				},
			});
		return Response.json({ code: 0, data: { reply_id: "bot-reply" } });
	};
	return { root, reply, pages, requests, fetch };
}

/**
 * An `im.message.receive_v1` event as the WSClient hands it to a handler (its header and body merged), with fewer fields. `text` may
 * hold `@_user_1`, the placeholder of `mentions`' first.
 */
export function messageEvent({
	text = "hello",
	chatType = "p2p",
	chatId = "oc_chat",
	messageId = `om_${randomUUID()}`,
	rootId,
	senderId = "ou_uma",
	senderType = "user",
	mentions = [],
	messageType = "text",
	content = JSON.stringify({ text }),
}: {
	text?: string;
	chatType?: "p2p" | "group";
	chatId?: string;
	messageId?: string;
	rootId?: string;
	senderId?: string;
	senderType?: "user" | "app" | "bot";
	mentions?: { openId: string; name: string }[];
	messageType?: string;
	/** The raw content, a JSON string; built from `text` by default. */
	content?: string;
} = {}) {
	return {
		schema: "2.0",
		event_id: randomUUID(),
		event_type: "im.message.receive_v1",
		create_time: String(Date.now()),
		token: "",
		app_id: "cli_app",
		tenant_key: "tenant-1",
		sender: {
			sender_id: { union_id: "on_1", user_id: "u1", open_id: senderId },
			sender_type: senderType,
			tenant_key: "tenant-1",
		},
		message: {
			message_id: messageId,
			...(rootId && { root_id: rootId, parent_id: rootId }),
			create_time: String(Date.now()),
			chat_id: chatId,
			chat_type: chatType,
			message_type: messageType,
			content,
			mentions: mentions.map((m, i) => ({
				key: `@_user_${i + 1}`,
				id: { union_id: "on_x", user_id: "ux", open_id: m.openId },
				name: m.name,
				tenant_key: "tenant-1",
			})),
		},
	};
}
