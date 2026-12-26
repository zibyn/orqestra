import {
	Agent,
	type AgentMessage,
	type AgentTool,
} from "@earendil-works/pi-agent-core";
import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import {
	NOOP_TELEMETRY_CONTEXT,
	type SpanAttributes,
	type TelemetryContext,
	type TelemetrySpan,
} from "@earendil-works/pi-telemetry";
import { effectiveToolScope } from "@orqestra/agents";
import {
	type MemoryMessage,
	type RunConfig,
	type RunHandle,
	RunTimedOut,
	SpendingLimitReached,
	type TraceCarrier,
} from "@orqestra/conversations";
import type { ToolGovernor } from "@orqestra/integrations/governor";
import { failureReason, type McpTool } from "@orqestra/mcp";
import { inputContent, outputContent } from "../tracing.ts";
import { prepareContext } from "./compaction.ts";
import { type IssueCollaboration, issueTools } from "./issue.ts";
import {
	convertToLlm,
	lastMemory,
	memoryInstructions,
	memoryMessage,
	recallTool,
} from "./memory.ts";
import {
	type SessionGitResolver,
	sandboxTools,
	skillsPrompt,
	workdir,
} from "./sandbox.ts";
import { workspaceThreadPrompt } from "./thread.ts";
import { generateTitle } from "./title.ts";
import type { openToolbox } from "./toolbox.ts";
import {
	backgrounded,
	draftTool,
	loadSkillTool,
	personalScriptsPrompt,
	personalSkillsPrompt,
	previousReportPrompt,
	questionTool,
	quietTool,
	refusal,
	relay,
	runSkillScriptTool,
	STEP_LIMIT,
	subagentTools,
	timerTools,
} from "./tools.ts";
import {
	issueDeliverTool,
	recordRunEnded,
	recordRunStarted,
	workspaceBriefTool,
	workspacePrompt,
} from "./workspace.ts";

/** What the runtime has besides its RunHandle, which it reaches Models, the Sandbox, Skill files, Attachments and Connections through. */
export type RuntimeDeps = {
	/** Subagent templates and the Models they may run on, the services for the Tools, and the Skills with the Sandbox Provider. */
	config: Pick<
		RunConfig,
		| "agents"
		| "models"
		| "tools"
		| "mcpServers"
		| "skills"
		| "sandboxProvider"
		| "limits"
	>;
	openToolbox: typeof openToolbox;
	/** The Issue collaboration operations a Workspace Agent's Tools reach; none disables the Issue Tools. */
	issueOps?: IssueCollaboration;
	/** Paces every external Tool call by its Provider; calls go ungoverned without one. */
	governor?: ToolGovernor;
	/** Mints a shared Integration Session's scoped App Git credential; tests inject one. */
	sessionGit?: SessionGitResolver;
	/** Where the Run's spans go; nowhere by default. */
	telemetry?: TelemetryContext;
	/** The spans also carry what was said: messages, Memory, Tool arguments and results, error text. */
	captureContent?: boolean;
};

/** Whose a span is: on every span of the Run, never a name, an email or a title. */
const runAttributes = (run: RunHandle): SpanAttributes => ({
	"user.id": run.userId,
	"gen_ai.agent.id": run.turn.agent.id,
	"gen_ai.conversation.id": run.conversationId,
	"orqestra.conversation.root_id": run.rootConversationId,
	"orqestra.scheduled_task.id": run.scheduledTaskId,
	"orqestra.firing.id": run.firingId,
});

/** `span`, its children starting with `attributes` too. */
const withAttributes = (
	span: TelemetrySpan,
	attributes: SpanAttributes,
): TelemetrySpan => ({
	metrics: span.metrics,
	propagation: span.propagation,
	startSpan: (options, callback) =>
		span.startSpan(
			{ ...options, attributes: { ...attributes, ...options.attributes } },
			callback,
		),
	addLink: (link) => span.addLink(link),
	addEvent: (name, attributes) => span.addEvent(name, attributes),
	setAttributes: (attributes) => span.setAttributes(attributes),
	setStatus: (status) => span.setStatus(status),
});

