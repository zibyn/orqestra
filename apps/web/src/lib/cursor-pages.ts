/** Cursor-paged lists for the Inbox, Workbench sections and Agents sessions. */

import { useState } from "react";

export type CursorPageResult<T> = { items: T[]; next?: string };

type CursorBucket<T> = {
	items: T[];
	next?: string;
	loading: boolean;
	error: string;
};

/**
 * A stable bucket key for a cursor-paged first page: its query identity plus the row ids and next cursor
 * it returned, so a loader refresh with the same rows keeps the extra pages loaded under it.
 */
export function cursorPageKey(
	queryKey: string,
	ids: readonly (string | number)[],
	next: string | undefined,
): string {
	return JSON.stringify([queryKey, next ?? null, ids]);
}

/** The extra pages kept under a base key; a different key drops them. */
export function cursorBucketsForKey<TKey, TItem>(
	state: {
		key: TKey;
		buckets: Record<string, CursorBucket<TItem> | undefined>;
	} | null,
	key: TKey,
): Record<string, CursorBucket<TItem> | undefined> {
	return state && state.key === key ? state.buckets : {};
}

/** Per-key cursor pages, dropped as soon as the loader's base key changes. */
function useCursorBuckets<TKey, TItem>(baseKey: TKey) {
	const [extra, setExtra] = useState<{
		key: TKey;
		buckets: Record<string, CursorBucket<TItem> | undefined>;
	} | null>(null);
	const buckets = cursorBucketsForKey(extra, baseKey);
	const load = async (
		key: string,
		cursor: string,
		fetchPage: (cursor: string) => Promise<CursorPageResult<TItem>>,
		errorText: string,
	) => {
		if (buckets[key]?.loading) return;
		const startedOn = baseKey;
		const loaded = buckets[key]?.items ?? [];
		setExtra({
			key: baseKey,
			buckets: {
				...buckets,
				[key]: { items: loaded, next: cursor, loading: true, error: "" },
			},
		});
		try {
			const page = await fetchPage(cursor);
			setExtra((current) =>
				current?.key === startedOn
					? {
							key: startedOn,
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
				current?.key === startedOn
					? {
							key: startedOn,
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

/**
 * One cursor-paged list under a loader result; a newer base result discards loaded extra pages. A stable
 * `baseKey` lets a refresh that keeps the same query and rows retain them instead of comparing object identity.
 */
export function useCursorPages<TBase, TItem>({
	base,
	baseKey,
	items,
	next,
	loadPage,
	errorText,
}: {
	base: TBase;
	baseKey?: string;
	items: TItem[];
	next?: string;
	loadPage: (cursor: string) => Promise<CursorPageResult<TItem>>;
	errorText: string;
}) {
	const { buckets, load } = useCursorBuckets<string | TBase, TItem>(
		baseKey ?? base,
	);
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
	loadPage: (key: TKey, cursor: string) => Promise<CursorPageResult<TItem>>;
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
