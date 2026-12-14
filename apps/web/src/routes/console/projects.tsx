import { createFileRoute, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import {
	ConsolePage,
	FormSheet,
	SheetForm,
	useSheet,
} from "#/components/ConsolePage";
import { Picker } from "#/components/Picker";
import { Button } from "#/components/ui/button";
import { FieldError } from "#/components/ui/field";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "#/components/ui/table";
import { api, ok } from "#/lib/api";
import { errorText } from "#/lib/save-errors";
import { m } from "#/paraglide/messages";
import { getLocale } from "#/paraglide/runtime";

export const Route = createFileRoute("/console/projects")({
	loader: async () => {
		const [projects, users] = await Promise.all([
			ok(api().api.admin.projects.get()),
			ok(api().api.users.get()),
		]);
		return { projects, users: users.users };
	},
	component: AdminProjectsPage,
});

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
	const [archiveError, setArchiveError] = useState("");
	const transfer = useSheet<(typeof projects)[number]>();
	const [target, setTarget] = useState("");
	const [busy, setBusy] = useState(false);
	const [transferError, setTransferError] = useState("");

	const userOptions = users
		.filter((user) => user.id !== transfer.item?.owner?.id)
		.map((user) => ({
			value: user.id,
			label: user.email ? `${user.name} · ${user.email}` : user.name,
		}));

	function openTransfer(project: (typeof projects)[number]) {
		// start on the first User who could take it, so the sheet is ready to submit
		setTarget(users.find((user) => user.id !== project.owner?.id)?.id ?? "");
		setTransferError("");
		transfer.show(project);
	}

	async function saveTransfer() {
		if (!transfer.item || !target) return;
		setBusy(true);
		setTransferError("");
		try {
			await ok(
				api()
					.api.admin.projects({ id: transfer.item.id })
					.owner.post({ userId: target }),
			);
			await router.invalidate();
			transfer.close();
		} catch (e) {
			setTransferError(errorText(e));
		} finally {
			setBusy(false);
		}
	}

	async function archive(project: (typeof projects)[number]) {
		if (
			!window.confirm(m.admin_project_archive_confirm({ name: project.name }))
		)
			return;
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
									{new Date(project.createdAt).toLocaleString(locale)}
								</TableCell>
								<TableCell>
									<div className="flex justify-end gap-2">
										<Button
											variant="outline"
											size="sm"
											disabled={!userOptions.length}
											onClick={() => openTransfer(project)}
										>
											{m.admin_project_transfer()}
										</Button>
										{project.state === "active" && (
											<Button
												variant="outline"
												size="sm"
												onClick={() => void archive(project)}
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
			<FieldError>{archiveError}</FieldError>
			<FormSheet
				open={transfer.open}
				onClose={transfer.close}
				title={m.admin_project_transfer()}
				description={
					transfer.item &&
					m.admin_project_transfer_hint({ name: transfer.item.name })
				}
			>
				<SheetForm
					onSubmit={() => void saveTransfer()}
					busy={busy}
					submitLabel={m.admin_project_transfer()}
				>
					<Picker
						label={m.admin_project_transfer_user()}
						value={target}
						onChange={setTarget}
						items={userOptions}
					/>
					<FieldError>{transferError}</FieldError>
				</SheetForm>
			</FormSheet>
		</ConsolePage>
	);
}
