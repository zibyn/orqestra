import { useRouter } from "@tanstack/react-router";
import { ArrowRightIcon, Link2Icon, PlusIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { Alert, AlertDescription } from "#/components/ui/alert";
import { Button } from "#/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader } from "#/components/ui/empty";
import {
	InputGroup,
	InputGroupAddon,
	InputGroupButton,
	InputGroupInput,
} from "#/components/ui/input-group";
import { Separator } from "#/components/ui/separator";
import { Spinner } from "#/components/ui/spinner";
import { api, ok } from "#/lib/api";
import { type IssueLink, issueErrorText } from "#/lib/issues";
import { linkLabel, normalizeLinkUrl } from "#/lib/links";
import { m } from "#/paraglide/messages";

/** An Issue's Links: a quiet list of URLs, added from one paste field and removed in place. */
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
	const [adding, setAdding] = useState(false);
	const [url, setUrl] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");

	function close() {
		setAdding(false);
		setUrl("");
		setError("");
	}

	async function add(event: React.FormEvent) {
		event.preventDefault();
		if (busy || !url.trim()) return;
		const normalized = normalizeLinkUrl(url);
		if (!normalized) {
			setError(m.issue_error_invalid_link());
			return;
		}
		setBusy(true);
		setError("");
		try {
			await ok(
				api()
					.api.projects({ id: projectId })
					.issues({ issueId })
					.links.post({ url: normalized }),
			);
			close();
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
				{error && (
					<Alert variant="destructive">
						<AlertDescription>{error}</AlertDescription>
					</Alert>
				)}
				{adding && canWrite && (
					<form
						onSubmit={add}
						onKeyDown={(event) => {
							if (event.key === "Escape") {
								event.preventDefault();
								event.stopPropagation();
								close();
							}
						}}
					>
						<InputGroup className="h-8">
							<InputGroupAddon>
								<Link2Icon />
							</InputGroupAddon>
							<InputGroupInput
								autoFocus
								type="text"
								inputMode="url"
								aria-label={m.link_url()}
								placeholder={m.link_placeholder()}
								value={url}
								disabled={busy}
								onChange={(event) => setUrl(event.currentTarget.value)}
							/>
							<InputGroupAddon align="inline-end">
								<InputGroupButton
									type="submit"
									size="icon-xs"
									disabled={busy || !url.trim()}
									aria-label={m.link_submit()}
								>
									{busy ? <Spinner /> : <ArrowRightIcon />}
								</InputGroupButton>
							</InputGroupAddon>
						</InputGroup>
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
