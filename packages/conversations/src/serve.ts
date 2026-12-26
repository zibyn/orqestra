import type { Message } from "@earendil-works/pi-ai";
import {
	effectiveToolScope,
	resolveTurn,
	restrictSkillSelection,
	subagentInstructions,
	type ToolConnectionState,
	type ToolScope,
} from "@orqestra/agents";
import { db, type Tx } from "@orqestra/db";
import {
	attachment,
	backgroundCall,
	compaction,
	conversation,
	firing,
	type InputSource,
	type IntegrationKind,
	type IssueCommentOrigin,
	inbox,
	integrationSession,
	issueDeliverable,
	issueQuestion,
	link,
	message,
	skill,
	skillVersion,
	subagent,
	timer,
	type UsagePurpose,
	usage,
	workspaceMember,
} from "@orqestra/db/schema";
import type { ObjectStore } from "@orqestra/db/store";
import type { SandboxClient } from "@orqestra/integrations";
import {
	type AddressResolver,
	type BackgroundCallStart,
	type ConnectionStore,
	closeConversationApprovals,
	connectionStatus,
	expirePersonalMcpApprovals,
	type McpAccess,
	type PersonalMcpPolicy,
	type PersonalMcpRun,
	type PersonalMcpServers,
} from "@orqestra/mcp";
import { type MemoryService, memoryOn, type RunMemory } from "@orqestra/memory";
import {
	modelRef,
	type StreamSimple,
	type ThinkingLevel,
} from "@orqestra/models";
import { skillInstructions } from "@orqestra/skills";
import type { SkillFile } from "@orqestra/skills/shared";
import { runIsolatedScript, type SandboxProvider } from "@orqestra/tools";
import {
	deletingWorkspaces,
	getIssue,
	getWorkspace,
	getWorkspaceAgentConfig,
	lockIssue,
	recordAgentAttention,
	requireOpenIssue,
	updateWorkspace,
	WorkspaceError,
	type WorkspaceRole,
} from "@orqestra/workspaces";
import { createPostgresBackend, Worker } from "bullmq";
import {
	and,
	asc,
	desc,
	eq,
	exists,
	gt,
	gte,
	inArray,
	isNotNull,
	isNull,
	lt,
	or,
	sql,
} from "drizzle-orm";
import { alertRun } from "./alerts.ts";
import {
	BACKGROUND_CALLS_QUEUE,
	cancelStopped,
	cancelStoppedCalls,
	pollBackgroundCall,
	requeueBackgroundCalls,
	startBackgroundCall,
} from "./background-calls.ts";
import { metered, providerLimiter } from "./metered.ts";
import { type Recall, recallOf } from "./recall.ts";
import {
	AGENT_RUNS_QUEUE,
	type ConversationEvent,
	claimRun,
	drain,
	type Ended,
	endRun,
	endSubagent,
	enqueue,
	enqueueWorkspacePurge,
	ensureRun,
	executionState,
	FIRINGS_QUEUE,
	failRun,
	lastModel,
	lockRoot,
	notify,
	previousReport,
	STOP_CHANNEL,
	SUBAGENT_RUNS_QUEUE,
	spend,
	stopSubagents,
	subagentOf,
	tellFailedRuns,
	WORKSPACE_PURGES_QUEUE,
	wakeAfter,
} from "./runs.ts";
import { ensureSandbox } from "./sandbox.ts";
import type { PersonalSkillBinding } from "./shared.ts";
import {
	type AgentMessageMetadata,
	agentMessageOf,
	askedQuestion,
	parseDeliverySubmission,
	publicMessageText,
} from "./shared.ts";
import { sharedCommentsId } from "./shared-comments.ts";
import type { Snapshots } from "./snapshots.ts";
import { spendingLimitStatus } from "./spending.ts";
import { fire } from "./tasks.ts";
import { cancelTimer, ring, setTimer, TIMERS_QUEUE } from "./timers.ts";
import {
	freeName,
	storeAttachment,
	sweepPendingFiles,
	uploadPath,
} from "./uploads.ts";

export class NoSuchSubagent extends Error {
	override name = "NoSuchSubagent";
	constructor(readonly number: number) {
		super(`There is no subagent ${number}`);
	}
}
export class NoSuchTemplate extends Error {
	override name = "NoSuchTemplate";
	constructor(readonly template: string) {
		super(`There is no template "${template}"`);
	}
}
/** The reason an Unattended Run's signal aborts with once it has run past the Limits' wall-clock time: a stop, but not the User's. */
export class RunTimedOut extends Error {
	override name = "RunTimedOut";
	constructor(readonly seconds: number) {
		super(`The unattended Run ran past its ${seconds}-second limit`);
	}
}

/** A Workspace Run's Workspace: its Brief as the Run started, and the top-level Agent's way to read or replace it. */
export type RunWorkspace = {
	id: string;
	name: string;
	/** The Brief as it stood when the Run started; a later edit applies from the next Run. */
	brief: string;
	/** The Agent Member's Workspace guidance as it stood when the Run started; empty when none. */
	guidance: string;
	/** The Run's User may write the Workspace: an Owner or Editor of an active Workspace. */
	canWrite: boolean;
	/** The Brief stored now, rather than the Run-start snapshot. */
	readBrief(): Promise<string>;
	/** Replaces the Brief whole and returns the new value. */
	updateBrief(text: string): Promise<string>;
};

export type Turn = NonNullable<ReturnType<typeof resolveTurn>>;

/**
 * Who is acting in what situation for Personal Tools: only a User-initiated top-level personal Conversation (not
 * Incognito) gets the speaker's own Tools. A Workspace, Integration, Scheduled Task, background trigger or Subagent
 * keeps its existing platform-only meaning.
 */
export type ToolScenario =
	| "personal"
	| "incognito"
	| "workspace"
	| "integration"
	| "scheduled"
	| "background"
	| "subagent";

export interface ToolScenarioContext {
	/** The Conversation is a Subagent's. */
	isSubagent: boolean;
	/** The root Conversation belongs to a Workspace (or is an Issue's). */
	workspace: boolean;
	/** The root Conversation is an Integration Session's. */
	integration: boolean;
	/** A Scheduled Task's Firing started the root Conversation. */
	scheduled: boolean;
	incognito: boolean;
	/** The root Conversation is Unattended. */
	unattended: boolean;
	/** The input that woke this Run came from a system, Agent or external source rather than the User's own message. */
	nonUserTrigger: boolean;
}

export function toolScenario(context: ToolScenarioContext): ToolScenario {
	if (context.isSubagent) return "subagent";
	if (context.workspace) return "workspace";
	if (context.integration) return "integration";
	if (context.scheduled) return "scheduled";
	if (context.incognito) return "incognito";
	if (context.unattended || context.nonUserTrigger) return "background";
	return "personal";
}

/**
 * The per-User OAuth Connections of an MCP snapshot, read locally without probing any server; a server whose
 * Connection cannot be read is treated as needing reconnection.
 */
export async function oauthConnectionStates(
	platform: Pick<Snapshots, "mcpServers">,
	connections: ConnectionStore | undefined,
	userId: string,
): Promise<(serverId: string) => ToolConnectionState> {
	const states: Record<string, ToolConnectionState> = {};
	await Promise.all(
		Object.entries(platform.mcpServers)
			.filter(([, server]) => server.auth === "oauth")
			.map(async ([id]) => {
				if (!connections) {
					states[id] = "none";
					return;
				}
				try {
					const connection = await connections.connection(userId, id);
					states[id] = connection ? connectionStatus(connection) : "none";
				} catch (error) {
					console.error(
						`Reading the Connection of ${userId} to MCP Server "${id}" failed`,
						error,
					);
					states[id] = "needs_reconnect";
				}
			}),
	);
	return (serverId) => states[serverId] ?? "none";
}
/**
 * What a Run's Agent was shown of its User's Memory, kept in the Conversation for the next Runs to start from: a `snapshot` (the Memory
 * Overview and Index) or the `changes` since the one before, at the Memory Service's rev `rev`. No Recall finds it, and no User sees it as said.
 */
export type MemoryMessage = {
	role: "memory";
	kind: "snapshot" | "changes";
	text: string;
	rev: string;
	timestamp: number;
};
export type TranscriptMessage = {
	id: number;
	message: Message | MemoryMessage;
	createdAt: Date;
	/** The public Issue comment input this message delivered, when one woke the Run. */
	issueCommentOrigin?: IssueCommentOrigin | null;
	/** The input's source, authority and scope, for an Issue execution input. */
	inputSource?: InputSource | null;
	/** The Issue execution input round and batch whose boundary this message belongs to. */
	inputRoundId?: string | null;
	inputBatchId?: string | null;
	inputBatchKind?: "start" | "append" | null;
};
/** A Conversation's messages up to the Run's first inputs, and its latest compaction. */
export type Transcript = {
	messages: TranscriptMessage[];
	compaction?: { summary: string; firstKeptId: number; createdAt: Date };
};

/** One input of the current Issue execution round, with its order, batch boundary and source authority. */
export type RunInputItem = {
	messageId: number;
	/** 0-based position among the current round's inputs. */
	position: number;
	roundId: string;
	batchId: string;
	batchKind: "start" | "append";
	source: InputSource;
};
/** The inputs one drain of a Run consumed: a start batch or a mid-Run append, within a round. */
export type RunInputBatch = {
	id: string;
	kind: "start" | "append";
	messageIds: number[];
};
/** A Question an Issue execution asked or answered, with its stable ids. */
export type RecoveredQuestion = {
	id: string;
	question: string;
	suggestions: string[];
	status: "pending" | "answered" | "withdrawn";
	publicMessageId: number | null;
	sourceMessageId: number | null;
	answerCommentId: number | null;
	answeredAt: Date | null;
	withdrawnAt: Date | null;
	createdAt: Date;
};
/** A Subagent of the execution tree, whether its work is still unfinished or its outcome is known. */
export type RecoveredSubagent = {
	conversationId: string;
	number: number;
	toolCallId: string;
	outcome: string;
	result: string | null;
	state: "finished" | "unfinished";
};
/** A Background Call of the execution tree, whether it still runs or its status is known. */
export type RecoveredBackgroundCall = {
	id: string;
	conversationId: string;
	mcpServerId: string;
	toolCallId: string;
	toolName: string;
	status: string;
	state: "finished" | "unfinished";
};
/** An explicit delivery made by the execution, with its stable delivery key and public comment. */
export type RecoveredDelivery = {
	id: string;
	deliveryKey: string;
	publicMessageId: number | null;
	sourceMessageId: number | null;
	links: { id: string; url: string; title: string }[];
	basisBodyVersion: number | null;
	reviewedBodyVersion: number | null;
	reviewedAt: Date | null;
	reviewedById: string | null;
	createdAt: Date;
};
/** A Tool call of a dropped attempt whose result was recorded before the attempt was abandoned. */
export type RecoveredAction = {
	toolCallId: string;
	toolName: string;
	messageId: number;
	isError: boolean;
	result: string;
};
/** Something the current round cannot verify: old input provenance or a dropped Tool call's result. */
export type RecoveryGap =
	| {
			kind: "legacy_input";
			reason: string;
			messageId?: number;
	  }
	| {
			kind: "unknown_action";
			toolCallId: string;
			toolName: string;
			messageId: number;
	  };
/** The minimal facts needed to resume an Issue execution without rebuilding its history. */
export type RunRecovery = {
	roundId: string | null;
	/** The Question the current round's inputs answer or ask, when one is referenced. */
	question?: RecoveredQuestion;
	/** The pending Question this execution is waiting on, if any. */
	pendingQuestion?: RecoveredQuestion;
	subagents: RecoveredSubagent[];
	backgroundCalls: RecoveredBackgroundCall[];
	timer?: { note: string; ringsAt: Date };
	deliveries: RecoveredDelivery[];
	recordedActions: RecoveredAction[];
	gaps: RecoveryGap[];
};
/** Streaming events of the reply under way; the Conversation they belong to is the Run's. */
export type StreamEvent =
	| { type: "start" }
	| { type: "delta"; kind: "text" | "thinking"; index: number; delta: string };

/** A span's W3C trace context (`traceparent`), as the worker's tracer injects it, kept so a Run in another job can continue or link to it. */
export type TraceCarrier = Record<string, string>;

