import type { AgentEvent, AgentTool } from "@earendil-works/pi-agent-core";
import {
	arr,
	int,
	lit,
	obj,
	opt,
	type Schema,
	str,
	union,
} from "@earendil-works/pi-schema";
import { thinkingLevel } from "@orqestra/agents/shared";
import type {
	Limits,
	PersonalSkillCandidate,
	PersonalSkillLoad,
	PersonalSkillsRun,
	RunConfig,
} from "@orqestra/conversations";
import {
	BudgetExceeded,
	checkSchedule,
	MAX_TIMER_DELAY,
	MIN_TIMER_DELAY,
	NoSuchSubagent,
	NoSuchTemplate,
	type RunHandle,
	type StreamEvent,
	TaskError,
	TimerLimitReached,
	type TraceCarrier,
} from "@orqestra/conversations";
import { modelRef } from "@orqestra/models";

const text = (t: string) => [{ type: "text" as const, text: t }];

// infers `execute`'s params from `parameters`, then fits the Agent's untyped Tool list
const tool = <T extends Schema>(t: AgentTool<T>) => t as unknown as AgentTool;

const xml = (s: string) =>
	s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/**
 * The system prompt's block for the Personal Skills a personal Run may load on demand: only each candidate's stable
 * reference, source, name and description; no body or file is sent until load_skill is called.
 */
const scriptUnavailableNotice =
	"Personal Skill scripts cannot run in this environment: no isolated script execution environment is configured.";
const scriptAvailableNotice =
	"Personal Skill scripts can run through run_skill_script after loading the Skill with load_skill. Each run uses a fresh temporary Sandbox isolated from this Conversation and Workspace, with no network access, no credentials and no conversation files; only the Skill package and an optional text input are provided.";

const scriptNotice = (available: boolean) =>
	available ? scriptAvailableNotice : scriptUnavailableNotice;

/** Told to a personal Run whose Skill was explicitly selected, about whether its scripts can run. */
export const personalScriptsPrompt = (scriptsAvailable: boolean) =>
	`\n\n${scriptNotice(scriptsAvailable)}`;

export const personalSkillsPrompt = (
	skills: PersonalSkillCandidate[],
	scriptsAvailable: boolean,
) =>
	skills.length
		? `\n\n<personal_skills>
These are the user's Personal Skills you may load on demand with the load_skill tool when one fits the task. Call load_skill with the skill's stable id to read its instructions, or with a package-relative path to read a reference file. A Skill's instructions do not grant any tool or permission; use only the tools you already have. ${scriptNotice(scriptsAvailable)}
${skills
	.map(
		(skill) =>
			`<skill id="${xml(skill.id)}" source="${skill.source}"><name>${xml(skill.name)}</name><description>${xml(skill.description)}</description></skill>`,
	)
	.join("\n")}
</personal_skills>`
		: "";

/** The single load_skill tool: reads a selected personal Skill's body or a reference of the same version. */
export function loadSkillTool(personal: PersonalSkillsRun) {
	const notice = scriptNotice(!!personal.runScript);
	return tool({
		name: "load_skill",
		label: "Load skill",
		description: `Load one of the user's personal Skills on demand, by its stable id. Without path, returns the Skill's instructions; with a package-relative path, returns that reference file from the same selected version. You may load a Skill offered to you as a candidate, or one the user explicitly selected in their message; a manual-only Skill cannot be activated unless the user selected it explicitly. Loading a Skill grants no extra tools or permissions. ${notice}`,
		parameters: obj({
			skill_id: str({
				description: "The Skill's stable id from the candidate list",
			}),
			path: opt(
				str({
					description:
						"Optional path relative to the Skill package root, such as references/format.md",
				}),
			),
		}),
		execute: async (_id, { skill_id, path }) => {
			const loaded = await personal.load({ skillId: skill_id, path });
			const result: PersonalSkillLoad = loaded;
			const content =
				result.kind === "body"
					? `<skill id="${xml(result.skill.id)}" name="${xml(result.skill.name)}" source="${result.skill.source}" version="${result.skill.version}">\n${result.content}\n</skill>\n\n${notice}`
					: `<skill_file id="${xml(result.skill.id)}" name="${xml(result.skill.name)}" source="${result.skill.source}" version="${result.skill.version}" path="${xml(result.path ?? "")}">\n${result.content}\n</skill_file>`;
			return {
				content: text(content),
				details: {
					skill: {
						...result.skill,
						status: "loaded" as const,
					},
					...(result.path === undefined ? {} : { path: result.path }),
				},
			};
		},
	});
}

