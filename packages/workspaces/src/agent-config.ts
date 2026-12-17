import { db } from "@orqestra/db";
import {
	agent,
	type WorkspaceAgentRunMode,
	workspaceAgentConfig,
	workspaceEvent,
	workspaceMember,
} from "@orqestra/db/schema";
import { and, eq, sql } from "drizzle-orm";
import { requireMember, requireWriter, WorkspaceError } from "./index.ts";

export type { WorkspaceAgentRunMode } from "@orqestra/db/schema";

/** The effective config of one Workspace Agent Member; `configured` is false while only the defaults apply. */
export type WorkspaceAgentConfig = {
	workspaceId: string;
	agentId: string;
	guidance: string;
	runMode: WorkspaceAgentRunMode;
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
	runMode?: WorkspaceAgentRunMode;
	allowedSkillIds?: string[] | null;
};

const RUN_MODES = new Set<WorkspaceAgentRunMode>([
	"plan_first",
	"ask_sensitive",
	"auto_until_review",
]);
const MAX_GUIDANCE = 20_000;

/** The Skills the Agent Definition currently allows, as stored; none when the Definition is gone. */
async function definitionSkills(agentId: string): Promise<string[]> {
	const [row] = await db
		.select({ definition: agent.definition })
		.from(agent)
		.where(eq(agent.id, agentId));
	const skills = (row?.definition as { skills?: unknown } | undefined)?.skills;
	return Array.isArray(skills)
		? skills.filter((name): name is string => typeof name === "string")
		: [];
}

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

function validateRunMode(runMode: unknown): WorkspaceAgentRunMode {
	if (
		typeof runMode !== "string" ||
		!RUN_MODES.has(runMode as WorkspaceAgentRunMode)
	)
		throw new WorkspaceError(
			"The runMode must be plan_first, ask_sensitive or auto_until_review",
			"runMode",
			"invalid_run_mode",
		);
	return runMode as WorkspaceAgentRunMode;
}

function validateAllowedSkillIds(
	raw: unknown,
	allowedByDefinition: string[],
): string[] | null {
	if (raw === null) return null;
	if (!Array.isArray(raw) || raw.some((name) => typeof name !== "string"))
		throw new WorkspaceError(
			"allowedSkillIds must be a list of Skill names or null",
			"allowedSkillIds",
			"invalid_skills",
		);
	const allowed = new Set(allowedByDefinition);
	for (const name of raw as string[])
		if (!allowed.has(name))
			throw new WorkspaceError(
				`Skill "${name}" is not allowed by this Agent's Definition`,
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
		a.every((name, i) => name === b[i]));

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
			runMode: row.runMode,
			allowedSkillIds: row.allowedSkillIds,
			configured: true,
			updatedByUserId: row.updatedByUserId,
			updatedAt: row.updatedAt,
		};
	return {
		workspaceId,
		agentId,
		guidance: "",
		runMode: "ask_sensitive",
		allowedSkillIds: null,
		configured: false,
		updatedByUserId: null,
		updatedAt: null,
	};
}

/**
 * Saves an Agent Member's config for an Owner or Editor and records `agent_config_changed` Activity in the same
 * transaction; absent fields keep their stored or default value, and `allowedSkillIds: null` restores inheritance.
 */
export async function updateWorkspaceAgentConfig(
	userId: string,
	workspaceId: string,
	agentId: string,
	input: UpdateWorkspaceAgentConfigInput,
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
		runMode: existing?.runMode ?? ("ask_sensitive" as const),
		allowedSkillIds: existing?.allowedSkillIds ?? null,
	};
	const guidance =
		input.guidance === undefined
			? previous.guidance
			: validateGuidance(input.guidance);
	const runMode =
		input.runMode === undefined
			? previous.runMode
			: validateRunMode(input.runMode);
	const allowedSkillIds =
		input.allowedSkillIds === undefined
			? previous.allowedSkillIds
			: validateAllowedSkillIds(
					input.allowedSkillIds,
					await definitionSkills(agentId),
				);
	const changed: string[] = [];
	if (guidance !== previous.guidance) changed.push("guidance");
	if (runMode !== previous.runMode) changed.push("runMode");
	if (!sameSkillIds(allowedSkillIds, previous.allowedSkillIds))
		changed.push("allowedSkillIds");
	return db.transaction(async (tx) => {
		const [saved] = await tx
			.insert(workspaceAgentConfig)
			.values({
				workspaceId,
				agentId,
				guidance,
				runMode,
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
					runMode,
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
			runMode: saved.runMode,
			allowedSkillIds: saved.allowedSkillIds,
			configured: true,
			updatedByUserId: saved.updatedByUserId,
			updatedAt: saved.updatedAt,
		};
	});
}