/** A public comment on an Issue, as its Agent's Run context reads it. */
export type PublicIssueComment = {
	id: number;
	authorKind: "user" | "agent";
	authorId: string;
	text: string;
	replyToId: number | null;
	sourceConversationId: string | null;
	createdAt: Date;
	attachments?: { name: string; path: string }[];
	agentMessage?: AgentMessageMetadata | null;
};

/** The files a public comment was sent with. */
const publicCommentAttachments = (value: unknown) => {
	const attachments = (
		value as { attachments?: { name: string; path: string }[] } | null
	)?.attachments;
	return Array.isArray(attachments) ? attachments : [];
};

/** A personal Skill the model may load on demand in this Run: only its stable reference, source, name and description. */
export type PersonalSkillCandidate = {
	id: string;
	name: string;
	description: string;
	source: "personal";
};

/** A personal Skill version loaded in this Run: the selected version, bound for every read of the package. */
export type PersonalSkillSelection = {
	id: string;
	name: string;
	source: "personal";
	versionId: number;
	version: number;
};

export type PersonalSkillLoad = {
	skill: PersonalSkillSelection;
	kind: "body" | "reference";
	/** Package-relative path when reading a reference file. */
	path?: string;
	content: string;
};

/** A personal Skill script run in an isolated temporary Sandbox, with its cleanup evidence. */
export type PersonalScriptResult = {
	skill: PersonalSkillSelection;
	script: string;
	status:
		| "ok"
		| "failed"
		| "timed_out"
		| "stopped"
		| "start_failed"
		| "cleanup_failed";
	exitCode: number | null;
	cause: string;
	stdout: string;
	stderr: string;
	truncated: boolean;
	/** Stable failure reason code, never Provider details or credentials. */
	reason?: string;
	cleanup: { sandboxId?: string; deleted: boolean };
};

/** The personal Skill access of one Run, rechecking the owner and version before every load or script run. */
export type PersonalSkillsRun = {
	candidates: PersonalSkillCandidate[];
	/** Personal Skills the User explicitly selected with /skill: in this Run's message, pinned to that version. */
	explicit: { id: string; name: string }[];
	/** Loads the selected Skill's body, or one reference at a package-relative path. */
	load(request: { skillId: string; path?: string }): Promise<PersonalSkillLoad>;
	/** Runs a selected version's script in a fresh isolated temporary Sandbox; absent when no isolation is configured. */
	runScript?: (request: {
		skillId: string;
		script: string;
		input?: string;
		signal?: AbortSignal;
	}) => Promise<PersonalScriptResult>;
};

type PersonalScriptEnvironment = {
	provider: SandboxProvider & { scriptTemplate: string };
	client: SandboxClient;
};

/** One Run, as its handler sees it: what to reply to, and every way to save or show the reply. */
export type RunHandle = {
	conversationId: string;
	/** The job running it: the Run's own, which an Integration Session's turn is closed for. */
	jobId: string;
	/** The Polaris `sub` of the Conversation's User. */
	userId: string;
	/** The top-level Conversation: the Run's own for a top-level Run. */
	rootConversationId: string;
	/** The Workspace the root Conversation belongs to; none for a personal Conversation. */
	workspace?: RunWorkspace;
	/** The Workspace Conversation this Run works in: its Agent; none for a personal Conversation. */
	thread?: {
		id: string;
		title: string | null;
		agentId: string | null;
	};
	/** The Conversation's Agent as a Workspace Member, whose role the Run acts with; none for a Conversation without one. */
	agentMember?: {
		id: string;
		name: string;
		role: WorkspaceRole;
		sponsorUserId: string;
	};
	/** The Issue the Conversation comments on, when it has one. */
	issue?: {
		id: string;
		/** The immutable Issue Number within its Workspace, shown as #N. */
		number: number;
		title: string;
		status: Awaited<ReturnType<typeof getIssue>>["issue"]["status"];
		participants: Awaited<ReturnType<typeof getIssue>>["participants"];
		links: Awaited<ReturnType<typeof getIssue>>["links"];
		activity: Awaited<ReturnType<typeof getIssue>>["activity"];
		/** Recent public comments from the Issue's shared comment root, oldest first; not execution internals. */
		comments?: PublicIssueComment[];
	};
	/** The Integration whose session the top-level Conversation is (GitHub, Linear, a chat, a mail thread); none for a personal Conversation. */
	integration?: {
		kind: IntegrationKind;
		sessionId: string;
		shared: boolean;
	};
	/** The Scheduled Task whose Firing started the top-level Conversation, and that Firing; none otherwise. */
	scheduledTaskId?: string;
	firingId?: number;
	/** A Firing's top-level Run: what the task's last Firing to report anything replied, and when it fired; none otherwise (see `previousReport`). */
	previousReport?: { firedAt: Date; text: string };
	/**
	 * Where the Run's span goes: a Subagent's first Run under `parent`, the Tool call that started it; any other Run a root of its own,
	 * linked to the Tool calls that set going the work whose inputs woke it (a Subagent continued, a Notification). None for a User's message.
	 */
	trace: { parent?: TraceCarrier; links: TraceCarrier[] };
	isSubagent: boolean;
	/**
	 * Nobody is watching: an Unattended Run, under the Limits' step cap; past their wall-clock time its signal aborts with RunTimedOut.
	 * Judged as the Run starts, from its top-level Conversation.
	 */
	unattended: boolean;
	/** The Agent, Model and thinking level replying; a Subagent without instructions of its own gets the general worker's. */
	turn: Turn;
	/** The root Conversation and input source situation of this Run, decided before candidates are fetched. */
	scenario: ToolScenario;
	/** Whether this Run may use the signed-in User's Personal Tools. */
	personalTools: boolean;
	/** The owner's personal Skills the model may load on demand; only in an allowed personal Run with a Sandbox Provider. */
	personalSkills?: PersonalSkillsRun;
	/** The owner's admitted Personal MCP operations; only in an allowed personal Run. */
	personalMcp?: PersonalMcpRun;
	/** The usable platform items and constrained reads evaluated at Run start; omitted by in-memory test Runs. */
	toolScope?: ToolScope;
	/** The pending Question this Run published most recently, so the end Attention can point at it. */
	pendingQuestion?: {
		id: string;
		publicMessageId: number;
		sourceMessageId: number;
	};
	/** The current round's inputs, ordered, with their sources, authority and batch boundaries (Issue executions). */
	inputs: RunInputItem[];
	/** The batches those inputs arrived in: the round's first batch and any mid-Run appends. */
	inputBatches: RunInputBatch[];
	/** What Retry needs: the source Question, known results, ongoing work and verifiable gaps. */
	recovery: RunRecovery;
	transcript: Transcript;
	/** The Conversation has a title, generated or the User's: it is not to be titled again. */
	titled: boolean;
	/** Aborts when the Run is stopped, with RunTimedOut when an Unattended Run ran out of time. */
	signal: AbortSignal;
	/** Inputs that arrived since, in order, now part of the transcript; empty when none did, or once the Run is no longer its job's (a stalled worker's). */
	deliver(): Promise<Message[]>;
	/** Saves a finished or stopped reply (which ends its stream), a Tool result or a Memory message; a failed reply is not saved but thrown. */
	save(message: Message | MemoryMessage): Promise<void>;
	/**
	 * Keeps a file the Agent attaches as a File of the User (`library`, or `conversation` in an Incognito Conversation) with an
	 * Attachment of the Conversation, a snapshot in object storage under a free name, which it returns with its size, and its text
	 * when it is small text; throws UploadTooLarge past MAX_UPLOAD_BYTES. The `attach` Tool result naming it, whose details keep all
	 * three, ties it to that message once saved, and a Subagent's Notification lists or quotes it from there.
	 */
	attach(
		name: string,
		body: ReadableStream<Uint8Array>,
	): Promise<{ name: string; size: number; text?: string }>;
	stream(event: StreamEvent): Promise<void>;
	/** Saves a compaction: the model now sees `summary` and the messages from `firstKeptId` on. */
	compacted(
		summary: string,
		firstKeptId: number,
		tokensBefore: number,
	): Promise<void>;
	/**
	 * Ends the reply: returns the inputs that arrived meanwhile, to reply to next, or none, and the Run is over.
	 * A Subagent reports its `outcome`, and so does an Unattended Run; a stopped Run is over whatever it reports, a timed-out Subagent ending partial.
	 * Save the reply first: a Subagent's Notification carries its saved replies.
	 * A reply that asked the User a `question` waits for them: only a message of theirs goes on, Notifications wait with it.
	 * A `quiet` one, an Unattended Run with nothing to report, ends completed without making the Conversation Unread, so without an Alert.
	 * Throws once the Run is no longer its job's: a stalled worker's, whose job failed, and another Run may have started since.
	 */
	finish(
		outcome?: Ended,
		options?: { question?: boolean; quiet?: boolean },
	): Promise<Message[]>;
	/**
	 * The Run's Model requests for `purpose`, each with the Provider's configured key: first checked against the User's
	 * Spending Limit as it stands then, throwing SpendingLimitReached unsent once it is used up, then recorded as Usage once
	 * its stream ends, whatever the end (see `metered`). The only way the Run reaches a Model.
	 */
	streamSimple(purpose: UsagePurpose): StreamSimple;
	/** Names the Conversation, unless the User renamed it meanwhile. */
	setTitle(title: string): Promise<void>;
	/**
	 * The Conversation's Sandbox, ready to use, with the Sandbox Provider's client that reaches it: created the first time,
	 * started if stopped (`woke`); see `ensureSandbox`. Throws when no Sandbox Provider is configured.
	 */
	sandbox(): Promise<{ id: string; woke: boolean; client: SandboxClient }>;
	/** A Skill version's files, to write into the Sandbox. */
	skillFiles(versionId: number): Promise<SkillFile[]>;
	/** Object storage, where the Attachments are kept; Parse reads them there. */
	store: ObjectStore;
	/** The Users' Connections, which per-User OAuth MCP Servers are signed in to with; without them, those servers are left out. */
	connections?: ConnectionStore;
	/** The Attachment `name` of the Conversation, else of the nearest Conversation above it up to the top-level one, with its object storage key; undefined when there is none. */
	attachment(name: string): Promise<{ key: string } | undefined>;
	/**
	 * The Memories of the Conversation's User, in the Memory Service: writes record this Conversation, a Subagent only reads; `close` when the Run ends.
	 * None while the User has memory off, the Conversation is Incognito, a shared Integration Session or a Workspace Conversation, or no Memory Service is configured, and no Recall then either.
	 */
	memory?: RunMemory;
	/** The User's past Conversations, for Recall. */
	recall: Recall;
	/** The Conversation's Timer; only a top-level Conversation's Agent has one. */
	timer?: {
		/**
		 * Sets it, replacing the one set before, to ring `delay` seconds from now with `note`; returns when it rings.
		 * Throws TimerDelayOutOfRange, or TimerLimitReached once Timers rang the Limits' times since the User's last message.
		 */
		set(delay: number, note: string): Promise<Date>;
		/** True when there was one to cancel. */
		cancel(): Promise<boolean>;
	};
	/** The Run's Background Calls: Tool calls its MCP Servers put in the background, tracked past the Run until they end. */
	backgroundCalls?: {
		/**
		 * Starts tracking one; its outcome comes as a Notification. Returns its id.
		 * `trace`: the trace context of the Tool call's span, which the Run its Notification wakes links to.
		 */
		start(call: BackgroundCallStart, trace?: TraceCarrier): Promise<string>;
	};
	/** The Run's Subagents; none for a Subagent at the deepest level Subagents may nest to. */
	subagents?: {
		/**
		 * Starts a Subagent per task, numbered in order; throws NoSuchTemplate or BudgetExceeded.
		 * `trace`: the trace context of the Tool call's span, which the Subagent's first Run goes under and its Notification links to.
		 */
		start(
			toolCallId: string,
			tasks: {
				brief: string;
				title: string;
				template?: string;
				/** `<provider>/<id>`; one not enabled falls back to the template's, then to the parent's. */
				model?: string;
				thinking?: ThinkingLevel;
			}[],
			trace?: TraceCarrier,
		): Promise<number[]>;
		/** Gives a Subagent more instructions, or continues it once finished; throws NoSuchSubagent or BudgetExceeded. `trace`: the Tool call's, as for `start`. */
		message(
			number: number,
			text: string,
			trace?: TraceCarrier,
		): Promise<{ continued: boolean }>;
		/** Stops those of them still queued or running and returns their numbers; throws NoSuchSubagent. */
		stop(numbers: number[]): Promise<number[]>;
	};
};

