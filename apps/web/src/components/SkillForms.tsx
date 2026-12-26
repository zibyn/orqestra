import type { SaveErrors } from "@orqestra/api";
import { useForm, useSelector } from "@tanstack/react-form";
import { useRouter } from "@tanstack/react-router";
import { FileIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import { SheetForm } from "#/components/ConsolePage";
import { Alert, AlertDescription } from "#/components/ui/alert";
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
import { Textarea } from "#/components/ui/textarea";
import { formErrorMessage, formErrors } from "#/lib/form-errors";
import { errorText } from "#/lib/save-errors";
import { m } from "#/paraglide/messages";

/** The Skill operations the shared forms call, already shaped as the api's save results. */
export type SkillFormClient = {
	create(name: string, description: string): Promise<{ errors: SaveErrors }>;
	files(
		versionId: number,
	): Promise<{ path: string; size: number; text?: string }[]>;
	edit(
		name: string,
		base: number,
		files: { path: string; text?: string }[],
	): Promise<{ errors: SaveErrors }>;
};

/** Creates a Skill whose SKILL.md holds only the name and description. */
export function NewSkillForm({
	client,
	onDone,
}: {
	client: SkillFormClient;
	onDone: () => void;
}) {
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
				const result = await client.create(value.name, value.description);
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
export function SkillEditor({
	client,
	name,
	base,
	onClose,
}: {
	client: SkillFormClient;
	name: string;
	base: number;
	onClose: () => void;
}) {
	const router = useRouter();
	const clientRef = useRef(client);
	clientRef.current = client;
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
				const result = await client.edit(
					name,
					base,
					value.files.map(({ path, text }) => ({ path, text })),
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
		clientRef.current.files(base).then(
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