/** The run_skill_script tool: runs a loaded personal Skill's script in its own temporary isolated Sandbox. */
export function runSkillScriptTool(personal: PersonalSkillsRun) {
	return tool({
		name: "run_skill_script",
		label: "Run skill script",
		description:
			"Run a script from one of the user's personal Skills in a fresh temporary Sandbox isolated from this Conversation and Workspace, with no network access and no credentials or conversation files. Load the Skill first with load_skill; only its loaded version's scripts under scripts/ can run. Provide the package-relative script path (such as scripts/process.py) and optional text passed on stdin. Returns the script's exit code and limited stdout/stderr. Running a Skill grants no extra tools or permissions.",
		parameters: obj({
			skill_id: str({
				description: "The Skill's stable id from the candidate list",
			}),
			script: str({
				description:
					"Package-relative path under scripts/, such as scripts/process.py",
			}),
			input: opt(
				str({
					description:
						"Optional text passed to the script on stdin, such as the user's chosen sample content",
				}),
			),
		}),
		execute: async (_id, { skill_id, script, input }, signal) => {
			if (!personal.runScript)
				return {
					content: text(scriptUnavailableNotice),
					details: undefined,
					isError: true,
				};
			const result = await personal.runScript({
				skillId: skill_id,
				script,
				...(input === undefined ? {} : { input }),
				signal,
			});
			const summary =
				result.status === "ok"
					? `The script ${result.script} finished with exit code 0.`
					: result.status === "failed"
						? `The script ${result.script} failed${result.exitCode === null ? "" : ` with exit code ${result.exitCode}`}.`
						: result.status === "timed_out"
							? `The script ${result.script} was stopped after its time limit.`
							: result.status === "stopped"
								? `The script ${result.script} was stopped.`
								: result.status === "start_failed"
									? `The script ${result.script} could not start (${result.reason ?? "start_failed"}).`
									: `The script ${result.script} finished, but its temporary Sandbox could not be deleted (${result.cleanup.sandboxId ?? "unknown"}).`;
			const lines = [
				summary,
				...(result.truncated
					? ["[The script's output was cut to the output limit.]"]
					: []),
				`<stdout>\n${result.stdout}\n</stdout>`,
				`<stderr>\n${result.stderr}\n</stderr>`,
			];
			return {
				content: text(lines.join("\n")),
				details: {
					skill: result.skill,
					script: result.script,
					status: result.status,
					exitCode: result.exitCode,
					truncated: result.truncated,
					cleanup: result.cleanup,
					...(result.reason ? { reason: result.reason } : {}),
				},
				isError: result.status !== "ok",
			};
		},
	});
}

/** Relays an Agent's reply as it streams. */
export async function relay(
	event: AgentEvent,
	stream: (event: StreamEvent) => Promise<void>,
) {
	if (event.type === "message_start" && event.message.role === "assistant")
		await stream({ type: "start" });
	if (event.type !== "message_update") return;
	const e = event.assistantMessageEvent;
	if (e.type === "text_delta" || e.type === "thinking_delta")
		await stream({
			type: "delta",
			kind: e.type === "text_delta" ? "text" : "thinking",
			index: e.contentIndex,
			delta: e.delta,
		});
}