/** The config a Run's Turn was resolved from, without its Models' unmetered streaming: the Run reaches them through `run.streamSimple`. */
export type RunConfig = Omit<Snapshots, "streamSimple" | "registry">;

/** Replies to one Run; gets the config the Run's Turn was resolved from. */
export type RunHandler = (run: RunHandle, config: RunConfig) => Promise<void>;

export type ServeOptions = {
	/** Top-level Runs this worker works on at once. */
	concurrency?: number;
	/** Subagent Runs this worker works on at once. */
	subagentConcurrency?: number;
	/** Model requests to one Provider at once, across this worker's Runs. */
	providerConcurrency?: number;
	/** How soon a crashed worker's Run is noticed; tests shorten it. */
	stalledInterval?: number;
	/**
	 * Told of a top-level Run, job `jobId`'s, once it is marked failed: one that failed before its handler, on a crashed worker,
	 * or that could not be queued (by any caller of `ensureRun` in this process) included.
	 */
	onFailed?: (
		conversationId: string,
		error: Error,
		jobId: string,
	) => Promise<void>;
};

/** What Runs are served with, given once to `createConversations`. */
export type RunDeps = {
	/** Read as each Run starts: a Run keeps the config it started with. */
	config: () => Promise<Snapshots>;
	store: ObjectStore;
	/** The Sandbox Provider's client. */
	orrery: (provider: SandboxProvider) => SandboxClient;
	skillFiles: (versionId: number) => Promise<SkillFile[]>;
	/** What Background Calls are polled and cancelled with. */
	mcp: McpAccess;
	/** Where the Users' Memories are kept; without it, Runs have no memory. */
	memoryService?: MemoryService;
	/** The owner's Personal MCP Servers, when the Run may use Personal Tools. */
	personalMcpServers?: Pick<PersonalMcpServers, "run">;
	/** How Personal MCP calls are checked and made; omitted reads ORQESTRA_PERSONAL_MCP_POLICY. */
	personalMcpOptions?: {
		lookup?: AddressResolver;
		timeoutMs?: number;
		approvalTimeoutMs?: number;
		approvalPollMs?: number;
		policy?: PersonalMcpPolicy;
	};
	/** Deletes a Workspace already marked `deleting`: its Conversations, Files, objects, Sandbox and rows, keeping Usage. */
	purgeWorkspace: (workspaceId: string) => Promise<void>;
};

/** A Workspace Conversation's or shared Integration Session's Run recalls no personal Conversation: Workspace knowledge stays in its Brief, Conversations and Issues. */
const noRecall: Recall = {
	search: async () => [],
	list: async () => [],
	open: async () => undefined,
};

/** Runs in this process, by Conversation id, so a stop request can abort them from the start (compaction included). */
const active = new Map<string, AbortController>();

/**
 * Ends a stopped Run, job `jobId`'s, which stops the Subagents under it too:
 * again after the Run ended, to catch any it started while the stop was on its way.
 * Only while it is still that job's Run, decided once before it stops anything (`claimRun`): one stopped before its open threw may have been
 * ended meanwhile by a start that could not queue it, and a stalled worker's by its job's failure, and another started since.
 */
async function stopped(
	conv: { id: string; parentId: string | null },
	jobId: string | undefined,
	signal: AbortSignal,
	config: () => Promise<Snapshots>,
	mcp?: McpAccess,
) {
	if (!(await claimRun(conv.id, jobId ?? ""))) return;
	await stopSubagents(conv.id, cancelStopped(config, mcp));
	// out of time is no stop of the User's: the parent gets what it has, the User an Alert
	const timedOut = signal.reason instanceof RunTimedOut;
	// one handed off while the stop was on its way: Stop cancels it too
	if (!timedOut) await cancelStoppedCalls(config, conv.id, mcp);
	if (conv.parentId)
		return endSubagent(
			conv.id,
			{ outcome: timedOut ? "partial" : "stopped" },
			jobId ?? "",
		);
	await endRun(conv.id, "idle", undefined, !timedOut, jobId ?? "");
	if (timedOut) await alertRun(conv.id, "partial");
}

/**
 * A failed or crashed Run: a top-level Conversation is failed (`failRun`); a Subagent fails, and its Notification wakes the parent.
 * A Run that had already ended, such as one whose Tools then failed to close, keeps how it ended.
 */
async function failed(
	conversationId: string,
	jobId: string | undefined,
	error: Error,
	config: () => Promise<Snapshots>,
	mcp?: McpAccess,
) {
	const conv = await db.query.conversation.findFirst({
		where: eq(conversation.id, conversationId),
	});
	// a job requeued after its Run ended: the Run it would end is another's
	if (!conv || (conv.jobId && conv.jobId !== jobId)) return;
	// its Run had ended, and its worker may have died before what follows the end: a stopped one's ensureRun, which starts
	// the Run a message sent meanwhile waits for, or a Subagent's wakeAfter, which has the parent answer its Notification
	if (conv.status === "idle")
		return void (await (conv.parentId
			? wakeAfter(conv.parentId)
			: ensureRun(conversationId)));
	if (conv.status !== "running") return;
	// only while it is still this job's Run: since the read, a start that could not queue it may have failed or settled it,
	// and Retry, a new message or the parent continuing it started another; for a Subagent, decided once before it stops anything
	if (!conv.parentId) return failRun(conversationId, error, jobId ?? "");
	if (!(await claimRun(conversationId, jobId ?? ""))) return;
	// the Subagents under it would report to nobody
	await stopSubagents(conversationId, cancelStopped(config, mcp));
	await endSubagent(
		conversationId,
		{
			outcome: "failed",
			failure: `[The subagent failed, or the worker running it crashed: ${error.message}]`,
		},
		jobId ?? "",
	);
}

/**
 * One Run of a Conversation: delivers its first inputs, then hands the Run to `handler` until it has finished.
 * A stopped Run ends here; a failed one is ended by the worker's 'failed' handler, which also sees crashes.
 */
async function execute(
	deps: RunDeps & { limit: (streamSimple: StreamSimple) => StreamSimple },
	conversationId: string,
	jobId: string | undefined,
	handler: RunHandler,
) {
	const { config, mcp } = deps;
	// listening for a Stop before reading the row, which holds one sent before this listened
	const stop = new AbortController();
	const prev = active.get(conversationId);
	active.set(conversationId, stop);
	const conv = await db.query.conversation.findFirst({
		where: eq(conversation.id, conversationId),
	});
	// deleted while queued, or a job the startup requeue added again after its Run ended: not this Conversation's Run
	if (conv?.status !== "running" || (conv.jobId && conv.jobId !== jobId)) {
		// the real Run, if this process runs it, keeps listening for its Stop
		if (prev) active.set(conversationId, prev);
		else active.delete(conversationId);
		return;
	}
	if (conv.purpose === "issue_comments") {
		// a shared comment root never executes
		await db
			.update(conversation)
			.set({ status: "idle" })
			.where(eq(conversation.id, conversationId));
		if (prev) active.set(conversationId, prev);
		else active.delete(conversationId);
		return;
	}
	if (jobId && conv.stoppedJobId === jobId) stop.abort();
	const sub = conv.parentId ? conversationId : undefined;
	const root = conv.parentId
		? await db.query.conversation.findFirst({
				where: eq(conversation.id, conv.rootId),
			})
		: conv;
	const rootState =
		root?.purpose === "issue_execution"
			? await executionState(db, root)
			: undefined;
	if (rootState?.stopped) {
		await db.delete(inbox).where(eq(inbox.conversationId, conversationId));
		if (conv.parentId)
			await endSubagent(conversationId, { outcome: "stopped" }, jobId ?? "");
		else await endRun(conversationId, "idle", undefined, true, jobId ?? "");
		if (prev) active.set(conversationId, prev);
		else active.delete(conversationId);
		return;
	}
	// a closed Issue never executes: a late wake input is dropped and the Run ends without a handler
	if (root?.purpose === "issue_execution" && root.issueId && root.workspaceId) {
		let open = true;
		try {
			await requireOpenIssue(db, root.workspaceId, root.issueId);
		} catch (error) {
			if (
				!(
					error instanceof WorkspaceError &&
					(error.code === "issue_closed" || error.code === "not_found")
				)
			)
				throw error;
			open = false;
		}
		if (!open) {
			await db.delete(inbox).where(eq(inbox.conversationId, conversationId));
			if (conv.parentId)
				await endSubagent(conversationId, { outcome: "stopped" }, jobId ?? "");
			else await endRun(conversationId, "idle", undefined, true, jobId ?? "");
			if (prev) active.set(conversationId, prev);
			else active.delete(conversationId);
			return;
		}
	}
	if (root?.purpose === "issue_execution") {
		if (!rootState?.allowed) {
			if (root.revokedAt === null)
				await db
					.update(conversation)
					.set({ revokedAt: new Date() })
					.where(eq(conversation.id, root.id));
			if (conv.parentId)
				await endSubagent(conversationId, { outcome: "stopped" }, jobId ?? "");
			else await endRun(conversationId, "idle", undefined, true, jobId ?? "");
			if (prev) active.set(conversationId, prev);
			else active.delete(conversationId);
			return;
		}
	}
	let commentConversationId: string | undefined;
	if (root?.purpose === "issue_execution" && root.issueId && root.workspaceId) {
		commentConversationId = await sharedCommentsId(
			db,
			root.workspaceId,
			root.issueId,
		);
	}
	// a Subagent's events go to its root's page; public-safe events also wake the Issue's comment feed
	const emit = async (event: ConversationEvent) => {
		await notify(conv.rootId, event);
		if (
			commentConversationId &&
			conv.rootId !== commentConversationId &&
			event.type !== "delta"
		)
			await notify(commentConversationId, event);
	};
	let over = false;
	let clock: ReturnType<typeof setTimeout> | undefined;
	try {
		if (sub) {
			const row = await db.query.subagent.findFirst({
				where: eq(subagent.conversationId, conversationId),
			});
			if (row?.outcome === "stopped") stop.abort(); // stopped while queued
		}
		const cfg = await config();
		const unattended = !!root?.unattended;
		const rootFiring =
			root?.scheduledTaskId &&
			(await db.query.firing.findFirst({
				where: eq(firing.conversationId, root.id),
				columns: { id: true },
			}));
		if (unattended) {
			const seconds = cfg.limits.unattendedMaxDuration;
			clock = setTimeout(
				() => stop.abort(new RunTimedOut(seconds)),
				seconds * 1000,
			);
		}
		const run = await open(
			deps,
			cfg,
			conv,
			jobId,
			{
				incognito: !!root?.incognito,
				unattended,
				workspaceId: root?.workspaceId ?? null,
				scheduledTaskId: root?.scheduledTaskId ?? null,
				firingId: rootFiring ? rootFiring.id : undefined,
			},
			stop.signal,
			emit,
			() => {
				over = true;
			},
		);
		// failed meanwhile by a start that could not queue it: not this job's Run
		if (!run) {
			if (prev) active.set(conversationId, prev);
			return;
		}
		await handler(run, cfg);
		if (!over && !stop.signal.aborted)
			throw new Error("The Run ended without finishing");
		if (!over) await stopped(conv, jobId, stop.signal, config, mcp);
	} catch (error) {
		// stopped before the reply was saved (while compacting, say): nothing to save
		if (stop.signal.aborted && !over)
			return stopped(conv, jobId, stop.signal, config, mcp);
		// the failed reply's live copy goes
		await emit({ type: "end", subagent: sub });
		throw error;
	} finally {
		clearTimeout(clock);
		// the next Run of this Conversation may have begun meanwhile, while this one titled it
		if (active.get(conversationId) === stop) active.delete(conversationId);
	}
}

/** A public Assistant message parsed from an execution message, with any explicit Question or delivery it carries. */
type PublicAssistant = {
	value: {
		role: "assistant";
		content: unknown[];
		stopReason?: string;
		timestamp: number;
	};
	question?: { question: string; suggestions: string[] };
	delivery?: {
		deliveryKey: string;
		text: string;
		links: { url: string; title: string }[];
	};
};

