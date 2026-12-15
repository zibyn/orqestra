import type { SaveErrors } from "@orqestra/api";
import { useForm, useSelector } from "@tanstack/react-form";
import { createFileRoute, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { z } from "zod";
import {
	ConsolePage,
	FormSheet,
	SheetForm,
	useSheet,
} from "#/components/ConsolePage";
import { Picker } from "#/components/Picker";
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
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "#/components/ui/table";
import { useTimeZone } from "#/hooks/use-time-zone";
import { api, ok } from "#/lib/api";
import { formErrorMessage, formErrors } from "#/lib/form-errors";
import { errorText } from "#/lib/save-errors";
import { m } from "#/paraglide/messages";
import { getLocale } from "#/paraglide/runtime";

const load = async () => {
	const [projects, users] = await Promise.all([
		ok(api().api.admin.projects.get()),
		ok(api().api.users.get()),
	]);
	return { projects, users: users.users };
};

export const Route = createFileRoute("/console/projects")({
	loader: load,
	component: AdminProjectsPage,
});

type Project = Awaited<ReturnType<typeof load>>["projects"][number];

const stateLabels = {
	active: m.admin_project_state_active,
	archived: m.admin_project_state_archived,
	deleting: m.admin_project_state_deleting,
};

/** Every Project on the instance, as metadata only: an Admin never sees its Brief, Conversations or Files. */
function AdminProjectsPage() {
	const { projects, users } = Route.useLoaderData();
	const router = useRouter();
	const locale = getLocale();
	const timeZone = useTimeZone();
	const [archiveError, setArchiveError] = useState("");
	const [confirmingArchive, setConfirmingArchive] = useState<Project>();
	const transfer = useSheet<Project>();

	const userOptions = users
		.filter((user) => user.id !== transfer.item?.owner?.id)
		.map((user) => ({
			value: user.id,
			label: user.email ? `${user.name} · ${user.email}` : user.name,
		}));

	async function archive(project: Project) {
		setArchiveError("");
		try {
			await ok(api().api.admin.projects({ id: project.id }).archive.post());
			await router.invalidate();
		} catch (e) {
			setArchiveError(errorText(e));
		}
	}

	return (
		<ConsolePage title={m.projects()} description={m.admin_projects_hint()}>
			<div className="overflow-x-auto rounded-xl border">
				<Table>
					<TableHeader>
						<TableRow>
							<TableHead>{m.project_name()}</TableHead>
							<TableHead>{m.admin_projects_owner()}</TableHead>
							<TableHead className="text-right">
								{m.admin_projects_members()}
							</TableHead>
							<TableHead className="text-right">
								{m.admin_projects_agents()}
							</TableHead>
							<TableHead className="text-right">
								{m.admin_projects_conversations()}
							</TableHead>
							<TableHead className="text-right">
								{m.admin_projects_issues()}
							</TableHead>
							<TableHead className="text-right">
								{m.admin_projects_open_issues()}
							</TableHead>
							<TableHead>{m.admin_projects_state()}</TableHead>
							<TableHead>{m.admin_projects_created()}</TableHead>
							<TableHead className="text-right">
								{m.admin_projects_actions()}
							</TableHead>
						</TableRow>
					</TableHeader>
					<TableBody>
						{projects.length === 0 && (
							<TableRow>
								<TableCell
									colSpan={10}
									className="text-center text-muted-foreground"
								>
									{m.project_empty()}
								</TableCell>
							</TableRow>
						)}
						{projects.map((project) => (
							<TableRow key={project.id}>
								<TableCell className="font-medium">{project.name}</TableCell>
								<TableCell>
									{project.owner ? (
										<>
											<p>{project.owner.name}</p>
											{project.owner.email && (
												<p className="text-xs text-muted-foreground">
													{project.owner.email}
												</p>
											)}
										</>
									) : (
										"—"
									)}
								</TableCell>
								<TableCell className="text-right">
									{project.memberCount.toLocaleString(locale)}
								</TableCell>
								<TableCell className="text-right">
									{project.agentCount.toLocaleString(locale)}
								</TableCell>
								<TableCell className="text-right">
									{project.conversationCount.toLocaleString(locale)}
								</TableCell>
								<TableCell className="text-right">
									{project.issueCount.toLocaleString(locale)}
								</TableCell>
								<TableCell className="text-right">
									{project.openIssueCount.toLocaleString(locale)}
								</TableCell>
								<TableCell>{stateLabels[project.state]()}</TableCell>
								<TableCell>
									{new Date(project.createdAt).toLocaleString(locale, {
										timeZone,
									})}
								</TableCell>
								<TableCell>
									<div className="flex justify-end gap-2">
										<Button
											variant="outline"
											size="sm"
											disabled={!userOptions.length}
											onClick={() => transfer.show(project)}
										>
											{m.admin_project_transfer()}
										</Button>
										{project.state === "active" && (
											<Button
												variant="outline"
												size="sm"
												onClick={() => setConfirmingArchive(project)}
											>
												{m.admin_project_archive()}
											</Button>
										)}
									</div>
								</TableCell>
							</TableRow>
						))}
					</TableBody>
				</Table>
			</div>
			{archiveError && (
				<Alert variant="destructive">
					<AlertDescription>{archiveError}</AlertDescription>
				</Alert>
			)}
			<FormSheet
				open={transfer.open}
				onClose={transfer.close}
				title={m.admin_project_transfer()}
				description={
					transfer.item &&
					m.admin_project_transfer_hint({ name: transfer.item.name })
				}
			>
				{transfer.item && (
					<TransferForm
						key={`${transfer.item.id}-${transfer.open}`}
						projectId={transfer.item.id}
						initialUserId={userOptions[0]?.value ?? ""}
						userOptions={userOptions}
						onDone={transfer.close}
					/>
				)}
			</FormSheet>
			<AlertDialog
				open={!!confirmingArchive}
				onOpenChange={(open) => {
					if (!open) setConfirmingArchive(undefined);
				}}
			>
				{confirmingArchive && (
					<AlertDialogContent>
						<AlertDialogHeader>
							<AlertDialogTitle>{m.admin_project_archive()}</AlertDialogTitle>
							<AlertDialogDescription>
								{m.admin_project_archive_confirm({
									name: confirmingArchive.name,
								})}
							</AlertDialogDescription>
						</AlertDialogHeader>
						<AlertDialogFooter>
							<AlertDialogCancel>{m.cancel()}</AlertDialogCancel>
							<AlertDialogAction
								variant="destructive"
								onClick={() => {
									const project = confirmingArchive;
									setConfirmingArchive(undefined);
									void archive(project);
								}}
							>
								{m.admin_project_archive()}
							</AlertDialogAction>
						</AlertDialogFooter>
					</AlertDialogContent>
				)}
			</AlertDialog>
		</ConsolePage>
	);
}

function TransferForm({
	projectId,
	initialUserId,
	userOptions,
	onDone,
}: {
	projectId: string;
	initialUserId: string;
	userOptions: { value: string; label: string }[];
	onDone: () => void;
}) {
	const router = useRouter();
	const form = useForm({
		defaultValues: { userId: initialUserId },
		validators: {
			onSubmit: z.object({
				userId: z.string().superRefine((value, ctx) => {
					if (!value.trim())
						ctx.addIssue({ code: "custom", message: m.save_required() });
				}),
			}),
		},
		onSubmit: async ({ value, formApi }) => {
			try {
				await ok(
					api()
						.api.admin.projects({ id: projectId })
						.owner.post({ userId: value.userId }),
				);
			} catch (e) {
				const errors = (e as { value?: { errors?: SaveErrors } } | null)?.value
					?.errors;
				if (errors) {
					const mapped = formErrors(errors);
					const rest = Object.entries(mapped.fields).filter(
						([field]) => field !== "userId",
					);
					if (!mapped.form && rest.length) mapped.form = rest[0][1];
					formApi.setErrorMap({ onSubmit: mapped });
				} else {
					formApi.setErrorMap({
						onSubmit: { form: { message: errorText(e) }, fields: {} },
					});
				}
				return;
			}
			await router.invalidate();
			onDone();
		},
	});
	const isSubmitting = useSelector(form.store, (state) => state.isSubmitting);
	const formError = useSelector(form.store, (state) =>
		formErrorMessage(state.errorMap.onSubmit),
	);

	return (
		<SheetForm
			onSubmit={() => {
				if (!isSubmitting) void form.handleSubmit();
			}}
			busy={isSubmitting}
			submitLabel={m.admin_project_transfer()}
		>
			<form.Field name="userId">
				{(field) => {
					const error = field.state.meta.errors
						.map((e) => formErrorMessage(e))
						.filter(Boolean)
						.join(" ");
					return (
						<Picker
							label={m.admin_project_transfer_user()}
							value={field.state.value}
							onChange={(v) => field.handleChange(v)}
							items={userOptions}
							error={error || undefined}
						/>
					);
				}}
			</form.Field>
			{formError && (
				<Alert variant="destructive" className="mt-3">
					<AlertDescription>{formError}</AlertDescription>
				</Alert>
			)}
		</SheetForm>
	);
}
