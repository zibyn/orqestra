import type { SaveErrors } from "@orqestra/api";
import { useForm, useSelector } from "@tanstack/react-form";
import {
	createFileRoute,
	getRouteApi,
	Link,
	useRouter,
} from "@tanstack/react-router";
import { z } from "zod";
import { Alert, AlertDescription } from "#/components/ui/alert";
import { Button } from "#/components/ui/button";
import { Field, FieldError, FieldLabel } from "#/components/ui/field";
import { Input } from "#/components/ui/input";
import { Spinner } from "#/components/ui/spinner";
import { api, ok } from "#/lib/api";
import { formErrorMessage, formErrors } from "#/lib/form-errors";
import { errorText } from "#/lib/save-errors";
import { m } from "#/paraglide/messages";

export const Route = createFileRoute("/_app/projects")({
	component: ProjectsPage,
});

const app = getRouteApi("/_app");

function ProjectsPage() {
	const { projects } = app.useLoaderData();
	const router = useRouter();
	const form = useForm({
		defaultValues: { name: "" },
		validators: {
			onSubmit: z.object({
				name: z
					.string()
					.refine((value) => value.trim().length > 0, m.save_required()),
			}),
		},
		onSubmit: async ({ value, formApi }) => {
			try {
				await ok(api().api.projects.post({ name: value.name.trim() }));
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
			await router.invalidate();
		},
	});
	const isSubmitting = useSelector(form.store, (state) => state.isSubmitting);
	const formError = useSelector(form.store, (state) =>
		formErrorMessage(state.errorMap.onSubmit),
	);

	return (
		<div className="mx-auto w-full max-w-3xl overflow-y-auto px-4 py-8">
			<h1 className="pb-6 text-2xl font-semibold">{m.projects()}</h1>
			<div className="pb-8">
				<form
					onSubmit={(event) => {
						event.preventDefault();
						if (!isSubmitting) void form.handleSubmit();
					}}
					className="flex items-end gap-3"
				>
					<form.Field name="name">
						{(field) => {
							const isInvalid =
								field.state.meta.isTouched && !field.state.meta.isValid;
							return (
								<Field data-invalid={isInvalid} className="flex-1">
									<FieldLabel htmlFor="project-name">
										{m.project_name()}
									</FieldLabel>
									<Input
										id="project-name"
										name={field.name}
										value={field.state.value}
										placeholder={m.project_name_placeholder()}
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
					<Button type="submit" disabled={isSubmitting}>
						{isSubmitting && <Spinner data-icon="inline-start" />}
						{m.project_create()}
					</Button>
				</form>
				{formError && (
					<Alert variant="destructive" className="mt-3">
						<AlertDescription>{formError}</AlertDescription>
					</Alert>
				)}
			</div>
			{projects.length ? (
				<ul className="flex flex-col divide-y rounded-lg border">
					{projects.map((project) => (
						<li key={project.id}>
							<Link
								to="/projects/$projectId"
								params={{ projectId: project.id }}
								className="flex items-center justify-between px-4 py-3 hover:bg-accent"
							>
								<span className="font-medium">{project.name}</span>
								<span className="text-sm text-muted-foreground">
									{project.role}
								</span>
							</Link>
						</li>
					))}
				</ul>
			) : (
				<p className="text-sm text-muted-foreground">{m.project_empty()}</p>
			)}
		</div>
	);
}