/** The shared-public part of an execution Agent's assistant message; undefined for intermediate steps or errors. */
function publicAssistantMessage(
	m: Extract<Message, { role: "assistant" }>,
): PublicAssistant | undefined {
	if (m.stopReason === "error" || m.stopReason === "aborted") return undefined;
	const content =
		typeof m.content === "string"
			? [{ type: "text" as const, text: m.content }]
			: Array.isArray(m.content)
				? (m.content as unknown[])
				: [];
	const parts = content.filter(
		(part): part is Record<string, unknown> =>
			!!part && typeof part === "object",
	);
	const texts = parts.filter((part) => part.type === "text");
	const toolCalls = parts.filter((part) => part.type === "toolCall");
	const deliveries = toolCalls.filter((part) => part.name === "issue_deliver");
	const ask = toolCalls.filter((part) => part.name === "ask_user");
	const otherCalls = toolCalls.filter(
		(part) => part.name !== "ask_user" && part.name !== "issue_deliver",
	);
	const timestamp = typeof m.timestamp === "number" ? m.timestamp : Date.now();
	if (deliveries.length > 0) {
		const delivery = parseDeliverySubmission(deliveries[0]);
		if (!delivery) return undefined;
		const text = delivery.text;
		return {
			value: {
				role: "assistant",
				content: [{ type: "text" as const, text }],
				stopReason: m.stopReason,
				timestamp,
			},
			delivery,
		};
	}
	const asked = ask.length > 0 ? askedQuestion(m) : null;
	const question = asked !== null;
	if (!question) {
		if (otherCalls.length > 0) return undefined;
		const text = texts
			.map((part) => (typeof part.text === "string" ? part.text : ""))
			.join("");
		if (!text.trim()) return undefined;
	}
	return {
		value: {
			role: "assistant",
			content: question ? [...texts, ...ask] : texts,
			stopReason: m.stopReason,
			timestamp,
		} as PublicAssistant["value"],
		...(asked ? { question: asked } : {}),
	};
}

type PublishedAssistant =
	| {
			kind: "question";
			questionId: string;
			publicMessageId: number;
			sourceMessageId: number;
	  }
	| {
			kind: "delivery";
			deliverableId: string;
			publicMessageId: number;
			created: boolean;
			agentId: string;
	  }
	| { kind: "reply" };

/** Publishes an execution Agent's reply, Question or explicit delivery once into the Issue's shared comment root. */
async function publishAssistantToComments(
	tx: Tx,
	conv: Pick<
		typeof conversation.$inferSelect,
		"id" | "workspaceId" | "issueId" | "agentId" | "purpose"
	>,
	executionMessageId: number,
	m: Extract<Message, { role: "assistant" }>,
	model: string,
	thinkingLevel: string,
): Promise<PublishedAssistant | undefined> {
	if (
		conv.purpose !== "issue_execution" ||
		!conv.issueId ||
		!conv.workspaceId ||
		!conv.agentId
	)
		return undefined;
	const assistant = publicAssistantMessage(m);
	if (!assistant) return undefined;
	// serialize publication so concurrent Agents pick distinct Attachment names
	const sharedId = await sharedCommentsId(tx, conv.workspaceId, conv.issueId, {
		forUpdate: true,
	});
	if (!sharedId) return undefined;
	if (assistant.delivery) {
		const [prior] = await tx
			.select({
				id: issueDeliverable.id,
				publicMessageId: issueDeliverable.publicMessageId,
				agentId: issueDeliverable.agentId,
			})
			.from(issueDeliverable)
			.where(
				and(
					eq(issueDeliverable.conversationId, conv.id),
					eq(issueDeliverable.deliveryKey, assistant.delivery.deliveryKey),
				),
			)
			.limit(1);
		if (prior)
			return {
				kind: "delivery",
				deliverableId: prior.id,
				publicMessageId: prior.publicMessageId ?? 0,
				created: false,
				agentId: prior.agentId,
			};
		const [sameSource] = await tx
			.select({ id: message.id })
			.from(message)
			.where(eq(message.sourceMessageId, executionMessageId))
			.limit(1);
		if (sameSource) return undefined;
	}
	const previous = await tx
		.select({
			last: sql<number>`coalesce(max(${message.sourceMessageId}), 0)`,
		})
		.from(message)
		.where(
			and(
				eq(message.conversationId, sharedId),
				eq(message.sourceConversationId, conv.id),
			),
		);
	const lastSource = Number(previous[0]?.last ?? 0);
	const toolMsgs = await tx
		.select({ id: message.id })
		.from(message)
		.where(
			and(
				eq(message.conversationId, conv.id),
				gt(message.id, lastSource),
				lt(message.id, executionMessageId),
				sql`${message.message}->>'role' = 'toolResult'`,
				sql`${message.message}->>'toolName' = 'attach'`,
				sql`${message.message}->>'isError' = 'false'`,
			),
		)
		.orderBy(asc(message.id));
	const executionAttachments = toolMsgs.length
		? await tx
				.select({ fileId: attachment.fileId, name: attachment.name })
				.from(attachment)
				.where(
					and(
						eq(attachment.conversationId, conv.id),
						inArray(
							attachment.messageId,
							toolMsgs.map((row) => row.id),
						),
					),
				)
		: [];
	const takenRows = await tx
		.select({ name: attachment.name })
		.from(attachment)
		.where(eq(attachment.conversationId, sharedId));
	const taken = new Set(takenRows.map((row) => row.name));
	const attachmentsOut = executionAttachments.map((row) => {
		const name = freeName(row.name, taken);
		taken.add(name);
		return { fileId: row.fileId, name };
	});
	const value = {
		...assistant.value,
		...(attachmentsOut.length
			? {
					attachments: attachmentsOut.map((row) => ({
						name: row.name,
						path: uploadPath(row.name, sharedId),
						fileId: row.fileId,
					})),
				}
			: {}),
	};
	if (assistant.delivery) {
		const deliveryId = crypto.randomUUID();
		const [published] = await tx
			.insert(message)
			.values({
				conversationId: sharedId,
				authorKind: "agent",
				authorId: conv.agentId,
				message: {
					...value,
					delivery: {
						id: deliveryId,
						deliveryKey: assistant.delivery.deliveryKey,
					},
				},
				model,
				thinkingLevel,
				sourceConversationId: conv.id,
				sourceMessageId: executionMessageId,
			})
			.onConflictDoNothing()
			.returning({ id: message.id });
		if (!published) return undefined;
		if (attachmentsOut.length)
			await tx.insert(attachment).values(
				attachmentsOut.map((row) => ({
					conversationId: sharedId,
					fileId: row.fileId,
					name: row.name,
					messageId: published.id,
				})),
			);
		const insertedLinks = assistant.delivery.links.length
			? await tx
					.insert(link)
					.values(
						assistant.delivery.links.map((item) => ({
							workspaceId: conv.workspaceId as string,
							subjectKind: "issue" as const,
							subjectId: conv.issueId as string,
							url: item.url,
							title: item.title,
							createdByKind: "agent" as const,
							createdById: conv.agentId as string,
						})),
					)
					.returning({ id: link.id, url: link.url, title: link.title })
			: [];
		// the bodyVersion evidence comes only from an Issue read or write Tool result already in this execution
		const evidenceRows = await tx
			.select({ message: message.message })
			.from(message)
			.where(
				and(
					eq(message.conversationId, conv.id),
					lt(message.id, executionMessageId),
					sql`${message.message}->>'role' = 'toolResult'`,
					sql`${message.message}->>'isError' = 'false'`,
					sql`${message.message}->>'toolName' in ('issue_read', 'issue_update')`,
					sql`${message.message}->'details'->>'issueId' = ${conv.issueId}`,
				),
			)
			.orderBy(desc(message.id))
			.limit(20);
		let basisBodyVersion: number | null = null;
		for (const row of evidenceRows) {
			const details = (row.message as { details?: unknown } | null)?.details as
				| { bodyVersion?: unknown }
				| undefined;
			if (
				typeof details?.bodyVersion === "number" &&
				Number.isInteger(details.bodyVersion) &&
				details.bodyVersion >= 0
			) {
				basisBodyVersion = details.bodyVersion;
				break;
			}
		}
		await tx.insert(issueDeliverable).values({
			id: deliveryId,
			workspaceId: conv.workspaceId,
			issueId: conv.issueId,
			agentId: conv.agentId,
			conversationId: conv.id,
			sourceMessageId: executionMessageId,
			publicMessageId: published.id,
			deliveryKey: assistant.delivery.deliveryKey,
			links: insertedLinks,
			basisBodyVersion,
		});
		return {
			kind: "delivery",
			deliverableId: deliveryId,
			publicMessageId: published.id,
			created: true,
			agentId: conv.agentId,
		};
	}
	const [published] = await tx
		.insert(message)
		.values({
			conversationId: sharedId,
			authorKind: "agent",
			authorId: conv.agentId,
			message: value,
			model,
			thinkingLevel,
			sourceConversationId: conv.id,
			sourceMessageId: executionMessageId,
		})
		.onConflictDoNothing()
		.returning({ id: message.id });
	if (!published) return undefined;
	if (attachmentsOut.length)
		await tx.insert(attachment).values(
			attachmentsOut.map((row) => ({
				conversationId: sharedId,
				fileId: row.fileId,
				name: row.name,
				messageId: published.id,
			})),
		);
	if (assistant.question) {
		const questionId = crypto.randomUUID();
		await tx
			.update(issueQuestion)
			.set({ status: "withdrawn", withdrawnAt: sql`now()` })
			.where(
				and(
					eq(issueQuestion.conversationId, conv.id),
					eq(issueQuestion.status, "pending"),
				),
			);
		await tx.insert(issueQuestion).values({
			id: questionId,
			workspaceId: conv.workspaceId,
			issueId: conv.issueId,
			agentId: conv.agentId,
			conversationId: conv.id,
			sourceMessageId: executionMessageId,
			publicMessageId: published.id,
			question: assistant.question.question,
			suggestions: assistant.question.suggestions,
			status: "pending",
		});
		return {
			kind: "question",
			questionId,
			publicMessageId: published.id,
			sourceMessageId: executionMessageId,
		};
	}
	return { kind: "reply" };
}

type InputRow = {
	id: number;
	message: Message | MemoryMessage;
	createdAt: Date;
	inputSource: InputSource | null;
	inputRoundId: string | null;
	inputBatchId: string | null;
	inputBatchKind: "start" | "append" | null;
};
type OpenRow = InputRow & {
	model: string;
	thinkingLevel: string;
	issueCommentOrigin: IssueCommentOrigin | null;
	origin: string | null;
	subagentId: string | null;
	backgroundCallId: string | null;
	skillBinding: PersonalSkillBinding | null;
};

const recoveredQuestion = (
	row: typeof issueQuestion.$inferSelect,
): RecoveredQuestion => ({
	id: row.id,
	question: row.question,
	suggestions: row.suggestions,
	status: row.status,
	publicMessageId: row.publicMessageId,
	sourceMessageId: row.sourceMessageId,
	answerCommentId: row.answerCommentId,
	answeredAt: row.answeredAt,
	withdrawnAt: row.withdrawnAt,
	createdAt: row.createdAt,
});

/**
 * The current round's ordered inputs and the minimal facts Retry needs, without replaying the execution's
 * history: verifiable gaps for old input provenance or dropped Tool calls, live work and known deliveries.
 */
