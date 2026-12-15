import {
	createModels,
	fauxAssistantMessage,
	fauxProvider,
} from "@earendil-works/pi-ai";
import type { AgentDefinition } from "@orqestra/agents";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { RunHandle, Snapshots } from "./index.ts";

// Needs a migrated, throwaway Postgres: TEST_DATABASE_URL is wiped before every test
const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;
const { db } = await import("@orqestra/db");
const schema = await import("@orqestra/db/schema");
const { and, eq } = await import("drizzle-orm");
const { createConversations, DEFAULT_LIMITS, MAX_QUOTED_BYTES } = await import(
	"./index.ts"
);
const { noMcpServerDeletes } = await import("./testing.ts");
const { memoryStore } = await import("@orqestra/db/store");
const {
	addAgentMember,
	addUserMember,
	createIssue,
	createProject,
	removeMember,
	updateProject,
	updateProjectAgentConfig,
} = await import("@orqestra/projects");

const faux = fauxProvider({ provider: "faux", models: [{ id: "faux-1" }] });
const piModels = createModels();
piModels.setProvider(faux.provider);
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
const plain = { ...agent("plain"), skills: ["pdf", "doc"] };
const config = {
	agents: [plain, agent("other"), agent("retired", false)],
	models: faux.models,
	streamSimple: piModels.streamSimple.bind(piModels),
	defaultAgent: plain,
	skills: {
		pdf: { versionId: 1, description: "PDFs", disableModelInvocation: false },
		doc: { versionId: 2, description: "Docs", disableModelInvocation: false },
	},
	sandboxProvider: { url: "http://o", token: "t", cpu: 2, memory: 2 ** 31 },
	tools: {},
	mcpServers: {},
	limits: { ...DEFAULT_LIMITS },
} as unknown as Snapshots;

const store = memoryStore();
const conversations = createConversations({
	capabilities: {
		...noMcpServerDeletes,
		current: async () => config,
		skillFiles: async (versionId, path) =>
			[
				{
					path: "SKILL.md",
					content: new TextEncoder().encode(
						versionId === 1
							? "---\nname: pdf\n---\nPDF steps."
							: "---\nname: doc\n---\nDoc steps.",
					),
				},
			].filter((file) => path === undefined || file.path === path),
	},
	store: store.store,
});

/** A User who has signed in at least once, as the email lookup reads them. */
const addUser = (id: string, email: string) =>
	db
		.insert(schema.user)
		.values({ id, name: id, email, lastActiveAt: new Date() });

/** A Project owned by `owner`, with editor `ada`, Viewer `viewer`, and the `plain`/`other` Agent Members. */
async function project() {
	await addUser("owner", "owner@x.io");
	await addUser("ada", "ada@x.io");
	await addUser("viewer", "viewer@x.io");
	const projectId = await createProject("owner", { name: "Paper" });
	await addUserMember("owner", projectId, {
		email: "ada@x.io",
		role: "editor",
	});
	await addUserMember("owner", projectId, {
		email: "viewer@x.io",
		role: "viewer",
	});
	await addAgentMember("owner", projectId, {
		agentId: "plain",
		role: "editor",
	});
	await addAgentMember("owner", projectId, {
		agentId: "other",
		role: "editor",
	});
	return projectId;
}

/** A library File of the Project, its bytes in the in-memory store. */
async function libraryFile(projectId: string, name: string, body: Uint8Array) {
	const key = `files/${crypto.randomUUID()}`;
	store.objects.set(key, Uint8Array.from(body));
	const [file] = await db
		.insert(schema.libraryFile)
		.values({
			userId: "owner",
			projectId,
			name,
			size: body.byteLength,
			key,
			origin: "upload",
			scope: "library",
		})
		.returning({ id: schema.libraryFile.id });
	return file;
}

