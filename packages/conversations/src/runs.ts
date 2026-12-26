import { randomUUID } from "node:crypto";
import type { Message } from "@earendil-works/pi-ai";
import { resolveTurn } from "@orqestra/agents";
import { type Db, db, type Tx } from "@orqestra/db";
import {
	backgroundCall,
	conversation,
	type FiringOutcome,
	firing,
	type InputOrigin,
	type InputSource,
	inbox,
	issueAgentMessage,
	issueHandoff,
	MAX_AGENT_DELIVERIES,
	message,
	messageMention,
	messageReference,
	type RunFailure,
	scheduledTask,
	subagent,
	timer,
	type WorkspaceMemberKind,
	workspace,
	workspaceMember,
} from "@orqestra/db/schema";
import { closeConversationApprovals } from "@orqestra/mcp";
import {
	recordMentionAttention,
	recordReplyAttention,
	type WorkspaceRole,
} from "@orqestra/workspaces";
import { createPostgresBackend, Queue } from "bullmq";
import {
	and,
	asc,
	count,
	desc,
	eq,
	exists,
	gt,
	inArray,
	isNotNull,
	isNull,
	lt,
	or,
	sql,
} from "drizzle-orm";
import { alertRun } from "./alerts.ts";
import {
	type NotificationKind,
	type NotificationTarget,
	notificationMessage,
	wakeFor,
} from "./notifications.ts";
import type { TraceCarrier } from "./serve.ts";
import { messageText, type PersonalSkillBinding } from "./shared.ts";
import type { Snapshots } from "./snapshots.ts";
import { SpendingLimitReached } from "./spending.ts";
import { MAX_QUOTED_BYTES } from "./uploads.ts";

/** Locks the row of a Conversation's root, the top-level Conversation of its tree: every Run start and finish in the tree decides under it. */
export const lockRoot = (tx: Tx, conversationId: string) =>
	tx.execute(
		sql`select 1 from ${conversation} where ${conversation.id} = (select ${conversation.rootId} from ${conversation} where ${conversation.id} = ${conversationId}) for update`,
	);

/** The authority and execution flags of a Conversation's Run, decided once from the live rows. */
export type ExecutionState = {
	/** The root is still authorised by its Workspace, Agent Member and Sponsor; an Issue comment root never is. */
	allowed: boolean;
	reason:
		| "ok"
		| "issue_comments"
		| "missing"
		| "revoked"
		| "workspace"
		| "agent"
		| "sponsor";
	sponsorUserId?: string;
	agentRole?: WorkspaceRole;
	/** The Agent is a Workspace Member with a Sponsor. */
	agentMember: boolean;
	/** The Agent's Sponsor is a User Member who may write. */
	sponsorValid: boolean;
	turn?: NonNullable<ReturnType<typeof resolveTurn>>;
	pickable: boolean;
	stopped: boolean;
	humanEnabled: boolean;
	handoffId: string | null;
	revoked: boolean;
};

type ExecutionConversation = Pick<
	typeof conversation.$inferSelect,
	| "id"
	| "purpose"
	| "workspaceId"
	| "issueId"
	| "agentId"
	| "parentId"
	| "rootId"
	| "revokedAt"
> &
	Partial<
		Pick<
			typeof conversation.$inferSelect,
			"stoppedAt" | "humanEnabled" | "handoffId"
		>
	>;

const executionDenied = (reason: ExecutionState["reason"]): ExecutionState => ({
	allowed: false,
	reason,
	agentMember: false,
	sponsorValid: false,
	pickable: false,
	stopped: false,
	humanEnabled: false,
	handoffId: null,
	revoked: false,
});

async function executionRootState(
	tx: Db | Tx,
	conv: ExecutionConversation,
	cfg?: Snapshots,
): Promise<ExecutionState> {
	const revoked = conv.revokedAt !== null;
	const stopped = conv.stoppedAt !== null && conv.stoppedAt !== undefined;
	const humanEnabled = conv.humanEnabled ?? false;
	const handoffId = conv.handoffId ?? null;
	let workspaceActive = false;
	let agentMember = false;
	let sponsorValid = false;
	let agentRole: WorkspaceRole | undefined;
	let sponsorUserId: string | undefined;
	let turn: ExecutionState["turn"];
	let pickable = false;
	if (conv.workspaceId) {
		const [ws] = await tx
			.select({ state: workspace.state })
			.from(workspace)
			.where(eq(workspace.id, conv.workspaceId));
		workspaceActive = ws?.state === "active";
		if (conv.agentId) {
			const [member] = await tx
				.select({
					role: workspaceMember.role,
					sponsorUserId: workspaceMember.sponsorUserId,
				})
				.from(workspaceMember)
				.where(
					and(
						eq(workspaceMember.workspaceId, conv.workspaceId),
						eq(workspaceMember.actorKind, "agent"),
						eq(workspaceMember.actorId, conv.agentId),
					),
				);
			agentRole = member?.role;
			sponsorUserId = member?.sponsorUserId ?? undefined;
			agentMember = !!sponsorUserId;
			if (sponsorUserId) {
				const [sponsor] = await tx
					.select({ role: workspaceMember.role })
					.from(workspaceMember)
					.where(
						and(
							eq(workspaceMember.workspaceId, conv.workspaceId),
							eq(workspaceMember.actorKind, "user"),
							eq(workspaceMember.actorId, sponsorUserId),
						),
					);
				sponsorValid = !!sponsor && sponsor.role !== "viewer";
			}
			if (cfg) {
				turn = resolveTurn(cfg, conv.agentId);
				pickable = !!turn?.agent.pickable;
			}
		}
	}
	const allowed = !revoked && workspaceActive && agentMember && sponsorValid;
	const reason: ExecutionState["reason"] = revoked
		? "revoked"
		: !conv.workspaceId || !conv.agentId
			? "missing"
			: !workspaceActive
				? "workspace"
				: !agentMember
					? "agent"
					: !sponsorValid
						? "sponsor"
						: "ok";
	return {
		allowed,
		reason,
		...(sponsorUserId ? { sponsorUserId } : {}),
		...(agentRole ? { agentRole } : {}),
		agentMember,
		sponsorValid,
		...(turn ? { turn } : {}),
		pickable,
		stopped,
		humanEnabled,
		handoffId,
		revoked,
	};
}

/**
 * The single authority decision for a Conversation's Run: an Issue comment root never executes, an Issue execution
 * root needs its Workspace active, its Agent Member present and its Sponsor still an Owner or Editor, and a Subagent
 * of an execution shares its root's authority. Returns the live flags and Agent details callers need.
 */
export async function executionState(
	tx: Db | Tx,
	conv: ExecutionConversation,
	cfg?: Snapshots,
): Promise<ExecutionState> {
	if (conv.purpose === "issue_comments")
		return executionDenied("issue_comments");
	if (conv.purpose === "issue_execution")
		return executionRootState(tx, conv, cfg);
	if (conv.parentId && conv.rootId && conv.rootId !== conv.id) {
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
				handoffId: conversation.handoffId,
			})
			.from(conversation)
			.where(eq(conversation.id, conv.rootId));
		if (root?.purpose === "issue_execution")
			return executionRootState(tx, root, cfg);
	}
	return {
		allowed: true,
		reason: "ok",
		agentMember: true,
		sponsorValid: true,
		pickable: true,
		stopped: false,
		humanEnabled: true,
		handoffId: null,
		revoked: false,
	};
}

