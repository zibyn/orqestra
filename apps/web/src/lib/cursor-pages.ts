/** Cursor-paged lists for the Inbox, Workbench sections and Agents sessions. */

import { useState } from "react";

export type CursorPageResult<T> = { items: T[]; next?: string };

type CursorBucket<T> = {
	items: T[];
	next?: string;
	loading: boolean;
	error: string;
};

/** Per-key cursor pages, dropped as soon as the loader's base data changes. */
function useCursorBuckets<TBase, TItem>(base: TBase) {
	const [extra, setExtra] = useState<{
		base: TBase;
		buckets: Record<string, CursorBucket<TItem> | undefined>;
	} | null>(null);
	const buckets = extra && extra.base === base ? extra.buckets : {};
	const load = async (
		key: string,
		cursor: string,
		fetchPage: (cursor: string) => Promise<CursorPageResult<TItem>>,
		errorText: string,
	) => {
		if (buckets[key]?.loading) return;
		const startedOn = base;
		const loaded = buckets[key]?.items ?? [];
		setExtra({
			base,
			buckets: {
				...buckets,
				[key]: { items: loaded, next: cursor, loading: true, error: "" },
			},
		});
		try {
			const page = await fetchPage(cursor);
			setExtra((current) =>
				current?.base === startedOn
					? {
							base: startedOn,
							buckets: {
								...current.buckets,
								[key]: {
									items: [
										...(current.buckets[key]?.items ?? []),
										...page.items,
									],
									next: page.next,
									loading: false,
									error: "",
								},
							},
						}
					: current,
			);
		} catch {
			setExtra((current) =>
				current?.base === startedOn
					? {
							base: startedOn,
							buckets: {
								...current.buckets,
								[key]: {
									items: current.buckets[key]?.items ?? [],
									next: cursor,
									loading: false,
									error: errorText,
								},
							},
						}
					: current,
			);
		}
	};
	return { buckets, load };
}

/** One cursor-paged list under a loader result; a newer base result discards loaded extra pages. */
export function useCursorPages<TBase, TItem>({
	base,
	items,
	next,
	loadPage,
	errorText,
}: {
	base: TBase;
	items: TItem[];
	next?: string;
	loadPage: (cursor: string) => Promise<CursorPageResult<TItem>>;
	errorText: string;
}) {
	const { buckets, load } = useCursorBuckets<TBase, TItem>(base);
	const bucket = buckets[""];
	const nextCursor = bucket ? bucket.next : next;
	const loadMore = () => {
		if (!nextCursor || bucket?.loading) return;
		void load("", nextCursor, loadPage, errorText);
	};
	return {
		items: bucket ? [...items, ...bucket.items] : items,
		next: nextCursor,
		loading: bucket?.loading ?? false,
		error: bucket?.error ?? "",
		loadMore,
	};
}

/** Several cursor-paged sections under one loader result, keyed by section. */
export function useCursorSections<TBase, TKey extends string, TItem>({
	base,
	loadPage,
	errorText,
}: {
	base: TBase;
	loadPage: (
		key: TKey,
		cursor: string,
	) => Promise<CursorPageResult<TItem>>;
	errorText: string;
}) {
	const { buckets, load } = useCursorBuckets<TBase, TItem>(base);
	return {
		page: (key: TKey) => buckets[key],
		loadMore: (key: TKey, cursor: string) => {
			if (buckets[key]?.loading) return;
			void load(key, cursor, (next) => loadPage(key, next), errorText);
		},
	};
}
