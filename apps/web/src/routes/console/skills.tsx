import type { SaveErrors } from "@orqestra/api";
import { createFileRoute, useRouter } from "@tanstack/react-router";
import { BookOpenIcon, PlusIcon, UploadIcon } from "lucide-react";
import { useRef, useState } from "react";
import {
	ConsolePage,
	DeleteButton,
	FormSheet,
	Item,
	ItemList,
	useSheet,
} from "#/components/ConsolePage";
import { NewSkillForm, SkillEditor } from "#/components/SkillForms";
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
import { useTimeZone } from "#/hooks/use-time-zone";
import { api, ok } from "#/lib/api";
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
				{sheet.item?.kind === "new" && (
					<NewSkillForm
						client={{
							create: (name, description) =>
								saved(skillsApi()({ name }).put({ description })),
							files: (versionId) =>
								ok(skillsApi().versions({ id: versionId }).files.get()),
							edit: (name, base, files) =>
								saved(skillsApi()({ name }).versions.post({ base, files })),
						}}
						onDone={sheet.close}
					/>
				)}
				{sheet.item?.kind === "files" && shown?.currentVersionId != null && (
					<SkillEditor
						client={{
							create: (name, description) =>
								saved(skillsApi()({ name }).put({ description })),
							files: (versionId) =>
								ok(skillsApi().versions({ id: versionId }).files.get()),
							edit: (name, base, files) =>
								saved(skillsApi()({ name }).versions.post({ base, files })),
						}}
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
