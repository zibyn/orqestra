import { useRouter } from "@tanstack/react-router";
import {
	BotIcon,
	FileIcon,
	Loader2Icon,
	PlusIcon,
	ReplyIcon,
	WrenchIcon,
	XIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { MessageResponse } from "#/components/ai-elements/message";
import { MarkdownEditor, MarkdownPreview } from "#/components/MarkdownEditor";
import {
	Attachment,
	AttachmentContent,
	AttachmentGroup,
	AttachmentMedia,
	AttachmentTitle,
} from "#/components/ui/attachment";
import { Badge } from "#/components/ui/badge";
import { Button } from "#/components/ui/button";
import { Marker, MarkerContent } from "#/components/ui/marker";
import {
	Message,
	MessageContent,
	MessageFooter,
	MessageGroup,
	MessageHeader,
} from "#/components/ui/message";
import {
	Trace,
	TraceCollapsible,
	TraceCollapsibleContent,
	TraceCollapsibleTrigger,
	TraceIcon,
	TraceLine,
	TraceTitle,
} from "#/components/ui/trace";
import { api, ok } from "#/lib/api";
import {
	type Comment,
	type CommentPage,
	commentActivity,
	commentAuthor,
	commentStatus,
	groupComments,
	latestQuestionId,
	mentionTargets,
	questionState,
	replyTarget,
} from "#/lib/comments";
import { mergeCommentPages, mergeTimeline } from "#/lib/issue-timeline";
import { type IssueEvent, issueErrorText } from "#/lib/issues";
import { errorText } from "#/lib/save-errors";
import {
	memberName,
	messageText,
	type ProjectMember,
	threadTime,
} from "#/lib/threads";
import { uploadFiles } from "#/lib/uploads";
import { m } from "#/paraglide/messages";
import { getLocale } from "#/paraglide/runtime";

const eventLabels: Record<string, () => string> = {
	issue_created: m.activity_issue_created,
	issue_deleted: m.activity_issue_deleted,
	status_changed: m.activity_status_changed,
	issue_lead_changed: m.activity_issue_lead_changed,
	issue_participant_added: m.activity_issue_participant_added,
	issue_participant_removed: m.activity_issue_participant_removed,
	issue_parent_changed: m.activity_issue_parent_changed,
	issue_relation_added: m.activity_issue_relation_added,
	issue_relation_removed: m.activity_issue_relation_removed,
	link_added: m.activity_link_added,
	link_removed: m.activity_link_removed,
};

/** The mention token `@` starts before the caret, if the caret sits in one. */
function mentionAt(text: string, caret: number | null) {
	const end = caret ?? text.length;
	const match = /(^|\s)@([^\s@]*)$/.exec(text.slice(0, end));
	if (!match) return null;
	return { start: match.index + match[1].length, end, query: match[2] };
}

/** One comment: its author, text with mentions highlighted, Attachments and reply control, all left-aligned. */
function CommentItem({
	comment,
	members,
	locale,
	conversationId,
	onReply,
	latestQuestion,
	awaitingReply,
	answering,
	canWrite,
	onAnswer,
}: {
	comment: Comment;
	members: ProjectMember[];
	locale: string;
	conversationId: string | null;
	onReply: (replyToId: number) => void;
	latestQuestion: number | null;
	awaitingReply: boolean;
	answering: string | null;
	canWrite: boolean;
	onAnswer: (text: string) => void;
}) {
	const name = commentAuthor(comment, members);
	const time = threadTime(comment.createdAt, locale);
	const agent = comment.authorKind === "agent";
	const activity = agent ? commentActivity(comment) : undefined;
	const questionStatus = activity?.question
		? questionState(comment, latestQuestion, awaitingReply)
		: null;
	const isLatestQuestion =
		!!activity?.question && comment.id === latestQuestion;
	const replyText = agent ? messageText(comment.message) : "";
	const mentionNames = comment.mentions
		.map((mention) => memberName(members, mention.actorKind, mention.actorId))
		.filter(Boolean);
	return (
		<Message align="start">
			<MessageContent>
				<MessageHeader className="flex-wrap gap-2 px-0">
					<span className="text-sm font-medium text-foreground">
						{name || m.comment_author_unknown()}
					</span>
					{agent && (
						<Badge variant="secondary">
							<BotIcon />
							{m.comment_agent_badge()}
						</Badge>
					)}
					<time>{time}</time>
				</MessageHeader>
				{agent ? (
					<div className="flex w-full flex-col items-start gap-3">
						{replyText && <MessageResponse>{replyText}</MessageResponse>}
						{activity?.question && (
							<div
								id={isLatestQuestion ? "issue-question" : undefined}
								tabIndex={isLatestQuestion ? -1 : undefined}
								className="flex flex-col items-start gap-2 rounded-xl border bg-muted/40 px-3 py-2 outline-none"
							>
								<div className="flex flex-wrap items-center gap-2">
									<p className="text-xs font-medium text-muted-foreground">
										{m.comment_question()}
									</p>
									{questionStatus && (
										<Badge
											variant={
												questionStatus === "waiting" ? "default" : "outline"
											}
										>
											{questionStatus === "waiting"
												? m.comment_question_waiting()
												: m.comment_question_answered()}
										</Badge>
									)}
								</div>
								<MessageResponse>{activity.question.question}</MessageResponse>
								{(activity.question.suggestions?.length ?? 0) > 0 && (
									<div className="flex flex-wrap items-center gap-2">
										<span className="text-xs text-muted-foreground">
											{m.comment_suggested_replies()}
										</span>
										{activity.question.suggestions?.map((suggestion, i) =>
											questionStatus === "waiting" ? (
												<Button
													// biome-ignore lint/suspicious/noArrayIndexKey: two suggestions may share a text
													key={`${suggestion}-${i}`}
													type="button"
													variant="outline"
													size="sm"
													disabled={!canWrite || answering !== null}
													onClick={() => onAnswer(suggestion)}
												>
													{answering === suggestion && (
														<Loader2Icon
															data-icon="inline-start"
															className="animate-spin"
														/>
													)}
													{suggestion}
												</Button>
											) : (
												// biome-ignore lint/suspicious/noArrayIndexKey: two suggestions may share a text
												<Badge key={`${suggestion}-${i}`} variant="outline">
													{suggestion}
												</Badge>
											),
										)}
									</div>
								)}
							</div>
						)}
						{activity && activity.tools.length > 0 && (
							<Trace>
								<TraceCollapsible>
									<TraceCollapsibleTrigger>
										<TraceLine>
											<TraceIcon>
												<WrenchIcon />
											</TraceIcon>
											<TraceTitle>{m.comment_agent_activity_show()}</TraceTitle>
										</TraceLine>
									</TraceCollapsibleTrigger>
									<TraceCollapsibleContent>
										<ul className="flex flex-col gap-0.5">
											{activity.tools.map((tool, i) => (
												// biome-ignore lint/suspicious/noArrayIndexKey: a tool may run more than once
												<li key={`${tool}-${i}`}>
													<code className="font-mono">{tool}</code>
												</li>
											))}
										</ul>
									</TraceCollapsibleContent>
								</TraceCollapsible>
							</Trace>
						)}
					</div>
				) : (
					<MarkdownPreview
						value={comment.text}
						previewVariant="comment"
						mentionNames={mentionNames}
					/>
				)}
				{comment.attachments.length > 0 && (
					<AttachmentGroup aria-label={m.attachments()} role="list">
						{comment.attachments.map((attachment) => (
							<Attachment key={attachment.path} size="xs" role="listitem">
								<AttachmentMedia>
									<FileIcon />
								</AttachmentMedia>
								<AttachmentContent>
									<AttachmentTitle>
										{conversationId ? (
											<a
												href={`/api/conversations/${conversationId}/files?${new URLSearchParams(
													{ name: attachment.name },
												)}`}
												className="hover:underline"
											>
												{attachment.name}
											</a>
										) : (
											attachment.name
										)}
									</AttachmentTitle>
								</AttachmentContent>
							</Attachment>
						))}
					</AttachmentGroup>
				)}
				<MessageFooter className="px-0">
					<Button
						type="button"
						variant="ghost"
						size="sm"
						className="w-fit"
						onClick={() => onReply(replyTarget(comment))}
					>
						<ReplyIcon data-icon="inline-start" />
						{m.comment_reply()}
					</Button>
				</MessageFooter>
			</MessageContent>
		</Message>
	);
}

/**
 * An Issue's Activity timeline: activity events and comments oldest first, with replies nested under their comment,
 * the Agent's status and one composer. A Viewer and an archived Project read it without the composer.
 */
export function IssueTimeline({
	projectId,
	issueId,
	page,
	activity,
	members,
	canWrite,
	onAnswer,
	answering = null,
	answerError,
}: {
	projectId: string;
	issueId: string;
	page: CommentPage;
	activity: IssueEvent[];
	members: ProjectMember[];
	canWrite: boolean;
	onAnswer: (text: string) => void;
	answering?: string | null;
	answerError?: string;
}) {
	const router = useRouter();
	const locale = getLocale();
	const [comments, setComments] = useState(page.comments);
	const [next, setNext] = useState(page.next);
	const [loadingMore, setLoadingMore] = useState(false);
	const [moreError, setMoreError] = useState("");
	const [replyToId, setReplyToId] = useState<number | undefined>(undefined);
	const pageRef = useRef(page);
	const threads = groupComments(comments);
	const threadById = new Map(
		threads.map((thread) => [thread.comment.id, thread]),
	);
	const timeline = mergeTimeline(
		threads.map((thread) => thread.comment),
		activity,
	);
	const status = commentStatus(page);
	const latestQuestion = latestQuestionId(comments);

	// a page from the loader keeps the history loaded so far; the Issue's key remounts this for another Issue
	useEffect(() => {
		pageRef.current = page;
		setComments((current) => mergeCommentPages(current, page.comments));
		setNext(page.next);
	}, [page]);

	// the live Run: a reply landing reloads the feed, and a failure with it
	useEffect(() => {
		if (!page.conversationId) return;
		const source = new EventSource(
			`/api/conversations/${page.conversationId}/events`,
		);
		source.onmessage = (event) => {
			const payload = JSON.parse(event.data) as { type?: string };
			if (
				payload.type === "start" ||
				payload.type === "saved" ||
				payload.type === "end"
			)
				void router.invalidate({
					filter: (match) =>
						match.routeId === "/_app/projects_/$projectId/issues/$issueId",
				});
		};
		return () => source.close();
	}, [page.conversationId, router]);

	async function loadMore() {
		if (!next || loadingMore) return;
		const startedOn = pageRef.current;
		setLoadingMore(true);
		setMoreError("");
		try {
			const result = await ok(
				api()
					.api.projects({ id: projectId })
					.issues({ issueId })
					.comments.get({ query: { cursor: next, limit: 100 } }),
			);
			// the feed was reloaded while this page was in flight: it belongs to the old page
			if (pageRef.current !== startedOn) return;
			setComments((current) => mergeCommentPages(current, result.comments));
			setNext(result.next);
		} catch (e) {
			setMoreError(issueErrorText(e));
		} finally {
			setLoadingMore(false);
		}
	}

	return (
		<section id="issue-discussion" className="flex flex-col gap-4">
			<h2 className="text-sm font-medium text-muted-foreground">
				{m.issue_activity()}
			</h2>
			{next && (
				<div className="flex flex-col items-center gap-2">
					<Button
						type="button"
						variant="outline"
						disabled={loadingMore}
						onClick={() => void loadMore()}
					>
						{loadingMore && (
							<Loader2Icon data-icon="inline-start" className="animate-spin" />
						)}
						{m.comment_load_earlier()}
					</Button>
					{moreError && <p className="text-sm text-destructive">{moreError}</p>}
				</div>
			)}
			{timeline.length === 0 && (
				<p className="py-10 text-center text-sm text-muted-foreground">
					{m.issue_activity_none()}
				</p>
			)}
			<MessageGroup className="gap-6">
				{timeline.map((item) =>
					item.kind === "activity" ? (
						<Marker
							key={`event-${item.event.id}`}
							variant="border"
							className="items-baseline pb-3 last:border-b-0"
						>
							<MarkerContent className="flex flex-wrap items-baseline gap-x-2">
								<span className="font-medium">
									{item.event.actorKind === "system"
										? m.activity_system()
										: memberName(
												members,
												item.event.actorKind,
												item.event.actorId,
											)}
								</span>
								<span className="text-muted-foreground">
									{(eventLabels[item.event.kind] ?? (() => item.event.kind))()}
								</span>
								<time className="ml-auto text-xs text-muted-foreground">
									{threadTime(item.event.createdAt, locale)}
								</time>
							</MarkerContent>
						</Marker>
					) : (
						<div
							key={`comment-${item.comment.id}`}
							className="flex flex-col gap-4"
						>
							<CommentItem
								comment={item.comment}
								members={members}
								locale={locale}
								conversationId={page.conversationId}
								onReply={setReplyToId}
								latestQuestion={latestQuestion}
								awaitingReply={page.awaitingReply}
								answering={answering}
								canWrite={canWrite}
								onAnswer={onAnswer}
							/>
							{threadById.get(item.comment.id)?.replies.length ? (
								<div className="ml-6 flex flex-col gap-4 border-l pl-4">
									{threadById.get(item.comment.id)?.replies.map((reply) => (
										<CommentItem
											key={reply.id}
											comment={reply}
											members={members}
											locale={locale}
											conversationId={page.conversationId}
											onReply={setReplyToId}
											latestQuestion={latestQuestion}
											awaitingReply={page.awaitingReply}
											answering={answering}
											canWrite={canWrite}
											onAnswer={onAnswer}
										/>
									))}
								</div>
							) : null}
						</div>
					),
				)}
			</MessageGroup>
			{(status === "working" || status === "waiting") && (
				<p className="flex items-center gap-2 text-sm text-muted-foreground">
					{status === "working" ? (
						<>
							<Loader2Icon className="size-4 animate-spin text-signal" />
							{m.comment_agent_working({
								name: page.agent?.name ?? m.comment_agent_none(),
							})}
						</>
					) : (
						<>
							<BotIcon className="size-4" />
							{m.comment_agent_waiting({
								name: page.agent?.name ?? m.comment_agent_none(),
							})}
						</>
					)}
				</p>
			)}
			{answerError && <p className="text-sm text-destructive">{answerError}</p>}
			{canWrite ? (
				<CommentComposer
					projectId={projectId}
					issueId={issueId}
					page={page}
					comments={comments}
					members={members}
					replyToId={replyToId}
					onCancelReply={() => setReplyToId(undefined)}
					onSent={() => setReplyToId(undefined)}
				/>
			) : (
				<p className="text-center text-sm text-muted-foreground">
					{m.comment_read_only()}
				</p>
			)}
		</section>
	);
}

/** The single composer below the timeline: a comment with Attachments, mentions and one submit action. */
export function CommentComposer({
	projectId,
	issueId,
	page,
	comments,
	members,
	replyToId,
	onCancelReply,
	onSent,
}: {
	projectId: string;
	issueId: string;
	page: CommentPage;
	comments: Comment[];
	members: ProjectMember[];
	replyToId?: number;
	onCancelReply: () => void;
	onSent: () => void;
}) {
	const router = useRouter();
	const picker = useRef<HTMLInputElement>(null);
	const textarea = useRef<HTMLTextAreaElement>(null);
	const [text, setText] = useState("");
	const [files, setFiles] = useState<File[]>([]);
	const [mention, setMention] = useState<{
		start: number;
		end: number;
		query: string;
	} | null>(null);
	const [sending, setSending] = useState(false);
	const [error, setError] = useState("");
	const replyTo = comments.find((comment) => comment.id === replyToId);
	const replyName = replyTo ? commentAuthor(replyTo, members) : "";
	const matches = mention
		? members.filter((member) =>
				memberName(members, member.actorKind, member.actorId)
					.toLowerCase()
					.includes(mention.query.toLowerCase()),
			)
		: [];

	function chooseMention(member: ProjectMember) {
		if (!mention) return;
		const name = memberName(members, member.actorKind, member.actorId);
		const caret = mention.start + name.length + 2;
		setText(
			`${text.slice(0, mention.start)}@${name} ${text.slice(mention.end)}`,
		);
		setMention(null);
		requestAnimationFrame(() => {
			textarea.current?.focus();
			textarea.current?.setSelectionRange(caret, caret);
		});
	}

	async function send() {
		if (!text.trim() || sending) return;
		setSending(true);
		setError("");
		try {
			const mentions = mentionTargets(text, members);
			const attachments =
				files.length && page.conversationId
					? await uploadFiles(page.conversationId, files)
					: [];
			await ok(
				api()
					.api.projects({ id: projectId })
					.issues({ issueId })
					.comments.post({
						text,
						replyToId,
						mentions,
						attachments,
					}),
			);
			setText("");
			setFiles([]);
			setMention(null);
			onSent();
			await router.invalidate();
		} catch (e) {
			setError(
				e instanceof Error && e.name === "UploadError"
					? errorText(e)
					: issueErrorText(e),
			);
		} finally {
			setSending(false);
		}
	}

	const mentionNames = mentionTargets(text, members)
		.map((mention) => memberName(members, mention.actorKind, mention.actorId))
		.filter(Boolean);

	return (
		<div className="flex flex-col gap-2">
			{replyToId !== undefined && (
				<div className="flex items-center gap-2 text-sm text-muted-foreground">
					<ReplyIcon className="size-4" />
					{m.comment_reply_to({ name: replyName })}
					<button
						type="button"
						aria-label={m.comment_cancel_reply()}
						onClick={onCancelReply}
					>
						<XIcon className="size-3" />
					</button>
				</div>
			)}
			<MarkdownEditor
				textareaRef={textarea}
				ariaLabel={m.comment_placeholder()}
				placeholder={m.comment_placeholder()}
				value={text}
				rows={3}
				previewVariant="comment"
				mentionNames={mentionNames}
				onModeChange={(next) => {
					if (next === "preview") setMention(null);
				}}
				onChange={(value, caret) => {
					setText(value);
					setMention(mentionAt(value, caret));
				}}
				onKeyDown={(event) => {
					if (event.key === "Escape" && mention) {
						event.preventDefault();
						setMention(null);
						return;
					}
					if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
						event.preventDefault();
						void send();
					}
				}}
				footer={
					<>
						{mention && matches.length > 0 && (
							<div
								aria-label={m.comment_mention()}
								role="listbox"
								className="flex max-h-48 flex-col overflow-y-auto rounded-md border bg-popover p-1 text-sm shadow-md"
							>
								{matches.map((member) => (
									<button
										key={`${member.actorKind}:${member.actorId}`}
										type="button"
										role="option"
										aria-selected={false}
										className="flex w-full items-center gap-2 rounded px-2 py-1 text-left hover:bg-muted"
										onMouseDown={(event) => event.preventDefault()}
										onClick={() => chooseMention(member)}
									>
										{member.actorKind === "agent" && (
											<BotIcon className="size-3.5" />
										)}
										<span>
											{memberName(members, member.actorKind, member.actorId)}
										</span>
									</button>
								))}
							</div>
						)}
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
								disabled={!page.conversationId}
								onClick={() => picker.current?.click()}
							>
								<PlusIcon data-icon="inline-start" />
								{m.attach_files()}
							</Button>
							<div className="ml-auto flex items-center gap-2">
								<Button
									type="button"
									disabled={!text.trim() || sending}
									onClick={() => void send()}
								>
									{sending && (
										<Loader2Icon
											className="animate-spin"
											data-icon="inline-start"
										/>
									)}
									{m.comment_submit()}
								</Button>
							</div>
						</div>
						{error && <p className="text-sm text-destructive">{error}</p>}
					</>
				}
			/>
		</div>
	);
}
