import type {
	AssistantMessage,
	ToolCall,
	ToolResultMessage,
} from "@earendil-works/pi-ai";
import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import {
	ArrowLeftIcon,
	BotIcon,
	DownloadIcon,
	EyeIcon,
	EyeOffIcon,
	FileIcon,
	LinkIcon,
	Loader2Icon,
	PlusIcon,
	XIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { MessageResponse } from "#/components/ai-elements/message";
import { IssueForm } from "#/components/IssueForm";
import {
	Attachment,
	AttachmentContent,
	AttachmentDescription,
	AttachmentGroup,
	AttachmentMedia,
	AttachmentTitle,
	AttachmentTrigger,
} from "#/components/ui/attachment";
import { Badge } from "#/components/ui/badge";
import { Bubble, BubbleContent } from "#/components/ui/bubble";
import { Button } from "#/components/ui/button";
import { Field, FieldLabel } from "#/components/ui/field";
import {
	Message,
	MessageContent,
	MessageHeader,
} from "#/components/ui/message";
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/components/ui/select";
import { Textarea } from "#/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "#/components/ui/toggle-group";
import { api, ok } from "#/lib/api";
import { fileSize } from "#/lib/format";
import type { IssueType, ProjectStatus, TypeFields } from "#/lib/issues";
import { errorText } from "#/lib/save-errors";
import {
	type IssueSummary,
	memberName,
	mentionSegments,
	messageAttachments,
	messageText,
	type ProjectMember,
	parseMentions,
	type ThreadDetail,
	type ThreadMessage,
	threadTime,
} from "#/lib/threads";
import { uploadFiles } from "#/lib/uploads";
import { m } from "#/paraglide/messages";
import { getLocale } from "#/paraglide/runtime";

type ProjectSummary = {
	id: string;
	name: string;
	state: "active" | "archived" | "deleting";
	myRole: "owner" | "editor" | "viewer";
};

type ConversationState = {
	status: string;
	awaitingReply: boolean;
	createdBy: string;
};

type FileAttachment = { path: string; name: string; size: number };

/** The file an `attach` call put in the Sandbox, if it did. */
const attachmentOf = (call: ToolCall, result?: ToolResultMessage) =>
	call.name === "attach"
		? (result?.details as { attachment?: FileAttachment } | undefined)
				?.attachment
		: undefined;

/** A Chat-style message header: the author, an Agent badge and the time. */
function AuthorLine({
	name,
	agent,
	time,
}: {
	name: string;
	agent?: boolean;
	time: string;
}) {
	return (
		<MessageHeader className="flex-wrap gap-2">
			<span className="font-medium text-foreground">
				{name || m.thread_author_unknown()}
			</span>
			{agent && (
				<Badge variant="secondary">
					<BotIcon />
					{m.thread_agent_badge()}
				</Badge>
			)}
			<span>{time}</span>
		</MessageHeader>
	);
}

/** A Message's files: an upload's names, or a file the Agent attached as a download. */
function Attachments({ message }: { message: unknown }) {
	const uploads = messageAttachments(message);
	if (!uploads.length) return null;
	return (
		<AttachmentGroup aria-label={m.attachments()} role="list">
			{uploads.map((attachment) => (
				<Attachment key={attachment.path} size="xs" role="listitem">
					<AttachmentMedia>
						<FileIcon />
					</AttachmentMedia>
					<AttachmentContent>
						<AttachmentTitle>{attachment.name}</AttachmentTitle>
					</AttachmentContent>
				</Attachment>
			))}
		</AttachmentGroup>
	);
}

/** A file the Agent attached, as a download. */
function AgentFile({
	attachment,
	conversationId,
}: {
	attachment: FileAttachment;
	conversationId: string;
}) {
	return (
		<Attachment size="sm">
			<AttachmentMedia>
				<FileIcon />
			</AttachmentMedia>
			<AttachmentContent>
				<AttachmentTitle>{attachment.name}</AttachmentTitle>
				<AttachmentDescription>
					{fileSize(attachment.size)}
				</AttachmentDescription>
			</AttachmentContent>
			<DownloadIcon className="mr-1 size-4 text-muted-foreground" />
			<AttachmentTrigger
				render={
					<a
						href={`/api/conversations/${conversationId}/files?${new URLSearchParams(
							{ name: attachment.name },
						)}`}
						aria-label={m.file_download({ name: attachment.name })}
					/>
				}
			/>
		</Attachment>
	);
}

/** The messages of a Thread, with each author, its mentions, times and Attachments. */
export function MessageList({
	thread,
	members,
}: {
	thread: ThreadDetail;
	members: ProjectMember[];
}) {
	const locale = getLocale();
	const results = new Map<string, ToolResultMessage>();
	for (const row of thread.messages) {
		const role = (row.message as { role?: string }).role;
		if (role === "toolResult") {
			const result = row.message as ToolResultMessage;
			results.set(result.toolCallId, result);
		}
	}
	const rows = thread.messages.filter((row) => {
		const role = (row.message as { role?: string }).role;
		return role === "user" || role === "assistant";
	});

	return (
		<div className="flex flex-col gap-6">
			{rows.length === 0 && (
				<p className="py-10 text-center text-sm text-muted-foreground">
					{m.thread_messages_empty()}
				</p>
			)}
			{rows.map((row) => (
				<ThreadMessageView
					key={row.id}
					row={row}
					members={members}
					results={results}
					locale={locale}
					conversationId={thread.id}
				/>
			))}
		</div>
	);
}

function ThreadMessageView({
	row,
	members,
	results,
	locale,
	conversationId,
}: {
	row: ThreadMessage;
	members: ProjectMember[];
	results: Map<string, ToolResultMessage>;
	locale: string;
	conversationId: string;
}) {
	const role = (row.message as { role?: string }).role;
	const name = memberName(members, row.authorKind, row.authorId);
	const time = threadTime(row.createdAt, locale);
	const asked = row.mentions
		.map((mention) => memberName(members, mention.actorKind, mention.actorId))
		.filter(Boolean);

	if (role === "user") {
		const segments = mentionSegments(
			messageText(row.message),
			members,
			row.mentions,
		);
		return (
			<Message align="end">
				<MessageContent>
					<AuthorLine name={name} time={time} />
					<Bubble align="end" variant="muted">
						<BubbleContent className="rounded-2xl px-4 py-2.5 text-base whitespace-pre-wrap">
							{segments.map((segment, i) =>
								segment.mention ? (
									// biome-ignore lint/suspicious/noArrayIndexKey: the segments are in order
									<mark key={i} className="rounded bg-signal/20 px-0.5">
										{segment.text}
									</mark>
								) : (
									// biome-ignore lint/suspicious/noArrayIndexKey: the segments are in order
									<span key={i}>{segment.text}</span>
								),
							)}
						</BubbleContent>
					</Bubble>
					<Attachments message={row.message} />
				</MessageContent>
			</Message>
		);
	}

	const content = (row.message as AssistantMessage).content;
	return (
		<Message>
			<MessageContent>
				<AuthorLine name={name} agent time={time} />
				{asked.length > 0 && (
					<div className="flex flex-wrap gap-1">
						{asked.map((mention) => (
							<Badge key={mention} variant="outline">
								@{mention}
							</Badge>
						))}
					</div>
				)}
				{Array.isArray(content) &&
					content.map((part) => {
						if (part.type === "text")
							return (
								<MessageResponse
									key={`${part.text.length}-${part.text.slice(0, 12)}`}
								>
									{part.text}
								</MessageResponse>
							);
						if (part.type === "toolCall") {
							const attachment = attachmentOf(part, results.get(part.id));
							return attachment ? (
								<AgentFile
									key={attachment.path}
									attachment={attachment}
									conversationId={conversationId}
								/>
							) : null;
						}
						return null;
					})}
				<Attachments message={row.message} />
			</MessageContent>
		</Message>
	);
}

/** The composer below a Thread: `Comment` sleeps, `Ask agent` (or an @agent) wakes the Thread's Agent. */
export function ThreadComposer({
	thread,
	members,
	canWrite,
	running,
	awaitingReply,
}: {
	thread: ThreadDetail;
	members: ProjectMember[];
	canWrite: boolean;
	running: boolean;
	awaitingReply: boolean;
}) {
	const router = useRouter();
	const picker = useRef<HTMLInputElement>(null);
	const [text, setText] = useState("");
	const [files, setFiles] = useState<File[]>([]);
	const [sending, setSending] = useState(false);
	const [error, setError] = useState("");
	const agentMembers = members.filter((member) => member.actorKind === "agent");
	const [pickedAgent, setPickedAgent] = useState(
		agentMembers[0]?.actorId ?? "",
	);
	const picked = agentMembers.find((member) => member.actorId === pickedAgent);
	const agent = thread.agent
		? { id: thread.agent.id, name: thread.agent.name }
		: picked
			? { id: picked.actorId, name: picked.name ?? picked.actorId }
			: undefined;
	const agentName = agent?.name ?? m.thread_agent_none();

	async function send(wakeAgent: boolean) {
		if (!text.trim() || sending) return;
		if (wakeAgent && !agent) {
			setError(m.thread_no_agent());
			return;
		}
		setSending(true);
		setError("");
		try {
			const mentions = parseMentions(text, members).filter(
				(mention) =>
					!wakeAgent ||
					mention.actorKind !== "agent" ||
					mention.actorId === agent?.id,
			);
			if (wakeAgent && agent)
				mentions.push({ actorKind: "agent", actorId: agent.id });
			const attachments = files.length
				? await uploadFiles(thread.id, files)
				: [];
			await ok(
				api().api.messages.post({
					threadId: thread.id,
					text,
					mentions,
					wakeAgent,
					attachments,
				}),
			);
			setText("");
			setFiles([]);
			await router.invalidate();
		} catch (e) {
			setError(errorText(e));
		} finally {
			setSending(false);
		}
	}

	if (!canWrite) return null;

	return (
		<div className="mx-auto w-full max-w-3xl px-4 pb-6">
			{(running || awaitingReply) && (
				<p className="flex items-center gap-2 pb-2 text-sm text-muted-foreground">
					{running ? (
						<>
							<Loader2Icon className="size-4 animate-spin text-signal" />
							{m.thread_agent_working({ name: agentName })}
						</>
					) : (
						<>
							<BotIcon className="size-4" />
							{m.thread_agent_waiting({ name: agentName })}
						</>
					)}
				</p>
			)}
			<div className="flex flex-col gap-2 rounded-xl border p-3">
				<Textarea
					aria-label={m.thread_ask_placeholder()}
					placeholder={m.thread_ask_placeholder()}
					value={text}
					rows={3}
					onChange={(event) => setText(event.currentTarget.value)}
				/>
				{files.length > 0 && (
					<div className="flex flex-wrap gap-2">
						{files.map((file, i) => (
							// biome-ignore lint/suspicious/noArrayIndexKey: two picks of one file share every other key
							<Badge key={`${file.name}-${i}`} variant="outline">
								<FileIcon />
								{file.name}
								<button
									type="button"
									aria-label={m.remove_attachment({ name: file.name })}
									onClick={() => setFiles(files.filter((f) => f !== file))}
								>
									<XIcon className="size-3" />
								</button>
							</Badge>
						))}
					</div>
				)}
				<div className="flex flex-wrap items-center gap-2">
					<input
						ref={picker}
						type="file"
						multiple
						hidden
						onChange={(event) => {
							const picked = [...(event.target.files ?? [])];
							event.target.value = "";
							setFiles([...files, ...picked]);
						}}
					/>
					<Button
						type="button"
						variant="outline"
						size="sm"
						onClick={() => picker.current?.click()}
					>
						<PlusIcon data-icon="inline-start" />
						{m.attach_files()}
					</Button>
					{!thread.agent && agentMembers.length > 0 && (
						<Select
							items={agentMembers.map((member) => ({
								value: member.actorId,
								label: member.name ?? member.actorId,
							}))}
							value={pickedAgent}
							onValueChange={(value) => value && setPickedAgent(value)}
						>
							<SelectTrigger size="sm" aria-label={m.thread_agent()}>
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								<SelectGroup>
									{agentMembers.map((member) => (
										<SelectItem key={member.actorId} value={member.actorId}>
											{member.name ?? member.actorId}
										</SelectItem>
									))}
								</SelectGroup>
							</SelectContent>
						</Select>
					)}
					<span className="text-xs text-muted-foreground">
						{m.mention_agent_hint()}
					</span>
					<div className="ml-auto flex items-center gap-2">
						<Button
							type="button"
							variant="outline"
							disabled={!text.trim() || sending}
							onClick={() => void send(false)}
						>
							{m.thread_comment()}
						</Button>
						<Button
							type="button"
							disabled={!text.trim() || sending || running || !agent}
							onClick={() => void send(true)}
						>
							{running ? (
								<Loader2Icon
									className="animate-spin"
									data-icon="inline-start"
								/>
							) : (
								<BotIcon data-icon="inline-start" />
							)}
							{m.thread_ask_agent()}
						</Button>
					</div>
				</div>
				{error && <p className="text-sm text-destructive">{error}</p>}
			</div>
		</div>
	);
}

/**
 * A Thread's page: its header (visibility, Participants, Agent and linked Issue), its messages, and the composer.
 * A Viewer and an archived Project read it without the controls.
 */
export function ThreadView({
	project,
	thread,
	members,
	issues,
	statuses,
	types,
	typeFields,
	conversation,
	currentUserId,
}: {
	project: ProjectSummary;
	thread: ThreadDetail;
	members: ProjectMember[];
	issues: IssueSummary[];
	statuses: ProjectStatus[];
	types: IssueType[];
	typeFields: TypeFields;
	conversation: ConversationState;
	currentUserId: string;
}) {
	const router = useRouter();
	const navigate = useNavigate();
	const [error, setError] = useState("");
	const [busy, setBusy] = useState(false);
	const [linkIssueId, setLinkIssueId] = useState("");
	const [participant, setParticipant] = useState("");
	const [creatingIssue, setCreatingIssue] = useState(false);
	const canWrite = project.state === "active" && project.myRole !== "viewer";
	const canDelete =
		canWrite &&
		(conversation.createdBy === currentUserId || project.myRole === "owner");
	const running = conversation.status === "running";

	// the live Run: a reply landing reloads the Thread, and a failure with it
	useEffect(() => {
		const source = new EventSource(`/api/conversations/${thread.id}/events`);
		source.onmessage = (event) => {
			const payload = JSON.parse(event.data) as { type?: string };
			if (
				payload.type === "start" ||
				payload.type === "saved" ||
				payload.type === "end"
			)
				void router.invalidate();
		};
		return () => source.close();
	}, [thread.id, router]);

	// opening it is seeing it; a Viewer and an archived Project do not mark it
	const lastMessageId = thread.messages.at(-1)?.id ?? 0;
	useEffect(() => {
		if (!canWrite || thread.unreadCount === 0 || lastMessageId === 0) return;
		void api()
			.api.projects({ id: project.id })
			.threads({ threadId: thread.id })
			.read.post({ lastReadMessageId: lastMessageId })
			.then(() => router.invalidate());
	}, [
		canWrite,
		project.id,
		thread.id,
		thread.unreadCount,
		lastMessageId,
		router,
	]);

	const act = async (action: () => Promise<unknown>) => {
		setBusy(true);
		setError("");
		try {
			await action();
			await router.invalidate();
		} catch (e) {
			setError(errorText(e));
		} finally {
			setBusy(false);
		}
	};

	const removeParticipant = (actorKind: "user" | "agent", actorId: string) =>
		act(() =>
			api()
				.api.projects({ id: project.id })
				.threads({ threadId: thread.id })
				.participants({ actorKind })({ actorId })
				.delete(),
		);
	const addParticipant = () => {
		const [actorKind, actorId] = participant.split(":");
		if (!actorKind || !actorId) return;
		setParticipant("");
		void act(() =>
			api()
				.api.projects({ id: project.id })
				.threads({ threadId: thread.id })
				.participants.post({
					actorKind: actorKind as "user" | "agent",
					actorId,
				}),
		);
	};
	const deleteThread = async () => {
		if (!window.confirm(m.thread_delete_confirm())) return;
		try {
			await ok(
				api()
					.api.projects({ id: project.id })
					.threads({ threadId: thread.id })
					.delete(),
			);
			await navigate({
				to: "/projects/$projectId",
				params: { projectId: project.id },
			});
		} catch (e) {
			setError(errorText(e));
		}
	};

	const addable = members.filter(
		(member) =>
			!thread.participants.some(
				(participant) =>
					participant.actorKind === member.actorKind &&
					participant.actorId === member.actorId,
			),
	);

	return (
		<div className="mx-auto flex min-h-0 w-full max-w-3xl flex-1 flex-col overflow-y-auto px-4 py-6">
			<div className="flex flex-col gap-3 border-b pb-4">
				<div className="flex flex-wrap items-center gap-2">
					<Button
						variant="ghost"
						size="sm"
						nativeButton={false}
						render={
							<Link
								to="/projects/$projectId"
								params={{ projectId: project.id }}
							/>
						}
					>
						<ArrowLeftIcon data-icon="inline-start" />
						{m.thread_back_to_project()}
					</Button>
					<h1 className="min-w-0 flex-1 truncate text-2xl font-semibold">
						{thread.title ?? m.thread_untitled()}
					</h1>
					{thread.agent && (
						<Badge variant="secondary">
							<BotIcon />
							{thread.agent.name}
						</Badge>
					)}
					{canWrite ? (
						<ToggleGroup
							variant="outline"
							size="sm"
							spacing={0}
							value={[thread.visibility]}
							onValueChange={([value]) =>
								value &&
								value !== thread.visibility &&
								void act(() =>
									api()
										.api.projects({ id: project.id })
										.threads({ threadId: thread.id })
										.patch({
											visibility: value as "project" | "private",
										}),
								)
							}
						>
							<ToggleGroupItem value="project">
								<EyeIcon />
								{m.visibility_project()}
							</ToggleGroupItem>
							<ToggleGroupItem value="private">
								<EyeOffIcon />
								{m.visibility_private()}
							</ToggleGroupItem>
						</ToggleGroup>
					) : (
						<Badge variant="outline">
							{thread.visibility === "private" ? (
								<>
									<EyeOffIcon />
									{m.visibility_private()}
								</>
							) : (
								<>
									<EyeIcon />
									{m.visibility_project()}
								</>
							)}
						</Badge>
					)}
					{canDelete && (
						<Button
							variant="ghost"
							size="sm"
							disabled={busy}
							onClick={() => void deleteThread()}
						>
							{m.thread_delete()}
						</Button>
					)}
				</div>

				{thread.visibility === "private" && (
					<div className="flex flex-col gap-2">
						<p className="text-xs text-muted-foreground">
							{m.thread_private_notice()}
						</p>
						<div className="flex flex-wrap items-center gap-2">
							<span className="text-sm font-medium">
								{m.thread_participants()}
							</span>
							{thread.participants.map((member) => {
								const name = memberName(
									members,
									member.actorKind,
									member.actorId,
								);
								return (
									<Badge
										key={`${member.actorKind}:${member.actorId}`}
										variant="outline"
									>
										{member.actorKind === "agent" ? <BotIcon /> : null}
										{name}
										{canWrite && (
											<button
												type="button"
												aria-label={m.thread_participants_remove({ name })}
												disabled={busy}
												onClick={() =>
													void removeParticipant(
														member.actorKind,
														member.actorId,
													)
												}
											>
												<XIcon className="size-3" />
											</button>
										)}
									</Badge>
								);
							})}
						</div>
						{canWrite && addable.length > 0 && (
							<div className="flex items-end gap-2">
								<Field className="min-w-44 flex-1">
									<FieldLabel>{m.thread_participants_add()}</FieldLabel>
									<Select
										items={addable.map((member) => ({
											value: `${member.actorKind}:${member.actorId}`,
											label: `${member.name ?? member.email ?? member.actorId}${
												member.actorKind === "agent"
													? ` · ${m.thread_agent_badge()}`
													: ""
											}`,
										}))}
										value={participant || null}
										onValueChange={(value) => setParticipant(value ?? "")}
									>
										<SelectTrigger aria-label={m.thread_participants_add()}>
											<SelectValue />
										</SelectTrigger>
										<SelectContent>
											<SelectGroup>
												{addable.map((member) => (
													<SelectItem
														key={`${member.actorKind}:${member.actorId}`}
														value={`${member.actorKind}:${member.actorId}`}
													>
														{member.name ?? member.actorId}
													</SelectItem>
												))}
											</SelectGroup>
										</SelectContent>
									</Select>
								</Field>
								<Button
									type="button"
									variant="outline"
									disabled={!participant || busy}
									onClick={addParticipant}
								>
									{m.thread_participants_add_button()}
								</Button>
							</div>
						)}
					</div>
				)}

				<div className="flex flex-wrap items-center gap-2">
					<span className="flex items-center gap-1 text-sm text-muted-foreground">
						<LinkIcon className="size-4" />
						{m.thread_issue()}
					</span>
					{thread.issue ? (
						<>
							<Badge variant="outline">{thread.issue.title}</Badge>
							<Badge variant="secondary">{thread.issue.status.name}</Badge>
							{canWrite && (
								<Button
									variant="ghost"
									size="sm"
									disabled={busy}
									onClick={() =>
										void act(() =>
											api()
												.api.projects({ id: project.id })
												.threads({ threadId: thread.id })
												.unlink.post(),
										)
									}
								>
									{m.thread_issue_unlink()}
								</Button>
							)}
						</>
					) : (
						<span className="text-sm text-muted-foreground">
							{m.thread_issue_none()}
						</span>
					)}
					{canWrite && !thread.issue && (
						<Button
							type="button"
							variant="outline"
							size="sm"
							onClick={() => setCreatingIssue(true)}
						>
							<PlusIcon data-icon="inline-start" />
							{m.issue_thread_create()}
						</Button>
					)}
					{canWrite && issues.length > 0 && (
						<div className="ml-auto flex items-center gap-2">
							<Select
								items={issues.map((issue) => ({
									value: issue.id,
									label: issue.title,
								}))}
								value={linkIssueId || null}
								onValueChange={(value) => setLinkIssueId(value ?? "")}
							>
								<SelectTrigger size="sm" aria-label={m.thread_issue()}>
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									<SelectGroup>
										{issues.map((issue) => (
											<SelectItem key={issue.id} value={issue.id}>
												{issue.title}
											</SelectItem>
										))}
									</SelectGroup>
								</SelectContent>
							</Select>
							<Button
								type="button"
								size="sm"
								variant="outline"
								disabled={!linkIssueId || busy}
								onClick={() => {
									const issueId = linkIssueId;
									setLinkIssueId("");
									void act(() =>
										api()
											.api.projects({ id: project.id })
											.threads({ threadId: thread.id })
											.link.post({ issueId }),
									);
								}}
							>
								{m.thread_issue_link()}
							</Button>
						</div>
					)}
				</div>
				{error && <p className="text-sm text-destructive">{error}</p>}
			</div>

			{canWrite && creatingIssue && (
				<div className="py-4">
					<IssueForm
						projectId={project.id}
						threadId={thread.id}
						initialTitle={thread.title ?? ""}
						types={types}
						statuses={statuses}
						typeFields={typeFields}
						members={members}
						currentUserId={currentUserId}
						onCreated={(issueId) => {
							setCreatingIssue(false);
							void navigate({
								to: "/projects/$projectId/issues/$issueId",
								params: { projectId: project.id, issueId },
							});
						}}
						onCancel={() => setCreatingIssue(false)}
					/>
				</div>
			)}

			<div className="flex-1 py-6">
				<MessageList thread={thread} members={members} />
			</div>

			{!canWrite && (
				<p className="mx-auto w-full max-w-3xl pb-6 text-center text-sm text-muted-foreground">
					{project.state !== "active"
						? m.project_archived_read_only()
						: m.project_viewer_read_only()}
				</p>
			)}
			<ThreadComposer
				thread={thread}
				members={members}
				canWrite={canWrite}
				running={running}
				awaitingReply={conversation.awaitingReply}
			/>
		</div>
	);
}
