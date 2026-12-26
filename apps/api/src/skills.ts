import type { Agents } from "@orqestra/agents/live";
import type { Skills } from "@orqestra/skills";
import {
	SkillNotFound,
	skillCreateInput,
	skillCurrentInput,
	skillEditInput,
	skillEnabledInput,
	skillInvocationInput,
	skillScriptsInput,
} from "@orqestra/skills";
import { SKILL_ZIP_MAX_BYTES } from "@orqestra/skills/shared";
import type { Tools } from "@orqestra/tools/live";
import { Elysia, status } from "elysia";
import { z } from "zod";
import { adminOnly, signedInOnly } from "./admin.ts";
import type { SignedIn } from "./app.ts";
import { saved } from "./saved.ts";

/** The whole body, or undefined once more than `limit` bytes have come. */
async function readAtMost(body: ReadableStream<Uint8Array>, limit: number) {
	const chunks: Uint8Array[] = [];
	let size = 0;
	for await (const chunk of body) {
		size += chunk.byteLength;
		if (size > limit) return undefined;
		chunks.push(chunk);
	}
	return new Uint8Array(Buffer.concat(chunks));
}

const tooLarge = () =>
	status(413, { errors: { file: { code: "skill_too_large" } } });

// The path names the Skill; the rest of the package's input is the body
const nameParams = z.object({ name: z.string() });

/** Skills, managed by Admins in the console. */
export const skills = (
	signedIn: SignedIn,
	skills: Skills,
	/** Deleting a Skill goes through the Agents, which then forget it. */
	agents: Pick<Agents, "deleteSkill">,
) =>
	new Elysia({ prefix: "/skills" })
		.use(signedIn)
		.derive(adminOnly)
		// renamed or deleted since the console loaded it
		.onError(({ error, status }) => {
			if (error instanceof SkillNotFound)
				return status(404, {
					errors: { [error.field]: { code: "not_found" } },
				});
		})
		/** Every Skill with its versions, newest first. */
		.get("", () => skills.list())
		// A Skill's zip, the raw body; `?replace=true` once the Admin confirmed adding a version to an existing name.
		// Not parsed, so a Member is refused and a large zip measured before it is read.
		.post(
			"",
			async ({ request, query }) => {
				// refused before reading when it says so; the stream is counted anyway
				if (Number(request.headers.get("content-length")) > SKILL_ZIP_MAX_BYTES)
					return tooLarge();
				if (!request.body)
					return status(422, {
						errors: { file: { code: "skill_zip_invalid" } },
					});
				const zip = await readAtMost(
					request.body as unknown as ReadableStream<Uint8Array>,
					SKILL_ZIP_MAX_BYTES,
				);
				if (!zip) return tooLarge();
				return saved(await skills.upload(zip, query.replace === "true"));
			},
			{ parse: "none", query: z.object({ replace: z.string().optional() }) },
		)
		/** A new Skill whose SKILL.md holds only its name and description. */
		.put(
			"/:name",
			async ({ params, body }) =>
				saved(await skills.create(params.name, body.description)),
			{ params: nameParams, body: skillCreateInput.omit({ name: true }) },
		)
		/** A version's files; binary ones without `text`. */
		.get("/versions/:id/files", ({ params }) => skills.files(params.id), {
			params: z.object({ id: z.coerce.number().int() }),
		})
		/** Saves the edited files of version `base` as the Skill's new current version. */
		.post(
			"/:name/versions",
			async ({ params, body }) =>
				saved(await skills.edit(params.name, body.base, body.files)),
			{ params: nameParams, body: skillEditInput.omit({ name: true }) },
		)
		/** Rolls the Skill back (or forward) to one of its versions. */
		.put(
			"/:name/current",
			async ({ params, body }) => {
				await skills.setCurrent(params.name, body.versionId);
			},
			{ params: nameParams, body: skillCurrentInput.omit({ name: true }) },
		)
		.put(
			"/:name/enabled",
			async ({ params, body }) => {
				await skills.setEnabled(params.name, body.enabled);
			},
			{ params: nameParams, body: skillEnabledInput.omit({ name: true }) },
		)
		/** Also removes it from every Agent Definition. */
		.delete(
			"/:name",
			async ({ params }) => {
				await agents.deleteSkill(params.name);
			},
			{ params: nameParams },
		);

/** A signed-in User's own Skills: the same lifecycle as platform Skills, always within their owner. */
export const personalSkills = (
	signedIn: SignedIn,
	skills: Skills,
	tools: Pick<Tools, "current">,
) =>
	new Elysia({ prefix: "/personal-skills" })
		.use(signedIn)
		.derive(signedInOnly)
		.onError(({ error, status }) => {
			if (error instanceof SkillNotFound)
				return status(404, {
					errors: { [error.field]: { code: "not_found" } },
				});
		})
		.get("", async ({ user }) => {
			const [{ sandboxProvider }, list] = await Promise.all([
				tools.current(),
				skills.list(user.id),
			]);
			return list.map((skill) => ({
				...skill,
				sandboxReady: !!sandboxProvider,
				scriptsAvailable: !!sandboxProvider?.scriptTemplate,
			}));
		})
		// The platform catalog, read-only, for the aggregate My Tools page; always platform-owned.
		.get("/platform", () => skills.list())
		.post(
			"",
			async ({ request, query, user }) => {
				if (Number(request.headers.get("content-length")) > SKILL_ZIP_MAX_BYTES)
					return tooLarge();
				if (!request.body)
					return status(422, {
						errors: { file: { code: "skill_zip_invalid" } },
					});
				const zip = await readAtMost(
					request.body as unknown as ReadableStream<Uint8Array>,
					SKILL_ZIP_MAX_BYTES,
				);
				if (!zip) return tooLarge();
				return saved(
					await skills.upload(zip, query.replace === "true", user.id),
				);
			},
			{ parse: "none", query: z.object({ replace: z.string().optional() }) },
		)
		.put(
			"/:name",
			async ({ params, body, user }) =>
				saved(await skills.create(params.name, body.description, user.id)),
			{ params: nameParams, body: skillCreateInput.omit({ name: true }) },
		)
		.get(
			"/versions/:id/files",
			({ params, user }) => skills.files(params.id, user.id),
			{ params: z.object({ id: z.coerce.number().int() }) },
		)
		.post(
			"/:name/versions",
			async ({ params, body, user }) =>
				saved(await skills.edit(params.name, body.base, body.files, user.id)),
			{ params: nameParams, body: skillEditInput.omit({ name: true }) },
		)
		.put(
			"/:name/current",
			async ({ params, body, user }) => {
				await skills.setCurrent(params.name, body.versionId, user.id);
			},
			{ params: nameParams, body: skillCurrentInput.omit({ name: true }) },
		)
		.put(
			"/:name/enabled",
			async ({ params, body, user }) => {
				await skills.setEnabled(params.name, body.enabled, user.id);
			},
			{ params: nameParams, body: skillEnabledInput.omit({ name: true }) },
		)
		.put(
			"/:name/invocation",
			async ({ params, body, user }) => {
				await skills.setInvocation(params.name, body.invocation, user.id);
			},
			{ params: nameParams, body: skillInvocationInput.omit({ name: true }) },
		)
		.put(
			"/:name/scripts",
			async ({ params, body, user }) => {
				await skills.setScripts(params.name, body.scripts, user.id);
			},
			{ params: nameParams, body: skillScriptsInput.omit({ name: true }) },
		)
		.delete(
			"/:name",
			async ({ params, user }) => {
				await skills.delete(params.name, user.id);
			},
			{ params: nameParams },
		);