/**
 * `tool`, each call a span of its own under `span`: the Tool's name, its call id and whether it failed, its
 * arguments, result and error text only with `captureContent`. A throw is `timeout`, `authentication`, `unavailable`
 * (the service never answered) or `_OTHER`; a result that is an error, MCP's `isError` included, is `tool_error`; a call
 * cancelled with its Run is no error. While a call runs, `carriers` holds its span's trace context by call id, for the
 * work it sets going.
 */
const traceToolCalls =
	(
		span: TelemetrySpan,
		captureContent: boolean,
		carriers: Map<string, TraceCarrier>,
	) =>
	(tool: AgentTool | McpTool): AgentTool => ({
		...tool,
		execute: (toolCallId, params, signal, ...rest) =>
			span.startSpan(
				{
					name: `execute_tool ${tool.name}`,
					attributes: {
						"gen_ai.operation.name": "execute_tool",
						"gen_ai.tool.name": tool.name,
						"gen_ai.tool.call.id": toolCallId,
						"orqestra.mcp_server.id":
							"mcpServerId" in tool ? tool.mcpServerId : undefined,
					},
				},
				async (toolSpan) => {
					if (captureContent)
						toolSpan.setAttributes({
							"gen_ai.tool.call.arguments": JSON.stringify(params),
						});
					const carrier = toolSpan.propagation?.inject(toolSpan);
					if (carrier) carriers.set(toolCallId, carrier);
					const result = await tool
						.execute(toolCallId, params, signal, ...rest)
						.finally(() => carriers.delete(toolCallId))
						.catch((error) => {
							toolSpan.setStatus(
								signal?.aborted
									? { status: "ok" }
									: {
											status: "error",
											error: {
												name: TOOL_FAILURES[failureReason(error)],
												message: captureContent ? errorText(error) : "",
											},
										},
							);
							throw error;
						});
					if (captureContent)
						toolSpan.setAttributes({
							"gen_ai.tool.call.result": JSON.stringify(result.content),
						});
					if (result.isError)
						toolSpan.setStatus({
							status: "error",
							error: { name: "tool_error", message: "" },
						});
					return result;
				},
			),
	});

const TOOL_FAILURES = {
	timeout: "timeout",
	auth: "authentication",
	unreachable: "unavailable",
	failed: "_OTHER",
} as const;

const errorText = (error: unknown) =>
	error instanceof Error ? error.message : String(error);

/** What a Run is for, on its span and its Tool calls'. */
const runPurpose = (run: RunHandle) =>
	run.isSubagent ? "subagent" : run.firingId === undefined ? "turn" : "firing";

/** The Runs' spans not ended yet: each stays open for its Run's title, which the Run's handler does not wait for. */
const open = new Set<Promise<void>>();

/** Resolves once the spans open now have ended: the titles under way are set or given up. */
export const titlesSettled = () => Promise.all(open);

/**
 * Replies to one Run, step by step, until no input is left: the Agent loop, compaction and the title.
 * Resolves once the Run has replied, before its title. A failed reply throws, and the Run fails.
 */