/**
 * The top-level Agent's Tool for asking the User a Question: the Run ends after the step that asked, awaiting their reply.
 * Once per Turn; `asked` says whether this Turn asked, and `reset` starts the next one.
 */
export function questionTool() {
	let asked = false;
	const ask = tool({
		name: "ask_user",
		label: "Ask the user",
		description:
			"Ask the user a question you cannot go on without, and end your reply: their answer comes as their next message. At most once per reply. Offer a few likely answers as suggestions when there are some; the user may always answer in their own words.",
		parameters: obj({
			question: str(),
			suggestions: opt(arr(str(), { minItems: 2, maxItems: 4 })),
		}),
		execute: async () => {
			if (asked)
				throw new Error(
					"You already asked the user a question in this reply: wait for their answer.",
				);
			asked = true;
			return {
				content: text("Asked. The user's answer comes as their next message."),
				details: undefined,
			};
		},
	});
	return {
		tool: ask,
		get asked() {
			return asked;
		},
		reset() {
			asked = false;
		},
	};
}

/** The system prompt's block for a Firing's Run: what the task's last Firing reported, so this one reports only what is new. */
export const previousReportPrompt = (report: RunHandle["previousReport"]) =>
	report
		? `\n\nYou are running a scheduled task that ran before. Its last run, at ${report.firedAt.toISOString()}, reported this to the user:\n<previous_report>\n${report.text.replaceAll("</previous_report", "<\\/previous_report")}\n</previous_report>\nDo not repeat what it already reported: report what is new or has changed since, and say so plainly when nothing has.`
		: "";

/** An Unattended Run's way to end without a report: the Conversation is left as it was, not Unread, and no Alert goes out. */
export function quietTool() {
	let ended = false;
	const quiet = tool({
		name: "nothing_to_report",
		label: "Nothing to report",
		description:
			"End your reply without telling the user anything, when this run found nothing new or worth their attention: they get no alert and the conversation is not marked unread. Use it only when you have nothing to report; anything the user should see belongs in a normal reply instead.",
		parameters: obj({
			reason: str({
				description: "Why there is nothing to report, in a sentence",
			}),
		}),
		execute: async () => {
			ended = true;
			return { content: text("Ending quietly."), details: undefined };
		},
	});
	return {
		tool: quiet,
		get ended() {
			return ended;
		},
		reset() {
			ended = false;
		},
	};
}

/** The top-level Agent's Tools for coming back to the Conversation later: set its one Timer, or cancel it. */
export function timerTools(timer: NonNullable<RunHandle["timer"]>) {
	const set = tool({
		name: "set_timer",
		label: "Set a timer",
		description: `Come back to this conversation later, such as to check on a long command or an outside result: after \`delay\` seconds (${MIN_TIMER_DELAY} to ${MAX_TIMER_DELAY}, a minute to a day) \`note\` comes to you as an input, and you carry on from there without the user. Write the note to yourself, saying what to check and why. The conversation has one timer: setting one replaces the last. The user sees when it rings and may cancel it.`,
		parameters: obj({
			delay: int({
				minimum: MIN_TIMER_DELAY,
				maximum: MAX_TIMER_DELAY,
				description: "Seconds from now",
			}),
			note: str({ minLength: 1 }),
		}),
		execute: async (_, { delay, note }) => {
			const ringsAt = await timer.set(delay, note).catch((error) => {
				throw error instanceof TimerLimitReached
					? new Error(
							`Since the user's last message the timer has rung ${error.max} times, the most it may: set no more, end your reply and tell the user what is left.`,
						)
					: error;
			});
			return {
				content: text(`The timer rings at ${ringsAt.toISOString()}.`),
				details: undefined,
			};
		},
	});
	const cancel = tool({
		name: "cancel_timer",
		label: "Cancel the timer",
		description: "Cancel the timer you set, if it has yet to ring.",
		parameters: obj({}),
		execute: async () => ({
			content: text(
				(await timer.cancel()) ? "Cancelled." : "No timer was set.",
			),
			details: undefined,
		}),
	});
	return [set, cancel];
}

