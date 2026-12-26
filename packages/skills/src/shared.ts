// No Node imports: browser code can use this module (as @orqestra/skills/shared)
import { z } from "zod";

/** A platform Skill's stable ID, independent of its name. */
export const skillId = z.uuid();
export type SkillId = z.infer<typeof skillId>;

/** A personal Skill's invocation preference: automatic on-demand loading, or manual only. */
export const skillInvocation = z.enum(["automatic", "manual"]);
export type SkillInvocation = z.infer<typeof skillInvocation>;

/**
 * A Skill's effective invocation: the current version's disable-model-invocation declaration forces manual, and the
 * owner's preference may choose manual; either one is stricter without granting automatic invocation.
 */
export function skillInvocationState(
	preference: SkillInvocation | undefined,
	disableModelInvocation: boolean,
): {
	invocation: SkillInvocation;
	reason: "disable_model_invocation" | "manual_preference" | null;
} {
	if (disableModelInvocation)
		return { invocation: "manual", reason: "disable_model_invocation" };
	if (preference === "manual")
		return { invocation: "manual", reason: "manual_preference" };
	return { invocation: "automatic", reason: null };
}

/** A Skill selection: every platform Skill now and added later, or only those stable IDs. */
export const skillSelection = z.union([z.literal("all"), z.array(skillId)]);
export type SkillSelection = z.infer<typeof skillSelection>;

/** The largest Skill zip an Admin can upload: 10 MB of files unzipped, stored as they are, plus room for the zip's headers. */
export const SKILL_ZIP_MAX_BYTES = 12 * 1024 * 1024;

/** Why a Skill save was refused, as a code the console translates. */
export type SkillError =
	| {
			code:
				| "not_found"
				| "skill_zip_invalid"
				| "skill_md_missing"
				| "skill_frontmatter_invalid"
				| "skill_name_invalid"
				| "skill_description_invalid"
				| "skill_too_large"
				| "skill_too_many_files"
				| "skill_exists";
	  }
	| {
			code:
				| "skill_path_unsafe"
				| "skill_symlink"
				| "skill_path_duplicate"
				| "skill_md_nested"
				| "skill_file_binary";
			path: string;
	  }
	| { code: "skill_name_mismatch"; name: string; folder: string };

/** Field errors by name (`file`, `name`, `description`); empty when it was saved. */
export type SkillErrors = Record<string, SkillError>;

/** One of a Skill version's files, its path relative to the Skill's folder (`SKILL.md`, `scripts/…`). */
export type SkillFile = { path: string; content: Uint8Array };

/** Where a Sandbox holds its Skills, one folder each. */
export const SKILLS_DIR = "/workspace/.skills";

/** What a User's message that invokes a Skill becomes: its instructions, then what the User wrote, as pi expands `/skill:name args`. */
export function skillBlock(
	name: string,
	body: string,
	args: string,
	options?: { id: string; source: "personal" },
) {
	const block = options
		? `<skill id="${options.id}" name="${name}" source="${options.source}">\nReferences are inside this personal Skill's package: read them with load_skill using this Skill's id and a package-relative path.\n\n${body}\n</skill>`
		: `<skill name="${name}" location="${SKILLS_DIR}/${name}/SKILL.md">\nReferences are relative to ${SKILLS_DIR}/${name}.\n\n${body}\n</skill>`;
	return args ? `${block}\n\n${args}` : block;
}

/** The Skill a User's text invokes as `/skill:name args`, and the args; undefined when it invokes none. */
export function invokedSkill(text: string) {
	const match = text.match(/^\/skill:(\S+)\s*([\s\S]*)$/);
	return match ? { name: match[1], args: match[2].trim() } : undefined;
}

/** The Skill a User's message invoked and what they wrote with it; undefined when it invokes none. */
export function parseSkillBlock(text: string) {
	const match = text.match(
		/^<skill\s+([^>]+)>\n[\s\S]*?\n<\/skill>(?:\n\n([\s\S]+))?$/,
	);
	const name = match && /\bname="([^"]+)"/.exec(match[1])?.[1];
	return match && name ? { name, text: match[2]?.trim() ?? "" } : undefined;
}
