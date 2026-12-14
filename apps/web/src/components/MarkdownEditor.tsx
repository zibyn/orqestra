import {
	BoldIcon,
	CodeIcon,
	ItalicIcon,
	LinkIcon,
	ListIcon,
	ListOrderedIcon,
} from "lucide-react";
import {
	type ComponentProps,
	type ReactNode,
	type RefObject,
	useRef,
	useState,
} from "react";
import { defaultRehypePlugins } from "streamdown";
import { MessageResponse } from "#/components/ai-elements/message";
import { Button } from "#/components/ui/button";
import { Textarea } from "#/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "#/components/ui/toggle-group";
import {
	bold,
	bulletList,
	inlineCode,
	italic,
	link,
	type MarkdownEdit,
	numberedList,
} from "#/lib/markdown";
import { cn } from "#/lib/utils";
import { m } from "#/paraglide/messages";

export type MarkdownEditorMode = "write" | "preview";
export type MarkdownPreviewVariant = "default" | "comment";

type MarkdownPreviewProps = {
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
export function MarkdownPreview({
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

type MarkdownEditorProps = {
	value: string;
	onChange: (value: string, selectionStart: number) => void;
	placeholder?: string;
	maxLength?: number;
	rows?: number;
	minHeight?: string;
	disabled?: boolean;
	readOnly?: boolean;
	previewVariant?: MarkdownPreviewVariant;
	mentionNames?: string[];
	footer?: ReactNode;
	id?: string;
	ariaLabel?: string;
	ariaInvalid?: boolean;
	className?: string;
	textareaRef?: RefObject<HTMLTextAreaElement | null>;
	onBlur?: () => void;
	onKeyDown?: (event: React.KeyboardEvent<HTMLTextAreaElement>) => void;
	onModeChange?: (mode: MarkdownEditorMode) => void;
};

/**
 * A Markdown Write/Preview editor: Write is a textarea with a compact formatting toolbar, Preview uses the
 * Agent-reply renderer. Callers own the text, autosave and any footer actions.
 */
export function MarkdownEditor({
	value,
	onChange,
	placeholder,
	maxLength,
	rows = 3,
	minHeight,
	disabled = false,
	readOnly = false,
	previewVariant = "default",
	mentionNames,
	footer,
	id,
	ariaLabel,
	ariaInvalid,
	className,
	textareaRef,
	onBlur,
	onKeyDown,
	onModeChange,
}: MarkdownEditorProps) {
	const innerRef = useRef<HTMLTextAreaElement>(null);
	const [mode, setModeState] = useState<MarkdownEditorMode>("write");
	const style = minHeight ? { minHeight } : undefined;

	function setMode(next: MarkdownEditorMode) {
		if (next === mode) return;
		setModeState(next);
		onModeChange?.(next);
	}

	if (readOnly) {
		return (
			<MarkdownPreview
				value={value}
				previewVariant={previewVariant}
				mentionNames={mentionNames}
				className={className}
				minHeight={minHeight}
			/>
		);
	}

	function apply(transform: typeof bold) {
		const element = innerRef.current;
		if (!element) return;
		const edit: MarkdownEdit = transform(
			element.value,
			element.selectionStart,
			element.selectionEnd,
		);
		onChange(edit.value, edit.selectionStart);
		requestAnimationFrame(() => {
			const target = innerRef.current;
			if (!target) return;
			target.focus();
			target.setSelectionRange(edit.selectionStart, edit.selectionEnd);
		});
	}

	const tools = [
		{ label: m.markdown_bold(), icon: BoldIcon, transform: bold },
		{ label: m.markdown_italic(), icon: ItalicIcon, transform: italic },
		{ label: m.markdown_code(), icon: CodeIcon, transform: inlineCode },
		{ label: m.markdown_link(), icon: LinkIcon, transform: link },
		{
			label: m.markdown_bullet_list(),
			icon: ListIcon,
			transform: bulletList,
		},
		{
			label: m.markdown_numbered_list(),
			icon: ListOrderedIcon,
			transform: numberedList,
		},
	];

	return (
		<div
			className={cn(
				"flex flex-col rounded-lg border border-input bg-transparent shadow-xs transition-[color,box-shadow] focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50",
				className,
			)}
		>
			<div className="flex flex-wrap items-center gap-1 border-b px-2 py-1.5">
				<ToggleGroup
					variant="outline"
					size="sm"
					spacing={0}
					disabled={disabled}
					value={[mode]}
					onValueChange={([next]) => {
						if (next === "write" || next === "preview") setMode(next);
					}}
				>
					<ToggleGroupItem
						value="write"
						onMouseDown={(event) => event.preventDefault()}
					>
						{m.markdown_write()}
					</ToggleGroupItem>
					<ToggleGroupItem
						value="preview"
						onMouseDown={(event) => event.preventDefault()}
					>
						{m.preview()}
					</ToggleGroupItem>
				</ToggleGroup>
				{mode === "write" && (
					<div
						role="toolbar"
						aria-label={m.markdown_toolbar()}
						className="flex flex-wrap items-center gap-0.5"
					>
						{tools.map((tool) => (
							<Button
								key={tool.label}
								type="button"
								variant="ghost"
								size="icon-sm"
								aria-label={tool.label}
								title={tool.label}
								disabled={disabled}
								onMouseDown={(event) => event.preventDefault()}
								onClick={() => apply(tool.transform)}
							>
								<tool.icon />
							</Button>
						))}
					</div>
				)}
			</div>
			{mode === "write" ? (
				<Textarea
					ref={(node) => {
						innerRef.current = node;
						if (textareaRef) textareaRef.current = node;
					}}
					id={id}
					aria-label={ariaLabel}
					aria-invalid={ariaInvalid ? true : undefined}
					value={value}
					rows={rows}
					maxLength={maxLength}
					placeholder={placeholder}
					disabled={disabled}
					style={style}
					className="min-h-20 resize-y rounded-none border-0 bg-transparent px-2.5 py-2 shadow-none focus-visible:border-0 focus-visible:ring-0 aria-invalid:border-0"
					onChange={(event) =>
						onChange(
							event.currentTarget.value,
							event.currentTarget.selectionStart,
						)
					}
					onBlur={onBlur}
					onKeyDown={onKeyDown}
				/>
			) : (
				<div className="px-2.5 py-2">
					<MarkdownPreview
						value={value}
						previewVariant={previewVariant}
						mentionNames={mentionNames}
						minHeight={minHeight}
					/>
				</div>
			)}
			{footer && (
				<div className="flex flex-col gap-2 border-t px-2.5 py-2">{footer}</div>
			)}
		</div>
	);
}
