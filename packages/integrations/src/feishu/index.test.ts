import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { CredentialsInstall, OAuthProof } from "../ports.ts";
import {
	commentSessionEvent,
	feishu,
	messageSessionEvent,
	namer,
} from "./index.ts";
import {
	commentEvent,
	fakeComments,
	fakeFeishu,
	messageEvent,
} from "./testing.ts";

const install = feishu.install as Required<CredentialsInstall>;
const bot = { openId: "ou_bot", name: "Orqestra" };
const verifier = "v".repeat(43);

/** The event's session event, which the test expects Orqestra to act on. */
function acted(payload: unknown) {
	const event = messageSessionEvent(payload, bot.openId);
	if (!event) throw new Error("Orqestra does not act on this event");
	return event;
}

async function signedIn(fake: ReturnType<typeof fakeFeishu>) {
	const credentials = { appId: fake.appId, appSecret: fake.appSecret };
	const { accessToken } = await install.token(credentials, fake.fetch);
	return { token: accessToken, credentials };
}

describe("feishu install", () => {
	it("trades the app id and secret for a tenant token, and names the workspace by its bot", async () => {
		const fake = fakeFeishu();
		const before = Date.now();
		const { accessToken, expiresAt } = await install.token(
			{ appId: "cli_app", appSecret: "app-s3cret" },
			fake.fetch,
		);
		expect(fake.tenantTokens.has(accessToken)).toBe(true);
		expect(expiresAt).toBeGreaterThan(before + 7000 * 1000);
		expect(expiresAt).toBeLessThanOrEqual(Date.now() + 7200 * 1000);
		expect(
			await install.workspace(
				{ token: accessToken, credentials: {} },
				fake.fetch,
			),
		).toBe("Orqestra");
	});

	it("throws for a wrong secret, and for a token Feishu did not issue", async () => {
		const fake = fakeFeishu();
		await expect(
			install.token({ appId: "cli_app", appSecret: "wrong" }, fake.fetch),
		).rejects.toThrow(/10014/);
		await expect(
			install.workspace({ token: "forged", credentials: {} }, fake.fetch),
		).rejects.toThrow(/400/);
	});
});

