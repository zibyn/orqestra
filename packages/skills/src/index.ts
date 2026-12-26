import { createHash, randomUUID } from "node:crypto";
import { stripFrontmatter } from "@earendil-works/pi-coding-agent";
import type { Db, Tx } from "@orqestra/db";
import { live } from "@orqestra/db/live";
import { skill, skillFile, skillVersion } from "@orqestra/db/schema";
import type { ObjectStore } from "@orqestra/db/store";
import { and, desc, eq, isNotNull, isNull, like, max, sql } from "drizzle-orm";
import { z } from "zod";
import {
	type SkillErrors,
	type SkillFile,
	type SkillInvocation,
	skillInvocation,
	skillInvocationState,
} from "./shared.ts";
import {
	checkSkill,
	parseSkillZip,
	type SkillFiles,
	skillName,
} from "./zip.ts";

/** NOTIFY channel, no payload: a Skill changed, reload them (web -> web and worker). */
const SKILLS_CHANNEL = "skills_changed";

/** A Skill Runs can use; read its files with `skillFiles(db, store, id, versionId, path)`. */
export interface SkillInfo {
	/** The Skill's stable ID; its name may later belong to another Skill. */
	id: string;
	/** The current version when the Skills were loaded. */
	versionId: number;
	description: string;
	disableModelInvocation: boolean;
}

/** A SKILL.md's instructions, without its frontmatter. */
export const skillInstructions = (skillMd: string) =>
	stripFrontmatter(skillMd).trim();

export const skillEnabledInput = z.object({
	name: z.string(),
	enabled: z.boolean(),
});
export const skillInvocationInput = z.object({
	name: z.string(),
	invocation: skillInvocation,
});
export const skillScriptsInput = z.object({
	name: z.string(),
	scripts: z.boolean(),
});
export const skillCurrentInput = z.object({
	name: z.string(),
	versionId: z.number().int(),
});
export const skillCreateInput = z.object({
	name: z.string(),
	description: z.string(),
});
export const skillEditInput = z.object({
	name: z.string(),
	base: z.number().int(),
	// without `text`: kept as it is in version `base`
	files: z.array(z.object({ path: z.string(), text: z.string().optional() })),
});
/** A Skill or version gone since the console loaded it; `field` is the input naming it. */
export class SkillNotFound extends Error {
	constructor(readonly field: "name" | "versionId" | "base") {
		super(field === "name" ? "Skill not found" : "Skill version not found");
	}
}

// A Skill's files are objects named by their bytes under its prefix: its versions share those they have in common,
// and deleting the Skill deletes them all. A Skill from before stable IDs keeps its name prefix; a new one has a prefix
// no frontmatter name can take (`_` is not allowed in a name), so a later Skill with the same name cannot reach it.
type StoredSkill = {
	id: string;
	name: string;
	objectPrefix: string | null;
};
const legacyPrefix = (name: string) => `skills/${name}/`;
const newPrefix = (id: string) => `skills/_${id}/`;
const skillPrefix = (target: Pick<StoredSkill, "name" | "objectPrefix">) =>
	target.objectPrefix ?? legacyPrefix(target.name);
const objectKey = (prefix: string, sha256: string) => `${prefix}${sha256}`;
const hash = (content: Uint8Array) =>
	createHash("sha256").update(content).digest("hex");

/**
 * Locks the Skill's ID until the transaction ends, so its writers put and delete its objects one at a time; a deleted
 * Skill's name belongs to a new ID, so recreating it never waits for or shares the old Skill's cleanup.
 */
