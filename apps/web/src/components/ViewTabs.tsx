import { useRouter } from "@tanstack/react-router";
import { MoreHorizontalIcon, StarIcon } from "lucide-react";
import { useState } from "react";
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
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "#/components/ui/dialog";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "#/components/ui/dropdown-menu";
import { Field, FieldGroup, FieldLabel } from "#/components/ui/field";
import { Input } from "#/components/ui/input";
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/components/ui/select";
import { Tabs, TabsList, TabsTrigger } from "#/components/ui/tabs";
import { api, ok } from "#/lib/api";
import { issueErrorText } from "#/lib/issues";
import {
	builtInViewId,
	builtInViews,
	type IssueView,
	issueViewFromConfig,
	viewConfigFromIssueView,
	type WorkspaceViewConfig,
} from "#/lib/workspace-view";
import { m } from "#/paraglide/messages";

type SavedViewTab = {
	id: string;
	name: string;
	scope: "shared" | "personal";
	ownerUserId: string | null;
	isDefault: boolean;
	config: WorkspaceViewConfig;
};

type ViewDialog =
	| { kind: "save" }
	| { kind: "rename"; view: SavedViewTab }
	| { kind: "delete"; view: SavedViewTab };

/**
 * The Issues page's view tabs: the built-ins All, Active, My items and My agents, the saved shared and
 * personal views, and Save view. Saved views can be renamed, deleted and set as default from their menu.
 */
