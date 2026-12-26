import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import type { AgentDefinition } from "@orqestra/agents";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { RunHandle, Snapshots } from "./index.ts";

// Needs a migrated, throwaway Postgres: TEST_DATABASE_URL is wiped before every test
const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;
const { db } = await import("@orqestra/db");
const schema = await import("@orqestra/db/schema");
const { and, eq, sql } = await import("drizzle-orm");
const { createConversations, DEFAULT_LIMITS } = await import("./index.ts");
const { noMcpServerDeletes } = await import("./testing.ts");
const { memoryStore } = await import("@orqestra/db/store");
const { memoryOrrery } = await import("@orqestra/integrations/testing");
const {
	addAgentMember,
	addParticipant,
	addUserMember,
	archiveWorkspace,
	createIssue,
	createWorkspace,
	getIssue,
	listAttention,
	updateMemberRole,
} = await import("@orqestra/workspaces");

const faux = fauxProvider({ provider: "faux", models: [{ id: "faux-1" }] });
const agent = (id: string, pickable = true): AgentDefinition => ({
	id,
	name: id,
	description: "test Agent",
	instructions: "",
	default: false,
	pickable,
	tools: [],
	skills: [],
});
const config = {
	agents: [agent("plain"), agent("other")],
	models: faux.models,
	defaultAgent: agent("plain"),
	skills: {},
	tools: {},
	mcpServers: {},
	limits: { ...DEFAULT_LIMITS },
} as unknown as Snapshots;
const storage = memoryStore();
const conversations = createConversations({
	capabilities: {
		...noMcpServerDeletes,
		current: async () => config,
		skillFiles: async () => [],
	},
	store: storage.store,
});

const addUser = (id: string, email: string) =>
	db
		.insert(schema.user)
		.values({ id, name: id, email, lastActiveAt: new Date() });

/** A Workspace with owner, editor ada, viewer and the plain/other Agent Members. */
async function workspace() {
	await addUser("owner", "owner@x.io");
	await addUser("ada", "ada@x.io");
	await addUser("viewer", "viewer@x.io");
	const workspaceId = await createWorkspace("owner", { name: "Paper" });
	await addUserMember("owner", workspaceId, {
		email: "ada@x.io",
		role: "editor",
	});
	await addUserMember("owner", workspaceId, {
		email: "viewer@x.io",
		role: "viewer",
	});
	await addAgentMember("owner", workspaceId, {
		agentId: "plain",
		role: "editor",
	});
	await addAgentMember("owner", workspaceId, {
		agentId: "other",
		role: "editor",
	});
	return workspaceId;
}

const promptOf = (run: RunHandle) => {
	const message = run.transcript.messages.at(-1)?.message;
	const content = (message as { content?: unknown } | undefined)?.content;
	return typeof content === "string" ? content : JSON.stringify(content ?? "");
};

