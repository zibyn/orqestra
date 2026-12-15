import type { Message } from "@earendil-works/pi-ai";
import {
	type AgentDefinition,
	availableTools,
	effectiveTools,
	resolveTurn,
	turnSkills,
} from "@orqestra/agents";
import { db } from "@orqestra/db";
import {
	attachment,
	backgroundCall,
	compaction,
	conversation,
	conversationRead,
	type InputOrigin,
	type IntegrationKind,
	inbox,
	integrationSession,
	issue,
	issueStatus,
	libraryFile,
	message,
	messageMention,
	messageReference,
	project,
	projectMember,
	subagent,
	timer,
} from "@orqestra/db/schema";
import type { ObjectStore } from "@orqestra/db/store";
import { orrery as orreryClient } from "@orqestra/integrations/orrery";
import {
	type ConnectionStore,
	deleteMcpServer,
	type Fetch,
	type McpServersLive,
	revokeConnections,
} from "@orqestra/mcp";
import {
	MEMORY_CHANGES,
	type MemoryService,
	type Undone,
} from "@orqestra/memory";
import {
	defaultModelOf,
	modelRef,
	resolveThinking,
	type ThinkingLevel,
} from "@orqestra/models";
import {
	finishPurge,
	getProject,
	getProjectAgentConfig,
	ProjectError,
	type ProjectMemberKind,
	projectAccessChannel,
	projectRole,
	readableProject,
	recordMentionAttention,
	recordReplyAttention,
	requireMember,
	requireWriter,
	writableProject,
} from "@orqestra/projects";
import { skillInstructions } from "@orqestra/skills";
import {
	invokedSkill,
	type SkillFile,
	skillBlock,
} from "@orqestra/skills/shared";
import { mcpServerOf, mcpToolRef, type ToolRef } from "@orqestra/tools/shared";
import {
	and,
	asc,
	desc,
	eq,
	inArray,
	isNotNull,
	isNull,
	lt,
	or,
	sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import pg from "pg";
import {
	type ListAgentRunsQuery,
	listAgentRunsOf,
	summarizeAgentRunsOf,
} from "./agent-runs.ts";
import { alerts } from "./alerts.ts";
import {
	askToCancel,
	cancelBackgroundCall,
	cancelStopped,
	cancelStoppedCalls,
	endBackgroundCallsOf,
	runningCalls,
} from "./background-calls.ts";
import { ConversationError } from "./errors.ts";
import {
	deleteLibraryFile as deleteLibraryFileOf,
	listFiles as listFilesOf,
	openLibraryFile as openLibraryFileOf,
} from "./files.ts";
import {
	AGENT_RUNS_QUEUE,
	conversationChannel,
	drain,
	enqueue,
	ensureRun,
	failUnqueued,
	lockRoot,
	newJobId,
	requestStop,
	runQueue,
	saved,
	stopFiring,
	stopSubagents,
} from "./runs.ts";
import {
	type RunHandler,
	requeue,
	type ServeOptions,
	serveRuns,
} from "./serve.ts";
import { messageText } from "./shared.ts";
import type { Snapshots } from "./snapshots.ts";
import { SPENDING_LIMIT_USED_UP, spendingLimitStatus } from "./spending.ts";
import { tasksOf } from "./tasks.ts";
import { cancelTimer } from "./timers.ts";
import {
	deleteKeys,
	MAX_QUOTED_BYTES,
	sendAttachments,
	storeAttachment,
	sweepPendingFiles,
} from "./uploads.ts";

export type {
	AgentRun,
	AgentRunPage,
	AgentRunStatus,
	AgentRunSummary,
	ListAgentRunsQuery,
} from "./agent-runs.ts";
export { ConversationError } from "./errors.ts";
export {
	createLimits,
	DEFAULT_LIMITS,
	type Limits,
	limitsInput,
} from "./limits.ts";
export {
	MAX_RECALL_RESULTS,
	MAX_SNIPPET,
	type Recall,
	type Recalled,
} from "./recall.ts";
export type { ConversationEvent, Ended } from "./runs.ts";
export {
	BudgetExceeded,
	enqueueProjectPurge,
	MAX_SUBAGENTS,
	MAX_SUBAGENTS_PER_USER_MESSAGE,
	queueInput,
} from "./runs.ts";
export { ensureSandbox } from "./sandbox.ts";
export type { SearchConversation } from "./search.ts";
export { searchConversations } from "./search.ts";
export {
	type MemoryMessage,
	NoSuchSubagent,
	NoSuchTemplate,
	type RunConfig,
	type RunHandle,
	type RunHandler,
	RunTimedOut,
	type StreamEvent,
	type TraceCarrier,
	type Transcript,
	type TranscriptMessage,
	type Turn,
} from "./serve.ts";
export {
	handleSessionEvent,
	reportingToSessions,
	reportSessionFailure,
} from "./sessions.ts";
export { type Snapshots, snapshots } from "./snapshots.ts";
export {
	SpendingLimitReached,
	spendingLimitStatus,
	spendingMonth,
} from "./spending.ts";
export {
	checkSchedule,
	nextFirings,
	TaskError,
	type TaskInput,
} from "./tasks.ts";
export {
	MAX_TIMER_DELAY,
	MIN_TIMER_DELAY,
	TimerDelayOutOfRange,
	TimerLimitReached,
} from "./timers.ts";
export { MAX_QUOTED_BYTES, UploadTooLarge } from "./uploads.ts";
export { summarizeUsage, type UsageQuery } from "./usage.ts";
export { listUsers, rememberUser, setSpendingLimit } from "./users.ts";

// The only module that reads and writes Conversations, their Inbox, messages, Subagents and compactions.
// The User's side takes the signed-in user's id everywhere: nobody else, Admins included, can see a Conversation.

/** Read access to a Conversation: its own User's, or a Project Conversation's the User may read. */
const readable = (userId: string) =>
	or(
		and(isNull(conversation.projectId), eq(conversation.userId, userId)),
		and(
			isNotNull(conversation.projectId),
			readableProject("user", userId, conversation.projectId),
		),
	) ?? sql`false`;

const owned = (userId: string, id: string) =>
	db.query.conversation.findFirst({
		where: and(eq(conversation.id, id), readable(userId)),
	});

/**
 * Throws what the api answers when the User may read but not write this Conversation: not_found when they cannot read
 * it, archived when its Project is not active, forbidden when they are a Viewer.
 */
async function writableConversationOrThrow(
	userId: string,
	conv: { projectId: string | null; contextProjectId: string | null },
) {
	if (conv.projectId) {
		await writableProjectOrThrow(userId, conv.projectId);
		return;
	}
	// a private Project Conversation is written by its owner even as a Viewer, but not in an archived Project
	if (!conv.contextProjectId) return;
	const [row] = await db
		.select({ state: project.state })
		.from(project)
		.where(eq(project.id, conv.contextProjectId));
	if (row?.state !== "active")
		throw new ConversationError(
			"This Project is archived",
			"projectId",
			"archived",
		);
}

/**
 * The Conversation when the User may write in it, thrown as the api answers when they may read but not write; undefined
 * when they cannot read it, which their caller answers as not found.
 */
async function writableConversation(userId: string, id: string) {
	const conv = await owned(userId, id);
	if (!conv) return undefined;
	await writableConversationOrThrow(userId, conv);
	return conv;
}

/** Refuses a Project Conversation's destructive action to anyone but its creator or the Project's Owner. */
async function requireCreatorOrOwner(
	userId: string,
	conv: { userId: string; projectId: string | null },
) {
	if (!conv.projectId || conv.userId === userId) return;
	if ((await projectRole("user", userId, conv.projectId)) !== "owner")
		throw new ConversationError(
			"Only the Owner may do this to another Collaborator's Conversation",
			"id",
			"forbidden",
		);
}

/** A message or inbox input as a Conversation's view shows it. */
type Shown = Pick<
	typeof message.$inferSelect,
	| "id"
	| "message"
	| "model"
	| "thinkingLevel"
	| "subagentId"
	| "backgroundCallId"
	| "origin"
> & { queued: boolean };

/** The files a message was sent with, as the web's `messageAttachments` reads them. */
const commentAttachments = (value: unknown) => {
	const attachments = (
		value as { attachments?: { name: string; path: string }[] }
	).attachments;
	return Array.isArray(attachments) ? attachments : [];
};

/** A Conversation of the tree `get` reads, beside the one it shows. */
const tree = alias(conversation, "tree");

/** The row `get` reads, its lists as JSON arrays. */
type Read = Pick<
	typeof conversation.$inferSelect,
	| "id"
	| "agentId"
	| "title"
	| "status"
	| "failure"
	| "incognito"
	| "unread"
	| "awaitingReply"
> & {
	/** The User whose Conversation it is: a shared Project Conversation keeps its creator. */
	createdBy: string;
	projectId: string | null;
	contextProjectId: string | null;
	issueId: string | null;
	/** The messages after the User's read mark: a private Project Conversation's unread count, 0 otherwise. */
	unreadCount: number;
	messages: Shown[];
	pending: Shown[];
	compactedBefore: number[];
	subagents: (Pick<
		typeof subagent.$inferSelect,
		"toolCallId" | "number" | "brief" | "outcome"
	> & {
		id: string;
		parentId: string;
		depth: number;
		template: string | null;
		title: string | null;
	})[];
	timer: { note: string; ringsAt: string } | null;
	calls: Pick<
		typeof backgroundCall.$inferSelect,
		| "id"
		| "conversationId"
		| "toolCallId"
		| "mcpServerId"
		| "toolName"
		| "status"
	>[];
};

/** The parent's Subagent with this Conversation id, when the parent is the user's. */
const ownedSubagent = async (userId: string, id: string) => {
	const [row] = await db
		.select({
			parentId: conversation.parentId,
			number: subagent.number,
			projectId: conversation.projectId,
			contextProjectId: conversation.contextProjectId,
			ownerId: conversation.userId,
		})
		.from(subagent)
		// a Subagent's Conversation carries its parent's User and Project
		.innerJoin(conversation, eq(conversation.id, subagent.conversationId))
		.where(and(eq(subagent.conversationId, id), readable(userId)));
	return row as
		| {
				parentId: string;
				number: number;
				projectId: string | null;
				contextProjectId: string | null;
				ownerId: string;
		  }
		| undefined;
};

/**
 * Throws what the api answers when the User may not write in the Project: not_found when they are not a Collaborator,
 * archived when it is not active, forbidden otherwise (a Viewer).
 */
async function writableProjectOrThrow(userId: string, projectId: string) {
	const [row] = await db
		.select({ id: project.id })
		.from(project)
		.where(
			and(
				eq(project.id, projectId),
				writableProject("user", userId, project.id),
			),
		);
	if (row) return;
	const seen = await getProject(userId, projectId);
	if (!seen)
		throw new ConversationError("Project not found", "projectId", "not_found");
	if (seen.state !== "active")
		throw new ConversationError(
			"This Project is archived",
			"projectId",
			"archived",
		);
	throw new ConversationError(
		"You may not write in this Project",
		"projectId",
		"forbidden",
	);
}

/** A private Project Conversation's Project, joined beside it for the sidebar. */
const contextProject = alias(project, "context_project");

/** An Agent Definition's Tools as display names, an MCP Server by name, and the MCP Servers among them. */
function toolSummary(
	cfg: Snapshots,
	agent: Pick<AgentDefinition, "tools">,
	available: readonly ToolRef[],
) {
	const tools = effectiveTools(agent, available);
	return {
		tools: tools.map((tool) => {
			const server = mcpServerOf(tool);
			return server ? (cfg.allMcpServers[server]?.name ?? server) : tool;
		}),
		mcpServers: [
			...new Set(
				tools.flatMap((tool) => {
					const server = mcpServerOf(tool);
					return server ? [cfg.allMcpServers[server]?.name ?? server] : [];
				}),
			),
		],
	};
}

/** What a Conversation's list shows; `contextProjectName` comes from the Project joined beside it. */
const listed = {
	id: conversation.id,
	title: conversation.title,
	status: conversation.status,
	incognito: conversation.incognito,
	unread: conversation.unread,
	awaitingReply: conversation.awaitingReply,
	// Subagents queued or at work, which the sidebar marks while the parent itself is idle
	// (spelled out: drizzle leaves the columns of a select's fields unqualified)
	background: sql<boolean>`exists (select 1 from subagent s join conversation child on child.id = s.conversation_id where child.parent_id = conversation.id and s.outcome in ('queued', 'running'))`,
	// the Project a private Project Conversation is about; null for a personal Conversation
	contextProjectName: contextProject.name,
};

/** What of the capabilities Conversations use. */
export interface ConversationCapabilities {
	/** Every capability's snapshot, side by side: `snapshots(...)` of their lives. */
	current: () => Promise<Snapshots>;
	/** A Skill version's files, or only the one at `path`. */
	skillFiles: (versionId: number, path?: string) => Promise<SkillFile[]>;
	mcpServers: Pick<McpServersLive, "write">;
	agents: { forget: (ref: { tool: `mcp:${string}` }) => Promise<unknown> };
}

/** Every outside dependency of Conversations and their Runs, given once: the Runs' handler gets what it needs from its RunHandle. */
export function createConversations({
	capabilities,
	orrery = orreryClient,
	store,
	fetch,
	connections,
	memoryService,
}: {
	/**
	 * The capabilities' live configuration. `current` is read per call: a Run keeps the config it started with, the next one
	 * picks up a reload. An MCP Server is deleted in `mcpServers` (a transaction, after which every process reloads them) and
	 * forgotten in `agents`: only the api's deletes one. `skillFiles` reads a Skill version's files, when a User invokes it or a
	 * Run writes it into its Sandbox.
	 */
	capabilities: ConversationCapabilities;
	/** The Sandbox Provider's client, for the Runs' Sandboxes, deleting them and copying attachments into them; tests pass a fake. */
	orrery?: typeof orreryClient;
	/** Object storage, where Attachments are kept; tests pass `memoryStore()`. */
	store: ObjectStore;
	/** What MCP requests go through, such as polling or cancelling a Background Call; tests pass a fake server's. */
	fetch?: Fetch;
	/** The Users' Connections, which per-User OAuth MCP Servers are signed in to with, by Runs and their Background Calls. */
	connections?: ConnectionStore;
	/** Where the Users' Memories are kept, from MEMORY_URL and MEMORY_SECRET; without it memory is unavailable: Runs have none, nothing is undone. */
	memoryService?: MemoryService;
}) {
	const { current: config, skillFiles, mcpServers, agents } = capabilities;
	const mcp = { fetch, connections };
	/** The User's text, with the current SKILL.md of the Skill it invokes as `/skill:name` put in, so later versions leave it as sent. */
	async function expandSkill(
		cfg: Snapshots,
		agent: Pick<AgentDefinition, "id" | "skills">,
		text: string,
		scope?: { userId: string; projectId: string },
	) {
		const invoked = invokedSkill(text);
		if (!invoked) return text;
		if (scope)
			agent = await projectScopedAgent(scope.userId, scope.projectId, agent);
		const { name, args } = invoked;
		const skill = turnSkills(cfg, agent).find((s) => s.name === name);
		const md = skill
			? (await skillFiles(skill.versionId, "SKILL.md"))[0]
			: undefined;
		if (!md)
			throw new ConversationError(
				"This Skill is unavailable",
				"text",
				"skill_unavailable",
			);
		return skillBlock(
			name,
			skillInstructions(new TextDecoder().decode(md.content)),
			args,
		);
	}

	/** The Agent with its Skills narrowed to the subset its Project Agent Config allows, before `/skill:` expands them. */
	async function projectScopedAgent(
		userId: string,
		projectId: string,
		agent: Pick<AgentDefinition, "id" | "skills">,
	): Promise<Pick<AgentDefinition, "id" | "skills">> {
		const agentConfig = await getProjectAgentConfig(
			userId,
			projectId,
			agent.id,
		).catch((error) => {
			// the Agent Member was removed since: the Conversation keeps the Definition's Skills
			if (
				error instanceof ProjectError &&
				error.field === "agentId" &&
				error.code === "not_found"
			)
				return undefined;
			throw error;
		});
		if (!agentConfig || agentConfig.allowedSkillIds === null) return agent;
		const allowed = new Set(agentConfig.allowedSkillIds);
		return {
			...agent,
			skills: agent.skills.filter((name) => allowed.has(name)),
		};
	}

	/** Deletes the Sandboxes of deleted Conversations; one orrery does not delete is logged and left to its Idle Stop. */
	async function deleteSandboxes(ids: (string | null)[]) {
		const sandboxes = ids.filter((id): id is string => !!id);
		if (!sandboxes.length) return;
		const provider = (await config()).sandboxProvider;
		const client = provider && orrery(provider);
		await Promise.all(
			sandboxes.map((id) =>
				(client
					? client.deleteSandbox(id, { signal: AbortSignal.timeout(10_000) })
					: Promise.reject(new Error("no Sandbox Provider is configured"))
				).catch((error) =>
					console.error(`Sandbox ${id} is left to orrery's Idle Stop`, error),
				),
			),
		);
	}

	/**
	 * Stops one top-level Conversation's work as a User's Stop would: its Run, or the one still queued as its job; its Timer,
	 * Background Calls, Firing and Subagents. The caller has already checked that the User may.
	 */
	async function stopConversation(conv: {
		id: string;
		status: string;
		jobId: string | null;
	}) {
		const { id } = conv;
		await cancelTimer(id);
		await cancelStoppedCalls(config, id, mcp);
		const job =
			conv.status === "running" && conv.jobId
				? await runQueue(AGENT_RUNS_QUEUE).getJob(conv.jobId)
				: undefined;
		// removing fails when a worker took the job meanwhile; the stop request then reaches it
		const removed =
			!!job &&
			(await job.isWaiting()) &&
			(await job.remove().then(
				() => true,
				() => false,
			));
		if (removed) {
			// the inputs stay in the Conversation, unanswered
			await drain(id);
			// stopped: a Firing's Run that never began ends partial
			await drain(id, "partial");
			await saved(id);
		} else {
			// a worker that took the job but is not yet listening finds the Stop on the row
			if (conv.jobId)
				await db
					.update(conversation)
					.set({ stoppedJobId: conv.jobId })
					.where(eq(conversation.id, id));
			await requestStop([id]);
		}
		// before its Subagents' ends, so none decides it as though the User had stopped only them
		await stopFiring(id);
		await stopSubagents(id, cancelStopped(config, mcp));
		return { jobId: conv.jobId };
	}

	/** Stops the Run of an Issue's hidden comment Conversation, if it has one; the Issue's deletion calls this first. */
	async function stopIssueConversation(projectId: string, issueId: string) {
		const [conv] = await db
			.select({
				id: conversation.id,
				status: conversation.status,
				jobId: conversation.jobId,
			})
			.from(conversation)
			.where(
				and(
					eq(conversation.issueId, issueId),
					eq(conversation.projectId, projectId),
					isNull(conversation.parentId),
				),
			)
			.limit(1);
		if (conv) await stopConversation(conv);
	}

	/** Stops every top-level Conversation of the Project, as a User's Stop would, with no user check. */
	async function stopProject(projectId: string) {
		const rows = await db
			.select({
				id: conversation.id,
				status: conversation.status,
				jobId: conversation.jobId,
			})
			.from(conversation)
			.where(
				and(
					eq(conversation.projectId, projectId),
					isNull(conversation.parentId),
				),
			);
		for (const conv of rows) await stopConversation(conv);
	}

	/**
	 * Deletes a top-level Conversation's whole tree, a Subagent's too, through the one path a User's deletion uses:
	 * its Run and Subagents' stop first, then the pending and conversation Files with their objects, and the Sandboxes.
	 * Running it again after the tree is gone does nothing.
	 */
	async function deleteConversation(id: string) {
		const tree = await db
			.select({ id: conversation.id })
			.from(conversation)
			.where(eq(conversation.rootId, id));
		// its Run and its Subagents' stop first, then they go; a Run that outlives its Conversation saves nothing more
		await requestStop(tree.map((c) => c.id));
		// their Background Calls go with them, unannounced, and are cancelled once they are gone
		const calls = await runningCalls(
			db,
			inArray(
				backgroundCall.conversationId,
				tree.map((c) => c.id),
			),
		);
		// Files Incognito Conversations produced, and unsent ones, go with the tree before its deletion clears their source;
		// the Library's Files stay, their source set null by the foreign key. One transaction, so a failed second
		// delete leaves neither inconsistency nor their objects collected
		const { files, deleted } = await db.transaction(async (tx) => {
			const files = await tx
				.delete(libraryFile)
				.where(
					and(
						inArray(libraryFile.scope, ["pending", "conversation"]),
						inArray(
							libraryFile.sourceConversationId,
							tree.map((c) => c.id),
						),
					),
				)
				.returning({ key: libraryFile.key });
			// its Subagents' rows too, so the Sandbox ids are those last stored: a Run claims one under the row's lock
			const deleted = await tx
				.delete(conversation)
				.where(eq(conversation.rootId, id))
				.returning({ sandboxId: conversation.sandboxId });
			return { files, deleted };
		});
		await askToCancel(config, calls, mcp);
		await deleteSandboxes(deleted.map((d) => d.sandboxId));
		await deleteKeys(
			store,
			files.map((f) => f.key),
		);
		return true;
	}

	/**
	 * The worker's permanent purge of a deleted Project, idempotent so an interrupted run is taken up again:
	 * stops what still runs, deletes each top-level Project Conversation through the Conversation deletion path, then
	 * the Project's remaining Library objects and rows, its Sandbox and finally its Collaborator and Project rows.
	 * Usage has no foreign key and is kept. A missing Conversation, File or object on a retry is not an error.
	 */
	async function purgeProject(projectId: string) {
		// a Conversation or File that lands while a pass runs would be removed by the Project row's cascade with its Sandbox
		// or objects uncollected, so passes repeat until one finds none; the bounded loop fails the job, which retries
		let pass = 0;
		for (; pass < 5; pass++) {
			await stopProject(projectId);
			const tops = await db
				.select({ id: conversation.id })
				.from(conversation)
				.where(
					and(
						eq(conversation.projectId, projectId),
						isNull(conversation.parentId),
					),
				);
			// what the Conversations' deletion left: the Project's Library Files, and any that landed meanwhile
			const files = await db
				.select({ id: libraryFile.id, key: libraryFile.key })
				.from(libraryFile)
				.where(eq(libraryFile.projectId, projectId));
			if (!tops.length && !files.length) break;
			for (const conv of tops) await deleteConversation(conv.id);
			if (files.length) {
				// objects first, throwing: a storage failure keeps the rows, and the retried purge deletes both
				await Promise.all(files.map((f) => store.delete(f.key)));
				// only the rows whose objects were collected; one landing meanwhile waits for the next pass
				await db.delete(libraryFile).where(
					inArray(
						libraryFile.id,
						files.map((f) => f.id),
					),
				);
			}
		}
		if (pass === 5)
			throw new Error(
				`Project ${projectId} still has Conversations or Files after 5 purge passes`,
			);
		// Phase A creates no Project Sandbox, but one set is deleted with the Project
		const [row] = await db
			.select({ sandboxId: project.sandboxId })
			.from(project)
			.where(eq(project.id, projectId));
		if (row?.sandboxId) await deleteSandboxes([row.sandboxId]);
		await finishPurge(projectId);
	}

	/** The Agent Member's Sponsor: the User a Project Run acts and pays for. */
	async function agentSponsor(projectId: string, agentId: string) {
		const [member] = await db
			.select({ sponsorUserId: projectMember.sponsorUserId })
			.from(projectMember)
			.where(
				and(
					eq(projectMember.projectId, projectId),
					eq(projectMember.actorKind, "agent"),
					eq(projectMember.actorId, agentId),
				),
			);
		return member?.sponsorUserId ?? undefined;
	}

	/**
	 * Detaches an Agent Member from every Issue comment Conversation it was the Agent of: stops their Runs and
	 * Subagents and sets their `agent_id` null; the Conversations and comments stay.
	 */
	async function detachAgent(projectId: string, agentId: string) {
		const conversations = await db
			.select({
				id: conversation.id,
				status: conversation.status,
				jobId: conversation.jobId,
			})
			.from(conversation)
			.where(
				and(
					eq(conversation.projectId, projectId),
					eq(conversation.agentId, agentId),
					isNull(conversation.parentId),
				),
			);
		for (const conv of conversations) await stopConversation(conv);
		if (!conversations.length) return 0;
		await db
			.update(conversation)
			.set({ agentId: null })
			.where(
				inArray(
					conversation.id,
					conversations.map((c) => c.id),
				),
			);
		return conversations.length;
	}

	/** What a User sends into a Conversation. */
	type SendInput = {
		conversationId?: string;
		agentId?: string;
		text: string;
		model?: string;
		thinking?: ThinkingLevel;
		/** Names `upload` returned; with a Sandbox Provider they are copied into the Sandbox before the Agent sees the message. */
		attachments?: string[];
		/** The comment this replies to; one level only. */
		replyToId?: number;
		/** The Issues and Project Files this message references; only a private Project Conversation may carry them. */
		references?: { issueIds?: string[]; fileIds?: string[] };
		/** Who the comment names; the sender resolves the names. */
		mentions?: { actorKind: ProjectMemberKind; actorId: string }[];
		/** Ask the Issue's Agent to reply; false (the default) is a comment that does not wake one. */
		wakeAgent?: boolean;
		/** Starts an Incognito Conversation; an existing one keeps what it started as. */
		incognito?: boolean;
		/** Sent on the User's behalf from elsewhere: its Runs are Unattended Runs until the User's next message here. */
		origin?: InputOrigin;
		/**
		 * The Integration Session the Conversation it starts is for; refused with `session_open`, starting nothing,
		 * when that session already has one.
		 */
		session?: { kind: IntegrationKind; id: string };
	};

	/** A text File's content, up to MAX_QUOTED_BYTES; undefined when storage no longer has it. */
	async function quotedText(key: string) {
		const object = await store.get(key);
		if (!object) return undefined;
		const reader = object.body.getReader();
		const chunks: Uint8Array[] = [];
		let size = 0;
		try {
			while (size < MAX_QUOTED_BYTES) {
				const { done, value } = await reader.read();
				if (done) break;
				const take = value.subarray(
					0,
					Math.min(value.byteLength, MAX_QUOTED_BYTES - size),
				);
				chunks.push(take);
				size += take.byteLength;
			}
		} finally {
			await reader.cancel().catch(() => {});
		}
		return new TextDecoder().decode(Buffer.concat(chunks));
	}

	/** A reference block's attributes keep the text they quote from closing the tag. */
	const quoteAttribute = (text: string) =>
		text
			.replace(/&/g, "&amp;")
			.replace(/"/g, "&quot;")
			.replace(/</g, "&lt;")
			.replace(/>/g, "&gt;");

	/** Referenced content that cannot close the block, or a tag inside it, early. */
	const inside = (text: string) =>
		text
			.replace(/<\/references/gi, "<\\/references")
			.replace(/<\/issue/gi, "<\\/issue")
			.replace(/<\/file/gi, "<\\/file");

	/**
	 * A private Project Conversation's references, validated as the Project's own: the chips the web shows, and the
	 * block the Agent reads, with each Issue's title, body and Status and each text File's content.
	 */
	async function projectReferences(
		projectId: string,
		references: SendInput["references"],
	) {
		const issueIds = [...new Set(references?.issueIds ?? [])];
		const fileIds = [...new Set(references?.fileIds ?? [])];
		const chips: {
			subjectKind: "issue" | "file";
			subjectId: string;
			title: string;
		}[] = [];
		const blocks: string[] = [];
		if (issueIds.length) {
			const issues = await db
				.select({
					id: issue.id,
					title: issue.title,
					body: issue.body,
					status: issueStatus.name,
				})
				.from(issue)
				.innerJoin(issueStatus, eq(issueStatus.id, issue.statusId))
				.where(
					and(eq(issue.projectId, projectId), inArray(issue.id, issueIds)),
				);
			if (issues.length !== issueIds.length)
				throw new ConversationError(
					"Issue not found",
					"references",
					"not_found",
				);
			const byId = new Map(issues.map((row) => [row.id, row]));
			for (const id of issueIds) {
				const row = byId.get(id) as (typeof issues)[number];
				chips.push({ subjectKind: "issue", subjectId: id, title: row.title });
				blocks.push(
					`<issue id="${id}" title="${quoteAttribute(row.title)}" status="${quoteAttribute(row.status)}">\n${inside(row.body)}\n</issue>`,
				);
			}
		}
		if (fileIds.length) {
			const files = await db
				.select({
					id: libraryFile.id,
					name: libraryFile.name,
					kind: libraryFile.kind,
					key: libraryFile.key,
				})
				.from(libraryFile)
				.where(
					and(
						eq(libraryFile.projectId, projectId),
						eq(libraryFile.scope, "library"),
						inArray(libraryFile.id, fileIds),
					),
				);
			if (files.length !== fileIds.length)
				throw new ConversationError(
					"File not found",
					"references",
					"not_found",
				);
			const byId = new Map(files.map((row) => [row.id, row]));
			for (const id of fileIds) {
				const row = byId.get(id) as (typeof files)[number];
				chips.push({ subjectKind: "file", subjectId: id, title: row.name });
				const content =
					row.kind === "text" ? await quotedText(row.key) : undefined;
				blocks.push(
					content === undefined
						? `<file name="${quoteAttribute(row.name)}" binary="true" />`
						: `<file name="${quoteAttribute(row.name)}">\n${inside(content)}\n</file>`,
				);
			}
		}
		return {
			chips,
			block: blocks.length
				? `<references>\n${blocks.join("\n")}\n</references>`
				: "",
		};
	}

	/**
	 * Sends one User message into a private Project Conversation: personal, so a Viewer writes too; the Agent is
	 * woken and sees the Project Brief and the referenced Issues and Files. A Run already going takes it at its next
	 * step boundary, with the reference rows written when `drain` writes the message.
	 */
	async function sendProjectConversation(
		userId: string,
		input: SendInput,
		existing: typeof conversation.$inferSelect,
		cfg: Snapshots,
	) {
		const { chips, block } = await projectReferences(
			existing.contextProjectId as string,
			input.references,
		);
		const turn = resolveTurn(
			cfg,
			existing.agentId ?? cfg.defaultAgent?.id,
			input,
		);
		if (!turn)
			throw new ConversationError(
				"This Agent is offline",
				"agentId",
				"agent_offline",
			);
		if ((await spendingLimitStatus(userId))?.reached)
			throw new ConversationError(
				SPENDING_LIMIT_USED_UP,
				"text",
				"spending_limit_reached",
			);
		const content = await expandSkill(cfg, turn.agent, input.text, {
			userId,
			projectId: existing.contextProjectId as string,
		});
		const attached = await sendAttachments(
			{ store, orrery },
			existing.id,
			input.attachments ?? [],
			{
				sandboxProvider: cfg.sandboxProvider,
				parse: !!turn.agent.tools.includes("parse") && !!cfg.tools.parse,
			},
		);
		const parts = [{ type: "text" as const, text: content }];
		if (attached) parts.push({ type: "text" as const, text: attached.text });
		if (block) parts.push({ type: "text" as const, text: block });
		const messageValue = {
			role: "user" as const,
			content: parts.length === 1 ? content : parts,
			...(attached ? { attachments: attached.attachments } : {}),
			...(chips.length ? { references: chips } : {}),
			timestamp: Date.now(),
		};
		const running = existing.status === "running";
		const result = await db.transaction(async (tx) => {
			await lockRoot(tx, existing.id);
			await tx
				.update(conversation)
				.set({
					actorId: userId,
					subagentsSinceUser: 0,
					timerRingsSinceUser: 0,
					awaitingReply: false,
					unattended: !!input.origin,
				})
				.where(eq(conversation.id, existing.id));
			if (running) {
				await tx.insert(inbox).values({
					conversationId: existing.id,
					message: {
						...messageValue,
						_threadAuthor: {
							actorKind: "user" as const,
							actorId: userId,
							mentions: [],
							references: chips.map(({ subjectKind, subjectId }) => ({
								subjectKind,
								subjectId,
							})),
						},
					},
					model: modelRef(turn.model),
					thinkingLevel: turn.thinking,
					origin: input.origin,
					wake: true,
				});
				return { id: existing.id, messageId: undefined as number | undefined };
			}
			const [row] = await tx
				.insert(message)
				.values({
					conversationId: existing.id,
					authorKind: "user",
					authorId: userId,
					message: messageValue,
					model: modelRef(turn.model),
					thinkingLevel: turn.thinking,
					origin: input.origin,
				})
				.returning({ id: message.id });
			if (chips.length)
				await tx
					.insert(messageReference)
					.values(
						chips.map(({ subjectKind, subjectId }) => ({
							messageId: row.id,
							subjectKind,
							subjectId,
						})),
					)
					.onConflictDoNothing();
			return { id: existing.id, messageId: row.id as number | undefined };
		});
		await ensureRun(result.id, !!result.messageId);
		return result;
	}

	/**
	 * Sends one User message into an Issue's hidden comment Conversation. A comment is written with its author and
	 * starts no Run; a comment that arrives while a Run goes waits in the inbox for its next step. Asking the
	 * assigned Agent writes the message and starts the Run from it, so its author reaches `message`. Mentions are
	 * recorded.
	 */
	async function sendThread(
		userId: string,
		input: SendInput,
		existing: typeof conversation.$inferSelect,
		cfg: Snapshots,
	) {
		const projectId = existing.projectId as string;
		const mentions = input.mentions ?? [];
		for (const mention of mentions) {
			const [member] = await db
				.select({ actorId: projectMember.actorId })
				.from(projectMember)
				.where(
					and(
						eq(projectMember.projectId, projectId),
						eq(projectMember.actorKind, mention.actorKind),
						eq(projectMember.actorId, mention.actorId),
					),
				);
			if (!member)
				throw new ConversationError(
					"This Actor is not a Member of the Project",
					"mentions",
					"participant_invalid",
				);
		}
		const wake = input.wakeAgent ?? false;
		// the Issue's Agent is fixed on its Conversation; asking it is the only wake
		const agentId = existing.agentId ?? undefined;
		const sponsorId = existing.userId;
		const turn = resolveTurn(cfg, agentId ?? cfg.defaultAgent?.id, input);
		// a comment starts no Run: the Sponsor's limit and the Agent's availability only matter when asking
		if (wake) {
			if ((await spendingLimitStatus(sponsorId))?.reached)
				throw new ConversationError(
					SPENDING_LIMIT_USED_UP,
					"text",
					"spending_limit_reached",
				);
			if (!turn || !agentId)
				throw new ConversationError(
					"This Agent is offline",
					"agentId",
					"agent_offline",
				);
		}
		// a comment still records a Model and thinking level: the first enabled one, or a sentinel when none is
		const fallback = defaultModelOf(cfg);
		const messageModel = turn
			? modelRef(turn.model)
			: fallback
				? modelRef(fallback)
				: "unknown";
		const messageThinking = turn
			? turn.thinking
			: fallback
				? resolveThinking(fallback).default
				: ("off" as const);
		const content = turn
			? await expandSkill(
					cfg,
					turn.agent,
					input.text,
					agentId ? { userId, projectId } : undefined,
				)
			: input.text;
		const attached = await sendAttachments(
			{ store, orrery },
			existing.id,
			input.attachments ?? [],
			{
				sandboxProvider: cfg.sandboxProvider,
				parse: !!turn?.agent.tools.includes("parse") && !!cfg.tools.parse,
			},
		);
		const messageValue = attached
			? {
					role: "user" as const,
					content: [
						{ type: "text" as const, text: content },
						{ type: "text" as const, text: attached.text },
					],
					// the User sees their names in place of the second text
					attachments: attached.attachments,
					timestamp: Date.now(),
				}
			: { role: "user" as const, content, timestamp: Date.now() };
		const running = existing.status === "running";
		const result = await db.transaction(async (tx) => {
			const id = existing.id;
			await lockRoot(tx, id);
			await tx
				.update(conversation)
				.set({
					actorId: userId,
					subagentsSinceUser: 0,
					timerRingsSinceUser: 0,
					awaitingReply: false,
					unattended: !!input.origin,
				})
				.where(eq(conversation.id, id));
			if (running) {
				// a running Run reads this at its next step; the inbox row carries the author and mentions
				// (as `_threadAuthor`) so `drain`, which writes the message, records them with it
				await tx.insert(inbox).values({
					conversationId: id,
					message: {
						...messageValue,
						_threadAuthor: {
							actorKind: "user",
							actorId: userId,
							mentions,
							replyToId: input.replyToId,
						},
					},
					model: messageModel,
					thinkingLevel: messageThinking,
					origin: input.origin,
					wake,
				});
				return { id, messageId: undefined as number | undefined };
			}
			const [row] = await tx
				.insert(message)
				.values({
					conversationId: id,
					authorKind: "user",
					authorId: userId,
					message: messageValue,
					model: messageModel,
					thinkingLevel: messageThinking,
					origin: input.origin,
					replyToId: input.replyToId,
				})
				.returning({ id: message.id });
			if (mentions.length)
				await tx
					.insert(messageMention)
					.values(
						mentions.map((mention) => ({
							messageId: row.id,
							actorKind: mention.actorKind,
							actorId: mention.actorId,
						})),
					)
					.onConflictDoNothing();
			return { id, messageId: row.id as number | undefined };
		});
		if (wake) await ensureRun(result.id, !!result.messageId);
		if (result.messageId) {
			for (const mention of mentions)
				if (mention.actorKind === "user")
					await recordMentionAttention(
						mention.actorId,
						{
							projectId,
							conversationId: result.id,
							messageId: result.messageId,
						},
						{ actorKind: "user", actorId: userId },
					);
			await recordReplyAttention(
				{
					projectId,
					conversationId: result.id,
					messageId: result.messageId,
				},
				{ actorKind: "user", actorId: userId },
			);
		}
		return { id: result.id, messageId: result.messageId };
	}
	/**
	 * A private Conversation about the Project, with the Agent its Run works as. The User may have many, and a Viewer
	 * writes their own; a non-Member reads as missing, and an Agent that is not a pickable Project Agent Member is refused.
	 */
	async function createProjectConversation(
		userId: string,
		projectId: string,
		input: { agentId: string },
	) {
		await requireMember("user", userId, projectId);
		const [projectRow] = await db
			.select({ state: project.state })
			.from(project)
			.where(eq(project.id, projectId));
		if (projectRow?.state !== "active")
			throw new ProjectError(
				"This Project is archived and read-only",
				"project",
				"archived",
			);
		const [member] = await db
			.select({ actorId: projectMember.actorId })
			.from(projectMember)
			.where(
				and(
					eq(projectMember.projectId, projectId),
					eq(projectMember.actorKind, "agent"),
					eq(projectMember.actorId, input.agentId),
				),
			);
		if (!member)
			throw new ProjectError(
				"This Agent is not a Member of the Project",
				"agentId",
				"agent_not_pickable",
			);
		const cfg = await config();
		if (!cfg.agents.find((a) => a.id === input.agentId)?.pickable)
			throw new ProjectError(
				"This Agent cannot be picked",
				"agentId",
				"agent_not_pickable",
			);
		const [row] = await db
			.insert(conversation)
			.values({
				userId,
				actorId: userId,
				contextProjectId: projectId,
				agentId: input.agentId,
			})
			.returning({ id: conversation.id });
		return { id: row.id };
	}

	/**
	 * The caller's private Conversations about the Project, newest first; another Member's, the Owner's and an
	 * Admin's included, are not listed.
	 */
	async function listProjectConversations(userId: string, projectId: string) {
		await requireMember("user", userId, projectId);
		const unreadAfter = sql`coalesce((
			select tr.last_read_message_id from conversation_read tr
			where tr.conversation_id = "conversation"."id" and tr.user_id = ${userId}
		), 0)`;
		const unreadCount = sql<number>`(
			select count(*)::int from message m
			where m.conversation_id = "conversation"."id" and m.id > ${unreadAfter}
		)`;
		const rows = await db
			.select({
				id: conversation.id,
				title: conversation.title,
				agentId: conversation.agentId,
				unread: conversation.unread,
				unreadCount,
				createdAt: conversation.createdAt,
				updatedAt: conversation.updatedAt,
			})
			.from(conversation)
			.where(
				and(
					eq(conversation.contextProjectId, projectId),
					eq(conversation.userId, userId),
					isNull(conversation.parentId),
					isNull(conversation.scheduledTaskId),
				),
			)
			.orderBy(desc(conversation.updatedAt), desc(conversation.id));
		const cfg = await config();
		return rows.map((row) => ({
			...row,
			agent: row.agentId
				? {
						id: row.agentId,
						name:
							cfg.agents.find((a) => a.id === row.agentId)?.name ?? row.agentId,
					}
				: null,
		}));
	}

	/**
	 * Marks a private Project Conversation read up to `lastReadMessageId`, for its owner only, never moving the mark
	 * backwards. A Conversation that is not theirs, or is not a project chat, reads as missing.
	 */
	async function markConversationRead(
		userId: string,
		conversationId: string,
		lastReadMessageId: number,
	) {
		const [conv] = await db
			.select({ id: conversation.id })
			.from(conversation)
			.where(
				and(
					eq(conversation.id, conversationId),
					eq(conversation.userId, userId),
					isNotNull(conversation.contextProjectId),
					isNull(conversation.parentId),
				),
			);
		if (!conv)
			throw new ConversationError(
				"Conversation not found",
				"conversationId",
				"not_found",
			);
		await db
			.insert(conversationRead)
			.values({ conversationId, userId, lastReadMessageId })
			.onConflictDoUpdate({
				target: [conversationRead.conversationId, conversationRead.userId],
				set: {
					lastReadMessageId: sql`greatest(${conversationRead.lastReadMessageId}, excluded.last_read_message_id)`,
					updatedAt: sql`now()`,
				},
			});
	}

	/**
	 * The Issue's single hidden Conversation, created lazily and never user-facing. Locking the Issue's row serializes
	 * concurrent first comments while the unique index keeps the one conversation.
	 */
	async function ensureIssueConversation(
		userId: string,
		projectId: string,
		issueId: string,
	) {
		// a Viewer reads but does not create; a non-Member reads as missing
		await writableProjectOrThrow(userId, projectId);
		return db.transaction(async (tx) => {
			const [found] = await tx
				.select({ id: issue.id })
				.from(issue)
				.where(and(eq(issue.id, issueId), eq(issue.projectId, projectId)))
				.for("update");
			if (!found)
				throw new ProjectError("Issue not found", "issueId", "not_found");
			const [existing] = await tx
				.select({ id: conversation.id })
				.from(conversation)
				.where(
					and(
						eq(conversation.issueId, issueId),
						eq(conversation.projectId, projectId),
						isNull(conversation.parentId),
					),
				)
				.limit(1);
			if (existing) return existing.id;
			const [{ id }] = await tx
				.insert(conversation)
				.values({ userId, actorId: userId, projectId, issueId })
				.returning({ id: conversation.id });
			return id;
		});
	}

	/**
	 * The Issue's comments newest-first, with their authors, mentions, Attachments and Agent status; a Viewer reads.
	 * Reading an Issue with no comments creates nothing and returns an empty page.
	 */
	async function listIssueComments(
		actorKind: ProjectMemberKind,
		actorId: string,
		projectId: string,
		issueId: string,
		query: { cursor?: string; limit?: number } = {},
	) {
		await requireMember(actorKind, actorId, projectId);
		const limit = Math.min(Math.max(query.limit ?? 50, 1), 100);
		const [conv] = await db
			.select({
				id: conversation.id,
				agentId: conversation.agentId,
				status: conversation.status,
				awaitingReply: conversation.awaitingReply,
			})
			.from(conversation)
			.where(
				and(
					eq(conversation.issueId, issueId),
					eq(conversation.projectId, projectId),
					isNull(conversation.parentId),
				),
			)
			.limit(1);
		if (!conv)
			return {
				conversationId: null,
				agent: null,
				status: "idle",
				awaitingReply: false,
				comments: [],
				next: undefined,
			};
		const cursor = query.cursor ? Number(query.cursor) : undefined;
		const rows = await db
			.select({
				id: message.id,
				authorKind: message.authorKind,
				authorId: message.authorId,
				message: message.message,
				replyToId: message.replyToId,
				createdAt: message.createdAt,
			})
			.from(message)
			.where(
				and(
					eq(message.conversationId, conv.id),
					isNotNull(message.authorKind),
					cursor !== undefined && Number.isInteger(cursor)
						? lt(message.id, cursor)
						: undefined,
				),
			)
			.orderBy(desc(message.id))
			.limit(limit + 1);
		const page = rows.slice(0, limit);
		const mentions = page.length
			? await db
					.select()
					.from(messageMention)
					.where(
						inArray(
							messageMention.messageId,
							page.map((m) => m.id),
						),
					)
			: [];
		const mentionsOf = new Map<
			number,
			{ actorKind: ProjectMemberKind; actorId: string }[]
		>();
		for (const mention of mentions) {
			const list = mentionsOf.get(mention.messageId) ?? [];
			list.push({ actorKind: mention.actorKind, actorId: mention.actorId });
			mentionsOf.set(mention.messageId, list);
		}
		const cfg = await config();
		const agent = conv.agentId
			? {
					id: conv.agentId,
					name:
						cfg.agents.find((a) => a.id === conv.agentId)?.name ?? conv.agentId,
				}
			: null;
		return {
			conversationId: conv.id,
			agent,
			status: conv.status,
			awaitingReply: conv.awaitingReply,
			comments: page.map((row) => ({
				id: row.id,
				authorKind: row.authorKind,
				authorId: row.authorId,
				text: messageText(row.message as Message),
				message: row.message,
				mentions: mentionsOf.get(row.id) ?? [],
				attachments: commentAttachments(row.message),
				replyToId: row.replyToId,
				createdAt: row.createdAt,
			})),
			next: rows.length > limit ? String(page[page.length - 1].id) : undefined,
		};
	}

	/**
	 * Posts one comment into the Issue's hidden Conversation: a Viewer reads but does not write. A reply goes one level
	 * down; naming the assigned Agent wakes it, and a comment without it waits for the next Run.
	 */
	async function sendIssueComment(
		actorKind: ProjectMemberKind,
		actorId: string,
		projectId: string,
		issueId: string,
		input: {
			text: string;
			replyToId?: number;
			mentions?: { actorKind: ProjectMemberKind; actorId: string }[];
			attachments?: string[];
		},
	) {
		await requireWriter(actorKind, actorId, projectId);
		// an Agent's replies are written by its Runs, not through here
		if (actorKind !== "user")
			throw new ConversationError(
				"Only a User may comment",
				"actorId",
				"forbidden",
			);
		const conversationId = await ensureIssueConversation(
			actorId,
			projectId,
			issueId,
		);
		const conv = await db.query.conversation.findFirst({
			where: eq(conversation.id, conversationId),
		});
		if (!conv)
			throw new ConversationError(
				"Conversation not found",
				"conversationId",
				"not_found",
			);
		if (input.replyToId !== undefined) {
			const [parent] = await db
				.select({ replyToId: message.replyToId })
				.from(message)
				.where(
					and(
						eq(message.id, input.replyToId),
						eq(message.conversationId, conversationId),
						isNotNull(message.authorKind),
					),
				);
			if (!parent)
				throw new ConversationError(
					"This comment is not part of the Issue's conversation",
					"replyToId",
					"reply_not_found",
				);
			if (parent.replyToId !== null)
				throw new ConversationError(
					"A reply cannot be replied to",
					"replyToId",
					"reply_depth",
				);
		}
		const mentions = input.mentions ?? [];
		const wake =
			!!conv.agentId &&
			mentions.some(
				(mention) =>
					mention.actorKind === "agent" && mention.actorId === conv.agentId,
			);
		const cfg = await config();
		const result = await sendThread(
			actorId,
			{
				conversationId,
				text: input.text,
				mentions,
				attachments: input.attachments,
				replyToId: input.replyToId,
				wakeAgent: wake,
			},
			conv,
			cfg,
		);
		return { id: result.messageId, conversationId: result.id };
	}

	/**
	 * Assigns the Issue's Agent on its hidden Conversation; reassigning replaces it and existing comments keep their
	 * author. With `wake`, posts the Issue title as the assigning Actor's comment and starts a Run.
	 */
	async function setIssueAgent(
		actorKind: ProjectMemberKind,
		actorId: string,
		projectId: string,
		issueId: string,
		input: { agentId: string; wake?: boolean },
	) {
		await requireWriter(actorKind, actorId, projectId);
		const [found] = await db
			.select({ id: issue.id, title: issue.title })
			.from(issue)
			.where(and(eq(issue.id, issueId), eq(issue.projectId, projectId)));
		if (!found)
			throw new ProjectError("Issue not found", "issueId", "not_found");
		const [member] = await db
			.select({ sponsorUserId: projectMember.sponsorUserId })
			.from(projectMember)
			.where(
				and(
					eq(projectMember.projectId, projectId),
					eq(projectMember.actorKind, "agent"),
					eq(projectMember.actorId, input.agentId),
				),
			);
		if (!member)
			throw new ProjectError(
				"This Agent is not a Member of the Project",
				"agentId",
				"agent_not_pickable",
			);
		const cfg = await config();
		const turn = resolveTurn(cfg, input.agentId);
		if (!turn)
			throw new ConversationError(
				"This Agent is offline",
				"agentId",
				"agent_offline",
			);
		if (!turn.agent.pickable)
			throw new ConversationError(
				"This Agent cannot be picked",
				"agentId",
				"agent_not_pickable",
			);
		// an Agent comment conversation's user_id is its Agent Member's current Sponsor; comments are the acting User's
		const userId =
			actorKind === "user"
				? actorId
				: ((await agentSponsor(projectId, actorId)) ?? actorId);
		const conversationId = await ensureIssueConversation(
			userId,
			projectId,
			issueId,
		);
		const wake = input.wake ?? false;
		let messageId: number | undefined;
		await db.transaction(async (tx) => {
			await lockRoot(tx, conversationId);
			await tx
				.update(conversation)
				.set({
					agentId: input.agentId,
					userId: member.sponsorUserId as string,
					...(wake
						? {
								actorId:
									actorKind === "user"
										? actorId
										: (member.sponsorUserId as string),
							}
						: {}),
				})
				.where(eq(conversation.id, conversationId));
			if (!wake) return;
			const messageValue = {
				role: "user" as const,
				content: found.title,
				timestamp: Date.now(),
			};
			const [conv] = await tx
				.select({ status: conversation.status })
				.from(conversation)
				.where(eq(conversation.id, conversationId));
			if (conv?.status === "running") {
				await tx.insert(inbox).values({
					conversationId,
					message: {
						...messageValue,
						// `drain` writes the author from it, as for `sendThread`'s staged messages
						_threadAuthor: {
							actorKind,
							actorId,
							mentions: [],
						},
					},
					model: modelRef(turn.model),
					thinkingLevel: turn.thinking,
					wake: true,
				});
			} else {
				const [row] = await tx
					.insert(message)
					.values({
						conversationId,
						authorKind: actorKind,
						authorId: actorId,
						message: messageValue,
						model: modelRef(turn.model),
						thinkingLevel: turn.thinking,
					})
					.returning({ id: message.id });
				messageId = row.id;
			}
		});
		let runId: string | undefined;
		if (wake) {
			await ensureRun(conversationId, !!messageId);
			const [row] = await db
				.select({ jobId: conversation.jobId })
				.from(conversation)
				.where(eq(conversation.id, conversationId));
			runId = row?.jobId ?? undefined;
		}
		return { conversationId, runId };
	}

	return {
		/** Works on queued Runs in this process, each by `handler`, until the returned function is called. */
		serveRuns: (handler: RunHandler, options?: ServeOptions) =>
			serveRuns(
				{
					config,
					store,
					orrery,
					skillFiles,
					mcp,
					memoryService,
					purgeProject,
				},
				handler,
				options,
			),

		/** Queues again the Runs a crash left without a job: the api does this as it starts, as `serveRuns` does. */
		requeue,

		/** Deletes the Files still pending a day before `now`; the worker does this every hour. */
		sweepPendingFiles: (now?: Date) => sweepPendingFiles(store, now),

		/** The User's Library, newest first; optionally searched by name and filtered by origin and kind. */
		listFiles: (userId: string, query?: Parameters<typeof listFilesOf>[1]) =>
			listFilesOf(userId, query),

		/** A Library File of the User, streamed from object storage; undefined when it is not theirs or not `library`. */
		openLibraryFile: (userId: string, id: string) =>
			openLibraryFileOf(store, userId, id),

		/** Deletes a Library File of the User: its object first, then the File and every Attachment showing it. */
		deleteLibraryFile: (userId: string, id: string) =>
			deleteLibraryFileOf(store, userId, id),

		/** The User's Scheduled Tasks; their Firings run in `serveRuns`. */
		tasks: tasksOf(config),

		/** The browsers that receive the User's Alerts, pushed as their Runs end. */
		alerts,

		/** The Agents, with the Skills each offers; new Conversations only use `pickable` ones. None while no Model is enabled: they are offline. */
		async agentOptions() {
			const cfg = await config();
			if (!cfg.models.length) return [];
			const available = availableTools(cfg);
			return cfg.agents.map((a) => ({
				id: a.id,
				name: a.name,
				description: a.description,
				default: a.default,
				pickable: a.pickable,
				// the User may invoke those the Agent may not
				skills: turnSkills(cfg, a).map(({ name, description }) => ({
					name,
					description,
				})),
				// omitted `tools` means every Tool available now; an MCP Server shows by name
				tools: toolSummary(cfg, a, available).tools,
			}));
		},

		/** An Agent Member's Project config plus the read-only preview of its Agent Definition; Members only. */
		async projectAgentConfig(
			userId: string,
			projectId: string,
			agentId: string,
		) {
			const base = await getProjectAgentConfig(userId, projectId, agentId);
			const cfg = await config();
			const definition = cfg.agents.find((a) => a.id === agentId);
			if (!definition) return { ...base, definition: null };
			return {
				...base,
				definition: {
					instructions: definition.instructions,
					// every Skill the Agent Definition allows, even when unavailable now
					allowedSkills: [...definition.skills],
					skills: turnSkills(cfg, definition).map(({ name, description }) => ({
						name,
						description,
					})),
					...toolSummary(cfg, definition, availableTools(cfg)),
				},
			};
		},

		/** The enabled Models, with the thinking levels each offers, and the default one ("" while none is enabled). */
		async modelOptions() {
			const cfg = await config();
			const preferred = defaultModelOf(cfg);
			return {
				models: cfg.models.map((model) => ({
					ref: modelRef(model),
					name: model.name,
					thinking: resolveThinking(model),
				})),
				defaultModel: preferred ? modelRef(preferred) : "",
			};
		},

		/** The User's visible top-level Project Agent sessions, newest first; read-only. */
		async listAgentRuns(userId: string, query: ListAgentRunsQuery = {}) {
			const cfg = await config();
			const names = new Map(cfg.agents.map((a) => [a.id, a.name]));
			return listAgentRunsOf(userId, query, (id) => names.get(id) ?? id);
		},

		/** All of the User's visible Project Agent sessions, summarized per Project and Agent; read-only. */
		summarizeAgentRuns: (userId: string) => summarizeAgentRunsOf(userId),

		list: (userId: string) =>
			db
				.select(listed)
				.from(conversation)
				.leftJoin(
					contextProject,
					eq(contextProject.id, conversation.contextProjectId),
				)
				// personal Conversations and private Project Conversations only: an Issue's hidden comment
				// conversation is not listed. A Subagent's Conversation shows only within its parent, a Firing's
				// under its Scheduled Task.
				.where(
					and(
						isNull(conversation.projectId),
						eq(conversation.userId, userId),
						isNull(conversation.parentId),
						isNull(conversation.scheduledTaskId),
					),
				)
				.orderBy(desc(conversation.updatedAt)),

		detachAgent,
		ensureIssueConversation,
		listIssueComments,
		sendIssueComment,
		setIssueAgent,
		stopIssueConversation,
		createProjectConversation,
		listProjectConversations,
		markConversationRead,

		async get(userId: string, id: string) {
			// one statement, so one snapshot: a write across tables shows whole or not at all, such as a Background Call's end and its Notification
			// each list is one json value built in memory, which Postgres caps at 1 GB
			const {
				rows: [read],
			} = await db.execute<Read>(sql`
				select ${conversation.id}, ${conversation.agentId} "agentId", ${conversation.title}, ${conversation.status}, ${conversation.failure},
					${conversation.userId} "createdBy",
					${conversation.incognito}, ${conversation.unread}, ${conversation.awaitingReply} "awaitingReply", ${conversation.projectId} "projectId",
					${conversation.contextProjectId} "contextProjectId",
					${conversation.issueId} "issueId",
					(select count(*)::int from ${message} m
						where m.conversation_id = ${conversation.id}
							and m.id > coalesce((select cr.last_read_message_id from ${conversationRead} cr
								where cr.conversation_id = ${conversation.id} and cr.user_id = ${userId}), 0)) "unreadCount",
					(select coalesce(json_agg(json_build_object('id', ${message.id}, 'message', ${message.message}, 'model', ${message.model},
						'thinkingLevel', ${message.thinkingLevel}, 'subagentId', ${message.subagentId}, 'backgroundCallId', ${message.backgroundCallId},
						'origin', ${message.origin}, 'queued', false) order by ${message.id}), '[]')
						from ${message} where ${message.conversationId} = ${conversation.id}) messages,
					-- inputs the Run has yet to deliver show after what it has, with the inbox's ids, not a message's
					(select coalesce(json_agg(json_build_object('id', ${inbox.id}, 'message', ${inbox.message}, 'model', ${inbox.model},
						'thinkingLevel', ${inbox.thinkingLevel}, 'subagentId', ${inbox.subagentId}, 'backgroundCallId', ${inbox.backgroundCallId},
						'origin', ${inbox.origin}, 'queued', true) order by ${inbox.id}), '[]')
						from ${inbox} where ${inbox.conversationId} = ${conversation.id}) pending,
					(select coalesce(json_agg(${compaction.firstKeptMessageId}), '[]')
						from ${compaction} where ${compaction.conversationId} = ${conversation.id}) "compactedBefore",
					-- the whole tree's, so its panels drill down to Subagents of Subagents
					(select coalesce(json_agg(json_build_object('id', ${subagent.conversationId}, 'parentId', ${tree.parentId}, 'depth', ${tree.depth},
						'toolCallId', ${subagent.toolCallId}, 'number', ${subagent.number}, 'template', ${tree.agentId}, 'title', ${tree.title}, 'brief', ${subagent.brief},
						'outcome', ${subagent.outcome}) order by ${tree.depth}, ${subagent.number}), '[]')
						from ${subagent} join ${conversation} ${tree} on ${tree.id} = ${subagent.conversationId} where ${tree.rootId} = ${conversation.id}) subagents,
					(select json_build_object('note', ${timer.note}, 'ringsAt', ${timer.ringsAt})
						from ${timer} where ${timer.conversationId} = ${conversation.id}) timer,
					-- the whole tree's, each shown at the Tool call that made it
					(select coalesce(json_agg(json_build_object('id', ${backgroundCall.id}, 'conversationId', ${backgroundCall.conversationId},
						'toolCallId', ${backgroundCall.toolCallId}, 'mcpServerId', ${backgroundCall.mcpServerId}, 'toolName', ${backgroundCall.toolName},
						'status', ${backgroundCall.status}) order by ${backgroundCall.startedAt}), '[]')
						from ${backgroundCall} join ${conversation} ${tree} on ${tree.id} = ${backgroundCall.conversationId} where ${tree.rootId} = ${conversation.id}) calls
				from ${conversation} where ${conversation.id} = ${id} and ${readable(userId)}`);
			if (!read) return undefined;
			const {
				messages,
				pending,
				compactedBefore,
				subagents,
				timer: set,
				calls,
				projectId,
				contextProjectId,
				unreadCount,
				...conv
			} = read;
			// a private Project Conversation is about its Project, never a Project-scoped conversation
			const scopeProjectId = projectId ?? contextProjectId;
			const owner = scopeProjectId
				? await getProject(userId, scopeProjectId)
				: undefined;
			const cfg = await config();
			return {
				id: conv.id,
				agentId: conv.agentId,
				createdBy: conv.createdBy,
				title: conv.title,
				status: conv.status,
				/** Why the last Run failed, while it stands failed; null otherwise. */
				failure: conv.status === "failed" ? (conv.failure ?? "error") : null,
				incognito: conv.incognito,
				unread: conv.unread,
				awaitingReply: conv.awaitingReply,
				/** The Project the Conversation is about, its User's role and whether it is read-only; null otherwise. */
				project:
					owner && scopeProjectId
						? {
								id: scopeProjectId,
								name: owner.name,
								role: owner.role,
								state: owner.state,
							}
						: null,
				/** A private Project Conversation: only its User reads it, never the Project's other Members. */
				private: !!contextProjectId,
				contextProjectId,
				/** The Issue whose hidden comment feed this is; null for a private Project Conversation. */
				issueId: conv.issueId,
				/** Unread messages for a private Project Conversation; Issue comments have no per-user unread. */
				unreadCount: contextProjectId ? unreadCount : 0,
				// the Agent was removed from config or has no Model left
				readOnly: !resolveTurn(cfg, conv.agentId),
				messages: [...messages, ...pending].map((m) => ({
					...m,
					message: m.message as Message,
				})),
				compactedBefore,
				subagents,
				/** The Timer set to ring, if any: the Conversation stays idle until it does. */
				timer: set ? { note: set.note, ringsAt: new Date(set.ringsAt) } : null,
				/** The tree's Background Calls, with the name of their MCP Server (its id once it is gone). */
				backgroundCalls: calls.map((c) => ({
					...c,
					mcpServerName:
						cfg.allMcpServers[c.mcpServerId]?.name ?? c.mcpServerId,
				})),
			};
		},

		/** Starts a Conversation with no messages yet, so attachments can be uploaded before the first one is sent. */
		async start(
			userId: string,
			agentId: string,
			{ incognito = false }: { incognito?: boolean } = {},
		) {
			const cfg = await config();
			const turn = resolveTurn(cfg, agentId);
			if (!turn)
				throw new ConversationError(
					"This Agent is offline",
					"agentId",
					"agent_offline",
				);
			if (!turn.agent.pickable)
				throw new ConversationError(
					"This Agent cannot be picked",
					"agentId",
					"agent_not_pickable",
				);
			const [row] = await db
				.insert(conversation)
				.values({ userId, actorId: userId, agentId, incognito })
				.returning({ id: conversation.id });
			return row.id;
		},
		/**
		 * Streams one attachment into object storage, to go with a message sent later, renamed when the name is taken in the Conversation;
		 * returns its name. Undefined when the Conversation is not the user's.
		 * Throws UploadTooLarge past MAX_UPLOAD_BYTES, and whatever object storage fails with.
		 */
		async upload(
			userId: string,
			id: string,
			name: string,
			body: ReadableStream<Uint8Array>,
			{ signal }: { signal?: AbortSignal } = {},
		) {
			const conv = await owned(userId, id);
			// a Subagent's Conversation is the Agent's to write to, not the User's
			if (!conv || conv.parentId) return undefined;
			await writableConversationOrThrow(userId, conv);
			if (!resolveTurn(await config(), conv.agentId))
				throw new ConversationError(
					"This Agent is offline",
					"file",
					"agent_offline",
				);
			const stored = await storeAttachment(store, conv, name, body, {
				signal,
				origin: "upload",
			});
			return { name: stored.name };
		},

		/**
		 * Puts a user message in the inbox (starting a Conversation when there is no id) and has the Agent reply.
		 * Refused once the User's Spending Limit is used up.
		 */
		async send(userId: string, input: SendInput) {
			const idInput = input.conversationId;
			const cfg = await config();
			const existing = idInput ? await owned(userId, idInput) : undefined;
			// the User cannot write to a Subagent: only the Agent that started it can
			if (idInput && (!existing || existing.parentId))
				throw new ConversationError(
					"Conversation not found",
					"conversationId",
					"not_found",
				);
			if (existing) await writableConversationOrThrow(userId, existing);
			// only a private Project Conversation references Issues and Project Files
			if (input.references && !existing?.contextProjectId)
				throw new ConversationError(
					"Only a Project conversation may reference Issues and Files",
					"references",
					"references_not_allowed",
				);
			// a private Project Conversation sends as personal, with its Project's references and the Agent woken
			if (existing?.contextProjectId)
				return (await sendProjectConversation(userId, input, existing, cfg)).id;
			// an Issue's hidden comment Conversation has its own send rules: comments, mentions and waking its Agent
			if (existing?.projectId)
				return (await sendThread(userId, input, existing, cfg)).id;
			if ((await spendingLimitStatus(userId))?.reached)
				throw new ConversationError(
					SPENDING_LIMIT_USED_UP,
					"text",
					"spending_limit_reached",
				);
			// the Agent is fixed once a Conversation has messages
			const agentId = existing?.agentId ?? input.agentId ?? cfg.defaultAgent.id;
			const turn = resolveTurn(cfg, agentId, input);
			if (!turn)
				throw new ConversationError(
					"This Agent is offline",
					"agentId",
					"agent_offline",
				);
			// existing Conversations keep their Agent even after it stops being pickable
			if (!existing && !turn.agent.pickable)
				throw new ConversationError(
					"This Agent cannot be picked",
					"agentId",
					"agent_not_pickable",
				);
			const content = await expandSkill(cfg, turn.agent, input.text);
			const attached = await sendAttachments(
				{ store, orrery },
				existing?.id,
				input.attachments ?? [],
				{
					sandboxProvider: cfg.sandboxProvider,
					// as the toolbox offers Parse: listed by the Agent and served by a Document Parser
					parse: turn.agent.tools.includes("parse") && !!cfg.tools.parse,
				},
			);

			const conversationId = await db.transaction(async (tx) => {
				let id = existing?.id;
				// while a Run goes, it delivers this at its next step boundary; the lock keeps it from going idle past it
				if (id) {
					await lockRoot(tx, id);
					// a User message renews the Agent's Subagent budget and Timer rings (leaving its Timer set), answers its Question, and the User is back unless it came from elsewhere
					await tx
						.update(conversation)
						.set({
							actorId: userId,
							subagentsSinceUser: 0,
							timerRingsSinceUser: 0,
							awaitingReply: false,
							unattended: !!input.origin,
						})
						.where(eq(conversation.id, id));
				} else {
					[{ id }] = await tx
						.insert(conversation)
						.values({
							userId,
							actorId: userId,
							agentId,
							incognito: input.incognito,
							unattended: !!input.origin,
						})
						.returning({ id: conversation.id });
					// a session's redelivered first event waits here for the one that got in first, then starts nothing
					if (
						input.session &&
						!(
							await tx
								.insert(integrationSession)
								.values({
									kind: input.session.kind,
									sessionId: input.session.id,
									conversationId: id,
								})
								.onConflictDoNothing()
								.returning()
						).length
					)
						throw new ConversationError(
							"This session already has a Conversation",
							"session",
							"session_open",
						);
				}
				await tx.insert(inbox).values({
					conversationId: id,
					message: attached
						? {
								role: "user",
								content: [
									{ type: "text", text: content },
									{ type: "text", text: attached.text },
								],
								// the User sees their names in place of the second text
								attachments: attached.attachments,
								timestamp: Date.now(),
							}
						: { role: "user", content, timestamp: Date.now() },
					model: modelRef(turn.model),
					thinkingLevel: turn.thinking,
					origin: input.origin,
					wake: true,
				});
				return id;
			});
			await ensureRun(conversationId);
			return conversationId;
		},

		/** Re-runs a failed reply to the last user message, or one that asked a Question, which it withdraws; false when the Conversation is not the user's. */
		async retry(userId: string, id: string) {
			const conv = await writableConversation(userId, id);
			if (!conv) return false;
			await requireCreatorOrOwner(userId, conv);
			if (!resolveTurn(await config(), conv.agentId))
				throw new ConversationError(
					"This Agent is offline",
					"id",
					"agent_offline",
				);
			const jobId = newJobId();
			const dropped = await db.transaction(async (tx) => {
				const claimed = await tx
					.update(conversation)
					.set({
						status: "running",
						jobId,
						awaitingReply: false,
						// the Retrier's Run acts as them
						actorId: userId,
					})
					.where(
						and(
							eq(conversation.id, id),
							or(
								eq(conversation.status, "failed"),
								and(
									eq(conversation.status, "idle"),
									eq(conversation.awaitingReply, true),
								),
							),
						),
					)
					.returning({ id: conversation.id });
				if (!claimed.length)
					throw new ConversationError(
						"Nothing to retry",
						"id",
						"nothing_to_retry",
					);
				// the Background Calls it made go with it, cancelled once it is gone
				const calls = await runningCalls(
					tx,
					and(
						eq(backgroundCall.conversationId, id),
						sql`${backgroundCall.messageId} > (select max(id) from ${message} where ${message.conversationId} = ${id} and ${message.message}->>'role' = 'user')`,
					),
				);
				// the files the withdrawn reply attached: a conversation File goes with it, a library File stays
				const withdrawn = await tx.execute<{
					id: string;
					key: string;
					scope: string;
				}>(
					sql`select f.id, f.key, f.scope from ${attachment} a join ${libraryFile} f on f.id = a.file_id
						where a.conversation_id = ${id} and a.message_id > (select max(id) from ${message} where ${message.conversationId} = ${id} and ${message.message}->>'role' = 'user')`,
				);
				// drop the failed reply, if one was saved, with the Subagents it started
				await tx.execute(
					sql`delete from ${message} where ${message.conversationId} = ${id} and ${message.id} > (select max(id) from ${message} where ${message.conversationId} = ${id} and ${message.message}->>'role' = 'user')`,
				);
				// with the Subagents those started in turn, and their Background Calls
				const dropped = sql`with recursive dropped as (
							select id from ${conversation} where ${conversation.parentId} = ${id} and ${conversation.createdAt} >= (select max(created_at) from ${message} where ${message.conversationId} = ${id})
							union all
							select c.id from conversation c join dropped on c.parent_id = dropped.id
						)`;
				const theirs = await runningCalls(
					tx,
					sql`${backgroundCall.conversationId} in (${dropped} select id from dropped)`,
				);
				// the Incognito Files those Conversations produced go too
				const treeFiles = await tx.execute<{ id: string }>(
					sql`${dropped} select f.id from ${libraryFile} f where f.scope = 'conversation' and f.source_conversation_id in (select id from dropped)`,
				);
				const removing = [
					...withdrawn.rows
						.filter((f) => f.scope === "conversation")
						.map((f) => f.id),
					...treeFiles.rows.map((f) => f.id),
				];
				// before the Messages and Conversations above, whose Attachments the Files' deletion takes with it
				const files = removing.length
					? await tx
							.delete(libraryFile)
							.where(inArray(libraryFile.id, [...new Set(removing)]))
							.returning({ key: libraryFile.key })
					: [];
				const subagents = await tx.execute<{
					id: string;
					sandboxId: string | null;
				}>(
					sql`${dropped} delete from ${conversation} where ${conversation.id} in (select id from dropped) returning id, sandbox_id as "sandboxId"`,
				);
				return {
					subagents: subagents.rows,
					keys: files.map((f) => f.key),
					calls: [...calls, ...theirs],
				};
			});
			// their Runs stop; with their Conversation gone they save nothing more
			await requestStop(dropped.subagents.map((d) => d.id));
			await askToCancel(config, dropped.calls, mcp);
			await deleteSandboxes(dropped.subagents.map((d) => d.sandboxId));
			// the withdrawn Files' objects; the Library's Files and their bytes stay
			await deleteKeys(store, dropped.keys);
			// no job of its would fail it
			await enqueue(id).catch((error) => failUnqueued(id, jobId, error));
			return true;
		},

		/**
		 * Drops this Conversation's Run while it is still queued, or else asks whichever worker runs it to abort it.
		 * Then its Subagents stop too, without waking it: after the Run, so it starts none past this. Its Timer and its Background Calls are cancelled.
		 * False when the Conversation is not the user's; else the job of the Run it stopped, or of its last Run when none was going.
		 */
		async stop(userId: string, id: string) {
			const conv = await writableConversation(userId, id);
			if (!conv) return false;
			await requireCreatorOrOwner(userId, conv);
			return stopConversation(conv);
		},

		/**
		 * Stops every top-level Conversation of the Project as a User's Stop would, without the User checks an archive has
		 * already made: their Runs, Subagents, Background Calls and Timers. Nothing to stop is not an error.
		 */
		stopProject,

		/**
		 * Deletes an MCP Server at an Admin's request: cancels its Background Calls while it can still be asked, ending them failed,
		 * deletes it with its Connections (revoked in the background once committed), then removes it from every Agent Definition.
		 */
		async deleteMcpServer(mcpServerId: string) {
			await endBackgroundCallsOf(config, mcpServerId, mcp);
			const cleared = await mcpServers.write((tx) =>
				deleteMcpServer(tx, mcpServerId),
			);
			if (cleared.length) void revokeConnections(cleared, { fetch });
			await agents.forget({ tool: mcpToolRef(mcpServerId) });
		},

		/** Cancels the Conversation's Timer at the User's request. False when the Conversation is not the user's. */
		async cancelTimer(userId: string, id: string) {
			if (!(await writableConversation(userId, id))) return false;
			await cancelTimer(id);
			return true;
		},

		/**
		 * Cancels the Background Call of the Tool call `toolCallId` in the user's Conversation or one of its Subagents, at the User's request.
		 * False when the Conversation is not the user's, or the call has ended.
		 */
		async cancelBackgroundCall(userId: string, id: string, toolCallId: string) {
			if (!(await writableConversation(userId, id))) return false;
			return cancelBackgroundCall(config, id, toolCallId, mcp);
		},

		/** The User opened the Conversation: it is no longer Unread; a Viewer may read it but not mark it. */
		async seen(userId: string, id: string) {
			if (!(await writableConversation(userId, id))) return false;
			const seen = await db
				.update(conversation)
				.set({ unread: false })
				.where(eq(conversation.id, id))
				.returning({ id: conversation.id });
			return seen.length > 0;
		},

		/** False when the Conversation is not the user's; a Viewer may not rename, an Editor only their own. */
		async rename(userId: string, id: string, title: string) {
			const conv = await writableConversation(userId, id);
			if (!conv) return false;
			await requireCreatorOrOwner(userId, conv);
			const renamed = await db
				.update(conversation)
				.set({ title, titleEdited: true })
				.where(eq(conversation.id, id))
				.returning({ id: conversation.id });
			return renamed.length > 0;
		},

		/** False when the Conversation is not the user's; a Viewer may not delete, an Editor only their own. */
		async delete(userId: string, id: string) {
			const conv = await writableConversation(userId, id);
			if (!conv) return false;
			await requireCreatorOrOwner(userId, conv);
			return deleteConversation(id);
		},

		purgeProject,

		/**
		 * An Attachment of the user's Conversation, a Subagent's included, by name, streamed from object storage:
		 * a User's upload, or a file the Agent attached as it was then, whatever its Sandbox holds now.
		 */
		async openFile(
			userId: string,
			id: string,
			name: string,
		): Promise<
			| {
					file: {
						name: string;
						size: number;
						body: ReadableStream<Uint8Array>;
					};
			  }
			| { error: "not_found" }
		> {
			// a Subagent's Conversation carries its parent's userId
			if (!(await owned(userId, id))) return { error: "not_found" };
			const [row] = await db
				.select({ key: libraryFile.key })
				.from(attachment)
				.innerJoin(libraryFile, eq(libraryFile.id, attachment.fileId))
				.where(
					and(eq(attachment.conversationId, id), eq(attachment.name, name)),
				);
			const object = row && (await store.get(row.key));
			return object ? { file: { name, ...object } } : { error: "not_found" };
		},

		/**
		 * Reverses, in the Memory Service, the Memory change of the Agent's Tool call `toolCallId` in the user's Conversation (the change id
		 * its result's `details` keep), and marks that call's result `undone`. Refuses when the Memory changed since, so a later change is
		 * never lost; a result with no change id, as those written before the Memory Service have, is `not_found`.
		 */
		async undoMemory(
			userId: string,
			id: string,
			toolCallId: string,
		): Promise<{ error?: Undone }> {
			if (!memoryService) return { error: "not_found" };
			if (!(await writableConversation(userId, id)))
				return { error: "not_found" };
			const where = and(
				eq(message.conversationId, id),
				sql`${message.message} @> ${JSON.stringify({ role: "toolResult", toolCallId })}::jsonb`,
			);
			const [row] = await db
				.select({ message: message.message })
				.from(message)
				.where(where);
			const result = row?.message as Message | undefined;
			const change =
				result?.role === "toolResult" &&
				(MEMORY_CHANGES as readonly string[]).includes(result.toolName)
					? (result.details as { change?: unknown } | undefined)?.change
					: undefined;
			if (typeof change !== "string") return { error: "not_found" };
			const error = await memoryService.forUser(userId).undo(change);
			// undone already, as when marking it failed after the service undid it: marked now, so retrying is safe
			if (error && error !== "undone") return { error };
			await db
				.update(message)
				.set({
					message: sql`jsonb_set(${message.message}, '{details,undone}', 'true')`,
				})
				.where(where);
			await saved(id);
			return {};
		},

		/**
		 * A Subagent's transcript, loaded when its panel opens, each message with the Subagent or Background Call
		 * whose Notification it is; undefined when it is not the user's.
		 */
		async subagentTranscript(userId: string, id: string) {
			if (!(await ownedSubagent(userId, id))) return undefined;
			const rows = await db
				.select({
					message: message.message,
					subagentId: message.subagentId,
					backgroundCallId: message.backgroundCallId,
				})
				.from(message)
				.where(eq(message.conversationId, id))
				.orderBy(asc(message.id));
			return rows.map((r) => ({ ...r, message: r.message as Message }));
		},

		/** Stops one Subagent at the User's request; like the Agent's subagent_stop, it does not wake the parent. False when it is not the user's. */
		async stopSubagent(userId: string, id: string) {
			const row = await ownedSubagent(userId, id);
			if (!row) return false;
			await writableConversationOrThrow(userId, row);
			await requireCreatorOrOwner(userId, {
				userId: row.ownerId,
				projectId: row.projectId,
			});
			await stopSubagents(row.parentId, cancelStopped(config, mcp), [
				row.number,
			]);
			return true;
		},

		/**
		 * A Conversation's ConversationEvents as server-sent events, relayed from Postgres NOTIFY.
		 * Clients load saved messages first and then follow this stream; a reply is stored only once it ends (finished or stopped).
		 * Undefined when the Conversation is not the user's.
		 */
		async subscribe(userId: string, id: string, signal: AbortSignal) {
			const conv = await owned(userId, id);
			if (!conv) return undefined;
			// a removed Collaborator learns of it on the Project's access channel, not on every delta
			const projectId = conv.projectId;
			// shortcut: one Postgres connection per open stream; move to a shared LISTEN connection if streams pile up
			const client = new pg.Client({
				connectionString: process.env.DATABASE_URL,
			});
			await client.connect();
			// the id is a uuid read back from the database, safe to quote as an identifier
			await client.query(`LISTEN "${conversationChannel(id)}"`);
			if (projectId)
				await client.query(`LISTEN "${projectAccessChannel(projectId)}"`);
			const encoder = new TextEncoder();
			let ping: ReturnType<typeof setInterval>;
			return new ReadableStream<Uint8Array>({
				start(controller) {
					const close = () => {
						clearInterval(ping);
						// NOTIFYs still arrive until the connection has ended
						client.removeAllListeners("notification");
						void client.end();
						try {
							controller.close();
						} catch {} // already closed
					};
					client.on("notification", (n) => {
						// the Conversation may have lost this reader: re-check it, not only the Project
						if (projectId && n.channel === projectAccessChannel(projectId)) {
							void owned(userId, id).then(
								(conv) => {
									if (!conv) close();
								},
								() => close(),
							);
							return;
						}
						controller.enqueue(encoder.encode(`data: ${n.payload}\n\n`));
					});
					client.on("error", close);
					signal.addEventListener("abort", close);
					// the client may have gone while the connection was opening
					if (signal.aborted) return close();
					// keeps proxies from closing an idle stream
					ping = setInterval(
						() => controller.enqueue(encoder.encode(": ping\n\n")),
						15_000,
					);
				},
				cancel() {
					clearInterval(ping);
					client.removeAllListeners("notification");
					void client.end();
				},
			});
		},
	};
}

export type Conversations = ReturnType<typeof createConversations>;
