import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exec, GitError, git } from "./git.ts";

let dir: string;
beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), "memory-git-"));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

test("commits as the Memory Service, reading no global config", async () => {
	await git(dir, ["init", "-q"]);
	expect(
		(await exec(dir, ["config", "--global", "--list"])).stdout.toString(),
	).toBe("");
	await git(dir, ["commit", "-q", "--allow-empty", "-F", "-"], "first\n");
	expect(await git(dir, ["log", "-1", "--format=%an <%ae>|%s"])).toBe(
		"Memory Service <memory@orqestra.invalid>|first\n",
	);
});

test("git throws a GitError when git exits non-zero; exec gives the code", async () => {
	await expect(git(dir, ["rev-parse", "HEAD"])).rejects.toBeInstanceOf(
		GitError,
	);
	expect((await exec(dir, ["rev-parse", "HEAD"])).code).not.toBe(0);
});
