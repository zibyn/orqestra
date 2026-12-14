export type MarkdownEdit = {
	value: string;
	selectionStart: number;
	selectionEnd: number;
};

/** Wraps the selection in markers and selects the inner text; with no selection, places the caret inside. */
export function wrapSelection(
	value: string,
	selectionStart: number,
	selectionEnd: number,
	before: string,
	after = before,
): MarkdownEdit {
	const selected = value.slice(selectionStart, selectionEnd);
	const next = `${value.slice(0, selectionStart)}${before}${selected}${after}${value.slice(selectionEnd)}`;
	if (selectionStart === selectionEnd) {
		const caret = selectionStart + before.length;
		return { value: next, selectionStart: caret, selectionEnd: caret };
	}
	return {
		value: next,
		selectionStart: selectionStart + before.length,
		selectionEnd: selectionEnd + before.length,
	};
}

export function bold(
	value: string,
	selectionStart: number,
	selectionEnd: number,
): MarkdownEdit {
	return wrapSelection(value, selectionStart, selectionEnd, "**");
}

export function italic(
	value: string,
	selectionStart: number,
	selectionEnd: number,
): MarkdownEdit {
	return wrapSelection(value, selectionStart, selectionEnd, "*");
}

export function inlineCode(
	value: string,
	selectionStart: number,
	selectionEnd: number,
): MarkdownEdit {
	return wrapSelection(value, selectionStart, selectionEnd, "`");
}

export function link(
	value: string,
	selectionStart: number,
	selectionEnd: number,
): MarkdownEdit {
	const selected = value.slice(selectionStart, selectionEnd);
	if (!selected) {
		const next = `${value.slice(0, selectionStart)}[text](url)${value.slice(selectionEnd)}`;
		return {
			value: next,
			selectionStart: selectionStart + 1,
			selectionEnd: selectionStart + 5,
		};
	}
	const next = `${value.slice(0, selectionStart)}[${selected}](url)${value.slice(selectionEnd)}`;
	const urlStart = selectionStart + selected.length + 3;
	return {
		value: next,
		selectionStart: urlStart,
		selectionEnd: urlStart + 3,
	};
}

/** Prefixes every line the selection touches, skipping blank lines when several lines are selected. */
function prefixLines(
	value: string,
	selectionStart: number,
	selectionEnd: number,
	makePrefix: (index: number) => string,
): MarkdownEdit {
	if (selectionStart === selectionEnd) {
		const lineStart = value.lastIndexOf("\n", selectionStart - 1) + 1;
		const prefix = makePrefix(1);
		return {
			value: `${value.slice(0, lineStart)}${prefix}${value.slice(lineStart)}`,
			selectionStart: selectionStart + prefix.length,
			selectionEnd: selectionStart + prefix.length,
		};
	}
	const blockStart = value.lastIndexOf("\n", selectionStart - 1) + 1;
	const blockEnd =
		value[selectionEnd - 1] === "\n" ? selectionEnd - 1 : selectionEnd;
	const lines = value.slice(blockStart, blockEnd).split("\n");
	const inserted: { at: number; length: number }[] = [];
	const out: string[] = [];
	let lineStart = blockStart;
	let count = 1;
	for (const line of lines) {
		const blank = lines.length > 1 && line.trim() === "";
		const prefix = blank ? "" : makePrefix(count++);
		if (prefix) inserted.push({ at: lineStart, length: prefix.length });
		out.push(prefix + line);
		lineStart += line.length + 1;
	}
	const map = (position: number) =>
		position +
		inserted.reduce(
			(shift, insertion) =>
				insertion.at < position ? shift + insertion.length : shift,
			0,
		);
	return {
		value: `${value.slice(0, blockStart)}${out.join("\n")}${value.slice(blockEnd)}`,
		selectionStart: map(selectionStart),
		selectionEnd: map(selectionEnd),
	};
}

export function bulletList(
	value: string,
	selectionStart: number,
	selectionEnd: number,
): MarkdownEdit {
	return prefixLines(value, selectionStart, selectionEnd, () => "- ");
}

export function numberedList(
	value: string,
	selectionStart: number,
	selectionEnd: number,
): MarkdownEdit {
	return prefixLines(
		value,
		selectionStart,
		selectionEnd,
		(index) => `${index}. `,
	);
}