/** Subagents and Background Calls a tree's Agents may start, or Subagents continue, in all since the User's last message to its root, so Notifications cannot keep them delegating forever. */
export const MAX_SUBAGENTS_PER_USER_MESSAGE = 16;

export { MAX_AGENT_DELIVERIES };

/** Starting or continuing these Subagents, or starting a Background Call, would spend more than the budget since the User's last message; `used` were already. */
export class BudgetExceeded extends Error {
	override name = "BudgetExceeded";
	constructor(
		readonly used: number,
		readonly max = MAX_SUBAGENTS_PER_USER_MESSAGE,
	) {
		super(`${used} of ${max} subagents used since the user's last message`);
	}
}

/**
 * Under the root's lock: spends `more` of the tree's budget of Subagents started or continued once finished and of Background Calls started, since the User's last message.
 * Throws, spending nothing, when it would run out.
 */
export async function spend(tx: Tx, rootId: string, more: number) {
	const [{ used }] = await tx
		.update(conversation)
		.set({
			subagentsSinceUser: sql`${conversation.subagentsSinceUser} + ${more}`,
		})
		.where(eq(conversation.id, rootId))
		.returning({ used: conversation.subagentsSinceUser });
	if (used > MAX_SUBAGENTS_PER_USER_MESSAGE)
		throw new BudgetExceeded(used - more);
}

/** The root of a Conversation's tree, whose page shows the whole tree; undefined when it is gone. */
export const rootOf = async (conversationId: string) =>
	(
		await db.query.conversation.findFirst({
			columns: { rootId: true },
			where: eq(conversation.id, conversationId),
		})
	)?.rootId;

/** Matches the inputs that are no Notification, of a Subagent or a Background Call: a Question waits for those only. */
const notNotification = and(
	isNull(inbox.subagentId),
	isNull(inbox.backgroundCallId),
);
/** A User's own message, the only kind that answers a pending Question. */
const userInput = and(notNotification, isNull(inbox.agentMessageId));

/** Matches the `subagent` rows of a parent Conversation's Subagents. */
export const subagentOf = (parentId: string) =>
	inArray(
		subagent.conversationId,
		db
			.select({ id: conversation.id })
			.from(conversation)
			.where(eq(conversation.parentId, parentId)),
	);

/** Subagents of one tree running at once; more wait their turn. */
export const MAX_SUBAGENTS = 4;

/** BullMQ queues with one job `{ conversationId }` per Run: top-level Conversations', and Subagents' apart so these cannot starve them. */
export const AGENT_RUNS_QUEUE = "agent-runs";
export const SUBAGENT_RUNS_QUEUE = "subagent-runs";
/** BullMQ queue with one job `{ taskId }` per Firing: a Job Scheduler per recurring Scheduled Task, a delayed job per one-time one. */
export const FIRINGS_QUEUE = "firings";
/** BullMQ queue with one idempotent job `{ workspaceId }` per Workspace being purged. */
export const WORKSPACE_PURGES_QUEUE = "workspace-purges";

/** NOTIFY channel carrying a Conversation's ConversationEvents (worker -> web SSE). */
export const conversationChannel = (conversationId: string) =>
	`conversation_${conversationId}`;

/** NOTIFY channel whose payload is the id of the Conversation whose run should stop (web -> worker). */
export const STOP_CHANNEL = "conversation_stop";

/** Sends a ConversationEvent to the pages showing this Conversation; a Subagent's events go to its root's id. */
export const notify = (conversationId: string, event: ConversationEvent) =>
	db.execute(
		sql`select pg_notify(${conversationChannel(conversationId)}, ${JSON.stringify(event)})`,
	);

/** Tells the pages showing this Conversation that what it shows changed: every change of state sends it. */
export const saved = (conversationId: string) =>
	notify(conversationId, { type: "saved" });

/** Asks whichever worker runs these Conversations' Runs to abort them. */
export const requestStop = (conversationIds: string[]) =>
	Promise.all(
		conversationIds.map((id) =>
			db.execute(sql`select pg_notify(${STOP_CHANNEL}, ${id})`),
		),
	);

// `subagent` is the subagent row id when the streaming reply is a Subagent's; without it, the Conversation's own
export type ConversationEvent =
	| { type: "start"; subagent?: string } // an Agent reply began streaming
	| {
			type: "delta";
			kind: "text" | "thinking";
			index: number;
			delta: string;
			subagent?: string;
	  }
	| { type: "end"; subagent?: string } // that reply finished, saved or failed: reload, then drop its live copy
	| { type: "saved" }; // messages, title, status or compaction changed in the db: reload them

// How Runs start and end, shared by the web app (User messages, stops) and the worker (Subagents, Notifications).

const newQueue = (name: string) =>
	new Queue(
		name,
		{
			connection: {
				connectionString: process.env.DATABASE_URL as string,
				// the api may schedule a Firing before any worker has set up BullMQ's schema
				migrate: true,
			},
		},
		createPostgresBackend,
	);
const queues = new Map<string, ReturnType<typeof newQueue>>();
/** The queue of top-level Runs, of Subagent Runs, of Timers, of Background Call polls or of Firings. */
export function runQueue(
	name:
		| typeof AGENT_RUNS_QUEUE
		| typeof SUBAGENT_RUNS_QUEUE
		| "timers"
		| "background-calls"
		| typeof FIRINGS_QUEUE
		| typeof WORKSPACE_PURGES_QUEUE,
) {
	const queue = queues.get(name) ?? newQueue(name);
	queues.set(name, queue);
	return queue;
}

/** A new job id for a Run that is starting, saved with its `running` status so `enqueue` can queue it more than once. */
export const newJobId = () => randomUUID();

/**
 * Queues the Run a Conversation's `running` status started, as the job its `jobId` names:
 * queueing it again (the worker's startup requeue racing the start) adds no second job.
 * Marks nothing when it throws: the Run's start fails it (`ensureRun`, `retry`); one that has its job is that job's to end.
 */
export async function enqueue(conversationId: string) {
	const conv = await db.query.conversation.findFirst({
		where: eq(conversation.id, conversationId),
	});
	if (!conv) return;
	await runQueue(conv.parentId ? SUBAGENT_RUNS_QUEUE : AGENT_RUNS_QUEUE).add(
		"run",
		{ conversationId },
		{
			jobId: conv.jobId ?? undefined,
			removeOnComplete: true,
			removeOnFail: 1000,
		},
	);
}

/**
 * Queues the purge of a Workspace whose row is already `deleting`. The job's id is the Workspace id, so asking again while it
 * waits, runs or retries adds no second job; retries with backoff, the purge itself being idempotent.
 * A job that gave up is removed first, so the startup requeue or a second DELETE can add it again.
 */
export async function enqueueWorkspacePurge(workspaceId: string) {
	const queue = runQueue(WORKSPACE_PURGES_QUEUE);
	const existing = await queue.getJob(workspaceId);
	if (existing && (await existing.getState()) === "failed")
		await existing.remove();
	await queue.add(
		"purge",
		{ workspaceId },
		{
			jobId: workspaceId,
			removeOnComplete: true,
			// a failed purge is retried by the next requeue or DELETE, not left to collide with it
			removeOnFail: true,
			attempts: 5,
			backoff: { type: "exponential", delay: 5_000 },
		},
	);
}

