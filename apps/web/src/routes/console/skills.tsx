import type { SaveErrors } from "@orqestra/api";
import { useForm, useSelector } from "@tanstack/react-form";
import { createFileRoute, useRouter } from "@tanstack/react-router";
import {
	BookOpenIcon,
	FileIcon,
	PlusIcon,
	Trash2Icon,
	UploadIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import {
	ConsolePage,
	DeleteButton,
	FormSheet,
	Item,
	ItemList,
	SheetForm,
	useSheet,
} from "#/components/ConsolePage";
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
import { Badge } from "#/components/ui/badge";
import { Button } from "#/components/ui/button";
import {
	Field,
	FieldDescription,
	FieldError,
	FieldGroup,
	FieldLabel,
} from "#/components/ui/field";
import { Input } from "#/components/ui/input";
import {
	InputGroup,
	InputGroupAddon,
	InputGroupButton,
	InputGroupInput,
} from "#/components/ui/input-group";
import { SheetFooter } from "#/components/ui/sheet";
import { Spinner } from "#/components/ui/spinner";
import { Switch } from "#/components/ui/switch";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "#/components/ui/table";
import { Textarea } from "#/components/ui/textarea";
import { useTimeZone } from "#/hooks/use-time-zone";
import { api, ok } from "#/lib/api";
import { formErrorMessage, formErrors } from "#/lib/form-errors";
import { errorText, firstError, saved } from "#/lib/save-errors";
import { m } from "#/paraglide/messages";
import { getLocale } from "#/paraglide/runtime";

const skillsApi = () => api().api.skills;

export const Route = createFileRoute("/console/skills")({
	loader: () => ok(skillsApi().get()),
	component: Skills,
});

type Confirmation = {
	title: string;
	message: string;
	confirmLabel: string;
	destructive?: boolean;
	resolve: (confirmed: boolean) => void;
};

type UploadResult = { errors: SaveErrors; name?: string };

/** Skills uploaded as zips or written here, each with its versions. */
function Skills() {
	const skills = Route.useLoaderData();
	const router = useRouter();
	const timeZone = useTimeZone();
	const input = useRef<HTMLInputElement>(null);
	const [busy, setBusy] = useState<string>();
	const sheet = useSheet<
		{ kind: "new"; name?: never } | { kind: "files" | "versions"; name: string }
	>();
	const [error, setError] = useState("");
	const [confirming, setConfirming] = useState<Confirmation>();

	const confirmAction = (request: Omit<Confirmation, "resolve">) =>
		new Promise<boolean>((resolve) => setConfirming({ ...request, resolve }));

	async function act(key: string, action: () => Promise<unknown>) {
		setBusy(key);
		try {
			await action();
			setError("");
			await router.invalidate();
		} catch (e) {
			setError(errorText(e));
		} finally {
			setBusy(undefined);
		}
	}

	async function upload(file: File) {
		// not through Eden, which would send the File as JSON
		const send = async (replace: boolean) => {
			const response = await fetch(`/api/skills?replace=${replace}`, {
				method: "POST",
				body: file,
			});
			const value: UploadResult = await response.json();
			if (response.ok || response.status === 422) return value;
			// as Eden throws it, for errorText
			throw { status: response.status, value };
		};
		let result = await send(false);
		if (result.errors.name?.code === "skill_exists") {
			if (
				!(await confirmAction({
					title: m.upload_skill(),
					message: m.skill_exists_confirm({ name: result.name ?? "" }),
					confirmLabel: m.upload_skill(),
				}))
			)
				return;
			result = await send(true);
		} else if (result.errors.name) return;
		const failed = firstError(result);
		if (failed) throw new Error(failed);
	}

	const shown = skills.find((s) => s.name === sheet.item?.name);

	return (
		<ConsolePage
			title={m.skills()}
			description={m.skills_hint()}
			action={
				<>
					<input
						ref={input}
						type="file"
						accept=".zip,application/zip"
						className="hidden"
						aria-label={m.upload_skill()}
						onChange={(e) => {
							const file = e.target.files?.[0];
							e.target.value = "";
							if (file) void act("upload", () => upload(file));
						}}
					/>
					<Button
						variant="outline"
						disabled={!!busy}
						onClick={() => input.current?.click()}
					>
						{busy === "upload" ? (
							<Spinner data-icon="inline-start" />
						) : (
							<UploadIcon data-icon="inline-start" />
						)}
						{m.upload_skill()}
					</Button>
					<Button onClick={() => sheet.show({ kind: "new" })}>
						<PlusIcon data-icon="inline-start" />
						{m.new_skill()}
					</Button>
				</>
			}
		>
			{error && (
				<Alert variant="destructive">
					<AlertDescription>{error}</AlertDescription>
				</Alert>
			)}
			<ItemList
				empty={{
					icon: BookOpenIcon,
					title: m.no_skills_title(),
					hint: m.no_skills(),
				}}
			>
				{skills.map((s) => (
					<Item
						key={s.name}
						title={
							<>
								<span className="font-mono">{s.name}</span>
								<Badge variant="outline" className="font-mono">
									v{s.versions.find((v) => v.id === s.currentVersionId)?.number}
								</Badge>
							</>
						}
						description={s.description}
						actions={
							<>
								<Switch
									aria-label={m.skill_enabled()}
									checked={s.enabled}
									disabled={!!busy}
									onCheckedChange={(enabled) =>
										act(`enable-${s.name}`, () =>
											ok(
												skillsApi()({ name: s.name }).enabled.put({ enabled }),
											),
										)
									}
								/>
								<Button
									size="sm"
									variant="ghost"
									onClick={() => sheet.show({ kind: "versions", name: s.name })}
								>
									{m.skill_versions()}
								</Button>
								<Button
									size="sm"
									variant="outline"
									disabled={s.currentVersionId === null}
									onClick={() => sheet.show({ kind: "files", name: s.name })}
								>
									{m.edit_skill_files()}
								</Button>
								<DeleteButton
									busy={busy === `delete-${s.name}`}
									disabled={!!busy}
									onClick={async () => {
										if (
											!(await confirmAction({
												title: m.delete(),
												message: m.delete_skill_confirm(),
												confirmLabel: m.delete(),
												destructive: true,
											}))
										)
											return;
										await act(`delete-${s.name}`, () =>
											ok(skillsApi()({ name: s.name }).delete()),
										);
									}}
								/>
							</>
						}
					/>
				))}
			</ItemList>
			<FormSheet
				open={sheet.open}
				onClose={sheet.close}
				className={
					sheet.item?.kind === "new"
						? undefined
						: "data-[side=right]:sm:max-w-3xl"
				}
				title={
					sheet.item?.kind === "new" ? (
						m.new_skill()
					) : (
						<span className="font-mono">{sheet.item?.name}</span>
					)
				}
				description={
					sheet.item?.kind === "new"
						? m.new_skill_hint()
						: sheet.item?.kind === "versions"
							? m.skill_versions()
							: m.edit_skill_files()
				}
			>
				{sheet.item?.kind === "new" && <NewSkillForm onDone={sheet.close} />}
				{sheet.item?.kind === "files" && shown?.currentVersionId != null && (
					<SkillEditor
						name={shown.name}
						base={shown.currentVersionId}
						onClose={sheet.close}
					/>
				)}
				{sheet.item?.kind === "versions" && shown && (
					<div className="flex-1 overflow-y-auto p-4">
						<Table>
							<TableHeader>
								<TableRow>
									<TableHead>{m.skill_version()}</TableHead>
									<TableHead>{m.skill_uploaded_at()}</TableHead>
									<TableHead>{m.skill_description()}</TableHead>
									<TableHead />
								</TableRow>
							</TableHeader>
							<TableBody>
								{shown.versions.map((v) => (
									<TableRow key={v.id}>
										<TableCell className="font-mono">v{v.number}</TableCell>
										<TableCell>
											{new Date(v.createdAt).toLocaleString(getLocale(), {
												timeZone,
											})}
										</TableCell>
										<TableCell className="max-w-xs truncate">
											{v.description}
										</TableCell>
										<TableCell className="text-right">
											{v.id === shown.currentVersionId ? (
												<Badge variant="secondary">
													{m.skill_current_version()}
												</Badge>
											) : (
												<Button
													size="sm"
													variant="outline"
													disabled={!!busy}
													onClick={async () => {
														if (
															!(await confirmAction({
																title: m.skill_rollback(),
																message: m.skill_rollback_confirm({
																	number: v.number,
																}),
																confirmLabel: m.skill_rollback(),
															}))
														)
															return;
														await act(`version-${v.id}`, () =>
															ok(
																skillsApi()({ name: shown.name }).current.put({
																	versionId: v.id,
																}),
															),
														);
													}}
												>
													{busy === `version-${v.id}` && (
														<Spinner data-icon="inline-start" />
													)}
													{m.skill_rollback()}
												</Button>
											)}
										</TableCell>
									</TableRow>
								))}
							</TableBody>
						</Table>
						{error && (
							<Alert variant="destructive">
								<AlertDescription>{error}</AlertDescription>
							</Alert>
						)}
					</div>
				)}
			</FormSheet>
			<AlertDialog
				open={!!confirming}
				onOpenChange={(open) => {
					if (!open) {
						confirming?.resolve(false);
						setConfirming(undefined);
					}
				}}
			>
				{confirming && (
					<AlertDialogContent>
						<AlertDialogHeader>
							<AlertDialogTitle>{confirming.title}</AlertDialogTitle>
							<AlertDialogDescription>
								{confirming.message}
							</AlertDialogDescription>
						</AlertDialogHeader>
						<AlertDialogFooter>
							<AlertDialogCancel>{m.cancel()}</AlertDialogCancel>
							<AlertDialogAction
								variant={confirming.destructive ? "destructive" : "default"}
								onClick={() => {
									confirming.resolve(true);
									setConfirming(undefined);
								}}
							>
								{confirming.confirmLabel}
							</AlertDialogAction>
						</AlertDialogFooter>
					</AlertDialogContent>
				)}
			</AlertDialog>
		</ConsolePage>
	);
}

/** Creates a Skill whose SKILL.md holds only the name and description. */
function NewSkillForm({ onDone }: { onDone: () => void }) {
	const router = useRouter();
	const form = useForm({
		defaultValues: { name: "", description: "" },
		validators: {
			onSubmit: z.object({
				name: z.string().superRefine((value, ctx) => {
					if (!value.trim())
						ctx.addIssue({ code: "custom", message: m.save_required() });
				}),
				description: z.string().superRefine((value, ctx) => {
					if (!value.trim())
						ctx.addIssue({ code: "custom", message: m.save_required() });
				}),
			}),
		},
		onSubmit: async ({ value, formApi }) => {
			try {
				const result = await saved(
					skillsApi()({ name: value.name }).put({
						description: value.description,
					}),
				);
				if (Object.keys(result.errors).length) {
					formApi.setErrorMap({ onSubmit: formErrors(result.errors) });
					return;
				}
			} catch (e) {
				formApi.setErrorMap({
					onSubmit: { form: { message: errorText(e) }, fields: {} },
				});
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
			submitLabel={m.create_skill()}
		>
			<FieldGroup className="gap-5">
				<form.Field name="name">
					{(field) => {
						const isInvalid =
							field.state.meta.isTouched && !field.state.meta.isValid;
						return (
							<Field data-invalid={isInvalid}>
								<FieldLabel htmlFor="new-skill-name">
									{m.skill_name()}
								</FieldLabel>
								<Input
									id="new-skill-name"
									name={field.name}
									className="font-mono"
									value={field.state.value}
									onBlur={field.handleBlur}
									onChange={(e) => field.handleChange(e.currentTarget.value)}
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
							<Field data-invalid={isInvalid}>
								<FieldLabel htmlFor="new-skill-description">
									{m.skill_description()}
								</FieldLabel>
								<Textarea
									id="new-skill-description"
									name={field.name}
									value={field.state.value}
									onBlur={field.handleBlur}
									onChange={(e) => field.handleChange(e.currentTarget.value)}
									aria-invalid={isInvalid}
								/>
								<FieldError errors={field.state.meta.errors} />
							</Field>
						);
					}}
				</form.Field>
				{formError && (
					<Alert variant="destructive">
						<AlertDescription>{formError}</AlertDescription>
					</Alert>
				)}
			</FieldGroup>
		</SheetForm>
	);
}

type EditedFile = { path: string; size: number; text?: string };

const editedFileSchema = z.object({
	path: z.string(),
	size: z.number(),
	text: z.string().optional(),
});

/** Edits the files of version `base`: text files are written here, binary ones can only be dropped. Saving makes a new version. */
function SkillEditor({
	name,
	base,
	onClose,
}: {
	name: string;
	base: number;
	onClose: () => void;
}) {
	const router = useRouter();
	const form = useForm({
		defaultValues: {
			files: [] as EditedFile[],
			newPath: "",
		},
		validators: {
			onSubmit: z.object({
				files: z.array(editedFileSchema),
				newPath: z.string(),
			}),
		},
		onSubmit: async ({ value, formApi }) => {
			try {
				const result = await saved(
					skillsApi()({ name }).versions.post({
						base,
						files: value.files.map(({ path, text }) => ({ path, text })),
					}),
				);
				if (Object.keys(result.errors).length) {
					const mapped = formErrors(result.errors);
					const fileError = mapped.fields.file;
					formApi.setErrorMap({
						onSubmit: fileError
							? {
									...mapped,
									fields: { ...mapped.fields, files: fileError },
								}
							: mapped,
					});
					return;
				}
			} catch (e) {
				formApi.setErrorMap({
					onSubmit: { form: { message: errorText(e) }, fields: {} },
				});
				return;
			}
			onClose();
			await router.invalidate();
		},
	});
	const isSubmitting = useSelector(form.store, (state) => state.isSubmitting);
	const formError = useSelector(form.store, (state) =>
		formErrorMessage(state.errorMap.onSubmit),
	);
	const [loaded, setLoaded] = useState(false);
	const [loadError, setLoadError] = useState("");
	const [open, setOpen] = useState("SKILL.md");
	const [addError, setAddError] = useState("");

	useEffect(() => {
		ok(skillsApi().versions({ id: base }).files.get()).then(
			(files) => {
				form.setFieldValue("files", files);
				setLoaded(true);
			},
			(e) => setLoadError(errorText(e)),
		);
	}, [base, form.setFieldValue]);

	function add() {
		const path = form.getFieldValue("newPath").trim();
		const files = form.getFieldValue("files");
		if (!path || !loaded) return;
		if (files.some((f) => f.path === path)) {
			setAddError(m.skill_file_exists({ path }));
			return;
		}
		form.setFieldValue("files", [...files, { path, size: 0, text: "" }]);
		setOpen(path);
		form.setFieldValue("newPath", "");
		setAddError("");
	}

	if (!loaded)
		return (
			<div className="p-4">
				{loadError ? (
					<Alert variant="destructive">
						<AlertDescription>{loadError}</AlertDescription>
					</Alert>
				) : (
					<Spinner className="text-muted-foreground" />
				)}
			</div>
		);

	return (
		<form.Field name="files">
			{(filesField) => {
				const files = filesField.state.value;
				const file = files.find((f) => f.path === open);
				const filesInvalid =
					filesField.state.meta.isTouched && !filesField.state.meta.isValid;
				return (
					<>
						{/* a container, so the panes sit side by side by the sheet's width, not the screen's */}
						<div className="@container flex min-h-0 flex-1 flex-col gap-3 p-4">
							<div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border @xl:flex-row">
								<div className="flex max-h-48 shrink-0 flex-col border-b @xl:max-h-none @xl:w-60 @xl:border-r @xl:border-b-0">
									<ul
										aria-label={m.edit_skill_files()}
										className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto p-2"
									>
										{files.map((f) => (
											<li key={f.path}>
												<Button
													size="sm"
													variant={f.path === open ? "secondary" : "ghost"}
													aria-current={f.path === open || undefined}
													className="w-full justify-start font-mono font-normal"
													onClick={() => setOpen(f.path)}
												>
													<FileIcon data-icon="inline-start" />
													<span className="truncate">{f.path}</span>
												</Button>
											</li>
										))}
									</ul>
									<form
										className="border-t p-2"
										onSubmit={(e) => {
											e.preventDefault();
											add();
										}}
									>
										<form.Field name="newPath">
											{(field) => {
												const isInvalid = !!addError;
												return (
													<Field data-invalid={isInvalid || undefined}>
														<FieldLabel
															htmlFor="skill-new-file"
															className="sr-only"
														>
															{m.skill_new_file()}
														</FieldLabel>
														<InputGroup>
															<InputGroupInput
																id="skill-new-file"
																className="font-mono text-xs"
																placeholder={m.skill_new_file()}
																value={field.state.value}
																onBlur={field.handleBlur}
																onChange={(e) =>
																	field.handleChange(e.currentTarget.value)
																}
																aria-invalid={isInvalid || undefined}
															/>
															<InputGroupAddon align="inline-end">
																<InputGroupButton
																	type="submit"
																	size="icon-xs"
																	aria-label={m.add_skill_file()}
																>
																	<PlusIcon />
																</InputGroupButton>
															</InputGroupAddon>
														</InputGroup>
														<FieldError>{addError}</FieldError>
													</Field>
												);
											}}
										</form.Field>
									</form>
								</div>
								{file && (
									<div className="flex min-h-64 min-w-0 flex-1 flex-col">
										<div className="flex items-center gap-2 border-b py-1.5 pr-1.5 pl-3">
											<span className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground">
												{file.path}
											</span>
											<Button
												size="icon-sm"
												variant="ghost"
												aria-label={`${m.delete()} ${file.path}`}
												onClick={() =>
													filesField.handleChange(
														files.filter((f) => f.path !== file.path),
													)
												}
											>
												<Trash2Icon />
											</Button>
										</div>
										{file.text === undefined ? (
											<FieldDescription className="p-3">
												{m.skill_binary_file({ size: file.size })}
											</FieldDescription>
										) : (
											<Textarea
												aria-label={file.path}
												// fills the pane: no own border or auto-grow
												className="min-h-0 flex-1 resize-none rounded-none border-0 font-mono text-xs shadow-none field-sizing-fixed focus-visible:ring-0 md:text-xs"
												value={file.text}
												onChange={(e) =>
													filesField.handleChange(
														files.map((f) =>
															f.path === file.path
																? { ...f, text: e.currentTarget.value }
																: f,
														),
													)
												}
											/>
										)}
									</div>
								)}
							</div>
							{filesField.state.meta.errors.length > 0 && (
								<Field data-invalid={filesInvalid || undefined}>
									<FieldError errors={filesField.state.meta.errors} />
								</Field>
							)}
							{formError && (
								<Alert variant="destructive">
									<AlertDescription>{formError}</AlertDescription>
								</Alert>
							)}
						</div>
						<SheetFooter className="flex-row border-t">
							<Button
								type="button"
								disabled={isSubmitting}
								onClick={() => {
									if (!isSubmitting) void form.handleSubmit();
								}}
							>
								{isSubmitting && <Spinner data-icon="inline-start" />}
								{m.skill_save_version()}
							</Button>
							<Button
								type="button"
								variant="ghost"
								disabled={isSubmitting}
								onClick={onClose}
							>
								{m.cancel()}
							</Button>
						</SheetFooter>
					</>
				);
			}}
		</form.Field>
	);
}