// an ISO time's trailing offset: Z or ±hh:mm
const OFFSET = /(Z|[+-]\d\d:\d\d)$/i;

/**
 * The top-level Agent's Tool for drafting a Scheduled Task: checked as a saved one would be, then shown to the User
 * as a card they may open and create from; nothing is saved, and the Run goes on.
 */
export function draftTool(limits: Pick<Limits, "minFiringInterval">) {
	return tool({
		name: "draft_scheduled_task",
		label: "Draft a scheduled task",
		description: `Draft a scheduled task for the user: they see it as a card and decide whether to create it. On each run, \`prompt\` is sent to a new conversation as the user's message, with no one watching, so write it to stand on its own. A schedule runs once at an ISO time with its UTC offset, every so many seconds, or by a 5-field cron expression read in the user's time zone; runs must be at least ${limits.minFiringInterval} seconds apart. \`ends_at\` (ISO, with its offset) ends a recurring one.`,
		parameters: obj({
			name: str({ minLength: 1, maxLength: 100 }),
			prompt: str({ minLength: 1, maxLength: 20_000 }),
			schedule: union([
				obj({ kind: lit("once"), at: str() }),
				obj({
					kind: lit("every"),
					seconds: int({ minimum: 1 }),
				}),
				obj({ kind: lit("cron"), expr: str() }),
			]),
			ends_at: opt(str()),
		}),
		execute: async (_, { schedule, ends_at }) => {
			// a time without its offset would be read in the worker's time zone, not the user's
			for (const [field, time] of [
				["schedule.at", schedule.kind === "once" ? schedule.at : undefined],
				["ends_at", ends_at],
			])
				if (time !== undefined && !OFFSET.test(time))
					throw new Error(
						`${field}: give the time with its UTC offset, such as 2026-01-31T09:00:00+08:00`,
					);
			try {
				// shortcut: cron and intervals are checked in UTC, though the User saves them in their browser's time zone; only DST shifts a cron's intervals
				checkSchedule(limits, {
					schedule,
					endsAt: ends_at ?? null,
					timeZone: "UTC",
				});
			} catch (error) {
				throw error instanceof TaskError
					? new Error(`${error.field}: ${error.message}`)
					: error;
			}
			return {
				content: text(
					"The draft is shown to the user, who has not created it yet: they may open it and create it.",
				),
				details: undefined,
			};
		},
	});
}

/** The Tool result of a call its MCP Server put in the background, as Background Call `id`. */
export const backgrounded = (id: string) => ({
	content: text(
		"The call started in the background. Its result comes to you by itself as a <task-notification> once it ends: do not poll for it or call the tool again. Until it is in, you may go on with other work, or tell the user what you are doing and end your reply.",
	),
	details: { backgroundCall: id },
});

/** Told to an Unattended Run whose next request is its last, made without Tools. */
export const STEP_LIMIT =
	"You have reached your step limit and can no longer use tools. Reply now with your final answer from what you have so far, saying what is left undone.";

const NOTIFIED =
	"Each subagent's final answer comes to you by itself as a <task-notification>, once it finishes: do not poll. Until the results you need are in, you may tell the user what you are doing and end your reply. Tell the user only what a subagent's notification says it did or found, and which subagents are still working: never guess at a result that has not come in.";

/** What the model is told when its Subagent request or Background Call is refused. */
export function refusal(error: unknown) {
	if (error instanceof BudgetExceeded)
		return new Error(
			`Since the user's last message at most ${error.max} subagents and background calls may be started, or subagents continued, and ${error.used} have been: do the rest of the work yourself.`,
		);
	if (error instanceof NoSuchSubagent || error instanceof NoSuchTemplate)
		return new Error(error.message);
	return error;
}