/**
 * A Conversation whose Run is still the one job `job` runs: running with that jobId (or none, as before jobIds);
 * `unopened`, and no job opened it yet (see `drain`).
 */
const runOf = (job: string, unopened = false) =>
	and(
		eq(conversation.status, "running"),
		or(isNull(conversation.jobId), eq(conversation.jobId, job)),
		unopened
			? sql`${conversation.openedJobId} is distinct from ${job}`
			: undefined,
	);

/**
 * Under the root's lock (which `tx` holds): whether the Conversation's Run is still job `job`'s (`runOf`), which then records the job opened it,
 * so no start that could not queue it fails or settles it from then on.
 */
const claim = async (tx: Tx, conversationId: string, job: string) =>
	(
		await tx
			.update(conversation)
			// each step claims: updatedAt kept, so a running Conversation keeps its place in the list
			.set({ openedJobId: job, updatedAt: sql`${conversation.updatedAt}` })
			.where(and(eq(conversation.id, conversationId), runOf(job)))
			.returning({ id: conversation.id })
	).length > 0;

/**
 * Decides once, under the root's lock, that the Conversation's Run is still job `job`'s (see `claim`): a job that ends its Run otherwise
 * than by its drain (serve.ts `stopped`, `failed`) acts on that Run's Subagents and Background Calls only when this is true,
 * as another Run, which Retry, a new message or the parent continuing it started since, has its own.
 */
export const claimRun = (conversationId: string, job: string) =>
	db.transaction(async (tx) => {
		await lockRoot(tx, conversationId);
		return claim(tx, conversationId, job);
	});

/** The `onFailed` of the Runs this process serves, which `serveRuns` sets: a process that serves none tells nobody. */
let onFailed:
	| ((conversationId: string, error: Error, job: string) => Promise<void>)
	| undefined;
/** Sets it, and returns what unsets it unless a later `serveRuns` set its own since. */
export const tellFailedRuns = (told: typeof onFailed) => {
	onFailed = told;
	return () => {
		if (onFailed === told) onFailed = undefined;
	};
};

/**
 * Fails a top-level Run, job `job`'s: marks it failed (and its Firing, see `endRun`), Alerts its User and tells `onFailed`.
 * Every top-level Run that fails ends here, only while it is still that job's (`runOf`): one whose job failed (serve.ts `failed`),
 * and one that could not be queued, `unopened`, only while no job opened it either: another process's requeue may have queued it meanwhile.
 * False when it failed nothing. An Alert that throws is logged: `onFailed` is still told.
 */
export async function failRun(
	conversationId: string,
	error: Error,
	job: string,
	unopened = false,
) {
	const paused = await endRun(
		conversationId,
		"failed",
		error instanceof SpendingLimitReached ? "spending_limit" : "error",
		false,
		job,
		unopened,
	);
	if (paused === undefined) return false;
	// one Alert: a failure that auto-paused the Firing's task says so
	await alertRun(conversationId, paused ? "auto_paused" : "failed").catch((e) =>
		console.error(`could not Alert of Run ${conversationId}'s failure`, e),
	);
	await onFailed?.(conversationId, error, job);
	return true;
}

/**
 * A Run its start could not queue, as job `jobId`, fails (`failRun`) and `error` is thrown, whatever else fails on the way;
 * unless a job opened it meanwhile, as another process's requeue queued it: it goes on, started.
 */
export async function failUnqueued(
	conversationId: string,
	jobId: string,
	error: Error,
) {
	const failed = await failRun(conversationId, error, jobId, true).catch(
		(e) => {
			console.error(`could not fail Run ${conversationId}`, e);
			return true;
		},
	);
	if (failed) throw error;
}

/**
 * Starts a Run for a Conversation that has none, a wake input in its inbox and room to run (a Subagent waits for a free slot);
 * decided under its root's lock, so inputs arriving together start one Run. True when it started one.
 * A top-level one that has nothing to wake it may be a Firing whose tree has just finished: that ends now (see `endIdleFiring`).
 * A Run it started that cannot be queued fails, as one whose job failed does, unless a job opened it meanwhile (see `failUnqueued`):
 * a Subagent's Notification tells the parent; a top-level one is failed by `failRun`, and the error thrown.
 */
export async function ensureRun(conversationId: string, hasInput = false) {
	let fired: Awaited<ReturnType<typeof endIdleFiring>>;
	const started = await db.transaction(async (tx) => {
		await lockRoot(tx, conversationId);
		const conv = await tx.query.conversation.findFirst({
			where: eq(conversation.id, conversationId),
		});
		if (!conv || conv.status === "running") return undefined;
		// an Issue's shared comment root never runs; a revoked or unauthorised execution does not either
		if (conv.purpose === "issue_comments") return undefined;
		const state = await executionState(tx, conv);
		if (state.stopped) {
			if (conv.purpose === "issue_execution")
				await tx.delete(inbox).where(eq(inbox.conversationId, conversationId));
			return undefined;
		}
		if (conv.purpose === "issue_execution" || conv.parentId) {
			if (!state.allowed) {
				if (conv.purpose === "issue_execution" && conv.revokedAt === null)
					await tx
						.update(conversation)
						.set({ revokedAt: new Date() })
						.where(eq(conversation.id, conv.id));
				return undefined;
			}
		}
		// a Thread send writes a User message straight to `message`, with its author, and starts the Run from it;
		// a personal send and a mid-Run input wait in the inbox instead
		const [wake] = hasInput
			? [true]
			: await tx
					.select({ id: inbox.id })
					.from(inbox)
					.where(
						and(
							eq(inbox.conversationId, conversationId),
							eq(inbox.wake, true),
							// a Question waits for the User: Notifications and Agent messages go with the reply
							conv.awaitingReply ? userInput : undefined,
						),
					)
					.limit(1);
		if (!wake) {
			// what its Firing waited on may have ended with no Run to follow: a stopped Subagent, a cancelled call, a Question
			if (!conv.parentId) fired = await endIdleFiring(tx, conv);
			return undefined;
		}
		if (conv.parentId) {
			// counted by Run, not outcome, across the tree: a stopped Subagent holds its slot until its Run has ended,
			// and one waiting idle for its own Subagents holds none
			const [{ running }] = await tx
				.select({ running: count() })
				.from(conversation)
				.where(
					and(
						eq(conversation.rootId, conv.rootId),
						isNotNull(conversation.parentId),
						eq(conversation.status, "running"),
					),
				);
			if (running >= MAX_SUBAGENTS) return undefined;
			await tx
				.update(subagent)
				.set({ outcome: "running" })
				.where(eq(subagent.conversationId, conversationId));
		}
		const jobId = newJobId();
		await tx
			.update(conversation)
			.set({
				status: "running",
				jobId,
				...(conv.purpose === "issue_execution" && !conv.parentId
					? {
							inputRoundId: randomUUID(),
							inputUnknowns: null,
							inputRecordedActions: null,
						}
					: {}),
			})
			.where(eq(conversation.id, conversationId));
		return { parentId: conv.parentId, jobId };
	});
	if (fired?.paused) await unschedule(fired.taskId);
	if (fired)
		await alertRun(
			conversationId,
			fired.paused ? "auto_paused" : fired.outcome,
		);
	if (!started) return false;
	try {
		await enqueue(conversationId);
	} catch (error) {
		// it has no job whose failure would end it
		if (!started.parentId)
			await failUnqueued(conversationId, started.jobId, error as Error);
		else
			await endSubagent(
				conversationId,
				{
					outcome: "failed",
					failure: `[The subagent could not be started: ${(error as Error).message}]`,
				},
				started.jobId,
				true,
			);
	}
	return true;
}

