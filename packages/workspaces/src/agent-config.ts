import { db, type Tx } from "@orqestra/db";
import {
	workspaceAgentConfig,
	workspaceEvent,
	workspaceMember,
} from "@orqestra/db/schema";
import { and, eq, sql } from "drizzle-orm";
import { requireMember, requireWriter, WorkspaceError } from "./index.ts";

/** The effective config of one Workspace Agent Member; `configured` is false while only the defaults apply. */
export type WorkspaceAgentConfig = {
	workspaceId: string;
	agentId: string;
	guidance: string;
	allowedSkillIds: string[] | null;
	configured: boolean;
	updatedByUserId: string | null;
	updatedAt: Date | null;
};

/** Refuses unless `agentId` is an Agent Member of the Workspace. */
async function requireAgentMember(workspaceId: string, agentId: string) {
	const [member] = await db
		.select({ actorId: workspaceMember.actorId })
		.from(workspaceMember)
		.where(
			and(
				eq(workspaceMember.workspaceId, workspaceId),
				eq(workspaceMember.actorKind, "agent"),
				eq(workspaceMember.actorId, agentId),
			),
		);
	if (!member)
		throw new WorkspaceError(
			"This Agent is not a Member of the Workspace",
			"agentId",
			"not_found",
		);
}

/** What an Owner or Editor may change; absent fields keep their stored or default value. */
export type UpdateWorkspaceAgentConfigInput = {
	guidance?: string;
	allowedSkillIds?: string[] | null;
};

/** Refuses Skill IDs the Agent Definition does not allow; runs inside the config write's transaction. */
export type WorkspaceAgentConfigSkillValidator = (
	tx: Tx,
	agentId: string,
	allowedSkillIds: string[],
) => Promise<void>;

const MAX_GUIDANCE = 20_000;

function validateGuidance(guidance: unknown): string {
	if (typeof guidance !== "string")
		throw new WorkspaceError(
			"The guidance must be Markdown text",
			"guidance",
			"invalid",
		);
	if (guidance.length > MAX_GUIDANCE)
		throw new WorkspaceError(
			`The guidance is at most ${MAX_GUIDANCE} characters`,
			"guidance",
			"too_long",
		);
	return guidance;
}

function validateAllowedSkillIds(raw: unknown): string[] | null {
	if (raw === null) return null;
	if (!Array.isArray(raw) || raw.some((id) => typeof id !== "string"))
		throw new WorkspaceError(
			"allowedSkillIds must be a list of Skill IDs or null",
			"allowedSkillIds",
			"invalid_skills",
		);
	return [...new Set(raw as string[])].sort();
}

const sameSkillIds = (a: string[] | null, b: string[] | null) =>
	a === b ||
	(a !== null &&
		b !== null &&
		a.length === b.length &&
		a.every((id, i) => id === b[i]));

/** The Agent Member's effective config; any User Member may read it. */
export async function getWorkspaceAgentConfig(
	userId: string,
	workspaceId: string,
	agentId: string,
): Promise<WorkspaceAgentConfig> {
	await requireMember("user", userId, workspaceId);
	await requireAgentMember(workspaceId, agentId);
	const [row] = await db
		.select()
		.from(workspaceAgentConfig)
		.where(
			and(
				eq(workspaceAgentConfig.workspaceId, workspaceId),
				eq(workspaceAgentConfig.agentId, agentId),
			),
		);
	if (row)
		return {
			workspaceId: row.workspaceId,
			agentId: row.agentId,
			guidance: row.guidance,
			allowedSkillIds: row.allowedSkillIds,
			configured: !!row.guidance || row.allowedSkillIds !== null,
			updatedByUserId: row.updatedByUserId,
			updatedAt: row.updatedAt,
		};
	return {
		workspaceId,
		agentId,
		guidance: "",
		allowedSkillIds: null,
		configured: false,
		updatedByUserId: null,
		updatedAt: null,
	};
}

/**
 * Saves an Agent Member's config for an Owner or Editor and records `agent_config_changed` Activity in the same
 * transaction; absent fields keep their stored or default value, and `allowedSkillIds: null` restores inheritance.
 * Callers that enforce the Agent Definition's Skill selection pass `validateSkills`, which runs in that transaction.
 */
export async function updateWorkspaceAgentConfig(
	userId: string,
	workspaceId: string,
	agentId: string,
	input: UpdateWorkspaceAgentConfigInput,
	validateSkills?: WorkspaceAgentConfigSkillValidator,
): Promise<WorkspaceAgentConfig> {
	await requireWriter("user", userId, workspaceId);
	await requireAgentMember(workspaceId, agentId);
	const [existing] = await db
		.select()
		.from(workspaceAgentConfig)
		.where(
			and(
				eq(workspaceAgentConfig.workspaceId, workspaceId),
				eq(workspaceAgentConfig.agentId, agentId),
			),
		);
	const previous = {
		guidance: existing?.guidance ?? "",
		allowedSkillIds: existing?.allowedSkillIds ?? null,
	};
	const guidance =
		input.guidance === undefined
			? previous.guidance
			: validateGuidance(input.guidance);
	const allowedSkillIds =
		input.allowedSkillIds === undefined
			? previous.allowedSkillIds
			: validateAllowedSkillIds(input.allowedSkillIds);
	const changed: string[] = [];
	if (guidance !== previous.guidance) changed.push("guidance");
	if (!sameSkillIds(allowedSkillIds, previous.allowedSkillIds))
		changed.push("allowedSkillIds");
	return db.transaction(async (tx) => {
		if (
			input.allowedSkillIds !== undefined &&
			allowedSkillIds !== null &&
			validateSkills
		)
			await validateSkills(tx, agentId, allowedSkillIds);
		const [saved] = await tx
			.insert(workspaceAgentConfig)
			.values({
				workspaceId,
				agentId,
				guidance,
				allowedSkillIds,
				updatedByUserId: userId,
				updatedAt: sql`clock_timestamp()`,
			})
			.onConflictDoUpdate({
				target: [
					workspaceAgentConfig.workspaceId,
					workspaceAgentConfig.agentId,
				],
				set: {
					guidance,
					allowedSkillIds,
					updatedByUserId: userId,
					updatedAt: sql`clock_timestamp()`,
				},
			})
			.returning();
		await tx.insert(workspaceEvent).values({
			workspaceId,
			actorKind: "user",
			actorId: userId,
			kind: "agent_config_changed",
			subjectKind: "member",
			subjectId: agentId,
			payload: { agentId, changed },
			createdAt: sql`clock_timestamp()`,
		});
		return {
			workspaceId: saved.workspaceId,
			agentId: saved.agentId,
			guidance: saved.guidance,
			allowedSkillIds: saved.allowedSkillIds,
			configured: !!saved.guidance || saved.allowedSkillIds !== null,
			updatedByUserId: saved.updatedByUserId,
			updatedAt: saved.updatedAt,
		};
	});
}
