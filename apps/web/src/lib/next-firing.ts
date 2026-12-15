import { useEffect, useState } from "react";

type Schedule =
	| { kind: "once"; at: string }
	| { kind: "every"; seconds: number }
	| { kind: "cron"; expr: string };

/** The cron libraries, loaded on demand so they stay out of the initial bundle. */
export type Cron = {
	/** A cron expression in words, in `locale` (`zh` or `en`); undefined for an invalid one. */
	describe(expr: string, locale: string): string | undefined;
	/** The next `n` Firings of a cron expression after `after`, as the worker would schedule them; none for an invalid one. */
	next(expr: string, timeZone: string, n: number, after: Date): Date[];
};

let loaded: Cron | undefined;
let loading: Promise<Cron> | undefined;

/** Loads cronstrue (with its zh_CN locale) and cron-parser once; every caller shares the same import. */
export function loadCron(): Promise<Cron> {
	if (loading) return loading;
	const request = Promise.all([
		import("cron-parser"),
		import("cronstrue"),
		// @ts-expect-error cronstrue ships no type declarations for its locale files
		import("cronstrue/locales/zh_CN.js"),
	]).then(([{ CronExpressionParser }, cronstrue]) => {
		loaded = {
			describe(expr, locale) {
				try {
					return cronstrue.default.toString(expr, {
						locale: locale === "zh" ? "zh_CN" : "en",
						use24HourTimeFormat: true,
					});
				} catch {
					return undefined;
				}
			},
			next(expr, timeZone, n, after) {
				try {
					return CronExpressionParser.parse(expr, {
						currentDate: after,
						tz: timeZone,
					})
						.take(n)
						.map((d) => d.toDate());
				} catch {
					return [];
				}
			},
		};
		return loaded;
	});
	loading = request;
	void request.catch(() => {
		if (loading === request) loading = undefined;
	});
	return request;
}

/** The loaded cron libraries, if they have arrived; triggers loading on mount. */
export function useCron(): Cron | undefined {
	const [cron, setCron] = useState(loaded);
	useEffect(() => {
		if (cron) return;
		let live = true;
		void loadCron().then(
			(c) => {
				if (live) setCron(c);
			},
			() => {},
		);
		return () => {
			live = false;
		};
	}, [cron]);
	return cron;
}

/** The next `n` Firings of a schedule after `after`, as the worker would schedule them; none for an invalid cron expression. */
export async function nextFirings(
	schedule: Schedule,
	timeZone: string,
	n = 1,
	after = new Date(),
): Promise<Date[]> {
	if (schedule.kind === "once") return [new Date(schedule.at)];
	if (schedule.kind === "every") {
		// BullMQ aligns `every` to the epoch
		const every = schedule.seconds * 1000;
		const first = Math.floor(after.getTime() / every) * every + every;
		return Array.from({ length: n }, (_, i) => new Date(first + i * every));
	}
	return (await loadCron()).next(schedule.expr, timeZone, n, after);
}

/** The next `n` Firings of a schedule, once the cron libraries needed for it have loaded. */
export function useNextFirings(
	schedule: Schedule,
	timeZone: string,
	n = 1,
): Date[] {
	const key =
		schedule.kind === "once"
			? schedule.at
			: schedule.kind === "every"
				? schedule.seconds
				: schedule.expr;
	const [fired, setFired] = useState<{
		kind: Schedule["kind"];
		key: string | number;
		timeZone: string;
		n: number;
		times: Date[];
	}>();
	useEffect(() => {
		let live = true;
		const current: Schedule =
			schedule.kind === "once"
				? { kind: "once", at: String(key) }
				: schedule.kind === "every"
					? { kind: "every", seconds: Number(key) }
					: { kind: "cron", expr: String(key) };
		void nextFirings(current, timeZone, n).then(
			(times) => {
				if (live) setFired({ kind: schedule.kind, key, timeZone, n, times });
			},
			() => {},
		);
		return () => {
			live = false;
		};
	}, [schedule.kind, key, timeZone, n]);
	return fired &&
		fired.kind === schedule.kind &&
		fired.key === key &&
		fired.timeZone === timeZone &&
		fired.n === n
		? fired.times
		: [];
}

/** A cron expression in words, in `locale` (`zh` or `en`); undefined for an invalid one. */
export async function describeCron(expr: string, locale: string) {
	return (await loadCron()).describe(expr, locale);
}

/** `YYYY-MM-DDTHH:mm` of a time on the clocks of `timeZone`, for a datetime-local input. */
export const wallClock = (time: Date, timeZone: string) =>
	new Intl.DateTimeFormat("sv-SE", {
		timeZone,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
		hourCycle: "h23",
	})
		.format(time)
		.replace(" ", "T");

/** `YYYY-MM-DD` of a time on the clocks of `timeZone`. */
export const dateInZone = (time: Date, timeZone: string) =>
	wallClock(time, timeZone).slice(0, 10);

/** The time the clocks of `timeZone` show as `local` (`YYYY-MM-DDTHH:mm`). */
export function fromWallClock(local: string, timeZone: string) {
	const asUtc = new Date(`${local}Z`).getTime();
	// the zone's offset at the guess, taken twice so a DST change between the guess and the answer is caught
	let time = asUtc;
	for (let i = 0; i < 2; i++)
		time =
			asUtc -
			(new Date(`${wallClock(new Date(time), timeZone)}Z`).getTime() - time);
	return new Date(time);
}