/**
 * Under the root's lock (which `tx` holds): puts an input sent by a Scheduled Task or delivered by a Timer in the inbox, as a wake input,
 * and makes the Conversation's Runs Unattended Runs until the User's next message. The caller then calls `ensureRun`.
 */
export async function queueInput(
	tx: Tx,
	input: Omit<
		typeof inbox.$inferInsert,
		"wake" | "subagentId" | "backgroundCallId"
	> & {
		origin: InputOrigin;
	},
) {
	await tx.insert(inbox).values({ ...input, wake: true });
	await tx
		.update(conversation)
		.set({ unattended: true })
		.where(eq(conversation.id, input.conversationId));
}

/** The Model and thinking level of a Conversation's latest message: an input to it without a pick of its own goes on with them. */
export async function lastModel(tx: Tx, conversationId: string) {
	const [last] = await tx
		.select({ model: message.model, thinkingLevel: message.thinkingLevel })
		.from(message)
		.where(eq(message.conversationId, conversationId))
		.orderBy(desc(message.id))
		.limit(1);
	return last as { model: string; thinkingLevel: string } | undefined;
}

/**
 * The state of the Agent a Notification arrives at, as the wake table reads it (see `notifications.ts`).
 * A Conversation waiting for its own work is idle while its Subagent's Outcome is still running; `awaitingReply` is a Question's.
 */
async function notificationTarget(
	tx: Tx,
	conversationId: string,
): Promise<NotificationTarget> {
	const conv = await tx.query.conversation.findFirst({
		columns: { status: true, awaitingReply: true },
		where: eq(conversation.id, conversationId),
	});
	if (conv?.status === "running") return "running";
	if (await waiting(tx, conversationId))
		return (await busy(tx, conversationId)) ? "waiting" : "waitingLast";
	return conv?.awaitingReply ? "awaitingReply" : "idle";
}

/** Whether a Notification of `kind` from `conversationId`'s work wakes the Agent that gets it: the wake table's row for that kind. */
export async function notificationWakes(
	tx: Tx,
	conversationId: string,
	kind: NotificationKind,
) {
	const conv = await tx.query.conversation.findFirst({
		columns: { stoppedAt: true, parentId: true, rootId: true },
		where: eq(conversation.id, conversationId),
	});
	if (conv?.stoppedAt) return false;
	if (conv?.parentId) {
		const root = await tx.query.conversation.findFirst({
			columns: { purpose: true, stoppedAt: true },
			where: eq(conversation.id, conv.rootId),
		});
		if (root?.purpose === "issue_execution" && root.stoppedAt) return false;
	}
	return wakeFor(kind, await notificationTarget(tx, conversationId));
}

/** How a Subagent's Run ended, as its runtime judged it: its Outcome, and why one that could not start or crashed failed; a stop stands whatever is reported. */
export type Ended = {
	outcome: "completed" | "partial" | "failed" | "stopped";
	failure?: string;
};

/** A Notification's trace context: a link to the Tool call that set its work going, when it was kept. */
export const linkTo = (trace: TraceCarrier | null) =>
	trace ? { link: trace } : undefined;

/** A file the `attach` Tool attached, as its result's details record it; `text` only for a small text file (see `storeAttachment`). */
type Attached = { path: string; size: number; text?: string };

/**
 * What a Subagent hands back for the parent's latest input to it, its brief or a message: the reply ending each step since that
 * made no Tool call, in order, and the files it attached since, small text ones quoted up to MAX_QUOTED_BYTES in all.
 * Nothing while that input still waits in its inbox: nothing it did answers it.
 */
async function handover(tx: Tx, conversationId: string) {
	const [unread] = await tx
		.select({ id: inbox.id })
		.from(inbox)
		.where(and(eq(inbox.conversationId, conversationId), notNotification))
		.limit(1);
	if (unread) return { replies: [], files: [] };
	const [{ latest }] = await tx
		.select({ latest: sql<number>`coalesce(max(${message.id}), 0)` })
		.from(message)
		.where(
			and(
				eq(message.conversationId, conversationId),
				sql`${message.message}->>'role' = 'user'`,
				isNull(message.subagentId),
				isNull(message.backgroundCallId),
			),
		);
	const rows = await tx
		.select({ message: message.message, text: message.text })
		.from(message)
		.where(
			and(
				eq(message.conversationId, conversationId),
				gt(message.id, latest),
				sql`((${message.message}->>'role' = 'assistant' and not ${message.message}->'content' @> '[{"type":"toolCall"}]')
					or (${message.message}->>'toolName' = 'attach' and ${message.message}->>'isError' = 'false'))`,
			),
		)
		.orderBy(asc(message.id));
	let left = MAX_QUOTED_BYTES;
	return {
		replies: rows.flatMap((r) => r.text?.trim() || []),
		files: rows.flatMap(({ message: m }) => {
			const a = (m as { details?: { attachment?: Attached } }).details
				?.attachment;
			if (!a) return [];
			const quoted = a.text !== undefined && a.size <= left;
			if (quoted) left -= a.size;
			return quoted
				? [`Attached ${a.path}:\n<file>\n${a.text}\n</file>`]
				: [`Attached ${a.path} (${a.size} bytes)`];
		}),
	};
}

/**
 * Under the parent's lock (which `tx` holds): saves how a Subagent ended, sets it idle and hands the parent a Notification of what it
 * hands back (see `handover`), after its replies why it failed.
 * A stop stands even if the Run ended otherwise meanwhile, and a stopped Subagent wakes only a parent waiting for the last of its Subagents.
 * Inputs it left unread wait for the parent to continue it. Settles each Run once: a second call (a crash report after the end) does nothing.
 * Returns the parent's id, or undefined when the Subagent is gone or already settled.
 */
