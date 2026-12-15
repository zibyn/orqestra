import type { ComponentProps, ReactNode } from "react";
import { defaultRehypePlugins } from "streamdown";
import { MessageResponse } from "#/components/ai-elements/message";
import { cn } from "#/lib/utils";
import { m } from "#/paraglide/messages";

export type MarkdownPreviewVariant = "default" | "comment";

export type MarkdownPreviewProps = {
	value: string;
	previewVariant?: MarkdownPreviewVariant;
	mentionNames?: string[];
	className?: string;
	minHeight?: string;
};

type RehypeNode = {
	type: string;
	tagName?: string;
	value?: string;
	properties?: Record<string, unknown>;
	children?: RehypeNode[];
};

const escapeRegExp = (value: string) =>
	value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A rehype plugin that wraps `@Name` text nodes in a `mention` element, skipping code. */
function mentionPlugin(names: string[]) {
	const pattern = new RegExp(
		`@(?:${[...names]
			.filter(Boolean)
			.sort((a, b) => b.length - a.length)
			.map(escapeRegExp)
			.join("|")})`,
		"gi",
	);
	return () => (tree: RehypeNode) => {
		function walk(node: RehypeNode) {
			if (!node.children) return;
			if (
				node.type === "element" &&
				(node.tagName === "code" || node.tagName === "pre")
			)
				return;
			const children: RehypeNode[] = [];
			for (const child of node.children) {
				if (child.type !== "text" || !child.value) {
					walk(child);
					children.push(child);
					continue;
				}
				let at = 0;
				for (const match of child.value.matchAll(pattern)) {
					const index = match.index ?? 0;
					if (index > at)
						children.push({
							type: "text",
							value: child.value.slice(at, index),
						});
					children.push({
						type: "element",
						tagName: "mention",
						properties: {},
						children: [{ type: "text", value: match[0] }],
					});
					at = index + match[0].length;
				}
				if (at < child.value.length)
					children.push({ type: "text", value: child.value.slice(at) });
			}
			node.children = children;
		}
		walk(tree);
	};
}

function MentionTag({ children }: Record<string, unknown>) {
	return (
		<mark className="rounded bg-signal/20 px-0.5">{children as ReactNode}</mark>
	);
}

type RehypePlugins = NonNullable<
	ComponentProps<typeof MessageResponse>["rehypePlugins"]
>;

/** Renders Markdown with the Agent-reply renderer, optionally highlighting @mentions. */
export default function MarkdownPreview({
	value,
	previewVariant = "default",
	mentionNames,
	className,
	minHeight,
}: MarkdownPreviewProps) {
	const names = previewVariant === "comment" ? (mentionNames ?? []) : [];
	const highlightMentions = names.length > 0;
	const style = minHeight ? { minHeight } : undefined;
	if (!value.trim()) {
		return (
			<p
				className={cn("text-sm text-muted-foreground", className)}
				style={style}
			>
				{m.markdown_preview_empty()}
			</p>
		);
	}
	return (
		<div className={cn("text-sm leading-relaxed", className)} style={style}>
			<MessageResponse
				rehypePlugins={
					highlightMentions
						? ([
								...Object.values(defaultRehypePlugins),
								mentionPlugin(names),
							] as unknown as RehypePlugins)
						: undefined
				}
				components={highlightMentions ? { mention: MentionTag } : undefined}
			>
				{value}
			</MessageResponse>
		</div>
	);
}
