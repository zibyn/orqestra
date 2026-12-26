// One-time approvals for Personal MCP calls: requests bound to one exact owner, Run, Tool call, service version and
// normalized arguments, consumed once with conditional updates, never carrying credentials.
import { createHash } from "node:crypto";
import { type Db, db, type Tx } from "@orqestra/db";
import {
	type PersonalMcpApprovalStatus,
	personalMcpApproval,
} from "@orqestra/db/schema";
import { and, asc, desc, eq, inArray, lte, sql } from "drizzle-orm";
import { canonicalJson } from "./policy.ts";

/** How long a pending confirmation stays open before it closes unanswered. */
export const PERSONAL_MCP_APPROVAL_TTL_MS = 5 * 60_000;
/** How often a waiting Tool call asks the database whether the Owner decided. */
export const PERSONAL_MCP_APPROVAL_POLL_MS = 100;
/** The largest normalized arguments block the Owner can be shown in full; larger calls cannot be approved. */
export const MAX_PERSONAL_MCP_APPROVAL_ARGUMENTS_BYTES = 16_000;

export type PersonalMcpApprovalRow = typeof personalMcpApproval.$inferSelect;

/** One approval as the Owner's Conversation shows it; never a server credential or authorization header. */
export type PersonalMcpApprovalView = {
	id: string;
	status: PersonalMcpApprovalStatus;
	approvable: boolean;
	serverId: string;
	serverName: string;
	target: string;
	operation: string;
	operationTitle: string;
	arguments: Record<string, unknown>;
	expiresAt: Date;
	createdAt: Date;
	toolCallId: string;
	decidedBy: string | null;
	decidedAt: Date | null;
	closeReason: string | null;
	resultOk: boolean | null;
	resultSummary: string | null;
};

export const personalMcpApprovalView = (
	row: PersonalMcpApprovalRow,
): PersonalMcpApprovalView => ({
	id: row.id,
	status: row.status,
	approvable: row.approvable,
	serverId: row.mcpServerId,
	serverName: row.serverName,
	target: row.target,
	operation: row.operation,
	operationTitle: row.operationTitle,
	arguments: row.arguments,
	expiresAt: row.expiresAt,
	createdAt: row.createdAt,
	toolCallId: row.toolCallId,
	decidedBy: row.decidedBy,
	decidedAt: row.decidedAt,
	closeReason: row.closeReason,
	resultOk: row.resultOk,
	resultSummary: row.resultSummary,
});

export const personalMcpArgumentsDigest = (args: Record<string, unknown>) =>
	createHash("sha256").update(canonicalJson(args)).digest("hex");

/** Canonicalizes the business arguments for display and dispatch, and says whether they can be judged in full. */
export function normalizePersonalMcpApprovalArguments(value: unknown): {
	arguments: Record<string, unknown>;
	digest: string;
	approvable: boolean;
} {
	let args: Record<string, unknown>;
	let approvable = true;
	try {
		if (
			value === undefined ||
			value === null ||
			(typeof value === "object" && !Array.isArray(value))
		) {
			const canonical = canonicalJson(value ?? {});
			const parsed = JSON.parse(canonical) as unknown;
			args =
				parsed && typeof parsed === "object" && !Array.isArray(parsed)
					? (parsed as Record<string, unknown>)
					: {};
		} else {
			// Tool parameters are objects; anything else cannot be shown as a judgement of them
			args = { value };
			approvable = false;
		}
		const canonical = canonicalJson(args);
		if (
			Buffer.byteLength(canonical, "utf8") >
			MAX_PERSONAL_MCP_APPROVAL_ARGUMENTS_BYTES
		)
			approvable = false;
		return {
			arguments: args,
			digest: personalMcpArgumentsDigest(args),
			approvable,
		};
	} catch {
		return {
			arguments: {},
			digest: personalMcpArgumentsDigest({}),
			approvable: false,
		};
	}
}

/** Marks pending approvals whose expiry passed as expired; scoped to one Conversation when given. Returns how many. */
export async function expirePersonalMcpApprovals(
	from: Db | Tx = db,
	{
		now = new Date(),
		conversationId,
	}: { now?: Date; conversationId?: string } = {},
): Promise<number> {
	const rows = await from
		.update(personalMcpApproval)
		.set({ status: "expired", closeReason: "expired" })
		.where(
			and(
				eq(personalMcpApproval.status, "pending"),
				lte(personalMcpApproval.expiresAt, now),
				conversationId
					? eq(personalMcpApproval.conversationId, conversationId)
					: undefined,
			),
		)
		.returning({ id: personalMcpApproval.id });
	return rows.length;
}