describe("feishu events", () => {
	it("makes a one-to-one chat one rolling session, prompted by each message, and /new resets it", () => {
		const first = messageSessionEvent(
			messageEvent({ text: "fix the build", messageId: "om_1" }),
			bot.openId,
		);
		expect(first).toEqual({
			id: "om_1",
			sessionId: "chat:oc_chat",
			action: "prompted",
			from: { id: "ou_uma", name: "ou_uma" },
			issue: null,
			scope: "oc_chat",
			shared: false,
			text: "fix the build",
			stop: false,
		});
		const reset = messageSessionEvent(
			messageEvent({ text: " /new " }),
			bot.openId,
		);
		expect(reset).toMatchObject({
			sessionId: "chat:oc_chat",
			action: "reset",
			text: null,
		});
	});

	it("opens a group session per thread when the bot is mentioned, the mention stripped and others named", () => {
		const mentions = [
			{ openId: bot.openId, name: bot.name },
			{ openId: "ou_ann", name: "Ann" },
		];
		const created = messageSessionEvent(
			messageEvent({
				chatType: "group",
				chatId: "oc_group",
				messageId: "om_root",
				text: "@_user_1 ask @_user_2 about this",
				mentions,
			}),
			bot.openId,
		);
		expect(created).toMatchObject({
			id: "om_root",
			sessionId: "thread:om_root",
			action: "created",
			scope: "oc_group",
			shared: true,
			text: "ask @Ann about this",
		});
		const prompted = messageSessionEvent(
			messageEvent({
				chatType: "group",
				chatId: "oc_group",
				rootId: "om_root",
				text: "@_user_1 and now?",
				mentions,
			}),
			bot.openId,
		);
		expect(prompted).toMatchObject({
			sessionId: "thread:om_root",
			action: "prompted",
			text: "and now?",
		});
	});

	it("ignores an app's or a bot's message, a group message not mentioning the bot, and what has no text", () => {
		for (const senderType of ["app", "bot"] as const)
			expect(
				messageSessionEvent(messageEvent({ senderType }), bot.openId),
			).toBeNull();
		expect(
			messageSessionEvent(
				messageEvent({
					chatType: "group",
					text: "@_user_1 hi",
					mentions: [{ openId: "ou_ann", name: "Ann" }],
				}),
				bot.openId,
			),
		).toBeNull();
		expect(
			messageSessionEvent(
				messageEvent({
					messageType: "image",
					content: JSON.stringify({ image_key: "img_1" }),
				}),
				bot.openId,
			),
		).toBeNull();
		expect(messageSessionEvent({ nonsense: true }, bot.openId)).toBeNull();
	});

	it("reads a post message's rows, mentions and code blocks", () => {
		const event = messageSessionEvent(
			messageEvent({
				chatType: "group",
				messageType: "post",
				mentions: [{ openId: bot.openId, name: bot.name }],
				content: JSON.stringify({
					title: "Bug",
					content: [
						[
							{ tag: "at", user_id: "@_user_1", user_name: "" },
							{ tag: "text", text: " this fails:" },
						],
						[{ tag: "code_block", language: "GO", text: "panic()" }],
					],
				}),
			}),
			bot.openId,
		);
		expect(event?.text).toBe("Bug\nthis fails:\n\n```go\npanic()\n```");
	});

	it("names the sender when the app may read them, once per person, and keeps their open_id otherwise", async () => {
		const fake = fakeFeishu();
		const auth = await signedIn(fake);
		const reads: string[] = [];
		const named = namer(
			async () => auth,
			(input, init) => {
				if (String(input).includes("/contact/")) reads.push(String(input));
				return fake.fetch(input, init);
			},
		);
		const uma = acted(messageEvent());
		expect((await named(uma)).from).toEqual({ id: "ou_uma", name: "Uma" });
		expect((await named(uma)).from).toEqual({ id: "ou_uma", name: "Uma" });
		const stranger = acted(messageEvent({ senderId: "ou_who" }));
		expect((await named(stranger)).from).toEqual({
			id: "ou_who",
			name: "ou_who",
		});
		// one read for Uma, kept; the one that failed is tried again
		await named(stranger);
		expect(reads).toHaveLength(3);
	});

	it("waits well under a second for a name Feishu is slow to give, and has it for the next message", async () => {
		const fake = fakeFeishu();
		const auth = await signedIn(fake);
		let answer = () => {};
		const slow = new Promise<void>((r) => {
			answer = r;
		});
		const named = namer(
			async () => auth,
			async (input, init) => {
				if (String(input).includes("/contact/")) await slow;
				return fake.fetch(input, init);
			},
		);
		const start = Date.now();
		expect((await named(acted(messageEvent()))).from?.name).toBe("ou_uma");
		expect(Date.now() - start).toBeLessThan(1000);
		answer();
		await vi.waitFor(async () =>
			expect((await named(acted(messageEvent()))).from?.name).toBe("Uma"),
		);
	});
});

