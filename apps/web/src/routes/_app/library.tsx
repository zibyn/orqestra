import { createFileRoute, Link } from "@tanstack/react-router";
import {
	DownloadIcon,
	FileArchiveIcon,
	FileIcon,
	FileSpreadsheetIcon,
	FileTextIcon,
	ImageIcon,
	LibraryIcon,
	Loader2Icon,
	type LucideIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
	ConsolePage,
	DeleteButton,
	FormSheet,
	Item,
	ItemList,
	useSheet,
} from "#/components/ConsolePage";
import { Alert, AlertDescription } from "#/components/ui/alert";
import { Button } from "#/components/ui/button";
import { FieldError } from "#/components/ui/field";
import { Input } from "#/components/ui/input";
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/components/ui/select";
import { Skeleton } from "#/components/ui/skeleton";
import { api, ok } from "#/lib/api";
import {
	deleteFile,
	displayName,
	type FileKind,
	type FileOrigin,
	fileDate,
	fileSize,
	kindLabel,
	kinds,
	type LibraryFile,
	originLabel,
	previewError,
} from "#/lib/library";
import { errorText } from "#/lib/save-errors";
import { m } from "#/paraglide/messages";

const filesApi = () => api().api.files;

type OriginFilter = "all" | FileOrigin;
type KindFilter = "all" | FileKind;
type Status = "loading" | "ready" | "error";

export const Route = createFileRoute("/_app/library")({
	component: LibraryPage,
});

/** The kinds' icons; an image shows its thumbnail instead. */
const kindIcons: Record<FileKind, LucideIcon> = {
	image: ImageIcon,
	pdf: FileTextIcon,
	text: FileTextIcon,
	office: FileSpreadsheetIcon,
	archive: FileArchiveIcon,
	other: FileIcon,
};

