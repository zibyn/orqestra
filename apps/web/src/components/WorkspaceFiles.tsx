import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { BotIcon, FileIcon, FolderIcon } from "lucide-react";
import { Fragment, useState } from "react";
import { HandoffDialog } from "#/components/IssueForm";
import { Alert, AlertDescription } from "#/components/ui/alert";
import {
	Breadcrumb,
	BreadcrumbItem,
	BreadcrumbLink,
	BreadcrumbList,
	BreadcrumbPage,
	BreadcrumbSeparator,
} from "#/components/ui/breadcrumb";
import { Button } from "#/components/ui/button";
import { CodeBlock, CodeBlockContent } from "#/components/ui/code-block";
import {
	Empty,
	EmptyDescription,
	EmptyHeader,
	EmptyMedia,
	EmptyTitle,
} from "#/components/ui/empty";
import {
	Item,
	ItemContent,
	ItemGroup,
	ItemMedia,
	ItemSeparator,
	ItemTitle,
} from "#/components/ui/item";
import { Skeleton } from "#/components/ui/skeleton";
import { api } from "#/lib/api";
import { m } from "#/paraglide/messages";

const ROOT = "/workspace";

type FileEntry = { name: string; type: string; path: string };
type DirectoryView =
	| { state: "not_started" }
	| { state: "ready"; path: string; entries: FileEntry[] };
type PreviewView =
	| { kind: "not_started" }
	| {
			kind: "ready";
			path: string;
			content: string;
			size: number;
			truncated: boolean;
	  }
	| { kind: "error"; message: string };

/** Why a file preview was refused, in the User's language. */
function previewError(error: unknown) {
	const status = (error as { status?: number } | null)?.status;
	const code = (
		error as { value?: { errors?: { path?: { code?: string } } } } | null
	)?.value?.errors?.path?.code;
	if (code === "binary") return m.workspace_sandbox_binary();
	if (code === "invalid_path") return m.workspace_sandbox_invalid_path();
	if (status === 404 || code === "not_found")
		return m.workspace_sandbox_not_found();
	return m.workspace_sandbox_preview_failed();
}

function crumbs(path: string) {
	const items: { label: string; path: string }[] = [
		{ label: m.workspace_tab_workspace(), path: ROOT },
	];
	let current = ROOT;
	for (const part of path.replace(/^\/workspace\/?/, "").split("/")) {
		if (!part) continue;
		current += `/${part}`;
		items.push({ label: part, path: current });
	}
	return items;
}

/**
 * The Workspace's persistent Sandbox files, read-only: directory navigation and a text preview. Opening the tab
 * only reads; without a Sandbox started it shows the not-started empty state and creates nothing.
 */
