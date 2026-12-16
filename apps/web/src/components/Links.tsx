import { useForm, useSelector } from "@tanstack/react-form";
import { useRouter } from "@tanstack/react-router";
import { ArrowRightIcon, Link2Icon, PlusIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { z } from "zod";
import { Alert, AlertDescription } from "#/components/ui/alert";
import { Button } from "#/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader } from "#/components/ui/empty";
import { Field, FieldError } from "#/components/ui/field";
import {
	InputGroup,
	InputGroupAddon,
	InputGroupButton,
	InputGroupInput,
} from "#/components/ui/input-group";
import { Separator } from "#/components/ui/separator";
import { Spinner } from "#/components/ui/spinner";
import { api, ok } from "#/lib/api";
import { formErrorMessage } from "#/lib/form-errors";
import { type IssueLink, issueErrorText } from "#/lib/issues";
import { linkLabel, normalizeLinkUrl } from "#/lib/links";
import { m } from "#/paraglide/messages";

function linkSchema() {
	return z.object({
		url: z
			.string()
			.refine(
				(raw) => raw.trim().length === 0 || normalizeLinkUrl(raw) !== null,
				m.issue_error_invalid_link(),
			),
	});
}

/** An Issue's Links: a quiet list of URLs, added from one paste field and removed in place. */
export function Links({
	workspaceId,
	issueId,
	links,
	canWrite,
}: {
	workspaceId: string;
	issueId: string;
	links: IssueLink[];
	canWrite: boolean;
}) {
	const router = useRouter();
	const [adding, setAdding] = useState(false);
	const [removing, setRemoving] = useState(false);
	const form = useForm({
		defaultValues: { url: "" },
		validators: { onSubmit: linkSchema() },
		onSubmit: async ({ value, formApi }) => {
			if (!value.url.trim()) return;
			const normalized = normalizeLinkUrl(value.url);
			if (!normalized) return;
			try {
				await ok(
					api()
						.api.workspaces({ id: workspaceId })
						.issues({ issueId })
						.links.post({ url: normalized }),
				);
			} catch (e) {
				formApi.setErrorMap({
					onSubmit: { form: { message: issueErrorText(e) }, fields: {} },
				});
				return;
			}
			formApi.reset();
			setAdding(false);
			await router.invalidate();
		},
	});
	const isSubmitting = useSelector(form.store, (state) => state.isSubmitting);
	const formError = useSelector(form.store, (state) =>
		formErrorMessage(state.errorMap.onSubmit),
	);
	const busy = isSubmitting || removing;

	function close() {
		setAdding(false);
		form.reset();
	}

	async function remove(linkId: string) {
		setRemoving(true);
		form.setErrorMap({ onSubmit: { fields: {} } });
		try {
			await ok(
				api().api.workspaces({ id: workspaceId }).links({ linkId }).delete(),
			);
			await router.invalidate();
		} catch (e) {
			form.setErrorMap({
				onSubmit: { form: { message: issueErrorText(e) }, fields: {} },
			});
		} finally {
			setRemoving(false);
		}
	}

	return (
		<>
			<Separator />
			<section
				aria-labelledby="issue-links-heading"
				className="flex flex-col gap-2"
			>
				<div className="flex items-center justify-between gap-2">
					<h3 id="issue-links-heading" className="text-sm font-medium">
						{m.link()}
					</h3>
					{canWrite && (
						<Button
							type="button"
							variant={adding ? "secondary" : "ghost"}
							size="sm"
							className="h-7 px-2"
							aria-expanded={adding}
							disabled={busy}
							onClick={() => (adding ? close() : setAdding(true))}
						>
							<PlusIcon data-icon="inline-start" />
							{m.link_new()}
						</Button>
					)}
				</div>
				{formError && (
					<Alert variant="destructive">
						<AlertDescription>{formError}</AlertDescription>
					</Alert>
				)}
				{adding && canWrite && (
					<form
						onSubmit={(event) => {
							event.preventDefault();
							if (!busy) void form.handleSubmit();
						}}
						onKeyDown={(event) => {
							if (event.key === "Escape") {
								event.preventDefault();
								event.stopPropagation();
								close();
							}
						}}
					>
						<form.Field name="url">
							{(field) => {
								const isInvalid =
									field.state.meta.isTouched && !field.state.meta.isValid;
								return (
									<Field data-invalid={isInvalid}>
										<InputGroup className="h-8">
											<InputGroupAddon>
												<Link2Icon />
											</InputGroupAddon>
											<InputGroupInput
												autoFocus
												type="text"
												inputMode="url"
												name={field.name}
												aria-label={m.link_url()}
												aria-invalid={isInvalid}
												placeholder={m.link_placeholder()}
												value={field.state.value}
												disabled={busy}
												onBlur={field.handleBlur}
												onChange={(event) =>
													field.handleChange(event.currentTarget.value)
												}
											/>
											<InputGroupAddon align="inline-end">
												<InputGroupButton
													type="submit"
													size="icon-xs"
													disabled={busy || !field.state.value.trim()}
													aria-label={m.link_submit()}
												>
													{busy ? <Spinner /> : <ArrowRightIcon />}
												</InputGroupButton>
											</InputGroupAddon>
										</InputGroup>
										<FieldError errors={field.state.meta.errors} />
									</Field>
								);
							}}
						</form.Field>
					</form>
				)}
				{links.length === 0 ? (
					!adding && (
						<Empty className="p-4">
							<EmptyHeader>
								<EmptyDescription>{m.link_none()}</EmptyDescription>
							</EmptyHeader>
						</Empty>
					)
				) : (
					<ul className="flex flex-col gap-0.5">
						{links.map((link) => {
							const label = linkLabel(link);
							return (
								<li
									key={link.id}
									className="flex min-w-0 items-center gap-1.5 text-sm"
								>
									<Link2Icon className="size-3.5 shrink-0 text-muted-foreground" />
									<a
										href={link.url}
										target="_blank"
										rel="noreferrer"
										title={link.url}
										className="min-w-0 flex-1 truncate hover:underline"
									>
										{label}
									</a>
									{canWrite && (
										<Button
											type="button"
											variant="ghost"
											size="icon"
											className="size-6 shrink-0"
											disabled={busy}
											aria-label={m.link_remove({ title: label })}
											onClick={() => void remove(link.id)}
										>
											<XIcon />
										</Button>
									)}
								</li>
							);
						})}
					</ul>
				)}
			</section>
		</>
	);
}