export function runAgent(
	run: RunHandle,
	{
		telemetry = NOOP_TELEMETRY_CONTEXT,
		captureContent = false,
		...deps
	}: RuntimeDeps,
) {
	const attributes = {
		...runAttributes(run),
		"orqestra.purpose": runPurpose(run),
	};
	const { propagation } = telemetry;
	// a Subagent's first Run goes under the Tool call that started it; a woken one is a root, linked to what woke it
	const parent =
		run.trace.parent && propagation
			? propagation.extract(run.trace.parent)
			: telemetry;
	let replied!: () => void;
	const done = new Promise<void>((resolve) => {
		replied = resolve;
	});
	const traced = parent.startSpan(
		{
			name: "invoke_agent",
			attributes: {
				...attributes,
				"orqestra.run.unattended": run.unattended,
				"orqestra.run.subagent": run.isSubagent,
			},
			links: propagation
				? run.trace.links.map((c) => ({ context: propagation.extract(c) }))
				: [],
		},
		(span) =>
			reply(run, {
				...deps,
				replied,
				span,
				attributes,
				captureContent,
				// every Model request of the Run is a child of its span, saying what it is for
				streamSimple: (purpose): ReturnType<RunHandle["streamSimple"]> => {
					const streamSimple = run.streamSimple(purpose);
					const telemetry = withAttributes(span, {
						...attributes,
						"orqestra.purpose": purpose,
					});
					return (model, context, options) => {
						if (!captureContent)
							return streamSimple(model, context, { ...options, telemetry });
						// pi records no content: the request span gets its input here and its answer once the stream ends
						const request = withAttributes(telemetry, inputContent(context));
						const stream = streamSimple(model, context, {
							...options,
							telemetry: {
								...request,
								startSpan: (o, callback) =>
									request.startSpan(o, async (requestSpan) => {
										const value = await callback(requestSpan);
										requestSpan.setAttributes({
											"gen_ai.output.messages": outputContent(
												await (await stream).result(),
											),
										});
										return value;
									}),
							},
						});
						return stream;
					};
				},
			}),
	);
	// a failed reply fails the handler instead
	const ended = traced
		.catch(() => {})
		.then(() => {
			open.delete(ended);
		});
	open.add(ended);
	return Promise.race([traced, done]);
}

