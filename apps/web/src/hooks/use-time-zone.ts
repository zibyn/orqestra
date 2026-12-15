import { useHydrated } from "@tanstack/react-router";

const UTC = "UTC";

let browserTimeZone: string | undefined;
const currentTimeZone = () =>
	(browserTimeZone ??= Intl.DateTimeFormat().resolvedOptions().timeZone);

/**
 * The zone date text is formatted in: UTC during SSR and the first client render, so both sides produce the
 * same text and hydration matches; the browser's zone once hydrated.
 */
export function useTimeZone() {
	return useHydrated() ? currentTimeZone() : UTC;
}