async function settle(tx: Tx, conversationId: string, ended: Ended) {
	const row = await tx.query.subagent.findFirst({
		where: eq(subagent.conversationId, conversationId),
	});
	const conv = await tx.query.conversation.findFirst({
		where: eq(conversation.id, conversationId),
	});
	// idle and neither waiting for a slot nor for its own Subagents: settled already
	if (
		!row ||
		!conv ||
		(conv.status === "idle" && !["queued", "running"].includes(row.outcome))
	)
		return undefined;
	const end =
		row.outcome === "stopped"
			? { ...ended, outcome: "stopped" as const }
			: ended;
	const { replies, files } = await handover(tx, conversationId);
	const result = [
		...replies,
		...(end.failure ? [end.failure] : []),
		...files,
	].join("\n\n");
	await tx
		.update(subagent)
		.set({ outcome: end.outcome, result })
		.where(eq(subagent.conversationId, conversationId));
	await tx
		.update(conversation)
		.set({ status: "idle" })
		.where(eq(conversation.id, conversationId));
	await tx
		.update(inbox)
		.set({ wake: false })
		.where(eq(inbox.conversationId, conversationId));
	// the Notification is answered on the Model the parent last replied with
	const parentId = conv.parentId as string;
	const last = await lastModel(tx, parentId);
	const [parent] = await tx
		.select({
			workspaceId: conversation.workspaceId,
			issueId: conversation.issueId,
			agentId: conversation.agentId,
		})
		.from(conversation)
		.where(eq(conversation.id, parentId));
	const wake = await notificationWakes(
		tx,
		parentId,
		end.outcome === "stopped" ? "subagent:stopped" : "subagent:ended",
	);
	await tx.insert(inbox).values({
		conversationId: parentId,
		message: notificationMessage({
			source: "subagent",
			id: String(row.number),
			...(conv.title ? { title: conv.title } : {}),
			status: end.outcome,
			body: result,
		}),
		model: last?.model ?? "",
		thinkingLevel: last?.thinkingLevel ?? "off",
		subagentId: conversationId,
		inputSource: {
			kind: "subagent_result",
			authority: "system",
			scope: {
				workspaceId: parent?.workspaceId ?? null,
				issueId: parent?.issueId ?? null,
				conversationId: parentId,
				agentId: parent?.agentId ?? null,
			},
			subagentConversationId: conversationId,
			subagentNumber: row.number,
			toolCallId: row.toolCallId,
			outcome: end.outcome,
		},
		wake,
		trace: linkTo(row.trace),
	});
	return parentId;
}

/** A Conversation's latest reply: none before its first. */
async function lastAnswer(tx: Db | Tx, conversationId: string) {
	const [last] = await tx
		.select({ message: message.message })
		.from(message)
		.where(
			and(
				eq(message.conversationId, conversationId),
				sql`${message.message}->>'role' = 'assistant'`,
			),
		)
		.orderBy(desc(message.id))
		.limit(1);
	return last ? messageText(last.message as Message) : "";
}

/** Characters of a previous Firing's report a Firing's Agent is given; the start of a longer one is kept. */
export const MAX_PREVIOUS_REPORT = 8_000;
/** How many earlier Firings are looked through for one that reported something, past those that ended quietly. */
const PREVIOUS_FIRINGS = 5;

/**
 * What the latest of a task's Firings before `firingId` that reported anything last replied, and when it fired, so the next one
 * reports only what is new: none for its first, or when those Conversations are gone or Incognito.
 */
export async function previousReport(taskId: string, firingId: number) {
	const earlier = await db
		.select({ conversationId: conversation.id, firedAt: firing.firedAt })
		.from(firing)
		.innerJoin(conversation, eq(conversation.id, firing.conversationId))
		.where(
			and(
				eq(firing.taskId, taskId),
				lt(firing.id, firingId),
				eq(conversation.incognito, false),
			),
		)
		.orderBy(desc(firing.id))
		.limit(PREVIOUS_FIRINGS);
	for (const f of earlier) {
		const text = (await lastAnswer(db, f.conversationId)).trim();
		// shortcut: a report past MAX_PREVIOUS_REPORT loses its end; summarise it instead if reports run that long
		if (text)
			return { firedAt: f.firedAt, text: text.slice(0, MAX_PREVIOUS_REPORT) };
	}
	return undefined;
}

/**
 * Whether one of a Conversation's own Background Calls still runs, or one of its own Subagents is queued or running
 * (or waiting for its own), or stopped but its Run not yet over.
 */
export async function busy(tx: Tx, parentId: string) {
	if (await callsRunning(tx, parentId)) return true;
	const [row] = await tx
		.select({ id: subagent.conversationId })
		.from(subagent)
		.innerJoin(conversation, eq(conversation.id, subagent.conversationId))
		.where(
			and(
				subagentOf(parentId),
				or(
					inArray(subagent.outcome, ["queued", "running"]),
					eq(conversation.status, "running"),
				),
			),
		)
		.limit(1);
	return !!row;
}

/** Whether one of a Conversation's own Background Calls still runs. */
async function callsRunning(tx: Tx, conversationId: string) {
	const [call] = await tx
		.select({ id: backgroundCall.id })
		.from(backgroundCall)
		.where(
			and(
				eq(backgroundCall.conversationId, conversationId),
				eq(backgroundCall.status, "running"),
			),
		)
		.limit(1);
	return !!call;
}

/** A Subagent whose Run ended while its own Subagents or Background Calls still work: idle, but not yet ended, it holds back its Notification. */
export async function waiting(tx: Tx, conversationId: string) {
	const [row] = await tx
		.select({ outcome: subagent.outcome })
		.from(subagent)
		.innerJoin(conversation, eq(conversation.id, subagent.conversationId))
		.where(
			and(
				eq(subagent.conversationId, conversationId),
				eq(conversation.status, "idle"),
			),
		);
	return row?.outcome === "running";
}

/**
 * After a Subagent's Run ended: the parent answers its Notification, and the tree's Subagents waiting for a slot get one.
 * Again when its job then failed, as its worker may have died before this ran (serve.ts `failed`): what is running already starts nothing.
 */
export async function wakeAfter(parentId: string) {
	const rootId = await rootOf(parentId);
	if (!rootId) return;
	await saved(rootId);
	const waiting = await db
		.select({ id: subagent.conversationId })
		.from(subagent)
		.innerJoin(conversation, eq(conversation.id, subagent.conversationId))
		.where(
			and(
				eq(conversation.rootId, rootId),
				exists(
					db
						.select()
						.from(inbox)
						.where(
							and(
								eq(inbox.conversationId, subagent.conversationId),
								eq(inbox.wake, true),
							),
						),
				),
			),
		)
		.orderBy(asc(conversation.createdAt), asc(subagent.number));
	// one that cannot start is marked failed by ensureRun; the Subagent that ended stays settled either way
	for (const id of [parentId, ...waiting.map((w) => w.id)])
		await ensureRun(id).catch((error) =>
			console.error(`could not start a Run of ${id}`, error),
		);
}

/** Removes a Scheduled Task's Job Scheduler, so it fires no more; a one-time task's delayed job is dropped when it comes due. */
export const unschedule = (taskId: string) =>
	runQueue(FIRINGS_QUEUE).removeJobScheduler(taskId);

/** Failed Firings in a row that pause their Scheduled Task. */
export const MAX_FAILED_FIRINGS = 3;

/**
 * Under the task's lock, or the root's taken before it: counts one more failed Firing of the task, or clears the count,
 * auto-pausing it at MAX_FAILED_FIRINGS. True when that paused it: removing its scheduler is the caller's.
 */
export async function countFiring(tx: Tx, taskId: string, failed: boolean) {
	const [task] = await tx
		.update(scheduledTask)
		.set({
			consecutiveFailures: failed
				? sql`${scheduledTask.consecutiveFailures} + 1`
				: 0,
			state: failed
				? sql`case when ${scheduledTask.consecutiveFailures} + 1 >= ${MAX_FAILED_FIRINGS} and ${scheduledTask.state} = 'active' then 'auto_paused' else ${scheduledTask.state} end`
				: undefined,
		})
		.where(eq(scheduledTask.id, taskId))
		.returning({
			state: scheduledTask.state,
			failures: scheduledTask.consecutiveFailures,
		});
	return (
		failed &&
		task?.state === "auto_paused" &&
		task.failures === MAX_FAILED_FIRINGS
	);
}

