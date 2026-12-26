import { MAX_UPLOAD_BYTES } from "@orqestra/conversations/shared";
import { invokedSkill } from "@orqestra/skills/shared";
import { useQuery } from "@tanstack/react-query";
import { getRouteApi, Link } from "@tanstack/react-router";
import {
	BookmarkIcon,
	FileIcon,
	PlusIcon,
	WrenchIcon,
	XIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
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
	Command,
	CommandGroup,
	CommandItem,
	CommandList,
} from "#/components/ui/command";
import {
	DropdownMenu,
	DropdownMenuCheckboxItem,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "#/components/ui/dropdown-menu";
import { InputGroupButton } from "#/components/ui/input-group";
import {
	Popover,
	PopoverContent,
	PopoverHeader,
	PopoverTitle,
	PopoverTrigger,
} from "#/components/ui/popover";
import { type ToolPreview, useToolPreview } from "#/hooks/use-tool-preview";
import { type Api, api, ok } from "#/lib/api";
import {
	canWriteComposerDraft,
	composerDraftKey,
	switchedComposerDraft,
	writeComposerDraft,
} from "#/lib/composer-draft";
import { toolPreviewTimes } from "#/lib/tool-preview";
import { rememberToolsReturn } from "#/lib/tools-return";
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

/** The personal Files and readable Workspaces' Issues and Files a Conversation may reference. */
export type ReferenceOptions = {
	personalFiles: { id: string; name: string }[];
	workspaces: {
		id: string;
		name: string;
		issues: { id: string; title: string }[];
		files: { id: string; name: string }[];
	}[];
};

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
 * Message input with the Model and thinking pickers (a picker with one option is hidden), and the Agent's name when `manyAgents`.
 * Attachments are picked here; `onSend` uploads them.
 */
export function Composer({
	agents,
	agentId,
	conversationId,
	incognito,
	manyAgents,
	initial,
	running,
	references,
	onSend,
	onStop,
}: {
	agents: AgentOption[];
	agentId: string;
	/** The existing Conversation whose fixed Agent and scenario the preview reads; omitted for a new Conversation. */
	conversationId?: string;
	/** The Incognito choice of a new Conversation; an existing Conversation's own value is used by the server. */
	incognito?: boolean;
	/** Names the Conversation's Agent when Users had more than one to pick; it is picked when the Conversation starts, not here. */
	manyAgents?: boolean;
	/** Last message's pick; a Model no longer enabled falls back to the default one. */
	initial?: Choice;
	running: boolean;
	/** The personal Files and readable Workspaces' Issues and Files this Conversation may reference. */
	references?: ReferenceOptions;
	onSend: (
		message: Required<Choice> & {
			text: string;
			files: File[];
			skillId?: string;
			references?: { issueIds?: string[]; fileIds?: string[] };
		},
	) => Promise<unknown>;
	onStop: () => void;
}) {
	const { user } = app.useRouteContext();
	const draftKey = composerDraftKey({
		userId: user.id,
		agentId,
		conversationId,
	});
	const [text, setText] = useState("");
	const [loadedDraftKey, setLoadedDraftKey] = useState<string>();
	const [selectedSkill, setSelectedSkill] = useState<{
		id: string;
		name: string;
	}>();
	const [files, setFiles] = useState<File[]>([]);
	const [selected, setSelected] = useState<{
		issueIds: string[];
		fileIds: string[];
	}>({ issueIds: [], fileIds: [] });
	const picker = useRef<HTMLInputElement>(null);
	const textarea = useRef<HTMLTextAreaElement>(null);
	const skillList = useRef<HTMLDivElement>(null);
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
	const toolPreview = useToolPreview({
		conversationId,
		agentId: conversationId ? undefined : agentId,
		incognito,
	});
	const preview = toolPreview.data;
	const previewTimes = preview
		? toolPreviewTimes(preview, (iso) =>
				new Date(iso).toLocaleString(getLocale(), {
					dateStyle: "short",
					timeStyle: "short",
				}),
			)
		: undefined;
	// the draft survives a trip to My Tools and back; switching User or Agent loads only that draft
	useEffect(() => {
		const { loadedKey, text: saved } = switchedComposerDraft(draftKey);
		setText(saved);
		setLoadedDraftKey(loadedKey);
	}, [draftKey]);
	useEffect(() => {
		if (!canWriteComposerDraft(loadedDraftKey, draftKey)) return;
		writeComposerDraft(draftKey, text);
	}, [draftKey, text, loadedDraftKey]);
	const reasonText = (reason: string) =>
		reason === "no_sandbox"
			? m.tool_preview_no_sandbox()
			: reason === "disabled"
				? m.tool_preview_disabled()
				: reason === "needs_reconnect"
					? m.tool_preview_needs_reconnect()
					: m.tool_preview_restricted();
	const modeText = (invocation: string) =>
		invocation === "manual" ? m.tool_preview_manual() : m.tool_preview_auto();
	// `/` then the start of `skill:name`, before any space, lists the Skills it matches
	const typed = /^\/(\S*)$/.exec(text)?.[1];
	const matches =
		typed === undefined
			? []
			: (preview?.skills ?? []).filter((s) =>
					`skill:${s.name}`.startsWith(typed),
				);
	const [dismissed, setDismissed] = useState(false);
	const showSkills = matches.length > 0 && !dismissed;
	const pick = (skill: ToolPreview["skills"][number]) => {
		const next = `/skill:${skill.name} `;
		setText(next);
		setSelectedSkill({ id: skill.id, name: skill.name });
		setDismissed(false);
		// focus within the tap so a touch keyboard reopens, then put the caret after the new text
		textarea.current?.focus();
		requestAnimationFrame(() => {
			textarea.current?.setSelectionRange(next.length, next.length);
		});
	};
	const sourceText = (source: string) =>
		source === "personal"
			? m.tool_preview_source_personal()
			: m.tool_preview_source_platform();
	const issueTitles = new Map(
		references?.workspaces.flatMap((workspace) =>
			workspace.issues.map((issue) => [issue.id, issue.title] as const),
		) ?? [],
	);
	const fileNames = new Map(
		[
			...(references?.personalFiles ?? []),
			...(references?.workspaces.flatMap((workspace) => workspace.files) ?? []),
		].map((file) => [file.id, file.name] as const),
	);
	const chips = [
		...selected.issueIds.map((id) => ({
			kind: "issue" as const,
			id,
			title: issueTitles.get(id) ?? "",
		})),
		...selected.fileIds.map((id) => ({
			kind: "file" as const,
			id,
			title: fileNames.get(id) ?? "",
		})),
	];
	const hasReferences =
		!!references &&
		(references.personalFiles.length > 0 ||
			references.workspaces.some(
				(workspace) =>
					workspace.issues.length > 0 || workspace.files.length > 0,
			));
	const toggle = (kind: "issueIds" | "fileIds", id: string) =>
		setSelected((current) => ({
			...current,
			[kind]: current[kind].includes(id)
				? current[kind].filter((candidate) => candidate !== id)
				: [...current[kind], id],
		}));
	const previewEmpty =
		!!preview &&
		preview.skills.length +
			preview.unavailable.skills.length +
			preview.builtin.length +
			preview.unavailable.builtin.length +
			preview.mcp.length +
			preview.unavailable.mcp.length +
			preview.personalMcp.length ===
			0;
	const personalServerReason = (server: ToolPreview["personalMcp"][number]) => {
		switch (server.state) {
			case "disabled":
				return m.tool_preview_disabled();
			case "needs_reconnect":
				return m.tool_preview_needs_reconnect();
			case "offline":
				return m.tool_preview_offline();
			case "needs_key":
				return m.tool_preview_needs_key();
			case "oauth_required":
				return m.tool_preview_oauth_required();
			case "auth_failed":
				return m.tool_preview_auth_failed();
			case "unchecked":
				return server.reason === "needs_recheck"
					? m.tool_preview_needs_recheck()
					: m.tool_preview_unchecked();
			case "no_operations":
				return server.reason === "no_tools"
					? m.tool_preview_no_tools()
					: server.reason === "needs_authorization"
						? m.tool_preview_needs_authorization()
						: server.reason === "forbidden"
							? m.tool_preview_forbidden()
							: m.tool_preview_none_selected();
			default:
				return "";
		}
	};
	const personalOperationState = (
		state: ToolPreview["personalMcp"][number]["operations"][number]["state"],
	) =>
		state === "automatic"
			? m.tool_preview_auto()
			: state === "pending_confirmation"
				? m.tool_preview_pending_confirmation()
				: state === "needs_authorization"
					? m.tool_preview_needs_authorization()
					: state === "forbidden"
						? m.tool_preview_forbidden()
						: m.tool_preview_auto();
	const personalOperationReason = (reason?: string) => {
		switch (reason) {
			case "operation_changed":
				return m.connections_mcp_reason_operation_changed();
			case "config_changed":
				return m.connections_mcp_reason_config_changed();
			case "account_changed":
				return m.connections_mcp_reason_account_changed();
			case "parameters_not_allowed":
				return m.connections_mcp_reason_parameters_not_allowed();
			case "read_only_scope_missing":
				return m.connections_mcp_reason_read_only_scope_missing();
			case "unknown_operation":
				return m.connections_mcp_reason_unknown_operation();
			case "unknown_service":
				return m.connections_mcp_reason_unknown_service();
			case "policy_forbidden":
				return m.connections_mcp_reason_policy_forbidden();
			default:
				return "";
		}
	};

	return (
		<div className="mx-auto w-full max-w-3xl px-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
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
					let skillId: string | undefined;
					if (skill) {
						const named = (preview?.skills ?? []).filter(
							(s) => s.name === skill.name,
						);
						if (preview) {
							const chosen =
								selectedSkill &&
								named.find(
									(s) =>
										s.id === selectedSkill.id && s.name === selectedSkill.name,
								);
							if (!chosen && named.length === 0) {
								setError(m.skill_not_usable({ name: skill.name }));
								return;
							}
							if (!chosen && named.length > 1) {
								setError(m.skill_ambiguous({ name: skill.name }));
								return;
							}
							skillId = chosen?.id ?? named[0]?.id;
						} else if (agent.skills.some((s) => s.name === skill.name)) {
							// the preview is still loading; the server confirms the choice
							skillId = undefined;
						}
					}
					setSending(true);
					setError("");
					try {
						await onSend({
							text,
							model: model.ref,
							thinking,
							files,
							...(skillId ? { skillId } : {}),
							...(chips.length
								? {
										references: {
											issueIds: selected.issueIds,
											fileIds: selected.fileIds,
										},
									}
								: {}),
						});
						setText("");
						setSelectedSkill(undefined);
						setFiles([]);
						setSelected({ issueIds: [], fileIds: [] });
					} catch (e) {
						const code = (
							e as {
								value?: {
									errors?: Record<string, { code?: string }>;
								};
							}
						)?.value?.errors?.text?.code;
						const name = invokedSkill(text)?.name ?? "";
						setError(
							e instanceof UploadError
								? e.message
								: code === "skill_ambiguous"
									? m.skill_ambiguous({ name })
									: code === "skill_unavailable"
										? m.skill_not_usable({ name })
										: m.request_failed(),
						);
						// refused maybe for the limit, used up since it was last read
						void spending.refetch();
					} finally {
						setSending(false);
					}
				}}
			>
				{showSkills && (
					<Popover
						open
						onOpenChange={(open) => {
							if (!open) setDismissed(true);
						}}
					>
						<PopoverTrigger
							render={<span className="sr-only" aria-hidden="true" />}
						/>
						<PopoverContent
							align="start"
							side="top"
							sideOffset={6}
							initialFocus={false}
							finalFocus={false}
							className="w-72 max-w-[min(20rem,calc(100vw-2rem))] gap-0 p-0"
						>
							<div ref={skillList}>
								<Command
									shouldFilter={false}
									loop
									aria-label={m.composer_skills()}
									className="rounded-xl bg-transparent"
								>
									<CommandList
										aria-label={m.composer_skills()}
										className="max-h-48"
									>
										<CommandGroup>
											{matches.map((s) => (
												<CommandItem
													key={s.id}
													value={`${s.name}-${s.id}`}
													className="pointer-coarse:py-2.5"
													onMouseDown={(e) => e.preventDefault()}
													onSelect={() => pick(s)}
												>
													<span className="flex min-w-0 flex-col items-start">
														<span className="font-medium">/skill:{s.name}</span>
														<span className="line-clamp-1 text-muted-foreground text-xs">
															{sourceText(s.source)} · {s.description}
														</span>
													</span>
												</CommandItem>
											))}
										</CommandGroup>
									</CommandList>
								</Command>
							</div>
						</PopoverContent>
					</Popover>
				)}
				<PromptInputTextarea
					ref={textarea}
					aria-label={m.composer_placeholder()}
					placeholder={m.composer_placeholder()}
					value={text}
					onChange={(e) => {
						const value = e.target.value;
						setText(value);
						if (
							selectedSkill &&
							invokedSkill(value)?.name !== selectedSkill.name
						)
							setSelectedSkill(undefined);
						setDismissed(false);
					}}
					onKeyDown={(e) => {
						if (!showSkills || e.nativeEvent.isComposing) return;
						if (e.key === "Escape") {
							e.preventDefault();
							setDismissed(true);
							return;
						}
						if (
							e.key === "ArrowDown" ||
							e.key === "ArrowUp" ||
							e.key === "Enter" ||
							e.key === "Tab"
						) {
							const root =
								skillList.current?.querySelector<HTMLElement>("[cmdk-root]");
							if (!root) return;
							e.preventDefault();
							root.dispatchEvent(
								new KeyboardEvent("keydown", {
									// picks the Skill instead of sending or moving focus
									key: e.key === "Tab" ? "Enter" : e.key,
									bubbles: true,
									cancelable: true,
								}),
							);
						}
					}}
				/>
				{chips.length > 0 && (
					<PromptInputHeader aria-label={m.reference_add()} role="list">
						{chips.map((chip) => (
							<Attachment
								key={`${chip.kind}-${chip.id}`}
								size="sm"
								role="listitem"
								className="max-w-56"
							>
								<AttachmentMedia>
									<BookmarkIcon />
								</AttachmentMedia>
								<AttachmentContent>
									<AttachmentTitle>
										{chip.kind === "issue"
											? m.reference_issue({ title: chip.title })
											: m.reference_file({ title: chip.title })}
									</AttachmentTitle>
								</AttachmentContent>
								<AttachmentActions>
									<AttachmentAction
										aria-label={m.remove_attachment({ name: chip.title })}
										onClick={() =>
											toggle(
												chip.kind === "issue" ? "issueIds" : "fileIds",
												chip.id,
											)
										}
									>
										<XIcon />
									</AttachmentAction>
								</AttachmentActions>
							</Attachment>
						))}
					</PromptInputHeader>
				)}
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
					<Popover>
						<PopoverTrigger
							render={
								<InputGroupButton
									size="icon-sm"
									variant="outline"
									className="rounded-full pointer-coarse:size-10"
									aria-label={m.tool_preview_title()}
								/>
							}
						>
							<WrenchIcon />
						</PopoverTrigger>
						<PopoverContent
							align="start"
							side="top"
							sideOffset={6}
							className="max-h-[min(24rem,var(--available-height))] w-80 max-w-[min(20rem,calc(100vw-2rem))] overflow-y-auto"
						>
							<PopoverHeader>
								<PopoverTitle>{m.tool_preview_title()}</PopoverTitle>
							</PopoverHeader>
							{!preview ? (
								<p className="text-muted-foreground text-xs">
									{toolPreview.isError
										? m.request_failed()
										: m.tool_preview_loading()}
								</p>
							) : (
								<div className="flex flex-col gap-3">
									{previewEmpty && (
										<p className="text-muted-foreground text-xs">
											{m.tool_preview_empty()}
										</p>
									)}
									{preview.skills.length + preview.unavailable.skills.length >
										0 && (
										<section>
											<h4 className="mb-1 font-medium text-muted-foreground text-xs">
												{m.tool_preview_skills()}
											</h4>
											<ul className="flex flex-col gap-0.5">
												{preview.skills.map((s) => (
													<li key={`${s.source}-${s.id}`}>
														<button
															type="button"
															className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1 text-left text-sm hover:bg-muted"
															onClick={() => pick(s)}
														>
															<span className="flex min-w-0 flex-col items-start">
																<span className="truncate">
																	/skill:{s.name}
																</span>
																<span className="text-muted-foreground text-xs">
																	{sourceText(s.source)}
																</span>
															</span>
															<span className="shrink-0 text-muted-foreground text-xs">
																{modeText(s.invocation)}
															</span>
														</button>
													</li>
												))}
												{preview.unavailable.skills.map((s) => (
													<li
														key={`${s.source}-${s.id}-off`}
														className="flex items-center justify-between gap-2 px-2 py-1 text-muted-foreground text-xs"
													>
														<span className="flex min-w-0 flex-col">
															<span className="truncate">{s.name}</span>
															<span>{sourceText(s.source)}</span>
														</span>
														<span className="shrink-0">
															{reasonText(s.reason)}
														</span>
													</li>
												))}
											</ul>
										</section>
									)}
									{preview.builtin.length + preview.unavailable.builtin.length >
										0 && (
										<section>
											<h4 className="mb-1 font-medium text-muted-foreground text-xs">
												{m.tool_preview_builtin()}
											</h4>
											<ul className="flex flex-col gap-0.5">
												{preview.builtin.map((tool) => (
													<li
														key={tool.name}
														className="flex items-center justify-between gap-2 px-2 py-1 text-sm"
													>
														<span className="truncate">{tool.name}</span>
														<span className="shrink-0 text-muted-foreground text-xs">
															{m.tool_preview_auto()}
														</span>
													</li>
												))}
												{preview.unavailable.builtin.map((tool) => (
													<li
														key={tool.name}
														className="flex items-center justify-between gap-2 px-2 py-1 text-muted-foreground text-xs"
													>
														<span className="truncate">{tool.name}</span>
														<span className="shrink-0">
															{reasonText(tool.reason)}
														</span>
													</li>
												))}
											</ul>
										</section>
									)}
									{preview.mcp.length + preview.unavailable.mcp.length > 0 && (
										<section>
											<h4 className="mb-1 font-medium text-muted-foreground text-xs">
												{m.tool_preview_mcp()}
											</h4>
											<ul className="flex flex-col gap-0.5">
												{preview.mcp.map((server) => (
													<li
														key={server.id}
														className="flex items-center justify-between gap-2 px-2 py-1 text-sm"
													>
														<span className="truncate">{server.name}</span>
														<span className="shrink-0 text-muted-foreground text-xs">
															{m.tool_preview_auto()}
														</span>
													</li>
												))}
												{preview.unavailable.mcp.map((server) => (
													<li
														key={server.id}
														className="flex items-center justify-between gap-2 px-2 py-1 text-muted-foreground text-xs"
													>
														<span className="truncate">{server.name}</span>
														<span className="flex shrink-0 items-center gap-1">
															{reasonText(server.reason)}
															{server.reason === "needs_reconnect" && (
																<Link
																	to="/connections"
																	className="text-link underline"
																>
																	{m.tool_preview_reconnect()}
																</Link>
															)}
														</span>
													</li>
												))}
											</ul>
										</section>
									)}
									{preview.personalMcp.length > 0 && (
										<section>
											<h4 className="mb-1 font-medium text-muted-foreground text-xs">
												{m.tool_preview_personal_mcp()}
											</h4>
											<ul className="flex flex-col gap-1">
												{preview.personalMcp.map((server) => {
													const shown =
														server.state === "available" ||
														server.state === "no_operations"
															? server.operations.filter(
																	(operation) =>
																		operation.state === "automatic" ||
																		operation.state ===
																			"pending_confirmation" ||
																		operation.state === "needs_authorization" ||
																		operation.state === "forbidden",
																)
															: [];
													const reason = personalServerReason(server);
													const checked = previewTimes?.servers.get(server.id);
													return (
														<li
															key={server.id}
															className="flex flex-col gap-0.5"
														>
															<div className="flex items-start justify-between gap-2 px-2 py-1 text-sm">
																<span className="flex min-w-0 flex-col">
																	<span className="truncate">
																		{server.name}
																	</span>
																	<span className="text-muted-foreground text-xs">
																		{checked
																			? m.connections_mcp_checked({
																					date: checked,
																				})
																			: m.tool_preview_unchecked()}
																	</span>
																</span>
																{reason && (
																	<span className="shrink-0 text-muted-foreground text-xs">
																		{reason}
																	</span>
																)}
															</div>
															{shown.length > 0 && (
																<ul className="flex flex-col gap-0.5 pl-4">
																	{shown.map((operation) => (
																		<li
																			key={operation.name}
																			className="flex flex-col px-2 py-0.5 text-xs"
																		>
																			<span className="flex items-center justify-between gap-2">
																				<span className="truncate font-mono">
																					{operation.name}
																				</span>
																				<span className="shrink-0 text-muted-foreground">
																					{personalOperationState(
																						operation.state,
																					)}
																				</span>
																			</span>
																			{(operation.description ||
																				personalOperationReason(
																					operation.reason,
																				)) && (
																				<span className="text-muted-foreground">
																					{operation.description}
																					{operation.description &&
																					personalOperationReason(
																						operation.reason,
																					)
																						? " · "
																						: ""}
																					{personalOperationReason(
																						operation.reason,
																					)}
																				</span>
																			)}
																		</li>
																	))}
																</ul>
															)}
														</li>
													);
												})}
											</ul>
										</section>
									)}
									{previewTimes && (
										<p className="text-muted-foreground text-xs">
											{m.tool_preview_generated({
												time: previewTimes.generated,
											})}
										</p>
									)}
									<Link
										to="/connections"
										search={conversationId ? { conversationId } : {}}
										className="text-link text-xs underline"
										onClick={() =>
											rememberToolsReturn(
												conversationId ? { conversationId } : { new: true },
											)
										}
									>
										{m.tool_preview_manage()}
									</Link>
								</div>
							)}
						</PopoverContent>
					</Popover>
					<InputGroupButton
						size="icon-sm"
						variant="outline"
						className="rounded-full pointer-coarse:size-10"
						aria-label={m.attach_files()}
						onClick={() => picker.current?.click()}
					>
						<PlusIcon />
					</InputGroupButton>
					{hasReferences && references && (
						<DropdownMenu>
							<DropdownMenuTrigger
								render={
									<InputGroupButton
										size="icon-sm"
										variant="outline"
										className="rounded-full pointer-coarse:size-10"
										aria-label={m.reference_add()}
									/>
								}
							>
								<BookmarkIcon />
							</DropdownMenuTrigger>
							<DropdownMenuContent
								align="start"
								className="max-h-[min(20rem,var(--available-height))] w-64 max-w-[calc(100vw-2rem)] overflow-y-auto"
							>
								{references.personalFiles.length > 0 && (
									<DropdownMenuGroup>
										<DropdownMenuLabel>
											{m.reference_personal_files()}
										</DropdownMenuLabel>
										{references.personalFiles.map((file) => (
											<DropdownMenuCheckboxItem
												key={file.id}
												checked={selected.fileIds.includes(file.id)}
												onCheckedChange={() => toggle("fileIds", file.id)}
												className="pointer-coarse:py-2.5"
											>
												<span className="truncate">{file.name}</span>
											</DropdownMenuCheckboxItem>
										))}
									</DropdownMenuGroup>
								)}
								{references.workspaces.map(
									(workspace) =>
										(workspace.issues.length > 0 ||
											workspace.files.length > 0) && (
											<DropdownMenuGroup key={workspace.id}>
												{references.personalFiles.length > 0 && (
													<DropdownMenuSeparator />
												)}
												<DropdownMenuLabel>{workspace.name}</DropdownMenuLabel>
												{workspace.issues.map((issue) => (
													<DropdownMenuCheckboxItem
														key={issue.id}
														checked={selected.issueIds.includes(issue.id)}
														onCheckedChange={() => toggle("issueIds", issue.id)}
														className="pointer-coarse:py-2.5"
													>
														<span className="truncate">{issue.title}</span>
													</DropdownMenuCheckboxItem>
												))}
												{workspace.issues.length > 0 &&
													workspace.files.length > 0 && (
														<DropdownMenuSeparator />
													)}
												{workspace.files.map((file) => (
													<DropdownMenuCheckboxItem
														key={file.id}
														checked={selected.fileIds.includes(file.id)}
														onCheckedChange={() => toggle("fileIds", file.id)}
														className="pointer-coarse:py-2.5"
													>
														<span className="truncate">{file.name}</span>
													</DropdownMenuCheckboxItem>
												))}
											</DropdownMenuGroup>
										),
								)}
							</DropdownMenuContent>
						</DropdownMenu>
					)}
					{manyAgents && (
						<span className="min-w-0 truncate px-1 text-sm text-muted-foreground sm:px-2">
							{agent.name}
						</span>
					)}
					{/* the message's own picks sit by Send */}
					<div className="ml-auto flex min-w-0 items-center gap-1">
						{options.models.length > 1 && (
							<PromptInputMenu
								label={m.agent_models()}
								value={model.ref}
								onChange={(ref) => setPicked({ ...picked, model: ref })}
								shrinkable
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
			{error && (
				<Alert variant="destructive" className="mt-2">
					<AlertDescription>{error}</AlertDescription>
				</Alert>
			)}
		</div>
	);
}