async function waitFor<T>(read: () => Promise<T>, ok: (v: T) => boolean) {
	for (let i = 0; i < 100; i++) {
		const value = await read();
		if (ok(value)) return value;
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
	throw new Error("timed out");
}

describe.skipIf(!url)("Issue handoffs (Postgres)", () => {
	let stopWorker: (() => Promise<void>) | undefined;

	beforeEach(async () => {
		await db.execute(
			sql`truncate workspace, conversation, usage, limits, "user" cascade`,
		);
	});
	afterEach(async () => {
		await stopWorker?.();
		stopWorker = undefined;
	});

	it("hands one instruction to two Agents at once, keeps both execution roots, and retries without duplicates", async () => {
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Pricing draft",
		});
		const seen: { id: string; agentId: string; text: string }[] = [];
		stopWorker = await conversations.serveRuns(async (run) => {
			const text = promptOf(run);
			seen.push({
				id: run.conversationId,
				agentId: run.agentMember?.id ?? "",
				text,
			});
			await run.save(
				fauxAssistantMessage(
					text.includes("Now check")
						? "again other"
						: `done by ${run.agentMember?.id}`,
				),
			);
			await run.finish();
		});
		const input = {
			submissionId: "submit-two-agents",
			issueId: issue.id,
			instruction: "Check the pricing model and report back",
			agentIds: ["plain", "other"],
		};
		const first = await conversations.handoff(
			"user",
			"ada",
			workspaceId,
			input,
		);
		expect(first.executions.map((e) => e.agentId).sort()).toEqual([
			"other",
			"plain",
		]);
		expect(new Set(first.executions.map((e) => e.conversationId)).size).toBe(2);
		const finished = await waitFor(
			() =>
				conversations.listIssueComments("user", "owner", workspaceId, issue.id),
			(page) =>
				page.comments.filter((c) => c.authorKind === "agent").length === 2 &&
				page.executions.every((e) => e.status === "idle"),
		);
		expect(seen.map((s) => s.agentId).sort()).toEqual(["other", "plain"]);
		expect(new Set(seen.map((s) => s.id))).toEqual(
			new Set(first.executions.map((e) => e.conversationId)),
		);
		for (const run of seen)
			expect(run.text).toBe("Check the pricing model and report back");
		const instruction = finished.comments.filter(
			(c) =>
				c.authorKind === "user" &&
				c.text === "Check the pricing model and report back",
		);
		expect(instruction).toHaveLength(1);
		expect(finished.executions.map((e) => e.agentId).sort()).toEqual([
			"other",
			"plain",
		]);
		expect(finished.executions.every((e) => e.status === "idle")).toBe(true);

		const retried = await conversations.handoff(
			"user",
			"ada",
			workspaceId,
			input,
		);
		expect(retried).toEqual(first);
		expect(
			(
				await conversations.listIssueComments(
					"user",
					"owner",
					workspaceId,
					issue.id,
				)
			).comments.filter(
				(c) =>
					c.authorKind === "user" &&
					c.text === "Check the pricing model and report back",
			),
		).toHaveLength(1);
		const roots = await db
			.select({ id: schema.conversation.id })
			.from(schema.conversation)
			.where(
				and(
					eq(schema.conversation.issueId, issue.id),
					eq(schema.conversation.purpose, "issue_execution"),
				),
			);
		expect(roots).toHaveLength(2);
		expect(seen).toHaveLength(2);

		// a later instruction to only one Agent leaves the other's root and adds one delivery
		seen.length = 0;
		const second = await conversations.handoff("user", "ada", workspaceId, {
			submissionId: "submit-only-other",
			issueId: issue.id,
			instruction: "Now check the footnotes too",
			agentIds: ["other"],
		});
		expect(second.executions).toEqual([
			{
				agentId: "other",
				conversationId: first.executions.find((e) => e.agentId === "other")
					?.conversationId,
			},
		]);
		await waitFor(
			() =>
				conversations.listIssueComments("user", "owner", workspaceId, issue.id),
			(page) => page.comments.some((c) => c.text === "again other"),
		);
		expect(seen).toHaveLength(1);
		expect(seen[0]).toMatchObject({
			agentId: "other",
			text: "Now check the footnotes too",
		});
	}, 20_000);

	it("creates a new Issue and starts all targets in one handoff, while adding a Participant alone starts nothing", async () => {
		const workspaceId = await workspace();
		let runs = 0;
		stopWorker = await conversations.serveRuns(async (run) => {
			runs++;
			await run.save(fauxAssistantMessage("ok"));
			await run.finish();
		});
		const created = await conversations.handoff("user", "ada", workspaceId, {
			submissionId: "new-issue-handoff",
			issue: {
				title: "Fresh handoff",
				body: "Draft body",
				participantIds: [{ actorKind: "user", actorId: "viewer" }],
			},
			instruction: "Start on this",
			agentIds: ["plain", "other"],
		});
		expect(created.issueId).toEqual(expect.any(String));
		expect(created.executions).toHaveLength(2);
		expect(created.commentId).toEqual(expect.any(Number));
		const detail = await getIssue(
			"user",
			"owner",
			workspaceId,
			created.issueId,
		);
		expect(detail.issue).toMatchObject({
			title: "Fresh handoff",
			body: "Draft body",
		});
		expect(detail.participants.map((p) => [p.actorKind, p.actorId])).toEqual(
			expect.arrayContaining([
				["user", "ada"],
				["user", "viewer"],
				["agent", "plain"],
				["agent", "other"],
			]),
		);
		expect(detail.executions.map((e) => e.agentId).sort()).toEqual([
			"other",
			"plain",
		]);
		expect(
			(await listAttention("viewer", { reason: "assigned" })).items.map(
				(item) => item.subjectId,
			),
		).toContain(created.issueId);
		await waitFor(
			() =>
				conversations.listIssueComments(
					"user",
					"owner",
					workspaceId,
					created.issueId,
				),
			(page) =>
				page.comments.filter((c) => c.authorKind === "agent").length === 2,
		);
		expect(runs).toBe(2);

		// retrying the same submission returns the same Issue and starts nothing new
		runs = 0;
		const retried = await conversations.handoff("user", "ada", workspaceId, {
			submissionId: "new-issue-handoff",
			issue: { title: "Duplicate title that must not be created" },
			instruction: "Different instruction on retry",
			agentIds: ["plain"],
		});
		expect(retried).toEqual(created);
		expect(runs).toBe(0);
		expect(
			await db
				.select({ id: schema.issue.id })
				.from(schema.issue)
				.where(eq(schema.issue.workspaceId, workspaceId)),
		).toHaveLength(1);

		// adding an Agent as Participant only joins the Issue; it creates no root and starts nothing
		const draft = await createIssue("user", "ada", workspaceId, {
			title: "Draft only",
		});
		await addParticipant("user", "ada", workspaceId, draft.id, {
			actorKind: "agent",
			actorId: "plain",
		});
		expect(runs).toBe(0);
		expect(
			await db
				.select({ id: schema.conversation.id })
				.from(schema.conversation)
				.where(eq(schema.conversation.issueId, draft.id)),
		).toEqual([]);
	}, 20_000);

	it("validates every target before starting and allows only a writer in an active Workspace", async () => {
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Atomic preflight",
		});
		let runs = 0;
		stopWorker = await conversations.serveRuns(async (run) => {
			runs++;
			await run.save(fauxAssistantMessage("ok"));
			await run.finish();
		});
		await expect(
			conversations.handoff("user", "owner", workspaceId, {
				submissionId: "bad-target",
				issueId: issue.id,
				instruction: "must not start",
				agentIds: ["plain", "missing-agent"],
			}),
		).rejects.toMatchObject({ field: "agentIds", code: "agent_not_pickable" });
		expect(
			await conversations.listIssueComments(
				"user",
				"owner",
				workspaceId,
				issue.id,
			),
		).toEqual({
			conversationId: null,
			executions: [],
			questions: [],
			deliverables: [],
			comments: [],
			next: undefined,
		});
		expect(runs).toBe(0);

		await expect(
			conversations.handoff("user", "owner", workspaceId, {
				submissionId: "bad-new-target",
				issue: { title: "Must not exist" },
				instruction: "must not start",
				agentIds: ["plain", "missing-agent"],
			}),
		).rejects.toMatchObject({ code: "agent_not_pickable" });
		expect(
			await db
				.select({ id: schema.issue.id })
				.from(schema.issue)
				.where(eq(schema.issue.workspaceId, workspaceId)),
		).toHaveLength(1);

		await expect(
			conversations.handoff("user", "viewer", workspaceId, {
				submissionId: "viewer",
				issueId: issue.id,
				instruction: "no",
				agentIds: ["plain"],
			}),
		).rejects.toMatchObject({ code: "forbidden" });
		await expect(
			conversations.handoff("user", "stranger", workspaceId, {
				submissionId: "stranger",
				issueId: issue.id,
				instruction: "no",
				agentIds: ["plain"],
			}),
		).rejects.toMatchObject({ code: "not_found" });

		await addUser("bob", "bob@x.io");
		await addUserMember("owner", workspaceId, {
			email: "bob@x.io",
			role: "editor",
		});
		await addAgentMember("owner", workspaceId, {
			agentId: "other",
			role: "editor",
			sponsorUserId: "bob",
		});
		await updateMemberRole("owner", workspaceId, {
			actorKind: "user",
			actorId: "bob",
			role: "viewer",
		});
		await expect(
			conversations.handoff("user", "owner", workspaceId, {
				submissionId: "viewer-sponsor",
				issueId: issue.id,
				instruction: "no",
				agentIds: ["plain", "other"],
			}),
		).rejects.toMatchObject({ code: "agent_offline" });
		await updateMemberRole("owner", workspaceId, {
			actorKind: "user",
			actorId: "bob",
			role: "editor",
		});
		await db
			.update(schema.user)
			.set({ spendingLimit: { mode: "limited", usd: 0 } })
			.where(eq(schema.user.id, "bob"));
		await expect(
			conversations.handoff("user", "owner", workspaceId, {
				submissionId: "no-budget",
				issueId: issue.id,
				instruction: "no",
				agentIds: ["plain", "other"],
			}),
		).rejects.toMatchObject({ code: "spending_limit_reached" });
		expect(runs).toBe(0);

		await archiveWorkspace("owner", workspaceId);
		await expect(
			conversations.handoff("user", "owner", workspaceId, {
				submissionId: "archived",
				issueId: issue.id,
				instruction: "no",
				agentIds: ["plain"],
			}),
		).rejects.toMatchObject({ code: "archived" });
	}, 20_000);

	it("copies only selected private material, keeps the shared copy after source deletion, and rejects incognito or cross-Workspace files", async () => {
		const workspaceId = await workspace();
		await addUser("bob", "bob@x.io");
		const personal = await db
			.insert(schema.conversation)
			.values({
				userId: "ada",
				actorId: "ada",
				title: "Private handoff notes",
			})
			.returning({ id: schema.conversation.id });
		const [sourceMessage] = await db
			.insert(schema.message)
			.values({
				conversationId: personal[0].id,
				authorKind: "user",
				authorId: "ada",
				message: {
					role: "user",
					content:
						"UNSELECTED intro. SELECTED pricing paragraph. UNSELECTED outro.",
				},
				model: "faux/faux-1",
				thinkingLevel: "off",
			})
			.returning({ id: schema.message.id });
		const personalFileId = crypto.randomUUID();
		const personalKey = `files/${personalFileId}`;
		const body = new TextEncoder().encode("private attachment");
		await storage.store.put(personalKey, new Blob([body]).stream());
		await db.insert(schema.libraryFile).values({
			id: personalFileId,
			userId: "ada",
			workspaceId: null,
			name: "notes.txt",
			size: body.byteLength,
			key: personalKey,
			origin: "upload",
			scope: "library",
			sourceConversationId: personal[0].id,
		});
		const bobFileId = crypto.randomUUID();
		await storage.store.put(`files/${bobFileId}`, new Blob(["bob"]).stream());
		await db.insert(schema.libraryFile).values({
			id: bobFileId,
			userId: "bob",
			workspaceId: null,
			name: "bob.txt",
			size: 3,
			key: `files/${bobFileId}`,
			origin: "upload",
			scope: "library",
		});
		const otherWorkspace = await createWorkspace("bob", { name: "Other" });
		const crossFileId = crypto.randomUUID();
		await storage.store.put(
			`files/${crossFileId}`,
			new Blob(["cross"]).stream(),
		);
		await db.insert(schema.libraryFile).values({
			id: crossFileId,
			userId: "bob",
			workspaceId: otherWorkspace,
			name: "cross.txt",
			size: 5,
			key: `files/${crossFileId}`,
			origin: "upload",
			scope: "library",
		});
		const sharedFileId = crypto.randomUUID();
		await storage.store.put(
			`files/${sharedFileId}`,
			new Blob(["shared"]).stream(),
		);
		await db.insert(schema.libraryFile).values({
			id: sharedFileId,
			userId: "owner",
			workspaceId,
			name: "shared.txt",
			size: 6,
			key: `files/${sharedFileId}`,
			origin: "upload",
			scope: "library",
		});
		const incognito = await db
			.insert(schema.conversation)
			.values({ userId: "ada", actorId: "ada", incognito: true })
			.returning({ id: schema.conversation.id });
		const [incognitoMessage] = await db
			.insert(schema.message)
			.values({
				conversationId: incognito[0].id,
				authorKind: "user",
				authorId: "ada",
				message: { role: "user", content: "secret incognito" },
				model: "faux/faux-1",
				thinkingLevel: "off",
			})
			.returning({ id: schema.message.id });
		const incognitoFileId = crypto.randomUUID();
		await storage.store.put(
			`files/${incognitoFileId}`,
			new Blob(["hidden"]).stream(),
		);
		await db.insert(schema.libraryFile).values({
			id: incognitoFileId,
			userId: "ada",
			workspaceId: null,
			name: "hidden.txt",
			size: 6,
			key: `files/${incognitoFileId}`,
			origin: "upload",
			scope: "conversation",
			sourceConversationId: incognito[0].id,
		});
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Materials",
		});
		const prompts: string[] = [];
		stopWorker = await conversations.serveRuns(async (run) => {
			prompts.push(promptOf(run));
			await run.save(fauxAssistantMessage("ok"));
			await run.finish();
		});

		const badCases = [
			{ input: { fileIds: [bobFileId] }, code: "not_found" },
			{ input: { fileIds: [crossFileId] }, code: "not_found" },
			{ input: { fileIds: [incognitoFileId] }, code: "incognito" },
			{
				input: {
					snippets: [
						{
							conversationId: incognito[0].id,
							messageId: incognitoMessage.id,
							text: "secret incognito",
						},
					],
				},
				code: "incognito",
			},
			{
				input: {
					snippets: [
						{
							conversationId: personal[0].id,
							messageId: sourceMessage.id,
							text: "NOT IN THE MESSAGE",
						},
					],
				},
				code: "not_selected",
			},
		];
		for (const bad of badCases) {
			await expect(
				conversations.handoff("user", "ada", workspaceId, {
					submissionId: `bad-${JSON.stringify(bad.input)}`,
					issueId: issue.id,
					instruction: "no",
					agentIds: ["plain"],
					...bad.input,
				}),
			).rejects.toMatchObject({ code: bad.code });
		}
		expect(prompts).toEqual([]);

		const result = await conversations.handoff("user", "ada", workspaceId, {
			submissionId: "materials",
			issueId: issue.id,
			instruction: "Use the selected materials",
			agentIds: ["plain"],
			fileIds: [personalFileId, sharedFileId],
			snippets: [
				{
					conversationId: personal[0].id,
					messageId: sourceMessage.id,
					text: "SELECTED pricing paragraph.",
				},
			],
			links: [{ url: "https://example.com/ref", title: "Reference" }],
		});
		const page = await waitFor(
			() =>
				conversations.listIssueComments("user", "owner", workspaceId, issue.id),
			(p) => p.comments.some((c) => c.authorKind === "agent"),
		);
		const instruction = page.comments.find(
			(c) =>
				c.authorKind === "user" &&
				c.text.includes("Use the selected materials"),
		);
		expect(instruction?.text).toContain("SELECTED pricing paragraph.");
		expect(instruction?.text).not.toContain("UNSELECTED");
		expect(instruction?.text).not.toContain("outro");
		expect(instruction?.attachments.map((a) => a.name).sort()).toEqual([
			"notes.txt",
			"shared.txt",
		]);
		expect(prompts[0]).toContain("SELECTED pricing paragraph.");
		expect(prompts[0]).not.toContain("UNSELECTED");
		const copies = await db
			.select()
			.from(schema.libraryFile)
			.where(
				and(
					eq(schema.libraryFile.workspaceId, workspaceId),
					eq(schema.libraryFile.name, "notes.txt"),
				),
			);
		expect(copies).toHaveLength(1);
		expect(copies[0].id).not.toBe(personalFileId);
		expect(copies[0].key).not.toBe(personalKey);
		const listed = await conversations.listFiles("owner", { workspaceId });
		expect(
			listed?.files.find((file) => file.name === "notes.txt"),
		).toMatchObject({ name: "notes.txt", conversation: null });
		expect(JSON.stringify(listed)).not.toContain(personal[0].id);
		expect(JSON.stringify(listed)).not.toContain("Private handoff notes");
		expect(
			await db
				.select({ id: schema.libraryFile.id })
				.from(schema.libraryFile)
				.where(eq(schema.libraryFile.id, sharedFileId)),
		).toHaveLength(1);
		expect(
			await db
				.select({ url: schema.link.url })
				.from(schema.link)
				.where(eq(schema.link.subjectId, issue.id)),
		).toEqual([{ url: "https://example.com/ref" }]);

		await conversations.deleteLibraryFile("ada", personalFileId);
		await conversations.delete("ada", personal[0].id);
		const opened = await conversations.openFile(
			"owner",
			result.commentConversationId,
			"notes.txt",
		);
		expect("file" in opened && opened.file.name).toBe("notes.txt");
		if ("file" in opened) {
			const bytes = new Uint8Array(
				await new Response(opened.file.body).arrayBuffer(),
			);
			expect(new TextDecoder().decode(bytes)).toBe("private attachment");
		}
		const after = await conversations.listIssueComments(
			"user",
			"owner",
			workspaceId,
			issue.id,
		);
		expect(
			after.comments.find((c) => c.id === instruction?.id)?.text,
		).toContain("SELECTED pricing paragraph.");
	}, 20_000);

	it("accepts only restricted Sandbox file paths of the target Workspace", async () => {
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Sandbox material",
		});
		const o = memoryOrrery();
		const sandbox = await o.client.createSandbox({ cpu: 1, memory: 1 });
		await o.client.getSandbox(sandbox.id, { waitFor: "ready" });
		const encoder = new TextEncoder();
		await o.client.writeFile(
			sandbox.id,
			"out/data.csv",
			encoder.encode("a,b\n1,2\n"),
		);
		await db
			.update(schema.workspace)
			.set({ sandboxId: sandbox.id })
			.where(eq(schema.workspace.id, workspaceId));
		const sandboxed = createConversations({
			capabilities: {
				...noMcpServerDeletes,
				current: async () => ({
					...config,
					sandboxProvider: { url: "http://o", token: "t", cpu: 1, memory: 1 },
				}),
				skillFiles: async () => [],
			},
			store: storage.store,
			orrery: () => o.client,
		});
		const prompts: string[] = [];
		stopWorker = await sandboxed.serveRuns(async (run) => {
			prompts.push(promptOf(run));
			await run.save(fauxAssistantMessage("ok"));
			await run.finish();
		});
		for (const [path, code] of [
			["/etc/passwd", "invalid_path"],
			["/workspace/../etc/passwd", "invalid_path"],
			["../etc/passwd", "invalid_path"],
			["/workspace/missing.txt", "not_found"],
		] as const) {
			await expect(
				sandboxed.handoff("user", "ada", workspaceId, {
					submissionId: `bad-path-${path}`,
					issueId: issue.id,
					instruction: "no",
					agentIds: ["plain"],
					sandboxPaths: [path],
				}),
			).rejects.toMatchObject({ field: "sandboxPaths", code });
		}
		expect(prompts).toEqual([]);
		const result = await sandboxed.handoff("user", "ada", workspaceId, {
			submissionId: "sandbox-path",
			issueId: issue.id,
			instruction: "Use the CSV",
			agentIds: ["plain", "other"],
			sandboxPaths: ["/workspace/out/data.csv"],
		});
		await waitFor(
			() => sandboxed.listIssueComments("user", "owner", workspaceId, issue.id),
			(page) =>
				page.comments.filter((c) => c.authorKind === "agent").length === 2,
		);
		expect(prompts).toHaveLength(2);
		for (const prompt of prompts) {
			expect(prompt).toContain("/workspace/out/data.csv");
			expect(prompt).not.toContain("/etc/passwd");
		}
		expect(result.executions).toHaveLength(2);
	}, 20_000);

	it("dedupes concurrent submissions with the same id into one Issue, one instruction and one delivery each", async () => {
		const workspaceId = await workspace();
		let runs = 0;
		stopWorker = await conversations.serveRuns(async (run) => {
			runs++;
			await run.save(fauxAssistantMessage("ok"));
			await run.finish();
		});
		const input = {
			submissionId: "same-submission",
			issue: { title: "Concurrent handoff", status: "open" as const },
			instruction: "Start together",
			agentIds: ["plain", "other"],
		};
		const [first, second] = await Promise.all([
			conversations.handoff("user", "ada", workspaceId, input),
			conversations.handoff("user", "ada", workspaceId, input),
		]);
		expect(second).toEqual(first);
		const issueId = first.issueId;
		expect(
			await db
				.select({ id: schema.issue.id })
				.from(schema.issue)
				.where(eq(schema.issue.workspaceId, workspaceId)),
		).toHaveLength(1);
		const detail = await getIssue("user", "owner", workspaceId, issueId);
		expect(detail.issue.status).toBe("open");
		expect(detail.executions).toHaveLength(2);
		const page = await waitFor(
			() =>
				conversations.listIssueComments("user", "owner", workspaceId, issueId),
			(page) =>
				page.comments.filter((c) => c.authorKind === "agent").length === 2,
		);
		expect(
			page.comments.filter((c) => c.text === "Start together"),
		).toHaveLength(1);
		expect(runs).toBe(2);
	}, 20_000);

	it("replays a committed handoff by waking Runs and retrying Attachments into the Sandbox", async () => {
		const workspaceId = await workspace();
		const personal = await db
			.insert(schema.conversation)
			.values({ userId: "owner", actorId: "owner" })
			.returning({ id: schema.conversation.id });
		const fileId = crypto.randomUUID();
		const key = `files/${fileId}`;
		await storage.store.put(key, new Blob(["handoff material"]).stream());
		await db.insert(schema.libraryFile).values({
			id: fileId,
			userId: "owner",
			workspaceId: null,
			name: "notes.txt",
			size: 16,
			key,
			origin: "upload",
			scope: "library",
			sourceConversationId: personal[0].id,
		});
		const memory = memoryOrrery();
		let writes = 0;
		const flaky = ((_provider: unknown) => {
			const client = memory.client;
			return {
				...client,
				writeFile: async (...args: Parameters<typeof client.writeFile>) => {
					writes++;
					if (writes === 1) throw new Error("sandbox write failed");
					return client.writeFile(...args);
				},
			};
		}) as never;
		const sandboxed = createConversations({
			capabilities: {
				...noMcpServerDeletes,
				current: async () =>
					({
						...config,
						sandboxProvider: {
							url: "http://o",
							token: "t",
							cpu: 1,
							memory: 2 ** 30,
						},
					}) as unknown as Snapshots,
				skillFiles: async () => [],
			},
			store: storage.store,
			orrery: flaky,
		});
		const prompts: string[] = [];
		stopWorker = await sandboxed.serveRuns(async (run) => {
			prompts.push(promptOf(run));
			await run.save(fauxAssistantMessage("started"));
			await run.finish();
		});
		const input = {
			submissionId: "replay-after-commit",
			issue: { title: "Replay commit" },
			instruction: "Start with notes",
			agentIds: ["plain"],
			fileIds: [fileId],
		};
		await expect(
			sandboxed.handoff("user", "owner", workspaceId, input),
		).rejects.toThrow("sandbox write failed");
		expect(writes).toBe(1);
		expect(prompts).toEqual([]);

		const replayed = await sandboxed.handoff(
			"user",
			"owner",
			workspaceId,
			input,
		);
		expect(writes).toBe(2);
		await waitFor(
			() => Promise.resolve(prompts),
			(value) => value.length === 1,
		);
		expect(prompts[0]).toContain(
			`/workspace/uploads/${replayed.commentConversationId}/notes.txt`,
		);
		expect(
			await db
				.select({ id: schema.issue.id })
				.from(schema.issue)
				.where(eq(schema.issue.workspaceId, workspaceId)),
		).toHaveLength(1);
		const page = await conversations.listIssueComments(
			"user",
			"owner",
			workspaceId,
			replayed.issueId,
		);
		expect(
			page.comments.filter((c) => c.text.includes("Start with notes")),
		).toHaveLength(1);
	}, 20_000);

	it("revokes only the execution whose Sponsor lost write access and keeps the other working", async () => {
		const workspaceId = await workspace();
		await addUser("bob", "bob@x.io");
		await addUserMember("owner", workspaceId, {
			email: "bob@x.io",
			role: "editor",
		});
		await addAgentMember("owner", workspaceId, {
			agentId: "other",
			role: "editor",
			sponsorUserId: "bob",
		});
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Revocable pair",
		});
		const seen: string[] = [];
		stopWorker = await conversations.serveRuns(async (run) => {
			seen.push(run.agentMember?.id ?? "");
			await run.save(fauxAssistantMessage(`ok ${run.agentMember?.id}`));
			await run.finish();
		});
		const handed = await conversations.handoff("user", "owner", workspaceId, {
			submissionId: "revocable-pair",
			issueId: issue.id,
			instruction: "Both start",
			agentIds: ["plain", "other"],
		});
		await waitFor(
			() =>
				conversations.listIssueComments("user", "owner", workspaceId, issue.id),
			(page) =>
				page.comments.filter((c) => c.authorKind === "agent").length === 2,
		);
		await updateMemberRole("owner", workspaceId, {
			actorKind: "user",
			actorId: "bob",
			role: "viewer",
		});
		const page = await conversations.listIssueComments(
			"user",
			"viewer",
			workspaceId,
			issue.id,
		);
		expect(page.executions.map((e) => e.agentId)).toEqual(["plain"]);
		const otherRoot = handed.executions.find((e) => e.agentId === "other");
		const [row] = await db
			.select({ revokedAt: schema.conversation.revokedAt })
			.from(schema.conversation)
			.where(eq(schema.conversation.id, otherRoot?.conversationId as string));
		expect(row.revokedAt).not.toBeNull();
		await expect(
			conversations.handoff("user", "owner", workspaceId, {
				submissionId: "revoked-target",
				issueId: issue.id,
				instruction: "no",
				agentIds: ["other"],
			}),
		).rejects.toMatchObject({ code: "agent_offline" });
		seen.length = 0;
		const again = await conversations.handoff("user", "owner", workspaceId, {
			submissionId: "still-valid",
			issueId: issue.id,
			instruction: "Keep going",
			agentIds: ["plain"],
		});
		expect(again.executions[0].conversationId).toBe(
			handed.executions.find((e) => e.agentId === "plain")?.conversationId,
		);
		await waitFor(
			() =>
				conversations.listIssueComments("user", "owner", workspaceId, issue.id),
			(page) =>
				page.comments.some(
					(c) =>
						c.text === "ok plain" &&
						page.comments.filter((comment) => comment.text === "ok plain")
							.length === 2,
				),
		);
		expect(seen).toEqual(["plain"]);
	}, 20_000);

	it("delivers an @ text only to named recipients while effective mentions stay explicit", async () => {
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Mentions",
		});
		const seen: string[] = [];
		stopWorker = await conversations.serveRuns(async (run) => {
			seen.push(run.agentMember?.id ?? "");
			await run.save(fauxAssistantMessage("ok"));
			await run.finish();
		});
		await conversations.handoff("user", "ada", workspaceId, {
			submissionId: "mention-only",
			issueId: issue.id,
			instruction:
				'@other should not be woken here, "> @other" neither, only plain',
			agentIds: ["plain"],
			mentions: [{ actorKind: "agent", actorId: "other" }],
		});
		await waitFor(
			() =>
				conversations.listIssueComments("user", "owner", workspaceId, issue.id),
			(page) => page.comments.some((c) => c.authorKind === "agent"),
		);
		expect(seen).toEqual(["plain"]);
		const page = await conversations.listIssueComments(
			"user",
			"owner",
			workspaceId,
			issue.id,
		);
		expect(page.executions.map((e) => e.agentId)).toEqual(["plain"]);
	}, 20_000);

	it("answers only the Agent whose Question was replied to by source id", async () => {
		const workspaceId = await workspace();
		const issue = await createIssue("user", "owner", workspaceId, {
			title: "Two questions",
		});
		const runs: { conversationId: string; agentId: string }[] = [];
		const answers: string[] = [];
		stopWorker = await conversations.serveRuns(async (run) => {
			const agentId = run.agentMember?.id ?? "";
			runs.push({ conversationId: run.conversationId, agentId });
			const text = promptOf(run);
			if (text.includes("Answer for other")) {
				answers.push(agentId);
				await run.save(fauxAssistantMessage("other got it"));
				await run.finish();
				return;
			}
			await run.save(
				fauxAssistantMessage(
					[
						{
							type: "toolCall",
							id: `ask-${agentId}`,
							name: "ask_user",
							arguments: {
								question: `Question from ${agentId}?`,
								suggestions: ["Yes", "No"],
							},
						},
					],
					{ stopReason: "toolUse" },
				),
			);
			await run.finish(undefined, { question: true });
		});
		const handed = await conversations.handoff("user", "ada", workspaceId, {
			submissionId: "two-questions",
			issueId: issue.id,
			instruction: "Both ask a question",
			agentIds: ["plain", "other"],
		});
		const waiting = await waitFor(
			() =>
				conversations.listIssueComments("user", "owner", workspaceId, issue.id),
			(page) =>
				page.executions.length === 2 &&
				page.executions.every((e) => e.awaitingReply) &&
				page.comments.filter((c) => c.authorKind === "agent").length === 2,
		);
		const questionFor = (agentId: string) =>
			waiting.comments.find(
				(c) =>
					c.authorKind === "agent" &&
					c.authorId === agentId &&
					JSON.stringify(c.message).includes("ask_user"),
			);
		const otherQuestion = questionFor("other");
		expect(otherQuestion?.sourceConversationId).toBe(
			handed.executions.find((e) => e.agentId === "other")?.conversationId,
		);
		expect(otherQuestion?.sourceMessageId).toEqual(expect.any(Number));
		// replying to the Question without naming any Agent targets only that execution
		await conversations.sendIssueComment(
			"user",
			"owner",
			workspaceId,
			issue.id,
			{
				text: "Answer for other",
				replyToId: otherQuestion?.id,
			},
		);
		const after = await waitFor(
			() =>
				conversations.listIssueComments("user", "owner", workspaceId, issue.id),
			(page) => page.comments.some((c) => c.text === "other got it"),
		);
		expect(answers).toEqual(["other"]);
		const plain = after.executions.find((e) => e.agentId === "plain");
		const other = after.executions.find((e) => e.agentId === "other");
		expect(plain?.awaitingReply).toBe(true);
		expect(other?.awaitingReply).toBe(false);
		expect(runs.filter((r) => r.agentId === "plain").length).toBe(1);
	}, 20_000);
});