async function waitFor<T>(read: () => Promise<T>, ok: (value: T) => boolean) {
	for (let i = 0; i < 100; i++) {
		const value = await read();
		if (ok(value)) return value;
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
	throw new Error("timed out");
}

/** The User's text, the first content part of a message a reference block may follow. */
const userText = (message: unknown) => {
	const content = (message as { content?: unknown }).content;
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return String((content[0] as { text?: unknown })?.text ?? "");
};

const idle = (count: number) => (view: { messages: unknown[] } | undefined) =>
	view?.messages.length === count;

describe.skipIf(!url)("Private project conversations (Postgres)", () => {
	let stopWorker: (() => Promise<void>) | undefined;

	beforeEach(async () => {
		await db.execute(
			`truncate project, conversation, usage, limits, "user" cascade`,
		);
		store.objects.clear();
	});
	afterEach(async () => {
		await stopWorker?.();
		stopWorker = undefined;
	});

	it("creates many private conversations per User and lists only the caller's", async () => {
		const projectId = await project();
		const first = await conversations.createProjectConversation(
			"ada",
			projectId,
			{
				agentId: "plain",
			},
		);
		const second = await conversations.createProjectConversation(
			"ada",
			projectId,
			{ agentId: "other" },
		);
		expect(second.id).not.toBe(first.id);

		const rows = await db
			.select()
			.from(schema.conversation)
			.where(eq(schema.conversation.contextProjectId, projectId));
		expect(rows).toHaveLength(2);
		for (const row of rows)
			expect(row).toMatchObject({
				projectId: null,
				issueId: null,
				userId: "ada",
				actorId: "ada",
			});

		const listed = await conversations.listProjectConversations(
			"ada",
			projectId,
		);
		expect(listed.map((c) => c.id)).toEqual([second.id, first.id]);
		expect(listed[0]).toMatchObject({
			title: null,
			agentId: "other",
			agent: { id: "other", name: "other" },
			unread: false,
			unreadCount: 0,
		});
		// the Owner, an Admin included in the rule, sees none of them
		expect(
			await conversations.listProjectConversations("owner", projectId),
		).toEqual([]);

		// a Viewer may keep their private chat too, and sees only their own
		const viewers = await conversations.createProjectConversation(
			"viewer",
			projectId,
			{ agentId: "plain" },
		);
		expect(
			(await conversations.listProjectConversations("viewer", projectId)).map(
				(c) => c.id,
			),
		).toEqual([viewers.id]);
		expect(
			(await conversations.listProjectConversations("ada", projectId)).map(
				(c) => c.id,
			),
		).toEqual([second.id, first.id]);

		// a non-Member reads as missing
		await expect(
			conversations.listProjectConversations("stranger", projectId),
		).rejects.toMatchObject({ code: "not_found" });
		await expect(
			conversations.createProjectConversation("stranger", projectId, {
				agentId: "plain",
			}),
		).rejects.toMatchObject({ code: "not_found" });
	});

	it("refuses an Agent that is not a pickable Project Agent Member", async () => {
		const projectId = await project();
		for (const agentId of ["retired", "ghost"])
			await expect(
				conversations.createProjectConversation("ada", projectId, { agentId }),
			).rejects.toMatchObject({ code: "agent_not_pickable" });
	});

	it("injects the Project Brief, keeps personal Memory and Recall off, and writes no Project Activity or Usage", async () => {
		const projectId = await project();
		await updateProject("owner", projectId, { brief: "The shared Brief" });
		const seen: RunHandle[] = [];
		stopWorker = await conversations.serveRuns(async (run) => {
			seen.push(run);
			faux.setResponses([fauxAssistantMessage("counted")]);
			const stream = await run.streamSimple("step")(faux.getModel(), {
				messages: [{ role: "user", content: "hi", timestamp: 0 }],
			});
			await stream.result();
			await run.save(fauxAssistantMessage("ok"));
			await run.finish();
		});
		const { id } = await conversations.createProjectConversation(
			"ada",
			projectId,
			{ agentId: "plain" },
		);
		await conversations.send("ada", { conversationId: id, text: "hi" });
		await waitFor(() => conversations.get("ada", id), idle(2));

		expect(seen).toHaveLength(1);
		expect(seen[0].project).toMatchObject({
			id: projectId,
			name: "Paper",
			brief: "The shared Brief",
		});
		expect(seen[0].memory).toBeUndefined();
		expect(await seen[0].recall.search("hi")).toEqual([]);
		// no Issue comment Conversation or Project Activity
		expect(seen[0].thread).toBeUndefined();
		// personal Unread/Alert: the Conversation's actor is the User who wrote
		expect(seen[0].userId).toBe("ada");

		const events = await db
			.select()
			.from(schema.projectEvent)
			.where(
				and(
					eq(schema.projectEvent.projectId, projectId),
					eq(schema.projectEvent.kind, "run_started"),
				),
			);
		expect(events).toEqual([]);
		const usage = await db.select().from(schema.usage);
		expect(usage).toHaveLength(1);
		expect(usage[0].projectId).toBeNull();
	}, 15_000);

	it("puts the Agent Member's Project config on a private Project Conversation's Run", async () => {
		const projectId = await project();
		const definition = {
			name: "plain",
			description: "test Agent",
			instructions: "",
			pickable: true,
			default: false,
			skills: ["pdf", "doc"],
		};
		await db
			.insert(schema.agent)
			.values({ id: "plain", definition })
			.onConflictDoUpdate({ target: schema.agent.id, set: { definition } });
		await updateProjectAgentConfig("owner", projectId, "plain", {
			guidance: "Private guidance.",
			runMode: "auto_until_review",
			allowedSkillIds: ["doc"],
		});
		const seen: {
			guidance?: string;
			runMode?: string;
			skills: string[];
		}[] = [];
		stopWorker = await conversations.serveRuns(async (run) => {
			seen.push({
				guidance: run.project?.guidance,
				runMode: run.project?.runMode,
				skills: run.turn.agent.skills,
			});
			await run.save(fauxAssistantMessage("ok"));
			await run.finish();
		});
		const { id } = await conversations.createProjectConversation(
			"ada",
			projectId,
			{ agentId: "plain" },
		);
		await conversations.send("ada", { conversationId: id, text: "hi" });
		await waitFor(() => conversations.get("ada", id), idle(2));

		expect(seen).toEqual([
			{
				guidance: "Private guidance.",
				runMode: "auto_until_review",
				skills: ["doc"],
			},
		]);
	});

	it("refuses a /skill the Project Agent Config excludes before expanding it, while personal Conversations keep the Definition's Skills", async () => {
		const projectId = await project();
		const definition = {
			name: "plain",
			description: "test Agent",
			instructions: "",
			pickable: true,
			default: false,
			skills: ["pdf", "doc"],
		};
		await db
			.insert(schema.agent)
			.values({ id: "plain", definition })
			.onConflictDoUpdate({ target: schema.agent.id, set: { definition } });
		await updateProjectAgentConfig("owner", projectId, "plain", {
			allowedSkillIds: ["doc"],
		});
		stopWorker = await conversations.serveRuns(async (run) => {
			await run.save(fauxAssistantMessage("ok"));
			await run.finish();
		});
		const { id } = await conversations.createProjectConversation(
			"ada",
			projectId,
			{ agentId: "plain" },
		);
		await expect(
			conversations.send("ada", {
				conversationId: id,
				text: "/skill:pdf do it",
			}),
		).rejects.toThrow("This Skill is unavailable");
		expect((await conversations.get("ada", id))?.messages).toEqual([]);

		await conversations.send("ada", {
			conversationId: id,
			text: "/skill:doc do it",
		});
		await waitFor(() => conversations.get("ada", id), idle(2));
		const [projectQuestion] =
			(await conversations.get("ada", id))?.messages ?? [];
		expect(userText(projectQuestion.message)).toBe(
			'<skill name="doc" location="/workspace/.skills/doc/SKILL.md">\nReferences are relative to /workspace/.skills/doc.\n\nDoc steps.\n</skill>\n\ndo it',
		);

		// a personal Conversation keeps the Agent Definition's full Skills
		const personal = await conversations.send("ada", {
			agentId: "plain",
			text: "/skill:pdf do it",
		});
		await waitFor(() => conversations.get("ada", personal), idle(2));
		const [personalQuestion] =
			(await conversations.get("ada", personal))?.messages ?? [];
		expect(userText(personalQuestion.message)).toBe(
			'<skill name="pdf" location="/workspace/.skills/pdf/SKILL.md">\nReferences are relative to /workspace/.skills/pdf.\n\nPDF steps.\n</skill>\n\ndo it',
		);
	});

	it("injects referenced Issues and Files and records the reference rows", async () => {
		const projectId = await project();
		const issue = await createIssue("user", "owner", projectId, {
			title: "Discuss the brief",
			body: "The body of the Issue",
		});
		const notes = await libraryFile(
			projectId,
			"notes.txt",
			new TextEncoder().encode("file content"),
		);
		const binary = await libraryFile(
			projectId,
			"data.bin",
			new Uint8Array([0, 1, 2]),
		);
		const { id } = await conversations.createProjectConversation(
			"ada",
			projectId,
			{ agentId: "plain" },
		);
		await conversations.send("ada", {
			conversationId: id,
			text: "look at these",
			references: {
				issueIds: [issue.id],
				fileIds: [notes.id, binary.id],
			},
		});

		const view = await conversations.get("ada", id);
		const message = view?.messages.find(
			(m) => (m.message as { role: string }).role === "user",
		);
		if (!message) throw new Error("no user message");
		const parts = (
			message.message as { content: { type: string; text: string }[] }
		).content;
		const block = parts.map((p) => p.text).join("\n");
		expect(block).toContain("<references>");
		expect(block).toContain("Discuss the brief");
		expect(block).toContain("The body of the Issue");
		expect(block).toContain("Todo");
		expect(block).toContain("file content");
		expect(block).toContain("data.bin");
		expect((message.message as { references?: unknown }).references).toEqual([
			{ subjectKind: "issue", subjectId: issue.id, title: "Discuss the brief" },
			{ subjectKind: "file", subjectId: notes.id, title: "notes.txt" },
			{ subjectKind: "file", subjectId: binary.id, title: "data.bin" },
		]);

		const rows = await db
			.select()
			.from(schema.messageReference)
			.where(eq(schema.messageReference.messageId, message.id));
		expect(rows.map((r) => [r.subjectKind, r.subjectId])).toEqual([
			["issue", issue.id],
			["file", notes.id],
			["file", binary.id],
		]);
	});

	it("quotes a text File up to MAX_QUOTED_BYTES", async () => {
		const projectId = await project();
		const big = await libraryFile(
			projectId,
			"huge.md",
			new TextEncoder().encode("x".repeat(MAX_QUOTED_BYTES + 100)),
		);
		const { id } = await conversations.createProjectConversation(
			"ada",
			projectId,
			{ agentId: "plain" },
		);
		await conversations.send("ada", {
			conversationId: id,
			text: "quote it",
			references: { fileIds: [big.id] },
		});
		const view = await conversations.get("ada", id);
		const message = view?.messages.find(
			(m) => (m.message as { role: string }).role === "user",
		) as { message: { content: { type: string; text: string }[] } };
		const joined = message.message.content.map((p) => p.text).join("\n");
		expect(joined.match(/x+/)?.[0].length).toBe(MAX_QUOTED_BYTES);
	});

	it("validates references as Project-owned and refuses them outside a Project conversation", async () => {
		const projectId = await project();
		const other = await createProject("owner", { name: "Other" });
		const foreignIssue = await createIssue("user", "owner", other, {
			title: "Elsewhere",
		});
		const foreignFile = await libraryFile(
			other,
			"other.txt",
			new TextEncoder().encode("other"),
		);
		const { id } = await conversations.createProjectConversation(
			"ada",
			projectId,
			{ agentId: "plain" },
		);
		await expect(
			conversations.send("ada", {
				conversationId: id,
				text: "bad issue",
				references: { issueIds: [foreignIssue.id] },
			}),
		).rejects.toMatchObject({ code: "not_found" });
		await expect(
			conversations.send("ada", {
				conversationId: id,
				text: "bad file",
				references: { fileIds: [foreignFile.id] },
			}),
		).rejects.toMatchObject({ code: "not_found" });

		// a personal Conversation may not reference anything
		const personal = await conversations.start("ada", "plain");
		await expect(
			conversations.send("ada", {
				conversationId: personal,
				text: "not allowed",
				references: { issueIds: [foreignIssue.id] },
			}),
		).rejects.toMatchObject({ code: "references_not_allowed" });
	});

	it("stages references while a Run is going and writes them when the inbox drains", async () => {
		const projectId = await project();
		const issue = await createIssue("user", "owner", projectId, {
			title: "While running",
		});
		let release: () => void = () => {};
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		let started: () => void = () => {};
		const begun = new Promise<void>((resolve) => {
			started = resolve;
		});
		stopWorker = await conversations.serveRuns(async (run) => {
			started();
			await gate;
			await run.deliver();
			await run.save(fauxAssistantMessage("done"));
			await run.finish();
		});
		const { id } = await conversations.createProjectConversation(
			"ada",
			projectId,
			{ agentId: "plain" },
		);
		await conversations.send("ada", {
			conversationId: id,
			text: "go",
		});
		await begun;
		await conversations.send("ada", {
			conversationId: id,
			text: "meanwhile",
			references: { issueIds: [issue.id] },
		});
		release();
		const view = await waitFor(
			() => conversations.get("ada", id),
			(v) =>
				!!v?.messages.some(
					(m) => !m.queued && userText(m.message) === "meanwhile",
				),
		);
		const message = view?.messages.find(
			(m) => !m.queued && userText(m.message) === "meanwhile",
		);
		expect(message?.id).toBeDefined();
		const rows = await db
			.select()
			.from(schema.messageReference)
			.where(eq(schema.messageReference.messageId, message?.id as number));
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({
			subjectKind: "issue",
			subjectId: issue.id,
		});
	}, 15_000);

	it("keeps the transcript when the User is removed from the Project", async () => {
		const projectId = await project();
		const { id } = await conversations.createProjectConversation(
			"ada",
			projectId,
			{ agentId: "plain" },
		);
		await conversations.send("ada", { conversationId: id, text: "hello" });
		await removeMember("owner", projectId, {
			actorKind: "user",
			actorId: "ada",
		});

		const [row] = await db
			.select()
			.from(schema.conversation)
			.where(eq(schema.conversation.id, id));
		expect(row.contextProjectId).toBeNull();
		expect(row.projectId).toBeNull();
		// still readable by its owner, now as a personal Conversation
		const view = await conversations.get("ada", id);
		expect(view?.messages.some((m) => userText(m.message) === "hello")).toBe(
			true,
		);
		// no longer a Member, so the Project's conversation list is gone to them
		await expect(
			conversations.listProjectConversations("ada", projectId),
		).rejects.toMatchObject({ code: "not_found" });
	});

	it("lists context conversations in the sidebar with their Project name", async () => {
		const projectId = await project();
		const { id } = await conversations.createProjectConversation(
			"ada",
			projectId,
			{ agentId: "plain" },
		);
		const rows = await conversations.list("ada");
		expect(rows).toEqual([
			expect.objectContaining({
				id,
				contextProjectName: "Paper",
			}),
		]);
	});
});
