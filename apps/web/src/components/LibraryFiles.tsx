import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { DownloadIcon, LibraryIcon } from "lucide-react";
import { useEffect, useState } from "react";
import {
	DeleteButton,
	FormSheet,
	Item,
	ItemList,
	useSheet,
} from "#/components/ConsolePage";
import { HandoffDialog } from "#/components/IssueForm";
import { Alert, AlertDescription } from "#/components/ui/alert";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "#/components/ui/alert-dialog";
import { Button } from "#/components/ui/button";
import { Checkbox } from "#/components/ui/checkbox";
import { CodeBlock, CodeBlockContent } from "#/components/ui/code-block";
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
import { Spinner } from "#/components/ui/spinner";
import { useTimeZone } from "#/hooks/use-time-zone";
import { api, ok } from "#/lib/api";
import { fileSize } from "#/lib/format";
import {
	deleteFile,
	displayName,
	type FileKind,
	type FileOrigin,
	fileDate,
	kindIcon,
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
type WorkspaceOption = {
	id: string;
	name: string;
	role: "owner" | "editor" | "viewer";
	state: "active" | "archived" | "deleting";
};

/**
 * A Library's Files, searched, filtered, previewed, downloaded and deleted: a Workspace's, or the User's personal one
 * which may be narrowed to a Workspace. Renders no page header, so a page or a Workspace tab places it itself.
 */
export function LibraryFiles({
	workspaceId: fixedWorkspaceId,
	workspaces,
	canDelete = true,
}: {
	/** The Workspace whose Library this is; omitted for the personal one. */
	workspaceId?: string;
	/** The Workspaces the User takes part in, offered to filter the personal Library by. */
	workspaces?: WorkspaceOption[];
	/** Whether the User may delete a File here; a Viewer of a Workspace may not. */
	canDelete?: boolean;
}) {
	const [search, setSearch] = useState("");
	const [q, setQ] = useState("");
	const [origin, setOrigin] = useState<OriginFilter>("all");
	const [kind, setKind] = useState<KindFilter>("all");
	const [workspace, setWorkspace] = useState<string>("all");
	const [reload, setReload] = useState(0);
	const [actionError, setActionError] = useState("");
	const [busy, setBusy] = useState<string>();
	const [deleteTarget, setDeleteTarget] = useState<LibraryFile>();
	const [selectedFiles, setSelectedFiles] = useState<
		{ id: string; name: string }[]
	>([]);
	const [handoffOpen, setHandoffOpen] = useState(false);
	const sheet = useSheet<LibraryFile>();
	const navigate = useNavigate();

	// a Workspace's tab or the personal Library, or the personal one narrowed to a Workspace
	const workspaceId =
		fixedWorkspaceId ?? (workspace === "all" ? undefined : workspace);
	const pickable = !fixedWorkspaceId && !!workspaces?.length;
	// deleting is an Owner's or Editor's of an active Workspace; a narrowed personal Library follows the Workspace
	const selectedWorkspace = fixedWorkspaceId
		? undefined
		: workspaces?.find((p) => p.id === workspace);
	const canDeleteFiles = selectedWorkspace
		? selectedWorkspace.state === "active" &&
			selectedWorkspace.role !== "viewer"
		: canDelete;
	const canHandOff = fixedWorkspaceId ? canDeleteFiles : canDelete;
	const toggleSelected = (file: LibraryFile, checked: boolean) =>
		setSelectedFiles((current) =>
			checked
				? current.some((item) => item.id === file.id)
					? current
					: [...current, { id: file.id, name: file.name }]
				: current.filter((item) => item.id !== file.id),
		);

	// a selection belongs to the Workspace it was picked in, so it never follows a filter change
	// biome-ignore lint/correctness/useExhaustiveDependencies: clear selection whenever the Workspace scope changes
	useEffect(() => {
		setSelectedFiles([]);
	}, [workspaceId]);

	// typing waits until the User pauses, so a search is one request, not one per keystroke
	useEffect(() => {
		const id = setTimeout(() => {
			setQ(search.trim().slice(0, 100));
			setActionError("");
		}, 250);
		return () => clearTimeout(id);
	}, [search]);

	const query = () => ({
		q: q || undefined,
		origin: origin === "all" ? undefined : origin,
		kind: kind === "all" ? undefined : kind,
		workspaceId,
	});

	// the first page again whenever the search or a filter changes, or a File was deleted
	const filesQuery = useInfiniteQuery({
		queryKey: ["library-files", q, origin, kind, workspaceId, reload],
		initialPageParam: undefined as string | undefined,
		queryFn: ({ pageParam, signal }) =>
			ok(
				filesApi().get({
					query: { ...query(), cursor: pageParam },
					fetch: { signal },
				}),
			),
		getNextPageParam: (lastPage) => lastPage.next,
		retry: false,
	});
	const files = filesQuery.data?.pages.flatMap((page) => page.files) ?? [];

	async function loadMore() {
		if (!filesQuery.hasNextPage || filesQuery.isFetchingNextPage) return;
		await filesQuery.fetchNextPage().catch(() => undefined);
	}

	async function remove(file: LibraryFile) {
		setBusy(file.id);
		setActionError("");
		try {
			await deleteFile(api(), file.id);
			if (sheet.item?.id === file.id) sheet.close();
			setReload((n) => n + 1);
		} catch (error) {
			setActionError(errorText(error));
		} finally {
			setBusy(undefined);
			setDeleteTarget(undefined);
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
		workspace: [
			{ value: "all", label: m.library_workspace_all() },
			...(workspaces ?? []).map((p) => ({ value: p.id, label: p.name })),
		],
	};
	const narrowed = !!q || origin !== "all" || kind !== "all";
	const inWorkspace = !!workspaceId;

	return (
		<>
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
				{pickable && (
					<Select
						items={filter.workspace}
						value={workspace}
						onValueChange={(v) => {
							if (!v) return;
							setWorkspace(v);
							setActionError("");
						}}
					>
						<SelectTrigger aria-label={m.library_workspace()} className="w-44">
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectGroup>
								{filter.workspace.map((item) => (
									<SelectItem key={item.value} value={item.value}>
										{item.label}
									</SelectItem>
								))}
							</SelectGroup>
						</SelectContent>
					</Select>
				)}
				<Select
					items={filter.origin}
					value={origin}
					onValueChange={(v) => {
						if (!v) return;
						setOrigin(v as OriginFilter);
						setActionError("");
					}}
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
					onValueChange={(v) => {
						if (!v) return;
						setKind(v as KindFilter);
						setActionError("");
					}}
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

			{filesQuery.isPending && (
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

			{filesQuery.isError && !filesQuery.data && (
				<div className="flex flex-col items-start gap-3">
					<Alert variant="destructive">
						<AlertDescription>{m.library_load_failed()}</AlertDescription>
					</Alert>
					<Button
						variant="outline"
						size="sm"
						onClick={() => {
							setReload((n) => n + 1);
							setActionError("");
						}}
					>
						{m.retry()}
					</Button>
				</div>
			)}

			{filesQuery.data !== undefined && (
				<>
					{selectedFiles.length > 0 && (
						<div className="flex flex-wrap items-center gap-2 rounded-lg border bg-muted/30 px-3 py-2">
							<span className="text-sm text-muted-foreground">
								{m.handoff_attachment_count({ count: selectedFiles.length })}
							</span>
							<Button
								size="sm"
								className="ml-auto"
								onClick={() => setHandoffOpen(true)}
							>
								{m.handoff_handoff_selected({ count: selectedFiles.length })}
							</Button>
							<Button
								size="sm"
								variant="ghost"
								onClick={() => setSelectedFiles([])}
							>
								{m.handoff_clear_selection()}
							</Button>
						</div>
					)}
					<ItemList
						empty={
							narrowed
								? { icon: LibraryIcon, title: m.library_no_match(), hint: "" }
								: inWorkspace
									? {
											icon: LibraryIcon,
											title: m.workspace_files_empty_title(),
											hint: m.workspace_files_empty_hint(),
										}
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
									<div className="flex min-w-0 flex-1 items-center gap-2">
										{canHandOff && (
											<Checkbox
												aria-label={m.handoff_select_files()}
												checked={selectedFiles.some(
													(item) => item.id === file.id,
												)}
												onCheckedChange={(checked) =>
													toggleSelected(file, checked === true)
												}
											/>
										)}
										<Button
											variant="ghost"
											onClick={() => sheet.show(file)}
											className="h-auto min-w-0 flex-1 justify-start gap-3 px-0 text-left"
										>
											<Thumbnail file={file} />
											<span className="truncate font-medium">
												{displayName(file.name)}
											</span>
										</Button>
									</div>
								}
								description={<Meta file={file} />}
								actions={
									<>
										<Button
											variant="ghost"
											size="icon-sm"
											nativeButton={false}
											className="text-muted-foreground"
											render={<a href={`/api/files/${file.id}`} download />}
											aria-label={m.file_download({
												name: displayName(file.name),
											})}
										>
											<DownloadIcon />
										</Button>
										{canDeleteFiles && (
											<DeleteButton
												busy={busy === file.id}
												disabled={!!busy}
												onClick={() => setDeleteTarget(file)}
											/>
										)}
									</>
								}
							/>
						))}
					</ItemList>
					{filesQuery.hasNextPage && (
						<div className="flex flex-col items-center gap-2">
							<Button
								variant="outline"
								disabled={filesQuery.isFetchingNextPage}
								onClick={() => void loadMore()}
							>
								{filesQuery.isFetchingNextPage && (
									<Spinner data-icon="inline-start" />
								)}
								{m.library_load_more()}
							</Button>
							{filesQuery.isFetchNextPageError &&
								!filesQuery.isFetchingNextPage && (
									<Alert variant="destructive" className="w-full">
										<AlertDescription>
											{m.library_load_failed()}
										</AlertDescription>
									</Alert>
								)}
						</div>
					)}
					{actionError && (
						<Alert variant="destructive">
							<AlertDescription>{actionError}</AlertDescription>
						</Alert>
					)}
				</>
			)}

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

			<AlertDialog
				open={!!deleteTarget}
				onOpenChange={(open) => {
					if (!open && !busy) setDeleteTarget(undefined);
				}}
			>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>{m.delete()}</AlertDialogTitle>
						<AlertDialogDescription>
							{m.library_delete_confirm()}
						</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel disabled={!!busy}>
							{m.cancel()}
						</AlertDialogCancel>
						<AlertDialogAction
							variant="destructive"
							disabled={!!busy}
							onClick={() => {
								if (deleteTarget) void remove(deleteTarget);
							}}
						>
							{busy && <Spinner data-icon="inline-start" />}
							{m.delete()}
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
			<HandoffDialog
				open={handoffOpen}
				onOpenChange={setHandoffOpen}
				workspaceId={fixedWorkspaceId}
				workspaces={workspaces?.map((workspace) => ({
					id: workspace.id,
					name: workspace.name,
					state: workspace.state,
					myRole: workspace.role,
				}))}
				material={{ files: selectedFiles }}
				onDone={({ issueId, workspaceId }) => {
					setSelectedFiles([]);
					void navigate({
						to: "/workspaces/$workspaceId/issues/$issueId",
						params: { workspaceId, issueId },
						search: true,
					});
				}}
			/>
		</>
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
	const Icon = kindIcon(file.kind);
	return (
		<span className="flex size-10 shrink-0 items-center justify-center rounded-md border bg-muted/40 text-muted-foreground">
			<Icon className="size-5" />
		</span>
	);
}

/** Size, source, date and the Conversation a File came from, when it is still there. */
function Meta({ file }: { file: LibraryFile }) {
	const timeZone = useTimeZone();
	return (
		<span className="text-xs">
			{fileSize(file.size)} · {originLabel(file.origin)} ·{" "}
			{fileDate(file.createdAt, timeZone)}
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
	const check = useQuery({
		queryKey: ["file-preview", file.id, "pdf"],
		retry: false,
		queryFn: async ({ signal }) => {
			const response = await fetch(`/api/files/${file.id}/preview`, {
				signal,
			});
			if (!response.ok) return false;
			void response.body?.cancel();
			return true;
		},
	});

	if (check.isPending)
		return (
			<div aria-busy="true">
				<span className="sr-only">{m.library_loading()}</span>
				<Skeleton className="h-[75vh] w-full rounded-md" />
			</div>
		);
	if (check.isError || !check.data)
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
	const preview = useQuery<{ text: string } | { error: string }>({
		queryKey: ["file-preview", file.id, "text"],
		retry: false,
		queryFn: async ({ signal }) => {
			const response = await fetch(`/api/files/${file.id}/preview`, {
				signal,
			});
			if (!response.ok) return { error: previewError(response.status) };
			return { text: await response.text() };
		},
	});

	if (preview.isPending)
		return (
			<div aria-busy="true" className="flex flex-col gap-3">
				<span className="sr-only">{m.library_loading()}</span>
				<Skeleton className="h-4 w-2/3" />
				<Skeleton className="h-4 w-full" />
				<Skeleton className="h-4 w-5/6" />
			</div>
		);
	if (preview.isError)
		return <PreviewFallback file={file} message={previewError()} />;
	if ("error" in preview.data)
		return <PreviewFallback file={file} message={preview.data.error} />;
	return (
		<CodeBlock size="sm">
			<CodeBlockContent wrap className="max-h-[75vh]">
				{preview.data.text}
			</CodeBlockContent>
		</CodeBlock>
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
