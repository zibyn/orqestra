import { createHash } from "node:crypto";
import { posix } from "node:path";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import {
	formatSkillsForPrompt,
	type Skill,
} from "@earendil-works/pi-coding-agent";
import { int, obj, opt, type Schema, str } from "@earendil-works/pi-schema";
import type { turnSkills } from "@orqestra/agents";
import type { RunHandle } from "@orqestra/conversations";
import type {
	ExecRequest,
	Fetch,
	SandboxClient,
	SessionGit,
} from "@orqestra/integrations";
import { OrreryError } from "@orqestra/integrations/orrery";
import { connectionToken, type McpServer } from "@orqestra/mcp";
import { SKILLS_DIR } from "@orqestra/skills/shared";
import { runCommand, tar, workspacePath } from "@orqestra/tools";

/** Characters of a command's stdout or stderr the model gets; the start of longer output is cut. */
const MAX_STREAM_CHARS = 20_000;
const MAX_FILE_CHARS = 50_000;

type Skills = ReturnType<typeof turnSkills>;

/** The Skills block of the system prompt: name, description and location of those the model may invoke. */
export const skillsPrompt = (skills: Skills) =>
	formatSkillsForPrompt(
		skills.map(
			(s) =>
				({
					name: s.name,
					description: s.description,
					filePath: `${SKILLS_DIR}/${s.name}/SKILL.md`,
					baseDir: `${SKILLS_DIR}/${s.name}`,
					disableModelInvocation: s.disableModelInvocation,
				}) as Skill,
		),
	);

/** What the model is told when the Sandbox fails it. */
function explain(error: unknown) {
	if (error instanceof OrreryError)
		return new Error(`The Sandbox Provider refused: ${error.message}`);
	if (error instanceof Error && error.name === "TimeoutError")
		return new Error("The Sandbox Provider did not answer in time");
	if (error instanceof TypeError)
		return new Error(
			`The Sandbox Provider cannot be reached: ${error.message}${error.cause instanceof Error ? `: ${error.cause.message}` : ""}`,
		);
	if (error instanceof Error && error.name !== "AbortError")
		return new Error(`The Sandbox is unavailable: ${error.message}`);
	return error;
}

const text = (t: string) => [{ type: "text" as const, text: t }];
// infers `execute`'s params from `parameters`, then fits the Agent's untyped Tool list
const tool = <T extends Schema>(t: AgentTool<T>) => t as unknown as AgentTool;

/**
 * Where an Agent's relative paths and commands start: each Issue execution root gets its own folder under the Issue,
 * `/workspace/issues/<number>/agents/<rootConversationId>`, and a Subagent its own under that, so the Agents of one
 * Issue do not write over one another's files while the shared Workspace files stay reachable; a non-Issue
 * Conversation keeps the Workspace root and `/workspace/subagents/`.
 */
export const workdir = (
	run: Pick<RunHandle, "isSubagent" | "conversationId" | "issue"> & {
		rootConversationId?: string | null;
	},
) => {
	const root = run.rootConversationId ?? run.conversationId;
	return run.issue
		? run.isSubagent
			? `/workspace/issues/${run.issue.number}/agents/${root}/subagents/${run.conversationId}`
			: `/workspace/issues/${run.issue.number}/agents/${root}`
		: run.isSubagent
			? `/workspace/subagents/${run.conversationId}`
			: "/workspace";
};

/** Under SKILLS_DIR: each written Skill's version, by name. */
const VERSIONS = ".versions.json";

/** Seconds a bash command may run when the Agent names no timeout, and the most it may name. */
export const DEFAULT_COMMAND_TIMEOUT = 600;
export const MAX_COMMAND_TIMEOUT = 3600;

/** `s` as one single-quoted bash word. */
const quote = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;

/** How long a bash command may run on the Git Host token it is given: one expiring sooner is refreshed first. */
const GIT_TOKEN_MARGIN_MS = 60 * 60_000;
/** A shared session's App token lasts an hour: refresh it when it has less than this left. */
const SESSION_GIT_TOKEN_MARGIN_MS = 5 * 60_000;
/** How long deleting a shared session's Secret may take once the Run is over. */
const SECRET_CLEANUP_TIMEOUT_MS = 5_000;

