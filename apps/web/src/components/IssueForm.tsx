import { useForm, useSelector } from "@tanstack/react-form";
import { BotIcon, PlusIcon, UsersIcon, XIcon } from "lucide-react";
import { z } from "zod";
import { MarkdownEditor } from "#/components/MarkdownEditor";
import { Alert, AlertDescription } from "#/components/ui/alert";
import { Avatar, AvatarFallback } from "#/components/ui/avatar";
import { Button } from "#/components/ui/button";
import {
	DropdownMenu,
	DropdownMenuCheckboxItem,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuTrigger,
} from "#/components/ui/dropdown-menu";
import {
	Field,
	FieldError,
	FieldGroup,
	FieldLabel,
	FieldLegend,
	FieldSet,
} from "#/components/ui/field";
import { Input } from "#/components/ui/input";
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/components/ui/select";
import { Separator } from "#/components/ui/separator";
import { Spinner } from "#/components/ui/spinner";
import { api, ok } from "#/lib/api";
import type { FormError } from "#/lib/form-errors";
import { formErrorMessage } from "#/lib/form-errors";
import {
	type IssueStatus,
	issueErrorText,
	issueStatuses,
	memberLabel,
	statusLabels,
	type WorkspaceMember,
} from "#/lib/issues";
import { m } from "#/paraglide/messages";

const memberKey = (member: WorkspaceMember) =>
	`${member.actorKind}:${member.actorId}`;

function memberInitial(member: WorkspaceMember) {
	return memberLabel(member).trim().charAt(0).toUpperCase() || "?";
}

const pillTriggerClass =
	"h-7 gap-1 rounded-full border-input px-2.5 py-0 text-xs shadow-none data-[size=sm]:h-7";
const pillLabelClass = "text-muted-foreground";

/** The form rules: a trimmed title and a fixed Status. */
const issueSchema = z.object({
	title: z
		.string()
		.trim()
		.min(1, m.issue_title_required())
		.max(200, m.issue_error_too_long()),
	body: z.string(),
	status: z.enum(["todo", "doing", "done", "canceled"]),
	participantKeys: z.array(z.string()),
});

