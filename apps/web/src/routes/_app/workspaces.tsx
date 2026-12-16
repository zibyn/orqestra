import type { SaveErrors } from "@orqestra/api";
import { useForm, useSelector } from "@tanstack/react-form";
import {
	createFileRoute,
	getRouteApi,
	Link,
	useNavigate,
	useRouter,
} from "@tanstack/react-router";
import { ChevronDownIcon, FolderKanbanIcon, PlusIcon } from "lucide-react";
import { useState } from "react";
import { z } from "zod";
import { PageFrame } from "#/components/PageFrame";
import { Alert, AlertDescription } from "#/components/ui/alert";
import { Badge } from "#/components/ui/badge";
import { Button } from "#/components/ui/button";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "#/components/ui/collapsible";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "#/components/ui/dialog";
import {
	Empty,
	EmptyContent,
	EmptyDescription,
	EmptyHeader,
	EmptyMedia,
	EmptyTitle,
} from "#/components/ui/empty";
import {
	Field,
	FieldError,
	FieldGroup,
	FieldLabel,
} from "#/components/ui/field";
import { Input } from "#/components/ui/input";
import { Spinner } from "#/components/ui/spinner";
import { Textarea } from "#/components/ui/textarea";
import { useTimeZone } from "#/hooks/use-time-zone";
import { api, ok } from "#/lib/api";
import { formErrorMessage, formErrors } from "#/lib/form-errors";
import {
	healthClasses,
	healthLabels,
	roleLabels,
	type WorkspaceUpdateHealth,
} from "#/lib/labels";
import { errorText } from "#/lib/save-errors";
import { threadTime } from "#/lib/threads";
import { m } from "#/paraglide/messages";
import { getLocale } from "#/paraglide/runtime";

export const Route = createFileRoute("/_app/workspaces")({
	component: WorkspacesPage,
});

const app = getRouteApi("/_app");

type ListedWorkspace = {
	id: string;
	name: string;
	description: string;
	state: "active" | "archived" | "deleting";
	role: "owner" | "editor" | "viewer";
	updatedAt: Date | string;
	memberCount: number;
	agentMemberCount: number;
	issueCount: number;
	openIssueCount: number;
	latestUpdateHealth: WorkspaceUpdateHealth | null;
	latestUpdateAt: Date | string | null;
};

function HealthBadge({
	health,
	at,
	locale,
	timeZone,
}: {
	health: WorkspaceUpdateHealth | null;
	at: Date | string | null;
	locale: string;
	timeZone: string;
}) {
	if (!health)
		return (
			<Badge variant="outline" className="border-dashed text-muted-foreground">
				{m.workspace_update_empty()}
			</Badge>
		);
	return (
		<Badge
			variant={health === "off_track" ? "destructive" : "outline"}
			className={healthClasses[health]}
			title={at ? threadTime(at, locale, timeZone) : undefined}
		>
			{healthLabels[health]()}
		</Badge>
	);
}

function WorkspaceCard({
	workspace,
	locale,
	timeZone,
	archived = false,
}: {
	workspace: ListedWorkspace;
	locale: string;
	timeZone: string;
	archived?: boolean;
}) {
	return (
		<li>
			<Link
				to="/workspaces/$workspaceId"
				params={{ workspaceId: workspace.id }}
				className={
					archived
						? "group flex flex-col gap-3 rounded-xl border border-dashed bg-muted/30 px-4 py-4 text-sm transition-colors hover:bg-muted/50"
						: "group flex flex-col gap-3 rounded-xl border bg-card px-4 py-4 text-sm transition-colors hover:bg-accent/50"
				}
			>
				<div className="flex flex-wrap items-start justify-between gap-2">
					<div className="flex min-w-0 flex-wrap items-center gap-2">
						<span className="truncate font-medium group-hover:underline">
							{workspace.name}
						</span>
						<Badge variant="outline">{roleLabels[workspace.role]()}</Badge>
					</div>
					<HealthBadge
						health={workspace.latestUpdateHealth}
						at={workspace.latestUpdateAt}
						locale={locale}
						timeZone={timeZone}
					/>
				</div>
				{workspace.description.trim() && (
					<p className="line-clamp-2 text-muted-foreground">
						{workspace.description}
					</p>
				)}
				<div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
					<span>
						{m.workspaces_index_issues({
							open: workspace.openIssueCount,
							total: workspace.issueCount,
						})}
					</span>
					<span>
						{m.workspaces_index_members({ count: workspace.memberCount })}
					</span>
					<span>
						{m.workspaces_index_agents({ count: workspace.agentMemberCount })}
					</span>
					<time
						dateTime={new Date(workspace.updatedAt).toISOString()}
						className="ml-auto"
					>
						{m.workspaces_index_updated({
							time: threadTime(workspace.updatedAt, locale, timeZone),
						})}
					</time>
				</div>
			</Link>
		</li>
	);
}

