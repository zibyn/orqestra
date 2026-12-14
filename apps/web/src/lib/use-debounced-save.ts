import { useCallback, useEffect, useRef, useState } from "react";

export type DebouncedSaveStatus = "saving" | "saved" | "failed";

function identity<T>(value: T) {
	return value;
}

type DebouncedSaveOptions<T> = {
	/** The latest copy from the server. */
	server: T;
	/** Whether this User may write; read-only views never save. */
	canWrite: boolean;
	/** Sends a draft to the API; resolves false when the API returned an error. */
	save: (value: T) => Promise<boolean>;
	/** Turns a draft into the stored and sent value; identity by default. */
	normalize?: (value: T) => T;
	/** Whether two values are the same; `Object.is` by default. */
	equal?: (a: T, b: T) => boolean;
};

/**
 * An 800 ms debounced autosave with saving/saved/failed status: keeps the draft until the API accepts
 * it, adopts server changes while there is no unsaved draft, and flushes a pending save on unmount so
 * switching tabs or navigating away right after typing does not drop the edit.
 */
export function useDebouncedSave<T>({
	server,
	canWrite,
	save: persist,
	normalize = identity,
	equal = Object.is,
}: DebouncedSaveOptions<T>) {
	const [value, setValue] = useState(server);
	const [status, setStatus] = useState<DebouncedSaveStatus>();
	const draftRef = useRef(server);
	const savedRef = useRef(server);
	const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const savingRef = useRef(false);
	const saveRef = useRef<() => Promise<void>>(async () => {});
	const optionsRef = useRef({ canWrite, persist, normalize, equal });

	useEffect(() => {
		optionsRef.current = { canWrite, persist, normalize, equal };
	});

	// adopt a reloaded or invalidated server value while there is no unsaved draft
	useEffect(() => {
		if (!equal(draftRef.current, savedRef.current)) return;
		draftRef.current = server;
		savedRef.current = server;
		setValue(server);
	}, [server, equal]);

	const clearTimer = useCallback(() => {
		if (timerRef.current !== null) {
			clearTimeout(timerRef.current);
			timerRef.current = null;
		}
	}, []);

	const scheduleSave = useCallback(() => {
		clearTimer();
		timerRef.current = setTimeout(() => {
			timerRef.current = null;
			void saveRef.current();
		}, 800);
	}, [clearTimer]);

	const save = useCallback(async () => {
		const { canWrite, equal, normalize, persist } = optionsRef.current;
		if (!canWrite || savingRef.current) return;
		const target = normalize(draftRef.current);
		if (equal(target, savedRef.current)) return;
		clearTimer();
		savingRef.current = true;
		setStatus("saving");
		let saved = false;
		try {
			if (await persist(target)) {
				savedRef.current = target;
				saved = true;
				const current = draftRef.current;
				if (equal(normalize(current), target) && !equal(current, target)) {
					draftRef.current = target;
					setValue(target);
				}
				setStatus(
					equal(normalize(draftRef.current), target) ? "saved" : undefined,
				);
			} else {
				setStatus("failed");
			}
		} catch {
			setStatus("failed");
		} finally {
			savingRef.current = false;
			if (saved && !equal(normalize(draftRef.current), savedRef.current))
				scheduleSave();
		}
	}, [clearTimer, scheduleSave]);

	useEffect(() => {
		saveRef.current = save;
	}, [save]);

	// a pending debounced save still runs when the component unmounts (section switch, Preview, navigation)
	useEffect(
		() => () => {
			if (timerRef.current === null) return;
			const timer = timerRef.current;
			timerRef.current = null;
			clearTimeout(timer);
			void saveRef.current();
		},
		[],
	);

	const change = useCallback(
		(next: T | ((current: T) => T)) => {
			const value =
				typeof next === "function"
					? (next as (current: T) => T)(draftRef.current)
					: next;
			draftRef.current = value;
			setValue(value);
			setStatus((current) => (current === "saving" ? current : undefined));
			scheduleSave();
		},
		[scheduleSave],
	);

	const flush = useCallback(() => {
		clearTimer();
		void saveRef.current();
	}, [clearTimer]);

	return { value, change, status, flush };
}
