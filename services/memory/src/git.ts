import { spawn } from "node:child_process";

// Runs the local `git` with only the environment it needs: a fixed author, no global or system config, no GIT_DIR or hooks leaking in from the caller.
const env = {
	PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
	LC_ALL: "C",
	GIT_CONFIG_GLOBAL: "/dev/null",
	GIT_CONFIG_NOSYSTEM: "1",
	GIT_TERMINAL_PROMPT: "0",
	// a Memory's path is data, never a glob
	GIT_LITERAL_PATHSPECS: "1",
	GIT_AUTHOR_NAME: "Memory Service",
	GIT_AUTHOR_EMAIL: "memory@orqestra.invalid",
	GIT_COMMITTER_NAME: "Memory Service",
	GIT_COMMITTER_EMAIL: "memory@orqestra.invalid",
};

export class GitError extends Error {
	override name = "GitError";
}

/** `git <args>` in `cwd`, with `input` on its stdin; its exit code and output, whatever the code. */
export function exec(cwd: string, args: string[], input?: string) {
	// node:child_process rather than Bun.spawn: the platform's tests run the service under Node
	return new Promise<{ code: number; stdout: Buffer; stderr: string }>(
		(resolve, reject) => {
			const child = spawn("git", args, {
				cwd,
				env,
				stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
			});
			const out: Buffer[] = [];
			const err: Buffer[] = [];
			child.stdout?.on("data", (b: Buffer) => out.push(b));
			child.stderr?.on("data", (b: Buffer) => err.push(b));
			child.on("error", reject);
			child.on("close", (code) =>
				resolve({
					code: code ?? 1,
					stdout: Buffer.concat(out),
					stderr: Buffer.concat(err).toString(),
				}),
			);
			if (input !== undefined) child.stdin?.end(input);
		},
	);
}

/** `git <args>`'s stdout; throws a GitError when it exits non-zero. */
export async function git(cwd: string, args: string[], input?: string) {
	const { code, stdout, stderr } = await exec(cwd, args, input);
	if (code !== 0)
		throw new GitError(`git ${args[0]} exited ${code}: ${stderr.trim()}`);
	return stdout.toString();
}