/**
 * Under the root's lock: a Run of a Firing's Conversation ended as `outcome`, which the Firing keeps once its whole tree is done:
 * no Subagent in it still queued or working (a stopped one wakes nobody, so is done) and no Background Call still running.
 * Until then it stays running, and some later Run's end, or `ensureRun` finding nothing to run, decides; once decided, later Runs change nothing.
 * A Stop of the whole tree (`stopped`) decides at once: nothing in it goes on for the Firing.
 * Returns the task's id when it ended, and whether that failure auto-paused it.
 */
async function endFiring(
	tx: Tx,
	conversationId: string,
	outcome: Exclude<FiringOutcome, "running" | "skipped">,
	stopped = false,
) {
	const { rows: open } = stopped
		? { rows: [] }
		: await tx.execute(
				sql`select 1 from ${conversation} c where c.root_id = ${conversationId} and (
			exists (select 1 from ${subagent} s where s.conversation_id = c.id and s.outcome in ('queued', 'running'))
			or exists (select 1 from ${backgroundCall} b where b.conversation_id = c.id and b.status = 'running')
		) limit 1`,
			);
	if (open.length) return;
	const [ended] = await tx
		.update(firing)
		.set({ outcome })
		.where(
			and(
				eq(firing.conversationId, conversationId),
				eq(firing.outcome, "running"),
			),
		)
		.returning({ taskId: firing.taskId });
	if (ended)
		return {
			taskId: ended.taskId,
			paused: await countFiring(tx, ended.taskId, outcome === "failed"),
		};
}

/**
 * Under the root's lock (which `tx` holds), for an idle top-level Conversation: the last open work of its tree may have ended
 * with no Run to end its Firing (a Subagent stopped or a Background Call cancelled without waking it), so the Firing ends now
 * as the Conversation last stood: failed, a Question or completed. Undefined while its tree works, or no Firing ended.
 */
async function endIdleFiring(
	tx: Tx,
	conv: Pick<
		typeof conversation.$inferSelect,
		"id" | "status" | "awaitingReply"
	>,
) {
	const outcome =
		conv.status === "failed"
			? ("failed" as const)
			: conv.awaitingReply
				? ("question" as const)
				: ("completed" as const);
	const ended = await endFiring(tx, conv.id, outcome);
	return ended && { ...ended, outcome };
}

/** The User stopped a top-level Conversation with no Run on: its Firing, whatever its tree still has to wind down, ends partial now. */
export async function stopFiring(conversationId: string) {
	await db.transaction(async (tx) => {
		await lockRoot(tx, conversationId);
		const conv = await tx.query.conversation.findFirst({
			columns: { status: true },
			where: eq(conversation.id, conversationId),
		});
		// a Run on ends it as it stops
		if (conv && conv.status !== "running")
			await endFiring(tx, conversationId, "partial", true);
	});
}

/**
 * A Firing's Conversation whose Run could not even start: the Firing failed. Whether that auto-paused its task;
 * undefined when its Firing had ended, as a Run that could not be queued ends it (`failRun`).
 */
export async function firingFailed(conversationId: string) {
	const ended = await db.transaction(async (tx) => {
		await lockRoot(tx, conversationId);
		return endFiring(tx, conversationId, "failed");
	});
	if (ended?.paused) await unschedule(ended.taskId);
	return ended?.paused;
}

/**
 * Ends a top-level Run that did not drain to the end (stopped, failed or crashed) with `status`, under the root's lock.
 * After a stop, a wake input that arrived meanwhile, such as a User message sent right after Stop, starts the next Run;
 * after a failure the inbox waits for Retry, which delivers it, so the failure still shows.
 * A Firing's Run ends it (see `endFiring`) failed, or partial when stopped, by the User or out of time; at once when the User stopped it,
 * as its whole tree is then. True when that auto-paused its task; undefined when it ended nothing.
 * With `job`, it ends the Run only while that is still the job's (see `runOf`).
 */
export async function endRun(
	conversationId: string,
	status: "idle" | "failed",
	failure: RunFailure = "error",
	byUser = false,
	job?: string,
	unopened = false,
) {
	const ended = await db.transaction(async (tx) => {
		await lockRoot(tx, conversationId);
		const [own] = await tx
			.update(conversation)
			.set({ status, failure: status === "failed" ? failure : null })
			.where(
				and(
					eq(conversation.id, conversationId),
					job === undefined ? undefined : runOf(job, unopened),
				),
			)
			.returning({ id: conversation.id });
		if (!own) return undefined;
		return {
			paused: await endFiring(
				tx,
				conversationId,
				status === "failed" ? "failed" : "partial",
				byUser,
			),
		};
	});
	if (!ended) return undefined;
	const { paused } = ended;
	if (paused?.paused) await unschedule(paused.taskId);
	if (status === "failed" || byUser) {
		const approvals = await closeConversationApprovals(db, {
			conversationId,
			reason: status === "failed" ? "run_invalid" : "stopped",
		});
		if (approvals.length) await saved(conversationId);
	}
	await saved(conversationId);
	if (status === "idle") await ensureRun(conversationId);
	return !!paused?.paused;
}

/**
 * Ends a Subagent's Run that did not drain to the end (stopped, failed, crashed or never queued); see `settle`.
 * A failure leaves its Background Calls running: it waits for them idle, as one whose Run finished does, and settles on a later Run's end.
 * With `job`, it ends the Run only while that is still the job's (see `runOf`); `unopened`, a Run its start could not queue, only while no job opened it either, as `failUnqueued`.
 */
export async function endSubagent(
	conversationId: string,
	ended: Ended,
	job?: string,
	unopened = false,
) {
	const parentId = await db.transaction(async (tx) => {
		await lockRoot(tx, conversationId);
		if (job !== undefined) {
			const [own] = await tx
				.select({ id: conversation.id })
				.from(conversation)
				.where(and(eq(conversation.id, conversationId), runOf(job, unopened)));
			if (!own) return undefined;
		}
		if (
			ended.outcome === "failed" &&
			(await callsRunning(tx, conversationId))
		) {
			const [conv] = await tx
				.update(conversation)
				.set({ status: "idle" })
				.where(eq(conversation.id, conversationId))
				.returning({ parentId: conversation.parentId });
			return conv?.parentId ?? undefined;
		}
		return settle(tx, conversationId, ended);
	});
	if (parentId) await wakeAfter(parentId);
}

/**
 * Delivers a Conversation's inbox into `message`, in arrival order, under its root's lock; returns what it delivered.
 * With `finish`, an inbox without a wake input ends the Run instead: the Conversation goes idle and Unread, and a Subagent's settles with how it `finish`ed.
 * A `"question"` finish waits for the User: only their message goes on, and it ends awaiting their reply, its Timer cancelled.
 * A top-level Run ends completed, or `"partial"` at an Unattended Run's step cap; a Firing's Run records how (see `endFiring`).
 * A `"quiet"` finish, an Unattended Run with nothing to report, ends completed but leaves Unread as it was.
 * That is checked under the same lock a sender starts a Run under, so no input is left behind.
 * `job`, the job whose Run it is, delivers or ends only while that is still the Run going (see `claim`); undefined when it is not.
 */
/** What a Thread send stages on its inbox row: the author and mentions to write onto the message it becomes. */
type StagedAuthor = {
	actorKind: WorkspaceMemberKind;
	actorId: string;
	mentions: { actorKind: WorkspaceMemberKind; actorId: string }[];
	/** The comment the staged message replies to, written with it. */
	replyToId?: number;
};

