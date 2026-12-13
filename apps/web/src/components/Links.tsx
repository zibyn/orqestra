import { useRouter } from "@tanstack/react-router";
import { ExternalLinkIcon, PlusIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { Badge } from "#/components/ui/badge";
import { Button } from "#/components/ui/button";
import { Field, FieldLabel } from "#/components/ui/field";
import { Input } from "#/components/ui/input";
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/components/ui/select";
import { api, ok } from "#/lib/api";
import {
	type IssueLink,
	issueErrorText,
	type LinkKind,
	linkKindLabels,
} from "#/lib/issues";
import { m } from "#/paraglide/messages";

/** An Issue's Links: list, add a URL, pull request or document, and remove. */
export function Links({
	projectId,
	issueId,
	links,
	canWrite,
}: {
	projectId: string;
	issueId: string;
	links: IssueLink[];
	canWrite: boolean;
}) {
	const router = useRouter();
	const [kind, setKind] = useState<LinkKind>("url");
	const [url, setUrl] = useState("");
	const [title, setTitle] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");

	async function add(event: React.FormEvent) {
		event.preventDefault();
		if (!url.trim() || busy) return;
		setBusy(true);
		setError("");
		try {
			await ok(
				api()
					.api.projects({ id: projectId })
					.issues({ issueId })
					.links.post({
						kind,
						url: url.trim(),
						title: title.trim() || undefined,
					}),
			);
			setUrl("");
			setTitle("");
			await router.invalidate();
		} catch (e) {
			setError(issueErrorText(e));
		} finally {
			setBusy(false);
		}
	}

	async function remove(linkId: string) {
		setBusy(true);
		setError("");
		try {
			await ok(
				api().api.projects({ id: projectId }).links({ linkId }).delete(),
			);
			await router.invalidate();
		} catch (e) {
			setError(issueErrorText(e));
		} finally {
			setBusy(false);
		}
	}

	return (
		<section className="flex flex-col gap-3">
			<h2 className="text-sm font-medium text-muted-foreground">{m.link()}</h2>
			{links.length === 0 && (
				<p className="text-sm text-muted-foreground">{m.link_none()}</p>
			)}
			<ul className="flex flex-col gap-2">
				{links.map((link) => (
					<li key={link.id} className="flex items-center gap-2 text-sm">
						<Badge variant="outline">{linkKindLabels[link.kind]()}</Badge>
						<a
							href={link.url}
							target="_blank"
							rel="noreferrer"
							className="flex min-w-0 items-center gap-1 text-primary hover:underline"
						>
							<span className="truncate">{link.title || link.url}</span>
							<ExternalLinkIcon className="size-3.5 shrink-0" />
						</a>
						{canWrite && (
							<Button
								type="button"
								variant="ghost"
								size="sm"
								className="ml-auto"
								disabled={busy}
								aria-label={m.link_remove()}
								onClick={() => void remove(link.id)}
							>
								<XIcon />
							</Button>
						)}
					</li>
				))}
			</ul>
			{canWrite && (
				<form onSubmit={add} className="flex flex-wrap items-end gap-2">
					<Field className="min-w-36">
						<FieldLabel>{m.link_kind()}</FieldLabel>
						<Select
							items={(Object.keys(linkKindLabels) as LinkKind[]).map(
								(value) => ({ value, label: linkKindLabels[value]() }),
							)}
							value={kind}
							onValueChange={(value) => value && setKind(value as LinkKind)}
						>
							<SelectTrigger aria-label={m.link_kind()}>
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								<SelectGroup>
									{(Object.keys(linkKindLabels) as LinkKind[]).map((value) => (
										<SelectItem key={value} value={value}>
											{linkKindLabels[value]()}
										</SelectItem>
									))}
								</SelectGroup>
							</SelectContent>
						</Select>
					</Field>
					<Field className="min-w-52 flex-1">
						<FieldLabel htmlFor="link-url">{m.link_url()}</FieldLabel>
						<Input
							id="link-url"
							type="url"
							value={url}
							placeholder="https://"
							onChange={(event) => setUrl(event.currentTarget.value)}
						/>
					</Field>
					<Field className="min-w-44 flex-1">
						<FieldLabel htmlFor="link-title">{m.link_title()}</FieldLabel>
						<Input
							id="link-title"
							value={title}
							onChange={(event) => setTitle(event.currentTarget.value)}
						/>
					</Field>
					<Button
						type="submit"
						variant="outline"
						disabled={busy || !url.trim()}
					>
						<PlusIcon data-icon="inline-start" />
						{m.link_new()}
					</Button>
				</form>
			)}
			{error && <p className="text-sm text-destructive">{error}</p>}
		</section>
	);
}