/** The compact Create issue composer: borderless title, Markdown description, property pills and footer. */
export function IssueForm({
	workspaceId,
	members,
	currentUserId,
	onCreated,
}: {
	workspaceId: string;
	members: WorkspaceMember[];
	currentUserId: string;
	onCreated: (issueId: string) => void;
}) {
	const form = useForm({
		defaultValues: {
			title: "",
			body: "",
			status: "todo" as IssueStatus,
			participantKeys: [] as string[],
		},
		validators: { onSubmit: issueSchema },
		onSubmit: async ({ value, formApi }) => {
			try {
				const created = await ok(
					api()
						.api.workspaces({ id: workspaceId })
						.issues.post({
							title: value.title.trim(),
							body: value.body || undefined,
							status: value.status,
							participantIds: value.participantKeys.map((key) => {
								const [actorKind, ...id] = key.split(":");
								return {
									actorKind: actorKind as "user" | "agent",
									actorId: id.join(":"),
								};
							}),
						}),
				);
				onCreated(created.issue.id);
			} catch (e) {
				const message = issueErrorText(e);
				const fieldErrors: Record<string, FormError> = {};
				const errors = (
					e as { value?: { errors?: Record<string, unknown> } } | null
				)?.value?.errors;
				for (const key of Object.keys(errors ?? {})) {
					if (key === "title") fieldErrors.title = { message };
					else if (key === "status") fieldErrors.status = { message };
				}
				formApi.setErrorMap({
					onSubmit: { form: { message }, fields: fieldErrors },
				});
			}
		},
		onSubmitInvalid: ({ formApi }) => {
			if (!formApi.state.values.title.trim())
				document.getElementById("new-issue-title")?.focus();
		},
	});
	const isSubmitting = useSelector(form.store, (state) => state.isSubmitting);
	const formError = useSelector(form.store, (state) =>
		formErrorMessage(state.errorMap.onSubmit),
	);
	const others = members.filter(
		(member) =>
			!(member.actorKind === "user" && member.actorId === currentUserId),
	);

	function submitOnModifierEnter(event: React.KeyboardEvent<HTMLFormElement>) {
		if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
			event.preventDefault();
			event.currentTarget.requestSubmit();
		}
	}

	return (
		<form
			onSubmit={(event) => {
				event.preventDefault();
				if (!form.state.isSubmitting) void form.handleSubmit();
			}}
			onKeyDown={submitOnModifierEnter}
			className="flex flex-col"
		>
			<FieldGroup className="gap-3">
				<form.Field name="title">
					{(formField) => {
						const isInvalid =
							formField.state.meta.isTouched && !formField.state.meta.isValid;
						return (
							<Field data-invalid={isInvalid} className="gap-1">
								<FieldLabel htmlFor="new-issue-title" className="sr-only">
									{m.issue_title()}
								</FieldLabel>
								<Input
									id="new-issue-title"
									name={formField.name}
									value={formField.state.value}
									maxLength={200}
									placeholder={m.issue_title()}
									aria-invalid={isInvalid}
									className="h-auto rounded-none border-0 bg-transparent px-0 py-0 text-xl font-semibold tracking-tight shadow-none focus-visible:border-transparent focus-visible:ring-0 aria-invalid:border-transparent aria-invalid:ring-0 md:text-xl"
									onBlur={formField.handleBlur}
									onChange={(event) =>
										formField.handleChange(event.currentTarget.value)
									}
								/>
								<FieldError errors={formField.state.meta.errors} />
							</Field>
						);
					}}
				</form.Field>

				<form.Field name="body">
					{(formField) => (
						<Field className="gap-1">
							<FieldLabel htmlFor="new-issue-body" className="sr-only">
								{m.issue_body()}
							</FieldLabel>
							<MarkdownEditor
								id="new-issue-body"
								value={formField.state.value}
								placeholder={m.issue_body_placeholder()}
								ariaLabel={m.issue_body()}
								rows={4}
								onChange={(value) => formField.handleChange(value)}
							/>
						</Field>
					)}
				</form.Field>

				<FieldSet className="m-0 flex flex-row flex-wrap items-center gap-1.5 border-0 p-0">
					<FieldLegend variant="label" className="sr-only">
						{m.issue_properties()}
					</FieldLegend>
					<form.Field name="status">
						{(formField) => {
							const isInvalid =
								formField.state.meta.isTouched && !formField.state.meta.isValid;
							return (
								<Select
									items={issueStatuses.map((status) => ({
										value: status,
										label: statusLabels[status](),
									}))}
									value={formField.state.value}
									onValueChange={(value) => {
										if (value) formField.handleChange(value as IssueStatus);
									}}
								>
									<SelectTrigger
										aria-label={m.issue_status()}
										aria-invalid={isInvalid}
										size="sm"
										className={pillTriggerClass}
									>
										<span className={pillLabelClass}>{m.issue_status()}</span>
										<SelectValue />
									</SelectTrigger>
									<SelectContent>
										<SelectGroup>
											{issueStatuses.map((status) => (
												<SelectItem key={status} value={status}>
													{statusLabels[status]()}
												</SelectItem>
											))}
										</SelectGroup>
									</SelectContent>
								</Select>
							);
						}}
					</form.Field>

					<form.Field name="participantKeys">
						{(formField) => {
							const participantKeys = formField.state.value;
							return (
								<>
									{participantKeys.map((key) => {
										const member = others.find(
											(item) => memberKey(item) === key,
										);
										if (!member) return null;
										const name = memberLabel(member);
										return (
											<span
												key={key}
												className="inline-flex h-7 items-center gap-1 rounded-full border border-border bg-background pl-1 pr-1.5 text-xs"
											>
												<Avatar className="size-5">
													<AvatarFallback className="text-[10px]">
														{member.actorKind === "agent" ? (
															<BotIcon className="size-3" />
														) : (
															memberInitial(member)
														)}
													</AvatarFallback>
												</Avatar>
												<span className="max-w-32 truncate">{name}</span>
												<Button
													type="button"
													variant="ghost"
													size="icon-xs"
													className="rounded-full text-muted-foreground hover:text-foreground"
													aria-label={m.issue_participants_remove({ name })}
													onClick={() =>
														formField.handleChange(
															participantKeys.filter((item) => item !== key),
														)
													}
												>
													<XIcon />
												</Button>
											</span>
										);
									})}

									<DropdownMenu>
										<DropdownMenuTrigger
											render={
												<Button
													type="button"
													variant="outline"
													size="sm"
													aria-label={m.issue_participants()}
													className="h-7 gap-1 rounded-full px-2.5 text-xs font-normal shadow-xs"
												/>
											}
										>
											<UsersIcon data-icon="inline-start" />
											<span className={pillLabelClass}>
												{m.issue_participants()}
											</span>
											{participantKeys.length > 0 && (
												<span className="tabular-nums">
													{participantKeys.length}
												</span>
											)}
										</DropdownMenuTrigger>
										<DropdownMenuContent align="start" className="min-w-56">
											<DropdownMenuGroup>
												<DropdownMenuLabel>
													{m.issue_participants()}
												</DropdownMenuLabel>
												{others.length === 0 ? (
													<DropdownMenuItem disabled>
														{m.issue_participants_none()}
													</DropdownMenuItem>
												) : (
													others.map((member) => {
														const key = memberKey(member);
														return (
															<DropdownMenuCheckboxItem
																key={key}
																checked={participantKeys.includes(key)}
																closeOnClick={false}
																onCheckedChange={(checked) =>
																	formField.handleChange(
																		checked === true
																			? [...participantKeys, key]
																			: participantKeys.filter(
																					(item) => item !== key,
																				),
																	)
																}
															>
																{member.actorKind === "agent" && <BotIcon />}
																{memberLabel(member)}
															</DropdownMenuCheckboxItem>
														);
													})
												)}
											</DropdownMenuGroup>
										</DropdownMenuContent>
									</DropdownMenu>
								</>
							);
						}}
					</form.Field>
				</FieldSet>

				<Separator />
				<div className="flex flex-wrap items-center gap-3">
					{formError && (
						<Alert variant="destructive" className="mr-auto w-auto px-3 py-2">
							<AlertDescription>{formError}</AlertDescription>
						</Alert>
					)}
					<span className="ml-auto text-xs text-muted-foreground">
						{m.issue_create_hint()}
					</span>
					<Button type="submit" size="sm" disabled={isSubmitting}>
						{isSubmitting ? (
							<Spinner data-icon="inline-start" />
						) : (
							<PlusIcon data-icon="inline-start" />
						)}
						{m.issue_create()}
					</Button>
				</div>
			</FieldGroup>
		</form>
	);
}