describe("feishu document comments", () => {
	const auth = { token: "tenant-token", credentials: { appId: "cli_app" } };

	it("resolves a local mention's exact reply and author, never the recipient, quote or other replies", async () => {
		const fake = fakeComments();
		const event = await commentSessionEvent(
			commentEvent(),
			auth,
			bot.openId,
			fake.fetch,
		);
		expect(event).toEqual({
			id: 'comment:["cli_app","tenant-1","doc-test","root-1","local"]:reply-1',
			sessionId: 'comment:["cli_app","tenant-1","doc-test","root-1","local"]',
			action: "prompted",
			from: { id: "ou_uma", name: "ou_uma" },
			issue: null,
			scope: "doc-test",
			context: {
				kind: "doc-comment",
				docToken: "doc-test",
				commentId: "root-1",
				whole: false,
			},
			shared: true,
			text: "research this",
			stop: false,
		});
		expect(
			fake.requests.map(({ url, method, body }) => [
				url.pathname,
				url.search,
				method,
				body,
			]),
		).toEqual([
			[
				"/open-apis/drive/v1/files/doc-test/comments/batch_query",
				"?file_type=docx&user_id_type=open_id",
				"POST",
				{ comment_ids: ["root-1"] },
			],
		]);
	});
	it("keeps other people the sender named as ids, dropping only the app's own mention", async () => {
		const fake = fakeComments();
		fake.reply.content.elements = [
			{ type: "person", person: { user_id: bot.openId } },
			{ type: "text_run", text_run: { text: "compare " } },
			{ type: "person", person: { user_id: "ou_alice" } },
			{ type: "text_run", text_run: { text: " with " } },
			{ type: "person", person: { user_id: "ou_bob" } },
		];
		const event = await commentSessionEvent(
			commentEvent(),
			auth,
			bot.openId,
			fake.fetch,
		);
		expect(event?.text).toBe("compare @ou_alice with @ou_bob");
	});
	it("requires this app's explicit mention by the root author, corroborated by the exact reply", async () => {
		for (const invalid of [
			"app",
			"not-mentioned",
			"bot-author",
			"notification-author",
			"collaborator",
			"no-person",
			"empty",
		] as const) {
			const fake = fakeComments();
			const payload = commentEvent();
			if (invalid === "app") payload.app_id = "other-app";
			if (invalid === "not-mentioned") payload.is_mentioned = false;
			if (invalid === "bot-author") {
				payload.notice_meta.from_user_id.open_id = "ou_bot";
				fake.reply.user_id = "ou_bot";
				fake.root.user_id = "ou_bot";
			}
			if (invalid === "notification-author")
				payload.notice_meta.from_user_id.open_id = "ou_other";
			if (invalid === "collaborator") {
				payload.notice_meta.from_user_id.open_id = "ou_other";
				fake.reply.user_id = "ou_other";
			}
			if (invalid === "no-person")
				fake.reply.content.elements = [
					{ type: "text_run", text_run: { text: "@ou_bot do this" } },
				];
			if (invalid === "empty")
				fake.reply.content.elements = [
					{ type: "person", person: { user_id: "ou_bot" } },
				];
			expect
				.soft(
					await commentSessionEvent(payload, auth, bot.openId, fake.fetch),
					invalid,
				)
				.toBeNull();
		}
	});
	it("finds only the notified reply through pages, continuing the root with a distinct deduplication id", async () => {
		const fake = fakeComments();
		const first = await commentSessionEvent(
			commentEvent(),
			auth,
			bot.openId,
			fake.fetch,
		);
		const next = {
			...fake.reply,
			reply_id: "reply-2",
			content: {
				elements: [
					{ type: "person", person: { user_id: "ou_bot" } },
					{ type: "text_run", text_run: { text: " continue" } },
				],
			},
		};
		fake.pages.set("", {
			items: [fake.reply],
			has_more: true,
			page_token: "next-page",
		});
		fake.pages.set("next-page", { items: [next], has_more: false });
		const payload = commentEvent({
			replyId: "reply-2",
			noticeType: "add_reply",
		});
		const later = await commentSessionEvent(
			payload,
			auth,
			bot.openId,
			fake.fetch,
		);
		expect(later).toMatchObject({
			sessionId: first?.sessionId,
			action: "prompted",
			text: "continue",
		});
		expect(later?.id).not.toBe(first?.id);
		expect(
			(
				await commentSessionEvent(
					{ ...payload, event_id: "redelivery" },
					auth,
					bot.openId,
					fake.fetch,
				)
			)?.id,
		).toBe(later?.id);
		expect(
			fake.requests
				.filter((r) => r.method === "GET")
				.map((r) => r.url.searchParams.get("page_token")),
		).toEqual([null, "next-page", null, "next-page"]);
	});
	it("posts only fixed status and trusted private link to the local root, including questions and failures", async () => {
		const fake = fakeComments();
		const event = await commentSessionEvent(
			commentEvent(),
			auth,
			bot.openId,
			fake.fetch,
		);
		if (!event) throw new Error("mention ignored");
		const conversationUrl = "https://orqestra.example/c/private-id";
		for (const type of ["response", "elicitation", "error", "thought"] as const)
			await feishu.post(
				auth,
				event.sessionId,
				{
					type,
					body: "PRIVATE report / question / tool output https://evil.example/",
					conversationUrl,
				},
				fake.fetch,
			);
		const posts = fake.requests.filter(
			(r) => r.method === "POST" && !r.url.pathname.endsWith("batch_query"),
		);
		expect(
			posts.map(({ url, body }) => [url.pathname, url.search, body]),
		).toEqual([
			[
				"/open-apis/drive/v1/files/doc-test/comments/root-1/replies",
				"?file_type=docx&user_id_type=open_id",
				{
					content: {
						elements: [
							{
								type: "text_run",
								text_run: {
									text: `本轮已结束，结果见文档或 Orqestra。\n${conversationUrl}`,
								},
							},
						],
					},
				},
			],
			[
				"/open-apis/drive/v1/files/doc-test/comments/root-1/replies",
				"?file_type=docx&user_id_type=open_id",
				{
					content: {
						elements: [
							{
								type: "text_run",
								text_run: {
									text: `需要你的回复，请在文档或 Orqestra 查看。\n${conversationUrl}`,
								},
							},
						],
					},
				},
			],
			[
				"/open-apis/drive/v1/files/doc-test/comments/root-1/replies",
				"?file_type=docx&user_id_type=open_id",
				{
					content: {
						elements: [
							{
								type: "text_run",
								text_run: {
									text: `本轮未能完成，请在 Orqestra 查看状态。\n${conversationUrl}`,
								},
							},
						],
					},
				},
			],
		]);
	});
	it("tells an unlinked sender to connect, and another person to leave it to the owner, instead of implying a question", async () => {
		const fake = fakeComments();
		const event = await commentSessionEvent(
			commentEvent(),
			auth,
			bot.openId,
			fake.fetch,
		);
		if (!event) throw new Error("mention ignored");
		await feishu.post(
			auth,
			event.sessionId,
			{ type: "elicitation", body: "PRIVATE", gate: "account" },
			fake.fetch,
		);
		await feishu.post(
			auth,
			event.sessionId,
			{ type: "error", body: "PRIVATE", gate: "owner" },
			fake.fetch,
		);
		const posts = fake.requests.filter(
			(r) => r.method === "POST" && !r.url.pathname.endsWith("batch_query"),
		);
		expect(posts.map((r) => r.body)).toEqual([
			{
				content: {
					elements: [
						{
							type: "text_run",
							text_run: {
								text: "请先在 Orqestra 的「连接」页关联你的飞书账号，然后再 @ 我。",
							},
						},
					],
				},
			},
			{
				content: {
					elements: [
						{
							type: "text_run",
							text_run: { text: "只有这个任务的发起人可以继续。" },
						},
					],
				},
			},
		]);
	});
	it("starts each whole-document root independently and acknowledges via a new whole comment, never a reply", async () => {
		const fake = fakeComments();
		fake.root.is_whole = true;
		const payload = commentEvent();
		const first = await commentSessionEvent(
			payload,
			auth,
			bot.openId,
			fake.fetch,
		);
		expect.soft(first).toMatchObject({
			action: "created",
			sessionId: 'comment:["cli_app","tenant-1","doc-test","root-1","whole"]',
		});
		if (!first) throw new Error("whole mention ignored");
		await feishu.post(
			auth,
			first.sessionId,
			{
				type: "response",
				body: "PRIVATE",
				conversationUrl: "https://orqestra.example/c/whole-id",
			},
			fake.fetch,
		);
		expect.soft(fake.requests.at(-1)).toMatchObject({
			method: "POST",
			url: new URL(
				"https://open.feishu.cn/open-apis/drive/v1/files/doc-test/comments?file_type=docx&user_id_type=open_id",
			),
			body: {
				reply_list: {
					replies: [
						{
							content: {
								elements: [
									{
										type: "text_run",
										text_run: {
											text: "本轮已结束，结果见文档或 Orqestra。\nhttps://orqestra.example/c/whole-id",
										},
									},
								],
							},
						},
					],
				},
			},
		});
		expect
			.soft(
				(
					await commentSessionEvent(
						{ ...payload, event_id: "redelivered" },
						auth,
						bot.openId,
						fake.fetch,
					)
				)?.id,
			)
			.toBe(first.id);
		expect
			.soft(
				await commentSessionEvent(
					commentEvent({ noticeType: "add_reply" }),
					auth,
					bot.openId,
					fake.fetch,
				),
			)
			.toBeNull();
		fake.root.comment_id = "root-2";
		const second = await commentSessionEvent(
			commentEvent({ commentId: "root-2" }),
			auth,
			bot.openId,
			fake.fetch,
		);
		expect
			.soft(second?.sessionId)
			.toBe('comment:["cli_app","tenant-1","doc-test","root-2","whole"]');
	});
	it("refuses malformed or old-app comment addresses before posting, never redirecting to IM", async () => {
		const fake = fakeComments();
		for (const sessionId of [
			'comment:["old-app","tenant-1","doc-test","root-1","local"]',
			'comment:["cli_app","tenant-1","doc-test","root-1"]',
			'comment:["cli_app","tenant-1","doc-test","root-1","unknown"]',
		])
			await expect
				.soft(
					feishu.post(
						auth,
						sessionId,
						{ type: "error", body: "PRIVATE" },
						fake.fetch,
					),
				)
				.rejects.toThrow();
		expect(fake.requests).toHaveLength(0);
	});
	it("drops inaccessible comment reads, but leaves transient HTTP and business errors retryable", async () => {
		for (const [status, code] of [
			[403, 1069303],
			[400, 1069304],
			[400, 1069305],
			[404, 1069307],
		]) {
			await expect
				.soft(
					commentSessionEvent(commentEvent(), auth, bot.openId, async () =>
						Response.json({ code }, { status }),
					),
				)
				.resolves.toBeNull();
		}
		for (const [status, code] of [
			[429, 99991400],
			[503, 1069399],
			[400, 1069399],
			[400, 1064230],
		]) {
			await expect
				.soft(
					commentSessionEvent(commentEvent(), auth, bot.openId, async () =>
						Response.json({ code }, { status }),
					),
				)
				.rejects.toThrow();
		}
	});
	it("bounds reply pagination even if Feishu keeps returning fresh cursors", async () => {
		const fake = fakeComments();
		let pages = 0;
		await expect(
			commentSessionEvent(
				commentEvent({ replyId: "missing" }),
				auth,
				bot.openId,
				async (input, init) => {
					if (init?.method !== "GET") return fake.fetch(input, init);
					if (++pages > 10) throw new Error("boundary exceeded ten pages");
					return Response.json({
						code: 0,
						data: { items: [], has_more: true, page_token: `page-${pages}` },
					});
				},
			),
		).rejects.toThrow("Feishu comment reply pagination limit reached");
		expect(pages).toBe(10);
	});
});

