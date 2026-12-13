import {
	createFileRoute,
	getRouteApi,
	Link,
	useRouter,
} from "@tanstack/react-router";
import { useState } from "react";
import { Button } from "#/components/ui/button";
import { Field, FieldLabel } from "#/components/ui/field";
import { Input } from "#/components/ui/input";
import { api, ok } from "#/lib/api";
import { m } from "#/paraglide/messages";

export const Route = createFileRoute("/_app/projects")({
	component: ProjectsPage,
});

const app = getRouteApi("/_app");

function ProjectsPage() {
	const { projects } = app.useLoaderData();
	const router = useRouter();
	const [name, setName] = useState("");
	const [busy, setBusy] = useState(false);

	async function create(event: React.FormEvent) {
		event.preventDefault();
		const trimmed = name.trim();
		if (!trimmed || busy) return;
		setBusy(true);
		try {
			await ok(api().api.projects.post({ name: trimmed }));
			setName("");
			await router.invalidate();
		} finally {
			setBusy(false);
		}
	}

	return (
		<div className="mx-auto w-full max-w-3xl overflow-y-auto px-4 py-8">
			<h1 className="pb-6 text-2xl font-semibold">{m.projects()}</h1>
			<form onSubmit={create} className="flex items-end gap-3 pb-8">
				<Field className="flex-1">
					<FieldLabel htmlFor="project-name">{m.project_name()}</FieldLabel>
					<Input
						id="project-name"
						value={name}
						placeholder={m.project_name_placeholder()}
						onChange={(e) => setName(e.currentTarget.value)}
					/>
				</Field>
				<Button type="submit" disabled={busy || !name.trim()}>
					{m.project_create()}
				</Button>
			</form>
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
