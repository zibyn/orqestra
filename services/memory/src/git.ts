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
export async function exec(cwd: string, args: string[], input?: string) {
	const proc = Bun.spawn(["git", ...args], {
		cwd,
		env,
		stdin: input === undefined ? "ignore" : Buffer.from(input),
		stdout: "pipe",
		stderr: "pipe",
	});
	const [stdout, stderr, code] = await Promise.all([
		new Response(proc.stdout).arrayBuffer(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	return { code, stdout: Buffer.from(stdout), stderr };
}

/** `git <args>`'s stdout; throws a GitError when it exits non-zero. */
export async function git(cwd: string, args: string[], input?: string) {
	const { code, stdout, stderr } = await exec(cwd, args, input);
	if (code !== 0)
		throw new GitError(`git ${args[0]} exited ${code}: ${stderr.trim()}`);
	return stdout.toString();
}