async function inputRecovery(
	conv: typeof conversation.$inferSelect,
	rows: InputRow[],
): Promise<{
	inputs: RunInputItem[];
	inputBatches: RunInputBatch[];
	recovery: RunRecovery;
}> {
	if (conv.purpose !== "issue_execution" || conv.parentId)
		return {
			inputs: [],
			inputBatches: [],
			recovery: {
				roundId: null,
				subagents: [],
				backgroundCalls: [],
				deliveries: [],
				recordedActions: [],
				gaps: [],
			},
		};
	const recorded = rows.filter(
		(
			row,
		): row is InputRow & {
			inputSource: InputSource;
			inputRoundId: string;
			inputBatchId: string;
		} => !!row.inputSource && !!row.inputRoundId && !!row.inputBatchId,
	);
	const roundId = conv.inputRoundId ?? recorded.at(-1)?.inputRoundId ?? null;
	const roundRows = roundId
		? recorded.filter((row) => row.inputRoundId === roundId)
		: [];
	const inputs: RunInputItem[] = roundRows.map((row, position) => ({
		messageId: row.id,
		position,
		roundId: row.inputRoundId,
		batchId: row.inputBatchId,
		batchKind: row.inputBatchKind ?? "append",
		source: row.inputSource,
	}));
	const inputBatches: RunInputBatch[] = [];
	for (const item of inputs) {
		const batch = inputBatches.at(-1);
		if (batch?.id === item.batchId) batch.messageIds.push(item.messageId);
		else
			inputBatches.push({
				id: item.batchId,
				kind: item.batchKind,
				messageIds: [item.messageId],
			});
	}
	const gaps: RecoveryGap[] = [];
	for (const item of inputs)
		if (item.source.kind === "legacy")
			gaps.push({
				kind: "legacy_input",
				reason: item.source.reason,
				messageId: item.messageId,
			});
	if (!inputs.length) {
		const legacy = rows.filter(
			(row) => row.message.role === "user" && !row.inputSource,
		);
		if (legacy.length)
			gaps.push({
				kind: "legacy_input",
				reason: "pre_upgrade_message",
				messageId: legacy.at(-1)?.id,
			});
	}
	for (const action of conv.inputUnknowns ?? [])
		gaps.push({ kind: "unknown_action", ...action });

	const roundStartId = roundRows[0]?.id ?? null;
	const roundStartAt = roundRows[0]?.createdAt ?? null;
	const referencedSubagents = new Set<string>();
	const referencedCalls = new Set<string>();
	const referencedQuestions = new Set<string>();
	for (const item of inputs) {
		const source = item.source;
		if (source.kind === "subagent_result")
			referencedSubagents.add(source.subagentConversationId);
		if (source.kind === "background_call")
			referencedCalls.add(source.backgroundCallId);
		if (source.kind === "question_answer")
			referencedQuestions.add(source.questionId);
	}
	const subagentRows = await db
		.select({
			conversationId: subagent.conversationId,
			number: subagent.number,
			toolCallId: subagent.toolCallId,
			outcome: subagent.outcome,
			result: subagent.result,
		})
		.from(subagent)
		.innerJoin(conversation, eq(conversation.id, subagent.conversationId))
		.where(
			and(
				eq(conversation.rootId, conv.rootId),
				or(
					eq(subagent.outcome, "queued"),
					eq(subagent.outcome, "running"),
					...[
						referencedSubagents.size
							? inArray(subagent.conversationId, [...referencedSubagents])
							: undefined,
						roundStartAt !== null
							? gte(subagent.createdAt, roundStartAt)
							: undefined,
					].filter((value) => value !== undefined),
				),
			),
		)
		.orderBy(asc(conversation.depth), asc(subagent.number));
	const subagents: RecoveredSubagent[] = subagentRows.map((row) => ({
		conversationId: row.conversationId,
		number: row.number,
		toolCallId: row.toolCallId,
		outcome: row.outcome,
		result: row.result,
		state:
			row.outcome === "queued" || row.outcome === "running"
				? "unfinished"
				: "finished",
	}));
	const callRows = await db
		.select({
			id: backgroundCall.id,
			conversationId: backgroundCall.conversationId,
			mcpServerId: backgroundCall.mcpServerId,
			toolCallId: backgroundCall.toolCallId,
			toolName: backgroundCall.toolName,
			status: backgroundCall.status,
		})
		.from(backgroundCall)
		.innerJoin(conversation, eq(conversation.id, backgroundCall.conversationId))
		.where(
			and(
				eq(conversation.rootId, conv.rootId),
				or(
					eq(backgroundCall.status, "running"),
					...[
						referencedCalls.size
							? inArray(backgroundCall.id, [...referencedCalls])
							: undefined,
						roundStartId !== null
							? gte(backgroundCall.messageId, roundStartId)
							: undefined,
					].filter((value) => value !== undefined),
				),
			),
		)
		.orderBy(asc(backgroundCall.startedAt));
	const backgroundCalls: RecoveredBackgroundCall[] = callRows.map((row) => ({
		id: row.id,
		conversationId: row.conversationId,
		mcpServerId: row.mcpServerId,
		toolCallId: row.toolCallId,
		toolName: row.toolName,
		status: row.status,
		state: row.status === "running" ? "unfinished" : "finished",
	}));
	const deliveryRows = await db
		.select({
			id: issueDeliverable.id,
			deliveryKey: issueDeliverable.deliveryKey,
			publicMessageId: issueDeliverable.publicMessageId,
			sourceMessageId: issueDeliverable.sourceMessageId,
			links: issueDeliverable.links,
			basisBodyVersion: issueDeliverable.basisBodyVersion,
			reviewedBodyVersion: issueDeliverable.reviewedBodyVersion,
			reviewedAt: issueDeliverable.reviewedAt,
			reviewedById: issueDeliverable.reviewedById,
			createdAt: issueDeliverable.createdAt,
		})
		.from(issueDeliverable)
		.where(
			and(
				eq(issueDeliverable.conversationId, conv.id),
				roundStartAt !== null
					? roundStartId !== null
						? or(
								and(
									isNotNull(issueDeliverable.sourceMessageId),
									gte(issueDeliverable.sourceMessageId, roundStartId),
								),
								gte(issueDeliverable.createdAt, roundStartAt),
							)
						: gte(issueDeliverable.createdAt, roundStartAt)
					: undefined,
			),
		)
		.orderBy(asc(issueDeliverable.createdAt));
	const deliveries: RecoveredDelivery[] = deliveryRows.map((row) => ({
		...row,
	}));
	const questionRows = referencedQuestions.size
		? await db
				.select()
				.from(issueQuestion)
				.where(inArray(issueQuestion.id, [...referencedQuestions]))
				.orderBy(desc(issueQuestion.createdAt))
		: [];
	const pendingRows = conv.awaitingReply
		? await db
				.select()
				.from(issueQuestion)
				.where(
					and(
						eq(issueQuestion.conversationId, conv.id),
						eq(issueQuestion.status, "pending"),
					),
				)
				.limit(1)
		: [];
	const activeTimer = await db.query.timer.findFirst({
		where: eq(timer.conversationId, conv.id),
	});
	return {
		inputs,
		inputBatches,
		recovery: {
			roundId,
			...(questionRows[0]
				? { question: recoveredQuestion(questionRows[0]) }
				: {}),
			...(pendingRows[0]
				? { pendingQuestion: recoveredQuestion(pendingRows[0]) }
				: {}),
			subagents,
			backgroundCalls,
			...(activeTimer
				? { timer: { note: activeTimer.note, ringsAt: activeTimer.ringsAt } }
				: {}),
			deliveries,
			recordedActions: (conv.inputRecordedActions ?? []).map((action) => ({
				...action,
			})),
			gaps,
		},
	};
}

/** A personal Skill reference path that stays inside its package. */
function safeSkillPath(path: string) {
	return (
		path.length > 0 &&
		path.length <= 500 &&
		!path.includes("\\") &&
		!path.includes("\0") &&
		!path.startsWith("/") &&
		path
			.split("/")
			.every((part) => part !== "" && part !== "." && part !== "..")
	);
}

/**
 * The personal Skills an allowed personal Run may load on demand, and its reader. Every load rechecks the owner, the
 * Skill's enabled state and current version in the database; the version chosen for a Skill is bound for every later
 * read in this Run, so a version change never mixes one version's body with another's references. Nothing is written
 * to the shared Sandbox.
 */
export async function personalSkillsRun(
	ownerId: string,
	skillFiles: (versionId: number, path?: string) => Promise<SkillFile[]>,
	explicitBindings: Map<string, PersonalSkillBinding> = new Map(),
	scriptEnvironment?: PersonalScriptEnvironment,
): Promise<PersonalSkillsRun> {
	const rows = await db
		.select({
			id: skill.id,
			name: skill.name,
			description: skillVersion.description,
			versionId: skillVersion.id,
			version: skillVersion.number,
			disableModelInvocation: skillVersion.disableModelInvocation,
			invocation: skill.invocation,
		})
		.from(skill)
		.innerJoin(
			skillVersion,
			and(
				eq(skill.currentVersionId, skillVersion.id),
				eq(skillVersion.skillId, skill.id),
			),
		)
		.where(and(eq(skill.ownerId, ownerId), eq(skill.enabled, true)))
		.orderBy(skill.name);
	const candidates: PersonalSkillCandidate[] = rows
		.filter(
			(row) => !row.disableModelInvocation && row.invocation === "automatic",
		)
		.map((row) => ({
			id: row.id,
			name: row.name,
			description: row.description,
			source: "personal",
		}));
	const candidateIds = new Set(candidates.map((candidate) => candidate.id));
	const explicit = explicitBindings;
	// the version each Skill was first loaded at in this Run
	const bound = new Map<string, { versionId: number; version: number }>();
	return {
		candidates,
		explicit: [...explicit.values()].map(({ id, name }) => ({ id, name })),
		async load({ skillId, path }) {
			const explicitBinding = explicit.get(skillId);
			if (!explicitBinding && !candidateIds.has(skillId))
				throw new Error("This personal Skill is not available to load.");
			const [current] = await db
				.select({
					id: skill.id,
					name: skill.name,
					versionId: skillVersion.id,
					version: skillVersion.number,
					disableModelInvocation: skillVersion.disableModelInvocation,
					invocation: skill.invocation,
				})
				.from(skill)
				.innerJoin(
					skillVersion,
					and(
						eq(skill.currentVersionId, skillVersion.id),
						eq(skillVersion.skillId, skill.id),
					),
				)
				.where(
					and(
						eq(skill.id, skillId),
						eq(skill.ownerId, ownerId),
						eq(skill.enabled, true),
					),
				);
			if (!current)
				throw new Error(
					explicitBinding
						? "This personal Skill version is no longer available; select it again."
						: "This personal Skill is not available to load.",
				);
			let versionId: number;
			let version: number;
			if (explicitBinding) {
				const [chosen] = await db
					.select({ id: skillVersion.id, number: skillVersion.number })
					.from(skillVersion)
					.where(
						and(
							eq(skillVersion.id, explicitBinding.versionId),
							eq(skillVersion.skillId, skillId),
						),
					);
				if (!chosen)
					throw new Error(
						"This personal Skill version is no longer available; select it again.",
					);
				versionId = chosen.id;
				version = chosen.number;
			} else {
				if (
					current.disableModelInvocation ||
					current.invocation !== "automatic"
				)
					throw new Error("This personal Skill is not available to load.");
				const existing = bound.get(skillId);
				if (existing) {
					const [same] = await db
						.select({ id: skillVersion.id, number: skillVersion.number })
						.from(skillVersion)
						.where(
							and(
								eq(skillVersion.id, existing.versionId),
								eq(skillVersion.skillId, skillId),
							),
						);
					if (!same)
						throw new Error(
							"This personal Skill version is no longer available; select it again.",
						);
					versionId = same.id;
					version = same.number;
				} else {
					// claim the version synchronously before any further await: concurrent loads share it
					versionId = current.versionId;
					version = current.version;
					bound.set(skillId, { versionId, version });
				}
			}
			let kind: "body" | "reference";
			let content: string;
			if (path === undefined) {
				const [md] = await skillFiles(versionId, "SKILL.md");
				if (!md) throw new Error("This personal Skill has no SKILL.md.");
				kind = "body";
				content = skillInstructions(new TextDecoder().decode(md.content));
			} else {
				if (!safeSkillPath(path))
					throw new Error(
						"A Skill reference path must stay inside the Skill package, relative to its root.",
					);
				const [file] = await skillFiles(versionId, path);
				if (!file)
					throw new Error(`The personal Skill has no reference at ${path}.`);
				try {
					const decoded = new TextDecoder("utf-8", { fatal: true }).decode(
						file.content,
					);
					if (decoded.includes("\0")) throw new Error("binary");
					content = decoded;
				} catch {
					throw new Error(
						`The reference ${path} is binary and cannot be read as text.`,
					);
				}
				kind = "reference";
			}
			return {
				skill: {
					id: current.id,
					name: current.name,
					source: "personal" as const,
					versionId,
					version,
				},
				kind,
				...(path === undefined ? {} : { path }),
				content,
			};
		},
		...(scriptEnvironment
			? {
					runScript: async ({
						skillId,
						script,
						input,
						signal,
					}: {
						skillId: string;
						script: string;
						input?: string;
						signal?: AbortSignal;
					}): Promise<PersonalScriptResult> => {
						const explicitBinding = explicit.get(skillId);
						if (!explicitBinding && !candidateIds.has(skillId))
							throw new Error(
								"This personal Skill is not available to run scripts for.",
							);
						const boundVersion = bound.get(skillId);
						if (!explicitBinding && !boundVersion)
							throw new Error(
								"Load this personal Skill before running its script.",
							);
						const [current] = await db
							.select({
								id: skill.id,
								name: skill.name,
								versionId: skillVersion.id,
								version: skillVersion.number,
								disableModelInvocation: skillVersion.disableModelInvocation,
								invocation: skill.invocation,
								scriptsEnabled: skill.scriptsEnabled,
							})
							.from(skill)
							.innerJoin(
								skillVersion,
								and(
									eq(skill.currentVersionId, skillVersion.id),
									eq(skillVersion.skillId, skill.id),
								),
							)
							.where(
								and(
									eq(skill.id, skillId),
									eq(skill.ownerId, ownerId),
									eq(skill.enabled, true),
								),
							);
						if (!current)
							throw new Error(
								explicitBinding
									? "This personal Skill version is no longer available; select it again."
									: "This personal Skill is not available to load.",
							);
						if (!current.scriptsEnabled)
							throw new Error("Scripts are disabled for this personal Skill.");
						let versionId = current.versionId;
						let version = current.version;
						if (explicitBinding) {
							const [chosen] = await db
								.select({ id: skillVersion.id, number: skillVersion.number })
								.from(skillVersion)
								.where(
									and(
										eq(skillVersion.id, explicitBinding.versionId),
										eq(skillVersion.skillId, skillId),
									),
								);
							if (!chosen)
								throw new Error(
									"This personal Skill version is no longer available; select it again.",
								);
							versionId = chosen.id;
							version = chosen.number;
						} else {
							if (
								current.disableModelInvocation ||
								current.invocation !== "automatic"
							)
								throw new Error(
									"This personal Skill is not available to load.",
								);
							const [same] = await db
								.select({ id: skillVersion.id, number: skillVersion.number })
								.from(skillVersion)
								.where(
									and(
										eq(skillVersion.id, boundVersion!.versionId),
										eq(skillVersion.skillId, skillId),
									),
								);
							if (!same)
								throw new Error(
									"This personal Skill version is no longer available; select it again.",
								);
							versionId = same.id;
							version = same.number;
						}
						if (!script.startsWith("scripts/") || !safeSkillPath(script))
							throw new Error(
								"A Skill script path must be inside the Skill package under scripts/.",
							);
						const files = await skillFiles(versionId);
						const scriptFile = files.find((f) => f.path === script);
						if (!scriptFile)
							throw new Error(`The personal Skill has no script at ${script}.`);
						try {
							const decoded = new TextDecoder("utf-8", {
								fatal: true,
							}).decode(scriptFile.content);
							if (decoded.includes("\0")) throw new Error("binary");
						} catch {
							throw new Error(`The script ${script} must be a text file.`);
						}
						const result = await runIsolatedScript(
							scriptEnvironment.client,
							scriptEnvironment.provider,
							{ files, script, input, signal },
						);
						return {
							skill: {
								id: current.id,
								name: current.name,
								source: "personal" as const,
								versionId,
								version,
							},
							script,
							...result,
						};
					},
				}
			: {}),
	};
}