/** The references an inbox message carries, written onto the message it becomes. */
type StagedReference = { subjectKind: "issue" | "file"; subjectId: string };

/** A staged inbox message's body without the transport metadata, and that metadata when it carries it. */
function staged(value: unknown): {
	body: unknown;
	author?: StagedAuthor;
	references?: StagedReference[];
	skillBinding?: PersonalSkillBinding;
} {
	if (typeof value !== "object" || value === null || Array.isArray(value))
		return { body: value };
	const { _threadAuthor, _references, _skillBinding, ...body } =
		value as Record<string, unknown> & {
			_threadAuthor?: StagedAuthor;
			_references?: StagedReference[];
			_skillBinding?: PersonalSkillBinding;
		};
	return {
		body,
		author: _threadAuthor,
		references: Array.isArray(_references) ? _references : undefined,
		skillBinding: _skillBinding,
	};
}

/** Where an Issue execution input is delivered: its target Conversation and the scope it belongs to. */
type InputScopeContext = {
	workspaceId: string | null;
	issueId: string | null;
	conversationId: string;
	agentId: string | null;
};

/**
 * The source and authority of one drained input, from what the sender recorded with it, or from the durable id it
 * carries (never from message text or role); an old row whose source cannot be verified is a legacy gap.
 */
async function inputSourceOf(
	tx: Tx,
	input: typeof inbox.$inferSelect,
	scope: InputScopeContext,
): Promise<InputSource> {
	if (input.inputSource) return input.inputSource;
	const origin = input.issueCommentOrigin;
	if (origin) {
		if (origin.questionId && origin.authorKind === "user")
			return {
				kind: "question_answer",
				authority: "human",
				scope,
				authorKind: "user",
				authorId: origin.authorId,
				questionId: origin.questionId,
				publicMessageId: origin.publicMessageId,
				publicReplyToId: origin.publicReplyToId,
			};
		const [handoff] = await tx
			.select({
				id: issueHandoff.id,
				submissionId: issueHandoff.submissionId,
			})
			.from(issueHandoff)
			.where(
				and(
					eq(issueHandoff.workspaceId, origin.workspaceId),
					eq(issueHandoff.issueId, origin.issueId),
					eq(issueHandoff.instructionMessageId, origin.publicMessageId),
				),
			)
			.limit(1);
		if (handoff)
			return {
				kind: "handoff",
				authority: origin.authorKind === "user" ? "human" : "agent",
				scope,
				authorKind: origin.authorKind,
				authorId: origin.authorId,
				handoffId: handoff.id,
				submissionId: handoff.submissionId,
				publicMessageId: origin.publicMessageId,
				publicReplyToId: origin.publicReplyToId,
			};
		return {
			kind: "human_comment",
			authority: "human",
			scope,
			authorKind: origin.authorKind,
			authorId: origin.authorId,
			publicMessageId: origin.publicMessageId,
			publicReplyToId: origin.publicReplyToId,
		};
	}
	if (input.agentMessageId) {
		const row = await tx.query.issueAgentMessage.findFirst({
			where: eq(issueAgentMessage.id, input.agentMessageId),
		});
		if (row)
			return {
				kind: row.kind === "ask" ? "agent_ask" : "agent_reply",
				authority: "agent",
				scope,
				agentMessageId: row.id,
				requestId: row.kind === "ask" ? row.id : (row.requestId ?? ""),
				handoffId: row.handoffId,
				senderAgentId: row.senderAgentId,
				senderConversationId: row.senderConversationId,
				recipientAgentId: row.recipientAgentId,
				recipientConversationId: row.recipientConversationId,
				publicMessageId: row.publicMessageId,
				status: row.status,
			};
		return {
			kind: "legacy",
			authority: "unknown",
			scope,
			reason: "source_row_missing",
			origin: input.origin,
			agentMessageId: input.agentMessageId,
		};
	}
	if (input.subagentId) {
		const row = await tx.query.subagent.findFirst({
			where: eq(subagent.conversationId, input.subagentId),
		});
		if (row)
			return {
				kind: "subagent_result",
				authority: "system",
				scope,
				subagentConversationId: row.conversationId,
				subagentNumber: row.number,
				toolCallId: row.toolCallId,
				outcome: row.outcome,
			};
		return {
			kind: "legacy",
			authority: "unknown",
			scope,
			reason: "source_row_missing",
			origin: input.origin,
			subagentId: input.subagentId,
		};
	}
	if (input.backgroundCallId) {
		const row = await tx.query.backgroundCall.findFirst({
			where: eq(backgroundCall.id, input.backgroundCallId),
		});
		if (row)
			return {
				kind: "background_call",
				authority: "system",
				scope,
				backgroundCallId: row.id,
				mcpServerId: row.mcpServerId,
				toolName: row.toolName,
				status: row.status,
			};
		return {
			kind: "legacy",
			authority: "unknown",
			scope,
			reason: "source_row_missing",
			origin: input.origin,
			backgroundCallId: input.backgroundCallId,
		};
	}
	if (input.origin === "timer")
		return {
			kind: "legacy",
			authority: "unknown",
			scope,
			reason: "timer_note_unrecorded",
			origin: input.origin,
		};
	return {
		kind: "legacy",
		authority: "unknown",
		scope,
		reason: "missing_source",
		origin: input.origin,
		publicMessageId: input.issueCommentOrigin?.publicMessageId ?? null,
	};
}