export async function findPersonalMcpApproval(
	from: Db | Tx,
	where: { id: string; userId?: string; conversationId?: string },
): Promise<PersonalMcpApprovalRow | undefined> {
	const [row] = await from
		.select()
		.from(personalMcpApproval)
		.where(
			and(
				eq(personalMcpApproval.id, where.id),
				where.userId ? eq(personalMcpApproval.userId, where.userId) : undefined,
				where.conversationId
					? eq(personalMcpApproval.conversationId, where.conversationId)
					: undefined,
			),
		)
		.limit(1);
	return row;
}

/** The approvals shown in one Conversation, newest first, after closing pending ones whose expiry passed. */
export async function listPersonalMcpApprovals(
	from: Db | Tx,
	conversationId: string,
	{ limit = 50 }: { limit?: number } = {},
): Promise<PersonalMcpApprovalView[]> {
	await expirePersonalMcpApprovals(from, { conversationId });
	const rows = await from
		.select()
		.from(personalMcpApproval)
		.where(eq(personalMcpApproval.conversationId, conversationId))
		.orderBy(desc(personalMcpApproval.createdAt), desc(personalMcpApproval.id))
		.limit(limit);
	return rows.map(personalMcpApprovalView);
}

export type CreatePersonalMcpApprovalInput = {
	userId: string;
	conversationId: string;
	runId: string;
	toolCallId: string;
	mcpServerId: string;
	serverName: string;
	target: string;
	operation: string;
	operationTitle: string;
	definitionDigest: string;
	configKey: string;
	accountKey: string;
	arguments: Record<string, unknown>;
	expiresAt: Date;
};

/**
 * Creates the pending request for one Tool call, or returns the exact request already made for it. A different call
 * under the same Run and Tool call id is refused.
 */
export async function createPersonalMcpApproval(
	from: Db | Tx,
	input: CreatePersonalMcpApprovalInput,
): Promise<
	| { row: PersonalMcpApprovalRow; created: boolean }
	| { conflict: true; existing: PersonalMcpApprovalRow }
> {
	const normalized = normalizePersonalMcpApprovalArguments(input.arguments);
	const [inserted] = await from
		.insert(personalMcpApproval)
		.values({
			userId: input.userId,
			conversationId: input.conversationId,
			runId: input.runId,
			toolCallId: input.toolCallId,
			mcpServerId: input.mcpServerId,
			serverName: input.serverName,
			target: input.target,
			operation: input.operation,
			operationTitle: input.operationTitle,
			definitionDigest: input.definitionDigest,
			configKey: input.configKey,
			accountKey: input.accountKey,
			arguments: normalized.arguments,
			argumentsDigest: normalized.digest,
			approvable: normalized.approvable,
			expiresAt: input.expiresAt,
		})
		.onConflictDoNothing()
		.returning();
	if (inserted) return { row: inserted, created: true };
	const [existing] = await from
		.select()
		.from(personalMcpApproval)
		.where(
			and(
				eq(personalMcpApproval.conversationId, input.conversationId),
				eq(personalMcpApproval.runId, input.runId),
				eq(personalMcpApproval.toolCallId, input.toolCallId),
			),
		)
		.limit(1);
	if (!existing)
		throw new Error("Could not read the Personal MCP approval request");
	if (
		existing.mcpServerId === input.mcpServerId &&
		existing.operation === input.operation &&
		existing.argumentsDigest === normalized.digest
	)
		return { row: existing, created: false };
	return { conflict: true, existing };
}

/** Atomically claims a pending, approvable request for its Owner; undefined when it is no longer pending. */
export async function claimPersonalMcpApproval(
	from: Db | Tx,
	{
		id,
		userId,
		conversationId,
		decision,
		now = new Date(),
	}: {
		id: string;
		userId: string;
		conversationId: string;
		decision: "approved" | "denied";
		now?: Date;
	},
): Promise<PersonalMcpApprovalRow | undefined> {
	const [row] = await from
		.update(personalMcpApproval)
		.set({ status: decision, decidedBy: userId, decidedAt: now })
		.where(
			and(
				eq(personalMcpApproval.id, id),
				eq(personalMcpApproval.userId, userId),
				eq(personalMcpApproval.conversationId, conversationId),
				eq(personalMcpApproval.status, "pending"),
				decision === "approved"
					? eq(personalMcpApproval.approvable, true)
					: undefined,
				sql`${personalMcpApproval.expiresAt} > ${now}`,
			),
		)
		.returning();
	return row;
}

/** Claims an Owner-approved request for the Worker that will send it, exactly once. */
export async function startPersonalMcpApprovalDispatch(
	from: Db | Tx,
	id: string,
): Promise<PersonalMcpApprovalRow | undefined> {
	const [row] = await from
		.update(personalMcpApproval)
		.set({ status: "dispatching" })
		.where(
			and(
				eq(personalMcpApproval.id, id),
				eq(personalMcpApproval.status, "approved"),
			),
		)
		.returning();
	return row;
}

