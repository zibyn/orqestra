import { useRouter } from "@tanstack/react-router";
import { ExternalLinkIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import { CopyField } from "#/components/CopyField";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "#/components/ui/card";
import {
	Field,
	FieldContent,
	FieldDescription,
	FieldError,
	FieldLabel,
	FieldSeparator,
} from "#/components/ui/field";
import { Switch } from "#/components/ui/switch";
import { api, ok } from "#/lib/api";
import { errorText } from "#/lib/save-errors";
import { m } from "#/paraglide/messages";

/** A text an Integration's source wrote in English: the message under `key` in the locale, else the English. */
export const translated = (key: string, english: string) =>
	(m as unknown as Record<string, (() => string) | undefined>)[key]?.() ??
	english;

/**
 * An Integration's page, top to bottom: the numbered steps the Admin takes in the Integration, each with its page there and what to
 * paste, then `children` (what they enter), then whether it is enabled and how many Users linked an account.
 */
export function IntegrationSetup({
	kind,
	setup,
	enabled,
	accounts,
	children,
}: {
	kind: string;
	setup: { text: string; url?: string; copy?: string[] }[];
	enabled: boolean;
	accounts: number;
	children: ReactNode;
}) {
	const router = useRouter();
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");

	async function enable(on: boolean) {
		setBusy(true);
		try {
			await ok(api().api({ kind }).enabled.put({ enabled: on }));
			setError("");
			await router.invalidate();
		} catch (e) {
			setError(errorText(e));
		} finally {
			setBusy(false);
		}
	}

	return (
		<Card>
			<CardHeader className="sr-only">
				<CardTitle>{m.integration_setup_heading()}</CardTitle>
				<CardDescription>{m.integration_setup_description()}</CardDescription>
			</CardHeader>
			<CardContent className="flex flex-col gap-6">
				<ol className="flex flex-col gap-5">
					{setup.map((step, i) => (
						// biome-ignore lint/suspicious/noArrayIndexKey: the steps are fixed, and their number is what they are
						<li key={i} className="flex gap-3">
							<span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-muted font-medium text-xs">
								{i + 1}
							</span>
							<div className="flex min-w-0 flex-1 flex-col gap-2 pt-0.5">
								<p className="text-sm">
									{translated(`integration_setup_${kind}_${i + 1}`, step.text)}
									{step.url && (
										<>
											{" "}
											<a
												href={step.url}
												target="_blank"
												rel="noreferrer"
												className="inline-flex items-center gap-1 text-link underline-offset-4 hover:underline"
											>
												{m.integration_setup_open()}
												<ExternalLinkIcon className="size-3.5" />
											</a>
										</>
									)}
								</p>
								{step.copy?.map((value, j) => (
									<CopyField
										key={value}
										id={`${kind}-setup-${i + 1}-${j + 1}`}
										value={value}
									/>
								))}
							</div>
						</li>
					))}
				</ol>
				<FieldSeparator />
				{children}
				<FieldSeparator />
				<Field orientation="horizontal">
					<FieldContent>
						<FieldLabel htmlFor={`${kind}-enabled`}>
							{m.integration_enabled()}
						</FieldLabel>
						<FieldDescription>
							{m.integration_linked_users({ count: accounts })} ·{" "}
							{m.integration_enabled_hint()}
						</FieldDescription>
					</FieldContent>
					<Switch
						id={`${kind}-enabled`}
						checked={enabled}
						disabled={busy}
						onCheckedChange={(on) => void enable(on)}
					/>
				</Field>
				<FieldError>{error}</FieldError>
			</CardContent>
		</Card>
	);
}
