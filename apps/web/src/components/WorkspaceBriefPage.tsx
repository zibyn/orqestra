import { useRouter } from "@tanstack/react-router";
import { MarkdownEditor } from "#/components/MarkdownEditor";
import { Alert, AlertAction, AlertDescription } from "#/components/ui/alert";
import { Button } from "#/components/ui/button";
import { Empty, EmptyHeader, EmptyTitle } from "#/components/ui/empty";
import { Spinner } from "#/components/ui/spinner";
import { api } from "#/lib/api";
import { useDebouncedSave } from "#/lib/use-debounced-save";
import { m } from "#/paraglide/messages";

/**
 * The shared Workspace Brief as a document page: Write/Preview Markdown with autosave, or rendered
 * read-only Markdown for Viewers and archived Workspaces. Last writer wins.
 */
export function WorkspaceBriefPage({
	workspaceId,
	brief,
	canWrite,
}: {
	workspaceId: string;
	brief: string;
	canWrite: boolean;
}) {
	const router = useRouter();
	const { value, change, status, flush } = useDebouncedSave({
		server: brief,
		canWrite,
		save: async (next) => {
			const { error } = await api()
				.api.workspaces({ id: workspaceId })
				.patch({ brief: next });
			if (error) return false;
			await router.invalidate();
			return true;
		},
	});

	return (
		<div className="flex w-full flex-col gap-5">
			<p className="text-sm text-muted-foreground">
				{m.workspace_brief_hint()}
			</p>
			{canWrite ? (
				<MarkdownEditor
					id="workspace-brief"
					ariaLabel={m.workspace_brief()}
					value={value}
					onChange={(next) => change(next)}
					onBlur={flush}
					maxLength={20000}
					rows={14}
					minHeight="22rem"
					placeholder={m.workspace_brief_placeholder()}
					footer={
						<div
							role="status"
							aria-live="polite"
							className="flex min-h-7 flex-wrap items-center gap-2 text-sm"
						>
							{status === "saving" && (
								<span className="flex items-center gap-2 text-muted-foreground">
									<Spinner />
									{m.settings_saving()}
								</span>
							)}
							{status === "saved" && (
								<span className="text-muted-foreground">
									{m.workspace_brief_saved()}
								</span>
							)}
							{status === "failed" && (
								<Alert variant="destructive">
									<AlertDescription>
										{m.workspace_brief_failed()}
									</AlertDescription>
									<AlertAction>
										<Button
											type="button"
											variant="outline"
											size="sm"
											onClick={flush}
										>
											{m.settings_retry()}
										</Button>
									</AlertAction>
								</Alert>
							)}
						</div>
					}
				/>
			) : brief.trim() ? (
				<div className="rounded-lg border px-4 py-3">
					<MarkdownEditor
						value={brief}
						onChange={() => {}}
						ariaLabel={m.workspace_brief()}
						readOnly
					/>
				</div>
			) : (
				<Empty className="border">
					<EmptyHeader>
						<EmptyTitle>{m.workspace_brief_empty()}</EmptyTitle>
					</EmptyHeader>
				</Empty>
			)}
		</div>
	);
}