/** Records the known outcome of a call that was claimed for dispatch. */
export async function finishPersonalMcpApproval(
	from: Db | Tx,
	{
		id,
		status,
		resultOk = null,
		resultSummary = null,
		closeReason = null,
	}: {
		id: string;
		status: "done" | "failed" | "unknown" | "cancelled";
		resultOk?: boolean | null;
		resultSummary?: string | null;
		closeReason?: string | null;
	},
): Promise<PersonalMcpApprovalRow | undefined> {
	const [row] = await from
		.update(personalMcpApproval)
		.set({
			status,
			resultOk,
			resultSummary,
			closeReason,
		})
		.where(
			and(
				eq(personalMcpApproval.id, id),
				eq(personalMcpApproval.status, "dispatching"),
			),
		)
		.returning();
	return row;
}

/** Closes a still-open request without a decision; returns the row only when this call changed it. */
export async function closePersonalMcpApproval(
	from: Db | Tx,
	{
		id,
		reason,
		status = "cancelled",
	}: {
		id: string;
		reason: string;
		status?: "cancelled" | "expired" | "unknown";
	},
): Promise<PersonalMcpApprovalRow | undefined> {
	const open =
		status === "unknown"
			? (["dispatching"] as const)
			: (["pending", "approved"] as const);
	const [row] = await from
		.update(personalMcpApproval)
		.set({ status, closeReason: reason })
		.where(
			and(
				eq(personalMcpApproval.id, id),
				inArray(personalMcpApproval.status, [...open]),
			),
		)
		.returning();
	return row;
}

/**
 * Closes every open request of a Conversation (or one Run of it): pending and approved ones are cancelled, while one
 * already claimed for dispatch becomes result-unknown and is never sent again.
 */
export async function closeConversationApprovals(
	from: Db | Tx,
	{
		conversationId,
		runId,
		reason,
	}: { conversationId: string; runId?: string; reason: string },
): Promise<
	(PersonalMcpApprovalRow & { previousStatus?: PersonalMcpApprovalStatus })[]
> {
	const scope = and(
		eq(personalMcpApproval.conversationId, conversationId),
		runId ? eq(personalMcpApproval.runId, runId) : undefined,
	);
	const closed = await from
		.update(personalMcpApproval)
		.set({ status: "cancelled", closeReason: reason })
		.where(
			and(scope, inArray(personalMcpApproval.status, ["pending", "approved"])),
		)
		.returning();
	const unknown = await from
		.update(personalMcpApproval)
		.set({ status: "unknown", closeReason: reason })
		.where(and(scope, eq(personalMcpApproval.status, "dispatching")))
		.returning();
	return [...closed, ...unknown];
}

/** The still-open approvals of one service: pending, approved or already claimed for dispatch. */
export async function openPersonalMcpApprovalsForServer(
	from: Db | Tx,
	ownerId: string,
	serverId: string,
): Promise<PersonalMcpApprovalRow[]> {
	return from
		.select()
		.from(personalMcpApproval)
		.where(
			and(
				eq(personalMcpApproval.userId, ownerId),
				eq(personalMcpApproval.mcpServerId, serverId),
				inArray(personalMcpApproval.status, [
					"pending",
					"approved",
					"dispatching",
				]),
			),
		)
		.orderBy(asc(personalMcpApproval.createdAt));
}

/**
 * Closes open requests of one service whose snapshot no longer matches (or those `keep` does not keep), with `reason`;
 * a per-request reason can be returned by `reasonFor`.
 */
export async function closeOpenPersonalMcpApprovalsForServer(
	from: Db | Tx,
	{
		ownerId,
		serverId,
		reason: defaultReason,
		reasonFor,
		keep,
	}: {
		ownerId: string;
		serverId: string;
		reason: string;
		reasonFor?: (row: PersonalMcpApprovalRow) => string;
		keep?: (row: PersonalMcpApprovalRow) => boolean;
	},
): Promise<number> {
	const rows = await openPersonalMcpApprovalsForServer(from, ownerId, serverId);
	let closed = 0;
	for (const row of rows) {
		// a claimed dispatch's outcome is unknown once the service is gone or changed; never resend it
		if (row.status === "dispatching") {
			const updated = await closePersonalMcpApproval(from, {
				id: row.id,
				reason: reasonFor?.(row) ?? defaultReason,
				status: "unknown",
			});
			if (updated) closed++;
			continue;
		}
		if (keep?.(row)) continue;
		const updated = await closePersonalMcpApproval(from, {
			id: row.id,
			reason: reasonFor?.(row) ?? defaultReason,
		});
		if (updated) closed++;
	}
	return closed;
}