async function reply(
	run: RunHandle,
	{
		config,
		streamSimple,
		openToolbox,
		issueOps,
		governor,
		sessionGit,
		replied,
		span,
		attributes,
		captureContent = false,
	}: Omit<RuntimeDeps, "telemetry"> & {
		/** The Run's metered Model requests, each a child of its span. */
		streamSimple: RunHandle["streamSimple"];
		/** Lets the Run's handler return before the title. */
		replied: () => void;
		span: TelemetrySpan;
		/** Whose the Run is and what for, on each of its Tool calls too. */
		attributes: SpanAttributes;
	},
) {
	const { conversationId, turn, signal } = run;
	const sub = run.isSubagent;
	let steps = 0;
	// why the Run failed, for its span: a closed set, never the error's text
	let failure = "_OTHER";
	const rows = run.transcript.messages;
	const last = rows.at(-1) as (typeof rows)[number];
	// the trace context of each Tool call under way, handed to the Subagents it starts or continues
	const carriers = new Map<string, TraceCarrier>();
	// MCP Servers are connected for this Run only, so changes on the server side show up in the next one
	const background = run.backgroundCalls;
	// a shared Integration Session acts as the app: no per-User OAuth MCP Servers, only shared-auth ones and built-ins
	const shared = run.integration?.shared === true;
	// the Run's evaluated usable items, chosen after its identity and scenario were fixed
	const toolScope = run.toolScope ?? effectiveToolScope(config, turn.agent);
	const personalMcp =
		run.personalTools &&
		run.scenario === "personal" &&
		turn.agent.toolPolicy.personal
			? run.personalMcp
			: undefined;
	const toolbox = await openToolbox(config, toolScope.tools, {
		signal,
		governor,
		personalMcp,
		// a Subagent's and a Firing's Conversation are their top-level Conversation's User's
		...(shared ? {} : { userId: run.userId, connections: run.connections }),
		backgroundCall:
			background &&
			(async (call) =>
				backgrounded(
					await background
						.start(call, carriers.get(call.toolCallId))
						.catch((error) => {
							throw refusal(error);
						}),
				)),
		files: {
			store: run.store,
			attachment: (name) => run.attachment(name),
			// beside the Attachment's copy, so the Agent can search the whole document with bash
			toSandbox:
				config.sandboxProvider &&
				(async (path, markdown) => {
					const { id, client } = await run.sandbox();
					await client.writeFile(id, path, new TextEncoder().encode(markdown), {
						signal,
					});
				}),
		},
	});
	// no Sandbox or Sandbox Tools without a Sandbox Provider; no Skill list without an available Skill
	const skills = toolScope.skills;
	// personal Skills are never written into the shared Sandbox: they are offered as summaries and loaded on demand
	const personal =
		run.personalSkills &&
		run.scenario === "personal" &&
		run.personalTools &&
		turn.agent.toolPolicy.personal &&
		config.sandboxProvider
			? run.personalSkills
			: undefined;
	const scriptsAvailable = !!personal?.runScript;
	// Orrery Secrets the Sandbox Tools wrote for this Run, deleted when it ends
	const cleanups: (() => Promise<void>)[] = [];
	const sandbox = config.sandboxProvider
		? sandboxTools(run, skills, {
				mcpServers: config.mcpServers,
				sessionGit,
				onCleanup: (cleanup) => cleanups.push(cleanup),
			})
		: [];
	// a Subagent only reads; none when the User turned memory off
	const memory = run.memory;
	// only the top-level Agent may change the Brief, and only while its User may write the Workspace
	const workspace = run.workspace;
	try {
		// the Run's start and end belong to the Thread's Activity; a failure to write it does not fail the reply
		await recordRunStarted(run).catch((error) =>
			console.error("could not record the Run's start", error),
		);
		const { messages, compaction } = await prepareContext(
			run.transcript,
			turn.model,
			{
				reserveTokens: config.limits.compactionReserveTokens,
				keepRecentTokens: config.limits.compactionKeepRecentTokens,
			},
			{ streamFn: streamSimple("compaction"), signal },
		);
		if (compaction)
			await run.compacted(
				compaction.summary,
				compaction.firstKeptId,
				compaction.tokensBefore,
			);
		// the Memory goes into the Conversation, not the system prompt, so a write elsewhere leaves the prompt's cache alone: a snapshot
		// when the context holds none (the first Run, or compaction cut it off), then only what changed since, after each new input:
		// the input is saved as it arrives, so the database holds the context in the order the model saw it.
		// A Memory Service that cannot be reached, or does not answer in time, leaves the Run without memory, as an unavailable MCP Server
		// leaves it without its Tools
		let latest = lastMemory(messages);
		const [memoryTools, first] = memory
			? await Promise.all([
					memory.tools(signal),
					memoryMessage(memory, latest, signal),
				]).catch((error) => {
					console.error(
						"The Memory Service is unavailable for this Run",
						error,
					);
					return [];
				})
			: [];
		// saved with the reply that follows, so a Run that never replied leaves its input last, to be replied to again
		const unsaved: MemoryMessage[] = [];
		const shown = (m: MemoryMessage | undefined) => {
			if (!m) return [];
			latest = m;
			unsaved.push(m);
			return [m];
		};
		// what changed since the Run's latest Memory message; nothing when the service fails meanwhile
		const changes = async () =>
			memory && memoryTools
				? shown(
						await memoryMessage(memory, latest, signal).catch((error) => {
							console.error("The Memory Service failed this Run", error);
							return undefined;
						}),
					)
				: [];
		// a Subagent at the deepest level gets no Subagent Tools; an Unattended Run, a Subagent's of an Unattended tree included,
		// gets a step limit whose last request goes without Tools, so it answers with what it has rather than stopping mid-search
		const maxSteps = run.unattended
			? config.limits.unattendedMaxSteps
			: Number.POSITIVE_INFINITY;
		// what a step's request threw, such as SpendingLimitReached, which pi turns into a failed reply
		const step = streamSimple("step");
		let refused: unknown;
		// only the top-level Agent asks the User; the step that asked ends the Run
		const question = questionTool();
		// only an Unattended top-level Run may end without a report: nobody asked it anything
		const quiet = run.unattended && !sub ? quietTool() : undefined;
		// an Issue's own Agent is told its Conversation and, when linked, its Issue
		const threadBlock = await workspaceThreadPrompt(run);
		// an Integration posts the Agent's final answer as the app itself: the Agent must not post replies into that thread, for every Integration
		const integrationBlock = run.integration
			? "\n\nThis Conversation is an Integration session: Orqestra posts your final answer back into the Integration's thread as the app itself, so write your reply as your final answer. Do not post replies or messages into that thread yourself with any tool; use tools for the work itself, such as repository or pull request operations."
			: "";
		// its Issue Tools go only to that top-level Agent, and only as far as its Member role allows
		const context =
			run.workspace && run.agentMember && !run.isSubagent && issueOps
				? {
						workspaceId: run.workspace.id,
						agentId: run.agentMember.id,
						role: run.agentMember.role,
						conversationId: run.conversationId,
					}
				: undefined;
		const agentTools =
			context && issueOps ? issueTools(context, issueOps, run.issue?.id) : [];
		// the Brief is the Agent's to change only as far as its own role allows; a Viewer gets no Brief Tool
		const brief =
			workspace &&
			!sub &&
			(run.agentMember
				? run.agentMember.role !== "viewer"
				: workspace.canWrite);
		const agent = new Agent({
			initialState: {
				systemPrompt:
					turn.agent.instructions +
					skillsPrompt(skills) +
					personalSkillsPrompt(personal?.candidates ?? [], scriptsAvailable) +
					(personal?.explicit.length && !personal.candidates.length
						? personalScriptsPrompt(scriptsAvailable)
						: "") +
					(memoryTools ? memoryInstructions(sub) : "") +
					previousReportPrompt(run.previousReport) +
					(run.workspace
						? workspacePrompt(run.workspace.name, run.workspace.brief, {
								guidance: run.workspace.guidance,
								...(run.issue ? { workdir: workdir(run), subagent: sub } : {}),
							})
						: "") +
					threadBlock +
					integrationBlock,
				model: turn.model,
				thinkingLevel: turn.thinking,
				// every Tool call is a child of the Run's span
				tools: [
					...toolbox.tools,
					...sandbox,
					...(personal &&
					(personal.candidates.length || personal.explicit.length)
						? [loadSkillTool(personal)]
						: []),
					...(personal &&
					scriptsAvailable &&
					(personal.candidates.length || personal.explicit.length)
						? [runSkillScriptTool(personal)]
						: []),
					...(memoryTools ? [...memoryTools, recallTool(run.recall)] : []),
					...(brief ? [workspaceBriefTool(workspace)] : []),
					...agentTools,
					...(context && run.issue && context.role !== "viewer"
						? [issueDeliverTool(run)]
						: []),
					...(run.subagents
						? subagentTools(config, run.subagents, (id) => carriers.get(id))
						: []),
					...(sub ? [] : [question.tool, draftTool(config.limits)]),
					...(quiet ? [quiet.tool] : []),
					...(run.timer ? timerTools(run.timer) : []),
				].map(
					traceToolCalls(
						withAttributes(span, attributes),
						captureContent,
						carriers,
					),
				),
				messages: [...messages, ...shown(first)],
			},
			convertToLlm,
			streamFn: async (...request) => {
				try {
					return await step(...request);
				} catch (error) {
					refused = error;
					throw error;
				}
			},
			sessionId: conversationId,
			finishTurn: () =>
				++steps >= maxSteps || question.asked || quiet?.ended
					? { action: "end" }
					: undefined,
			// inputs that arrived during a step go to the model right after it
			prepareNextTurnWithContext: async ({ context }) => {
				const delivered = await run.deliver();
				const messages: AgentMessage[] = delivered.length
					? [...delivered, ...(await changes())]
					: [];
				if (steps === maxSteps - 1)
					return {
						context: { ...context, tools: [] },
						messages: [
							...messages,
							{ role: "user", content: STEP_LIMIT, timestamp: Date.now() },
						],
					};
				return messages.length ? { messages } : undefined;
			},
		});
		agent.subscribe(async (event) => {
			await relay(event, run.stream);
			if (event.type !== "message_end") return;
			const { role } = event.message;
			if (role !== "toolResult" && role !== "assistant") return;
			// finished and stopped replies are saved (a stopped one keeps what was generated), and so are Tool results;
			// failed replies are not, the turn is retried instead, dropping everything after the user message
			if (role === "toolResult" || event.message.stopReason !== "error") {
				for (const m of unsaved.splice(0)) await run.save(m);
				await run.save(event.message);
			}
		});

		// how the Run ended; what a Subagent hands back is read from its saved replies
		const ended = () => ({
			// out of time is no stop of the User's: what it has is a partial result
			outcome: signal.aborted
				? signal.reason instanceof RunTimedOut
					? ("partial" as const)
					: ("stopped" as const)
				: steps >= maxSteps
					? ("partial" as const)
					: ("completed" as const),
		});

		signal.throwIfAborted(); // stopped before the reply began
		signal.addEventListener("abort", () => agent.abort());
		let next: AgentMessage[] = [];
		for (;;) {
			await (next.length ? agent.prompt(next) : agent.continue());
			const answer = agent.state.messages.at(-1) as AssistantMessage;
			// fails the job so the reason (e.g. an unreadable API key) is logged; the Run is then marked failed
			if (answer.stopReason === "error") {
				if (!(refused instanceof SpendingLimitReached))
					failure = "model_request_failed";
				throw refused ?? new Error(answer.errorMessage ?? "The reply failed");
			}
			const inputs = await run.finish(
				sub || run.unattended ? ended() : undefined,
				{ question: question.asked, quiet: quiet?.ended },
			);
			if (!inputs.length) break;
			next = [...inputs, ...(await changes())];
			question.reset();
			quiet?.reset();
		}
		span.setAttributes({ "orqestra.run.outcome": ended().outcome });
		await recordRunEnded(run, ended().outcome, {
			question: question.asked,
		}).catch((error) => console.error("could not record the Run's end", error));
		if (sub) return;
		// a Question leaves its Tool result last
		const answer = (agent.state.messages as Message[])
			.filter((m): m is AssistantMessage => m.role === "assistant")
			.at(-1) as AssistantMessage;

		// titled after any Turn while it has no title, stopped ones included, so one the Spending Limit put off comes later;
		// an Issue execution transcript stays untitled: its instructions and replies are private to its Sponsor
		// the Run is over already, so its job and worker slot go now, and only its span waits
		if (!run.titled && !run.issue) {
			replied();
			await generateTitle(
				last.message as Message,
				answer,
				turn.defaultModel,
				streamSimple("title"),
			)
				.then(async (title) => {
					if (title) await run.setTitle(title);
				})
				.catch((error) => {
					// skipped this time: the next Turn tries again
					if (!(error instanceof SpendingLimitReached))
						console.error("title generation failed", error);
				});
		}
	} catch (error) {
		// a stopped or timed-out Run is no error, though it throws; neither changes a Status
		const outcome = signal.aborted
			? signal.reason instanceof RunTimedOut
				? "partial"
				: "stopped"
			: "failed";
		await recordRunEnded(run, outcome).catch((writeError) =>
			console.error("could not record the Run's end", writeError),
		);
		if (signal.aborted) {
			span.setAttributes({
				"orqestra.run.outcome":
					signal.reason instanceof RunTimedOut ? "partial" : "stopped",
			});
			span.setStatus({ status: "ok" });
		} else {
			span.setAttributes({ "orqestra.run.outcome": "failed" });
			span.setStatus({
				status: "error",
				error: {
					name:
						error instanceof SpendingLimitReached
							? "spending_limit_reached"
							: failure,
					message: captureContent ? errorText(error) : "",
				},
			});
		}
		throw error;
	} finally {
		span.setAttributes({ "orqestra.run.steps": steps });
		await Promise.all([
			toolbox.close(),
			memory?.close(),
			...cleanups.map((cleanup) => cleanup()),
		]);
	}
}
