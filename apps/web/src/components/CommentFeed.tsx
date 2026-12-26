import type { Message as PiMessage } from "@earendil-works/pi-ai";
import { messageText } from "@orqestra/conversations/shared";
import { useRouter } from "@tanstack/react-router";
import {
	BotIcon,
	CheckIcon,
	FileIcon,
	LinkIcon,
	PlusIcon,
	QuoteIcon,
	ReplyIcon,
	WrenchIcon,
	XIcon,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MessageResponse } from "#/components/ai-elements/message";
import { MarkdownEditor, MarkdownPreview } from "#/components/MarkdownEditor";
import { Alert, AlertDescription } from "#/components/ui/alert";
import {
	Attachment,
	AttachmentAction,
	AttachmentActions,
	AttachmentContent,
	AttachmentGroup,
	AttachmentMedia,
	AttachmentTitle,
} from "#/components/ui/attachment";
import { Badge } from "#/components/ui/badge";
import { Bubble, BubbleContent } from "#/components/ui/bubble";
import { Button } from "#/components/ui/button";
import {
	Command,
	CommandGroup,
	CommandItem,
	CommandList,
} from "#/components/ui/command";
import { Empty, EmptyDescription, EmptyHeader } from "#/components/ui/empty";
import { Marker, MarkerContent } from "#/components/ui/marker";
import {
	Message,
	MessageContent,
	MessageFooter,
	MessageGroup,
	MessageHeader,
} from "#/components/ui/message";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "#/components/ui/popover";
import { Spinner } from "#/components/ui/spinner";
import {
	Trace,
	TraceCollapsible,
	TraceCollapsibleContent,
	TraceCollapsibleTrigger,
	TraceIcon,
	TraceLine,
	TraceTitle,
} from "#/components/ui/trace";
import { useTimeZone } from "#/hooks/use-time-zone";
import { agentStatus } from "#/lib/agents";
import { api, ok } from "#/lib/api";
import {
	type Comment,
	type CommentDraftState,
	type CommentPage,
	commentActivity,
	commentAuthor,
	commentDraftsVersion,
	commentSubmissionKey,
	completeCommentSubmission,
	type DraftOwner,
	deliverableEvidenceState,
	ensureCommentSubmission,
	groupComments,
	hasStoppableExecutions,
	type IssueDeliverable,
	mentionTargets,
	questionStates,
	readCommentDraft,
	replyTarget,
	respondingAgents,
	saveCommentDraft,
	setCommentError,
	subscribeCommentDrafts,
} from "#/lib/comments";
import { mergeCommentPages, mergeTimeline } from "#/lib/issue-timeline";
import {
	type IssueEvent,
	issueErrorText,
	issueHash,
	issueStatusChangeText,
} from "#/lib/issues";
import { activityKindLabel } from "#/lib/labels";
import { errorText } from "#/lib/save-errors";
import {
	memberMentionHandle,
	memberName,
	threadTime,
	type WorkspaceMember,
} from "#/lib/threads";
import { uploadFiles } from "#/lib/uploads";
import { m } from "#/paraglide/messages";
import { getLocale } from "#/paraglide/runtime";

/** The mention token `@` starts before the caret, if the caret sits in one. */
function mentionAt(text: string, caret: number | null) {
	const end = caret ?? text.length;
	const match = /(^|\s)@([^\s@]*)$/.exec(text.slice(0, end));
	if (!match) return null;
	return { start: match.index + match[1].length, end, query: match[2] };
}

