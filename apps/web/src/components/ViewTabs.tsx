import { useRouter } from "@tanstack/react-router";
import { MoreHorizontalIcon, StarIcon } from "lucide-react";
import { useState } from "react";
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
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "#/components/ui/dropdown-menu";
import { Field, FieldDescription, FieldLabel } from "#/components/ui/field";
import { Input } from "#/components/ui/input";
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/components/ui/select";
import { api, ok } from "#/lib/api";
import { issueErrorText } from "#/lib/issues";
import {
	builtInViewId,
	builtInViews,
	type IssueView,
	issueViewFromConfig,
	type ProjectViewConfig,
	viewConfigFromIssueView,
} from "#/lib/project-view";
import { cn } from "#/lib/utils";
import { m } from "#/paraglide/messages";

type SavedViewTab = {
	id: string;
	name: string;
	scope: "shared" | "personal";
	ownerUserId: string | null;
	isDefault: boolean;
	config: ProjectViewConfig;
};

type ViewDialog =
	| { kind: "save" }
	| { kind: "rename"; view: SavedViewTab }
	| { kind: "delete"; view: SavedViewTab };

const tabClass = (active: boolean) =>
	cn(
		"-mb-px border-b-2 px-2.5 py-1.5 text-sm transition-colors",
		active
			? "border-foreground font-medium text-foreground"
			: "border-transparent text-muted-foreground hover:text-foreground",
	);

/**
 * The Issues page's view tabs: the built-ins All, Active, My items and My agents, the saved shared and
 * personal views, and Save view. Saved views can be renamed, deleted and set as default from their menu.
 */
export function ViewTabs({
	projectId,
	views,
	view,
	canWriteShared,
	canManagePersonal,
	currentUserId,
	onSelectView,
}: {
	projectId: string;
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

	const scopeItems = canWriteShared
		? [
				{ value: "personal", label: m.project_view_personal() },
				{ value: "shared", label: m.project_view_shared() },
			]
		: [{ value: "personal", label: m.project_view_personal() }];

	function canManage(item: SavedViewTab) {
		if (item.scope === "shared")
			return canWriteShared && item.ownerUserId === null;
		return canManagePersonal && item.ownerUserId === currentUserId;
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
					.api.projects({ id: projectId })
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
						.api.projects({ id: projectId })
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
						.api.projects({ id: projectId })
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
						.api.projects({ id: projectId })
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
				<div
					role="tablist"
					aria-label={m.project_settings_views()}
					className="flex flex-wrap items-center gap-1"
				>
					{builtInViews.map((item) => {
						const active = activeBuiltIn === item.id;
						return (
							<button
								key={item.id}
								type="button"
								aria-current={active ? "page" : undefined}
								className={tabClass(active)}
								onClick={() =>
									onSelectView({
										...issueViewFromConfig(item.config),
										savedViewId: item.id,
									})
								}
							>
								{item.label()}
							</button>
						);
					})}
					{views.map((item) => {
						const active = view.savedViewId === item.id;
						return (
							<div key={item.id} className="flex items-center">
								<button
									type="button"
									aria-current={active ? "page" : undefined}
									title={
										item.scope === "shared"
											? m.project_view_shared()
											: m.project_view_personal()
									}
									className={cn(tabClass(active), "flex items-center gap-1")}
									onClick={() =>
										onSelectView({
											...issueViewFromConfig(item.config),
											savedViewId: item.id,
										})
									}
								>
									{item.name}
									{item.isDefault && (
										<StarIcon
											aria-hidden="true"
											className="size-3 fill-current"
										/>
									)}
								</button>
								{canManage(item) && (
									<DropdownMenu>
										<DropdownMenuTrigger
											render={
												<Button
													variant="ghost"
													size="icon-xs"
													aria-label={m.project_view_manage({
														name: item.name,
													})}
												/>
											}
										>
											<MoreHorizontalIcon />
										</DropdownMenuTrigger>
										<DropdownMenuContent align="end">
											<DropdownMenuItem onClick={() => openRename(item)}>
												{m.project_view_rename()}
											</DropdownMenuItem>
											<DropdownMenuItem onClick={() => void setDefault(item)}>
												{item.isDefault
													? m.project_view_unset_default()
													: m.project_view_set_default()}
											</DropdownMenuItem>
											<DropdownMenuItem
												variant="destructive"
												onClick={() => openDelete(item)}
											>
												{m.project_view_delete()}
											</DropdownMenuItem>
										</DropdownMenuContent>
									</DropdownMenu>
								)}
							</div>
						);
					})}
				</div>
				{canManagePersonal && (
					<Button
						variant="outline"
						size="sm"
						className="ml-auto"
						onClick={openSave}
					>
						{m.project_view_save()}
					</Button>
				)}
			</div>
			{tabsError && (
				<p role="alert" className="text-sm text-destructive">
					{tabsError}
				</p>
			)}

			<Dialog
				open={dialog !== null}
				onOpenChange={(open) => {
					if (!open) closeDialog();
				}}
			>
				<DialogContent>
					<DialogHeader>
						<DialogTitle>
							{dialog?.kind === "save"
								? m.project_view_save_title()
								: dialog?.kind === "rename"
									? m.project_view_rename_title()
									: dialog?.kind === "delete"
										? m.project_view_delete_title()
										: ""}
						</DialogTitle>
						{dialog?.kind === "delete" && (
							<DialogDescription>
								{m.project_view_delete_confirm({ name: dialog.view.name })}
							</DialogDescription>
						)}
					</DialogHeader>
					{dialog?.kind === "save" && (
						<div className="flex flex-col gap-4">
							<Field>
								<FieldLabel htmlFor="view-save-name">
									{m.project_view_name()}
								</FieldLabel>
								<Input
									id="view-save-name"
									value={name}
									maxLength={60}
									placeholder={m.project_view_name_placeholder()}
									onChange={(event) => setName(event.currentTarget.value)}
								/>
							</Field>
							<Field>
								<FieldLabel htmlFor="view-save-scope">
									{m.project_view_scope()}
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
										aria-label={m.project_view_scope()}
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
								<FieldDescription>
									{m.project_view_scope_hint()}
								</FieldDescription>
							</Field>
						</div>
					)}
					{dialog?.kind === "rename" && (
						<Field>
							<FieldLabel htmlFor="view-rename-name">
								{m.project_view_name()}
							</FieldLabel>
							<Input
								id="view-rename-name"
								value={name}
								maxLength={60}
								onChange={(event) => setName(event.currentTarget.value)}
							/>
						</Field>
					)}
					{error && (
						<p role="alert" className="text-sm text-destructive">
							{error}
						</p>
					)}
					<DialogFooter>
						<Button variant="outline" disabled={busy} onClick={closeDialog}>
							{m.cancel()}
						</Button>
						<Button
							variant={dialog?.kind === "delete" ? "destructive" : "default"}
							disabled={busy}
							onClick={() => void submit()}
						>
							{dialog?.kind === "delete" ? m.delete() : m.save()}
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</div>
	);
}
