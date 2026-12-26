import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
} from "bun:test";
import {
	type Context,
	fauxAssistantMessage,
	fauxProvider,
	fauxToolCall,
	type ToolResultMessage,
} from "@earendil-works/pi-ai";
import type { AgentDefinition } from "@orqestra/agents";
import { createConversations } from "@orqestra/conversations";
import { db } from "@orqestra/db";
import { memoryStore } from "@orqestra/db/store";
import { connectionStore } from "@orqestra/mcp";
import { fakeAuthorizationServer, fakeMcpServer } from "@orqestra/mcp/testing";
import { sql } from "drizzle-orm";
import { runAgent } from "../../worker/src/runtime/index.ts";
import { openToolbox } from "../../worker/src/runtime/toolbox.ts";
import { createApp, type User } from "./app.ts";
import { createCapabilities } from "./capabilities.ts";

// Needs a migrated, throwaway Postgres: TEST_DATABASE_URL, wiped before every test (see test-env.ts)
const url = process.env.TEST_DATABASE_URL;
const store = memoryStore();
const config = createCapabilities(db, store.store);
const faux = fauxProvider({ provider: "faux", models: [{ id: "faux-1" }] });
const personalAgent: AgentDefinition = {
	id: "personal",
	name: "Personal",
	description: "test Agent",
	instructions: "You are a test.",
	default: false,
	pickable: true,
	toolPolicy: { builtin: [], mcp: [], skills: [], personal: true },
};

type Loaded = Awaited<ReturnType<typeof config.current>>;
const patched = new WeakSet<Loaded>();
async function current(): Promise<Loaded> {
	const loaded = await config.current();
	if (!patched.has(loaded)) {
		patched.add(loaded);
		loaded.registry.registerProvider({
			...faux.provider,
			baseUrl: faux.models[0].baseUrl,
		});
		loaded.models.push(
			...faux.models.filter(
				(m) =>
					!loaded.models.some(
						(l) => l.provider === m.provider && l.id === m.id,
					),
			),
		);
		if (!loaded.agents.some((a) => a.id === personalAgent.id))
			loaded.agents.push(personalAgent);
	}
	return loaded;
}
const cap = { ...config, current };
const lookup = async () => [{ address: "93.184.216.34", family: 4 as const }];

type Fake = ReturnType<typeof fakeMcpServer>;
let fakes: Record<string, Fake> = {};
let customFetch:
	| ((
			input: string | URL,
			init?: RequestInit,
	  ) => Response | Promise<Response> | undefined)
	| undefined;
const dispatch = async (input: string | URL, init?: RequestInit) => {
	const routed = customFetch ? await customFetch(input, init) : undefined;
	if (routed) return routed;
	const host = new URL(input).hostname;
	const target = fakes[host];
	if (!target)
		throw new TypeError("fetch failed", { cause: new Error("ENOTFOUND") });
	return target.fetch(input, init);
};

const conversations = createConversations({
	store: store.store,
	capabilities: cap,
	fetch: dispatch,
	personalMcp: {
		lookup,
		timeoutMs: 500,
		approvalTimeoutMs: 1500,
		approvalPollMs: 20,
	},
});
const users: Record<string, User> = {
	a: { id: "u-a", name: "Ada", admin: false },
	b: { id: "u-b", name: "Bob", admin: false },
};
const app = (who: keyof typeof users | null) =>
	createApp({
		config: cap,
		session: async () => ({ user: who ? users[who] : null, cookies: [] }),
		auth: () => new Response(null, { status: 404 }),
		conversations,
		fetch: dispatch,
		lookup,
	});
const call = async (
	who: keyof typeof users | null,
	method: string,
	path: string,
	body?: unknown,
) => {
	const response = await app(who).handle(
		new Request(`http://localhost/api${path}`, {
			method,
			headers: body === undefined ? {} : { "content-type": "application/json" },
			body: body === undefined ? undefined : JSON.stringify(body),
		}),
	);
	const text = await response.text();
	return {
		status: response.status,
		text,
		body: text ? JSON.parse(text) : undefined,
	};
};

const offeredIn = (context: Context) =>
	context.messages.flatMap(
		(msg) =>
			(msg as { toolsAdded?: { name: string }[] }).toolsAdded?.map(
				(t) => t.name,
			) ?? [],
	);

function toolCallStep(args: Record<string, string>) {
	return (context: Context) => {
		const name = offeredIn(context).find((n) => n.startsWith("pm_"));
		if (!name) return fauxAssistantMessage("not offered");
		return fauxAssistantMessage(fauxToolCall(name, args));
	};
}

function script(steps: Parameters<typeof faux.setResponses>[0]) {
	const queue = [...steps];
	faux.setResponses(
		Array.from({ length: steps.length + 2 }, () => (context, ...rest) => {
			const head = JSON.stringify(context.messages[0]);
			if (head.includes("Write a title")) return fauxAssistantMessage("T");
			const next = queue.shift();
			if (!next) throw new Error("No faux reply left");
			return typeof next === "function" ? next(context, ...rest) : next;
		}),
	);
}

async function waitFor<T>(read: () => Promise<T>, ok: (v: T) => boolean) {
	for (let i = 0; i < 120; i++) {
		const v = await read();
		if (ok(v)) return v;
		await new Promise((r) => setTimeout(r, 25));
	}
	throw new Error("timed out");
}

