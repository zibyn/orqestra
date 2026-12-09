import { MAX_UPLOAD_BYTES } from "@orqestra/conversations/shared";
import { invokedSkill } from "@orqestra/skills/shared";
import { useQuery } from "@tanstack/react-query";
import { getRouteApi } from "@tanstack/react-router";
import { ChevronDownIcon, FileIcon, PlusIcon, XIcon } from "lucide-react";
import { useRef, useState } from "react";
import {
	PromptInput,
	PromptInputFooter,
	PromptInputHeader,
	PromptInputMenu,
	PromptInputSubmit,
	PromptInputTextarea,
} from "#/components/ai-elements/prompt-input";
import { Alert, AlertDescription } from "#/components/ui/alert";
import {
	Attachment,
	AttachmentAction,
	AttachmentActions,
	AttachmentContent,
	AttachmentMedia,
	AttachmentTitle,
} from "#/components/ui/attachment";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuTrigger,
} from "#/components/ui/dropdown-menu";
import { InputGroupButton } from "#/components/ui/input-group";
import { type Api, api, ok } from "#/lib/api";
import { tooLarge, UploadError } from "#/lib/uploads";
import { resetDate } from "#/lib/usage";
import { m } from "#/paraglide/messages";
import { getLocale } from "#/paraglide/runtime";

export type AgentOption = NonNullable<
	Awaited<ReturnType<Api["api"]["agent-options"]["get"]>>["data"]
>[number];
type ModelOptions = NonNullable<
	Awaited<ReturnType<Api["api"]["model-options"]["get"]>>["data"]
>;
type Level = ModelOptions["models"][number]["thinking"]["default"];

const app = getRouteApi("/_app");

/** The picked Model, else the default one, else the first: every Agent offers every enabled Model. */
export const pickModel = (options: ModelOptions, ref?: string) =>
	options.models.find((x) => x.ref === ref) ??
	options.models.find((x) => x.ref === options.defaultModel) ??
	options.models[0];
export type Choice = { model?: string; thinking?: Level };

export const levelLabels: Record<Level, () => string> = {
	off: m.thinking_off,
	minimal: m.thinking_minimal,
	low: m.thinking_low,
	medium: m.thinking_medium,
	high: m.thinking_high,
	xhigh: m.thinking_xhigh,
	max: m.thinking_max,
};

/**
 * Message input with the Model and thinking pickers (a picker with one option is hidden), the Agent's name when `manyAgents`,
 * and its Tools when it has any.
 * Attachments are picked here; `onSend` uploads them.
 */
