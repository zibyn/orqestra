import { ArrowUpIcon, ChevronDownIcon, SquareIcon } from "lucide-react";
import type { ComponentProps } from "react";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuLabel,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuTrigger,
} from "#/components/ui/dropdown-menu";
import {
	InputGroup,
	InputGroupAddon,
	InputGroupButton,
	InputGroupTextarea,
} from "#/components/ui/input-group";
import { Spinner } from "#/components/ui/spinner";
import { cn } from "#/lib/utils";
import { m } from "#/paraglide/messages";

// Presentational composer: shadcn AI Elements' Prompt Input, an InputGroup in a form (no AI SDK)

export function PromptInput({
	className,
	children,
	...props
}: ComponentProps<"form">) {
	return (
		<form className={cn("touch-manipulation", className)} {...props}>
			<InputGroup className="h-auto flex-col items-stretch rounded-2xl bg-background">
				{children}
			</InputGroup>
		</form>
	);
}

/** Above the text: attachments, or the Skills that match what is typed. */
export function PromptInputHeader({
	className,
	...props
}: ComponentProps<typeof InputGroupAddon>) {
	return (
		<InputGroupAddon
			align="block-start"
			className={cn("flex-wrap", className)}
			{...props}
		/>
	);
}

/**
 * Enter submits the form on a mouse-and-keyboard device; Shift+Enter adds a line.
 * A touch keyboard has no Shift, so Return adds a line there and Send sends.
 */
export function PromptInputTextarea({
	className,
	onKeyDown,
	...props
}: ComponentProps<typeof InputGroupTextarea>) {
	return (
		<InputGroupTextarea
			className={cn("max-h-32 min-h-16 p-3 sm:max-h-48", className)}
			onKeyDown={(e) => {
				onKeyDown?.(e);
				if (
					e.key === "Enter" &&
					!e.shiftKey &&
					!e.nativeEvent.isComposing &&
					!e.defaultPrevented &&
					!window.matchMedia("(pointer: coarse)").matches
				) {
					e.preventDefault();
					e.currentTarget.form?.requestSubmit();
				}
			}}
			{...props}
		/>
	);
}

export function PromptInputFooter({
	className,
	...props
}: ComponentProps<typeof InputGroupAddon>) {
	return (
		<InputGroupAddon
			align="block-end"
			className={cn("min-w-0 gap-1 pointer-coarse:gap-1.5", className)}
			{...props}
		/>
	);
}

/** One pick for the message (Agent, Model, thinking), after shadcn AI Elements' Model Selector. */
export function PromptInputMenu({
	label,
	value,
	onChange,
	items,
	showLabel,
	shrinkable,
}: {
	label: string;
	value: string;
	onChange: (value: string) => void;
	items: { value: string; label: string }[];
	/** Name the pick on the button too, where its value alone says little ("低"). */
	showLabel?: boolean;
	/** Let the trigger shrink and truncate its value when the toolbar runs out of room. */
	shrinkable?: boolean;
}) {
	const current = items.find((i) => i.value === value)?.label ?? value;
	return (
		<DropdownMenu>
			<DropdownMenuTrigger
				render={
					<InputGroupButton
						size="sm"
						variant="ghost"
						aria-label={`${label}: ${current}`}
						className={cn(
							"px-1.5 pointer-coarse:h-10 sm:px-2.5",
							shrinkable && "min-w-0 shrink",
						)}
					/>
				}
			>
				{showLabel && (
					<span className="hidden text-muted-foreground sm:inline">
						{label}
					</span>
				)}
				<span className="min-w-0 max-w-40 truncate">{current}</span>
				<ChevronDownIcon />
			</DropdownMenuTrigger>
			<DropdownMenuContent
				align="end"
				side="top"
				className="w-auto min-w-40 max-w-[calc(100vw-2rem)]"
			>
				<DropdownMenuGroup>
					<DropdownMenuLabel>{label}</DropdownMenuLabel>
					<DropdownMenuRadioGroup
						value={value}
						onValueChange={(v) => v && onChange(v)}
					>
						{items.map((item) => (
							<DropdownMenuRadioItem
								key={item.value}
								value={item.value}
								closeOnClick
								className="pointer-coarse:py-2.5"
							>
								{item.label}
							</DropdownMenuRadioItem>
						))}
					</DropdownMenuRadioGroup>
				</DropdownMenuGroup>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

/** Send button, with a stop button beside it while a reply is generating. */
export function PromptInputSubmit({
	running,
	onStop,
	disabled,
	busy,
}: {
	running: boolean;
	onStop: () => void;
	disabled?: boolean;
	/** The message is being sent. */
	busy?: boolean;
}) {
	return (
		<>
			{running && (
				<InputGroupButton
					size="icon-sm"
					variant="outline"
					aria-label={m.stop()}
					className="rounded-full pointer-coarse:size-10"
					onClick={onStop}
				>
					<SquareIcon className="fill-current" />
				</InputGroupButton>
			)}
			<InputGroupButton
				type="submit"
				size="icon-sm"
				variant="default"
				aria-label={m.send()}
				className="rounded-full pointer-coarse:size-10"
				disabled={disabled || busy}
			>
				{busy ? <Spinner /> : <ArrowUpIcon />}
			</InputGroupButton>
		</>
	);
}