/** One Agent Question: its text, state and suggested replies. */
export function AgentQuestionCard({
	id,
	author,
	question,
	suggestions,
	status,
	answering,
	canWrite,
	onAnswer,
}: {
	id?: string;
	author?: string;
	question: string;
	suggestions: string[];
	status: "waiting" | "answered" | "withdrawn" | null;
	answering: string | null;
	canWrite: boolean;
	onAnswer: (text: string) => void;
}) {
	return (
		<Bubble
			id={id}
			tabIndex={id ? -1 : undefined}
			variant="outline"
			className="max-w-full self-start outline-none"
		>
			<BubbleContent className="flex w-full flex-col items-start gap-2">
				<div className="flex flex-wrap items-center gap-2">
					<p className="text-xs font-medium text-muted-foreground">
						{m.comment_question()}
						{author ? ` · ${author}` : ""}
					</p>
					{status && (
						<Badge variant={status === "waiting" ? "default" : "outline"}>
							{status === "waiting"
								? m.comment_question_waiting()
								: status === "withdrawn"
									? m.comment_question_withdrawn()
									: m.comment_question_answered()}
						</Badge>
					)}
				</div>
				<MessageResponse>{question}</MessageResponse>
				{suggestions.length > 0 && (
					<div className="flex flex-wrap items-center gap-2">
						<span className="text-xs text-muted-foreground">
							{m.comment_suggested_replies()}
						</span>
						{suggestions.map((suggestion, i) =>
							status === "waiting" ? (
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
										<Spinner data-icon="inline-start" />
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
			</BubbleContent>
		</Bubble>
	);
}

/** The Attachments of a comment or deliverable, linked to the Conversation's files. */
function CommentAttachments({
	attachments,
	conversationId,
}: {
	attachments: Comment["attachments"];
	conversationId: string | null;
}) {
	if (!attachments.length) return null;
	return (
		<AttachmentGroup aria-label={m.attachments()} role="list">
			{attachments.map((attachment) => (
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
	);
}

/** One comment: its author, text with mentions highlighted, Attachments and reply control, all left-aligned. */
function CommentItem({
	comment,
	members,
	locale,
	conversationId,
	onReply,
	questionStatus,
	isAnchorQuestion,
	hideQuestionCard,
	answering,
	canWrite,
	onAnswer,
	onCite,
}: {
	comment: Comment;
	members: WorkspaceMember[];
	locale: string;
	conversationId: string | null;
	onReply: (replyToId: number) => void;
	questionStatus: "waiting" | "answered" | "withdrawn" | null;
	isAnchorQuestion: boolean;
	hideQuestionCard?: boolean;
	answering: string | null;
	canWrite: boolean;
	onAnswer: (text: string) => void;
	onCite?: (comment: Comment) => void;
}) {
	const timeZone = useTimeZone();
	const name = commentAuthor(comment, members);
	const time = threadTime(comment.createdAt, locale, timeZone);
	const agent = comment.authorKind === "agent";
	const activity = agent ? commentActivity(comment) : undefined;
	const replyText = agent ? messageText(comment.message as PiMessage) : "";
	const mentionNames = comment.mentions
		.map((mention) => {
			const member = members.find(
				(candidate) =>
					candidate.actorKind === mention.actorKind &&
					candidate.actorId === mention.actorId,
			);
			return member
				? memberMentionHandle(members, member)
				: memberName(members, mention.actorKind, mention.actorId);
		})
		.filter(Boolean);
	const directed = comment.agentMessage ?? null;
	const directedFrom = directed
		? memberName(members, "agent", directed.fromAgentId)
		: "";
	const directedTo = directed
		? memberName(members, "agent", directed.toAgentId)
		: "";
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
				{directed ? (
					<div className="flex w-full flex-col items-start gap-2">
						<Trace>
							<TraceCollapsible>
								<TraceCollapsibleTrigger>
									<TraceLine
										status={directed.status === "blocked" ? "error" : undefined}
									>
										<TraceIcon>
											<BotIcon />
										</TraceIcon>
										<TraceTitle>
											{directed.kind === "ask"
												? m.comment_agent_message_ask({
														from: directedFrom,
														to: directedTo,
													})
												: m.comment_agent_message_reply({
														from: directedFrom,
														to: directedTo,
													})}
										</TraceTitle>
										{directed.status === "blocked" && (
											<Badge variant="destructive">
												{m.comment_agent_message_blocked()}
											</Badge>
										)}
									</TraceLine>
								</TraceCollapsibleTrigger>
								<TraceCollapsibleContent>
									<dl className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-1 text-xs">
										<dt>{m.comment_agent_message_kind()}</dt>
										<dd>
											{directed.kind === "ask"
												? m.comment_agent_message_kind_ask()
												: m.comment_agent_message_kind_reply()}
										</dd>
										<dt>{m.comment_agent_message_time()}</dt>
										<dd>
											<time>{time}</time>
										</dd>
										<dt>{m.comment_agent_message_from()}</dt>
										<dd>{directedFrom}</dd>
										<dt>{m.comment_agent_message_to()}</dt>
										<dd>{directedTo}</dd>
										<dt>{m.comment_agent_message_request()}</dt>
										<dd>
											<code className="font-mono">{directed.requestId}</code>
										</dd>
									</dl>
									<MessageResponse>{comment.text}</MessageResponse>
								</TraceCollapsibleContent>
							</TraceCollapsible>
						</Trace>
					</div>
				) : agent ? (
					<div className="flex w-full flex-col items-start gap-3">
						{replyText && <MessageResponse>{replyText}</MessageResponse>}
						{activity?.question && !hideQuestionCard && (
							<AgentQuestionCard
								id={isAnchorQuestion ? "issue-question" : undefined}
								question={activity.question.question}
								suggestions={activity.question.suggestions ?? []}
								status={questionStatus}
								answering={answering}
								canWrite={canWrite}
								onAnswer={onAnswer}
							/>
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
				<CommentAttachments
					attachments={comment.attachments}
					conversationId={conversationId}
				/>
				<MessageFooter className="flex-wrap gap-1 px-0">
					{canWrite && (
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
					)}
					{canWrite && onCite && comment.text.trim() && (
						<Button
							type="button"
							variant="ghost"
							size="sm"
							className="w-fit"
							onClick={() => onCite(comment)}
						>
							<QuoteIcon data-icon="inline-start" />
							{m.comment_cite()}
						</Button>
					)}
				</MessageFooter>
			</MessageContent>
		</Message>
	);
}

/**
 * An Issue's Activity timeline: activity events and comments oldest first, with replies nested under their comment,
 * each Agent's execution status and one composer. A Viewer and an archived Workspace read it without the composer.
 */
export function IssueTimeline({
	workspaceId,
	issueId,
	page,
	anchorComments,
	activity,
	members,
	currentUserId,
	canWrite,
	onAnswer,
	onTakeOverExecution,
	onCite,
	answering = null,
	answerError,
}: {
	workspaceId: string;
	issueId: string;
	page: CommentPage;
	/** Comments fetched by exact id for a deep link beyond the loaded newest page. */
	anchorComments?: Comment[];
	activity: IssueEvent[];
	members: WorkspaceMember[];
	currentUserId: string;
	canWrite: boolean;
	onAnswer: (text: string, comment: Comment) => void;
	onTakeOverExecution?: (conversationId: string) => void;
	onCite?: (comment: Comment) => void;
	answering?: string | null;
	answerError?: string;
}) {
	const router = useRouter();
	const locale = getLocale();
	const timeZone = useTimeZone();
	const [comments, setComments] = useState(page.comments);
	const [next, setNext] = useState(page.next);
	const [loadingMore, setLoadingMore] = useState(false);
	const [moreError, setMoreError] = useState("");
	const draftOwner = useMemo<DraftOwner>(
		() => ({ userId: currentUserId, workspaceId, issueId }),
		[currentUserId, workspaceId, issueId],
	);
	const [replyToId, setReplyToIdState] = useState<number | undefined>(
		() => readCommentDraft(draftOwner)?.replyToId,
	);
	const setReplyToId = (id: number | undefined) => {
		const stored = readCommentDraft(draftOwner);
		saveCommentDraft(draftOwner, {
			text: stored?.text ?? "",
			replyToId: id,
			files: stored?.files ?? [],
		});
		setReplyToIdState(id);
	};
	useEffect(() => {
		return subscribeCommentDrafts(() => {
			setReplyToIdState(readCommentDraft(draftOwner)?.replyToId);
		});
	}, [draftOwner]);
	const [stopping, setStopping] = useState<string | null>(null);
	const [stopError, setStopError] = useState("");
	const pageRef = useRef(page);
	const questions = page.questions;
	const hasQuestionPanel = questions.some(
		(question) => question.status === "pending",
	);
	const allComments = useMemo(
		() =>
			anchorComments?.length
				? mergeCommentPages(comments, anchorComments)
				: comments,
		[comments, anchorComments],
	);
	const feedComments = allComments.filter((comment) => !comment.deliverable);
	const threads = groupComments(feedComments);
	const threadById = new Map(
		threads.map((thread) => [thread.comment.id, thread]),
	);
	const timeline = mergeTimeline(
		threads.map((thread) => thread.comment),
		activity,
	);
	const states = questionStates(allComments, page.executions, questions);
	const questionComments = allComments.filter(
		(comment) => commentActivity(comment).question,
	);
	const anchorQuestionId =
		[...questionComments]
			.sort((a, b) => b.id - a.id)
			.find((comment) => states.get(comment.id) === "waiting")?.id ??
		[...questionComments].sort((a, b) => b.id - a.id)[0]?.id ??
		null;

	// a page from the loader keeps the history loaded so far; the Issue's key remounts this for another Issue
	useEffect(() => {
		pageRef.current = page;
		setComments((current) => mergeCommentPages(current, page.comments));
		setNext(page.next);
	}, [page]);

	// the shared feed receives every execution's public events, so one subscription follows all of them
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
						match.routeId === "/_app/workspaces_/$workspaceId/issues/$issueId",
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
					.api.workspaces({ id: workspaceId })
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

	async function stopExecution(conversationId: string) {
		if (!canWrite || stopping !== null) return;
		setStopping(conversationId);
		setStopError("");
		try {
			await ok(
				api()
					.api.workspaces({ id: workspaceId })
					.issues({ issueId })
					.executions({ conversationId })
					.stop.post(),
			);
			await router.invalidate();
		} catch (e) {
			setStopError(issueErrorText(e));
		} finally {
			setStopping(null);
		}
	}

	async function stopAll() {
		if (!canWrite || stopping !== null) return;
		setStopping("all");
		setStopError("");
		try {
			await ok(
				api()
					.api.workspaces({ id: workspaceId })
					.issues({ issueId })
					.stop.post(),
			);
			await router.invalidate();
		} catch (e) {
			setStopError(issueErrorText(e));
		} finally {
			setStopping(null);
		}
	}

	return (
		<section id="issue-discussion" className="flex flex-col gap-4">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<h2 className="text-sm font-medium text-muted-foreground">
					{m.issue_activity()}
				</h2>
				{canWrite && hasStoppableExecutions(page.executions) && (
					<Button
						type="button"
						variant="outline"
						size="sm"
						disabled={stopping !== null}
						onClick={() => void stopAll()}
					>
						{stopping === "all" && <Spinner data-icon="inline-start" />}
						{m.comment_stop_all()}
					</Button>
				)}
			</div>
			{next && (
				<div className="flex flex-col items-center gap-2">
					<Button
						type="button"
						variant="outline"
						disabled={loadingMore}
						onClick={() => void loadMore()}
					>
						{loadingMore && <Spinner data-icon="inline-start" />}
						{m.comment_load_earlier()}
					</Button>
					{moreError && (
						<Alert variant="destructive" className="w-full">
							<AlertDescription>{moreError}</AlertDescription>
						</Alert>
					)}
				</div>
			)}
			{timeline.length === 0 && (
				<Empty className="p-6">
					<EmptyHeader>
						<EmptyDescription>{m.issue_activity_none()}</EmptyDescription>
					</EmptyHeader>
				</Empty>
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
									{item.event.kind === "status_changed"
										? (issueStatusChangeText(item.event.payload) ??
											m.activity_status_changed())
										: activityKindLabel(item.event.kind)}
								</span>
								<time className="ml-auto text-xs text-muted-foreground">
									{threadTime(item.event.createdAt, locale, timeZone)}
								</time>
							</MarkerContent>
						</Marker>
					) : (
						<div
							key={`comment-${item.comment.id}`}
							className="flex flex-col gap-4"
						>
							<div
								id={issueHash("comment", item.comment.id)}
								tabIndex={-1}
								className="scroll-mt-24 rounded-md outline-none"
							>
								<CommentItem
									comment={item.comment}
									members={members}
									locale={locale}
									conversationId={page.conversationId}
									onReply={setReplyToId}
									questionStatus={states.get(item.comment.id) ?? null}
									isAnchorQuestion={
										!hasQuestionPanel && item.comment.id === anchorQuestionId
									}
									hideQuestionCard={
										hasQuestionPanel &&
										questions.some(
											(question) =>
												question.status === "pending" &&
												question.publicMessageId === item.comment.id,
										)
									}
									answering={answering}
									canWrite={canWrite}
									onAnswer={(text) => onAnswer(text, item.comment)}
									onCite={onCite}
								/>
							</div>
							{threadById.get(item.comment.id)?.replies.length ? (
								<div className="ml-6 flex flex-col gap-4 border-l pl-4">
									{threadById.get(item.comment.id)?.replies.map((reply) => (
										<div
											key={reply.id}
											id={issueHash("comment", reply.id)}
											tabIndex={-1}
											className="scroll-mt-24 rounded-md outline-none"
										>
											<CommentItem
												comment={reply}
												members={members}
												locale={locale}
												conversationId={page.conversationId}
												onReply={setReplyToId}
												questionStatus={states.get(reply.id) ?? null}
												isAnchorQuestion={
													!hasQuestionPanel && reply.id === anchorQuestionId
												}
												answering={answering}
												canWrite={canWrite}
												onAnswer={(text) => onAnswer(text, reply)}
												onCite={onCite}
											/>
										</div>
									))}
								</div>
							) : null}
						</div>
					),
				)}
			</MessageGroup>
			{page.executions.map((execution) => {
				const name = execution.name;
				const status = agentStatus(execution);
				const stopButton =
					canWrite && !execution.stopped ? (
						<Button
							key={`stop-${execution.conversationId}`}
							type="button"
							variant="ghost"
							size="sm"
							disabled={stopping !== null}
							onClick={() => void stopExecution(execution.conversationId)}
						>
							{stopping === execution.conversationId && (
								<Spinner data-icon="inline-start" />
							)}
							{m.comment_stop_execution({ name })}
						</Button>
					) : null;
				const takeOverButton =
					canWrite && !execution.stopped && onTakeOverExecution ? (
						<Button
							key={`take-over-${execution.conversationId}`}
							type="button"
							variant="outline"
							size="sm"
							disabled={stopping !== null}
							onClick={() => onTakeOverExecution(execution.conversationId)}
						>
							{m.comment_take_over({ name })}
						</Button>
					) : null;
				const anchor = {
					key: execution.conversationId,
					id: issueHash("execution", execution.conversationId),
					tabIndex: -1,
					className:
						"flex scroll-mt-24 flex-wrap items-center gap-2 text-sm outline-none",
				};
				if (execution.stopped)
					return (
						<p
							{...anchor}
							className={`${anchor.className} text-muted-foreground`}
						>
							<BotIcon className="size-4" />
							{m.comment_executions_stopped({ name })}
						</p>
					);
				if (status === "failed")
					return (
						<p {...anchor} className={`${anchor.className} text-destructive`}>
							<BotIcon className="size-4" />
							{m.comment_executions_failed({ name })}
							{takeOverButton}
							{stopButton}
						</p>
					);
				if (status === "running")
					return (
						<p
							{...anchor}
							className={`${anchor.className} text-muted-foreground`}
						>
							<Spinner className="text-signal" />
							{m.comment_executions_working({ name })}
							{takeOverButton}
							{stopButton}
						</p>
					);
				if (status === "waiting")
					return (
						<p
							{...anchor}
							className={`${anchor.className} text-muted-foreground`}
						>
							<BotIcon className="size-4" />
							{m.comment_executions_waiting({ name })}
							{takeOverButton}
							{stopButton}
						</p>
					);
				return null;
			})}
			{stopError && (
				<Alert variant="destructive">
					<AlertDescription>{stopError}</AlertDescription>
				</Alert>
			)}
			{answerError && (
				<Alert variant="destructive">
					<AlertDescription>{answerError}</AlertDescription>
				</Alert>
			)}
			{canWrite ? (
				<CommentComposer
					workspaceId={workspaceId}
					issueId={issueId}
					owner={draftOwner}
					page={page}
					comments={allComments}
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

/** The Issue's explicit human-facing deliveries: public comments, files and links with review and continuation actions. */
export function DeliverableList({
	workspaceId,
	issueId,
	conversationId,
	deliverables,
	members,
	bodyVersion,
	canWrite,
	canTrigger,
	onContinue,
	onTakeOver,
}: {
	workspaceId: string;
	issueId: string;
	conversationId: string | null;
	deliverables: IssueDeliverable[];
	members: WorkspaceMember[];
	/** The Issue's current bodyVersion, to show whether a delivery's basis or review still matches. */
	bodyVersion: number;
	canWrite: boolean;
	/** Whether the Issue is open for continuing or taking over its deliverables. */
	canTrigger: boolean;
	onContinue: () => void;
	onTakeOver: (deliverable: IssueDeliverable) => void;
}) {
	const router = useRouter();
	const locale = getLocale();
	const timeZone = useTimeZone();
	const [reviewing, setReviewing] = useState<string | null>(null);
	const [error, setError] = useState("");
	if (!deliverables.length) return null;
	async function review(id: string) {
		if (!canWrite || reviewing !== null) return;
		setReviewing(id);
		setError("");
		try {
			await ok(
				api()
					.api.workspaces({ id: workspaceId })
					.issues({ issueId })
					.deliverables({ deliverableId: id })
					.review.post({ bodyVersion }),
			);
			await router.invalidate();
		} catch (e) {
			setError(issueErrorText(e));
		} finally {
			setReviewing(null);
		}
	}
	return (
		<section
			id="issue-deliverables"
			aria-label={m.deliverable_section()}
			className="flex flex-col gap-3"
		>
			<h2 className="text-sm font-medium text-muted-foreground">
				{m.deliverable_section()}
			</h2>
			{error && (
				<Alert variant="destructive">
					<AlertDescription>{error}</AlertDescription>
				</Alert>
			)}
			<div className="flex flex-col gap-4">
				{deliverables.map((deliverable) => {
					const deliverer = memberName(members, "agent", deliverable.agentId);
					const reviewer = deliverable.reviewedById
						? memberName(members, "user", deliverable.reviewedById)
						: "";
					const evidence = deliverableEvidenceState(deliverable, bodyVersion);
					return (
						<article
							key={deliverable.id}
							id={issueHash(
								"delivery",
								deliverable.publicMessageId ?? deliverable.id,
							)}
							tabIndex={-1}
							className="flex scroll-mt-24 flex-col gap-3 rounded-xl border bg-muted/10 p-4 outline-none"
						>
							<header className="flex flex-wrap items-center gap-2 text-sm">
								<span className="font-medium">{deliverer}</span>
								<Badge variant="default">{m.deliverable_badge()}</Badge>
								<span className="text-xs text-muted-foreground">
									{m.deliverable_from({ name: deliverer })}
								</span>
								<Badge variant="outline">
									{evidence.basis === "unknown"
										? m.deliverable_basis_unknown()
										: evidence.basis === "older"
											? m.deliverable_basis_older({
													version: deliverable.basisBodyVersion ?? 0,
													current: bodyVersion,
												})
											: m.deliverable_basis_current({
													version: deliverable.basisBodyVersion ?? bodyVersion,
												})}
								</Badge>
								{deliverable.reviewedAt && (
									<>
										<Badge variant="outline">
											<CheckIcon />
											{reviewer
												? m.deliverable_reviewed_by({ name: reviewer })
												: m.deliverable_reviewed()}
										</Badge>
										{evidence.review === "unknown" && (
											<Badge variant="outline">
												{m.deliverable_review_unknown()}
											</Badge>
										)}
										{evidence.review === "older" && (
											<Badge variant="outline">
												{m.deliverable_review_older({
													version: deliverable.reviewedBodyVersion ?? 0,
													current: bodyVersion,
												})}
											</Badge>
										)}
									</>
								)}
								<time className="ml-auto text-xs text-muted-foreground">
									{threadTime(deliverable.createdAt, locale, timeZone)}
								</time>
							</header>
							<p className="text-xs text-muted-foreground">
								{m.deliverable_source({ name: deliverer })}
							</p>
							{deliverable.text && (
								<MessageResponse>{deliverable.text}</MessageResponse>
							)}
							<CommentAttachments
								attachments={deliverable.attachments}
								conversationId={conversationId}
							/>
							{deliverable.links.length > 0 && (
								<ul className="flex flex-col gap-1 text-sm">
									{deliverable.links.map((link) => (
										<li key={link.id}>
											<a
												href={link.url}
												target="_blank"
												rel="noreferrer"
												className="inline-flex items-center gap-1 underline underline-offset-2"
											>
												<LinkIcon className="size-3.5" />
												{link.title || link.url}
											</a>
										</li>
									))}
								</ul>
							)}
							{canWrite && (
								<div className="flex flex-wrap items-center gap-2">
									{!deliverable.reviewedAt && (
										<Button
											type="button"
											variant="outline"
											size="sm"
											disabled={reviewing !== null}
											onClick={() => void review(deliverable.id)}
										>
											{reviewing === deliverable.id && (
												<Spinner data-icon="inline-start" />
											)}
											<CheckIcon data-icon="inline-start" />
											{m.deliverable_mark_reviewed()}
										</Button>
									)}
									{canTrigger && (
										<>
											<Button
												type="button"
												variant="ghost"
												size="sm"
												onClick={onContinue}
											>
												{m.deliverable_continue()}
											</Button>
											<Button
												type="button"
												variant="ghost"
												size="sm"
												onClick={() => onTakeOver(deliverable)}
											>
												{m.deliverable_take_over({ name: deliverer })}
											</Button>
										</>
									)}
								</div>
							)}
						</article>
					);
				})}
			</div>
		</section>
	);
}

/** The single composer below the timeline: a comment with Attachments, mentions and one submit action. */
export function CommentComposer({
	workspaceId,
	issueId,
	owner,
	page,
	comments,
	members,
	replyToId,
	onCancelReply,
	onSent,
}: {
	workspaceId: string;
	issueId: string;
	owner: DraftOwner;
	page: CommentPage;
	comments: Comment[];
	members: WorkspaceMember[];
	replyToId?: number;
	onCancelReply: () => void;
	onSent: () => void;
}) {
	const router = useRouter();
	const picker = useRef<HTMLInputElement>(null);
	const textarea = useRef<HTMLTextAreaElement>(null);
	const mentionList = useRef<HTMLDivElement>(null);
	const initial = useRef<CommentDraftState | undefined>(
		readCommentDraft(owner),
	);
	const [text, setText] = useState(initial.current?.text ?? "");
	const [files, setFiles] = useState<File[]>(initial.current?.files ?? []);
	const [mention, setMention] = useState<{
		start: number;
		end: number;
		query: string;
	} | null>(null);
	const [sending, setSending] = useState(false);
	const [error, setError] = useState(initial.current?.error ?? "");
	const [receipt, setReceipt] = useState("");
	const writtenVersion = useRef(commentDraftsVersion());
	const writing = useRef(false);
	const replyTo = comments.find((comment) => comment.id === replyToId);
	const replyName = replyTo ? commentAuthor(replyTo, members) : "";
	const responding = respondingAgents(text, members);

	const persistDraft = useCallback(
		(next: { text?: string; replyToId?: number; files?: File[] }) => {
			writing.current = true;
			saveCommentDraft(owner, {
				text: next.text ?? text,
				replyToId: "replyToId" in next ? next.replyToId : replyToId,
				files: next.files ?? files,
			});
			writtenVersion.current = commentDraftsVersion();
			writing.current = false;
		},
		[owner, text, replyToId, files],
	);

	// every edit is kept in this page session for this User, Workspace and Issue only
	useEffect(() => {
		persistDraft({});
	}, [persistDraft]);

	useEffect(() => {
		return subscribeCommentDrafts(() => {
			if (writing.current) return;
			const version = commentDraftsVersion();
			if (version === writtenVersion.current) return;
			writtenVersion.current = version;
			const stored = readCommentDraft(owner);
			if (!stored) {
				setText("");
				setFiles([]);
				setError("");
				return;
			}
			setText(stored.text);
			setFiles(stored.files);
			setError(stored.error ?? "");
		});
	}, [owner]);
	const matches = mention
		? members.filter((member) =>
				memberName(members, member.actorKind, member.actorId)
					.toLowerCase()
					.includes(mention.query.toLowerCase()),
			)
		: [];

	function chooseMention(member: WorkspaceMember) {
		if (!mention) return;
		const name = memberMentionHandle(members, member);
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
		setReceipt("");
		const key = commentSubmissionKey({ text, replyToId, files });
		persistDraft({});
		const submission = ensureCommentSubmission(owner);
		try {
			const mentions = mentionTargets(text, members);
			const attachments =
				files.length && page.conversationId
					? await uploadFiles(page.conversationId, files)
					: [];
			const result = await ok(
				api()
					.api.workspaces({ id: workspaceId })
					.issues({ issueId })
					.comments.post({
						text,
						replyToId,
						mentions,
						attachments,
						submissionId: submission?.id,
					}),
			);
			writing.current = true;
			const cleared = completeCommentSubmission(owner, key);
			writtenVersion.current = commentDraftsVersion();
			writing.current = false;
			setError("");
			if (cleared) {
				setText("");
				setFiles([]);
				setMention(null);
				onSent();
			}
			const names = (result.targets ?? [])
				.map((target) => memberName(members, "agent", target.agentId))
				.filter(Boolean);
			if (names.length)
				setReceipt(m.comment_delivery_sent({ names: names.join("、") }));
			await router.invalidate();
		} catch (e) {
			const message =
				e instanceof Error && e.name === "UploadError"
					? errorText(e)
					: issueErrorText(e);
			setError(message);
			writing.current = true;
			setCommentError(owner, key, message);
			writtenVersion.current = commentDraftsVersion();
			writing.current = false;
		} finally {
			setSending(false);
		}
	}

	const mentionNames = mentionTargets(text, members)
		.map((mention) => {
			const member = members.find(
				(candidate) =>
					candidate.actorKind === mention.actorKind &&
					candidate.actorId === mention.actorId,
			);
			return member
				? memberMentionHandle(members, member)
				: memberName(members, mention.actorKind, mention.actorId);
		})
		.filter(Boolean);

	return (
		<div id="issue-comment-composer" className="flex flex-col gap-2">
			{replyToId !== undefined && (
				<div className="flex items-center gap-2 text-sm text-muted-foreground">
					<ReplyIcon className="size-4" />
					{m.comment_reply_to({ name: replyName })}
					<Button
						type="button"
						variant="ghost"
						size="icon-xs"
						aria-label={m.comment_cancel_reply()}
						onClick={onCancelReply}
					>
						<XIcon />
					</Button>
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
						return;
					}
					if (
						mention &&
						matches.length > 0 &&
						(event.key === "ArrowDown" ||
							event.key === "ArrowUp" ||
							event.key === "Enter")
					) {
						const root =
							mentionList.current?.querySelector<HTMLElement>("[cmdk-root]");
						if (!root) return;
						event.preventDefault();
						root.dispatchEvent(
							new KeyboardEvent("keydown", {
								key: event.key,
								bubbles: true,
								cancelable: true,
							}),
						);
					}
				}}
				footer={
					<>
						{mention && matches.length > 0 && (
							<Popover
								open
								onOpenChange={(open) => {
									if (!open) setMention(null);
								}}
							>
								<PopoverTrigger
									render={<span className="sr-only" aria-hidden="true" />}
								/>
								<PopoverContent
									align="start"
									side="top"
									initialFocus={false}
									finalFocus={false}
									className="w-64 gap-0 p-0"
								>
									<div ref={mentionList}>
										<Command
											shouldFilter={false}
											aria-label={m.comment_mention()}
											className="rounded-xl bg-transparent"
										>
											<CommandList
												aria-label={m.comment_mention()}
												className="max-h-48"
											>
												<CommandGroup>
													{matches.map((member) => (
														<CommandItem
															key={`${member.actorKind}:${member.actorId}`}
															value={`${member.actorKind}:${member.actorId}`}
															onSelect={() => chooseMention(member)}
														>
															{member.actorKind === "agent" && <BotIcon />}
															<span>
																{memberMentionHandle(members, member)}
															</span>
															{member.actorKind === "agent" &&
																member.sponsorUserId && (
																	<span className="ml-auto text-xs text-muted-foreground">
																		{memberName(
																			members,
																			"user",
																			member.sponsorUserId,
																		)}
																	</span>
																)}
														</CommandItem>
													))}
												</CommandGroup>
											</CommandList>
										</Command>
									</div>
								</PopoverContent>
							</Popover>
						)}
						{responding.length > 0 && (
							<div
								role="status"
								aria-live="polite"
								className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground"
							>
								<span>{m.comment_responding_agents()}</span>
								{responding.map(({ member, name, sponsor }) => (
									<Badge
										key={`${member.actorKind}:${member.actorId}`}
										variant="outline"
										className="gap-1"
									>
										<BotIcon />
										<span>{name}</span>
										{sponsor && (
											<span className="font-normal text-muted-foreground">
												{m.issue_agent_sponsor({ name: sponsor })}
											</span>
										)}
									</Badge>
								))}
							</div>
						)}
						{receipt && (
							<div
								role="status"
								aria-live="polite"
								className="text-xs text-muted-foreground"
							>
								{receipt}
							</div>
						)}
						{files.length > 0 && (
							<AttachmentGroup>
								{files.map((file, i) => {
									const key = `${file.name}-${i}`;
									return (
										<Attachment
											key={key}
											size="xs"
											state={sending ? "uploading" : "idle"}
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
													disabled={sending}
													onClick={() =>
														setFiles(files.filter((f) => f !== file))
													}
												>
													<XIcon />
												</AttachmentAction>
											</AttachmentActions>
										</Attachment>
									);
								})}
							</AttachmentGroup>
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
									{sending && <Spinner data-icon="inline-start" />}
									{m.comment_submit()}
								</Button>
							</div>
						</div>
						{error && (
							<Alert variant="destructive">
								<AlertDescription>{error}</AlertDescription>
							</Alert>
						)}
					</>
				}
			/>
		</div>
	);
}