export function ViewTabs({
	workspaceId,
	views,
	view,
	canWriteShared,
	canManagePersonal,
	currentUserId,
	onSelectView,
}: {
	workspaceId: string;
	views: SavedViewTab[];
	view: IssueView;
	canWriteShared: boolean;
	canManagePersonal: boolean;
	currentUserId: string;
	onSelectView: (view: IssueView) => void;
}) {
	const router = useRouter();
	const [dialog, setDialog] = useState<ViewDialog | null>(null);
	const [name, setName] = useState("");
	const [scope, setScope] = useState<"shared" | "personal">("personal");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const [tabsError, setTabsError] = useState("");
	const activeBuiltIn = builtInViewId(view);
	const selectedSaved = views.find((item) => view.savedViewId === item.id);
	const activeTab = selectedSaved
		? `saved:${selectedSaved.id}`
		: activeBuiltIn
			? `builtin:${activeBuiltIn}`
			: null;

	const scopeItems = canWriteShared
		? [
				{ value: "personal", label: m.workspace_view_personal() },
				{ value: "shared", label: m.workspace_view_shared() },
			]
		: [{ value: "personal", label: m.workspace_view_personal() }];

	function canManage(item: SavedViewTab) {
		if (item.scope === "shared")
			return canWriteShared && item.ownerUserId === null;
		return canManagePersonal && item.ownerUserId === currentUserId;
	}

	function selectTab(value: unknown) {
		if (typeof value !== "string") return;
		const [kind, id] = value.split(":", 2);
		if (kind === "builtin") {
			const item = builtInViews.find((candidate) => candidate.id === id);
			if (!item) return;
			onSelectView({
				...issueViewFromConfig(item.config),
				savedViewId: item.id,
			});
			return;
		}
		if (kind === "saved") {
			const item = views.find((candidate) => candidate.id === id);
			if (!item) return;
			onSelectView({
				...issueViewFromConfig(item.config),
				savedViewId: item.id,
			});
		}
	}

	function closeDialog() {
		if (busy) return;
		setDialog(null);
		setError("");
	}

	function openSave() {
		setName("");
		setScope("personal");
		setError("");
		setDialog({ kind: "save" });
	}

	function openRename(item: SavedViewTab) {
		setName(item.name);
		setError("");
		setDialog({ kind: "rename", view: item });
	}

	function openDelete(item: SavedViewTab) {
		setError("");
		setDialog({ kind: "delete", view: item });
	}

	async function setDefault(item: SavedViewTab) {
		setTabsError("");
		try {
			await ok(
				api()
					.api.workspaces({ id: workspaceId })
					.views({ viewId: item.id })
					.patch({ isDefault: !item.isDefault }),
			);
			await router.invalidate();
		} catch (e) {
			setTabsError(issueErrorText(e));
		}
	}

	async function submit() {
		if (!dialog || busy) return;
		if (dialog.kind === "delete") {
			setBusy(true);
			setError("");
			try {
				await ok(
					api()
						.api.workspaces({ id: workspaceId })
						.views({ viewId: dialog.view.id })
						.delete(),
				);
				const wasSelected = view.savedViewId === dialog.view.id;
				setBusy(false);
				setDialog(null);
				await router.invalidate();
				if (wasSelected)
					onSelectView({
						...issueViewFromConfig(builtInViews[0].config),
						savedViewId: builtInViews[0].id,
					});
			} catch (e) {
				setBusy(false);
				setError(issueErrorText(e));
			}
			return;
		}
		setBusy(true);
		setError("");
		try {
			if (dialog.kind === "save") {
				const created = await ok(
					api()
						.api.workspaces({ id: workspaceId })
						.views.post({
							name,
							scope,
							config: viewConfigFromIssueView(view),
						}),
				);
				setBusy(false);
				setDialog(null);
				await router.invalidate();
				onSelectView({
					...issueViewFromConfig(created.config),
					savedViewId: created.id,
				});
			} else {
				await ok(
					api()
						.api.workspaces({ id: workspaceId })
						.views({ viewId: dialog.view.id })
						.patch({ name }),
				);
				setBusy(false);
				setDialog(null);
				await router.invalidate();
			}
		} catch (e) {
			setBusy(false);
			setError(issueErrorText(e));
		}
	}

	return (
		<div className="flex flex-col gap-2">
			<div className="flex flex-wrap items-center gap-1 border-b">
				<Tabs value={activeTab} onValueChange={selectTab} className="gap-0">
					<TabsList
						variant="line"
						aria-label={m.workspace_settings_views()}
						className="flex-wrap"
					>
						{builtInViews.map((item) => (
							<TabsTrigger
								key={item.id}
								type="button"
								value={`builtin:${item.id}`}
							>
								{item.label()}
							</TabsTrigger>
						))}
						{views.map((item) => (
							<div key={item.id} className="flex items-center">
								<TabsTrigger
									type="button"
									value={`saved:${item.id}`}
									title={
										item.scope === "shared"
											? m.workspace_view_shared()
											: m.workspace_view_personal()
									}
									className="gap-1"
								>
									{item.name}
									{item.isDefault && (
										<StarIcon
											aria-hidden="true"
											className="size-3 fill-current"
										/>
									)}
								</TabsTrigger>
								{canManage(item) && (
									<DropdownMenu>
										<DropdownMenuTrigger
											render={
												<Button
													variant="ghost"
													size="icon-xs"
													aria-label={m.workspace_view_manage({
														name: item.name,
													})}
												/>
											}
										>
											<MoreHorizontalIcon />
										</DropdownMenuTrigger>
										<DropdownMenuContent align="end">
											<DropdownMenuGroup>
												<DropdownMenuItem onClick={() => openRename(item)}>
													{m.workspace_view_rename()}
												</DropdownMenuItem>
												<DropdownMenuItem onClick={() => void setDefault(item)}>
													{item.isDefault
														? m.workspace_view_unset_default()
														: m.workspace_view_set_default()}
												</DropdownMenuItem>
												<DropdownMenuItem
													variant="destructive"
													onClick={() => openDelete(item)}
												>
													{m.workspace_view_delete()}
												</DropdownMenuItem>
											</DropdownMenuGroup>
										</DropdownMenuContent>
									</DropdownMenu>
								)}
							</div>
						))}
					</TabsList>
				</Tabs>
				{canManagePersonal && (
					<Button
						variant="outline"
						size="sm"
						className="ml-auto"
						onClick={openSave}
					>
						{m.workspace_view_save()}
					</Button>
				)}
			</div>
			{tabsError && (
				<Alert variant="destructive">
					<AlertDescription>{tabsError}</AlertDescription>
				</Alert>
			)}

			<Dialog
				open={dialog?.kind === "save" || dialog?.kind === "rename"}
				onOpenChange={(open) => {
					if (!open) closeDialog();
				}}
			>
				<DialogContent>
					<DialogHeader>
						<DialogTitle>
							{dialog?.kind === "save"
								? m.workspace_view_save_title()
								: dialog?.kind === "rename"
									? m.workspace_view_rename_title()
									: ""}
						</DialogTitle>
						{dialog?.kind === "save" && (
							<DialogDescription>
								{m.workspace_view_scope_hint()}
							</DialogDescription>
						)}
						{dialog?.kind === "rename" && (
							<DialogDescription className="sr-only">
								{m.workspace_view_rename_title()}
							</DialogDescription>
						)}
					</DialogHeader>
					{dialog?.kind === "save" && (
						<FieldGroup className="gap-4">
							<Field>
								<FieldLabel htmlFor="view-save-name">
									{m.workspace_view_name()}
								</FieldLabel>
								<Input
									id="view-save-name"
									value={name}
									maxLength={60}
									placeholder={m.workspace_view_name_placeholder()}
									onChange={(event) => setName(event.currentTarget.value)}
								/>
							</Field>
							<Field>
								<FieldLabel htmlFor="view-save-scope">
									{m.workspace_view_scope()}
								</FieldLabel>
								<Select
									items={scopeItems}
									value={scope}
									onValueChange={(value) => {
										if (value) setScope(value as "shared" | "personal");
									}}
								>
									<SelectTrigger
										id="view-save-scope"
										className="w-full"
										aria-label={m.workspace_view_scope()}
									>
										<SelectValue />
									</SelectTrigger>
									<SelectContent>
										<SelectGroup>
											{scopeItems.map((item) => (
												<SelectItem key={item.value} value={item.value}>
													{item.label}
												</SelectItem>
											))}
										</SelectGroup>
									</SelectContent>
								</Select>
							</Field>
						</FieldGroup>
					)}
					{dialog?.kind === "rename" && (
						<FieldGroup>
							<Field>
								<FieldLabel htmlFor="view-rename-name">
									{m.workspace_view_name()}
								</FieldLabel>
								<Input
									id="view-rename-name"
									value={name}
									maxLength={60}
									onChange={(event) => setName(event.currentTarget.value)}
								/>
							</Field>
						</FieldGroup>
					)}
					{error && (
						<Alert variant="destructive">
							<AlertDescription>{error}</AlertDescription>
						</Alert>
					)}
					<DialogFooter>
						<Button variant="outline" disabled={busy} onClick={closeDialog}>
							{m.cancel()}
						</Button>
						<Button disabled={busy} onClick={() => void submit()}>
							{m.save()}
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>

			<AlertDialog
				open={dialog?.kind === "delete"}
				onOpenChange={(open) => {
					if (!open) closeDialog();
				}}
			>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>
							{m.workspace_view_delete_title()}
						</AlertDialogTitle>
						<AlertDialogDescription>
							{dialog?.kind === "delete" &&
								m.workspace_view_delete_confirm({ name: dialog.view.name })}
						</AlertDialogDescription>
					</AlertDialogHeader>
					{error && (
						<Alert variant="destructive">
							<AlertDescription>{error}</AlertDescription>
						</Alert>
					)}
					<AlertDialogFooter>
						<AlertDialogCancel disabled={busy} onClick={closeDialog}>
							{m.cancel()}
						</AlertDialogCancel>
						<AlertDialogAction
							variant="destructive"
							disabled={busy}
							onClick={() => void submit()}
						>
							{m.delete()}
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</div>
	);
}
