import { useRouter } from "@tanstack/react-router";
import {
	BotIcon,
	FileIcon,
	Loader2Icon,
	PlusIcon,
	ReplyIcon,
	XIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { MessageResponse } from "#/components/ai-elements/message";
import {
	Attachment,
	AttachmentContent,
	AttachmentGroup,
	AttachmentMedia,
	AttachmentTitle,
} from "#/components/ui/attachment";
import { Badge } from "#/components/ui/badge";
import { Bubble, BubbleContent } from "#/components/ui/bubble";
import { Button } from "#/components/ui/button";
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
import { api, ok } from "#/lib/api";
import {
	type Comment,
	type CommentPage,
	commentActivity,
	commentAuthor,
	commentStatus,
	groupComments,
	mentionTargets,
	replyTarget,
} from "#/lib/comments";
import { issueErrorText } from "#/lib/issues";
import { errorText } from "#/lib/save-errors";
import {
	memberName,
	mentionSegments,
	messageText,
	type ProjectMember,
	threadTime,
} from "#/lib/threads";
import { uploadFiles } from "#/lib/uploads";
import { m } from "#/paraglide/messages";
import { getLocale } from "#/paraglide/runtime";

/** One comment: its author, text with mentions highlighted, Attachments and reply control. */
function CommentItem({
	comment,
	members,
	locale,
	conversationId,
	onReply,
}: {
	comment: Comment;
	members: ProjectMember[];
	locale: string;
	conversationId: string | null;
	onReply: (replyToId: number) => void;
}) {
	const name = commentAuthor(comment, members);
	const time = threadTime(comment.createdAt, locale);
	const agent = comment.authorKind === "agent";
	const activity = agent ? commentActivity(comment) : undefined;
	const replyText = agent ? messageText(comment.message) : "";
	const segments = mentionSegments(comment.text, members, comment.mentions);
	return (
		<Message align={agent ? "start" : "end"}>
			<MessageContent>
				<MessageHeader className="flex-wrap gap-2">
					<span className="font-medium text-foreground">
						{name || m.comment_author_unknown()}
					</span>
					{agent && (
						<Badge variant="secondary">
							<BotIcon />
							{m.comment_agent_badge()}
						</Badge>
					)}
					<span>{time}</span>
				</MessageHeader>
				{agent ? (
					<div className="flex w-full flex-col items-start gap-3">
						{replyText && <MessageResponse>{replyText}</MessageResponse>}
						{activity?.question && (
							<div className="flex flex-col items-start gap-2 rounded-xl border bg-muted/40 px-3 py-2">
								<p className="text-xs font-medium text-muted-foreground">
									{m.comment_question()}
								</p>
								<MessageResponse>{activity.question.question}</MessageResponse>
								{(activity.question.suggestions?.length ?? 0) > 0 && (
									<div className="flex flex-wrap items-center gap-2">
										<span className="text-xs text-muted-foreground">
											{m.comment_suggested_replies()}
										</span>
										{activity.question.suggestions?.map((suggestion, i) => (
											// biome-ignore lint/suspicious/noArrayIndexKey: two suggestions may share a text
											<Badge key={`${suggestion}-${i}`} variant="outline">
												{suggestion}
											</Badge>
										))}
									</div>
								)}
							</div>
						)}
						{activity && activity.tools.length > 0 && (
							<details className="text-xs text-muted-foreground">
								<summary className="w-fit cursor-pointer">
									{m.comment_agent_activity_show()}
								</summary>
								<ul className="mt-1 flex flex-col gap-0.5 pl-4">
									{activity.tools.map((tool, i) => (
										// biome-ignore lint/suspicious/noArrayIndexKey: a tool may run more than once
										<li key={`${tool}-${i}`}>
											<code className="font-mono">{tool}</code>
										</li>
									))}
								</ul>
							</details>
						)}
					</div>
				) : (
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
			</MessageContent>
		</Message>
	);
}

/**
 * An Issue's comment feed: the shared hidden Conversation's comments, its Agent's replies and status, and the composer.
 * A Viewer and an archived Project read it without the composer.
 */
export function CommentFeed({
	projectId,
	issueId,
	page,
	members,
	canWrite,
}: {
	projectId: string;
	issueId: string;
	page: CommentPage;
	members: ProjectMember[];
	canWrite: boolean;
}) {
	const router = useRouter();
	const locale = getLocale();
	const [comments, setComments] = useState(page.comments);
	const [next, setNext] = useState(page.next);
	const [loadingMore, setLoadingMore] = useState(false);
	const [moreError, setMoreError] = useState("");
	const threads = groupComments(comments);
	const status = commentStatus(page);
	const [replyToId, setReplyToId] = useState<number | undefined>(undefined);

	// a page from the loader (a new reply, or the feed reloaded) replaces the pages loaded so far
	const pageRef = useRef(page);
	useEffect(() => {
		pageRef.current = page;
		setComments(page.comments);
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
				void router.invalidate();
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
			setComments((current) => [...current, ...result.comments]);
			setNext(result.next);
		} catch (e) {
			setMoreError(issueErrorText(e));
		} finally {
			setLoadingMore(false);
		}
	}

	return (
		<section className="flex flex-col gap-4">
			<h2 className="text-sm font-medium text-muted-foreground">
				{m.comments()}
			</h2>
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
			<div className="flex flex-col gap-6">
				{threads.length === 0 && (
					<p className="py-10 text-center text-sm text-muted-foreground">
						{m.comments_empty()}
					</p>
				)}
				{threads.map((thread) => (
					<div key={thread.comment.id} className="flex flex-col gap-4">
						<CommentItem
							comment={thread.comment}
							members={members}
							locale={locale}
							conversationId={page.conversationId}
							onReply={setReplyToId}
						/>
						{thread.replies.length > 0 && (
							<div className="ml-8 flex flex-col gap-4 border-l pl-4">
								{thread.replies.map((reply) => (
									<CommentItem
										key={reply.id}
										comment={reply}
										members={members}
										locale={locale}
										conversationId={page.conversationId}
										onReply={setReplyToId}
									/>
								))}
							</div>
						)}
					</div>
				))}
			</div>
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
						{m.library_load_more()}
					</Button>
					{moreError && <p className="text-sm text-destructive">{moreError}</p>}
				</div>
			)}
			{canWrite ? (
				<CommentComposer
					projectId={projectId}
					issueId={issueId}
					page={{ ...page, comments }}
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

/** The composer below the feed: a comment, or asking the assigned Agent, with replies, mentions and Attachments. */
export function CommentComposer({
	projectId,
	issueId,
	page,
	members,
	replyToId,
	onCancelReply,
	onSent,
}: {
	projectId: string;
	issueId: string;
	page: CommentPage;
	members: ProjectMember[];
	replyToId?: number;
	onCancelReply: () => void;
	onSent: () => void;
}) {
	const router = useRouter();
	const picker = useRef<HTMLInputElement>(null);
	const [text, setText] = useState("");
	const [files, setFiles] = useState<File[]>([]);
	const [mentionKey, setMentionKey] = useState("");
	const [sending, setSending] = useState(false);
	const [error, setError] = useState("");
	const replyTo = page.comments.find((comment) => comment.id === replyToId);
	const replyName = replyTo ? commentAuthor(replyTo, members) : "";
	const working = commentStatus(page) === "working";

	async function send(wake: boolean) {
		if (!text.trim() || sending) return;
		setSending(true);
		setError("");
		try {
			const mentions = mentionTargets(text, members);
			if (
				wake &&
				page.agent &&
				!mentions.some(
					(mention) =>
						mention.actorKind === "agent" && mention.actorId === page.agent?.id,
				)
			)
				mentions.push({ actorKind: "agent", actorId: page.agent.id });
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

	return (
		<div className="flex flex-col gap-2 rounded-xl border p-3">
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
			<Textarea
				aria-label={m.comment_placeholder()}
				placeholder={m.comment_placeholder()}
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
					disabled={!page.conversationId}
					onClick={() => picker.current?.click()}
				>
					<PlusIcon data-icon="inline-start" />
					{m.attach_files()}
				</Button>
				<Select
					items={members.map((member) => ({
						value: `${member.actorKind}:${member.actorId}`,
						label: memberName(members, member.actorKind, member.actorId),
					}))}
					value={mentionKey || null}
					onValueChange={(value) => {
						if (!value) return;
						const [actorKind, ...id] = value.split(":");
						const name = memberName(
							members,
							actorKind as "user" | "agent",
							id.join(":"),
						);
						setText(
							(current) =>
								`${current}${current && !current.endsWith(" ") ? " " : ""}@${name} `,
						);
						setMentionKey("");
					}}
				>
					<SelectTrigger size="sm" aria-label={m.comment_mention()}>
						<SelectValue placeholder={m.comment_mention()} />
					</SelectTrigger>
					<SelectContent>
						<SelectGroup>
							{members.map((member) => (
								<SelectItem
									key={`${member.actorKind}:${member.actorId}`}
									value={`${member.actorKind}:${member.actorId}`}
								>
									{memberName(members, member.actorKind, member.actorId)}
								</SelectItem>
							))}
						</SelectGroup>
					</SelectContent>
				</Select>
				<div className="ml-auto flex items-center gap-2">
					<Button
						type="button"
						variant="outline"
						disabled={!text.trim() || sending}
						onClick={() => void send(false)}
					>
						{m.comment_submit()}
					</Button>
					<Button
						type="button"
						disabled={!text.trim() || sending || working || !page.agent}
						onClick={() => void send(true)}
					>
						{working ? (
							<Loader2Icon className="animate-spin" data-icon="inline-start" />
						) : (
							<BotIcon data-icon="inline-start" />
						)}
						{m.comment_ask_agent()}
					</Button>
				</div>
			</div>
			{error && <p className="text-sm text-destructive">{error}</p>}
		</div>
	);
}