async function open(
	{
		store,
		orrery,
		skillFiles,
		mcp,
		memoryService,
		personalMcpServers,
		personalMcpOptions,
		limit,
	}: RunDeps & { limit: (streamSimple: StreamSimple) => StreamSimple },
	cfg: Snapshots,
	conv: typeof conversation.$inferSelect,
	jobId: string | undefined,
	root: {
		incognito: boolean;
		unattended: boolean;
		workspaceId: string | null;
		scheduledTaskId: string | null;
		firingId?: number;
	},
	signal: AbortSignal,
	emit: (event: ConversationEvent) => Promise<unknown>,
	end: () => void,
): Promise<RunHandle | undefined> {
	const conversationId = conv.id;
	const sub = conv.parentId ? conversationId : undefined;
	// a top-level Issue execution starts every new Run from its current round's inputs, not its old execution history
	const issueRoot =
		conv.purpose === "issue_execution" && conv.parentId === null;
	// a shared Workspace Conversation acts as the User whose latest message started the Run; a personal one as its owner
	const actorId = conv.actorId ?? conv.userId;
	// the trace context of the inputs about to wake it; one arriving in between just goes unlinked
	const traces = (
		await db
			.select({ trace: inbox.trace })
			.from(inbox)
			.where(eq(inbox.conversationId, conversationId))
	).flatMap((r) => (r.trace ? [r.trace] : []));
	// nothing to reload: the inputs showed already, from the inbox
	const delivered = await drain(conversationId, false, jobId ?? "");
	if (!delivered) return undefined;
	const rowColumns = {
		id: message.id,
		message: sql<Message | MemoryMessage>`${message.message}`,
		model: message.model,
		thinkingLevel: message.thinkingLevel,
		issueCommentOrigin: message.issueCommentOrigin,
		inputSource: message.inputSource,
		inputRoundId: message.inputRoundId,
		inputBatchId: message.inputBatchId,
		inputBatchKind: message.inputBatchKind,
		origin: message.origin,
		subagentId: message.subagentId,
		backgroundCallId: message.backgroundCallId,
		skillBinding: message.skillBinding,
		createdAt: message.createdAt,
	};
	let rows: OpenRow[] = [];
	if (issueRoot) {
		let roundId = conv.inputRoundId;
		if (!roundId) {
			const [round] = await db
				.select({ inputRoundId: conversation.inputRoundId })
				.from(conversation)
				.where(eq(conversation.id, conversationId));
			roundId = round?.inputRoundId ?? null;
		}
		rows = roundId
			? await db
					.select(rowColumns)
					.from(message)
					.where(
						and(
							eq(message.conversationId, conversationId),
							eq(message.inputRoundId, roundId),
							isNotNull(message.inputSource),
						),
					)
					.orderBy(asc(message.id))
			: [];
		if (!rows.length) {
			// old execution history before inputs recorded sources: only the pending request, never the whole history
			rows = await db
				.select(rowColumns)
				.from(message)
				.where(
					and(
						eq(message.conversationId, conversationId),
						sql`${message.message}->>'role' = 'user'`,
					),
				)
				.orderBy(desc(message.id))
				.limit(1);
		}
	} else
		rows = await db
			.select(rowColumns)
			.from(message)
			.where(eq(message.conversationId, conversationId))
			.orderBy(asc(message.id));
	const last = rows.at(-1);
	if ((last?.message as Message | undefined)?.role !== "user" || !last)
		throw new Error("Nothing to reply to");
	let lastMessageId = rows.reduce((max, row) => Math.max(max, row.id), 0);
	// every personal Skill explicitly selected by the inputs delivered to this Run, never by old history
	const explicitBindings = new Map<string, PersonalSkillBinding>();
	const batchRows =
		!issueRoot && delivered.length > 0
			? rows.slice(Math.max(0, rows.length - delivered.length))
			: rows.slice(-1);
	for (const row of batchRows)
		if (row.skillBinding?.source === "personal")
			explicitBindings.set(row.skillBinding.id, row.skillBinding);
	const picked = resolveTurn(cfg, conv.agentId, {
		model: last.model,
		thinking: last.thinkingLevel as ThinkingLevel,
	});
	if (!picked)
		throw new Error(`Agent "${conv.agentId}" is no longer configured`);
	const turn: Turn = sub
		? {
				...picked,
				agent: {
					...picked.agent,
					instructions: subagentInstructions(picked.agent.instructions),
				},
			}
		: picked;
	const previous = issueRoot
		? undefined
		: await db.query.compaction.findFirst({
				where: eq(compaction.conversationId, conversationId),
				orderBy: desc(compaction.id),
			});
	const session = await db.query.integrationSession.findFirst({
		where: eq(integrationSession.conversationId, conv.rootId),
		columns: { kind: true, sessionId: true, shared: true },
	});
	const saved = () => emit({ type: "saved" });
	const { incognito, unattended, workspaceId } = root;
	// a shared Integration Session runs as the Integration's app, without the sender's personal Memory or Recall
	const shared = !!session?.shared;
	const isThread = !!workspaceId;
	// the Workspace Run acts for the Conversation's Sponsor (its `user_id`), while `actor_id` is the User whose message started it
	const rootThread =
		isThread && sub
			? await db.query.conversation.findFirst({
					where: eq(conversation.id, conv.rootId),
				})
			: conv;
	// the Agent Member's Sponsor as it stands now: re-sponsoring changes billing and Connections, and removing an old
	// Sponsor leaves the Conversation runnable
	const agentMemberRow =
		isThread && rootThread?.agentId
			? (
					await db
						.select({
							role: workspaceMember.role,
							sponsorUserId: workspaceMember.sponsorUserId,
						})
						.from(workspaceMember)
						.where(
							and(
								eq(workspaceMember.workspaceId, workspaceId as string),
								eq(workspaceMember.actorKind, "agent"),
								eq(workspaceMember.actorId, rootThread.agentId),
							),
						)
				)[0]
			: undefined;
	const issueExecution = rootThread?.purpose === "issue_execution";
	if (issueExecution && !agentMemberRow?.sponsorUserId)
		throw new Error("This execution no longer has an authorised Sponsor");
	const sponsorId = issueExecution
		? (agentMemberRow?.sponsorUserId as string)
		: isThread
			? (agentMemberRow?.sponsorUserId ?? rootThread?.userId ?? conv.userId)
			: actorId;
	const issueView =
		isThread && rootThread?.issueId
			? await getIssue(
					rootThread.agentId ? "agent" : "user",
					rootThread.agentId ?? sponsorId,
					workspaceId as string,
					rootThread.issueId,
				)
			: undefined;
	let issueComments: PublicIssueComment[] | undefined;
	if (!issueRoot && isThread && rootThread?.issueId && workspaceId) {
		const sharedId = await sharedCommentsId(
			db,
			workspaceId,
			rootThread.issueId,
		);
		if (sharedId) {
			const rows = await db
				.select({
					id: message.id,
					authorKind: message.authorKind,
					authorId: message.authorId,
					message: message.message,
					replyToId: message.replyToId,
					sourceConversationId: message.sourceConversationId,
					createdAt: message.createdAt,
				})
				.from(message)
				.where(
					and(
						eq(message.conversationId, sharedId),
						isNotNull(message.authorKind),
					),
				)
				.orderBy(desc(message.id))
				.limit(20);
			issueComments = rows.reverse().map((row) => ({
				id: row.id,
				authorKind: row.authorKind as "user" | "agent",
				authorId: row.authorId as string,
				text: publicMessageText(row.message as Message),
				replyToId: row.replyToId,
				sourceConversationId: row.sourceConversationId,
				createdAt: row.createdAt,
				attachments: publicCommentAttachments(row.message),
				agentMessage: agentMessageOf(row.message),
			}));
		}
	}
	// the Run keeps the Brief it started with; its Workspace handle reads and writes through @orqestra/workspaces
	const viewed = workspaceId
		? await getWorkspace(actorId, workspaceId)
		: undefined;
	// a Subagent receives the Workspace context of its root Conversation
	const agentConfig =
		workspaceId && viewed && rootThread?.agentId
			? await getWorkspaceAgentConfig(
					actorId,
					workspaceId,
					rootThread.agentId,
				).catch((error) => {
					// the Agent Member was removed since: the Run falls back to defaults
					if (
						error instanceof WorkspaceError &&
						error.field === "agentId" &&
						error.code === "not_found"
					)
						return undefined;
					throw error;
				})
			: undefined;
	// the Workspace's Skill subset narrows the Agent Member's own Run; Subagents keep their own template's Skills
	if (!sub && agentConfig && agentConfig.allowedSkillIds !== null) {
		turn.agent = {
			...turn.agent,
			...restrictSkillSelection(
				turn.agent,
				agentConfig.allowedSkillIds,
				cfg.skills,
			),
		};
	}
	const runUserId = isThread ? sponsorId : actorId;
	// the root Conversation and the input that woke this Run decide whether Personal Tools may be used
	const scenario = toolScenario({
		isSubagent: !!sub,
		workspace: !!workspaceId,
		integration: !!session,
		scheduled: !!root.scheduledTaskId,
		incognito,
		unattended,
		nonUserTrigger: !!(
			last.origin ||
			last.subagentId ||
			last.backgroundCallId ||
			last.inputSource
		),
	});
	const personalTools =
		scenario === "personal" && turn.agent.toolPolicy?.personal === true;
	// no Tool call of an earlier attempt of this Run survives; anything it left open closes before the model sees it
	const abandoned = await closeConversationApprovals(db, {
		conversationId,
		reason: "run_invalid",
	});
	if (abandoned.length) await saved();
	const personalMcp =
		personalTools && personalMcpServers
			? await personalMcpServers.run(
					runUserId,
					{
						fetch: mcp.fetch,
						lookup: personalMcpOptions?.lookup,
						timeoutMs: personalMcpOptions?.timeoutMs,
						approvalTimeoutMs: personalMcpOptions?.approvalTimeoutMs,
						approvalPollMs: personalMcpOptions?.approvalPollMs,
					},
					personalMcpOptions?.policy,
					{
						conversationId,
						runId: jobId ?? "",
						announce: saved,
					},
				)
			: undefined;
	// the Worker receives only usable items and can read only the chosen Skill versions
	const oauth = await oauthConnectionStates(cfg, mcp.connections, runUserId);
	const toolScope = effectiveToolScope(cfg, turn.agent, { oauth });
	const scriptTemplate = cfg.sandboxProvider?.scriptTemplate;
	const personalSkills =
		personalTools && cfg.sandboxProvider
			? await personalSkillsRun(
					runUserId,
					skillFiles,
					explicitBindings,
					scriptTemplate
						? {
								provider: {
									...cfg.sandboxProvider,
									scriptTemplate,
								},
								client: orrery(cfg.sandboxProvider),
							}
						: undefined,
				)
			: undefined;
	const allowedSkillVersions = new Set(
		toolScope.skills.map((skill) => skill.versionId),
	);
	const scopedSkillFiles = (versionId: number) =>
		allowedSkillVersions.has(versionId)
			? skillFiles(versionId)
			: Promise.resolve([]);
	let runWorkspace: RunWorkspace | undefined;
	if (workspaceId && viewed) {
		const id = workspaceId;
		runWorkspace = {
			id,
			name: viewed.name,
			brief: viewed.brief,
			guidance: agentConfig?.guidance ?? "",
			canWrite: viewed.state === "active" && viewed.role !== "viewer",
			readBrief: async () => (await getWorkspace(actorId, id))?.brief ?? "",
			updateBrief: async (text) =>
				(await updateWorkspace(actorId, id, { brief: text })).brief,
		};
	}
	let lastQuestion: RunHandle["pendingQuestion"];
	const inputsAndRecovery = await inputRecovery(conv, rows as InputRow[]);

	return {
		conversationId,
		jobId: jobId ?? "",
		userId: runUserId,
		rootConversationId: conv.rootId,
		workspace: runWorkspace,
		thread:
			isThread && rootThread
				? {
						id: rootThread.id,
						title: rootThread.title,
						agentId: rootThread.agentId,
					}
				: undefined,
		agentMember:
			agentMemberRow && rootThread?.agentId
				? {
						id: rootThread.agentId,
						name:
							cfg.agents.find((a) => a.id === rootThread.agentId)?.name ??
							rootThread.agentId,
						role: agentMemberRow.role,
						sponsorUserId: agentMemberRow.sponsorUserId as string,
					}
				: undefined,
		issue: issueView
			? {
					id: issueView.issue.id,
					number: issueView.issue.number,
					title: issueView.issue.title,
					status: issueView.issue.status,
					participants: issueView.participants,
					links: issueView.links,
					activity: issueView.activity,
					comments: issueComments,
				}
			: undefined,
		integration: session && {
			kind: session.kind,
			sessionId: session.sessionId,
			shared: session.shared,
		},
		scheduledTaskId: root.scheduledTaskId ?? undefined,
		firingId: root.firingId,
		previousReport:
			!sub && !incognito && root.scheduledTaskId && root.firingId !== undefined
				? await previousReport(root.scheduledTaskId, root.firingId)
				: undefined,
		trace: {
			parent: traces.find((t) => t.parent)?.parent,
			links: traces.flatMap((t) => (t.link ? [t.link] : [])),
		},
		isSubagent: !!sub,
		unattended,
		scenario,
		personalTools,
		personalSkills,
		personalMcp,
		toolScope,
		turn,
		get pendingQuestion() {
			return lastQuestion;
		},
		inputs: inputsAndRecovery.inputs,
		inputBatches: inputsAndRecovery.inputBatches,
		recovery: inputsAndRecovery.recovery,
		transcript: {
			messages: rows.map((r) => ({
				id: r.id,
				message: r.message as Message | MemoryMessage,
				createdAt: r.createdAt,
				issueCommentOrigin: r.issueCommentOrigin,
				inputSource: r.inputSource,
				inputRoundId: r.inputRoundId,
				inputBatchId: r.inputBatchId,
				inputBatchKind: r.inputBatchKind,
			})),
			compaction: previous && {
				summary: previous.summary,
				firstKeptId: previous.firstKeptMessageId,
				createdAt: previous.createdAt,
			},
		},
		titled: conv.title !== null || conv.titleEdited,
		signal,
		async deliver() {
			const messages = ((await drain(conversationId, false, jobId ?? "")) ??
				[]) as Message[];
			if (messages.length) {
				if (personalTools) {
					const fresh = await db
						.select({ id: message.id, skillBinding: message.skillBinding })
						.from(message)
						.where(
							and(
								eq(message.conversationId, conversationId),
								gt(message.id, lastMessageId),
							),
						)
						.orderBy(asc(message.id));
					for (const row of fresh) {
						lastMessageId = Math.max(lastMessageId, row.id);
						const binding = row.skillBinding;
						if (binding?.source !== "personal") continue;
						explicitBindings.set(binding.id, binding);
						if (personalSkills) {
							const entry = personalSkills.explicit.find(
								(e) => e.id === binding.id,
							);
							if (entry) entry.name = binding.name;
							else
								personalSkills.explicit.push({
									id: binding.id,
									name: binding.name,
								});
						}
					}
				}
				await saved();
			}
			return messages;
		},
		async save(m) {
			const published = await db.transaction(async (tx) => {
				let publish =
					conv.purpose === "issue_execution" && !sub && m.role === "assistant";
				if (publish && conv.issueId && conv.workspaceId && conv.agentId) {
					// serialize publication with closing/reopening, Stop and revocation, then decide from the locked root
					await lockIssue(tx, conv.issueId);
					await lockRoot(tx, conversationId);
					const [root] = await tx
						.select({
							id: conversation.id,
							purpose: conversation.purpose,
							workspaceId: conversation.workspaceId,
							issueId: conversation.issueId,
							agentId: conversation.agentId,
							parentId: conversation.parentId,
							rootId: conversation.rootId,
							revokedAt: conversation.revokedAt,
							stoppedAt: conversation.stoppedAt,
							humanEnabled: conversation.humanEnabled,
						})
						.from(conversation)
						.where(eq(conversation.id, conv.rootId));
					const state = root ? await executionState(tx, root) : undefined;
					let issueOpen = false;
					if (root?.issueId && root.workspaceId) {
						try {
							await requireOpenIssue(tx, root.workspaceId, root.issueId);
							issueOpen = true;
						} catch (error) {
							if (
								!(
									error instanceof WorkspaceError &&
									(error.code === "issue_closed" || error.code === "not_found")
								)
							)
								throw error;
						}
					}
					publish =
						!!root &&
						root.purpose === "issue_execution" &&
						!!state &&
						state.allowed &&
						!state.stopped &&
						!state.revoked &&
						state.humanEnabled &&
						issueOpen;
				}
				// a worker that lost its job to a new Run or Retry writes nothing into that Run's round
				if (conv.workspaceId && conv.issueId) {
					await lockRoot(tx, conversationId);
					const [own] = await tx
						.select({ jobId: conversation.jobId })
						.from(conversation)
						.where(eq(conversation.id, conversationId))
						.for("update");
					if (jobId && own?.jobId && own.jobId !== jobId)
						throw new Error("The Run is no longer this job's");
				}
				const [row] = await tx
					.insert(message)
					.values({
						conversationId,
						// a Run's reply is the Agent's; a Tool result has no author
						...(m.role === "assistant" && conv.agentId
							? { authorKind: "agent" as const, authorId: conv.agentId }
							: {}),
						message: m,
						model: modelRef(turn.model),
						thinkingLevel: turn.thinking,
					})
					.returning({
						id: message.id,
						model: message.model,
						thinkingLevel: message.thinkingLevel,
					});
				const attached =
					m.role === "toolResult" && m.toolName === "attach" && !m.isError
						? (m.details as { attachment?: { name: string } } | undefined)
								?.attachment
						: undefined;
				// a retry withdrawing this message deletes the Attachment with it; the File stays
				if (attached)
					await tx
						.update(attachment)
						.set({ messageId: row.id })
						.where(
							and(
								eq(attachment.conversationId, conversationId),
								eq(attachment.name, attached.name),
								isNull(attachment.messageId),
							),
						);
				if (publish)
					return publishAssistantToComments(
						tx,
						conv,
						row.id,
						m as Extract<Message, { role: "assistant" }>,
						row.model,
						row.thinkingLevel,
					);
				return undefined;
			});
			if (published?.kind === "question")
				lastQuestion = {
					id: published.questionId,
					publicMessageId: published.publicMessageId,
					sourceMessageId: published.sourceMessageId,
				};
			if (
				published?.kind === "delivery" &&
				published.created &&
				conv.workspaceId &&
				conv.issueId
			) {
				try {
					await recordAgentAttention({
						workspaceId: conv.workspaceId,
						reason: "delivery",
						subjectKind: "message",
						subjectId: String(published.publicMessageId),
						issueId: conv.issueId,
						conversationId,
						messageId: published.publicMessageId,
						agentId: published.agentId,
					});
				} catch (error) {
					// Attention is a projection: a failure to write it does not fail the Run
					console.error("could not record the delivery's Attention", error);
				}
			}
			await emit(
				m.role === "assistant"
					? { type: "end", subagent: sub }
					: { type: "saved" },
			);
		},
		attach: (name, body) =>
			storeAttachment(store, conv, name, body, { signal, origin: "agent" }),
		async stream(event) {
			await emit({ ...event, subagent: sub });
		},
		async compacted(summary, firstKeptId, tokensBefore) {
			await db.insert(compaction).values({
				conversationId,
				summary,
				firstKeptMessageId: firstKeptId,
				tokensBefore,
			});
			await saved();
		},
		async finish(outcome, { question = false, quiet = false } = {}) {
			if (signal.aborted) {
				end();
				await stopped(conv, jobId, signal, async () => cfg, mcp);
				return [];
			}
			// an Unattended Run cut off at its step cap ends partial
			const status = question
				? "question"
				: outcome?.outcome === "partial"
					? "partial"
					: "completed";
			const next = (await drain(
				conversationId,
				sub
					? () => outcome ?? { outcome: "completed" }
					: status === "completed"
						? quiet
							? "quiet"
							: true
						: status,
				jobId ?? "",
			)) as Message[] | undefined;
			if (!next) throw new Error("The Run is no longer this job's");
			await saved();
			if (!next.length) {
				end();
				if (!sub) await alertRun(conversationId, status);
			}
			return next;
		},
		streamSimple: metered(limit(cfg.streamSimple), {
			reached: async () => !!(await spendingLimitStatus(sponsorId))?.reached,
			record: (counted) =>
				db.insert(usage).values({
					userId: sponsorId,
					// the general worker is no Agent Definition
					agentId: conv.agentId,
					agentName: conv.agentId === null ? null : turn.agent.name,
					conversationId: conv.rootId,
					// the Workspace the Run worked in; null for a personal Run
					workspaceId,
					issueId: rootThread?.issueId ?? null,
					scheduledTaskId: root.scheduledTaskId,
					...counted,
				}),
		}),
		async setTitle(title) {
			await db
				.update(conversation)
				.set({ title })
				// a rename that landed meanwhile wins
				.where(
					and(
						eq(conversation.id, conversationId),
						eq(conversation.titleEdited, false),
					),
				);
			await saved();
		},
		async sandbox() {
			const provider = cfg.sandboxProvider;
			if (!provider) throw new Error("No Sandbox Provider is configured");
			const client = orrery(provider);
			return {
				...(await ensureSandbox(conversationId, client, provider, { signal })),
				client,
			};
		},
		skillFiles: scopedSkillFiles,
		store,
		connections: mcp.connections,
		async attachment(name) {
			// this Conversation's, else the nearest ancestor's, up to the top-level Conversation (same User throughout)
			const { rows } = await db.execute<{ key: string }>(
				sql`with recursive up as (
					select id, parent_id, depth from conversation where id = ${conversationId}
					union all
					select c.id, c.parent_id, c.depth from conversation c join up on c.id = up.parent_id
				)
				select f.key from up join attachment a on a.conversation_id = up.id
				join library_file f on f.id = a.file_id
				where a.name = ${name}
				order by up.depth desc limit 1`,
			);
			return rows[0] && { key: rows[0].key };
		},
		// an Incognito Conversation's Runs, its Subagents' too, have no memory; nor a Workspace-scoped or shared
		// Integration Session one, whose other Collaborators or readers would otherwise read one User's private Memory
		memory:
			memoryService &&
			!incognito &&
			!workspaceId &&
			!shared &&
			(await memoryOn(sponsorId))
				? memoryService.forRun({
						userId: sponsorId,
						conversationId,
						readOnly: !!sub,
					})
				: undefined,
		// a Subagent works within its parent's Conversation, so that is not a past one either; a Workspace Conversation
		// and a shared Integration Session recall nothing personal
		recall: workspaceId || shared ? noRecall : recallOf(sponsorId, conv.rootId),
		timer: sub
			? undefined
			: {
					set: (delay, note) =>
						setTimer(conversationId, {
							delay,
							note,
							model: modelRef(turn.model),
							thinkingLevel: turn.thinking,
							maxRings: cfg.limits.timerRingsPerUserMessage,
						}),
					cancel: () => cancelTimer(conversationId),
				},
		backgroundCalls: {
			start: (call, trace) => startBackgroundCall(conversationId, call, trace),
		},
		subagents:
			conv.depth < cfg.limits.maxSubagentDepth
				? subagentsOf(cfg, conv, turn, saved, mcp)
				: undefined,
	};
}