export function Composer({
	agents,
	agentId,
	manyAgents,
	initial,
	running,
	onSend,
	onStop,
}: {
	agents: AgentOption[];
	agentId: string;
	/** Names the Conversation's Agent when Users had more than one to pick; it is picked when the Conversation starts, not here. */
	manyAgents?: boolean;
	/** Last message's pick; a Model no longer enabled falls back to the default one. */
	initial?: Choice;
	running: boolean;
	onSend: (
		message: Required<Choice> & { text: string; files: File[] },
	) => Promise<unknown>;
	onStop: () => void;
}) {
	const [text, setText] = useState("");
	const [files, setFiles] = useState<File[]>([]);
	const picker = useRef<HTMLInputElement>(null);
	const [picked, setPicked] = useState<Choice>(initial ?? {});
	const [error, setError] = useState("");
	const [sending, setSending] = useState(false);
	// the api refuses to send once it is used up; this only says so beforehand
	const spending = useQuery({
		queryKey: ["spending-limit"],
		queryFn: () => ok(api().api["spending-limit"].get()),
	});
	const usedUp = spending.data?.status?.reached
		? spending.data.status
		: undefined;
	const agent = agents.find((a) => a.id === agentId) ?? agents[0];
	const { models: options } = app.useLoaderData();
	const model = pickModel(options, picked.model);
	const thinking =
		picked.thinking && model.thinking.allowed.includes(picked.thinking)
			? picked.thinking
			: model.thinking.default;
	// `/` then the start of `skill:name`, before any space, lists the Skills it matches
	const typed = /^\/(\S*)$/.exec(text)?.[1];
	const matches =
		typed === undefined
			? []
			: agent.skills.filter((s) => `skill:${s.name}`.startsWith(typed));
	const [active, setActive] = useState(0);
	const highlighted = matches[Math.min(active, matches.length - 1)];
	const pick = (name: string) => setText(`/skill:${name} `);

	return (
		<div className="mx-auto w-full max-w-3xl px-4 pb-4">
			{usedUp && (
				<Alert variant="destructive" className="mb-2">
					<AlertDescription>
						{m.spending_limit_reached_banner({
							date: resetDate(usedUp, getLocale()),
						})}
					</AlertDescription>
				</Alert>
			)}
			<PromptInput
				onSubmit={async (e) => {
					e.preventDefault();
					// sent while running, it waits in the inbox for the next step boundary
					if (!text.trim() || sending || usedUp) return;
					// pi would refuse it as sent; say why here instead
					const skill = invokedSkill(text);
					if (skill && !agent.skills.some((s) => s.name === skill.name)) {
						setError(m.skill_not_usable({ name: skill.name }));
						return;
					}
					setSending(true);
					setError("");
					try {
						await onSend({ text, model: model.ref, thinking, files });
						setText("");
						setFiles([]);
					} catch (e) {
						setError(e instanceof UploadError ? e.message : m.request_failed());
						// refused maybe for the limit, used up since it was last read
						void spending.refetch();
					} finally {
						setSending(false);
					}
				}}
			>
				{highlighted && (
					<PromptInputHeader
						id="composer-skills"
						role="listbox"
						aria-label={m.composer_skills()}
						className="flex-col items-stretch gap-0 border-b px-1 py-1"
					>
						{matches.map((s) => (
							<button
								key={s.name}
								id={`composer-skill-${s.name}`}
								type="button"
								role="option"
								aria-selected={s === highlighted}
								tabIndex={-1}
								className="flex flex-col items-start rounded-md px-2 py-1.5 text-left font-normal text-foreground aria-selected:bg-accent"
								onMouseDown={(e) => e.preventDefault()}
								onClick={() => pick(s.name)}
							>
								<span className="font-medium">/skill:{s.name}</span>
								<span className="line-clamp-1 text-muted-foreground text-xs">
									{s.description}
								</span>
							</button>
						))}
					</PromptInputHeader>
				)}
				<PromptInputTextarea
					aria-label={m.composer_placeholder()}
					placeholder={m.composer_placeholder()}
					value={text}
					role={highlighted ? "combobox" : undefined}
					aria-expanded={highlighted ? true : undefined}
					aria-controls={highlighted ? "composer-skills" : undefined}
					aria-activedescendant={
						highlighted ? `composer-skill-${highlighted.name}` : undefined
					}
					onChange={(e) => {
						setText(e.target.value);
						setActive(0);
					}}
					onKeyDown={(e) => {
						if (!highlighted || e.nativeEvent.isComposing) return;
						const i = matches.indexOf(highlighted);
						if (e.key === "ArrowDown" || e.key === "ArrowUp") {
							e.preventDefault();
							const step = e.key === "ArrowDown" ? 1 : -1;
							setActive((i + step + matches.length) % matches.length);
						} else if (e.key === "Enter" || e.key === "Tab") {
							// picks the Skill instead of sending
							e.preventDefault();
							pick(highlighted.name);
						}
					}}
				/>
				{files.length > 0 && (
					<PromptInputHeader aria-label={m.attachments()} role="list">
						{files.map((file, i) => (
							<Attachment
								// biome-ignore lint/suspicious/noArrayIndexKey: two picks of one file share every other key
								key={i}
								size="sm"
								role="listitem"
								className="max-w-56"
							>
								<AttachmentMedia>
									<FileIcon />
								</AttachmentMedia>
								<AttachmentContent>
									<AttachmentTitle>{file.name}</AttachmentTitle>
								</AttachmentContent>
								<AttachmentActions>
									<AttachmentAction
										aria-label={m.remove_attachment({ name: file.name })}
										onClick={() => setFiles(files.filter((f) => f !== file))}
									>
										<XIcon />
									</AttachmentAction>
								</AttachmentActions>
							</Attachment>
						))}
					</PromptInputHeader>
				)}
				<PromptInputFooter>
					<input
						ref={picker}
						type="file"
						multiple
						hidden
						onChange={(e) => {
							const picked = [...(e.target.files ?? [])];
							e.target.value = "";
							const big = picked.find((f) => f.size > MAX_UPLOAD_BYTES);
							setError(big ? tooLarge(big) : "");
							setFiles([
								...files,
								...picked.filter((f) => f.size <= MAX_UPLOAD_BYTES),
							]);
						}}
					/>
					<InputGroupButton
						size="icon-sm"
						variant="outline"
						className="rounded-full"
						aria-label={m.attach_files()}
						onClick={() => picker.current?.click()}
					>
						<PlusIcon />
					</InputGroupButton>
					{(manyAgents || agent.tools.length > 0) && (
						<DropdownMenu>
							<DropdownMenuTrigger
								render={
									<InputGroupButton
										size="sm"
										variant="ghost"
										className="max-w-56 text-muted-foreground"
										aria-label={
											manyAgents
												? `${agent.name}: ${m.agent_tools()}`
												: m.agent_tools()
										}
									/>
								}
							>
								{manyAgents ? (
									<span className="truncate">{agent.name}</span>
								) : (
									<span>{m.agent_tools()}</span>
								)}
								<ChevronDownIcon />
							</DropdownMenuTrigger>
							<DropdownMenuContent
								align="start"
								side="top"
								className="w-auto min-w-40"
							>
								<DropdownMenuGroup>
									<DropdownMenuLabel>{m.agent_tools()}</DropdownMenuLabel>
									{agent.tools.length ? (
										agent.tools.map((tool, i) => (
											// biome-ignore lint/suspicious/noArrayIndexKey: MCP Server names can collide
											<DropdownMenuItem key={`${tool}-${i}`} disabled>
												{tool}
											</DropdownMenuItem>
										))
									) : (
										<DropdownMenuItem disabled>{m.none()}</DropdownMenuItem>
									)}
								</DropdownMenuGroup>
							</DropdownMenuContent>
						</DropdownMenu>
					)}
					{/* the message's own picks sit by Send */}
					<div className="ml-auto flex items-center gap-1">
						{options.models.length > 1 && (
							<PromptInputMenu
								label={m.agent_models()}
								value={model.ref}
								onChange={(ref) => setPicked({ ...picked, model: ref })}
								items={options.models.map((x) => ({
									value: x.ref,
									label: x.name,
								}))}
							/>
						)}
						{model.thinking.allowed.length > 1 && (
							<PromptInputMenu
								label={m.thinking_level()}
								showLabel
								value={thinking}
								onChange={(level) =>
									setPicked({ ...picked, thinking: level as Level })
								}
								items={model.thinking.allowed.map((l) => ({
									value: l,
									label: levelLabels[l](),
								}))}
							/>
						)}
						<PromptInputSubmit
							running={running}
							onStop={onStop}
							disabled={!text.trim() || !!usedUp}
							busy={sending}
						/>
					</div>
				</PromptInputFooter>
			</PromptInput>
			{error && <p className="mt-2 text-sm text-destructive">{error}</p>}
		</div>
	);
}