function CreateWorkspaceDialog({
	open,
	onOpenChange,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
}) {
	const router = useRouter();
	const navigate = useNavigate();
	const form = useForm({
		defaultValues: { name: "", description: "" },
		validators: {
			onSubmit: z.object({
				name: z
					.string()
					.refine((value) => value.trim().length > 0, m.save_required())
					.refine(
						(value) => value.trim().length <= 100,
						m.workspace_name_too_long(),
					),
				description: z
					.string()
					.refine(
						(value) => value.length <= 500,
						m.workspace_description_too_long(),
					),
			}),
		},
		onSubmit: async ({ value, formApi }) => {
			const name = value.name.trim();
			const description = value.description.trim();
			const locale = getLocale() === "en" ? "en" : "zh";
			let created: { id: string };
			try {
				created = await ok(
					api().api.workspaces.post(
						description ? { name, description, locale } : { name, locale },
					),
				);
			} catch (e) {
				const errors = (e as { value?: { errors?: SaveErrors } } | null)?.value
					?.errors;
				formApi.setErrorMap({
					onSubmit: errors
						? formErrors(errors)
						: { form: { message: errorText(e) }, fields: {} },
				});
				return;
			}
			formApi.reset();
			onOpenChange(false);
			await router.invalidate();
			await navigate({
				to: "/workspaces/$workspaceId",
				params: { workspaceId: created.id },
			});
		},
	});
	const isSubmitting = useSelector(form.store, (state) => state.isSubmitting);
	const formError = useSelector(form.store, (state) =>
		formErrorMessage(state.errorMap.onSubmit),
	);

	function close() {
		if (isSubmitting) return;
		form.reset();
		onOpenChange(false);
	}

	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				if (next) onOpenChange(true);
				else close();
			}}
		>
			<DialogContent showCloseButton={false} className="sm:max-w-md">
				<DialogHeader>
					<DialogTitle>{m.workspace_new()}</DialogTitle>
					<DialogDescription>{m.workspace_create_hint()}</DialogDescription>
				</DialogHeader>
				<form
					noValidate
					onSubmit={(event) => {
						event.preventDefault();
						if (!isSubmitting) void form.handleSubmit();
					}}
					className="flex flex-col gap-4"
				>
					<FieldGroup className="gap-4">
						<form.Field name="name">
							{(field) => {
								const isInvalid =
									field.state.meta.isTouched && !field.state.meta.isValid;
								return (
									<Field
										data-invalid={isInvalid || undefined}
										data-disabled={isSubmitting || undefined}
									>
										<FieldLabel htmlFor="workspace-name">
											{m.workspace_name()}
										</FieldLabel>
										<Input
											id="workspace-name"
											name={field.name}
											value={field.state.value}
											placeholder={m.workspace_name_placeholder()}
											disabled={isSubmitting}
											onBlur={field.handleBlur}
											onChange={(event) =>
												field.handleChange(event.currentTarget.value)
											}
											aria-invalid={isInvalid}
											autoComplete="off"
										/>
										<FieldError errors={field.state.meta.errors} />
									</Field>
								);
							}}
						</form.Field>
						<form.Field name="description">
							{(field) => {
								const isInvalid =
									field.state.meta.isTouched && !field.state.meta.isValid;
								return (
									<Field
										data-invalid={isInvalid || undefined}
										data-disabled={isSubmitting || undefined}
									>
										<FieldLabel htmlFor="workspace-description">
											{m.workspace_description()}
										</FieldLabel>
										<Textarea
											id="workspace-description"
											name={field.name}
											value={field.state.value}
											placeholder={m.workspace_description_placeholder()}
											rows={3}
											disabled={isSubmitting}
											onBlur={field.handleBlur}
											onChange={(event) =>
												field.handleChange(event.currentTarget.value)
											}
											aria-invalid={isInvalid}
										/>
										<FieldError errors={field.state.meta.errors} />
									</Field>
								);
							}}
						</form.Field>
					</FieldGroup>
					{formError && (
						<Alert variant="destructive">
							<AlertDescription>{formError}</AlertDescription>
						</Alert>
					)}
					<DialogFooter>
						<Button
							type="button"
							variant="outline"
							disabled={isSubmitting}
							onClick={close}
						>
							{m.cancel()}
						</Button>
						<Button type="submit" disabled={isSubmitting}>
							{isSubmitting && <Spinner data-icon="inline-start" />}
							{m.workspace_create()}
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}