export async function drain(
	conversationId: string,
	finish: boolean | "question" | "partial" | "quiet" | (() => Ended) = false,
	job?: string,
) {
	let parentId: string | undefined;
	/** User messages drained for a Workspace Thread, whose mention and reply Attention is written once they commit. */
	const attention: {
		workspaceId: string;
		conversationId: string;
		messageId: number;
		author: StagedAuthor;
	}[] = [];
	const delivered = await db.transaction(async (tx) => {
		await lockRoot(tx, conversationId);
		// a start that could not queue it may have failed it since execute's check, and a stalled worker's job failed it since;
		// opened, it is this job's to end (see `failRun`)
		if (job !== undefined && !(await claim(tx, conversationId, job)))
			return undefined;
		// at the end, inputs that do not wake it wait for the next Run
		const [wake] = finish
			? await tx
					.select({ id: inbox.id })
					.from(inbox)
					.where(
						and(
							eq(inbox.conversationId, conversationId),
							eq(inbox.wake, true),
							finish === "question" ? userInput : undefined,
						),
					)
					.limit(1)
			: [true];
		const inputs = wake
			? (
					await tx
						.delete(inbox)
						.where(eq(inbox.conversationId, conversationId))
						.returning()
				).sort((a, b) => a.id - b.id)
			: [];
		const [convRow] = await tx
			.select({
				purpose: conversation.purpose,
				parentId: conversation.parentId,
				workspaceId: conversation.workspaceId,
				issueId: conversation.issueId,
				agentId: conversation.agentId,
				inputRoundId: conversation.inputRoundId,
			})
			.from(conversation)
			.where(eq(conversation.id, conversationId));
		const issueRoot =
			convRow?.purpose === "issue_execution" && convRow.parentId === null;
		const scope: InputScopeContext | undefined = issueRoot
			? {
					workspaceId: convRow.workspaceId,
					issueId: convRow.issueId,
					conversationId,
					agentId: convRow.agentId,
				}
			: undefined;
		let roundId = issueRoot ? convRow.inputRoundId : null;
		let batchId: string | null = null;
		let batchKind: "start" | "append" | null = null;
		if (issueRoot && inputs.length && scope) {
			if (!roundId) {
				roundId = randomUUID();
				await tx
					.update(conversation)
					.set({ inputRoundId: roundId })
					.where(eq(conversation.id, conversationId));
			}
			const [earlier] = await tx
				.select({ id: message.id })
				.from(message)
				.where(
					and(
						eq(message.conversationId, conversationId),
						eq(message.inputRoundId, roundId),
						isNotNull(message.inputSource),
					),
				)
				.limit(1);
			batchKind = earlier ? "append" : "start";
			batchId = randomUUID();
		}
		const sent: Message[] = [];
		if (inputs.length) {
			// only a Thread send stages an author; the conversation's Workspace then scopes its Attention
			const authored = inputs.some((i) => staged(i.message).author);
			const [thread] = authored
				? await tx
						.select({ workspaceId: conversation.workspaceId })
						.from(conversation)
						.where(eq(conversation.id, conversationId))
				: [];
			for (const input of inputs) {
				const { body, author, references, skillBinding } = staged(
					input.message,
				);
				const inputSource =
					issueRoot && scope ? await inputSourceOf(tx, input, scope) : null;
				const [row] = await tx
					.insert(message)
					.values({
						conversationId,
						message: body,
						model: input.model,
						thinkingLevel: input.thinkingLevel,
						subagentId: input.subagentId,
						backgroundCallId: input.backgroundCallId,
						origin: input.origin,
						issueCommentOrigin: input.issueCommentOrigin,
						inputSource,
						inputRoundId: inputSource ? roundId : null,
						inputBatchId: inputSource ? batchId : null,
						inputBatchKind: inputSource ? batchKind : null,
						authorKind: author?.actorKind ?? null,
						authorId: author?.actorId ?? null,
						replyToId: author?.replyToId ?? null,
						skillBinding: skillBinding ?? null,
					})
					.returning({ id: message.id });
				if (author?.mentions.length)
					await tx
						.insert(messageMention)
						.values(
							author.mentions.map((mention) => ({
								messageId: row.id,
								actorKind: mention.actorKind,
								actorId: mention.actorId,
							})),
						)
						.onConflictDoNothing();
				if (references?.length)
					await tx
						.insert(messageReference)
						.values(
							references.map((reference) => ({
								messageId: row.id,
								subjectKind: reference.subjectKind,
								subjectId: reference.subjectId,
							})),
						)
						.onConflictDoNothing();
				sent.push(body as Message);
				if (author && thread?.workspaceId && author.actorKind === "user")
					attention.push({
						workspaceId: thread.workspaceId,
						conversationId,
						messageId: row.id,
						author,
					});
			}
		} else if (typeof finish === "function") {
			// its own Subagents or Background Calls still work: it waits for them idle, freeing its slot, and ends with a summary Run once they are done;
			// a stopped one has nothing to sum up for
			const own = await tx.query.subagent.findFirst({
				columns: { outcome: true },
				where: eq(subagent.conversationId, conversationId),
			});
			if (own?.outcome !== "stopped" && (await busy(tx, conversationId))) {
				await tx
					.update(conversation)
					.set({ status: "idle" })
					.where(eq(conversation.id, conversationId));
				parentId = (
					await tx.query.conversation.findFirst({
						columns: { parentId: true },
						where: eq(conversation.id, conversationId),
					})
				)?.parentId as string;
			} else parentId = await settle(tx, conversationId, finish());
		} else if (finish) {
			// asking a Question cancels the Timer: the User's answer is what it waits for
			if (finish === "question")
				await tx.delete(timer).where(eq(timer.conversationId, conversationId));
			// it ends with its reply, which the User has yet to see, unless it had nothing to report
			await tx
				.update(conversation)
				.set({
					status: "idle",
					...(finish === "quiet" ? {} : { unread: true }),
					awaitingReply: finish === "question",
				})
				.where(eq(conversation.id, conversationId));
			// none of these is a failure, so none pauses the task
			await endFiring(
				tx,
				conversationId,
				finish === true || finish === "quiet" ? "completed" : finish,
			);
		}
		// pi UserMessages
		return sent;
	});
	for (const item of attention) {
		try {
			for (const mention of item.author.mentions)
				if (mention.actorKind === "user")
					await recordMentionAttention(
						mention.actorId,
						{
							workspaceId: item.workspaceId,
							conversationId: item.conversationId,
							messageId: item.messageId,
						},
						{ actorKind: "user", actorId: item.author.actorId },
					);
			await recordReplyAttention(
				{
					workspaceId: item.workspaceId,
					conversationId: item.conversationId,
					messageId: item.messageId,
				},
				{ actorKind: "user", actorId: item.author.actorId },
			);
		} catch {
			// Attention is a projection: a Thread that vanished meanwhile must not fail the Run
		}
	}
	if (parentId) await wakeAfter(parentId);
	return delivered;
}

/**
 * Stops a parent's Subagents (those `numbers`, else all) that are queued or running, and every Subagent under them.
 * Those without a Run end at once, one waiting for its own Subagents with what it hands back; running ones are marked stopped,
 * which their Run sees when it starts or the stop request reaches it, and keep their slot until it ends.
 * Their Notifications wake nobody, except a parent waiting for its Subagents, which sums up once the last has ended, stopped ones' Runs included.
 * `cancelCalls` then cancels each stopped one's Background Calls, so none wakes it: `cancelStoppedCalls`.
 * Returns the numbers of the parent's own it stopped.
 */
export async function stopSubagents(
	parentId: string,
	cancelCalls: (conversationId: string) => Promise<unknown>,
	numbers?: number[],
) {
	const { targets, running, stopped } = await db.transaction(async (tx) => {
		await lockRoot(tx, parentId);
		const targets = await tx
			.select({ id: subagent.conversationId, number: subagent.number })
			.from(subagent)
			.where(
				and(
					subagentOf(parentId),
					inArray(subagent.outcome, ["queued", "running"]),
					numbers && inArray(subagent.number, numbers),
				),
			);
		if (!targets.length) return { targets, running: [], stopped: [] };
		// with the subtrees below them, shallowest first, so a parent is stopped before its Subagents settle
		const { rows } = await tx.execute<{ id: string; status: string }>(
			sql`with recursive tree as (
				select id from conversation where id in ${targets.map((t) => t.id)}
				union all
				select c.id from conversation c join tree on c.parent_id = tree.id
			)
			select c.id, c.status from tree
			join conversation c on c.id = tree.id
			join subagent s on s.conversation_id = c.id
			where s.outcome in ('queued', 'running')
			order by c.depth`,
		);
		const running = rows.filter((r) => r.status === "running").map((r) => r.id);
		if (running.length)
			await tx
				.update(subagent)
				.set({ outcome: "stopped" })
				.where(inArray(subagent.conversationId, running));
		for (const r of rows)
			if (r.status !== "running")
				await settle(tx, r.id, { outcome: "stopped" });
		return { targets, running, stopped: rows.map((r) => r.id) };
	});
	if (!targets.length) return [];
	await requestStop(running);
	for (const id of stopped) await cancelCalls(id);
	await wakeAfter(parentId);
	return targets.map((t) => t.number);
}
