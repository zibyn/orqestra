import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { type Fields, format } from "./frontmatter.ts";
import { git } from "./git.ts";
import { fileOf } from "./paths.ts";

export type Seed = Fields & { path: string; body: string };

/** Makes `dir` a User's repository holding `memories`, in one commit: quicker than a write each. */
export async function seed(dir: string, memories: Seed[]) {
	for (const { path, body, ...fields } of memories) {
		const file = join(dir, fileOf(path));
		await mkdir(dirname(file), { recursive: true });
		await writeFile(file, format(fields, body));
	}
	await git(dir, ["init", "-q", "-b", "main"]);
	await git(dir, ["add", "-A"]);
	await git(dir, ["commit", "-q", "-m", "seed"]);
}
