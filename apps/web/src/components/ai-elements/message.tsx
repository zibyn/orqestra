import { cjk } from "@streamdown/cjk";
import { type ComponentProps, useEffect, useState } from "react";
import { type PluginConfig, Streamdown } from "streamdown";
import { cn } from "#/lib/utils";

const MERMAID_FENCE = /^[ \t]*(?:`{3,}|~{3,})[ \t]*mermaid\b/im;

/** Streaming-safe Markdown for Agent replies, styled as AI Elements ships it; the turn around it is `ui/message`. */
export function MessageResponse({
	className,
	children,
	...props
}: ComponentProps<typeof Streamdown>) {
	const [plugins, setPlugins] = useState<PluginConfig>({ cjk });
	const wantsMermaid =
		typeof children === "string" && MERMAID_FENCE.test(children);

	useEffect(() => {
		let active = true;
		void Promise.all([import("@streamdown/code"), import("@streamdown/math")])
			.then(([codePlugin, mathPlugin]) => {
				if (!active) return;
				setPlugins((prev) => ({
					...prev,
					code: codePlugin.code,
					math: mathPlugin.math,
				}));
			})
			.catch(() => {});
		return () => {
			active = false;
		};
	}, []);

	useEffect(() => {
		if (!wantsMermaid) return;
		let active = true;
		void import("@streamdown/mermaid")
			.then(({ mermaid }) => {
				if (!active) return;
				setPlugins((prev) => (prev.mermaid ? prev : { ...prev, mermaid }));
			})
			.catch(() => {});
		return () => {
			active = false;
		};
	}, [wantsMermaid]);

	return (
		<Streamdown
			className={cn(
				"size-full [&>*:first-child]:mt-0 [&>*:last-child]:mb-0",
				className,
			)}
			plugins={plugins}
			// copy only: a download button is clutter on a chat snippet
			controls={{ code: { download: false } }}
			{...props}
		>
			{children}
		</Streamdown>
	);
}