/** Resolves a shared Integration Session's scoped App Git credential; undefined when the source declares none. */
export type SessionGitResolver = (
	integration: NonNullable<RunHandle["integration"]>,
) => Promise<SessionGit | undefined>;

/** By the name of the orrery Secret a User's Git Host token is kept in: the SHA-256 of the token this process last wrote to it. */
const writtenTokens = new Map<string, string>();
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/** Writes `token` to the Orrery Secret `secret` unless `written` already holds its SHA-256 for that Secret. */
async function putSecretOnce(
	client: SandboxClient,
	secret: string,
	token: string,
	signal: AbortSignal,
	written: Map<string, string>,
) {
	const hash = sha256(token);
	// shortcut: another process writing an older token after this one wrote a newer one leaves orrery the older; only the next refresh fixes it
	if (written.get(secret) !== hash) {
		await client.putSecret(secret, token, { signal });
		written.set(secret, hash);
	}
}

/** orrery refused an Exec naming a Secret it does not have: another Sandbox Provider, or it was deleted. */
const missingSecret = (error: unknown) =>
	error instanceof OrreryError &&
	error.code === "invalid_request" &&
	error.detail.startsWith("no such Secret");

type GitHostServer = [string, McpServer & Required<Pick<McpServer, "git">>];
type GitSignIn = {
	host: string;
	username: string;
	tokenEnv: string;
	secret: string;
};

/** The Exec's `secrets` and git credential-helper `env` for hosts already written as Orrery Secrets: no token in the request. */
const gitSignIn = (
	hosts: GitSignIn[],
): Pick<ExecRequest, "env" | "secrets"> => {
	if (!hosts.length) return {};
	return {
		secrets: Object.fromEntries(hosts.map((h) => [h.tokenEnv, h.secret])),
		// git's config from the environment, as `git -c` would set it: no secret in it
		env: {
			GIT_CONFIG_COUNT: String(hosts.length),
			...Object.fromEntries(
				hosts.flatMap((h, i) => [
					[`GIT_CONFIG_KEY_${i}`, `credential.https://${h.host}.helper`],
					[
						`GIT_CONFIG_VALUE_${i}`,
						`!f(){ printf '%s\\n' username=${h.username} "password=$${h.tokenEnv}"; }; f`,
					],
				]),
			),
		},
	};
};

/**
 * What a bash command needs to sign git (and gh, which reads `tokenEnv`) in to each Git Host as the Run's User: their Connection's
 * token, refreshed first when it would expire during the command, kept in an orrery Secret of its own per User and Git Host (written
 * only when it changed) that the Exec reads into `tokenEnv`; and per host a credential helper reading it there. The Exec's request
 * never holds a token. Nothing for a host the User has no usable Connection to.
 */
async function gitCredentials(
	run: Pick<RunHandle, "userId" | "connections" | "signal">,
	gitHosts: GitHostServer[],
	client: SandboxClient,
	fetch?: Fetch,
): Promise<Pick<ExecRequest, "env" | "secrets">> {
	const { connections, userId, signal } = run;
	if (!connections) return {};
	const signedIn = await Promise.all(
		gitHosts.map(async ([serverId, server]) => {
			const token = await connectionToken(connections, userId, serverId, {
				server,
				fetch,
				marginMs: GIT_TOKEN_MARGIN_MS,
			}).catch((error) => {
				// the command still runs, only not signed in to this host
				console.error(
					`Getting the token of ${userId} for Git Host "${serverId}" failed`,
					error,
				);
				return undefined;
			});
			if (!token) return [];
			const secret = `orq-git-${sha256(`${userId}:${serverId}`).slice(0, 16)}`;
			await putSecretOnce(client, secret, token, signal, writtenTokens);
			return [{ ...server.git, secret }];
		}),
	);
	return gitSignIn(signedIn.flat());
}