/** The User's Library: every File they uploaded or an Agent attached, searched, filtered, previewed, downloaded and deleted. */
function LibraryPage() {
	const [files, setFiles] = useState<LibraryFile[]>([]);
	const [next, setNext] = useState<string>();
	const [status, setStatus] = useState<Status>("loading");
	const [search, setSearch] = useState("");
	const [q, setQ] = useState("");
	const [origin, setOrigin] = useState<OriginFilter>("all");
	const [kind, setKind] = useState<KindFilter>("all");
	const [reload, setReload] = useState(0);
	const [loadingMore, setLoadingMore] = useState(false);
	const [moreError, setMoreError] = useState("");
	const [actionError, setActionError] = useState("");
	const [busy, setBusy] = useState<string>();
	const sheet = useSheet<LibraryFile>();
	// bumped whenever the list is replaced, so a load-more that answers late is dropped
	const generation = useRef(0);

	// typing waits until the User pauses, so a search is one request, not one per keystroke
	useEffect(() => {
		const id = setTimeout(() => setQ(search.trim().slice(0, 100)), 250);
		return () => clearTimeout(id);
	}, [search]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: reload asks for the first page again after a delete
	useEffect(() => {
		let cancelled = false;
		generation.current += 1;
		setLoadingMore(false);
		const query = {
			q: q || undefined,
			origin: origin === "all" ? undefined : origin,
			kind: kind === "all" ? undefined : kind,
		};
		setStatus("loading");
		setFiles([]);
		setNext(undefined);
		setMoreError("");
		setActionError("");
		ok(filesApi().get({ query }))
			.then((data) => {
				if (cancelled) return;
				setFiles(data.files);
				setNext(data.next);
				setStatus("ready");
			})
			.catch(() => {
				if (!cancelled) setStatus("error");
			});
		return () => {
			cancelled = true;
		};
		// the first page again whenever the search or a filter changes, or a File was deleted
	}, [q, origin, kind, reload]);

	async function loadMore() {
		if (!next || loadingMore) return;
		const startedIn = generation.current;
		setLoadingMore(true);
		setMoreError("");
		try {
			const data = await ok(
				filesApi().get({
					query: {
						q: q || undefined,
						origin: origin === "all" ? undefined : origin,
						kind: kind === "all" ? undefined : kind,
						cursor: next,
					},
				}),
			);
			// the list was replaced while this page was in flight: it belongs to the old query
			if (generation.current !== startedIn) return;
			setFiles((current) => [...current, ...data.files]);
			setNext(data.next);
		} catch {
			if (generation.current === startedIn)
				setMoreError(m.library_load_failed());
		} finally {
			if (generation.current === startedIn) setLoadingMore(false);
		}
	}

	async function remove(file: LibraryFile) {
		if (!confirm(m.library_delete_confirm())) return;
		setBusy(file.id);
		setActionError("");
		try {
			await deleteFile(api(), file.id);
			generation.current += 1;
			if (sheet.item?.id === file.id) sheet.close();
			setReload((n) => n + 1);
		} catch (error) {
			setActionError(errorText(error));
		} finally {
			setBusy(undefined);
		}
	}

	const filter = {
		origin: [
			{ value: "all", label: m.library_origin_all() },
			{ value: "upload", label: m.library_origin_upload() },
			{ value: "agent", label: m.library_origin_agent() },
		],
		kind: [
			{ value: "all", label: m.library_kind_all() },
			...kinds.map((k) => ({ value: k, label: kindLabel(k) })),
		],
	};
	const narrowed = !!q || origin !== "all" || kind !== "all";

	return (
		<div className="flex-1 overflow-y-auto px-4 py-6 md:px-10 md:py-10">
			<ConsolePage title={m.library_page()} description={m.library_page_hint()}>
				<div className="flex flex-wrap items-center gap-2">
					<Input
						type="search"
						className="min-w-48 flex-1"
						maxLength={100}
						aria-label={m.library_search()}
						placeholder={m.library_search()}
						value={search}
						onChange={(e) => setSearch(e.target.value)}
					/>
					<Select
						items={filter.origin}
						value={origin}
						onValueChange={(v) => v && setOrigin(v as OriginFilter)}
					>
						<SelectTrigger aria-label={m.library_origin()} className="w-40">
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectGroup>
								{filter.origin.map((item) => (
									<SelectItem key={item.value} value={item.value}>
										{item.label}
									</SelectItem>
								))}
							</SelectGroup>
						</SelectContent>
					</Select>
					<Select
						items={filter.kind}
						value={kind}
						onValueChange={(v) => v && setKind(v as KindFilter)}
					>
						<SelectTrigger aria-label={m.library_kind()} className="w-36">
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectGroup>
								{filter.kind.map((item) => (
									<SelectItem key={item.value} value={item.value}>
										{item.label}
									</SelectItem>
								))}
							</SelectGroup>
						</SelectContent>
					</Select>
				</div>

				{status === "loading" && (
					<div aria-busy="true">
						<span className="sr-only">{m.library_loading()}</span>
						<ul aria-hidden="true" className="divide-y rounded-xl border">
							{[0, 1, 2].map((row) => (
								<li key={row} className="flex items-center gap-3 px-4 py-3.5">
									<Skeleton className="size-10 shrink-0 rounded-md" />
									<div className="flex flex-1 flex-col gap-2">
										<Skeleton className="h-4 w-48 max-w-full" />
										<Skeleton className="h-3 w-64 max-w-full" />
									</div>
								</li>
							))}
						</ul>
					</div>
				)}

				{status === "error" && (
					<div className="flex flex-col items-start gap-3">
						<Alert variant="destructive">
							<AlertDescription>{m.library_load_failed()}</AlertDescription>
						</Alert>
						<Button
							variant="outline"
							size="sm"
							onClick={() => setReload((n) => n + 1)}
						>
							{m.retry()}
						</Button>
					</div>
				)}

				{status === "ready" && (
					<>
						<ItemList
							empty={
								narrowed
									? { icon: LibraryIcon, title: m.library_no_match(), hint: "" }
									: {
											icon: LibraryIcon,
											title: m.library_empty_title(),
											hint: m.library_empty_hint(),
										}
							}
						>
							{files.map((file) => (
								<Item
									key={file.id}
									title={
										<button
											type="button"
											onClick={() => sheet.show(file)}
											className="flex min-w-0 flex-1 items-center gap-3 rounded-md text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
										>
											<Thumbnail file={file} />
											<span className="truncate font-medium">
												{displayName(file.name)}
											</span>
										</button>
									}
									description={<Meta file={file} />}
									actions={
										<>
											<Button
												variant="ghost"
												size="icon-sm"
												nativeButton={false}
												className="text-muted-foreground"
												render={
													// biome-ignore lint/a11y/useAnchorContent: labelled by aria-label; the icon is its content
													<a href={`/api/files/${file.id}`} download />
												}
												aria-label={m.file_download({
													name: displayName(file.name),
												})}
											>
												<DownloadIcon />
											</Button>
											<DeleteButton
												busy={busy === file.id}
												disabled={!!busy}
												onClick={() => void remove(file)}
											/>
										</>
									}
								/>
							))}
						</ItemList>
						{!!next && (
							<div className="flex flex-col items-center gap-2">
								<Button
									variant="outline"
									disabled={loadingMore}
									onClick={() => void loadMore()}
								>
									{loadingMore && (
										<Loader2Icon
											data-icon="inline-start"
											className="animate-spin"
										/>
									)}
									{m.library_load_more()}
								</Button>
								<FieldError>{moreError}</FieldError>
							</div>
						)}
						<FieldError>{actionError}</FieldError>
					</>
				)}
			</ConsolePage>

			<FormSheet
				open={sheet.open}
				onClose={sheet.close}
				className="data-[side=right]:sm:max-w-2xl"
				title={sheet.item && displayName(sheet.item.name)}
				description={sheet.item && <Meta file={sheet.item} />}
			>
				<div className="min-h-0 flex-1 overflow-y-auto p-4">
					{sheet.item && <FilePreview key={sheet.item.id} file={sheet.item} />}
				</div>
			</FormSheet>
		</div>
	);
}

/** An image's thumbnail, or the icon of its kind; decorative beside the File's name. */
function Thumbnail({ file }: { file: LibraryFile }) {
	if (file.kind === "image")
		return (
			<img
				src={`/api/files/${file.id}/preview`}
				alt={displayName(file.name)}
				loading="lazy"
				className="size-10 shrink-0 rounded-md border object-cover"
			/>
		);
	const Icon = kindIcons[file.kind];
	return (
		<span className="flex size-10 shrink-0 items-center justify-center rounded-md border bg-muted/40 text-muted-foreground">
			<Icon className="size-5" />
		</span>
	);
}

/** Size, source, date and the Conversation a File came from, when it is still there. */
function Meta({ file }: { file: LibraryFile }) {
	return (
		<span className="text-xs">
			{fileSize(file.size)} · {originLabel(file.origin)} ·{" "}
			{fileDate(file.createdAt)}
			{file.conversation && (
				<>
					{" · "}
					<Link
						to="/c/$conversationId"
						params={{ conversationId: file.conversation.id }}
						className="text-link underline"
					>
						{m.library_from({
							title: file.conversation.title ?? m.untitled_conversation(),
						})}
					</Link>
				</>
			)}
		</span>
	);
}

/** The right-side preview: an image, a PDF, the start of a text file, or a download for anything else. */
function FilePreview({ file }: { file: LibraryFile }) {
	if (file.kind === "image") return <ImagePreview file={file} />;
	if (file.kind === "pdf") return <PdfPreview file={file} />;
	if (file.kind === "text") return <TextPreview file={file} />;
	return (
		<PreviewFallback file={file} message={m.library_preview_unsupported()} />
	);
}

function ImagePreview({ file }: { file: LibraryFile }) {
	const [failed, setFailed] = useState(false);
	if (failed) return <PreviewFallback file={file} message={previewError()} />;
	return (
		<img
			src={`/api/files/${file.id}/preview`}
			alt={displayName(file.name)}
			loading="lazy"
			onError={() => setFailed(true)}
			className="mx-auto max-h-[75vh] max-w-full rounded-md border object-contain"
		/>
	);
}

function PdfPreview({ file }: { file: LibraryFile }) {
	// an iframe does not report a failed HTTP response, so ask for the headers first
	const [status, setStatus] = useState<"checking" | "ready" | "failed">(
		"checking",
	);
	useEffect(() => {
		let cancelled = false;
		fetch(`/api/files/${file.id}/preview`)
			.then((response) => {
				if (cancelled) return;
				if (!response.ok) {
					setStatus("failed");
					return;
				}
				void response.body?.cancel();
				setStatus("ready");
			})
			.catch(() => {
				if (!cancelled) setStatus("failed");
			});
		return () => {
			cancelled = true;
		};
	}, [file.id]);

	if (status === "checking")
		return (
			<p className="text-sm text-muted-foreground">{m.library_loading()}</p>
		);
	if (status === "failed")
		return <PreviewFallback file={file} message={previewError()} />;
	return (
		<iframe
			src={`/api/files/${file.id}/preview`}
			title={displayName(file.name)}
			className="h-[75vh] w-full rounded-md border"
		/>
	);
}

/** The api stops a text preview at 256 KB; no HTML is ever rendered from it. */
function TextPreview({ file }: { file: LibraryFile }) {
	const [preview, setPreview] = useState<{ text?: string; error?: string }>({});

	useEffect(() => {
		let cancelled = false;
		fetch(`/api/files/${file.id}/preview`)
			.then(async (response) => {
				if (cancelled) return;
				if (!response.ok) {
					setPreview({ error: previewError(response.status) });
					return;
				}
				const text = await response.text();
				if (!cancelled) setPreview({ text });
			})
			.catch(() => {
				if (!cancelled) setPreview({ error: previewError() });
			});
		return () => {
			cancelled = true;
		};
	}, [file.id]);

	if (preview.error)
		return <PreviewFallback file={file} message={preview.error} />;
	if (preview.text === undefined)
		return (
			<p className="text-sm text-muted-foreground">{m.library_loading()}</p>
		);
	return (
		<pre className="whitespace-pre-wrap break-words font-mono text-sm">
			{preview.text}
		</pre>
	);
}

/** What a File that cannot be shown here offers instead: its download. */
function PreviewFallback({
	file,
	message,
}: {
	file: LibraryFile;
	message: string;
}) {
	return (
		<div className="flex flex-col items-start gap-3 text-sm">
			<p className="text-muted-foreground">{message}</p>
			<a
				href={`/api/files/${file.id}`}
				download
				className="text-link underline"
			>
				{m.library_download()}
			</a>
		</div>
	);
}
