import type { SaveErrors } from "@orqestra/api";
import { useRouter } from "@tanstack/react-router";
import {
	CheckCircle2Icon,
	CircleDashedIcon,
	TriangleAlertIcon,
} from "lucide-react";
import { useState } from "react";
import { SheetForm } from "#/components/ConsolePage";
import { Alert, AlertDescription } from "#/components/ui/alert";
import { Badge } from "#/components/ui/badge";
import { Button } from "#/components/ui/button";
import {
	Field,
	FieldDescription,
	FieldGroup,
	FieldLabel,
} from "#/components/ui/field";
import { Input } from "#/components/ui/input";
import { Spinner } from "#/components/ui/spinner";
import { errorText, firstError } from "#/lib/save-errors";
import { m } from "#/paraglide/messages";

export type PersonalMcpStatus =
	| "connected"
	| "needs_key"
	| "oauth_required"
	| "auth_failed"
	| "offline"
	| "unchecked";

export type PersonalMcpTool = {
	name: string;
	title?: string;
	description?: string;
};

export type PersonalMcpConnectionStatus =
	| "connected"
	| "needs_reconnect"
	| "none";

export type PersonalMcpServer = {
	id: string;
	name: string;
	url: string;
	enabled: boolean;
	auth: "shared" | "oauth";
	hasKey: boolean;
	status: PersonalMcpStatus;
	tools: PersonalMcpTool[];
	detail?: string;
	checkedAt: string | null;
	connection: {
		status: PersonalMcpConnectionStatus;
		connectedAt: string | null;
	};
};

export type McpCheckResult = {
	status: PersonalMcpStatus;
	tools: PersonalMcpTool[];
	detail?: string;
	checkedAt: string;
};

/** The personal MCP operations the shared form calls, already shaped as the api's save results. */
export type McpFormClient = {
	check(body: {
		url: string;
		key?: string;
	}): Promise<McpCheckResult | { errors: SaveErrors }>;
	create(body: {
		name?: string;
		url: string;
		key?: string;
	}): Promise<{ errors: SaveErrors; server?: PersonalMcpServer }>;
	update(
		id: string,
		body: { name?: string; url?: string; key?: string },
	): Promise<{ errors: SaveErrors; server?: PersonalMcpServer }>;
};

export function mcpStatusLabel(status: PersonalMcpStatus): string {
	switch (status) {
		case "connected":
			return m.connections_mcp_status_connected();
		case "needs_key":
			return m.connections_mcp_status_needs_key();
		case "oauth_required":
			return m.connections_mcp_status_oauth_required();
		case "auth_failed":
			return m.connections_mcp_status_auth_failed();
		case "offline":
			return m.connections_mcp_status_offline();
		default:
			return m.connections_mcp_status_unchecked();
	}
}

/** A personal MCP Server's state badge, including connected with zero operations. */
export function PersonalMcpStatusBadge({
	status,
	tools,
}: {
	status: PersonalMcpStatus;
	tools: number;
}) {
	if (status === "connected")
		return (
			<Badge variant="outline">
				<CheckCircle2Icon />
				{tools === 0
					? m.connections_mcp_status_zero()
					: m.connections_mcp_status_connected()}
			</Badge>
		);
	if (status === "auth_failed" || status === "offline")
		return (
			<Badge variant="destructive">
				<TriangleAlertIcon />
				{mcpStatusLabel(status)}
			</Badge>
		);
	if (status === "needs_key" || status === "oauth_required")
		return (
			<Badge variant="secondary">
				<TriangleAlertIcon />
				{mcpStatusLabel(status)}
			</Badge>
		);
	return (
		<Badge variant="secondary">
			<CircleDashedIcon />
			{mcpStatusLabel(status)}
		</Badge>
	);
}

/** The User's own account connection to a personal OAuth MCP Server, separate from its operations. */
export function PersonalMcpConnectionBadge({
	status,
}: {
	status: PersonalMcpConnectionStatus;
}) {
	if (status === "connected")
		return (
			<Badge variant="outline">
				<CheckCircle2Icon />
				{m.connections_mcp_account_connected()}
			</Badge>
		);
	if (status === "needs_reconnect")
		return (
			<Badge variant="destructive">
				<TriangleAlertIcon />
				{m.connections_mcp_account_needs_reconnect()}
			</Badge>
		);
	return (
		<Badge variant="secondary">
			<CircleDashedIcon />
			{m.connections_mcp_account_none()}
		</Badge>
	);
}

/** The discovered operations of a personal MCP Server. */
export function PersonalMcpTools({ tools }: { tools: PersonalMcpTool[] }) {
	if (!tools.length) return null;
	return (
		<ul className="flex flex-col gap-1 text-muted-foreground text-xs">
			{tools.map((tool) => (
				<li key={tool.name} className="flex flex-wrap gap-x-2">
					<span className="font-mono text-foreground">{tool.name}</span>
					{tool.description && <span>{tool.description}</span>}
				</li>
			))}
		</ul>
	);
}

/**
 * Adds or edits a personal MCP Server: checks the address first, asks for the personal key only when the server
 * needs one, and shows what the server actually offers. A key only goes in and is never shown again.
 */