export function WorkspaceFiles({
	workspaceId,
	canHandOff = false,
}: {
	workspaceId: string;
	/** Whether the User may hand this Workspace's Sandbox files to Agents. */
	canHandOff?: boolean;
}) {
	const [path, setPath] = useState(ROOT);
	const [selected, setSelected] = useState<string>();
	const [handoffOpen, setHandoffOpen] = useState(false);
	const navigate = useNavigate();

	const list = useQuery<DirectoryView>({
		queryKey: ["workspace-files", workspaceId, path],
		retry: false,
		queryFn: async ({ signal }) => {
			const { data, error } = await api()
				.api.workspaces({ id: workspaceId })
				.workspace.files.get({ query: { path }, fetch: { signal } });
			if (error) throw error;
			return data as DirectoryView;
		},
	});

	const preview = useQuery<PreviewView>({
		queryKey: ["workspace-file-preview", workspaceId, selected],
		enabled: !!selected,
		retry: false,
		queryFn: async ({ signal }) => {
			const { data, error } = await api()
				.api.workspaces({ id: workspaceId })
				.workspace.file.get({
					query: { path: selected ?? "" },
					fetch: { signal },
				});
			if (error) return { kind: "error", message: previewError(error) };
			if (data?.state !== "ready") return { kind: "not_started" };
			return {
				kind: "ready",
				path: data.path,
				content: data.content,
				size: data.size,
				truncated: data.truncated,
			};
		},
	});

	const openDirectory = (next: string) => {
		setPath(next);
		setSelected(undefined);
	};
	const openEntry = (entry: FileEntry) => {
		if (entry.type === "dir") openDirectory(entry.path);
		else setSelected(entry.path);
	};

	return (
		<section className="flex flex-col gap-3">
			<p className="text-sm text-muted-foreground">
				{m.workspace_sandbox_files_hint()}
			</p>
			{list.isPending && (
				<div aria-busy="true" className="flex flex-col gap-2">
					<span className="sr-only">{m.workspace_sandbox_loading()}</span>
					<Skeleton className="h-9 w-full rounded-xl" />
					<Skeleton className="h-9 w-full rounded-xl" />
				</div>
			)}
			{list.isError && (
				<div className="flex flex-col items-start gap-3">
					<Alert variant="destructive">
						<AlertDescription>
							{m.workspace_sandbox_load_failed()}
						</AlertDescription>
					</Alert>
					<Button
						variant="outline"
						size="sm"
						onClick={() => void list.refetch()}
					>
						{m.retry()}
					</Button>
				</div>
			)}
			{list.data?.state === "not_started" && (
				<Empty className="border">
					<EmptyHeader>
						<EmptyMedia variant="icon">
							<FolderIcon />
						</EmptyMedia>
						<EmptyTitle>{m.workspace_sandbox_empty_title()}</EmptyTitle>
						<EmptyDescription>
							{m.workspace_sandbox_empty_hint()}
						</EmptyDescription>
					</EmptyHeader>
				</Empty>
			)}
			{list.data?.state === "ready" && (
				<div className="flex min-w-0 flex-col gap-3">
					<Breadcrumb>
						<BreadcrumbList>
							{crumbs(path).map((crumb, index, all) => (
								<Fragment key={crumb.path}>
									{index > 0 && <BreadcrumbSeparator />}
									<BreadcrumbItem className="min-w-0">
										{index === all.length - 1 ? (
											<BreadcrumbPage className="truncate">
												{crumb.label}
											</BreadcrumbPage>
										) : (
											<BreadcrumbLink
												render={
													<button
														type="button"
														onClick={() => openDirectory(crumb.path)}
													/>
												}
											>
												{crumb.label}
											</BreadcrumbLink>
										)}
									</BreadcrumbItem>
								</Fragment>
							))}
						</BreadcrumbList>
					</Breadcrumb>
					<div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,20rem)_minmax(0,1fr)]">
						<div className="min-w-0 overflow-hidden rounded-xl border">
							{list.data.entries.length ? (
								<ItemGroup className="gap-0">
									{list.data.entries.map((entry, index) => (
										<Fragment key={entry.path}>
											{index > 0 && <ItemSeparator className="my-0" />}
											<Item
												size="sm"
												render={
													<button
														type="button"
														onClick={() => openEntry(entry)}
													/>
												}
												className={
													selected === entry.path
														? "bg-accent text-left"
														: "text-left"
												}
											>
												<ItemMedia variant="icon">
													{entry.type === "dir" ? <FolderIcon /> : <FileIcon />}
												</ItemMedia>
												<ItemContent>
													<ItemTitle className="max-w-full truncate">
														{entry.name}
													</ItemTitle>
												</ItemContent>
											</Item>
										</Fragment>
									))}
								</ItemGroup>
							) : (
								<Empty className="border-0 p-6">
									<EmptyHeader>
										<EmptyTitle className="text-sm font-normal text-muted-foreground">
											{m.workspace_sandbox_dir_empty()}
										</EmptyTitle>
									</EmptyHeader>
								</Empty>
							)}
						</div>
						<div className="min-w-0 rounded-xl border p-4">
							{!selected ? (
								<p className="text-sm text-muted-foreground">
									{m.workspace_sandbox_select_file()}
								</p>
							) : preview.isPending ? (
								<div aria-busy="true" className="flex flex-col gap-2">
									<span className="sr-only">
										{m.workspace_sandbox_preview_loading()}
									</span>
									<Skeleton className="h-4 w-2/3" />
									<Skeleton className="h-4 w-full" />
									<Skeleton className="h-4 w-5/6" />
								</div>
							) : preview.isError ? (
								<Alert variant="destructive">
									<AlertDescription>
										{m.workspace_sandbox_preview_failed()}
									</AlertDescription>
								</Alert>
							) : preview.data?.kind === "not_started" ? (
								<Empty className="border-0 p-6">
									<EmptyHeader>
										<EmptyTitle>{m.workspace_sandbox_empty_title()}</EmptyTitle>
										<EmptyDescription>
											{m.workspace_sandbox_empty_hint()}
										</EmptyDescription>
									</EmptyHeader>
								</Empty>
							) : preview.data?.kind === "error" ? (
								<Alert variant="destructive">
									<AlertDescription>{preview.data.message}</AlertDescription>
								</Alert>
							) : preview.data?.kind === "ready" ? (
								<div className="flex min-w-0 flex-col gap-3">
									<div className="flex min-w-0 items-center gap-2 text-sm font-medium">
										<FileIcon className="size-4 shrink-0" />
										<span className="min-w-0 flex-1 truncate">{selected}</span>
										{canHandOff && selected && (
											<Button
												type="button"
												size="sm"
												variant="outline"
												onClick={() => setHandoffOpen(true)}
											>
												<BotIcon data-icon="inline-start" />
												{m.handoff_action()}
											</Button>
										)}
									</div>
									{preview.data.truncated && (
										<Alert>
											<AlertDescription>
												{m.workspace_sandbox_truncated()}
											</AlertDescription>
										</Alert>
									)}
									<CodeBlock size="sm">
										<CodeBlockContent wrap className="max-h-[70vh]">
											{preview.data.content}
										</CodeBlockContent>
									</CodeBlock>
								</div>
							) : null}
						</div>
					</div>
				</div>
			)}
			<HandoffDialog
				open={handoffOpen}
				onOpenChange={setHandoffOpen}
				workspaceId={workspaceId}
				material={{ sandboxPaths: selected ? [selected] : [] }}
				onDone={({ issueId, workspaceId }) => {
					void navigate({
						to: "/workspaces/$workspaceId/issues/$issueId",
						params: { workspaceId, issueId },
						search: true,
					});
				}}
			/>
		</section>
	);
}