type SharedGitState = {
	credential?: SessionGit;
	secret?: string;
	/** By the name of this Run's shared Secret: the SHA-256 of the token it last wrote there. */
	written: Map<string, string>;
	/** Its cleanup has been registered with the Run. */
	cleanupRegistered?: boolean;
};

/** Deletes a shared session's Secret when the Run ends: independent of the Run's signal, logging and swallowing any failure. */
async function deleteSecretBestEffort(client: SandboxClient, name: string) {
	try {
		await client.deleteSecret(name, {
			signal: AbortSignal.timeout(SECRET_CLEANUP_TIMEOUT_MS),
		});
	} catch (error) {
		// already gone, such as a PUT that never reached Orrery
		if (error instanceof OrreryError && error.status === 404) return;
		console.error(`Deleting the Orrery Secret ${name} failed`, error);
	}
}

/**
 * What a bash command needs to sign git and gh in to the Git Host as the App of a shared Integration Session: a token the source
 * mints scoped to the session's source repository, cached for these Sandbox tools until shortly before it expires, kept in an Orrery
 * Secret named for the Integration and session. A failure to mint it leaves the command unauthenticated, logged, not failing the Run.
 */
async function sharedGitCredentials(
	integration: NonNullable<RunHandle["integration"]>,
	resolve: SessionGitResolver,
	client: SandboxClient,
	signal: AbortSignal,
	state: SharedGitState,
	onCleanup?: (cleanup: () => Promise<void>) => void,
): Promise<Pick<ExecRequest, "env" | "secrets">> {
	if (
		!state.credential ||
		!(state.credential.expiresAt - Date.now() > SESSION_GIT_TOKEN_MARGIN_MS)
	) {
		const credential = await resolve(integration).catch((error) => {
			console.error(
				`Minting the ${integration.kind} app's Git token for shared session ${integration.sessionId} failed`,
				error,
			);
			return undefined;
		});
		if (!credential) {
			state.credential = undefined;
			state.secret = undefined;
			return {};
		}
		state.credential = credential;
		state.secret = `orq-git-${integration.kind}-${sha256(integration.sessionId).slice(0, 16)}`;
	}
	const { git, token } = state.credential;
	const secret = state.secret as string;
	if (!state.cleanupRegistered && onCleanup) {
		state.cleanupRegistered = true;
		onCleanup(() => deleteSecretBestEffort(client, secret));
	}
	await putSecretOnce(client, secret, token, signal, state.written);
	return gitSignIn([{ ...git, secret }]);
}

const tail = (s: string) =>
	s.length > MAX_STREAM_CHARS
		? `[The first ${s.length - MAX_STREAM_CHARS} characters were cut off.]\n${s.slice(-MAX_STREAM_CHARS)}`
		: s;

/**
 * The Tools that read files and run commands in the Sandbox of the Conversation's tree. The Sandbox is got ready on the
 * first call, and the Skills written into it then, and again whenever it had to be created or started. bash signs git in to the
 * Git Hosts among `mcpServers` as the Run's User (see gitCredentials); `fetch` reaches their authorization servers.
 */