const lockSkill = (tx: Tx, id: string) =>
	tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`skill-id:${id}`}))`);

/** How long a Skill's puts, or the deletion of its objects, may hold its lock and a database connection. */
const STORAGE_TIMEOUT_MS = 60_000;

/**
 * Puts the files the Skill's objects lack, with the Skill locked; one a file of the Skill already names is stored. A put
 * that fails deletes nothing: the next save may put the same file once the lock is gone, before a late delete lands.
 */
async function putFiles(
	tx: Tx,
	store: ObjectStore,
	target: StoredSkill,
	files: { sha256: string; content: Uint8Array }[],
) {
	const stored = await tx
		.selectDistinct({ sha256: skillFile.sha256 })
		.from(skillFile)
		.innerJoin(skillVersion, eq(skillFile.versionId, skillVersion.id))
		.where(
			and(eq(skillVersion.skillId, target.id), isNotNull(skillFile.sha256)),
		);
	const known = new Set(stored.map((f) => f.sha256));
	const missing = new Map(
		files.filter((f) => !known.has(f.sha256)).map((f) => [f.sha256, f]),
	);
	const prefix = skillPrefix(target);
	const signal = AbortSignal.timeout(STORAGE_TIMEOUT_MS);
	const settled = await Promise.allSettled(
		[...missing.values()].map((f) =>
			store.put(
				objectKey(prefix, f.sha256),
				new Response(f.content as Uint8Array<ArrayBuffer>)
					.body as ReadableStream<Uint8Array>,
				{ signal, keepOnFailure: true },
			),
		),
	);
	const failed = settled.flatMap((r) =>
		r.status === "rejected" ? [r.reason] : [],
	);
	if (!failed.length) return;
	// what storage answered, not the timeout every put still waiting shares
	const error = failed.find((e) => e !== signal.reason) ?? failed[0];
	for (const other of failed)
		if (other !== error)
			console.error(
				`Skill ${target.name}'s save also failed to store a file`,
				other,
			);
	throw error;
}

/**
 * A version's files, paths relative to the Skill's folder, or only the one at `path`; by the Skill's stable ID and
 * version for new callers, or by `versionId` alone for callers of the old contract. A version of another Skill is
 * never read under the wrong ID.
 */
export function skillFiles(
	db: Db,
	store: ObjectStore,
	skillId: string,
	versionId: number,
	path?: string,
): Promise<SkillFile[]>;
export function skillFiles(
	db: Db,
	store: ObjectStore,
	versionId: number,
	path?: string,
): Promise<SkillFile[]>;
export async function skillFiles(
	db: Db,
	store: ObjectStore,
	skillOrVersion: string | number,
	versionOrPath?: number | string,
	maybePath?: string,
): Promise<SkillFile[]> {
	const skillId =
		typeof skillOrVersion === "string" ? skillOrVersion : undefined;
	const versionId =
		typeof skillOrVersion === "number"
			? skillOrVersion
			: (versionOrPath as number);
	const path =
		typeof skillOrVersion === "number"
			? (versionOrPath as string | undefined)
			: maybePath;
	const rows = await db
		.select({
			path: skillFile.path,
			sha256: skillFile.sha256,
			// only a file not moved yet, as one an api of the release before saves while this one starts
			content:
				sql<Uint8Array | null>`case when ${skillFile.sha256} is null then ${skillFile.content} end`.mapWith(
					skillFile.content,
				),
			name: skill.name,
			objectPrefix: skill.objectPrefix,
		})
		.from(skillFile)
		.innerJoin(skillVersion, eq(skillFile.versionId, skillVersion.id))
		.innerJoin(skill, eq(skillVersion.skillId, skill.id))
		.where(
			and(
				eq(skillFile.versionId, versionId),
				skillId === undefined ? undefined : eq(skillVersion.skillId, skillId),
				path === undefined ? undefined : eq(skillFile.path, path),
			),
		)
		.orderBy(skillFile.path);
	if (skillId !== undefined && !rows.length) {
		const [other] = await db
			.select({ skillId: skillVersion.skillId })
			.from(skillVersion)
			.where(eq(skillVersion.id, versionId));
		if (other && other.skillId !== skillId)
			throw new Error(
				`Skill version ${versionId} does not belong to Skill ${skillId}`,
			);
	}
	return Promise.all(
		rows.map(async ({ path, sha256, content, name, objectPrefix }) => {
			if (content) return { path, content };
			// none only when the Skill was deleted since its files were listed
			const object =
				sha256 &&
				(await store.get(
					objectKey(skillPrefix({ name, objectPrefix }), sha256),
				));
			if (!object)
				throw new Error(`Skill file ${name}/${path} is not in object storage`);
			return {
				path,
				content: new Uint8Array(await new Response(object.body).arrayBuffer()),
			};
		}),
	);
}

