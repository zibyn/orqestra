import { db } from "@orqestra/db";
import {
	agent,
	type ProjectAgentRunMode,
	projectAgentConfig,
	projectEvent,
	projectMember,
} from "@orqestra/db/schema";
import { and, eq, sql } from "drizzle-orm";
import { ProjectError, requireMember, requireWriter } from "./index.ts";

export type { ProjectAgentRunMode } from "@orqestra/db/schema";

/** The effective config of one Project Agent Member; `configured` is false while only the defaults apply. */
export type ProjectAgentConfig = {
	projectId: string;
	agentId: string;
	guidance: string;
	runMode: ProjectAgentRunMode;
	allowedSkillIds: string[] | null;
	configured: boolean;
	updatedByUserId: string | null;
	updatedAt: Date | null;
};

/** Refuses unless `agentId` is an Agent Member of the Project. */
async function requireAgentMember(projectId: string, agentId: string) {
	const [member] = await db
		.select({ actorId: projectMember.actorId })
		.from(projectMember)
		.where(
			and(
				eq(projectMember.projectId, projectId),
				eq(projectMember.actorKind, "agent"),
				eq(projectMember.actorId, agentId),
			),
		);
	if (!member)
		throw new ProjectError(
			"This Agent is not a Member of the Project",
			"agentId",
			"not_found",
		);
}

/** What an Owner or Editor may change; absent fields keep their stored or default value. */
export type UpdateProjectAgentConfigInput = {
	guidance?: string;
	runMode?: ProjectAgentRunMode;
	allowedSkillIds?: string[] | null;
};

const RUN_MODES = new Set<ProjectAgentRunMode>([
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
		throw new ProjectError(
			"The guidance must be Markdown text",
			"guidance",
			"invalid",
		);
	if (guidance.length > MAX_GUIDANCE)
		throw new ProjectError(
			`The guidance is at most ${MAX_GUIDANCE} characters`,
			"guidance",
			"too_long",
		);
	return guidance;
}

function validateRunMode(runMode: unknown): ProjectAgentRunMode {
	if (
		typeof runMode !== "string" ||
		!RUN_MODES.has(runMode as ProjectAgentRunMode)
	)
		throw new ProjectError(
			"The runMode must be plan_first, ask_sensitive or auto_until_review",
			"runMode",
			"invalid_run_mode",
		);
	return runMode as ProjectAgentRunMode;
}

function validateAllowedSkillIds(
	raw: unknown,
	allowedByDefinition: string[],
): string[] | null {
	if (raw === null) return null;
	if (!Array.isArray(raw) || raw.some((name) => typeof name !== "string"))
		throw new ProjectError(
			"allowedSkillIds must be a list of Skill names or null",
			"allowedSkillIds",
			"invalid_skills",
		);
	const allowed = new Set(allowedByDefinition);
	for (const name of raw as string[])
		if (!allowed.has(name))
			throw new ProjectError(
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
export async function getProjectAgentConfig(
	userId: string,
	projectId: string,
	agentId: string,
): Promise<ProjectAgentConfig> {
	await requireMember("user", userId, projectId);
	await requireAgentMember(projectId, agentId);
	const [row] = await db
		.select()
		.from(projectAgentConfig)
		.where(
			and(
				eq(projectAgentConfig.projectId, projectId),
				eq(projectAgentConfig.agentId, agentId),
			),
		);
	if (row)
		return {
			projectId: row.projectId,
			agentId: row.agentId,
			guidance: row.guidance,
			runMode: row.runMode,
			allowedSkillIds: row.allowedSkillIds,
			configured: true,
			updatedByUserId: row.updatedByUserId,
			updatedAt: row.updatedAt,
		};
	return {
		projectId,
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
export async function updateProjectAgentConfig(
	userId: string,
	projectId: string,
	agentId: string,
	input: UpdateProjectAgentConfigInput,
): Promise<ProjectAgentConfig> {
	await requireWriter("user", userId, projectId);
	await requireAgentMember(projectId, agentId);
	const [existing] = await db
		.select()
		.from(projectAgentConfig)
		.where(
			and(
				eq(projectAgentConfig.projectId, projectId),
				eq(projectAgentConfig.agentId, agentId),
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
			.insert(projectAgentConfig)
			.values({
				projectId,
				agentId,
				guidance,
				runMode,
				allowedSkillIds,
				updatedByUserId: userId,
				updatedAt: sql`clock_timestamp()`,
			})
			.onConflictDoUpdate({
				target: [projectAgentConfig.projectId, projectAgentConfig.agentId],
				set: {
					guidance,
					runMode,
					allowedSkillIds,
					updatedByUserId: userId,
					updatedAt: sql`clock_timestamp()`,
				},
			})
			.returning();
		await tx.insert(projectEvent).values({
			projectId,
			actorKind: "user",
			actorId: userId,
			kind: "agent_config_changed",
			subjectKind: "member",
			subjectId: agentId,
			payload: { agentId, changed },
			createdAt: sql`clock_timestamp()`,
		});
		return {
			projectId: saved.projectId,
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