export function sandboxTools(
	run: RunHandle,
	skills: Skills,
	{
		mcpServers = {},
		fetch,
		sessionGit,
		onCleanup,
	}: {
		mcpServers?: Record<string, McpServer>;
		fetch?: Fetch;
		sessionGit?: SessionGitResolver;
		/** Receives the cleanup for any Orrery Secret this Run writes and must delete when it ends. */
		onCleanup?: (cleanup: () => Promise<void>) => void;
	} = {},
): AgentTool[] {
	const signal = run.signal;
	const dir = workdir(run);
	const resolve = (path: string) =>
		workspacePath(posix.isAbsolute(path) ? path : `${dir}/${path}`);
	const own = run.isSubagent
		? ` It is your own folder in a sandbox you share with the agent that started you: name the files you leave for it, with their full paths, in your final answer. Change a git repository elsewhere under /workspace from a worktree of your own, never in another agent's working tree: git -C <the repository> worktree add ${dir}/<name> -b <your branch>. Commit there, leave pushing to the agent that started you, and name your branch in your final answer.`
		: "";
	let written = false;
	let queue: Promise<unknown> = Promise.resolve();
	const shared = run.integration?.shared === true;
	const integration = run.integration;
	const sharedGit: SharedGitState = { written: new Map() };
	// a shared session ignores the User's connections and per-User Git Host servers: it acts as the Integration's app
	const gitHosts = shared
		? []
		: Object.entries(mcpServers).filter(
				(e): e is GitHostServer => e[1].auth === "oauth" && !!e[1].git,
			);
	const gitHint =
		shared && integration?.kind === "github"
			? ` git and gh sign in to github.com as the GitHub App for ${integration.sessionId.split("#")[0]}: when cloning, pushing or gh fails to authenticate, the app needs access to that repository.`
			: !shared && gitHosts.length
				? ` git and gh sign in to ${gitHosts.map(([, s]) => s.git.host).join(", ")} as the user once they connect ${gitHosts.map(([, s]) => s.name).join(", ")} on their Connections page (/connections): when cloning, pushing or gh fails to authenticate there, ask them to connect or reconnect it.`
				: "";

	// the Sandbox is shared with the other Agents of the Conversation's tree, whose Skills may differ: write only the
	// Skills not there at their version, leaving the others; VERSIONS records each one's version
	async function writeSkills(id: string, client: SandboxClient) {
		const versions: Record<string, number> = await client
			.readFile(id, `.skills/${VERSIONS}`, { signal })
			.then((bytes) => JSON.parse(new TextDecoder().decode(bytes)))
			.catch((error) => {
				// none yet, or unreadable: write every Skill
				if (error instanceof OrreryError && error.status !== 404) throw error;
				return {};
			});
		const stale = skills.filter((s) => versions[s.name] !== s.versionId);
		if (!stale.length) return;
		const cleared = await runCommand(
			client,
			id,
			`rm -rf ${stale.map((s) => quote(`${SKILLS_DIR}/${s.name}`)).join(" ")} && mkdir -p ${SKILLS_DIR}`,
			{ signal },
		);
		if (cleared.exit !== 0)
			throw new Error(`Could not clear ${SKILLS_DIR}: ${cleared.stderr}`);
		const files = await Promise.all(
			stale.map(async (s) =>
				(await run.skillFiles(s.versionId)).map((f) => ({
					path: `${s.name}/${f.path}`,
					content: f.content,
				})),
			),
		);
		for (const s of stale) versions[s.name] = s.versionId;
		// shortcut: two Runs writing at once may each drop the other's entry, which only makes a later Run write that Skill again
		files.push([
			{
				path: VERSIONS,
				content: Buffer.from(JSON.stringify(versions)),
			},
		]);
		await client.uploadArchive(id, ".skills", tar(files.flat()), { signal });
	}
	// one at a time, so parallel Tool calls create, start and write once
	const ready = () => {
		const next = queue
			.catch(() => {})
			.then(async () => {
				const { id, woke, client } = await run.sandbox();
				if (woke || !written) {
					if (skills.length) await writeSkills(id, client);
					written = true;
				}
				return { id, client };
			});
		queue = next;
		return next.catch((error) => {
			throw explain(error);
		});
	};

	return [
		tool({
			name: "read",
			label: "Read",
			description:
				"Read a text file in your sandbox under /workspace, such as a skill's SKILL.md. Use bash for anything else.",
			parameters: obj({
				path: str({
					description: `Absolute, or relative to ${dir}`,
				}),
			}),
			execute: async (_id, { path }) => {
				const relative = resolve(path);
				if (!relative)
					throw new Error("read reaches only /workspace: use bash elsewhere");
				const { id, client } = await ready();
				const bytes = await client
					.readFile(id, relative, { signal })
					.catch((error) => {
						throw explain(error);
					});
				const content = new TextDecoder().decode(bytes);
				return {
					content: text(
						content.length > MAX_FILE_CHARS
							? `${content.slice(0, MAX_FILE_CHARS)}\n\n[The file was cut off here; read the rest with bash.]`
							: content,
					),
					details: undefined,
				};
			},
		}),
		tool({
			name: "bash",
			label: "Bash",
			description: `Run a bash command in your sandbox, with ${dir} as the working directory and internet access. It is stopped after ${DEFAULT_COMMAND_TIMEOUT / 60} minutes unless you give a longer timeout, up to ${MAX_COMMAND_TIMEOUT / 60} minutes; run longer work in the background (nohup … &) and check on it. Returns its exit code, stdout and stderr.${gitHint}${own}`,
			parameters: obj({
				command: str({ description: "The command" }),
				timeout: opt(
					int({
						minimum: 1,
						maximum: MAX_COMMAND_TIMEOUT,
						description: `Seconds; ${DEFAULT_COMMAND_TIMEOUT} if omitted`,
					}),
				),
			}),
			execute: async (_id, { command, timeout = DEFAULT_COMMAND_TIMEOUT }) => {
				const { id, client } = await ready();
				const attempt = async () => {
					const git =
						shared && integration
							? sessionGit
								? await sharedGitCredentials(
										integration,
										sessionGit,
										client,
										signal,
										sharedGit,
										onCleanup,
									)
								: {}
							: await gitCredentials(run, gitHosts, client, fetch);
					return runCommand(
						client,
						id,
						dir === "/workspace"
							? command
							: `mkdir -p ${quote(dir)} && cd ${quote(dir)} || exit 1; ${command}`,
						{ signal, timeout, ...git },
					).catch((error) => {
						if (missingSecret(error)) {
							const written = shared ? sharedGit.written : writtenTokens;
							for (const name of Object.values(git.secrets ?? {}))
								written.delete(name);
						}
						throw error;
					});
				};
				// once more after a missing Secret, which is then written again
				const r = await attempt()
					.catch((error) => {
						if (missingSecret(error)) return attempt();
						throw error;
					})
					.catch((error) => {
						throw explain(error);
					});
				const lines = [
					r.exit !== null
						? `Exit code: ${r.exit}`
						: r.cause === "timed_out"
							? `The command was stopped after ${timeout} seconds, its time limit; below is what it printed until then. Run longer work in the background (nohup … &) and check on it, or give a longer timeout.`
							: `The command did not exit: ${r.cause}`,
					...(r.truncated
						? ["[The Sandbox dropped part of the output: it was too long.]"]
						: []),
					`<stdout>\n${tail(r.stdout)}\n</stdout>`,
					`<stderr>\n${tail(r.stderr)}\n</stderr>`,
				];
				return { content: text(lines.join("\n")), details: undefined };
			},
		}),
		tool({
			name: "attach",
			label: "Attach",
			description:
				"Attach a file in your sandbox under /workspace to your reply, for the user to download: a copy of it as it is now, so attach it once it is final.",
			parameters: obj({
				path: str({
					description: `An existing file; absolute, or relative to ${dir}`,
				}),
			}),
			execute: async (_id, { path }) => {
				const refused = new Error(
					`${path} is not an existing file under /workspace`,
				);
				const relative = resolve(path);
				if (!relative) throw refused;
				const { id, client } = await ready();
				// resolved, so a symlink cannot lead out of /workspace
				const r = await runCommand(
					client,
					id,
					`f=$(realpath -e -- ${quote(`/workspace/${relative}`)}) && case "$f" in /workspace/?*) ;; *) exit 3;; esac && [ -f "$f" ] && stat -c %s -- "$f" && printf %s "$f"`,
					{ signal },
				).catch((error) => {
					throw explain(error);
				});
				if (r.exit !== 0) throw refused;
				const file = r.stdout.split("\n")[1];
				// copied now: what the Sandbox does with it later is not what the user downloads
				const { body } = await client
					.openFile(id, file.slice("/workspace/".length), { signal })
					.catch((error) => {
						throw explain(error);
					});
				const attachment = {
					path: file,
					...(await run.attach(file.slice(file.lastIndexOf("/") + 1), body)),
				};
				return {
					content: text(
						`Attached ${attachment.path} (${attachment.size} bytes): the user sees it under your reply.`,
					),
					details: { attachment },
				};
			},
		}),
	];
}