/**
 * Moves the content of the files kept in Postgres into object storage, a version at a time, recording each one's
 * sha256 and size. The api and worker run it on starting: run again, after an interruption or by both at once, it moves
 * only what is left. Resolves to how many files it moved.
 */
export async function backfillSkillFiles(db: Db, store: ObjectStore) {
	let moved = 0;
	for (;;) {
		const [next] = await db
			.select({
				versionId: skillFile.versionId,
				skillId: skillVersion.skillId,
			})
			.from(skillFile)
			.innerJoin(skillVersion, eq(skillFile.versionId, skillVersion.id))
			.where(isNull(skillFile.sha256))
			.orderBy(skillFile.versionId)
			.limit(1);
		if (!next) return moved;
		moved += await db.transaction(async (tx) => {
			await lockSkill(tx, next.skillId);
			// read under the lock: another process may have moved them meanwhile, or deleted the Skill
			const [target] = await tx
				.select({
					id: skill.id,
					name: skill.name,
					objectPrefix: skill.objectPrefix,
				})
				.from(skill)
				.where(eq(skill.id, next.skillId));
			if (!target) return 0;
			const left = await tx
				.select({ path: skillFile.path, content: skillFile.content })
				.from(skillFile)
				.where(
					and(
						eq(skillFile.versionId, next.versionId),
						isNull(skillFile.sha256),
					),
				);
			const files = left.map(({ path, content }) => {
				if (!content) throw new Error(`Skill file ${path} has no content`);
				return { path, content, sha256: hash(content) };
			});
			await putFiles(tx, store, target, files);
			for (const f of files)
				await tx
					.update(skillFile)
					.set({ sha256: f.sha256, size: f.content.length })
					.where(
						and(
							eq(skillFile.versionId, next.versionId),
							eq(skillFile.path, f.path),
						),
					);
			return files.length;
		});
	}
}

/** Enabled Skills with their current version, by name; the others are unavailable. */
async function loadSkills(db: Db) {
	const rows = await db
		.select({
			id: skill.id,
			name: skill.name,
			enabled: skill.enabled,
			versionId: skillVersion.id,
			description: skillVersion.description,
			disableModelInvocation: skillVersion.disableModelInvocation,
		})
		.from(skill)
		.innerJoin(
			skillVersion,
			and(
				eq(skill.currentVersionId, skillVersion.id),
				eq(skillVersion.skillId, skill.id),
			),
		)
		.where(isNull(skill.ownerId))
		.orderBy(skill.name);
	const skills: Record<string, SkillInfo> = {};
	for (const { name, enabled, ...info } of rows)
		if (enabled) skills[name] = info;
	return skills;
}

/** Adds the Skill as its new current version, adding the Skill itself when it is new; one that exists needs `replace`. */
async function addVersion(
	tx: Tx,
	store: ObjectStore,
	{ name, description, disableModelInvocation, files }: SkillFiles,
	replace: boolean,
	ownerId: string | null = null,
): Promise<SkillErrors> {
	const owned = () =>
		ownerId === null ? isNull(skill.ownerId) : eq(skill.ownerId, ownerId);
	let target: StoredSkill | undefined;
	for (;;) {
		const [existing] = await tx
			.select({
				id: skill.id,
				name: skill.name,
				objectPrefix: skill.objectPrefix,
			})
			.from(skill)
			.where(and(eq(skill.name, name), owned()));
		if (existing) {
			if (!replace) return { name: { code: "skill_exists" } };
			// two saves cannot take the same number, nor write the Skill's objects at once
			await lockSkill(tx, existing.id);
			const [locked] = await tx
				.select({
					id: skill.id,
					name: skill.name,
					objectPrefix: skill.objectPrefix,
				})
				.from(skill)
				.where(eq(skill.id, existing.id));
			// deleted before its lock was taken: the save starts a new Skill with its own ID
			if (!locked) continue;
			target = locked;
			break;
		}
		const id = randomUUID();
		const [inserted] = await tx
			.insert(skill)
			.values({ id, name, ownerId, objectPrefix: newPrefix(id) })
			.onConflictDoNothing()
			.returning({
				id: skill.id,
				name: skill.name,
				objectPrefix: skill.objectPrefix,
			});
		if (inserted) {
			await lockSkill(tx, inserted.id);
			target = inserted;
			break;
		}
	}
	const hashed = files.map((f) => ({ ...f, sha256: hash(f.content) }));
	// before the version is committed, so no version names a file not yet stored
	await putFiles(tx, store, target, hashed);
	const [{ last }] = await tx
		.select({ last: max(skillVersion.number) })
		.from(skillVersion)
		.where(eq(skillVersion.skillId, target.id));
	const [version] = await tx
		.insert(skillVersion)
		.values({
			skillId: target.id,
			number: (last ?? 0) + 1,
			description,
			disableModelInvocation,
		})
		.returning({ id: skillVersion.id });
	await tx.insert(skillFile).values(
		hashed.map((f) => ({
			versionId: version.id,
			path: f.path,
			sha256: f.sha256,
			size: f.content.length,
		})),
	);
	await tx
		.update(skill)
		.set({ currentVersionId: version.id })
		.where(eq(skill.id, target.id));
	return {};
}

