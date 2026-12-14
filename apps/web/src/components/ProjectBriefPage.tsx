import { useRouter } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { MarkdownEditor } from "#/components/MarkdownEditor";
import { Button } from "#/components/ui/button";
import { api } from "#/lib/api";
import { m } from "#/paraglide/messages";

/**
 * The shared Project Brief as a document page: Write/Preview Markdown with autosave, or rendered
 * read-only Markdown for Viewers and archived Projects. Last writer wins.
 */
export function ProjectBriefPage({
	projectId,
	brief,
	canWrite,
}: {
	projectId: string;
	brief: string;
	canWrite: boolean;
}) {
	const router = useRouter();
	const [value, setValue] = useState(brief);
	const [status, setStatus] = useState<"saving" | "saved" | "failed">();
	const valueRef = useRef(brief);
	const savedRef = useRef(brief);
	const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const savingRef = useRef(false);

	function clearTimer() {
		if (timerRef.current) {
			clearTimeout(timerRef.current);
			timerRef.current = null;
		}
	}

	function scheduleSave() {
		clearTimer();
		timerRef.current = setTimeout(() => {
			timerRef.current = null;
			void save();
		}, 800);
	}

	// adopt a reloaded/invalidated Brief while there is no unsaved draft
	useEffect(() => {
		if (valueRef.current !== savedRef.current) return;
		valueRef.current = brief;
		savedRef.current = brief;
		setValue(brief);
	}, [brief]);

	useEffect(
		() => () => {
			if (timerRef.current) clearTimeout(timerRef.current);
		},
		[],
	);

	async function save() {
		if (!canWrite || savingRef.current) return;
		const target = valueRef.current;
		if (target === savedRef.current) return;
		clearTimer();
		savingRef.current = true;
		setStatus("saving");
		let saved = false;
		try {
			const { error } = await api()
				.api.projects({ id: projectId })
				.patch({ brief: target });
			if (error) {
				setStatus("failed");
			} else {
				savedRef.current = target;
				saved = true;
				setStatus(valueRef.current === target ? "saved" : undefined);
				await router.invalidate();
			}
		} catch {
			setStatus("failed");
		} finally {
			savingRef.current = false;
			if (saved && valueRef.current !== savedRef.current) scheduleSave();
		}
	}

	function change(next: string) {
		valueRef.current = next;
		setValue(next);
		setStatus((current) => (current === "saving" ? current : undefined));
		scheduleSave();
	}

	function blur() {
		clearTimer();
		void save();
	}

	function retry() {
		clearTimer();
		void save();
	}

	return (
		<div className="mx-auto flex w-full max-w-3xl flex-col gap-5">
			<header className="flex flex-col gap-1">
				<h2 className="text-2xl font-semibold tracking-tight">
					{m.project_brief()}
				</h2>
				<p className="text-sm text-muted-foreground">
					{m.project_brief_hint()}
				</p>
			</header>
			{canWrite ? (
				<MarkdownEditor
					id="project-brief"
					ariaLabel={m.project_brief()}
					value={value}
					onChange={(next) => change(next)}
					onBlur={blur}
					rows={14}
					minHeight="22rem"
					placeholder={m.project_brief_placeholder()}
					footer={
						<div
							role="status"
							aria-live="polite"
							className="flex min-h-7 flex-wrap items-center gap-2 text-sm"
						>
							{status === "saving" && (
								<span className="text-muted-foreground">
									{m.settings_saving()}
								</span>
							)}
							{status === "saved" && (
								<span className="text-muted-foreground">
									{m.project_brief_saved()}
								</span>
							)}
							{status === "failed" && (
								<>
									<span className="text-destructive">
										{m.project_brief_failed()}
									</span>
									<Button
										type="button"
										variant="outline"
										size="sm"
										onClick={retry}
									>
										{m.settings_retry()}
									</Button>
								</>
							)}
						</div>
					}
				/>
			) : brief.trim() ? (
				<div className="rounded-lg border px-4 py-3">
					<MarkdownEditor
						value={brief}
						onChange={() => {}}
						ariaLabel={m.project_brief()}
						readOnly
					/>
				</div>
			) : (
				<p className="text-sm text-muted-foreground">
					{m.project_brief_empty()}
				</p>
			)}
		</div>
	);
}