/**
 * Each Subagent runs in a Conversation of its own, in the background and past the parent's Run, up to MAX_SUBAGENTS of the tree at once;
 * it hands back its result as a Notification that wakes the parent.
 */
function subagentsOf(
	cfg: Snapshots,
	conv: typeof conversation.$inferSelect,
	parent: Turn,
	saved: () => Promise<unknown>,
	mcp?: McpAccess,
): RunHandle["subagents"] {
	const parentId = conv.id;
	const find = async (tx: Tx, number: number) => {
		const row = await tx.query.subagent.findFirst({
			where: and(subagentOf(parentId), eq(subagent.number, number)),
		});
		if (!row) throw new NoSuchSubagent(number);
		return row;
	};
	return {
		async start(toolCallId, tasks, trace) {
			const picked = tasks.map((t) => {
				const template = cfg.agents.find((a) => a.id === t.template);
				if (t.template && !template) throw new NoSuchTemplate(t.template);
				// the Model named for the task, else its template's, else its parent's: the first enabled; a level the Model
				// does not offer becomes its default once the Subagent's Turn is resolved
				const enabled = (ref?: string) =>
					cfg.models.find((m) => modelRef(m) === ref);
				return {
					brief: t.brief,
					title: t.title,
					template,
					model: enabled(t.model) ?? enabled(template?.model) ?? parent.model,
					thinking: t.thinking ?? template?.thinking ?? parent.thinking,
				};
			});
			const { first, children } = await db.transaction(async (tx) => {
				await lockRoot(tx, parentId);
				await spend(tx, conv.rootId, picked.length);
				const [{ numbered }] = await tx
					.select({
						numbered: sql<number>`coalesce(max(${subagent.number}), 0)`,
					})
					.from(subagent)
					.where(subagentOf(parentId));
				const first = Number(numbered) + 1;
				const children = await tx
					.insert(conversation)
					.values(
						picked.map((t) => ({
							userId: conv.userId,
							// a Subagent copies its parent's actor and Workspace, as its User
							actorId: conv.actorId,
							workspaceId: conv.workspaceId,
							parentId,
							agentId: t.template?.id ?? null,
							// the parent's title, so the Subagent is not titled by a Model request
							title: t.title,
						})),
					)
					.returning({ id: conversation.id });
				await tx.insert(subagent).values(
					picked.map((t, i) => ({
						conversationId: children[i].id,
						toolCallId,
						number: first + i,
						brief: t.brief,
						trace,
					})),
				);
				await tx.insert(inbox).values(
					picked.map((t, i) => ({
						conversationId: children[i].id,
						message: { role: "user", content: t.brief, timestamp: Date.now() },
						model: modelRef(t.model),
						thinkingLevel: t.thinking,
						wake: true,
						trace: trace && { parent: trace },
					})),
				);
				return { first, children };
			});
			// beyond MAX_SUBAGENTS they stay queued until one finishes
			for (const c of children) await ensureRun(c.id);
			await saved();
			return children.map((_, i) => first + i);
		},

		async message(number, text, trace) {
			const row = await db.transaction(async (tx) => {
				await lockRoot(tx, parentId);
				const row = await find(tx, number);
				const continued = !["queued", "running"].includes(row.outcome);
				if (continued) {
					await spend(tx, conv.rootId, 1);
					// it waits for a slot like a new one, and a stop catches it while it waits; its Notification now links to this call
					await tx
						.update(subagent)
						.set({ outcome: "queued", trace })
						.where(eq(subagent.conversationId, row.conversationId));
				}
				// it continues on the Model it last used
				const last = await lastModel(tx, row.conversationId);
				await tx.insert(inbox).values({
					conversationId: row.conversationId,
					message: { role: "user", content: text, timestamp: Date.now() },
					model: last?.model ?? modelRef(parent.model),
					thinkingLevel: last?.thinkingLevel ?? parent.thinking,
					wake: true,
					// a running one reads it in the Run it is in
					trace: continued && trace ? { link: trace } : undefined,
				});
				return { ...row, continued };
			});
			await ensureRun(row.conversationId);
			await saved();
			return { continued: row.continued };
		},

		async stop(numbers) {
			await db.transaction(async (tx) => {
				for (const n of numbers) await find(tx, n);
			});
			return stopSubagents(
				parentId,
				cancelStopped(async () => cfg, mcp),
				numbers,
			);
		},
	};
}

