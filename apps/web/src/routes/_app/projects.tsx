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
import { errorText } from "#/lib/save-errors";
import { threadTime } from "#/lib/threads";
import { m } from "#/paraglide/messages";
import { getLocale } from "#/paraglide/runtime";

export const Route = createFileRoute("/_app/projects")({
	component: ProjectsPage,
});

const app = getRouteApi("/_app");

type Health = "on_track" | "at_risk" | "off_track";

type ListedProject = {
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
	latestUpdateHealth: Health | null;
	latestUpdateAt: Date | string | null;
};

const roleLabels: Record<ListedProject["role"], () => string> = {
	owner: m.project_role_owner,
	editor: m.project_role_editor,
	viewer: m.project_role_viewer,
};

const healthLabels: Record<Health, () => string> = {
	on_track: m.project_update_health_on_track,
	at_risk: m.project_update_health_at_risk,
	off_track: m.project_update_health_off_track,
};

const healthClasses: Record<Health, string> = {
	on_track: "border-success/40 text-success",
	at_risk: "border-warning/40 text-warning",
	off_track: "",
};

function HealthBadge({
	health,
	at,
	locale,
	timeZone,
}: {
	health: Health | null;
	at: Date | string | null;
	locale: string;
	timeZone: string;
}) {
	if (!health)
		return (
			<Badge variant="outline" className="border-dashed text-muted-foreground">
				{m.project_update_empty()}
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

function ProjectCard({
	project,
	locale,
	timeZone,
	archived = false,
}: {
	project: ListedProject;
	locale: string;
	timeZone: string;
	archived?: boolean;
}) {
	return (
		<li>
			<Link
				to="/projects/$projectId"
				params={{ projectId: project.id }}
				className={
					archived
						? "group flex flex-col gap-3 rounded-xl border border-dashed bg-muted/30 px-4 py-4 text-sm transition-colors hover:bg-muted/50"
						: "group flex flex-col gap-3 rounded-xl border bg-card px-4 py-4 text-sm transition-colors hover:bg-accent/50"
				}
			>
				<div className="flex flex-wrap items-start justify-between gap-2">
					<div className="flex min-w-0 flex-wrap items-center gap-2">
						<span className="truncate font-medium group-hover:underline">
							{project.name}
						</span>
						<Badge variant="outline">{roleLabels[project.role]()}</Badge>
					</div>
					<HealthBadge
						health={project.latestUpdateHealth}
						at={project.latestUpdateAt}
						locale={locale}
						timeZone={timeZone}
					/>
				</div>
				{project.description.trim() && (
					<p className="line-clamp-2 text-muted-foreground">
						{project.description}
					</p>
				)}
				<div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
					<span>
						{m.projects_index_issues({
							open: project.openIssueCount,
							total: project.issueCount,
						})}
					</span>
					<span>
						{m.projects_index_members({ count: project.memberCount })}
					</span>
					<span>
						{m.projects_index_agents({ count: project.agentMemberCount })}
					</span>
					<time
						dateTime={new Date(project.updatedAt).toISOString()}
						className="ml-auto"
					>
						{m.projects_index_updated({
							time: threadTime(project.updatedAt, locale, timeZone),
						})}
					</time>
				</div>
			</Link>
		</li>
	);
}

function CreateProjectDialog({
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
						m.project_name_too_long(),
					),
				description: z
					.string()
					.refine(
						(value) => value.length <= 500,
						m.project_description_too_long(),
					),
			}),
		},
		onSubmit: async ({ value, formApi }) => {
			const name = value.name.trim();
			const description = value.description.trim();
			let created: { id: string };
			try {
				created = await ok(
					api().api.projects.post(
						description ? { name, description } : { name },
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
				to: "/projects/$projectId",
				params: { projectId: created.id },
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
					<DialogTitle>{m.project_new()}</DialogTitle>
					<DialogDescription>{m.project_create_hint()}</DialogDescription>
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
										<FieldLabel htmlFor="project-name">
											{m.project_name()}
										</FieldLabel>
										<Input
											id="project-name"
											name={field.name}
											value={field.state.value}
											placeholder={m.project_name_placeholder()}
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
										<FieldLabel htmlFor="project-description">
											{m.project_description()}
										</FieldLabel>
										<Textarea
											id="project-description"
											name={field.name}
											value={field.state.value}
											placeholder={m.project_description_placeholder()}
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
							{m.project_create()}
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}

function ProjectsPage() {
	const { projects } = app.useLoaderData();
	const locale = getLocale();
	const timeZone = useTimeZone();
	const [createOpen, setCreateOpen] = useState(false);
	const activeProjects = projects.filter(
		(project) => project.state !== "archived",
	);
	const archivedProjects = projects.filter(
		(project) => project.state === "archived",
	);

	return (
		<div className="flex-1 overflow-y-auto px-4 py-6 md:px-10 md:py-10">
			<div className="mx-auto flex w-full max-w-5xl flex-col gap-6">
				<header className="flex flex-wrap items-end justify-between gap-4">
					<div className="flex flex-col gap-1">
						<h1 className="text-2xl font-semibold tracking-tight">
							{m.projects()}
						</h1>
						<p className="text-sm text-muted-foreground">{m.projects_hint()}</p>
					</div>
					<Button onClick={() => setCreateOpen(true)}>
						<PlusIcon data-icon="inline-start" />
						{m.project_new()}
					</Button>
				</header>

				{projects.length === 0 ? (
					<Empty className="border">
						<EmptyHeader>
							<EmptyMedia variant="icon">
								<FolderKanbanIcon />
							</EmptyMedia>
							<EmptyTitle>{m.project_empty()}</EmptyTitle>
							<EmptyDescription>{m.projects_empty_hint()}</EmptyDescription>
						</EmptyHeader>
						<EmptyContent>
							<Button onClick={() => setCreateOpen(true)}>
								<PlusIcon data-icon="inline-start" />
								{m.project_new()}
							</Button>
						</EmptyContent>
					</Empty>
				) : (
					<div className="flex flex-col gap-6">
						{activeProjects.length > 0 && (
							<ul className="flex flex-col gap-3">
								{activeProjects.map((project) => (
									<ProjectCard
										key={project.id}
										project={project}
										locale={locale}
										timeZone={timeZone}
									/>
								))}
							</ul>
						)}
						{archivedProjects.length > 0 && (
							<Collapsible>
								<CollapsibleTrigger className="group flex cursor-pointer items-center gap-2 py-1 text-sm font-medium text-muted-foreground hover:text-foreground">
									<ChevronDownIcon className="size-4 transition-transform group-data-[panel-open]:rotate-180" />
									{m.projects_archived_group({
										count: archivedProjects.length,
									})}
								</CollapsibleTrigger>
								<CollapsibleContent>
									<ul className="flex flex-col gap-3 pt-2">
										{archivedProjects.map((project) => (
											<ProjectCard
												key={project.id}
												project={project}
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
			</div>
			<CreateProjectDialog open={createOpen} onOpenChange={setCreateOpen} />
		</div>
	);
}