describe("feishu post", () => {
	const markdown = (content: string) =>
		JSON.parse(content).zh_cn.content[0][0] as { tag: string; text: string };

	it("sends to a one-to-one chat, replies to a group session's first message in the chat (not a topic), and shows no thought", async () => {
		const fake = fakeFeishu();
		const auth = await signedIn(fake);
		await feishu.post(
			auth,
			"chat:oc_chat",
			{ type: "response", body: "**done**" },
			fake.fetch,
		);
		await feishu.post(
			auth,
			"thread:om_root",
			{ type: "elicitation", body: "Which branch?" },
			fake.fetch,
		);
		await feishu.post(
			auth,
			"chat:oc_chat",
			{ type: "thought", body: "Working on this in Orqestra." },
			fake.fetch,
		);
		expect(
			fake.messages.map(({ content, ...m }) => ({
				...m,
				md: markdown(content),
			})),
		).toEqual([
			{
				receiveIdType: "chat_id",
				receiveId: "oc_chat",
				msgType: "post",
				md: { tag: "md", text: "**done**" },
			},
			{
				replyTo: "om_root",
				replyInThread: undefined,
				msgType: "post",
				md: { tag: "md", text: "Which branch?" },
			},
		]);
	});

	it("cuts a body too long for Feishu, saying the rest is in Orqestra", async () => {
		const fake = fakeFeishu();
		const auth = await signedIn(fake);
		// quotes and newlines are escaped twice on the way, so they weigh most
		const body = '"line"\n'.repeat(20_000);
		await feishu.post(
			auth,
			"chat:oc_chat",
			{ type: "response", body },
			fake.fetch,
		);
		const [sent] = fake.messages;
		const request = JSON.stringify({
			receive_id: "oc_chat",
			msg_type: "post",
			content: sent?.content,
		});
		expect(Buffer.byteLength(request)).toBeLessThanOrEqual(30 * 1024);
		const { text } = markdown(sent?.content ?? "");
		expect(text).toMatch(/whole of it is in the Conversation in Orqestra\.\]$/);
		expect(body.startsWith(text.slice(0, text.indexOf("\n\n[Cut short")))).toBe(
			true,
		);
	});

	it("proves a person by the open_id user_info answers for the token they authorized, the id its events name them by", async () => {
		const fake = fakeFeishu();
		const proof = feishu.proof as OAuthProof;
		const back = fake.authorize(
			`${proof.authorizeUrl}?${new URLSearchParams({
				client_id: fake.appId,
				response_type: "code",
				redirect_uri: "https://orqestra.example/api/connections/callback",
				code_challenge: createHash("sha256")
					.update(verifier)
					.digest("base64url"),
				code_challenge_method: "S256",
			})}`,
			"ou_uma",
		);
		const answer = await fake.fetch(proof.tokenUrl, {
			method: "POST",
			body: new URLSearchParams({
				grant_type: "authorization_code",
				code: back.get("code") ?? "",
				code_verifier: verifier,
				redirect_uri: "https://orqestra.example/api/connections/callback",
				client_id: fake.appId,
				client_secret: fake.appSecret,
			}),
		});
		const { access_token } = (await answer.json()) as { access_token: string };
		expect(await proof.account(access_token, fake.fetch)).toEqual({
			id: "ou_uma",
			name: "Uma",
		});
		// a tenant token is not a person's
		const { token } = await signedIn(fake);
		await expect(proof.account(token, fake.fetch)).rejects.toThrow(/user_info/);
	});

	it("throws when Feishu refuses the token", async () => {
		const fake = fakeFeishu();
		await expect(
			feishu.post(
				{ token: "forged", credentials: {} },
				"chat:oc_chat",
				{ type: "response", body: "hi" },
				fake.fetch,
			),
		).rejects.toThrow(/99991663/);
	});
});