export function McpServerForm({
	client,
	existing,
	onDone,
}: {
	client: McpFormClient;
	existing?: PersonalMcpServer;
	onDone: () => void;
}) {
	const router = useRouter();
	const [name, setName] = useState(existing?.name ?? "");
	const [url, setUrl] = useState(existing?.url ?? "");
	const [key, setKey] = useState("");
	const [detected, setDetected] = useState<McpCheckResult | undefined>(
		existing
			? {
					status: existing.status,
					tools: existing.tools,
					detail: existing.detail,
					checkedAt: existing.checkedAt ?? "",
				}
			: undefined,
	);
	const [busy, setBusy] = useState<"check" | "save" | undefined>();
	const [error, setError] = useState("");

	const showKey =
		!!existing ||
		detected?.status === "needs_key" ||
		detected?.status === "auth_failed";
	const needsKeyInput =
		!existing &&
		(detected?.status === "needs_key" || detected?.status === "auth_failed") &&
		!key.trim();
	const canSave = !!existing || (!!detected && !needsKeyInput);

	async function check() {
		const trimmed = url.trim();
		if (!trimmed) {
			setError(m.save_required());
			return;
		}
		setBusy("check");
		try {
			const result = await client.check({
				url: trimmed,
				...(key.trim() ? { key: key.trim() } : {}),
			});
			if ("errors" in result) {
				setError(firstError(result) ?? m.request_failed());
				return;
			}
			setError("");
			setDetected(result);
		} catch (e) {
			setError(errorText(e));
		} finally {
			setBusy(undefined);
		}
	}

	async function save() {
		if (!existing && !detected) {
			setError(m.connections_mcp_detect_first());
			return;
		}
		if (needsKeyInput) {
			setError(m.secret_required());
			return;
		}
		const trimmedUrl = url.trim();
		if (!trimmedUrl) {
			setError(m.save_required());
			return;
		}
		setBusy("save");
		try {
			const body = {
				...(name.trim() ? { name: name.trim() } : {}),
				url: trimmedUrl,
				...(key.trim() ? { key: key.trim() } : {}),
			};
			const result = existing
				? await client.update(existing.id, body)
				: await client.create(body);
			if (Object.keys(result.errors).length) {
				setError(firstError(result) ?? m.request_failed());
				return;
			}
			setError("");
			onDone();
			await router.invalidate();
		} catch (e) {
			setError(errorText(e));
		} finally {
			setBusy(undefined);
		}
	}

	return (
		<SheetForm
			onSubmit={() => {
				if (!busy) void save();
			}}
			busy={busy === "save"}
			disabled={!canSave || !!busy}
			submitLabel={existing ? m.save() : m.connections_mcp_save()}
			extra={
				<Button
					type="button"
					variant="outline"
					disabled={!!busy}
					onClick={() => void check()}
				>
					{busy === "check" && <Spinner data-icon="inline-start" />}
					{m.connections_mcp_detect()}
				</Button>
			}
		>
			<FieldGroup className="gap-5">
				<Field>
					<FieldLabel htmlFor="personal-mcp-name">
						{m.connections_mcp_name()}
					</FieldLabel>
					<Input
						id="personal-mcp-name"
						value={name}
						placeholder={m.connections_mcp_name_placeholder()}
						onChange={(e) => setName(e.currentTarget.value)}
						autoComplete="off"
					/>
					<FieldDescription>{m.connections_mcp_name_hint()}</FieldDescription>
				</Field>
				<Field>
					<FieldLabel htmlFor="personal-mcp-url">
						{m.connections_mcp_url()}
					</FieldLabel>
					<Input
						id="personal-mcp-url"
						className="font-mono"
						value={url}
						placeholder="https://mcp.example.com/mcp"
						onChange={(e) => {
							setUrl(e.currentTarget.value);
							if (!existing) setDetected(undefined);
						}}
						autoComplete="off"
					/>
					<FieldDescription>{m.connections_mcp_url_hint()}</FieldDescription>
				</Field>
				{showKey && (
					<Field>
						<FieldLabel htmlFor="personal-mcp-key">
							{m.connections_mcp_key()}
						</FieldLabel>
						<Input
							id="personal-mcp-key"
							type="password"
							autoComplete="new-password"
							value={key}
							placeholder={
								existing?.hasKey
									? m.connections_mcp_key_keep()
									: m.connections_mcp_key_placeholder()
							}
							onChange={(e) => setKey(e.currentTarget.value)}
						/>
						<FieldDescription>{m.connections_mcp_key_hint()}</FieldDescription>
					</Field>
				)}
				{!existing && !detected && (
					<p className="text-muted-foreground text-sm">
						{m.connections_mcp_detect_first()}
					</p>
				)}
				{detected && (
					<div className="flex flex-col gap-2 rounded-lg border p-3">
						<div className="flex flex-wrap items-center gap-2">
							<PersonalMcpStatusBadge
								status={detected.status}
								tools={detected.tools.length}
							/>
							{detected.checkedAt && (
								<span className="text-muted-foreground text-xs">
									{m.connections_mcp_checked({
										date: new Date(detected.checkedAt).toLocaleString(),
									})}
								</span>
							)}
						</div>
						{detected.detail && (
							<p className="text-muted-foreground text-xs">{detected.detail}</p>
						)}
						{detected.tools.length > 0 && (
							<PersonalMcpTools tools={detected.tools} />
						)}
						{detected.status === "connected" && detected.tools.length === 0 && (
							<p className="text-muted-foreground text-xs">
								{m.connections_mcp_no_tools()}
							</p>
						)}
					</div>
				)}
				{error && (
					<Alert variant="destructive">
						<AlertDescription>{error}</AlertDescription>
					</Alert>
				)}
			</FieldGroup>
		</SheetForm>
	);
}