/**
 * Starts the BullMQ workers for top-level and Subagent Runs plus the listener for stop requests, after queueing again
 * the Runs a crash left without a job; resolves to a close function. `handler` produces each Run's reply.
 */
export async function serveRuns(
	deps: RunDeps,
	handler: RunHandler,
	{
		concurrency = 8,
		subagentConcurrency = 8,
		providerConcurrency = 8,
		stalledInterval = 30_000,
		onFailed,
	}: ServeOptions = {},
) {
	const { config, store, mcp } = deps;
	// so failRun tells it of a Run that some start in this process could not queue
	const untell = tellFailedRuns(onFailed);
	// one Provider's limit holds across this worker's Runs and configs
	const limited = { ...deps, limit: providerLimiter(providerConcurrency) };
	const databaseUrl = process.env.DATABASE_URL as string;
	// a pool connection held for good, since LISTEN is per connection
	const listener = await db.$client.connect();
	await listener.query(`LISTEN ${STOP_CHANNEL}`);
	listener.on("notification", (n) => active.get(n.payload ?? "")?.abort());

	const workers = (
		[
			[AGENT_RUNS_QUEUE, concurrency],
			[SUBAGENT_RUNS_QUEUE, subagentConcurrency],
		] as const
	).map(([queue, concurrency]) => {
		const worker = new Worker(
			queue,
			(job) => execute(limited, job.data.conversationId, job.id, handler),
			{
				concurrency,
				// bullmq tables live in their own "bullmq" schema; migrate is advisory-locked across processes
				connection: { connectionString: databaseUrl, migrate: true },
				// a run lost to a crashed worker fails instead of re-running; the UI offers a retry.
				// The pg backend requeues a stalled job with a deferred failure, which a worker then emits as 'failed' below
				maxStalledCount: 0,
				stalledInterval,
			},
			createPostgresBackend,
		);
		worker.on("failed", (job, err) => {
			console.error(`job ${job?.id} failed`, err);
			if (job)
				void failed(job.data.conversationId, job.id, err, config, mcp).catch(
					(error) =>
						console.error(`could not handle job ${job.id}'s failure`, error),
				);
		});
		worker.on("error", (err) => console.error("worker error", err));
		return worker;
	});
	const timers = new Worker(
		TIMERS_QUEUE,
		(job) => ring(job.data.conversationId, job.data.ringsAt),
		{ connection: { connectionString: databaseUrl, migrate: true } },
		createPostgresBackend,
	);
	timers.on("failed", (job, err) =>
		console.error(`Timer job ${job?.id} failed`, err),
	);
	timers.on("error", (err) => console.error("worker error", err));
	// a Firing only starts a Conversation, whose Run goes to agent-runs
	const firings = new Worker(
		FIRINGS_QUEUE,
		(job) => fire(config, job.data.taskId, job.id as string),
		{ connection: { connectionString: databaseUrl, migrate: true } },
		createPostgresBackend,
	);
	firings.on("failed", (job, err) =>
		console.error(`Firing job ${job?.id} failed`, err),
	);
	firings.on("error", (err) => console.error("worker error", err));
	// polls hold no Run, Timer or Subagent slot
	const polls = new Worker(
		BACKGROUND_CALLS_QUEUE,
		(job) =>
			pollBackgroundCall(
				config,
				job.data.backgroundCallId,
				job.id as string,
				mcp,
			),
		{
			connection: { connectionString: databaseUrl, migrate: true },
			concurrency: 8,
		},
		createPostgresBackend,
	);
	polls.on("failed", (job, err) =>
		console.error(`Background Call job ${job?.id} failed`, err),
	);
	polls.on("error", (err) => console.error("worker error", err));
	// one Workspace purge at a time; its job id makes a retry or a startup requeue add no second job
	const purges = new Worker(
		WORKSPACE_PURGES_QUEUE,
		(job) => deps.purgeWorkspace(job.data.workspaceId),
		{
			connection: { connectionString: databaseUrl, migrate: true },
			concurrency: 1,
		},
		createPostgresBackend,
	);
	purges.on("failed", (job, err) =>
		console.error(`Workspace purge job ${job?.id} failed`, err),
	);
	purges.on("error", (err) => console.error("worker error", err));
	workers.push(timers, firings, polls, purges);
	// the pg backend doesn't emit 'error' on connect failure, so fail fast instead of idling silently
	await Promise.all(workers.map((w) => w.waitUntilReady()));
	await requeue();
	await requeueBackgroundCalls();
	// a purge interrupted by a crash is taken up again, its job id keeping the requeue from adding a second
	for (const id of await deletingWorkspaces()) await enqueueWorkspacePurge(id);
	// every worker sweeps; a row is deleted, with its object, by whichever gets it first
	const sweep = setInterval(
		() =>
			sweepPendingFiles(store).catch((error) =>
				console.error("could not sweep pending Files", error),
			),
		3600_000,
	);
	// pending approvals whose Owner never answered close on expiry even if no Tool call is waiting on them
	const approvals = setInterval(
		() =>
			expirePersonalMcpApprovals(db).catch((error) =>
				console.error("could not sweep expired personal MCP approvals", error),
			),
		30_000,
	);
	approvals.unref?.();

	return async () => {
		clearInterval(sweep);
		clearInterval(approvals);
		await Promise.all(workers.map((w) => w.close()));
		listener.release(true); // destroy rather than return a LISTENing connection to the pool
		untell();
	};
}

/**
 * Queues again the Runs left running without a job, lost to a crash between saving a Run's start and queueing it:
 * each process that starts Runs (a worker, the api) does this as it starts, so whichever crashed there queues them on its restart.
 * Each is queued as the job its start saved, so a Run that has its job, or that its start is queueing right now, gets no second one.
 */
export async function requeue() {
	const running = await db
		.select({ id: conversation.id })
		.from(conversation)
		.where(eq(conversation.status, "running"));
	for (const c of running) await enqueue(c.id);
	// an Issue execution whose committed instruction was never woken (a crash between commit and enqueue)
	const waiting = await db
		.select({ id: conversation.id })
		.from(conversation)
		.where(
			and(
				eq(conversation.purpose, "issue_execution"),
				eq(conversation.status, "idle"),
				isNull(conversation.revokedAt),
				exists(
					db
						.select({ id: inbox.id })
						.from(inbox)
						.where(
							and(
								eq(inbox.conversationId, conversation.id),
								eq(inbox.wake, true),
							),
						),
				),
			),
		);
	for (const c of waiting)
		await ensureRun(c.id).catch((error) =>
			console.error(`could not wake Issue execution ${c.id}`, error),
		);
}