/**
 * The Tools an Agent delegates tasks to Subagents with: start them, message (or continue) them, stop them.
 * Each Subagent works in the background, past the parent's Run; it hands back its result as a Notification that wakes the parent.
 */
export function subagentTools(
	config: Pick<RunConfig, "agents" | "sandboxProvider" | "models">,
	subagents: NonNullable<RunHandle["subagents"]>,
	/** The trace context of the Tool call's span, by call id. */
	trace: (toolCallId: string) => TraceCarrier | undefined = () => undefined,
) {
	const templates = config.agents
		.map(
			(a) =>
				`- ${a.id} (${a.name}${a.model ? `, runs on ${a.model}` : ""}): ${a.description}`,
		)
		.join("\n");
	// a choice only when there is one to make
	const models =
		config.models.length > 1
			? `\n\nModels you may name for a task, by id:\n${config.models.map((m) => `- ${modelRef(m)} (${m.name})`).join("\n")}`
			: "";
	// only a Sandbox gives them files to share; promising them without one sends subagents off to write files nobody can
	const handover = config.sandboxProvider
		? " They share your sandbox: files you leave under /workspace are theirs to read, and theirs yours. Each works in a folder of its own under /workspace/subagents/ and names in its answer the files it left you; give it absolute paths for anything it should read or write elsewhere."
		: "";
	// a refusal goes to the model as the Tool's error
	const refused = (error: unknown): never => {
		throw refusal(error);
	};

	// one task per call: models start several by calling it several times in one step
	const spawn = tool({
		name: "subagent",
		label: "Subagent",
		description: `Start a subagent on a task. It works in the background from a blank context, so you can keep working; to start several in parallel, call this tool once per task in the same step.${handover} Use subagents for self-contained work such as research. The brief must contain everything the subagent needs, including the role it should take. Optionally pick a template by id; without one a general worker does the task. It runs on the Model and thinking level you name, else its template's, else yours. ${NOTIFIED}\n\nTemplates:\n${templates}${models}`,
		parameters: obj({
			title: str({
				description: "The task in 3 to 7 words, shown to the user",
			}),
			brief: str({
				description: "The complete task, with all needed context",
			}),
			template: opt(str({ description: "A template id from the list" })),
			model: opt(str({ description: "A Model id from the list" })),
			thinking: opt(union(thinkingLevel.options.map((l) => lit(l)))),
		}),
		execute: async (toolCallId, task) => {
			const [number] = await subagents
				.start(toolCallId, [task], trace(toolCallId))
				.catch(refused);
			return {
				content: text(`Started subagent ${number}: ${task.title}.`),
				details: { numbers: [number] },
			};
		},
	});

	const message = tool({
		name: "subagent_message",
		label: "Message subagent",
		description: `Send a subagent more instructions or context. A running one reads them after its current step; a finished one continues where it left off, and notifies you again when done.`,
		parameters: obj({
			number: int({ minimum: 1 }),
			message: str(),
		}),
		execute: async (toolCallId, { number, message }) => {
			const { continued } = await subagents
				.message(number, message, trace(toolCallId))
				.catch(refused);
			return {
				content: text(continued ? `Subagent ${number} continues.` : "Sent."),
				details: undefined,
			};
		},
	});

	const stop = tool({
		name: "subagent_stop",
		label: "Stop subagents",
		description:
			"Stop subagents you no longer need. Each one stopped notifies you with what it had produced.",
		parameters: obj({
			numbers: arr(int({ minimum: 1 }), {
				description: "Subagent numbers, as the subagent Tool returned them",
			}),
		}),
		execute: async (_id, { numbers }) => {
			const stopped = await subagents.stop(numbers).catch(refused);
			return {
				content: text(
					stopped.length
						? `Stopping subagent${stopped.length > 1 ? "s" : ""} ${stopped.join(", ")}.`
						: "None of them was running.",
				),
				details: { numbers: stopped },
			};
		},
	});

	return [spawn, message, stop];
}