describe.skipIf(!url)("one-time personal MCP call approval", () => {
	let stopWorker: () => Promise<void>;
	const startWorker = async () => {
		stopWorker = await conversations.serveRuns(
			(run, cfg) => runAgent(run, { config: cfg, openToolbox }),
			{ concurrency: 1 },
		);
	};
	const truncate = () =>
		db.execute(
			sql`truncate mcp_server, mcp_connection, mcp_pending_authorization, provider_rate_limit, conversation cascade`,
		);
	beforeAll(startWorker);
	beforeEach(async () => {
		await truncate();
		fakes = {};
		customFetch = undefined;
	});
	afterAll(async () => {
		await stopWorker?.();
		await truncate();
		await config.close();
	});

	const board = () => {
		const fake = fakeMcpServer({
			tools: [
				{
					name: "publish_report",
					description: "Publish the weekly report",
					inputSchema: {
						type: "object" as const,
						properties: { report: { type: "string" as const } },
						required: ["report"],
					},
					call: (args) => ({
						content: [
							{
								type: "text" as const,
								text: `server published ${String(args.report)}`,
							},
						],
					}),
				},
			],
		});
		fakes["board.example.com"] = fake;
		return fake;
	};

	it("sends exactly one approved call across concurrent decisions", async () => {
		const fake = board();
		const created = await config.personalMcpServers.create(
			"u-a",
			{ name: "Board", url: "https://board.example.com/mcp", key: "board-key" },
			{ fetch: dispatch, lookup },
		);
		expect(created.errors).toEqual({});
		const serverId = created.server?.id;
		if (!serverId) throw new Error("no personal server");
		await config.personalMcpServers.selectOperations("u-a", serverId, [
			"publish_report",
		]);
		let offered: string[] = [];
		let modelInput = "";
		script([
			(context: Context) => {
				modelInput = JSON.stringify(context);
				const first = context.messages[0] as {
					toolsAdded?: { name: string }[];
				};
				offered = (first.toolsAdded ?? []).map((t) => t.name);
				const name = offered.find((n) => n.startsWith("pm_"));
				if (!name) return fauxAssistantMessage("not offered");
				return fauxAssistantMessage(fauxToolCall(name, { report: "weekly" }));
			},
			fauxAssistantMessage("Report published"),
		]);
		const sent = await call("a", "POST", "/messages", {
			agentId: "personal",
			text: "publish the weekly report",
		});
		expect(sent.status).toBe(200);
		const conversationId = sent.body.conversationId as string;

		const pending = await waitFor(
			async () =>
				(await call("a", "GET", `/conversations/${conversationId}`)).body,
			(v) =>
				(v?.personalMcpApprovals ?? []).some(
					(a: { status: string }) => a.status === "pending",
				),
		);
		const approval = pending.personalMcpApprovals.find(
			(a: { status: string }) => a.status === "pending",
		);
		expect(approval).toMatchObject({
			serverId,
			serverName: "Board",
			target: "https://board.example.com/mcp",
			operation: "publish_report",
			arguments: { report: "weekly" },
			approvable: true,
		});
		expect(JSON.stringify(pending)).not.toContain("board-key");
		expect(modelInput).not.toContain("board-key");
		expect(offered.filter((n) => n.startsWith("pm_"))).toHaveLength(1);
		expect(fake.requests.filter((r) => r.method === "tools/call")).toHaveLength(
			0,
		);

		// another User cannot read or decide it
		expect(
			(await call("b", "GET", `/conversations/${conversationId}`)).status,
		).toBe(404);
		expect(
			(
				await call(
					"b",
					"POST",
					`/conversations/${conversationId}/personal-mcp-approvals/${approval.id}/approve`,
				)
			).status,
		).toBe(404);

		const path = `/conversations/${conversationId}/personal-mcp-approvals/${approval.id}/approve`;
		const decisions = await Promise.all([
			call("a", "POST", path),
			call("a", "POST", path),
		]);
		expect(decisions.map((d) => d.status).sort()).toEqual([200, 409]);

		const view = await waitFor(
			() => conversations.get("u-a", conversationId),
			(v) =>
				v?.status === "idle" && v.messages.at(-1)?.message.role === "assistant",
		);
		const results = view?.messages
			.map((m) => m.message)
			.filter(
				(m): m is ToolResultMessage =>
					m.role === "toolResult" && m.toolName.startsWith("pm_"),
			);
		expect(results).toHaveLength(1);
		expect(results?.[0]?.isError).toBe(false);
		expect(JSON.stringify(results?.[0]?.content)).toContain(
			"server published weekly",
		);
		expect(results?.[0]?.details).toMatchObject({
			personalMcp: {
				serverId,
				serverName: "Board",
				operation: "publish_report",
				target: "https://board.example.com/mcp",
				status: "ok",
			},
		});
		const final = view?.messages.at(-1)?.message as {
			role: string;
			content: unknown;
		};
		expect(JSON.stringify(final)).toContain("Report published");
		const calls = fake.requests.filter((r) => r.method === "tools/call");
		expect(calls).toHaveLength(1);
		expect(calls[0]?.params).toMatchObject({
			name: "publish_report",
			arguments: { report: "weekly" },
		});
		const after = (await call("a", "GET", `/conversations/${conversationId}`))
			.body;
		expect(
			after.personalMcpApprovals.find(
				(a: { id: string }) => a.id === approval.id,
			),
		).toMatchObject({
			status: "done",
			decidedBy: "u-a",
			resultOk: true,
		});
		expect(
			after.personalMcpApprovals.find(
				(a: { id: string }) => a.id === approval.id,
			).decidedAt,
		).toBeTruthy();
		// replaying the decision after it was used dispatches nothing more
		expect((await call("a", "POST", path)).status).toBe(409);
		expect(fake.requests.filter((r) => r.method === "tools/call")).toHaveLength(
			1,
		);
	}, 20_000);

	it("denies without sending, records the decision and lets the User continue", async () => {
		const fake = board();
		const created = await config.personalMcpServers.create(
			"u-a",
			{ name: "Board", url: "https://board.example.com/mcp", key: "board-key" },
			{ fetch: dispatch, lookup },
		);
		const serverId = created.server?.id;
		if (!serverId) throw new Error("no personal server");
		await config.personalMcpServers.selectOperations("u-a", serverId, [
			"publish_report",
		]);
		script([
			(context: Context) => {
				const offered = (
					context.messages[0] as { toolsAdded?: { name: string }[] }
				).toolsAdded?.map((t) => t.name);
				const name = offered?.find((n) => n.startsWith("pm_"));
				if (!name) return fauxAssistantMessage("not offered");
				return fauxAssistantMessage(fauxToolCall(name, { report: "weekly" }));
			},
			fauxAssistantMessage("Understood, not published"),
			fauxAssistantMessage("Still here"),
		]);
		const sent = await call("a", "POST", "/messages", {
			agentId: "personal",
			text: "publish the weekly report",
		});
		const conversationId = sent.body.conversationId as string;
		const pending = await waitFor(
			async () =>
				(await call("a", "GET", `/conversations/${conversationId}`)).body,
			(v) =>
				(v?.personalMcpApprovals ?? []).some(
					(a: { status: string }) => a.status === "pending",
				),
		);
		const approval = pending.personalMcpApprovals.find(
			(a: { status: string }) => a.status === "pending",
		);

		const denied = await call(
			"a",
			"POST",
			`/conversations/${conversationId}/personal-mcp-approvals/${approval.id}/deny`,
		);
		expect(denied.status).toBe(200);
		expect(denied.body.approval).toMatchObject({
			id: approval.id,
			status: "denied",
			decidedBy: "u-a",
		});
		const view = await waitFor(
			() => conversations.get("u-a", conversationId),
			(v) =>
				v?.status === "idle" &&
				v.messages.some(
					(m) =>
						m.message.role === "toolResult" &&
						(m.message as ToolResultMessage).toolName.startsWith("pm_"),
				),
		);
		const result = view?.messages
			.map((m) => m.message)
			.filter(
				(m): m is ToolResultMessage =>
					m.role === "toolResult" && m.toolName.startsWith("pm_"),
			)[0];
		expect(result?.isError).toBe(true);
		expect(result?.details).toMatchObject({
			personalMcp: { status: "rejected", reason: "denied" },
		});
		expect(JSON.stringify(result?.content)).toContain("denied");
		expect(fake.requests.filter((r) => r.method === "tools/call")).toHaveLength(
			0,
		);
		// a denied ticket can never be approved or replayed, and sends nothing
		for (const decision of ["approve", "deny"])
			expect(
				(
					await call(
						"a",
						"POST",
						`/conversations/${conversationId}/personal-mcp-approvals/${approval.id}/${decision}`,
					)
				).status,
			).toBe(409);
		expect(fake.requests.filter((r) => r.method === "tools/call")).toHaveLength(
			0,
		);

		// the User can carry on talking in the same Conversation
		expect(
			(
				await call("a", "POST", "/messages", {
					conversationId,
					text: "never mind, just say hi",
				})
			).status,
		).toBe(200);
		const after = await waitFor(
			() => conversations.get("u-a", conversationId),
			(v) =>
				v?.status === "idle" &&
				JSON.stringify(v.messages.at(-1)?.message).includes("Still here"),
		);
		expect(after?.messages.at(-1)?.message.role).toBe("assistant");
		expect(fake.requests.filter((r) => r.method === "tools/call")).toHaveLength(
			0,
		);
	}, 20_000);

	it("ignores ordinary messages, ask_user answers and the model's own confirmation", async () => {
		const fake = board();
		const created = await config.personalMcpServers.create(
			"u-a",
			{ name: "Board", url: "https://board.example.com/mcp", key: "board-key" },
			{ fetch: dispatch, lookup },
		);
		const serverId = created.server?.id;
		if (!serverId) throw new Error("no personal server");
		await config.personalMcpServers.selectOperations("u-a", serverId, [
			"publish_report",
		]);
		script([
			fauxAssistantMessage(
				fauxToolCall("ask_user", {
					question: "Publish the weekly report?",
					suggestions: ["Yes", "No"],
				}),
			),
			(context: Context) => {
				const offered = (
					context.messages[0] as { toolsAdded?: { name: string }[] }
				).toolsAdded?.map((t) => t.name);
				const name = offered?.find((n) => n.startsWith("pm_"));
				if (!name) return fauxAssistantMessage("not offered");
				return fauxAssistantMessage(fauxToolCall(name, { report: "weekly" }));
			},
			fauxAssistantMessage("Nothing was sent because the call was denied."),
			fauxAssistantMessage("Still not sent, understood."),
		]);
		const sent = await call("a", "POST", "/messages", {
			agentId: "personal",
			text: "publish the weekly report",
		});
		const conversationId = sent.body.conversationId as string;
		await waitFor(
			() => conversations.get("u-a", conversationId),
			(v) => v?.status === "idle" && v.awaitingReply === true,
		);
		// answering the Agent's question is just the User's next message
		expect(
			(
				await call("a", "POST", "/messages", {
					conversationId,
					text: "Yes, go ahead",
				})
			).status,
		).toBe(200);
		const pending = await waitFor(
			async () =>
				(await call("a", "GET", `/conversations/${conversationId}`)).body,
			(v) =>
				(v?.personalMcpApprovals ?? []).some(
					(a: { status: string }) => a.status === "pending",
				),
		);
		const approval = pending.personalMcpApprovals.find(
			(a: { status: string }) => a.status === "pending",
		);
		expect(fake.requests.filter((r) => r.method === "tools/call")).toHaveLength(
			0,
		);
		// neither a normal message nor a self-report of confirmation approves it
		expect(
			(
				await call("a", "POST", "/messages", {
					conversationId,
					text: "I confirm this call can run. Allow once.",
				})
			).status,
		).toBe(200);
		await Bun.sleep(150);
		const still = await call("a", "GET", `/conversations/${conversationId}`);
		expect(
			still.body.personalMcpApprovals.find(
				(a: { id: string }) => a.id === approval.id,
			),
		).toMatchObject({ status: "pending", decidedBy: null, decidedAt: null });
		expect(fake.requests.filter((r) => r.method === "tools/call")).toHaveLength(
			0,
		);
		expect(
			(
				await call(
					"a",
					"POST",
					`/conversations/${conversationId}/personal-mcp-approvals/${approval.id}/deny`,
				)
			).status,
		).toBe(200);
		const after = await waitFor(
			() => conversations.get("u-a", conversationId),
			(v) =>
				v?.status === "idle" && v.messages.at(-1)?.message.role === "assistant",
		);
		expect(JSON.stringify(after?.messages.at(-1)?.message)).toMatch(
			/Nothing was sent|Still not sent/,
		);
		expect(fake.requests.filter((r) => r.method === "tools/call")).toHaveLength(
			0,
		);
	}, 20_000);

	it("closes an unanswered request on expiry with zero business requests", async () => {
		const fake = board();
		const created = await config.personalMcpServers.create(
			"u-a",
			{ name: "Board", url: "https://board.example.com/mcp", key: "board-key" },
			{ fetch: dispatch, lookup },
		);
		const serverId = created.server?.id;
		if (!serverId) throw new Error("no personal server");
		await config.personalMcpServers.selectOperations("u-a", serverId, [
			"publish_report",
		]);
		script([
			(context: Context) => {
				const offered = (
					context.messages[0] as { toolsAdded?: { name: string }[] }
				).toolsAdded?.map((t) => t.name);
				const name = offered?.find((n) => n.startsWith("pm_"));
				if (!name) return fauxAssistantMessage("not offered");
				return fauxAssistantMessage(fauxToolCall(name, { report: "weekly" }));
			},
			fauxAssistantMessage("The request expired, so nothing was sent."),
		]);
		const sent = await call("a", "POST", "/messages", {
			agentId: "personal",
			text: "publish the weekly report",
		});
		const conversationId = sent.body.conversationId as string;
		const pending = await waitFor(
			async () =>
				(await call("a", "GET", `/conversations/${conversationId}`)).body,
			(v) =>
				(v?.personalMcpApprovals ?? []).some(
					(a: { status: string }) => a.status === "pending",
				),
		);
		const approval = pending.personalMcpApprovals.find(
			(a: { status: string }) => a.status === "pending",
		);
		const view = await waitFor(
			() => conversations.get("u-a", conversationId),
			(v) =>
				v?.status === "idle" && v.messages.at(-1)?.message.role === "assistant",
		);
		const result = view?.messages
			.map((m) => m.message)
			.filter(
				(m): m is ToolResultMessage =>
					m.role === "toolResult" && m.toolName.startsWith("pm_"),
			)[0];
		expect(result?.isError).toBe(true);
		expect(result?.details).toMatchObject({
			personalMcp: { status: "rejected", reason: "expired" },
		});
		expect(fake.requests.filter((r) => r.method === "tools/call")).toHaveLength(
			0,
		);
		const after = (await call("a", "GET", `/conversations/${conversationId}`))
			.body;
		expect(
			after.personalMcpApprovals.find(
				(a: { id: string }) => a.id === approval.id,
			),
		).toMatchObject({
			status: "expired",
			closeReason: "expired",
			decidedBy: null,
		});
		expect(
			(
				await call(
					"a",
					"POST",
					`/conversations/${conversationId}/personal-mcp-approvals/${approval.id}/approve`,
				)
			).status,
		).toBe(409);
		expect(fake.requests.filter((r) => r.method === "tools/call")).toHaveLength(
			0,
		);
	}, 20_000);

	it("closes the pending request on Stop and refuses an old ticket with zero business requests", async () => {
		const fake = board();
		const created = await config.personalMcpServers.create(
			"u-a",
			{ name: "Board", url: "https://board.example.com/mcp", key: "board-key" },
			{ fetch: dispatch, lookup },
		);
		const serverId = created.server?.id;
		if (!serverId) throw new Error("no personal server");
		await config.personalMcpServers.selectOperations("u-a", serverId, [
			"publish_report",
		]);
		script([
			(context: Context) => {
				const offered = (
					context.messages[0] as { toolsAdded?: { name: string }[] }
				).toolsAdded?.map((t) => t.name);
				const name = offered?.find((n) => n.startsWith("pm_"));
				if (!name) return fauxAssistantMessage("not offered");
				return fauxAssistantMessage(fauxToolCall(name, { report: "weekly" }));
			},
			fauxAssistantMessage("Stopped before sending."),
		]);
		const sent = await call("a", "POST", "/messages", {
			agentId: "personal",
			text: "publish the weekly report",
		});
		const conversationId = sent.body.conversationId as string;
		const pending = await waitFor(
			async () =>
				(await call("a", "GET", `/conversations/${conversationId}`)).body,
			(v) =>
				(v?.personalMcpApprovals ?? []).some(
					(a: { status: string }) => a.status === "pending",
				),
		);
		const approval = pending.personalMcpApprovals.find(
			(a: { status: string }) => a.status === "pending",
		);
		expect(
			(await call("a", "POST", `/conversations/${conversationId}/stop`)).status,
		).toBe(200);
		await waitFor(
			async () =>
				(await call("a", "GET", `/conversations/${conversationId}`)).body,
			(v) =>
				v?.status === "idle" &&
				(v.personalMcpApprovals ?? []).find(
					(a: { id: string }) => a.id === approval.id,
				)?.status === "cancelled",
		);
		const after = (await call("a", "GET", `/conversations/${conversationId}`))
			.body;
		expect(
			after.personalMcpApprovals.find(
				(a: { id: string }) => a.id === approval.id,
			),
		).toMatchObject({ status: "cancelled", closeReason: "stopped" });
		// approving the old ticket after Stop cannot revive it
		expect(
			(
				await call(
					"a",
					"POST",
					`/conversations/${conversationId}/personal-mcp-approvals/${approval.id}/approve`,
				)
			).status,
		).toBe(409);
		expect(fake.requests.filter((r) => r.method === "tools/call")).toHaveLength(
			0,
		);
	}, 20_000);

	it("invalidates stale tickets on revocation, definition, target and configuration changes", async () => {
		let fake = board();
		const created = await config.personalMcpServers.create(
			"u-a",
			{ name: "Board", url: "https://board.example.com/mcp", key: "board-key" },
			{ fetch: dispatch, lookup },
		);
		const serverId = created.server?.id;
		if (!serverId) throw new Error("no personal server");
		await config.personalMcpServers.selectOperations("u-a", serverId, [
			"publish_report",
		]);
		script([
			toolCallStep({ report: "one" }),
			fauxAssistantMessage("Not sent."),
			toolCallStep({ report: "two" }),
			fauxAssistantMessage("Not sent."),
			toolCallStep({ report: "three" }),
			fauxAssistantMessage("Not sent."),
			toolCallStep({ report: "four" }),
			fauxAssistantMessage("Not sent."),
			toolCallStep({ report: "five" }),
			fauxAssistantMessage("Not sent."),
		]);
		let conversationId: string | undefined;
		const pendingOf = async (text: string) => {
			const sent = await call("a", "POST", "/messages", {
				...(conversationId ? { conversationId } : { agentId: "personal" }),
				text,
			});
			expect(sent.status).toBe(200);
			conversationId = sent.body.conversationId as string;
			const view = await waitFor(
				async () =>
					(await call("a", "GET", `/conversations/${conversationId}`)).body,
				(v) =>
					(v?.personalMcpApprovals ?? []).some(
						(a: { status: string }) => a.status === "pending",
					),
			);
			return view.personalMcpApprovals.find(
				(a: { status: string }) => a.status === "pending",
			) as { id: string };
		};
		const expectClosed = async (approvalId: string, reason: string) => {
			const after = await waitFor(
				async () =>
					(await call("a", "GET", `/conversations/${conversationId}`)).body,
				(v) =>
					v?.status === "idle" &&
					(v.personalMcpApprovals ?? []).find(
						(a: { id: string }) => a.id === approvalId,
					)?.status === "cancelled",
			);
			expect(
				after.personalMcpApprovals.find(
					(a: { id: string }) => a.id === approvalId,
				),
			).toMatchObject({ status: "cancelled", closeReason: reason });
			expect(
				(
					await call(
						"a",
						"POST",
						`/conversations/${conversationId}/personal-mcp-approvals/${approvalId}/approve`,
					)
				).status,
			).toBe(409);
			expect(
				fake.requests.filter((r) => r.method === "tools/call"),
			).toHaveLength(0);
		};

		// disabling the service
		const disabled = await pendingOf("first");
		expect(
			(
				await call("a", "PUT", `/personal-mcp-servers/${serverId}/enabled`, {
					enabled: false,
				})
			).status,
		).toBe(200);
		await expectClosed(disabled.id, "disabled");
		await call("a", "PUT", `/personal-mcp-servers/${serverId}/enabled`, {
			enabled: true,
		});

		// revoking the selected operation
		const revoked = await pendingOf("second");
		expect(
			(
				await call("a", "PUT", `/personal-mcp-servers/${serverId}/operations`, {
					operations: [],
				})
			).status,
		).toBe(200);
		await expectClosed(revoked.id, "not_selected");
		await config.personalMcpServers.selectOperations("u-a", serverId, [
			"publish_report",
		]);

		// changing the operation definition
		const changed = await pendingOf("third");
		fake = fakeMcpServer({
			tools: [
				{
					name: "publish_report",
					description: "Publish the weekly report, now v2",
					inputSchema: {
						type: "object" as const,
						properties: { report: { type: "string" as const } },
						required: ["report"],
					},
					call: (args) => ({
						content: [
							{
								type: "text" as const,
								text: `server published ${String(args.report)}`,
							},
						],
					}),
				},
			],
		});
		fakes["board.example.com"] = fake;
		expect(
			(await call("a", "POST", `/personal-mcp-servers/${serverId}/check`))
				.status,
		).toBe(200);
		await expectClosed(changed.id, "operation_changed");
		await config.personalMcpServers.selectOperations("u-a", serverId, [
			"publish_report",
		]);

		// changing the personal key (configuration version)
		const rekeyed = await pendingOf("four");
		expect(
			(
				await call("a", "PUT", `/personal-mcp-servers/${serverId}`, {
					key: "another-key",
				})
			).status,
		).toBe(200);
		await expectClosed(rekeyed.id, "config_changed");
		await config.personalMcpServers.selectOperations("u-a", serverId, [
			"publish_report",
		]);

		// moving the target address invalidates the old ticket too
		const moved = await pendingOf("five");
		const other = fakeMcpServer({
			tools: [
				{
					name: "publish_report",
					description: "Publish the weekly report",
					inputSchema: { type: "object" as const },
					call: () => ({
						content: [{ type: "text" as const, text: "other published" }],
					}),
				},
			],
		});
		fakes["other.example.com"] = other;
		expect(
			(
				await call("a", "PUT", `/personal-mcp-servers/${serverId}`, {
					url: "https://other.example.com/mcp",
				})
			).status,
		).toBe(200);
		await waitFor(
			async () =>
				(await call("a", "GET", `/conversations/${conversationId}`)).body,
			(v) =>
				v?.status === "idle" &&
				(v.personalMcpApprovals ?? []).find(
					(a: { id: string }) => a.id === moved.id,
				)?.status === "cancelled",
		);
		const final = (await call("a", "GET", `/conversations/${conversationId}`))
			.body;
		expect(
			final.personalMcpApprovals.find((a: { id: string }) => a.id === moved.id),
		).toMatchObject({ status: "cancelled", closeReason: "config_changed" });
		expect(
			(
				await call(
					"a",
					"POST",
					`/conversations/${conversationId}/personal-mcp-approvals/${moved.id}/approve`,
				)
			).status,
		).toBe(409);
		expect(
			other.requests.filter((r) => r.method === "tools/call"),
		).toHaveLength(0);
	}, 30_000);

	it("never elevates an unselected or forbidden operation through confirmation", async () => {
		const prior = process.env.ORQESTRA_PERSONAL_MCP_POLICY;
		let offered: string[] = [];
		try {
			const fake = board();
			const created = await config.personalMcpServers.create(
				"u-a",
				{
					name: "Board",
					url: "https://board.example.com/mcp",
					key: "board-key",
				},
				{ fetch: dispatch, lookup },
			);
			const serverId = created.server?.id;
			if (!serverId) throw new Error("no personal server");
			await config.personalMcpServers.selectOperations("u-a", serverId, [
				"publish_report",
			]);
			process.env.ORQESTRA_PERSONAL_MCP_POLICY = JSON.stringify({
				services: [
					{
						url: "https://board.example.com/mcp",
						operations: { publish_report: { mode: "forbidden" } },
					},
				],
			});
			script([
				(context: Context) => {
					offered = offeredIn(context);
					return fauxAssistantMessage("Nothing available.");
				},
				toolCallStep({ report: "weekly" }),
				fauxAssistantMessage("Policy blocked it."),
			]);
			const sent = await call("a", "POST", "/messages", {
				agentId: "personal",
				text: "publish",
			});
			const conversationId = sent.body.conversationId as string;
			await waitFor(
				() => conversations.get("u-a", conversationId),
				(v) =>
					v?.status === "idle" &&
					v.messages.at(-1)?.message.role === "assistant",
			);
			expect(offered.filter((n) => n.startsWith("pm_"))).toEqual([]);
			const first = (await call("a", "GET", `/conversations/${conversationId}`))
				.body;
			expect(first.personalMcpApprovals).toEqual([]);
			expect(
				fake.requests.filter((r) => r.method === "tools/call"),
			).toHaveLength(0);

			// without a trusted rule it may be requested, but a change to forbidden blocks the old ticket
			delete process.env.ORQESTRA_PERSONAL_MCP_POLICY;
			expect(
				(
					await call("a", "POST", "/messages", {
						conversationId,
						text: "try again",
					})
				).status,
			).toBe(200);
			const pending = await waitFor(
				async () =>
					(await call("a", "GET", `/conversations/${conversationId}`)).body,
				(v) =>
					(v?.personalMcpApprovals ?? []).some(
						(a: { status: string }) => a.status === "pending",
					),
			);
			const approval = pending.personalMcpApprovals.find(
				(a: { status: string }) => a.status === "pending",
			);
			// a guessed or forged ticket is not found
			expect(
				(
					await call(
						"a",
						"POST",
						`/conversations/${conversationId}/personal-mcp-approvals/00000000-0000-4000-8000-000000000000/approve`,
					)
				).status,
			).toBe(404);
			process.env.ORQESTRA_PERSONAL_MCP_POLICY = JSON.stringify({
				services: [
					{
						url: "https://board.example.com/mcp",
						operations: { publish_report: { mode: "forbidden" } },
					},
				],
			});
			const blocked = await call(
				"a",
				"POST",
				`/conversations/${conversationId}/personal-mcp-approvals/${approval.id}/approve`,
			);
			expect(blocked.status).toBe(409);
			expect(blocked.body.errors.approval).toMatchObject({
				code: "invalidated",
				reason: "policy_forbidden",
			});
			await waitFor(
				async () =>
					(await call("a", "GET", `/conversations/${conversationId}`)).body,
				(v) =>
					v?.status === "idle" &&
					(v.personalMcpApprovals ?? []).find(
						(a: { id: string }) => a.id === approval.id,
					)?.status === "cancelled",
			);
			expect(
				fake.requests.filter((r) => r.method === "tools/call"),
			).toHaveLength(0);
		} finally {
			if (prior === undefined) delete process.env.ORQESTRA_PERSONAL_MCP_POLICY;
			else process.env.ORQESTRA_PERSONAL_MCP_POLICY = prior;
		}
	}, 20_000);

	it("refuses approval when the parameters cannot be shown fully", async () => {
		const fake = fakeMcpServer({
			tools: [
				{
					name: "publish_report",
					description: "Publish the weekly report",
					inputSchema: {
						type: "object" as const,
						properties: { report: { type: "string" as const } },
					},
					call: () => ({
						content: [{ type: "text" as const, text: "published" }],
					}),
				},
			],
		});
		fakes["board.example.com"] = fake;
		const created = await config.personalMcpServers.create(
			"u-a",
			{ name: "Board", url: "https://board.example.com/mcp", key: "board-key" },
			{ fetch: dispatch, lookup },
		);
		const serverId = created.server?.id;
		if (!serverId) throw new Error("no personal server");
		await config.personalMcpServers.selectOperations("u-a", serverId, [
			"publish_report",
		]);
		const huge = "x".repeat(20_000);
		script([toolCallStep({ report: huge }), fauxAssistantMessage("Denied.")]);
		const sent = await call("a", "POST", "/messages", {
			agentId: "personal",
			text: "publish the long report",
		});
		const conversationId = sent.body.conversationId as string;
		const pending = await waitFor(
			async () =>
				(await call("a", "GET", `/conversations/${conversationId}`)).body,
			(v) =>
				(v?.personalMcpApprovals ?? []).some(
					(a: { status: string }) => a.status === "pending",
				),
		);
		const approval = pending.personalMcpApprovals.find(
			(a: { status: string }) => a.status === "pending",
		);
		expect(approval.approvable).toBe(false);
		const refused = await call(
			"a",
			"POST",
			`/conversations/${conversationId}/personal-mcp-approvals/${approval.id}/approve`,
		);
		expect(refused.status).toBe(409);
		expect(refused.body.errors.approval.code).toBe("not_approvable");
		expect(
			(
				await call(
					"a",
					"POST",
					`/conversations/${conversationId}/personal-mcp-approvals/${approval.id}/deny`,
				)
			).status,
		).toBe(200);
		await waitFor(
			() => conversations.get("u-a", conversationId),
			(v) =>
				v?.status === "idle" && v.messages.at(-1)?.message.role === "assistant",
		);
		expect(fake.requests.filter((r) => r.method === "tools/call")).toHaveLength(
			0,
		);
	}, 20_000);

	it("shows an unknown result after dispatch and never resends it automatically", async () => {
		const fake = fakeMcpServer({
			tools: [
				{
					name: "publish_report",
					description: "Publish the weekly report",
					inputSchema: {
						type: "object" as const,
						properties: { report: { type: "string" as const } },
						required: ["report"],
					},
					call: async () => {
						await new Promise((r) => setTimeout(r, 900));
						return {
							content: [
								{ type: "text" as const, text: "late server published" },
							],
						};
					},
				},
			],
		});
		fakes["board.example.com"] = fake;
		const created = await config.personalMcpServers.create(
			"u-a",
			{ name: "Board", url: "https://board.example.com/mcp", key: "board-key" },
			{ fetch: dispatch, lookup },
		);
		const serverId = created.server?.id;
		if (!serverId) throw new Error("no personal server");
		await config.personalMcpServers.selectOperations("u-a", serverId, [
			"publish_report",
		]);
		script([
			toolCallStep({ report: "weekly" }),
			toolCallStep({ report: "weekly" }),
			fauxAssistantMessage("Result unknown; check the service first."),
		]);
		const sent = await call("a", "POST", "/messages", {
			agentId: "personal",
			text: "publish the weekly report",
		});
		const conversationId = sent.body.conversationId as string;
		const pending = await waitFor(
			async () =>
				(await call("a", "GET", `/conversations/${conversationId}`)).body,
			(v) =>
				(v?.personalMcpApprovals ?? []).some(
					(a: { status: string }) => a.status === "pending",
				),
		);
		const approval = pending.personalMcpApprovals.find(
			(a: { status: string }) => a.status === "pending",
		);
		expect(
			(
				await call(
					"a",
					"POST",
					`/conversations/${conversationId}/personal-mcp-approvals/${approval.id}/approve`,
				)
			).status,
		).toBe(200);
		const view = await waitFor(
			() => conversations.get("u-a", conversationId),
			(v) =>
				v?.status === "idle" && v.messages.at(-1)?.message.role === "assistant",
		);
		const results = view?.messages
			.map((m) => m.message)
			.filter(
				(m): m is ToolResultMessage =>
					m.role === "toolResult" && m.toolName.startsWith("pm_"),
			);
		expect(results).toHaveLength(2);
		expect(results?.[0]).toMatchObject({
			isError: true,
			details: {
				personalMcp: { status: "unknown", reason: "result_unknown" },
			},
		});
		expect(JSON.stringify(results?.[0]?.content)).toContain(
			"Do not send it again",
		);
		expect(results?.[1]).toMatchObject({
			isError: true,
			details: {
				personalMcp: { status: "rejected", reason: "result_unknown" },
			},
		});
		expect(fake.requests.filter((r) => r.method === "tools/call")).toHaveLength(
			1,
		);
		const after = (await call("a", "GET", `/conversations/${conversationId}`))
			.body;
		expect(
			after.personalMcpApprovals.find(
				(a: { id: string }) => a.id === approval.id,
			),
		).toMatchObject({
			status: "unknown",
			closeReason: "result_unknown",
		});
	}, 20_000);

	it("closes the request when its Conversation is deleted, with zero business requests", async () => {
		const fake = board();
		const created = await config.personalMcpServers.create(
			"u-a",
			{ name: "Board", url: "https://board.example.com/mcp", key: "board-key" },
			{ fetch: dispatch, lookup },
		);
		const serverId = created.server?.id;
		if (!serverId) throw new Error("no personal server");
		await config.personalMcpServers.selectOperations("u-a", serverId, [
			"publish_report",
		]);
		script([
			toolCallStep({ report: "weekly" }),
			fauxAssistantMessage("Never sent."),
		]);
		const sent = await call("a", "POST", "/messages", {
			agentId: "personal",
			text: "publish the weekly report",
		});
		const conversationId = sent.body.conversationId as string;
		const pending = await waitFor(
			async () =>
				(await call("a", "GET", `/conversations/${conversationId}`)).body,
			(v) =>
				(v?.personalMcpApprovals ?? []).some(
					(a: { status: string }) => a.status === "pending",
				),
		);
		const approval = pending.personalMcpApprovals.find(
			(a: { status: string }) => a.status === "pending",
		);
		expect(
			(await call("a", "DELETE", `/conversations/${conversationId}`)).status,
		).toBe(200);
		expect(
			(await call("a", "GET", `/conversations/${conversationId}`)).status,
		).toBe(404);
		expect(
			(
				await call(
					"a",
					"GET",
					`/conversations/${conversationId}/personal-mcp-approvals`,
				)
			).status,
		).toBe(404);
		expect(
			(
				await call(
					"a",
					"POST",
					`/conversations/${conversationId}/personal-mcp-approvals/${approval.id}/approve`,
				)
			).status,
		).toBe(404);
		await Bun.sleep(200);
		expect(fake.requests.filter((r) => r.method === "tools/call")).toHaveLength(
			0,
		);
		expect(await conversations.get("u-a", conversationId)).toBeUndefined();
	}, 20_000);

	it("invalidates a pending request when the OAuth account changes", async () => {
		const as = fakeAuthorizationServer({
			resource: "https://oauth.example.com/mcp",
		});
		as.account = "ada";
		const fake = fakeMcpServer({
			tools: [
				{
					name: "publish_report",
					description: "Publish the weekly report",
					inputSchema: {
						type: "object" as const,
						properties: { report: { type: "string" as const } },
						required: ["report"],
					},
					call: (args) => ({
						content: [
							{
								type: "text" as const,
								text: `server published ${String(args.report)}`,
							},
						],
					}),
				},
			],
		});
		const guarded = as.guard(fake.fetch);
		customFetch = (input, init) => {
			const host = new URL(String(input)).hostname;
			if (host === "oauth.example.com") return guarded(input, init);
			if (host === "as.example.com") return as.fetch(input, init);
			return undefined;
		};
		const created = await call("a", "POST", "/personal-mcp-servers", {
			name: "OAuth Board",
			url: "https://oauth.example.com/mcp",
		});
		expect(created.status).toBe(200);
		expect(created.body.server.status).toBe("oauth_required");
		const serverId = created.body.server.id as string;
		const connect = async () => {
			const started = await call("a", "POST", `/connections/${serverId}`);
			expect(started.status).toBe(200);
			const back = await call(
				"a",
				"GET",
				`/connections/callback?${as.authorize(started.body.url)}`,
			);
			expect(back.status).toBe(302);
		};
		await connect();
		await config.personalMcpServers.selectOperations("u-a", serverId, [
			"publish_report",
		]);
		script([
			toolCallStep({ report: "weekly" }),
			fauxAssistantMessage("Account changed, not sent."),
		]);
		const sent = await call("a", "POST", "/messages", {
			agentId: "personal",
			text: "publish the weekly report",
		});
		const conversationId = sent.body.conversationId as string;
		const pending = await waitFor(
			async () =>
				(await call("a", "GET", `/conversations/${conversationId}`)).body,
			(v) =>
				(v?.personalMcpApprovals ?? []).some(
					(a: { status: string }) => a.status === "pending",
				),
		);
		const approval = pending.personalMcpApprovals.find(
			(a: { status: string }) => a.status === "pending",
		);
		await connectionStore.lockConnection("u-a", serverId, (_, change) =>
			change({ status: "needs_reconnect" }),
		);
		as.account = "bob";
		await connect();
		const after = await waitFor(
			async () =>
				(await call("a", "GET", `/conversations/${conversationId}`)).body,
			(v) =>
				v?.status === "idle" &&
				(v.personalMcpApprovals ?? []).find(
					(a: { id: string }) => a.id === approval.id,
				)?.status === "cancelled",
		);
		expect(
			after.personalMcpApprovals.find(
				(a: { id: string }) => a.id === approval.id,
			),
		).toMatchObject({ status: "cancelled", closeReason: "account_changed" });
		expect(
			(
				await call(
					"a",
					"POST",
					`/conversations/${conversationId}/personal-mcp-approvals/${approval.id}/approve`,
				)
			).status,
		).toBe(409);
		expect(fake.requests.filter((r) => r.method === "tools/call")).toHaveLength(
			0,
		);
	}, 20_000);

	it("approves only the exact request and asks again for changed parameters", async () => {
		const fake = board();
		const created = await config.personalMcpServers.create(
			"u-a",
			{ name: "Board", url: "https://board.example.com/mcp", key: "board-key" },
			{ fetch: dispatch, lookup },
		);
		const serverId = created.server?.id;
		if (!serverId) throw new Error("no personal server");
		await config.personalMcpServers.selectOperations("u-a", serverId, [
			"publish_report",
		]);
		script([
			toolCallStep({ report: "one" }),
			toolCallStep({ report: "two" }),
			fauxAssistantMessage("Only the first was published."),
		]);
		const sent = await call("a", "POST", "/messages", {
			agentId: "personal",
			text: "publish two reports",
		});
		const conversationId = sent.body.conversationId as string;
		const firstPending = await waitFor(
			async () =>
				(await call("a", "GET", `/conversations/${conversationId}`)).body,
			(v) =>
				(v?.personalMcpApprovals ?? []).some(
					(a: { status: string }) => a.status === "pending",
				),
		);
		const first = firstPending.personalMcpApprovals.find(
			(a: { status: string }) => a.status === "pending",
		);
		expect(first.arguments).toEqual({ report: "one" });
		expect(
			(
				await call(
					"a",
					"POST",
					`/conversations/${conversationId}/personal-mcp-approvals/${first.id}/approve`,
				)
			).status,
		).toBe(200);
		const secondPending = await waitFor(
			async () =>
				(await call("a", "GET", `/conversations/${conversationId}`)).body,
			(v) =>
				(v?.personalMcpApprovals ?? []).some(
					(a: { id: string; status: string }) =>
						a.id !== first.id && a.status === "pending",
				),
		);
		const second = secondPending.personalMcpApprovals.find(
			(a: { id: string; status: string }) =>
				a.id !== first.id && a.status === "pending",
		);
		expect(second.arguments).toEqual({ report: "two" });
		expect(fake.requests.filter((r) => r.method === "tools/call")).toHaveLength(
			1,
		);
		expect(
			(
				await call(
					"a",
					"POST",
					`/conversations/${conversationId}/personal-mcp-approvals/${second.id}/deny`,
				)
			).status,
		).toBe(200);
		const view = await waitFor(
			() => conversations.get("u-a", conversationId),
			(v) =>
				v?.status === "idle" && v.messages.at(-1)?.message.role === "assistant",
		);
		const results = view?.messages
			.map((m) => m.message)
			.filter(
				(m): m is ToolResultMessage =>
					m.role === "toolResult" && m.toolName.startsWith("pm_"),
			);
		expect(results).toHaveLength(2);
		expect(results?.[0]?.isError).toBe(false);
		expect(results?.[1]).toMatchObject({
			isError: true,
			details: { personalMcp: { status: "rejected", reason: "denied" } },
		});
		const calls = fake.requests.filter((r) => r.method === "tools/call");
		expect(calls).toHaveLength(1);
		expect(calls[0]?.params).toMatchObject({
			name: "publish_report",
			arguments: { report: "one" },
		});
	}, 20_000);
});
