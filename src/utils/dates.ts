// All reporting is in the user's local timezone. Days are built from calendar fields
// (not +24h arithmetic) so DST transitions never shift a day boundary.

export interface TimeRange {
	/** Inclusive, epoch ms. */
	from: number;
	/** Exclusive, epoch ms. */
	to: number;
}

export const ALL_TIME: TimeRange = { from: 0, to: Number.MAX_SAFE_INTEGER };

export function startOfDay(d: Date): Date {
	return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

export function addDays(d: Date, days: number): Date {
	return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days);
}

const pad = (n: number) => String(n).padStart(2, "0");

/** Local calendar day, e.g. "2026-12-10". */
export function dayKey(ts: number | Date): string {
	const d = typeof ts === "number" ? new Date(ts) : ts;
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** The last `days` calendar days including today (days=1 → today). */
/** Local "YYYY-MM-DD HH:MM". */
export function localDateTime(ts: number): string {
	const d = new Date(ts);
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${dayKey(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function lastDays(days: number, now = new Date()): TimeRange {
	const today = startOfDay(now);
	return {
		from: addDays(today, -(days - 1)).getTime(),
		to: addDays(today, 1).getTime(),
	};
}

/**
 * Parses a --since / --until value to a local midnight.
 * Accepts: YYYY-MM-DD, YYYYMMDD, today, yesterday, Nd (N days ago), Nw (N weeks ago).
 */
export function parseDay(input: string, now = new Date()): Date {
	const s = input.trim().toLowerCase();
	const today = startOfDay(now);
	if (s === "today") return today;
	if (s === "yesterday") return addDays(today, -1);
	const rel = /^(\d+)([dw])$/.exec(s);
	if (rel) return addDays(today, -Number(rel[1]) * (rel[2] === "w" ? 7 : 1));
	const abs = /^(\d{4})-?(\d{2})-?(\d{2})$/.exec(s);
	if (abs) {
		const [y, m, d] = [Number(abs[1]), Number(abs[2]), Number(abs[3])];
		const date = new Date(y, m - 1, d);
		if (
			date.getFullYear() === y &&
			date.getMonth() === m - 1 &&
			date.getDate() === d
		)
			return date;
	}
	throw new Error(
		`Invalid date "${input}". Use YYYY-MM-DD, YYYYMMDD, today, yesterday, 7d or 2w.`,
	);
}

/** --since (inclusive) and --until (inclusive day) to a half-open range. */
export function rangeFromArgs(
	since?: string,
	until?: string,
	now = new Date(),
): TimeRange {
	const from = since ? parseDay(since, now).getTime() : 0;
	const to = until
		? addDays(parseDay(until, now), 1).getTime()
		: Number.MAX_SAFE_INTEGER;
	if (from >= to) throw new Error("--since must be on or before --until.");
	return { from, to };
}

export const inRange = (ts: number, r: TimeRange): boolean =>
	ts >= r.from && ts < r.to;