function asText(content: Uint8Array) {
	try {
		const text = new TextDecoder("utf-8", { fatal: true }).decode(content);
		return text.includes("\0") ? undefined : text;
	} catch {
		return undefined;
	}
}

/** A version's files only when the version belongs to a Skill of `ownerId` (platform when null). */
async function ownedVersionFiles(
	db: Db,
	store: ObjectStore,
	versionId: number,
	ownerId: string | null,
): Promise<SkillFile[]> {
	const [row] = await db
		.select({ id: skillVersion.id })
		.from(skillVersion)
		.innerJoin(skill, eq(skillVersion.skillId, skill.id))
		.where(
			and(
				eq(skillVersion.id, versionId),
				ownerId === null ? isNull(skill.ownerId) : eq(skill.ownerId, ownerId),
			),
		);
	if (!row) throw new SkillNotFound("versionId");
	return skillFiles(db, store, versionId);
}

/**
 * The Skills: `current()` for Runs, and what Admins edit in /console. Loaded on the first `current()`;
 * every write reloads it here and in every other process once committed. Callers check that the User is an Admin.
 */
export function createSkills(db: Db, store: ObjectStore) {
	const skills = live(db, {
		channel: SKILLS_CHANNEL,
		load: () => loadSkills(db),
	});
	const { write } = skills;
	return {
		...skills,

		/** Every Skill of the owner (platform when omitted) with its versions, newest first; `description` is the current version's. */
		async list(ownerId?: string) {
			const scope = ownerId ?? null;
			const owned =
				scope === null ? isNull(skill.ownerId) : eq(skill.ownerId, scope);
			const [skills, versions, scripted] = await Promise.all([
				db.select().from(skill).where(owned).orderBy(skill.name),
				db
					.select({
						id: skillVersion.id,
						skillId: skillVersion.skillId,
						number: skillVersion.number,
						description: skillVersion.description,
						disableModelInvocation: skillVersion.disableModelInvocation,
						createdAt: skillVersion.createdAt,
					})
					.from(skillVersion)
					.innerJoin(skill, eq(skillVersion.skillId, skill.id))
					.where(owned)
					.orderBy(desc(skillVersion.number)),
				db
					.selectDistinct({ versionId: skillFile.versionId })
					.from(skillFile)
					.innerJoin(skillVersion, eq(skillFile.versionId, skillVersion.id))
					.innerJoin(skill, eq(skillVersion.skillId, skill.id))
					.where(and(owned, like(skillFile.path, "scripts/%"))),
			]);
			const scriptedVersions = new Set(scripted.map((r) => r.versionId));
			return skills.map((s) => {
				const own = versions.filter((v) => v.skillId === s.id);
				const current = own.find((v) => v.id === s.currentVersionId);
				const state = skillInvocationState(
					s.invocation,
					current?.disableModelInvocation ?? false,
				);
				return {
					id: s.id,
					name: s.name,
					enabled: s.enabled,
					scriptsEnabled: s.scriptsEnabled,
					currentVersionId: s.currentVersionId,
					description: current?.description ?? "",
					invocationPreference: s.invocation,
					invocation: state.invocation,
					invocationLocked: current?.disableModelInvocation ?? false,
					invocationReason: state.reason,
					versions: own.map(({ skillId: _, ...v }) => ({
						...v,
						hasScripts: scriptedVersions.has(v.id),
					})),
				};
			});
		},

		/** Adds the zip as a new current version; one whose name exists for the owner needs `replace`. `name` is set once the zip is valid. */
		async upload(
			zip: Uint8Array,
			replace: boolean,
			ownerId?: string,
		): Promise<{ errors: SkillErrors; name?: string }> {
			const parsed = parseSkillZip(zip);
			if ("error" in parsed) return { errors: { file: parsed.error } };
			const { name } = parsed.skill;
			const errors = await write((tx) =>
				addVersion(tx, store, parsed.skill, replace, ownerId ?? null),
			);
			return { errors, name };
		},

		/** A new Skill written in the console: its first version is a SKILL.md with only the frontmatter. */
		async create(
			name: string,
			description: string,
			ownerId?: string,
		): Promise<{ errors: SkillErrors }> {
			// checked before it goes into the YAML, where a line break could add keys
			if (!skillName.test(name))
				return { errors: { name: { code: "skill_name_invalid" } } };
			// a JSON string is a YAML double-quoted scalar
			const md = `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\n---\n\n`;
			const checked = checkSkill(
				[{ path: "SKILL.md", content: new TextEncoder().encode(md) }],
				name,
			);
			if ("error" in checked)
				return {
					errors: {
						[checked.error.code === "skill_description_invalid"
							? "description"
							: "name"]: checked.error,
					},
				};
			return {
				errors: await write((tx) =>
					addVersion(tx, store, checked.skill, false, ownerId ?? null),
				),
			};
		},

		/** A version's files for the editor: `text` only for those that are UTF-8 text, the rest can only be kept or dropped. */
		files: async (versionId: number, ownerId?: string) =>
			(await ownedVersionFiles(db, store, versionId, ownerId ?? null)).map(
				({ path, content }) => {
					const text = asText(content);
					return {
						path,
						size: content.length,
						...(text !== undefined && { text }),
					};
				},
			),

		/** Saves the Skill's files as a new current version: those with `text` as written, those without kept as they are in version `base`. */
		async edit(
			name: string,
			base: number,
			files: { path: string; text?: string }[],
			ownerId?: string,
		): Promise<{ errors: SkillErrors }> {
			const scope = ownerId ?? null;
			const [target] = await db
				.select({ id: skill.id })
				.from(skill)
				.where(
					and(
						eq(skill.name, name),
						scope === null ? isNull(skill.ownerId) : eq(skill.ownerId, scope),
					),
				);
			const [version] = target
				? await db
						.select({ id: skillVersion.id })
						.from(skillVersion)
						.where(
							and(
								eq(skillVersion.id, base),
								eq(skillVersion.skillId, target.id),
							),
						)
				: [];
			if (!target || !version) throw new SkillNotFound("base");
			const old = new Map(
				(await skillFiles(db, store, target.id, base)).map((f) => [
					f.path,
					f.content,
				]),
			);
			const contents: SkillFile[] = [];
			for (const { path, text } of files) {
				const kept = old.get(path);
				// the console shows a binary file without its bytes, so text for it would replace it unseen
				if (text !== undefined && kept && asText(kept) === undefined)
					return { errors: { file: { code: "skill_file_binary", path } } };
				const content =
					text === undefined ? kept : new TextEncoder().encode(text);
				if (!content) return { errors: { file: { code: "not_found" } } };
				contents.push({ path, content });
			}
			const checked = checkSkill(contents, name);
			if ("error" in checked) return { errors: { file: checked.error } };
			return {
				errors: await write((tx) =>
					addVersion(tx, store, checked.skill, true, scope),
				),
			};
		},

		async setEnabled(name: string, enabled: boolean, ownerId?: string) {
			const scope = ownerId ?? null;
			await write(async (tx) => {
				const [found] = await tx
					.select({ id: skill.id })
					.from(skill)
					.where(
						and(
							eq(skill.name, name),
							scope === null ? isNull(skill.ownerId) : eq(skill.ownerId, scope),
						),
					);
				if (!found) throw new SkillNotFound("name");
				await lockSkill(tx, found.id);
				const updated = await tx
					.update(skill)
					.set({ enabled })
					.where(eq(skill.id, found.id))
					.returning({ id: skill.id });
				if (!updated.length) throw new SkillNotFound("name");
			});
		},

		/** Saves the owner's invocation preference for a personal Skill; the current version may still force manual. */
		async setInvocation(
			name: string,
			invocation: SkillInvocation,
			ownerId?: string,
		) {
			const scope = ownerId ?? null;
			await write(async (tx) => {
				const updated = await tx
					.update(skill)
					.set({ invocation })
					.where(
						and(
							eq(skill.name, name),
							scope === null ? isNull(skill.ownerId) : eq(skill.ownerId, scope),
						),
					)
					.returning({ id: skill.id });
				if (!updated.length) throw new SkillNotFound("name");
			});
		},

		/** Saves the owner's permission for a personal Skill's scripts. */
		async setScripts(name: string, scripts: boolean, ownerId?: string) {
			const scope = ownerId ?? null;
			await write(async (tx) => {
				const updated = await tx
					.update(skill)
					.set({ scriptsEnabled: scripts })
					.where(
						and(
							eq(skill.name, name),
							scope === null ? isNull(skill.ownerId) : eq(skill.ownerId, scope),
						),
					)
					.returning({ id: skill.id });
				if (!updated.length) throw new SkillNotFound("name");
			});
		},

		/** Agents use this version from their next Run on; it must be one of the Skill's. */
		async setCurrent(name: string, versionId: number, ownerId?: string) {
			const scope = ownerId ?? null;
			await write(async (tx) => {
				const [found] = await tx
					.select({ id: skill.id })
					.from(skill)
					.where(
						and(
							eq(skill.name, name),
							scope === null ? isNull(skill.ownerId) : eq(skill.ownerId, scope),
						),
					);
				if (!found) throw new SkillNotFound("versionId");
				await lockSkill(tx, found.id);
				const [target] = await tx
					.select({ id: skill.id })
					.from(skill)
					.where(eq(skill.id, found.id));
				if (!target) throw new SkillNotFound("versionId");
				const updated = await tx
					.update(skill)
					.set({ currentVersionId: versionId })
					.where(
						and(
							eq(skill.id, target.id),
							sql`exists (select 1 from ${skillVersion} where ${skillVersion.id} = ${versionId} and ${skillVersion.skillId} = ${target.id})`,
						),
					)
					.returning({ id: skill.id });
				if (!updated.length) throw new SkillNotFound("versionId");
			});
		},

		/** Also deletes its versions and their files; Agent Definitions that name it are left to their owner. */
		async delete(name: string, ownerId?: string) {
			const scope = ownerId ?? null;
			let target: StoredSkill | undefined;
			await write(async (tx) => {
				const [found] = await tx
					.select({
						id: skill.id,
						name: skill.name,
						objectPrefix: skill.objectPrefix,
					})
					.from(skill)
					.where(
						and(
							eq(skill.name, name),
							scope === null ? isNull(skill.ownerId) : eq(skill.ownerId, scope),
						),
					);
				if (!found) return;
				await lockSkill(tx, found.id);
				const [locked] = await tx
					.select({
						id: skill.id,
						name: skill.name,
						objectPrefix: skill.objectPrefix,
					})
					.from(skill)
					.where(eq(skill.id, found.id));
				if (!locked) return;
				target = locked;
				await tx.delete(skill).where(eq(skill.id, locked.id));
			});
			if (!target) return;
			const deleted = target;
			// once its versions are gone, holding its ID so no file is put meanwhile. Its prefix belongs to that ID,
			// so a new Skill with the same name has its own and its uploads are untouched. Those storage does not
			// delete are left, named by nothing, until an ID is deleted again (never the same one)
			await db
				.transaction(async (tx) => {
					await lockSkill(tx, deleted.id);
					const [again] = await tx
						.select({ id: skill.id })
						.from(skill)
						.where(eq(skill.id, deleted.id));
					if (!again)
						await store.deletePrefix(skillPrefix(deleted), {
							signal: AbortSignal.timeout(STORAGE_TIMEOUT_MS),
						});
				})
				.catch((error) =>
					console.error(`Skill ${name}'s files are left in storage`, error),
				);
		},
	};
}

export type Skills = ReturnType<typeof createSkills>;