describe("feishu firstMessage", () => {
	it("says who wrote, where, and the text", () => {
		const event = {
			...acted(
				messageEvent({
					chatType: "group",
					chatId: "oc_group",
					// the bot is the tenth mentioned: `@_user_1` must not be read inside `@_user_10`
					text: "@_user_10 fix it",
					mentions: [
						...Array.from({ length: 9 }, (_, i) => ({
							openId: `ou_${i}`,
							name: `P${i}`,
						})),
						{ openId: bot.openId, name: bot.name },
					],
				}),
			),
			from: { id: "ou_uma", name: "Uma" },
		};
		expect(feishu.firstMessage(event)).toBe(
			"Uma wrote to the bot in Feishu, in the group chat oc_group:\n\nfix it",
		);
	});
	it("names the document a comment is on, not a group chat", () => {
		expect(
			feishu.firstMessage({
				id: 'comment:["cli_app","tenant-1","doc-test","root-1","local"]:reply-1',
				sessionId: 'comment:["cli_app","tenant-1","doc-test","root-1","local"]',
				action: "prompted",
				from: { id: "ou_uma", name: "Uma" },
				issue: null,
				scope: "doc-test",
				context: {
					kind: "doc-comment",
					docToken: "doc-test",
					commentId: "root-1",
					whole: false,
				},
				shared: true,
				text: "research this",
				stop: false,
			}),
		).toBe(
			"Uma wrote to the bot in Feishu, in a comment on the Feishu document doc-test:\n\nresearch this\n\nThe Feishu document tools take this token; write long results to the document.",
		);
	});
});
