import {
	BoldIcon,
	CodeIcon,
	ItalicIcon,
	LinkIcon,
	ListIcon,
	ListOrderedIcon,
} from "lucide-react";
import {
	lazy,
	type ReactNode,
	type RefObject,
	Suspense,
	useRef,
	useState,
} from "react";
import type {
	MarkdownPreviewProps,
	MarkdownPreviewVariant,
} from "#/components/markdown-preview";
import { Button } from "#/components/ui/button";
import {
	InputGroup,
	InputGroupAddon,
	InputGroupTextarea,
} from "#/components/ui/input-group";
import { Skeleton } from "#/components/ui/skeleton";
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

export type { MarkdownPreviewVariant } from "#/components/markdown-preview";
export type MarkdownEditorMode = "write" | "preview";

const LazyMarkdownPreview = lazy(() => import("#/components/markdown-preview"));

function MarkdownPreviewFallback({
	className,
	minHeight,
}: Pick<MarkdownPreviewProps, "className" | "minHeight">) {
	return (
		<div
			aria-hidden="true"
			className={cn("flex flex-col gap-2 text-sm leading-relaxed", className)}
			style={minHeight ? { minHeight } : undefined}
		>
			<Skeleton className="h-4 w-3/4" />
			<Skeleton className="h-4 w-full" />
			<Skeleton className="h-4 w-2/3" />
		</div>
	);
}

/** Renders Markdown with the Agent-reply renderer, optionally highlighting @mentions. */
export function MarkdownPreview({
	className,
	minHeight,
	...props
}: MarkdownPreviewProps) {
	return (
		<Suspense
			fallback={
				<MarkdownPreviewFallback className={className} minHeight={minHeight} />
			}
		>
			<LazyMarkdownPreview
				{...props}
				className={className}
				minHeight={minHeight}
			/>
		</Suspense>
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
		<InputGroup className={className}>
			<InputGroupAddon align="block-start" className="flex-wrap gap-1 border-b">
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
			</InputGroupAddon>
			{mode === "write" ? (
				<InputGroupTextarea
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
					className="min-h-20 resize-y"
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
				<InputGroupAddon
					align="block-end"
					className="flex-col items-stretch gap-2 border-t"
				>
					{footer}
				</InputGroupAddon>
			)}
		</InputGroup>
	);
}