function WorkspacesPage() {
	const { workspaces } = app.useLoaderData();
	const locale = getLocale();
	const timeZone = useTimeZone();
	const [createOpen, setCreateOpen] = useState(false);
	const activeWorkspaces = workspaces.filter(
		(workspace) => workspace.state !== "archived",
	);
	const archivedWorkspaces = workspaces.filter(
		(workspace) => workspace.state === "archived",
	);

	return (
		<PageFrame
			title={m.workspaces()}
			description={m.workspaces_hint()}
			actions={
				<Button onClick={() => setCreateOpen(true)}>
					<PlusIcon data-icon="inline-start" />
					{m.workspace_new()}
				</Button>
			}
		>
			{workspaces.length === 0 ? (
				<Empty className="border">
					<EmptyHeader>
						<EmptyMedia variant="icon">
							<FolderKanbanIcon />
						</EmptyMedia>
						<EmptyTitle>{m.workspace_empty()}</EmptyTitle>
						<EmptyDescription>{m.workspaces_empty_hint()}</EmptyDescription>
					</EmptyHeader>
					<EmptyContent>
						<Button onClick={() => setCreateOpen(true)}>
							<PlusIcon data-icon="inline-start" />
							{m.workspace_new()}
						</Button>
					</EmptyContent>
				</Empty>
			) : (
				<div className="flex flex-col gap-6">
					{activeWorkspaces.length > 0 && (
						<ul className="flex flex-col gap-3">
							{activeWorkspaces.map((workspace) => (
								<WorkspaceCard
									key={workspace.id}
									workspace={workspace}
									locale={locale}
									timeZone={timeZone}
								/>
							))}
						</ul>
					)}
					{archivedWorkspaces.length > 0 && (
						<Collapsible>
							<CollapsibleTrigger className="group flex cursor-pointer items-center gap-2 py-1 text-sm font-medium text-muted-foreground hover:text-foreground">
								<ChevronDownIcon className="size-4 transition-transform group-data-[panel-open]:rotate-180" />
								{m.workspaces_archived_group({
									count: archivedWorkspaces.length,
								})}
							</CollapsibleTrigger>
							<CollapsibleContent>
								<ul className="flex flex-col gap-3 pt-2">
									{archivedWorkspaces.map((workspace) => (
										<WorkspaceCard
											key={workspace.id}
											workspace={workspace}
											locale={locale}
											timeZone={timeZone}
											archived
										/>
									))}
								</ul>
							</CollapsibleContent>
						</Collapsible>
					)}
				</div>
			)}
			<CreateWorkspaceDialog open={createOpen} onOpenChange={setCreateOpen} />
		</PageFrame>
	);
}
